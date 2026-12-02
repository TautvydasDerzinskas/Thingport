// Publishing a model to QIDI Maker, through what its own upload pages (/upload/create, /upload/edit) call on its API, as
// the user, with the sign-in imports use. Each file goes to its storage at an address it signs; the model is made as a
// draft with its first print profile, from what the page itself reads off the 3MF; anything but a draft is then posted
// for its review, and once it's out, each further profile is added to it, reviewed on its own (a model in review takes
// none). docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { firstValue } from "../../adapter/settings";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { previewImagePath } from "../../services/previewImageService";
import { descriptionHtml } from "../../services/publish/description";
import { plateFileToPublish } from "../../services/publish/files";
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
import { QidimakerAuthError, qidimakerRequest } from "./api";
import { QIDIMAKER_PUBLISH_LICENSES } from "./license";
import manifest from "./manifest.generated";
import { getUserQidimakerToken, markQidimakerSessionRejected } from "./session";
import { qidimakerThreeMfRules } from "./threeMfRules";
import { qidimakerModelUrl } from "./urls.generated";

const log = createLogger("publish");
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on a model's review before it gives way to the runs behind it, and between looks. */
export const qidimakerReviewTiming = { waitMs: 5 * 60_000, pollMs: 30_000 };

const CODE_OK = 200;
// What it answers for any failure of its own.
const CODE_BUSY = -1;
// A model's or profile's state (`status`): out, a draft, in review, out past its machine check, taken down, turned down.
const STATUS_OUT = 0;
const STATUS_DRAFT = 1;
const STATUS_REVIEWING = 2;
const STATUS_MACHINE_APPROVED = 3;
const STATUS_TURNED_DOWN = -1;
// Seen by everyone, or by its publisher only (`visibility`).
const VISIBILITY = { public: 0, private: 1 } as const;
// A model whose print profiles are QIDI Studio 3MFs (`uploadType`), rather than plain model files.
const UPLOAD_STUDIO = 1;
// Whose the model is (`modelResource`): its publisher's own, or made from another's, which it names.
const RESOURCE: Partial<Record<PublishInput["source"], string>> = { original: "original", remix: "derivative" };
// What each upload is for (`useType`), which its storage files it under.
const USE_PICTURE = "model/picture";
const USE_PLATE = "model/plate";
const USE_PROFILE = "model/modelConfiguration";
// The cover's two crops, as its page asks for them: 4:3 for the web, 3:4 for its app.
const COVER_WEB = { width: 1200, height: 900 };
const COVER_APP = { width: 900, height: 1200 };

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);
// Only its own storage gets the files: Amazon S3, at an address it signs, the file then on its own CDN.
const S3 = /^[a-z0-9.-]+\.s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/;
const CDN = /^[a-z0-9-]+\.qidimaker\.com$/;
const PICTURE_FORMATS = new Set(["jpg", "png", "webp", "gif"]);
// What QIDI Studio says of itself in a project's slice_info, which its page asks of every profile's 3MF.
const CLIENT_TYPE = "X-QDT-Client-Type";
const CLIENT_VERSION = "X-QDT-Client-Version";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** One of its ids: up to 20 digits, past what a JS number holds, so only one that came as a string (or fits) is kept. */
const siteId = (value: unknown) =>
  typeof value === "string" && /^\d{1,20}$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : "";
const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
/** A 3MF's entry by its name in any case, as the 3MF check reads them. */
const entryNamed = (zip: JSZip, name: string) =>
  Object.values(zip.files).find((file) => !file.dir && file.name.toLowerCase() === name.toLowerCase()) ?? null;

/** Its draft's edit page, where its publisher finishes it: the run's link until it's out. */
const editUrl = (id: string) => `${manifest.site}/en/upload/edit?id=${id}`;

/** One call to its API, as the user: a done answer's `data`, or the failure it is. */
type Call = (method: "GET" | "POST" | "PUT", apiPath: string, body?: unknown) => Promise<unknown>;

const httpOk = (answer: { status: number }) => answer.status >= 200 && answer.status < 300;

/** Calls as the user. One asked again (a burst past its limit waited out, or a timestamp it turned down) is asked only
 *  after `beforeRetry`, the run's save: a run stopped meanwhile sends it no more. */
