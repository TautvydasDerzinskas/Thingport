// Publishing a model to Creality Cloud, through what its own upload page (/create-model) calls on its API, as the
// user, with the sign-in imports use. Files go to its Aliyun storage, put with the short-lived keys it hands out; the
// model is made with its first print profile, each further one added to it; a public one waits on its review
// (docs/PROVIDER_DEVELOPMENT.md, Publishing).

import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { firstValue } from "../../adapter/settings";
import { prisma } from "../../db";
import { printerTarget } from "../../printers/targets";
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
import { CrealitycloudAuthError, crealitycloudRequest, type CrealitycloudAuth } from "./api";
import categories from "./categories.json";
import { CREALITYCLOUD_LICENSES } from "./license";
import { getUserCrealitycloudAuth, markCrealitycloudSessionRejected } from "./session";
import { crealitycloudThreeMfRules } from "./threeMfRules";
import { crealitycloudModelUrl } from "./urls.generated";
import { plateFileToPublish } from "../../services/publish/files";

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on a public model's review before it gives way to the runs behind it, and between looks. */
export const crealitycloudReviewTiming = { waitMs: 5 * 60_000, pollMs: 30_000 };

const CODE_OK = 0;
// "Please do not repeat the same operation many times": it throttles quick runs of the same call.
const CODE_THROTTLED = 1088;
// A model's state: 1 in review, 2 out (a private one at once), 3 turned down.
const STATUS_REVIEWING = 1;
const STATUS_OUT = 2;
const STATUS_TURNED_DOWN = 3;

// Whose the model is, as its form sends it: its own, another's shared as it is, or a copy changed from another's.
const MODEL_SOURCE: Record<PublishInput["source"], number> = { original: 1, reupload: 2, remix: 3 };

// Thingport's licence ids by the names its form sends.
const SITE_LICENSES: Record<string, string> = Object.fromEntries(
  Object.entries(CREALITYCLOUD_LICENSES).map(([name, id]) => [id, name]),
);

/** A 3MF that isn't a project its servers can slice: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
/** A 3MF's entry by its name in any case, as the 3MF check reads them: "metadata/…" is "Metadata/…". */
const entryNamed = (zip: JSZip, name: string) =>
  Object.values(zip.files).find((file) => !file.dir && file.name.toLowerCase() === name.toLowerCase()) ?? null;

