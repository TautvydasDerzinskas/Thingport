// Publishing a model to NexPrint, through what its own upload page (/upload) calls on its API, as the user, with the
// sign-in imports use. Each file goes to its storage at an address it signs, then is recorded; the model is made with all
// its print profiles in one call, from what the page itself reads off each 3MF; anything but a draft waits on its review,
// which even its publisher can't see past (docs/PROVIDER_DEVELOPMENT.md, Publishing).

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { firstValue } from "../../adapter/settings";
import { prisma } from "../../db";
import { previewImagePath } from "../../services/previewImageService";
import { descriptionHtml } from "../../services/publish/description";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOptions,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import { fixThreeMf } from "../../services/threeMfCheck";
import { fetchPublic } from "../../utils/remoteRequest";
import { NexprintAuthError, nexprintRequest } from "./api";
import { NEXPRINT_LICENSES } from "./license";
import manifest from "./manifest.generated";
import { getUserNexprintToken, markNexprintSessionRejected } from "./session";
import { nexprintThreeMfRules } from "./threeMfRules";
import { nexprintModelUrl } from "./urls.generated";
import { plateFileToPublish } from "../../services/publish/files";

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on a model's review before it gives way to the runs behind it, and between looks. */
export const nexprintReviewTiming = { waitMs: 5 * 60_000, pollMs: 30_000 };