function caller(userId: string, token: string, beforeRetry: () => Promise<void>): Call {
  return async (method, apiPath, body) => {
    let answer: Awaited<ReturnType<typeof qidimakerRequest>>;
    try {
      answer = await qidimakerRequest(method, apiPath, body ?? {}, token, beforeRetry);
    } catch (err) {
      if (err instanceof QidimakerAuthError) {
        await markQidimakerSessionRejected(userId, token);
        throw new PublishFailure("not-signed-in");
      }
      // Tried again as the site out of reach, its cause kept in the log: the run logs only what isn't a PublishFailure.
      log.warn("a QIDI Maker request failed", { path: apiPath, error: err });
      throw new PublishFailure("site-unreachable", null, true);
    }
    // An HTTP failure is one whatever its body says.
    if (!httpOk(answer) && answer.status >= 500) throw new PublishFailure("site-unreachable", null, true);
    if (answer.code === null || answer.code === CODE_BUSY) throw new PublishFailure("site-unreachable", null, true);
    if (!httpOk(answer) || answer.code !== CODE_OK) {
      throw new PublishFailure("site-refused", answer.message ?? `HTTP ${answer.status}, code ${answer.code}`);
    }
    return answer.data;
  };
}

/** A state as its answers give it, a number or a number's text; null for none. */
const statusOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value)
    ? value
    : typeof value === "string" && /^-?\d+$/.test(value.trim())
      ? Number(value)
      : null;

/** A file on its CDN, and its bytes' digest. */
type SiteFile = { url: string; md5: string };

/** A file's name as its page puts it in a Content-Disposition: percent-encoded, quotes and brackets too. */
const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Puts a file in its storage, at the address it signs for it, under `useType`; its address on the CDN after. One it has
 *  already (by its digest) isn't sent again. `checkpoint` (the run's save) comes before each call, so a run cancelled
 *  meanwhile sends no more. */