/** One call, as `{ result }` of a done answer, or the failure it is. */
async function cxy(userId: string, auth: CrealitycloudAuth, apiPath: string, body: Record<string, unknown>) {
  let answer: Awaited<ReturnType<typeof crealitycloudRequest>>;
  try {
    answer = await crealitycloudRequest(apiPath, body, auth);
  } catch (err) {
    if (err instanceof CrealitycloudAuthError) {
      await markCrealitycloudSessionRejected(userId, auth.token);
      throw new PublishFailure("not-signed-in");
    }
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (answer.code === CODE_THROTTLED) throw new PublishFailure("site-unreachable", answer.message, true);
  if (answer.code === null) throw new PublishFailure("site-unreachable", null, true);
  if (answer.code !== CODE_OK) throw new PublishFailure("site-refused", answer.message ?? `code ${answer.code}`);
  return isRecord(answer.result) ? answer.result : {};
}

/** Upload keys, and when to stop using them. */
type Keys = { id: string; secret: string; token: string; until: number };

/** Where its storage takes files, and the keys to put them with, which last a while: `renew` asks for fresh ones. */
type Storage = {
  endpoint: string;
  image: { bucket: string; cdn: string; prefix: string };
  internal: { bucket: string };
  key: Keys;
  renew: () => Promise<Keys>;
};

const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
// Only its own storage gets the files: Aliyun's, by a name the site hands out.
const ALIYUN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.aliyuncs\.com$/;

/** Upload keys for its storage, from the site. */
async function keysOf(userId: string, auth: CrealitycloudAuth): Promise<Keys> {
  const keys = (await cxy(userId, auth, "/account/v2/getAliyunInfo", {})).aliyunInfo;
  const key = isRecord(keys)
    ? {
        id: text(keys.accessKeyId),
        secret: text(keys.secretAccessKey),
        token: text(keys.sessionToken),
        // A minute short of when they run out; with no lifetime given, they're used as long as they work.
        until: Date.now() + Math.max(0, Number(keys.lifeTime) - 60) * 1000,
      }
    : null;
  if (!key?.id || !key.secret || !key.token) {
    throw new PublishFailure("site-refused", "Creality Cloud gave no upload key");
  }
  return key;
}

async function storageOf(userId: string, auth: CrealitycloudAuth, checkpoint: () => Promise<void>): Promise<Storage> {
  const info = (await cxy(userId, auth, "/v2/common/getOssInfo", {})).info;
  if (!isRecord(info) || !isRecord(info.image) || !isRecord(info.internal)) {
    throw new PublishFailure("site-refused", "Creality Cloud gave no storage to upload to");
  }
  const endpoint = text(info.endpoint);
  const image = { bucket: text(info.image.bucket), cdn: text(info.image.cdnHost), prefix: text(info.image.prefixPath) };
  const internal = { bucket: text(info.internal.bucket) };
  const cdn = URL.canParse(image.cdn) ? new URL(image.cdn) : null;
  if (
    !ALIYUN.test(endpoint) ||
    !BUCKET.test(image.bucket) ||
    !BUCKET.test(internal.bucket) ||
    cdn?.protocol !== "https:" ||
    !/^[\w-]+$/.test(image.prefix)
  ) {
    throw new PublishFailure("site-refused", "Creality Cloud gave storage Thingport won't send files to");
  }
  // A Stop meanwhile asks for no keys it can't use.
  await checkpoint();
  const key = await keysOf(userId, auth);
  return {
    endpoint,
    image: { ...image, cdn: cdn.href.replace(/\/?$/, "/") },
    internal,
    key,
    renew: () => keysOf(userId, auth),
  };
}

/** Puts a file in a bucket of its storage, signed with its keys as its page's OSS client does, fresh ones once they're
 *  near their end (a profile's many pictures can outlast them). `checkpoint` (the run's save) comes first, so a run
 *  cancelled meanwhile sends no more. */
async function put(
  store: Storage,
  bucket: string,
  key: string,
  bytes: Buffer,
  type: string,
  checkpoint: () => Promise<void>,
): Promise<void> {
  await checkpoint();
  if (Date.now() >= store.key.until) {
    store.key = await store.renew();
    // A Stop while they were on their way sends nothing with them.
    await checkpoint();
  }
  const date = new Date().toUTCString();
  const signed = `PUT\n\n${type}\n${date}\nx-oss-security-token:${store.key.token}\n/${bucket}/${key}`;
  const signature = createHmac("sha1", store.key.secret).update(signed).digest("base64");
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const res = await fetchPublic(`https://${bucket}.${store.endpoint}/${key}`, {
    method: "PUT",
    headers: {
      Date: date,
      "Content-Type": type,
      "x-oss-security-token": store.key.token,
      Authorization: `OSS ${store.key.id}:${signature}`,
    },
    body: bytes,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  // Its answer isn't read (a refusal's XML, say): let go, as one left unread holds on to its connection.
  await res?.body?.cancel().catch(() => undefined);
  if (!res?.ok) throw new PublishFailure("upload-failed", res ? `HTTP ${res.status}` : null, true);
}

type Cover = { type: 2; width: number; height: number; url: string };

/** A picture on its image CDN, by its content: the same picture is the same file. */
async function putPicture(store: Storage, bytes: Buffer, checkpoint: () => Promise<void>): Promise<Cover> {
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => null);
  const format = meta?.format === "jpeg" ? "jpg" : meta?.format;
  if (!format || !["jpg", "png", "webp", "gif"].includes(format)) {
    throw new PublishFailure("upload-failed", "A picture isn't one Creality Cloud shows");
  }
  const key = `${store.image.prefix}/${md5(bytes)}.${format}`;
  await put(store, store.image.bucket, key, bytes, `image/${format === "jpg" ? "jpeg" : format}`, checkpoint);
  return { type: 2, width: meta?.width ?? 0, height: meta?.height ?? 0, url: `${store.image.cdn}${key}` };
}

/** A print profile as it goes up: its 3MF in storage, and what the site shows of it, read off the copy sent. */
type Profile = {
  filekey: string;
  size: number;
  name: string;
  thumbnail: string;
  printerName: string;
  relationPrinters: string[];
  layerHeight: string;
  currBedType: string;
  nozzleDiameter: string[];
  sparseInfillDensity: string;
  wallLoops: string;
  plateList: { name: string; index: number; thumbnail: string; hasGcode: boolean }[];
};

/** Its printers' names, and the internal names a profile is filed under, by name. */
async function printerNames(userId: string, auth: CrealitycloudAuth): Promise<Map<string, string>> {
  const result = await cxy(userId, auth, "/v2/printer3mf/list", {});
  const list = Array.isArray(result.list) ? result.list : [];
  return new Map(
    list.filter(isRecord).map((p) => [text(p.name).toLowerCase(), text(p.internalName) || text(p.name)] as const),
  );
}

/** The profile's 3MF as Creality Cloud takes it (the 3MF check's copy for its printer, where one was needed), up in its
 *  storage with its plates' pictures, and what the site reads off it. */
async function profileOf(
  store: Storage,
  printers: Map<string, string>,
  dir: string,
  plate: { id: string; filename: string; storagePath: string; sourcePath: string | null },
  printer: PublishInput["profiles"][number]["printer"],
  checkpoint: () => Promise<void>,
): Promise<Profile> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await fs.copyFile(plateFileToPublish(plate), src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, crealitycloudThreeMfRules, { printer });
  // One its servers can't slice whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the printer's own included, so the file would go as another printer's:
  // nothing of it goes, as the wizard says to fix it there first.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) throw new PublishFailure("site-refused", `Fix ${plate.filename} in Creality Print first (${left.problem})`);
  const bytes = await fs.readFile(fixed.written ? copy : src);
  const zip = await JSZip.loadAsync(bytes);
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(
      (await entryNamed(zip, "Metadata/project_settings.config")?.async("string")) ?? "{}",
    );
    if (isRecord(parsed)) settings = parsed;
  } catch {
    // Read as having none: its own reading says what it lacks.
  }
  const setting = (key: string) => text(firstValue(settings[key]));
  // "Creality K1C", as its page files it: the printer's name without the maker's. The printer the check knows the
  // project by, as Creality Print loads it, by its preset: the model that preset belongs to, whatever printer_model says.
  const known =
    fixed.printer && printerTarget(crealitycloudThreeMfRules.slicer, fixed.printer.id, fixed.printer.nozzle);
  const model = ((known && known.recipe.model) || setting("printer_model")).replace(/^Creality\s+/i, "");
  if (!model) throw new PublishFailure("needs-printer", plate.filename);
  const name = printers.get(model.toLowerCase()) ?? model;

  let plates = Object.keys(zip.files)
    .map((file) => ({ file, n: Number(/^Metadata\/plate_(\d+)\.png$/i.exec(file)?.[1]) }))
    .filter((entry) => Number.isInteger(entry.n))
    .toSorted((a, b) => a.n - b.n);
  // A copy converted from a PrusaSlicer project, whose one plate has one picture under the project's own name.
  const thumbnail = plates.length ? null : entryNamed(zip, "Metadata/thumbnail.png");
  if (thumbnail) plates = [{ file: thumbnail.name, n: 1 }];
  const plateList: Profile["plateList"] = [];
  for (const { file, n } of plates) {
    const cover = await putPicture(store, await zip.file(file)!.async("nodebuffer"), checkpoint);
    plateList.push({ name: `plate_${n}`, index: n, thumbnail: cover.url, hasGcode: false });
  }
  const filekey = `3mf/${md5(bytes)}.3mf`;
  await put(store, store.internal.bucket, filekey, bytes, "model/3mf", checkpoint);
  const nozzles = Array.isArray(settings.nozzle_diameter) ? settings.nozzle_diameter.map(text).filter(Boolean) : [];
  return {
    filekey,
    size: bytes.length,
    name: /\.3mf$/i.test(plate.filename) ? plate.filename : `${plate.filename}.3mf`,
    thumbnail: plateList[0]?.thumbnail ?? "",
    printerName: name,
    relationPrinters: [model],
    layerHeight: setting("layer_height"),
    currBedType: setting("curr_bed_type"),
    nozzleDiameter: nozzles.length ? nozzles : [setting("printer_variant")].filter(Boolean),
    sparseInfillDensity: setting("sparse_infill_density"),
    wallLoops: setting("wall_loops"),
    plateList,
  };
}