const CODE_OK = 0;
// A model's state (`status`): a draft, out, and on its way: translated, checked for content, past that check, waiting to
// be confirmed; or turned down: content flagged, its check failed, made invalid.
const STATUS_DRAFT = 0;
const STATUS_OUT = 1;
const STATUS_REVIEWING = new Set([2, 3, 7, 8]);
const STATUS_TURNED_DOWN = new Set([4, 5, 6]);
// Whose the model is (`originalityType`): its own, changed from another's, another's posted as it is.
const ORIGINALITY: Record<PublishInput["source"], number> = { original: 1, remix: 2, reupload: 3 };
// A print profile for a filament printer, as its page files one.
const PRINT_FDM = 1;
// The user's models not out yet, as its creator pages list them by tab: in review, turned down, drafts.
const UNPUBLISHED_TABS = [0, 1, 2];
// Its home page's list of a member's models that are out (`listType` 0), newest first (`sortType` PUBLISHED).
const LIST_OUT = 0;
const SORT_PUBLISHED = 1;

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);
// Only its own storage gets the files: Aliyun's, at an address it signs.
const ALIYUN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.aliyuncs\.com$/;
const PICTURE_FORMATS = new Set(["jpg", "png", "webp", "gif"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** One of its ids: 19-digit numbers, past what a JS number holds, so only one that came as a string (or fits) is kept. */
const siteId = (value: unknown) =>
  typeof value === "string" && /^\d+$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : "";
const hex = (algorithm: "md5" | "sha256", bytes: Buffer | string) => createHash(algorithm).update(bytes).digest("hex");
/** A 3MF's entry by its name in any case, as the 3MF check reads them. */
const entryNamed = (zip: JSZip, name: string) =>
  Object.values(zip.files).find((file) => !file.dir && file.name.toLowerCase() === name.toLowerCase()) ?? null;

/** Its draft's page, where its publisher edits it: the run's link until it has a page of its own. */
const editUrl = (id: string) => `${manifest.site}/en/editUpload/${id}`;

/** One call, as the `data` of a done answer, or the failure it is. */
async function api(
  userId: string,
  token: string,
  apiPath: string,
  request: { query?: Record<string, string | number>; body?: unknown },
): Promise<unknown> {
  let answer: Awaited<ReturnType<typeof nexprintRequest>>;
  try {
    answer = await nexprintRequest(apiPath, request, token);
  } catch (err) {
    if (err instanceof NexprintAuthError) {
      await markNexprintSessionRejected(userId, token);
      throw new PublishFailure("not-signed-in");
    }
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (answer.code === null) throw new PublishFailure("site-unreachable", null, true);
  if (answer.code !== CODE_OK) throw new PublishFailure("site-refused", answer.message ?? `code ${answer.code}`);
  return answer.data;
}

/** A file as it's recorded on the site, as the model's lists name it. */
type SiteFile = { fileId: string; fileUrl: string; fileName: string; fileSize: number; fileExt: string; md5: string };

/** Puts a file in its storage, at the address it signs for it, and has it recorded. `checkpoint` (the run's save)
 *  comes before each call, so a run cancelled meanwhile sends no more. */
async function upload(
  userId: string,
  token: string,
  bytes: Buffer,
  name: string,
  type: string,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  await checkpoint();
  const ext = path.extname(name);
  // Its page names each by its start's digest, the time and its name's digest.
  const key = `${hex("sha256", bytes.subarray(0, 9999))}-${Date.now()}-${hex("sha256", name)}${ext}`;
  const signed = await api(userId, token, "/infra-server/file/presigned-url", { query: { path: key } });
  const uploadUrl = isRecord(signed) ? text(signed.uploadUrl) : "";
  const url = isRecord(signed) ? text(signed.url) : "";
  const configId = isRecord(signed) ? signed.configId : null;
  const target = URL.canParse(uploadUrl) ? new URL(uploadUrl) : null;
  if (
    target?.protocol !== "https:" ||
    !ALIYUN.test(target.hostname) ||
    !URL.canParse(url) ||
    new URL(url).protocol !== "https:" ||
    (typeof configId !== "number" && typeof configId !== "string")
  ) {
    throw new PublishFailure("site-refused", "NexPrint gave storage Thingport won't send files to");
  }
  await checkpoint();
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const res = await fetchPublic(target.href, {
    method: "PUT",
    headers: { "Content-Type": type },
    body: bytes,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  // Its answer isn't read (a refusal's XML, say): let go, as one left unread holds on to its connection.
  await res?.body?.cancel().catch(() => undefined);
  if (!res?.ok) throw new PublishFailure("upload-failed", res ? `HTTP ${res.status}` : null, true);
  const fileExt = ext.slice(1).toLowerCase();
  await checkpoint();
  const fileId = siteId(
    await api(userId, token, "/infra-server/file/create", {
      body: { configId, url, path: key, name, type, size: bytes.length, fileExtension: fileExt },
    }),
  );
  if (!fileId) throw new PublishFailure("site-refused", "NexPrint recorded no file");
  return { fileId, fileUrl: url, fileName: name, fileSize: bytes.length, fileExt, md5: hex("md5", bytes) };
}

/** A picture, in a format its pages show. */
async function uploadPicture(
  userId: string,
  token: string,
  bytes: Buffer,
  name: string,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => null);
  const format = meta?.format === "jpeg" ? "jpg" : meta?.format;
  if (!format || !PICTURE_FORMATS.has(format))
    throw new PublishFailure("upload-failed", "A picture isn't one NexPrint shows");
  const type = `image/${format === "jpg" ? "jpeg" : format}`;
  return upload(userId, token, bytes, `${name}.${format}`, type, checkpoint);
}

type Filament = { color: string; type: string };

/** A print profile as it goes up: its 3MF on the site, its plates' pictures, and what its page reads off the copy. */
type Profile = {
  file: SiteFile;
  plates: { picture: SiteFile | null }[];
  filament: Filament[];
  nozzle: string;
  walls: string;
  infill: string;
  layer: string;
};

/** The profile's 3MF as NexPrint takes it (the 3MF check's copy for its printer, where one was needed), on the site with
 *  its plates' pictures, and what its page reads off it. `sent` holds the plates' pictures an earlier try put up, by
 *  plate number: one that's the same picture isn't put up again (a plate's file changed since has others). `kept` keeps
 *  each new one as it goes. */
async function profileOf(
  userId: string,
  token: string,
  dir: string,
  plate: { id: string; filename: string; storagePath: string; sourcePath: string | null },
  printer: PublishInput["profiles"][number]["printer"],
  checkpoint: () => Promise<void>,
  sent: Record<number, SiteFile>,
  kept: (n: number, picture: SiteFile) => Promise<void>,
): Promise<Profile> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await fs.copyFile(plateFileToPublish(plate), src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, nexprintThreeMfRules, { printer });
  // One that's no project whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the printer's own included, so the file would go as another printer's:
  // nothing of it goes, as the wizard says to fix it there first.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) throw new PublishFailure("site-refused", `Fix ${plate.filename} in ElegooSlicer first (${left.problem})`);
  const bytes = await fs.readFile(fixed.written ? copy : src);
  const zip = await JSZip.loadAsync(bytes);
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      (await entryNamed(zip, "Metadata/project_settings.config")?.async("string")) ?? "{}",
    );
    if (isRecord(parsed)) settings = parsed;
  } catch {
    // Read as having none: the check above has said what it lacks.
  }
  const setting = (key: string) => text(firstValue(settings[key]));
  const list = (key: string) => (Array.isArray(settings[key]) ? (settings[key] as unknown[]).map(text) : []);
  // Its filaments, as its page lists them: a colour without its alpha, and a kind.
  const types = list("filament_type");
  const filament = list("filament_colour").map((color, i) => ({
    color: color.slice(0, 7).toUpperCase(),
    type: types[i] || types[0] || "PLA",
  }));

  let pictures = Object.keys(zip.files)
    .map((file) => ({ file, n: Number(/^Metadata\/plate_(\d+)\.png$/i.exec(file)?.[1]) }))
    .filter((entry) => Number.isInteger(entry.n))
    .toSorted((a, b) => a.n - b.n);
  // A copy converted from a PrusaSlicer project, whose one plate has one picture under the project's own name.
  const thumbnail = pictures.length ? null : entryNamed(zip, "Metadata/thumbnail.png");
  if (thumbnail) pictures = [{ file: thumbnail.name, n: 1 }];
  const plates: Profile["plates"] = [];
  for (const { file, n } of pictures) {
    const bytesOf = await zip.file(file)!.async("nodebuffer");
    let picture = sent[n]?.md5 === hex("md5", bytesOf) ? sent[n] : null;
    if (!picture) {
      picture = await uploadPicture(userId, token, bytesOf, `plate_${n}`, checkpoint);
      await kept(n, picture);
    }
    plates.push({ picture });
  }
  if (!plates.length) plates.push({ picture: null });
  const name = /\.3mf$/i.test(plate.filename) ? plate.filename : `${plate.filename}.3mf`;
  return {
    file: await upload(userId, token, bytes, name, "model/3mf", checkpoint),
    plates,
    filament: filament.length ? filament : [{ color: "#FFFFFF", type: types[0] || "PLA" }],
    nozzle: setting("printer_variant") || text(firstValue(settings.nozzle_diameter)),
    walls: setting("wall_loops"),
    infill: setting("sparse_infill_density"),
    layer: setting("layer_height"),
  };
}

type State = {
  pictures?: Record<string, SiteFile>;
  profiles?: Record<string, Profile>;
  /** Each profile's plates' pictures put up so far, by plate and plate number, till the profile is whole. */
  platePictures?: Record<string, Record<number, SiteFile>>;
  /** The model's id on the site (its edit page's), once it's made. */
  modelId?: string;
  /** What was there as the model was asked for: the user's models of its title. An answer that never came may still
   *  have made it: the next try takes a new one of those, never one that was there before, before asking again. */
  creating?: { before: string[] };
};

/** The user's models titled `title`, each with its cover's file id: those not out yet, as its creator pages list them by
 *  tab (in review, turned down, drafts), and those out, as their home page lists them, newest first: one its review let
 *  through since it was asked for is among them. A run stopped meanwhile asks for no more. */
async function ownTitled(
  userId: string,
  token: string,
  title: string,
  checkpoint: () => Promise<void>,
): Promise<{ id: string; cover: string }[]> {
  const found: { id: string; cover: string }[] = [];
  const add = (model: Record<string, unknown>) => {
    if (text(model.modelName) === title && siteId(model.id))
      found.push({ id: siteId(model.id), cover: siteId(model.coverImgFileId) });
  };
  for (const tab of UNPUBLISHED_TABS) {
    await checkpoint();
    const listed = await api(userId, token, `/model-library-server/model-base-info/selfList/${tab}`, {
      query: { contentType: "MODEL" },
    });
    for (const entry of Array.isArray(listed) ? listed : []) {
      const model = isRecord(entry) && isRecord(entry.modelBaseInfoRespVO) ? entry.modelBaseInfoRespVO : null;
      if (model) add(model);
    }
  }
  // Its member id ("U…"), as its home page's address names it.
  await checkpoint();
  const me = await api(userId, token, "/model-user-server/member/user_data", { body: {} });
  const member = text(isRecord(me) && isRecord(me.userData) ? me.userData.userId : null).toUpperCase();
  if (!/^U\d+$/.test(member)) throw new PublishFailure("site-refused", "NexPrint didn't say whose account this is");
  await checkpoint();
  const out = await api(userId, token, "/model-library-server/model-base-info/list/page", {
    query: { listType: LIST_OUT, sortType: SORT_PUBLISHED, visitMemberId: member, pageNo: 1, pageSize: 50 },
  });
  for (const model of isRecord(out) && Array.isArray(out.list) ? out.list : []) if (isRecord(model)) add(model);
  return found;
}

/** Its categories, as its upload page offers them: each top one, and those under it. */
async function categoryOptions(): Promise<PublishOptions["categories"]> {
  let answer: Awaited<ReturnType<typeof nexprintRequest>>;
  try {
    answer = await nexprintRequest(
      "/model-library-server/model-classification/tree",
      { query: { time: Date.now() } },
      null,
    );
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (answer.code !== CODE_OK || !Array.isArray(answer.data)) {
    throw new PublishFailure("site-unreachable", answer.message, true);
  }
  const options: PublishOptions["categories"] = [];
  const walk = (nodes: unknown[], parentId: string | null) => {
    for (const node of nodes.filter(isRecord)) {
      const id = siteId(node.id);
      const name = text(node.classificationNameEn) || text(node.name);
      if (!id || !name) continue;
      options.push({ id, name, parentId });
      if (Array.isArray(node.children)) walk(node.children, id);
    }
  };
  walk(answer.data, null);
  return options;
}

/** Waits for the model's review: its id on its page once it's out, null while it's still going after this run's share
 *  of waiting. */
async function awaitReview(run: PublishRun, userId: string, token: string, id: string): Promise<string | null> {
  const until = Date.now() + nexprintReviewTiming.waitMs;
  for (;;) {
    const detail = await api(userId, token, "/model-library-server/model-base-info/getEditInfo", { query: { id } });
    const status = Number(isRecord(detail) ? detail.status : NaN);
    const pageId = isRecord(detail) ? text(detail.modelId) : "";
    if (status === STATUS_OUT && /^[GC]\d+$/i.test(pageId)) return pageId.toUpperCase();
    if (STATUS_TURNED_DOWN.has(status)) {
      throw new PublishFailure("rejected", isRecord(detail) ? text(detail.examineMsg) || null : null);
    }
    if (status !== STATUS_OUT && !STATUS_REVIEWING.has(status)) {
      throw new PublishFailure("site-refused", `Its review stands at ${status}`);
    }
    if (Date.now() >= until || !(await run.wait(nexprintReviewTiming.pollMs))) return null;
  }
}

/** A file as the model's lists name it. */
const fileRecord = (file: SiteFile) => ({
  fileId: file.fileId,
  fileUrl: file.fileUrl,
  fileName: file.fileName,
  fileSize: file.fileSize,
  msgDigest: file.md5,
});

/** A print profile as the model's files and its profiles list it, as its page builds them from the 3MF. */
function profileEntries(profile: Profile, title: string, coverId: string) {
  const nozzle = Number(profile.nozzle) || 0;
  const walls = Number(profile.walls) || 0;
  const materials = (filament: Filament[]) => filament.map((f) => ({ materialName: f.type, materialColor: f.color }));
  const printConfig = {
    disc: profile.plates.length,
    group: profile.plates.map((plate) => ({
      filament: { data: profile.filament },
      ...(plate.picture
        ? { plateImage: { name: plate.picture.fileName, url: plate.picture.fileUrl, fileId: plate.picture.fileId } }
        : {}),
    })),
    infill: profile.infill,
    wallLoops: profile.walls,
    printerVariant: profile.nozzle,
    layerHeight: profile.layer,
    filament: profile.filament,
  };
  return {
    file: {
      ...fileRecord(profile.file),
      fileExt: "3mf",
      fileExtension: {
        is3MF: true,
        printConfig,
        settingName: title,
        settingCoverImgFileId: coverId,
        settingContent: "",
      },
    },
    setting: {
      settingName: title,
      settingCoverImgFileId: coverId,
      settingContent: "",
      settingContentLength: 0,
      type: PRINT_FDM,
      open: true,
      needMoreColor: profile.filament.length > 1,
      settingFile: fileRecord(profile.file),
      plateInfo: profile.plates.map((plate) => ({
        type: PRINT_FDM,
        squeezHeadSize: nozzle,
        thickness: walls,
        coverImgFileId: plate.picture?.fileId ?? "",
        materialList: materials(profile.filament),
      })),
      settingParam: [
        { type: PRINT_FDM, squeezHeadSize: nozzle, thickness: walls, materialList: materials(profile.filament) },
      ],
    },
  };
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const token = await getUserNexprintToken(run.userId);
  if (!token) throw new PublishFailure("not-signed-in");
  const input = run.input;
  const state = run.state as State;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: { assetsPath: true, plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } } },
  });
  if (!print) throw new PublishFailure("model-gone");
  const licenseType = NEXPRINT_LICENSES.indexOf(input.license);
  if (licenseType < 0) throw new PublishFailure("license-not-offered");
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });

  if (!state.modelId) {
    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    const pictureIds = [...new Set([...input.pictures, ...input.profiles.flatMap((p) => p.pictures)])];
    state.pictures ??= {};
    for (const id of pictureIds) {
      if (state.pictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.pictures[id] = await uploadPicture(run.userId, token, bytes, id, checkpoint);
      await run.save({ state });
    }
    state.profiles ??= {};
    if (input.profiles.some((p) => !state.profiles![p.plateId])) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
      try {
        for (const profile of input.profiles) {
          if (state.profiles[profile.plateId]) continue;
          const plate = print.plates.find((p) => p.id === profile.plateId);
          if (!plate) throw new PublishFailure("profile-gone");
          state.platePictures ??= {};
          const pictures = (state.platePictures[profile.plateId] ??= {});
          state.profiles[profile.plateId] = await profileOf(
            run.userId,
            token,
            dir,
            plate,
            profile.printer,
            checkpoint,
            pictures,
            async (n, picture) => {
              pictures[n] = picture;
              await run.save({ state });
            },
          );
          delete state.platePictures[profile.plateId];
          await run.save({ state });
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // A try that asked for the model but had no answer: one of its title that wasn't there then, with the cover this
    // run put up (a file id of its own, which no other upload has), is the one it made, taken rather than made again.
    if (state.creating) {
      const before = new Set(state.creating.before);
      const cover = state.pictures![input.pictures[0]]?.fileId;
      const made = (await ownTitled(run.userId, token, input.title, stillGoing)).find(
        (model) => !before.has(model.id) && Boolean(cover) && model.cover === cover,
      );
      if (made) {
        state.modelId = made.id;
        await run.save({ state });
      }
    }
  }

  if (!state.modelId) {
    const pictures = input.pictures.map((id) => state.pictures![id]);
    const [cover] = pictures;
    const entries = input.profiles.map((profile) => {
      const sent = state.profiles![profile.plateId];
      // Its cover: a picture picked for it, else its first plate's, else the model's.
      const coverId = state.pictures![profile.pictures[0]]?.fileId ?? sent.plates[0]?.picture?.fileId ?? cover.fileId;
      return profileEntries(sent, profile.title, coverId);
    });
    state.creating = { before: (await ownTitled(run.userId, token, input.title, stillGoing)).map((model) => model.id) };
    await run.save({ state, step: "draft" });
    const created = await api(run.userId, token, "/model-library-server/model-base-info/createOrUpdateBatch", {
      body: {
        modelInfoList: [
          {
            workId: 0,
            coverImgFileId: cover.fileId,
            coverImgUrl: cover.fileUrl,
            modelName: input.title,
            originalityType: ORIGINALITY[input.source],
            ...(input.source !== "original" && input.originalUrl ? { originUrl: input.originalUrl } : {}),
            adaptContent: input.source === "remix" ? input.remixNote : "",
            status: input.visibility === "draft" ? STATUS_DRAFT : STATUS_OUT,
            // Seen by everyone once it's out, or only by its publisher.
            open: input.visibility !== "private",
            classificationId: input.categoryId,
            licenseType,
            modelDetail: descriptionHtml(input.description),
            nsfw: false,
            modelPicList: pictures.map((p) => Object.assign(fileRecord(p), { fileExt: p.fileExt })),
            modelFileList: entries.map((e) => e.file),
            modelAttachList: [],
            // As many as its rules allow (tagsMax): the route refuses more.
            modelTagList: input.tags,
            settingList: entries.map((e) => e.setting),
            modelMaterialFlag: false,
            modelMaterialInfoVOList: [],
            modelCollectionIds: [],
            joinActivityIds: [],
            firstCommitPublish: true,
            worldFirstRelease: 0,
          },
        ],
      },
    });
    const list = isRecord(created) && Array.isArray(created.modelInfoList) ? created.modelInfoList : [];
    const id = siteId(isRecord(list[0]) ? list[0].id : null);
    if (!id) throw new PublishFailure("site-refused", "NexPrint made no model");
    state.modelId = id;
    await run.save({ state });
  }

  const draft = editUrl(state.modelId);
  await run.drafted(draft);
  if (input.visibility === "draft") return { url: draft, externalId: null, draft: true };

  // Private or public, it's checked first, and even its publisher sees its page only after.
  await run.save({ step: "reviewing", status: "reviewing" });
  const pageId = await awaitReview(run, run.userId, token, state.modelId);
  if (!pageId) return "pending";
  const page = nexprintModelUrl(pageId);
  await run.published(page);
  return { url: page, externalId: pageId, draft: false };
}

export const nexprintPublisher: ProviderPublisher = {
  options: async () => ({ categories: await categoryOptions(), licenses: [...NEXPRINT_LICENSES] }),
  signedIn: async (userId) => Boolean(await getUserNexprintToken(userId)),
  publish,
};