async function upload(
  call: Call,
  bytes: Buffer,
  name: string,
  useType: string,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  await checkpoint();
  const digest = md5(bytes);
  // Its page names each by the day and a random part, keeping the name's own extension.
  const fileName = `${new Date().toISOString().slice(0, 10)}_${randomBytes(7).toString("hex")}${path.extname(name).toLowerCase()}`;
  const data = await call("POST", "file/upload/cdns", {
    files: [{ useType, md5: digest, fileName, originalName: name, fileSize: bytes.length }],
  });
  const slot = isRecord(data) && Array.isArray(data.urls) && isRecord(data.urls[0]) ? data.urls[0] : null;
  const cdn = URL.canParse(text(slot?.cdnPrefix)) ? new URL(text(slot!.cdnPrefix)) : null;
  const signed = URL.canParse(text(slot?.url)) ? new URL(text(slot!.url)) : null;
  if (slot?.exist === true && signed?.protocol === "https:" && CDN.test(signed.hostname)) {
    return { url: signed.href, md5: digest };
  }
  if (
    !slot ||
    signed?.protocol !== "https:" ||
    !S3.test(signed.hostname) ||
    cdn?.protocol !== "https:" ||
    !CDN.test(cdn.hostname)
  ) {
    throw new PublishFailure("site-refused", "QIDI Maker gave storage Thingport won't send files to");
  }
  await checkpoint();
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const res = await fetchPublic(signed.href, {
    method: "PUT",
    headers: {
      "Content-Type": text(slot.contentType) || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${dispositionName(name)}"`,
    },
    body: bytes,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  // Its answer isn't read (a refusal's XML, say): let go, as one left unread holds on to its connection.
  await res?.body?.cancel().catch(() => undefined);
  if (!res?.ok) throw new PublishFailure("upload-failed", res ? `HTTP ${res.status}` : null, true);
  return { url: `${cdn.origin}${signed.pathname}`, md5: digest };
}

/** A picture, in a format its pages show. */
async function uploadPicture(
  call: Call,
  bytes: Buffer,
  name: string,
  useType: string,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => null);
  const format = meta?.format === "jpeg" ? "jpg" : meta?.format;
  if (!format || !PICTURE_FORMATS.has(format))
    throw new PublishFailure("upload-failed", "A picture isn't one QIDI Maker shows");
  return upload(call, bytes, `${name}.${format}`, useType, checkpoint);
}

/** The cover cut to `size`, as its page crops it, a JPEG (its cover crops take no WebP), tagged with the run: its
 *  storage keeps one file for the same bytes, and the web crop's address is what finds the draft this run made, so it's
 *  a file of the run's own, never another run's of the same picture. */
const coverCrop = (bytes: Buffer, size: { width: number; height: number }, runId: string) =>
  sharp(bytes)
    .rotate()
    .resize(size.width, size.height, { fit: "cover" })
    .withExif({ IFD0: { ImageDescription: `Thingport publish ${runId}` } })
    .jpeg({ quality: 90 })
    .toBuffer();

/** The 3MF with QIDI Studio's own word in its slice_info, which its page asks of every profile: the 3MF check's copy
 *  (another project made one for a QIDI printer) carries the tag of the QIDI Studio it's written for, not this. */
async function withQidiHeader(zip: JSZip, bytes: Buffer): Promise<Buffer> {
  const entry = entryNamed(zip, "Metadata/slice_info.config");
  const existing = entry ? await entry.async("string") : "";
  if (new RegExp(`key="${CLIENT_TYPE}"\\s+value="slicer"`).test(existing)) return bytes;
  const root = (await entryNamed(zip, "3D/3dmodel.model")?.async("string")) ?? "";
  const version = /name="Application">\s*QIDIStudio-([\d.]+)/i.exec(root)?.[1] ?? "02.01.00.00";
  const header =
    `<header><header_item key="${CLIENT_TYPE}" value="slicer"/>` +
    `<header_item key="${CLIENT_VERSION}" value="${version}"/></header>`;
  // Another slicer's header gives way to QIDI Studio's; whatever else it says of the plates stays.
  const config = /<header>[\s\S]*?<\/header>/.test(existing)
    ? existing.replace(/<header>[\s\S]*?<\/header>/, header)
    : /<config>/.test(existing)
      ? existing.replace(/<config>/, `<config>${header}`)
      : `<?xml version="1.0" encoding="UTF-8"?>\n<config>${header}</config>\n`;
  zip.file(entry?.name ?? "Metadata/slice_info.config", config);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** A print profile as it goes up: its 3MF on the site, its plates' pictures, and what its page reads off the copy. */
type Profile = {
  file: SiteFile & { name: string; size: number };
  plates: SiteFile[];
  /** Its printer as its pages name it ("QD_Q2"). */
  printer: string;
  nozzle: string;
  layer: string;
  walls: string;
  infill: string;
};

/** The profile's 3MF as QIDI Maker takes it (the 3MF check's copy for its printer, where one was needed), on the site
 *  with its plates' pictures, and what its page reads off it. `sent` holds the plates' pictures an earlier try put up,
 *  by plate number: one that's the same picture isn't put up again. `kept` keeps each new one as it goes. */
async function profileOf(
  call: Call,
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
  const fixed = await fixThreeMf(src, copy, qidimakerThreeMfRules, { printer });
  // One that's no project whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the printer's own included, so the file would go as another printer's:
  // nothing of it goes, as the wizard says to fix it there first.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) throw new PublishFailure("site-refused", `Fix ${plate.filename} in QIDI Studio first (${left.problem})`);
  const read = await fs.readFile(fixed.written ? copy : src);
  const zip = await JSZip.loadAsync(read);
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
  // Its printer, as its page asks the site for it: by the project's printer preset ("Q2 0.4 nozzle"). A run stopped
  // while the copy was made asks nothing.
  await checkpoint();
  const known = await call("POST", "printer/3mf/model/validate", { id: setting("printer_settings_id") });
  const code = isRecord(known) ? text(known.modelName) : "";
  if (!code) throw new PublishFailure("needs-printer", plate.filename);

  let pictures = Object.keys(zip.files)
    .map((file) => ({ file, n: Number(/^Metadata\/plate_(\d+)\.png$/i.exec(file)?.[1]) }))
    .filter((entry) => Number.isInteger(entry.n))
    .toSorted((a, b) => a.n - b.n);
  // A copy converted from a PrusaSlicer project, whose one plate has one picture under the project's own name.
  const thumbnail = pictures.length ? null : entryNamed(zip, "Metadata/thumbnail.png");
  if (thumbnail) pictures = [{ file: thumbnail.name, n: 1 }];
  const plates: SiteFile[] = [];
  for (const { file, n } of pictures) {
    const bytesOf = await zip.file(file)!.async("nodebuffer");
    let picture = sent[n]?.md5 === md5(bytesOf) ? sent[n] : null;
    if (!picture) {
      picture = await uploadPicture(call, bytesOf, `plate_${n}`, USE_PLATE, checkpoint);
      await kept(n, picture);
    }
    plates.push(picture);
  }
  const bytes = await withQidiHeader(zip, read);
  const name = /\.3mf$/i.test(plate.filename) ? plate.filename : `${plate.filename}.3mf`;
  const file = await upload(call, bytes, name, USE_PROFILE, checkpoint);
  return {
    file: { ...file, name, size: bytes.length },
    plates,
    printer: code,
    nozzle: setting("printer_variant") || text(firstValue(settings.nozzle_diameter)),
    layer: setting("layer_height"),
    walls: setting("wall_loops"),
    infill: setting("sparse_infill_density"),
  };
}

type State = {
  pictures?: Record<string, SiteFile>;
  /** The cover's crops, for the web (4:3) and its app (3:4). */
  covers?: { web: SiteFile; app: SiteFile };
  profiles?: Record<string, Profile>;
  /** Each profile's plates' pictures put up so far, by plate and plate number, till the profile is whole. */
  platePictures?: Record<string, Record<number, SiteFile>>;
  /** The model's id on the site, once it's made, and its first profile's. */
  modelId?: string;
  firstProfileId?: string;
  /** The model was asked for: an answer that never came may still have made it, found by its web cover (a file of this
   *  run's own) before it's asked for again. */
  creating?: true;
  /** It's posted for review. */
  posted?: true;
  /** Each further profile, by its plate, once it's on the model, and once its review has let it out. */
  added?: Record<string, { id: string; approved?: true }>;
  /** Each further profile asked for, by its plate, with the model's profiles there were then (null where they couldn't
   *  be read): an answer that never came may still have added it, found by its 3MF before it's asked for again. */
  adding?: Record<string, { before: string[] | null }>;
};

/** Its categories, as its upload page offers them: each top one, and those under it. */
async function categoryOptions(): Promise<PublishOptions["categories"]> {
  let answer: Awaited<ReturnType<typeof qidimakerRequest>>;
  try {
    answer = await qidimakerRequest("POST", "sliceClassify/getList", {}, null);
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (!httpOk(answer) || answer.code !== CODE_OK || !Array.isArray(answer.data)) {
    throw new PublishFailure("site-unreachable", answer.message, true);
  }
  const options: PublishOptions["categories"] = [];
  for (const top of answer.data.filter(isRecord)) {
    const id = siteId(top.id);
    const name = text(top.classifyNameEn) || text(top.classifyName);
    if (!id || !name) continue;
    options.push({ id, name, parentId: null });
    for (const sub of (Array.isArray(top.sliceClassifyVOList) ? top.sliceClassifyVOList : []).filter(isRecord)) {
      const subId = siteId(sub.id);
      const subName = text(sub.classifyNameEn) || text(sub.classifyName);
      if (subId && subName) options.push({ id: subId, name: subName, parentId: id });
    }
  }
  return options;
}

/** The model as its edit page reads it: its own state, and its first profile's id while it's a draft. */
async function draftOf(call: Call, id: string) {
  const data = await call("POST", "sliceModel/getDraftDetailByModelId", { id });
  const model = isRecord(data) && isRecord(data.sliceModel) ? data.sliceModel : {};
  const profile = isRecord(data) && isRecord(data.sliceConfiguration) ? data.sliceConfiguration : {};
  return { status: statusOf(model.status), reason: text(model.failureReason) || null, profileId: siteId(profile.id) };
}

// Pages of the user's drafts looked through for one, at most: drafts others made since sit before it.
const DRAFT_PAGE_SIZE = 20;
const DRAFT_PAGES_MAX = 25;

/** The user's draft with this web cover, among their drafts as its my-models page lists them, newest first, a page at
 *  a time until it's found or the list ends (null); a run stopped meanwhile asks for no more. One that goes through its
 *  pages without reaching the list's end can't say the draft isn't there: it ends the run, rather than have it make the
 *  draft again. */
async function ownDraft(call: Call, cover: string, checkpoint: () => Promise<void>) {
  for (let pageNum = 1; pageNum <= DRAFT_PAGES_MAX; pageNum++) {
    await checkpoint();
    const data = await call("POST", "sliceModel/getModelPageByUserId", {
      pageNum,
      pageSize: DRAFT_PAGE_SIZE,
      status: [STATUS_DRAFT],
      updateTime: "desc",
    });
    const drafts = (isRecord(data) && Array.isArray(data.records) ? data.records : []).filter(isRecord);
    const found = drafts.find((draft) => text(draft.modelPictureWeb) === cover);
    if (found) return found;
    if (drafts.length < DRAFT_PAGE_SIZE) return null;
  }
  throw new PublishFailure(
    "site-refused",
    "Thingport couldn't look through all your drafts on QIDI Maker: see them there",
  );
}

/** Where a review stands: true once it's let through, false while it goes on; one turned down, or a state it has no
 *  word for, is the run's failure. An answer with no state says nothing yet, and is asked again later. */
function reviewed(status: number | null, reason: string | null): boolean {
  if (status === STATUS_OUT || status === STATUS_MACHINE_APPROVED) return true;
  if (status === STATUS_TURNED_DOWN) throw new PublishFailure("rejected", reason);
  if (status === null)
    throw new PublishFailure("site-unreachable", "QIDI Maker didn't say where its review stands", true);
  if (status !== STATUS_REVIEWING) throw new PublishFailure("site-refused", `Its review stands at ${status}`);
  return false;
}

/** Waits on a review, the model's or a profile's: true once it's through, false while it's still going after this
 *  run's share of waiting. */
async function awaitReview(
  run: PublishRun,
  look: () => Promise<{ status: number | null; reason: string | null }>,
): Promise<boolean> {
  const until = Date.now() + qidimakerReviewTiming.waitMs;
  for (;;) {
    const { status, reason } = await look();
    if (reviewed(status, reason)) return true;
    if (Date.now() >= until || !(await run.wait(qidimakerReviewTiming.pollMs))) return false;
  }
}

/** The model's print profiles, its owner's in review among them, as its page lists them: their ids and 3MFs' addresses.
 *  Null where it won't list them (a model it shows nobody yet). */
async function profilesOn(call: Call, modelId: string): Promise<{ id: string; url: string }[] | null> {
  let data: unknown;
  try {
    data = await call("POST", "sliceModelConfiguration/getListByModelId", { id: modelId });
  } catch (err) {
    if (err instanceof PublishFailure && err.code === "site-refused") return null;
    throw err;
  }
  return (Array.isArray(data) ? data : [])
    .filter(isRecord)
    .flatMap((group) =>
      (Array.isArray(group.sliceModelConfigurationVOS) ? group.sliceModelConfigurationVOS : [])
        .filter(isRecord)
        .flatMap((profile) =>
          siteId(profile.id) ? [{ id: siteId(profile.id), url: text(profile.modelConfigurationUrl) }] : [],
        ),
    );
}

/** A print profile as its profile page reads it: its own state, and why it was turned down. */
async function profileReview(call: Call, id: string) {
  const data = await call("GET", `sliceModelConfiguration/detail/${id}`);
  const profile = isRecord(data) ? data : {};
  return { status: statusOf(profile.status), reason: text(profile.failureReason) || null };
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const token = await getUserQidimakerToken(run.userId);
  if (!token) throw new PublishFailure("not-signed-in");
  const input = run.input;
  const state = run.state as State;
  // A draft holds only the first print profile: the rest aren't prepared or sent for one.
  const sending = input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      assetsPath: true,
      plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = QIDIMAKER_PUBLISH_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");
  const resource = RESOURCE[input.source];
  if (!resource) throw new PublishFailure("site-refused", "QIDI Maker takes original models and remixes");
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });
  const call = caller(run.userId, token, stillGoing);
  const visibility = input.visibility === "public" ? VISIBILITY.public : VISIBILITY.private;

  if (!state.modelId) {
    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    const pictureIds = [...new Set([...input.pictures, ...sending.flatMap((p) => p.pictures)])];
    state.pictures ??= {};
    for (const id of pictureIds) {
      if (state.pictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.pictures[id] = await uploadPicture(call, bytes, id, USE_PICTURE, checkpoint);
      await run.save({ state });
    }
    if (!state.covers) {
      const cover = await fs.readFile(previewImagePath(input.pictures[0], print.assetsPath));
      const web = await upload(
        call,
        await coverCrop(cover, COVER_WEB, run.jobId),
        "cover-web.jpg",
        USE_PICTURE,
        checkpoint,
      );
      const app = await upload(
        call,
        await coverCrop(cover, COVER_APP, run.jobId),
        "cover-app.jpg",
        USE_PICTURE,
        checkpoint,
      );
      state.covers = { web, app };
      await run.save({ state });
    }
    state.profiles ??= {};
    if (sending.some((p) => !state.profiles![p.plateId])) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
      try {
        for (const profile of sending) {
          if (state.profiles[profile.plateId]) continue;
          const plate = print.plates.find((p) => p.id === profile.plateId);
          if (!plate) throw new PublishFailure("profile-gone");
          state.platePictures ??= {};
          const pictures = (state.platePictures[profile.plateId] ??= {});
          state.profiles[profile.plateId] = await profileOf(
            call,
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

    // A try that asked for the model but had no answer: the draft with this run's web cover (a file of its own, which no
    // other upload has) is the one it made, taken rather than made again.
    if (state.creating) {
      const made = await ownDraft(call, state.covers!.web.url, stillGoing);
      if (made && siteId(made.id)) {
        state.modelId = siteId(made.id);
        state.firstProfileId = (await draftOf(call, state.modelId)).profileId || undefined;
        await run.drafted(editUrl(state.modelId));
        await run.save({ state });
      }
    }
  }

  /** A profile as its page sends one, in the state given. */
  const profileFields = (profile: PublishInput["profiles"][number], status: number) => {
    const sent = state.profiles![profile.plateId];
    // Its pictures: those picked for it, else its first plate's, else the model's cover, the first its cover.
    const picked = profile.pictures.map((id) => state.pictures![id]?.url).filter(Boolean);
    const urls = picked.length ? picked : [sent.plates[0]?.url ?? state.pictures![input.pictures[0]].url];
    return {
      status,
      fileName: sent.file.name,
      fileSize: sent.file.size,
      modelConfigurationUrl: sent.file.url,
      modelConfigurationName: profile.title,
      modelConfigurationPictures: urls.map((url, i) => ({
        realLifePicture: 0,
        modelPictureUrl: url,
        coverPicture: i === 0 ? 1 : 0,
      })),
      modelConfigurationSummary: "",
      richTextPictures: [],
      modelPrinter: sent.printer,
      visibility,
      modelPlateNumber: sent.plates.length,
      plateDetails: sent.plates.map((plate) => plate.url),
      modelThreadSpecification: sent.nozzle,
      // Its page's own guess at a print time, in hours, which the site's own reading of the 3MF replaces.
      modelTime: 1.5,
      layerHeight: sent.layer,
      wallLoops: sent.walls,
      sparseInfillDensity: sent.infill,
      exportPrinter: sent.printer,
    };
  };
  const [first, ...rest] = sending;
  /** The model as its pages send it, in the state given. */
  const modelFields = (status: number) => ({
    uploadType: UPLOAD_STUDIO,
    modelUrl: state.profiles![first.plateId].file.url,
    modelResource: resource,
    modelName: input.title,
    visibility,
    classifyId: input.categoryId,
    // As many as its rules allow (tagsMax, tagMax): the route refuses more, and longer.
    modelTags: input.tags,
    modelDescription: descriptionHtml(input.description),
    richTextPictures: [],
    modelPictureWeb: state.covers!.web.url,
    modelPictureApp: state.covers!.app.url,
    modelPictures: input.pictures.map((id) => ({ realLifePicture: 0, modelPictureUrl: state.pictures![id].url })),
    ...license.answers,
    license: license.code,
    secondaryCreationUrl: input.source === "remix" ? (input.originalUrl ?? "") : "",
    status,
    auxiliaryBoms: [],
    auxiliaryGuides: [],
    auxiliaryOthers: [],
    designBoms: [],
    designGuides: [],
    designOthers: [],
  });

  if (!state.modelId) {
    state.creating = true;
    await run.save({ state, step: "draft" });
    const created = await call("POST", "sliceModelConfiguration/addNewModel", {
      sliceConfiguration: { id: null, ...profileFields(first, STATUS_DRAFT) },
      sliceModel: { id: null, ...modelFields(STATUS_DRAFT) },
      sliceModelFolderUrls: [],
    });
    const id = siteId(isRecord(created) ? created.modelId : null);
    if (!id) throw new PublishFailure("site-refused", "QIDI Maker made no model");
    state.modelId = id;
    state.firstProfileId = siteId(isRecord(created) ? created.modelConfigurationId : null) || undefined;
    // Its draft kept first, as the run's link: a Stop that came while it was made ends the run at the save.
    await run.drafted(editUrl(id));
    await run.save({ state });
  } else await run.drafted(editUrl(state.modelId));

  if (input.visibility === "draft") return { url: editUrl(state.modelId), externalId: null, draft: true };

  if (!state.posted) {
    // Its first profile's id, where the answer that made the draft didn't give it.
    state.firstProfileId ??= (await draftOf(call, state.modelId)).profileId || undefined;
    await run.save({ state, step: "reviewing" });
    // Posted as its edit page posts it, once a time: asking again sends the same.
    await call("PUT", `sliceModelConfiguration/editNewModel/${state.modelId}`, {
      sliceModel: { id: state.modelId, ...modelFields(STATUS_REVIEWING) },
      sliceModelFolderUrls: [],
      sliceConfiguration: { id: state.firstProfileId ?? null, ...profileFields(first, STATUS_REVIEWING) },
    });
    state.posted = true;
    await run.save({ state, status: "reviewing" });
  }

  // Private or public, it's checked first; its page is there once it's out.
  const modelId = state.modelId;
  if (!(await awaitReview(run, () => draftOf(call, modelId)))) return "pending";
  const page = qidimakerModelUrl(state.modelId);
  await run.published(page);

  // The rest of its profiles, each added to it now it's out, and reviewed on its own, which the run waits for as it
  // does the model's.
  state.added ??= {};
  for (const [i, profile] of rest.entries()) {
    if (state.added[profile.plateId]?.approved) continue;
    await run.save({ state, step: `profile ${i + 2} of ${input.profiles.length}`, status: "running" });
    // One asked for before, with no answer: a profile with its 3MF that wasn't there then is the one it added, taken
    // rather than added again.
    const asked = state.adding?.[profile.plateId];
    if (!state.added[profile.plateId] && asked?.before) {
      const before = new Set(asked.before);
      const url = state.profiles![profile.plateId].file.url;
      const found = (await profilesOn(call, modelId))?.find((p) => p.url === url && !before.has(p.id));
      if (found) {
        state.added[profile.plateId] = { id: found.id };
        await run.save({ state, status: "reviewing" });
      }
    }
    if (!state.added[profile.plateId]) {
      const there = await profilesOn(call, modelId);
      state.adding = { ...state.adding, [profile.plateId]: { before: there && there.map((p) => p.id) } };
      await run.save({ state });
      const added = await call("POST", "sliceModelConfiguration/add", {
        id: null,
        ...profileFields(profile, STATUS_REVIEWING),
        modelId,
      });
      const id = siteId(isRecord(added) ? added.id : added);
      if (!id) throw new PublishFailure("site-refused", "QIDI Maker added no print profile");
      state.added[profile.plateId] = { id };
      await run.save({ state, status: "reviewing" });
    }
    const entry = state.added[profile.plateId];
    if (!(await awaitReview(run, () => profileReview(call, entry.id)))) return "pending";
    entry.approved = true;
    await run.save({ state, status: "running" });
  }
  return { url: page, externalId: modelId, draft: false };
}

export const qidimakerPublisher: ProviderPublisher = {
  options: async () => ({ categories: await categoryOptions(), licenses: Object.keys(QIDIMAKER_PUBLISH_LICENSES) }),
  signedIn: async (userId) => Boolean(await getUserQidimakerToken(userId)),
  publish,
};