type State = {
  /** The Creality account it was started on, whose the ids it keeps are. */
  account?: string;
  pictures?: Record<string, Cover>;
  profiles?: Record<string, Profile>;
  modelId?: string;
  /** Each further profile, by the plate it's of, once it's on the model. */
  added?: Record<string, string>;
  /** What was there as the model, and each further profile by its plate, was asked for: the user's models of its
   *  title, the model's profiles. An answer that never came may still have made it: the next try takes a new one of
   *  those, never one that was there before, before asking again. */
  creating?: { before: string[] };
  adding?: Record<string, { before: string[] }>;
};

/** The user's newest models, as its uploads list gives them: a new one is first. */
async function newestModels(userId: string, auth: CrealitycloudAuth): Promise<Record<string, unknown>[]> {
  const result = await cxy(userId, auth, "/v3/model/listUploadPage", { page: 1, pageSize: 20 });
  return (Array.isArray(result.list) ? result.list : []).filter(isRecord);
}

/** The model's print profiles, every page of them: a model can hold more than a page. A run stopped meanwhile asks for
 *  no more. */
async function profilesOf(
  userId: string,
  auth: CrealitycloudAuth,
  modelId: string,
  checkpoint: () => Promise<void>,
): Promise<Record<string, unknown>[]> {
  const pageSize = 50;
  const profiles = new Map<string, Record<string, unknown>>();
  // A page that adds none ends it too: a list that paid no heed to `page` would give the same one each time.
  for (let page = 1; page <= 100; page++) {
    await checkpoint();
    const result = await cxy(userId, auth, "/v3/model/3mfList", {
      page,
      pageSize,
      modelGroupId: modelId,
      filterType: 11,
    });
    const list = (Array.isArray(result.list) ? result.list : []).filter(isRecord);
    const before = profiles.size;
    for (const profile of list) profiles.set(text(profile.id), profile);
    if (list.length < pageSize || profiles.size === before) break;
  }
  return [...profiles.values()];
}

/** Its categories by id, a sub-category under its parent's ("3D Printer/3D Printer Parts"). */
function categoryOptions(): PublishOptions["categories"] {
  const byPath = categories as Record<string, number[]>;
  const idOf = (p: string) => String(byPath[p]?.[0] ?? "");
  return Object.keys(byPath).map((p) => {
    const cut = p.lastIndexOf("/");
    return {
      id: idOf(p),
      name: cut < 0 ? p : p.slice(cut + 1),
      parentId: cut < 0 ? null : idOf(p.slice(0, cut)) || null,
    };
  });
}

/** Waits for a public model's review; null while it's still going after this run's share of waiting. */
async function awaitReview(run: PublishRun, userId: string, auth: CrealitycloudAuth, id: string): Promise<boolean> {
  const until = Date.now() + crealitycloudReviewTiming.waitMs;
  for (;;) {
    const detail = await cxy(userId, auth, "/v3/model/modelGroupDetail", { id });
    const status = Number(isRecord(detail.groupItem) ? detail.groupItem.status : NaN);
    if (status === STATUS_OUT) return true;
    if (status === STATUS_TURNED_DOWN) throw new PublishFailure("rejected");
    if (status !== STATUS_REVIEWING) throw new PublishFailure("site-refused", `Its review stands at ${status}`);
    if (Date.now() >= until || !(await run.wait(crealitycloudReviewTiming.pollMs))) return false;
  }
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const auth = await getUserCrealitycloudAuth(run.userId);
  if (!auth) throw new PublishFailure("not-signed-in");
  const input = run.input;
  const state = run.state as State;
  // What it kept is that account's: a try after another one's sign-in (while it waited for one, say) goes no further
  // with it. By account, not sign-in: a renewed one goes on.
  if (state.account && state.account !== auth.userId) throw new PublishFailure("other-account");
  state.account = auth.userId;
  const isPublic = input.visibility === "public";
  // Its page as soon as it's there, once a try: a private model's there for its publisher at once, so it's the model's;
  // a public one's the user's to see to there until its review is through, as a draft is.
  let reported: string | null = null;
  const shown = async (url: string) => {
    if (reported === url) return;
    reported = url;
    await (isPublic ? run.drafted(url) : run.published(url));
  };
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: { assetsPath: true, plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } } },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = SITE_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });

  // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
  const pictureIds = [...new Set([...input.pictures, ...input.profiles.flatMap((p) => p.pictures)])];
  const unsent =
    pictureIds.some((id) => !state.pictures?.[id]) || input.profiles.some((p) => !state.profiles?.[p.plateId]);
  if (unsent) {
    const store = await storageOf(run.userId, auth, checkpoint);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
    try {
      // Pictures, then each profile's files, kept as they go up: a run cut short doesn't send them again.
      state.pictures ??= {};
      for (const id of pictureIds) {
        if (state.pictures[id]) continue;
        state.pictures[id] = await putPicture(
          store,
          await fs.readFile(previewImagePath(id, print.assetsPath)),
          checkpoint,
        );
        await run.save({ state });
      }
      state.profiles ??= {};
      await checkpoint();
      const printers = await printerNames(run.userId, auth);
      for (const profile of input.profiles) {
        if (state.profiles[profile.plateId]) continue;
        const plate = print.plates.find((p) => p.id === profile.plateId);
        if (!plate) throw new PublishFailure("profile-gone");
        state.profiles[profile.plateId] = await profileOf(store, printers, dir, plate, profile.printer, checkpoint);
        await run.save({ state });
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const covers = (ids: string[]) => ids.map((id) => state.pictures![id]).filter(Boolean);
  const profileFields = (profile: PublishInput["profiles"][number]) => ({
    ...state.profiles![profile.plateId],
    secondName: profile.title,
    desc: "",
    isCanPrint: false,
    covers: covers(profile.pictures.length ? profile.pictures : input.pictures.slice(0, 1)),
  });
  const [first, ...rest] = input.profiles;

  // A try that asked for the model but had no answer: a model of its title that wasn't there then is the one it made,
  // taken rather than made again.
  if (!state.modelId && state.creating) {
    const before = new Set(state.creating.before);
    const made = (await newestModels(run.userId, auth)).find(
      (m) => text(m.groupName) === input.title && !before.has(text(m.id)),
    );
    if (made && text(made.id)) {
      state.modelId = text(made.id);
      // Its page kept first, as when it's made: a Stop ends the run at the save.
      await shown(crealitycloudModelUrl(state.modelId));
      await run.save({ state });
    }
  }
  if (!state.modelId) {
    const there = (await newestModels(run.userId, auth)).filter((m) => text(m.groupName) === input.title);
    state.creating = { before: there.map((m) => text(m.id)) };
    await run.save({ state, step: "draft" });
    const created = await cxy(run.userId, auth, "/v3/model/modelGroupCreate", {
      groupItem: {
        groupName: input.title,
        groupDesc: descriptionHtml(input.description),
        categoryId: input.categoryId,
        isShared: isPublic,
        covers: covers(input.pictures),
        modelSource: MODEL_SOURCE[input.source],
        // The page it's of, as its form keeps one from a link: by its address and a title (the site's own read of
        // the page can come back as a Cloudflare challenge's).
        ...(input.source !== "original" && input.originalUrl
          ? {
              modelOrigin: [
                {
                  url: input.originalUrl,
                  title: input.title,
                  pic: "",
                  modelId: "",
                  userId: 0,
                  nickName: "",
                  isUrl: true,
                },
              ],
            }
          : {}),
        pricingMethod: 0,
        isPay: false,
        license,
        maturityRating: "general",
        include3mf: true,
        printType: [1],
        // As many as its rules allow (tagsMax): the route refuses more.
        tags: input.tags,
        displayVersion: "cxy-gen2",
        type: 1,
      },
      model3mf: profileFields(first),
    });
    const id = text(isRecord(created.groupItem) ? created.groupItem.id : "");
    if (!/^[0-9a-f]{24}$/i.test(id)) throw new PublishFailure("site-refused", "Creality Cloud made no model");
    state.modelId = id;
    // Its page kept first, as the run's link: a Stop that came while it was made ends the run at the save.
    await shown(crealitycloudModelUrl(id));
    await run.save({ state });
  } else await shown(crealitycloudModelUrl(state.modelId));
  const page = crealitycloudModelUrl(state.modelId);

  // The rest of its profiles, each added to it.
  state.added ??= {};
  for (const [i, profile] of rest.entries()) {
    if (state.added[profile.plateId]) continue;
    // One asked for before, with no answer: a profile of its size and title that wasn't there then is the one it added,
    // taken rather than added again.
    const asked = state.adding?.[profile.plateId];
    if (asked) {
      const before = new Set(asked.before);
      const size = state.profiles![profile.plateId].size;
      const earlier = (await profilesOf(run.userId, auth, state.modelId, stillGoing)).find(
        (p) => Number(p.size) === size && text(p.secondName) === profile.title && !before.has(text(p.id)),
      );
      if (earlier && text(earlier.id)) {
        state.added[profile.plateId] = text(earlier.id);
        await run.save({ state });
        continue;
      }
    }
    const there = await profilesOf(run.userId, auth, state.modelId, stillGoing);
    state.adding = { ...state.adding, [profile.plateId]: { before: there.map((p) => text(p.id)) } };
    await run.save({ state, step: `profile ${i + 2} of ${input.profiles.length}` });
    const added = await cxy(run.userId, auth, "/v3/model/upload3mf", {
      ...profileFields(profile),
      modelGroupId: state.modelId,
    });
    const id = text(added.id);
    if (!id) throw new PublishFailure("site-refused", "Creality Cloud added no print profile");
    state.added[profile.plateId] = id;
    await run.save({ state });
  }

  if (isPublic) {
    await run.save({ step: "reviewing", status: "reviewing" });
    if (!(await awaitReview(run, run.userId, auth, state.modelId))) return "pending";
    await run.published(page);
  }
  return { url: page, externalId: state.modelId, draft: false };
}

export const crealitycloudPublisher: ProviderPublisher = {
  options: async () => ({ categories: categoryOptions(), licenses: Object.keys(SITE_LICENSES) }),
  signedIn: async (userId) => Boolean(await getUserCrealitycloudAuth(userId)),
  publish,
};
