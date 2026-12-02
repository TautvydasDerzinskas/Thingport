// Publishing a model to VoxelShare, through what its own upload page (/model-publisher) calls on its API, as the user,
// with the sign-in imports use. Each file goes to its storage at an address it signs, and its server reads each print
// profile's 3MF itself. The model is made as a draft with its first print profile, as the page's autosave makes one;
// anything but a draft is then submitted for review, and its other profiles are added to it, which a model in review
// takes. The run waits on the model's review and then each profile's. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { previewImagePath } from "../../services/previewImageService";
import { descriptionHtml, paragraphHtml } from "../../services/publish/description";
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
import { VoxelshareAuthError, voxelshareRequest, type VoxelshareAnswer } from "./api";
import { VOXELSHARE_PUBLISH_LICENSES } from "./license";
import manifest from "./manifest.generated";
import { getUserVoxelshareToken, markVoxelshareSessionRejected, voxelshareTokenAccount } from "./session";
import { voxelshareThreeMfRules } from "./threeMfRules";
import { voxelshareModelUrl } from "./urls.generated";

const log = createLogger("publish");
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on a review before it gives way to the runs behind it, and between looks. */
export const voxelshareReviewTiming = { waitMs: 5 * 60_000, pollMs: 30_000 };

const CODE_OK = 0;
// What its user does with the model or profile sent (`userOpStatus`): keeps it a draft, or submits it for review.
const OP_DRAFT = 3;
const OP_SUBMIT = 1;
// A model or profile it shows (`status`); one in review or a draft is 0.
const STATUS_SHOWN = 1;
// Where its storage files each upload (`opType`).
const OP_FILE = "model_file_upload";
const OP_IMAGE = "model_image_upload";
// The cover's crop, 4:3 as its page asks, and the ratio its pages are told of each picture.
const COVER = { width: 1200, height: 900 };
const COVER_RATIO = 4 / 3;
const PICTURE_RATIO = 1;
// Pictures a print profile takes at most.
const PROFILE_PICTURES_MAX = 9;
// The formats its picture uploads take: anything else goes as a JPEG.
const PICTURE_TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif" };
// The language its pages send with what's written, which it translates from for other readers.
const LANG = "en";

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);
// Only its own storage gets the files: an address on its own domain, which it signs.
const STORAGE_HOST = /^[a-z0-9-]+\.voxelshare\.com$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** One of its ids, up to 20 digits, as text: as the client reads its answers, a number past what a JS number holds
 *  comes as its text. */
const siteId = (value: unknown) =>
  typeof value === "string" && /^\d{1,20}$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : "";
/** Whether an id an answer gives, as text or as a number, is `id`. */
const isId = (value: unknown, id: string) => Boolean(id) && siteId(value) === id;
/** An id an answer's data gives under `key`. */
const idIn = (answer: VoxelshareAnswer, key: string) => siteId(isRecord(answer.data) ? answer.data[key] : null);
const itemsOf = (answer: VoxelshareAnswer) =>
  (isRecord(answer.data) && Array.isArray(answer.data.items) ? answer.data.items : []).filter(isRecord);
/** A 3MF's entry by its name in any case, as the 3MF check reads them. */
const entryNamed = (zip: JSZip, name: string) =>
  Object.values(zip.files).find((file) => !file.dir && file.name.toLowerCase() === name.toLowerCase()) ?? null;

/** Its draft's page in its upload form, where its publisher finishes it: the run's link until it's out. */
const editUrl = (id: string) => `${manifest.site}/en/model-publisher?modelId=${id}&src=draft`;

/** A file in its storage, as its pages name one. */
type SiteFile = { key: string; bucket: string; source: string };

/** One call to its API, as the user: a done answer, or the failure it is. */
type Call = (
  method: "GET" | "POST" | "DELETE",
  apiPath: string,
  params?: Record<string, unknown>,
) => Promise<VoxelshareAnswer>;

const httpOk = (answer: VoxelshareAnswer) => answer.status >= 200 && answer.status < 300;

/** Calls as the user. One asked again (a burst past its limit waited out) is asked only after `beforeRetry`, the run's
 *  save: a run stopped meanwhile sends it no more. */
function caller(userId: string, token: string, beforeRetry: () => Promise<void>): Call {
  return async (method, apiPath, params) => {
    let answer: VoxelshareAnswer;
    try {
      answer = await voxelshareRequest(method, apiPath, params ?? {}, token, beforeRetry);
    } catch (err) {
      if (err instanceof VoxelshareAuthError) {
        await markVoxelshareSessionRejected(userId, token);
        throw new PublishFailure("not-signed-in");
      }
      // Tried again as the site out of reach, its cause kept in the log: the run logs only what isn't a PublishFailure.
      log.warn("a VoxelShare request failed", { path: apiPath, error: err });
      throw new PublishFailure("site-unreachable", null, true);
    }
    // Its own failures come as a non-zero code; an HTTP failure is one whatever its body says.
    if (!httpOk(answer) && answer.status >= 500) throw new PublishFailure("site-unreachable", null, true);
    if (answer.code === null) throw new PublishFailure("site-unreachable", null, true);
    if (!httpOk(answer) || answer.code !== CODE_OK) {
      throw new PublishFailure("site-refused", answer.message ?? `HTTP ${answer.status}, code ${answer.code}`);
    }
    return answer;
  };
}

/** Today in its pages' form, which its upload names start with. */
const day = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");

/** Puts a file in its storage, at the address it signs for it, under `opType`: where it's kept there after, which it
 *  names itself. `checkpoint` (the run's save) comes before each call, so a run cancelled meanwhile sends no more. */
async function upload(
  call: Call,
  bytes: Buffer,
  name: string,
  opType: string,
  contentType: string,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  await checkpoint();
  const answer = await call("POST", "v3/model/upload/config", { keys: [name], opType, contentType });
  const slot = itemsOf(answer)[0];
  const signed = URL.canParse(text(slot?.url) || text(slot?.uploadUrl))
    ? new URL(text(slot!.url) || text(slot!.uploadUrl))
    : null;
  const file = { key: text(slot?.key) || name, bucket: text(slot?.bucket), source: text(slot?.source) };
  if (!signed || signed.protocol !== "https:" || !STORAGE_HOST.test(signed.hostname) || !file.bucket) {
    throw new PublishFailure("site-refused", "VoxelShare gave storage Thingport won't send files to");
  }
  await checkpoint();
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const res = await fetchPublic(signed.href, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  // Its answer isn't read: let go, as one left unread holds on to its connection.
  await res?.body?.cancel().catch(() => undefined);
  if (!res?.ok) throw new PublishFailure("upload-failed", res ? `HTTP ${res.status}` : null, true);
  return file;
}

/** A picture, in a format its pages take (a JPEG where it's another), under a name as its page makes one: `/<folder>/
 *  <day>/<random>_<n>.<ext>`. */
async function uploadPicture(
  call: Call,
  bytes: Buffer,
  folder: string,
  n: number,
  checkpoint: () => Promise<void>,
): Promise<SiteFile> {
  const meta = await sharp(bytes)
    .metadata()
    .catch(() => null);
  if (!meta?.format) throw new PublishFailure("upload-failed", "A picture isn't one VoxelShare shows");
  const kept = PICTURE_TYPES[meta.format];
  const sent = kept ? bytes : await sharp(bytes).rotate().jpeg({ quality: 90 }).toBuffer();
  const ext = kept ? (meta.format === "jpeg" ? "jpg" : meta.format) : "jpg";
  const name = `/${folder}/${day()}/${randomUUID()}_${n}.${ext}`;
  return upload(call, sent, name, OP_IMAGE, kept ?? "image/jpeg", checkpoint);
}

/** The cover cut 4:3, as its page crops it, a JPEG. */
const coverCrop = (bytes: Buffer) =>
  sharp(bytes).rotate().resize(COVER.width, COVER.height, { fit: "cover" }).jpeg({ quality: 90 }).toBuffer();

// What its server asks of a profile's 3MF before it reads it as a Flashforge slicer's project: a slice_info whose
// header has an id (`uuid`), as the slicers write one. The 3MF check's copy (another project made one for a Flashforge
// printer) has no slice_info at all.
const CLIENT_TYPE = "X-BBL-Client-Type";
const CLIENT_VERSION = "X-BBL-Client-Version";

/** The 3MF with an id in its slice_info's header, where it has none: what it says otherwise is kept. */
async function withVoxelshareHeader(zip: JSZip, bytes: Buffer): Promise<Buffer> {
  const entry = entryNamed(zip, "Metadata/slice_info.config");
  const existing = entry ? await entry.async("string") : "";
  const header = /<header>[\s\S]*?<\/header>/.exec(existing)?.[0] ?? null;
  if (header && /<uuid\s+value="[^"]+"/.test(header)) return bytes;
  const uuid = `<uuid value="${randomUUID().replaceAll("-", "")}"/>`;
  let config: string;
  if (header) config = existing.replace(header, header.replace("</header>", `${uuid}</header>`));
  else {
    const root = (await entryNamed(zip, "3D/3dmodel.model")?.async("string")) ?? "";
    const version = /name="Application">\s*BambuStudio-([\d.]+)/i.exec(root)?.[1] ?? "";
    const made =
      `<header><header_item key="${CLIENT_TYPE}" value="slicer"/>` +
      `<header_item key="${CLIENT_VERSION}" value="${version}"/>${uuid}</header>`;
    config = /<config>/.test(existing)
      ? existing.replace(/<config>/, `<config>${made}`)
      : `<?xml version="1.0" encoding="UTF-8"?>\n<config>${made}</config>\n`;
  }
  zip.file(entry?.name ?? "Metadata/slice_info.config", config);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** A print profile as it goes up: its 3MF in its storage, its digest, the printers its server read off it, and its
 *  first plate's picture where the profile has none picked. */
type Profile = {
  file: SiteFile & { size: number };
  md5: string;
  devices: string;
  plate?: SiteFile;
};

/** The profile's 3MF as VoxelShare takes it (the 3MF check's copy for its printer, where one was needed, with an id in
 *  its header), in its storage, and read by its server, as its page has it read. `withPlate` puts its first plate's
 *  picture up too, for a profile with none picked. */
async function profileOf(
  call: Call,
  dir: string,
  plate: { id: string; filename: string; storagePath: string; sourcePath: string | null },
  printer: PublishInput["profiles"][number]["printer"],
  withPlate: boolean,
  checkpoint: () => Promise<void>,
): Promise<Profile> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await fs.copyFile(plateFileToPublish(plate), src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, voxelshareThreeMfRules, { printer });
  // One that's no project whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the printer's own included, so the file would go as another printer's:
  // nothing of it goes, as the wizard says to fix it there first.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) throw new PublishFailure("site-refused", `Fix ${plate.filename} in Flash Studio first (${left.problem})`);
  const read = await fs.readFile(fixed.written ? copy : src);
  const zip = await JSZip.loadAsync(read);
  const picture = withPlate
    ? (entryNamed(zip, "Metadata/plate_1.png") ?? entryNamed(zip, "Metadata/thumbnail.png"))
    : null;
  const plateBytes = picture ? await picture.async("nodebuffer") : null;
  const bytes = await withVoxelshareHeader(zip, read);
  const md5 = createHash("md5").update(bytes).digest("hex");
  const file = await upload(
    call,
    bytes,
    `/model/3mf/${day()}/${randomUUID()}.3mf`,
    OP_FILE,
    "application/octet-stream",
    checkpoint,
  );
  // Read by its server as its page has it read, before the profile is made: what it can't read as a project of a
  // Flashforge slicer, or the user has as a profile already, its page turns down.
  await checkpoint();
  const answer = await call("POST", "v3/model/3mf_extract", { ...file, md5 });
  const read3mf = isRecord(answer.data) ? answer.data : {};
  if (read3mf.orcaFlag !== 1) {
    throw new PublishFailure("site-refused", "VoxelShare didn't read a print profile's 3MF as a Flash Studio project");
  }
  if (read3mf.md5Flag === 1) {
    throw new PublishFailure(
      "site-refused",
      "A print profile's 3MF is one of your print profiles on VoxelShare already",
    );
  }
  return {
    file: { ...file, size: bytes.length },
    md5,
    devices: text(read3mf.deviceModels),
    ...(plateBytes ? { plate: await uploadPicture(call, plateBytes, "print_config/image", 0, checkpoint) } : {}),
  };
}

type State = {
  /** Whose account it's on there, by the account its sign-in names. */
  account?: string;
  /** Its category and the one above it, as its form sends them. */
  category?: { l1: number; l2: number };
  /** Its tags' ids, those of the model's tags it has. */
  tagIds?: number[];
  /** The model's pictures, and those put up for its print profiles, by picture id. */
  pictures?: Record<string, SiteFile>;
  profilePictures?: Record<string, SiteFile>;
  cover?: SiteFile;
  profiles?: Record<string, Profile>;
  /** The model's id on the site, once it's made, and its first profile's. */
  modelId?: string;
  firstProfileId?: string;
  /** The model was asked for: an answer that never came may still have made it, found by its cover (a file of this
   *  run's own, which its storage named) before it's asked for again. */
  creating?: true;
  /** It's submitted for review. */
  submitted?: true;
  /** Each further profile, by its plate, once it's on the model, and once its review has let it out. */
  added?: Record<string, { id: string; approved?: true }>;
  /** Each further profile asked for: an answer that never came may still have added it, found by its 3MF's digest on
   *  the model before it's asked for again. */
  adding?: Record<string, true>;
};

/** Its categories, as its upload form offers them: each top one, and those under it. */
async function categoryOptions(): Promise<PublishOptions["categories"]> {
  let answer: VoxelshareAnswer;
  try {
    answer = await voxelshareRequest("GET", "v3/model/category/recommend-list", {}, null);
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  const tops = Array.isArray(answer.data) ? answer.data : isRecord(answer.data) ? answer.data.items : null;
  if (!httpOk(answer) || answer.code !== CODE_OK || !Array.isArray(tops)) {
    throw new PublishFailure("site-unreachable", answer.message, true);
  }
  const options: PublishOptions["categories"] = [];
  for (const top of tops.filter(isRecord)) {
    const id = siteId(top.id);
    if (!id || !text(top.name)) continue;
    options.push({ id, name: text(top.name), parentId: null });
    for (const sub of (Array.isArray(top.children) ? top.children : []).filter(isRecord)) {
      if (siteId(sub.id) && text(sub.name)) options.push({ id: siteId(sub.id), name: text(sub.name), parentId: id });
    }
  }
  return options;
}

/** The ids of its tags named as the model's are, in any case: its form picks only tags it has, and it leaves out any
 *  other it's sent. */
async function tagIdsOf(call: Call, tags: string[], checkpoint: () => Promise<void>): Promise<number[]> {
  const ids = new Set<number>();
  for (const tag of tags) {
    const name = tag.trim().toLowerCase();
    if (!name) continue;
    await checkpoint();
    const found = itemsOf(await call("GET", "v3/model/tags", { name: tag.trim() })).find(
      (item) => text(item.name).trim().toLowerCase() === name,
    );
    const id = Number(siteId(found?.id));
    if (id) ids.add(id);
  }
  return [...ids];
}

// Pages of the user's own models or profiles looked through for one, at most: those made since sit before it.
const PAGE_SIZE = 20;
const PAGES_MAX = 25;
/** A search that went through its pages without reaching the list's end: it can't say the thing isn't there. */
const UNSURE = Symbol("unsure");

/** The first of the user's own models or profiles in `status` ("draft", "auditing", "published", "failed") that
 *  `matches`, as its profile page lists them, a page at a time until it's found or the list ends (null): UNSURE past
 *  its pages. A run stopped meanwhile asks for no more. */
async function ownListed(
  call: Call,
  kind: "model_list" | "print_configs",
  status: string,
  matches: (item: Record<string, unknown>) => boolean,
  checkpoint: () => Promise<void>,
): Promise<Record<string, unknown> | null | typeof UNSURE> {
  for (let pageNumber = 1; pageNumber <= PAGES_MAX; pageNumber++) {
    await checkpoint();
    const items = itemsOf(
      await call("GET", `v3/model/self/creator/${kind}`, { pageNumber, pageSize: PAGE_SIZE, status }),
    );
    const found = items.find(matches);
    if (found) return found;
    if (items.length < PAGE_SIZE) return null;
  }
  return UNSURE;
}

/** What a search found, or null where it reached the list's end without it. One that couldn't tell ends the run,
 *  rather than have it make or add again what may be there already. */
function seen(result: Record<string, unknown> | null | typeof UNSURE, what: string): Record<string, unknown> | null {
  if (result !== UNSURE) return result;
  throw new PublishFailure(
    "site-refused",
    `Thingport couldn't look through all your ${what} on VoxelShare: see them there`,
  );
}

/** Whether a picture's address is the file of its storage named `key`. */
const isFile = (value: unknown, key: string) => {
  const url = text(isRecord(value) ? value.url : value);
  return URL.canParse(url) && new URL(url).pathname === key;
};

/** Where a review stands: true once it's let through, false while it goes on; one turned down is the run's failure. */
async function reviewed(
  call: Call,
  shown: () => Promise<number | null>,
  kind: "model_list" | "print_configs",
  matches: (item: Record<string, unknown>) => boolean,
  checkpoint: () => Promise<void>,
): Promise<boolean> {
  if ((await shown()) === STATUS_SHOWN) return true;
  // Turned down, it's among those its profile page lists as failed, with why: one it can't find there is still in review.
  const failed = await ownListed(call, kind, "failed", matches, checkpoint);
  if (failed && failed !== UNSURE) throw new PublishFailure("rejected", text(failed.rejectReason).trim() || null);
  return false;
}

/** Waits on a review, the model's or a profile's: true once it's through, false while it's still going after this
 *  run's share of waiting. */
async function awaitReview(run: PublishRun, look: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + voxelshareReviewTiming.waitMs;
  for (;;) {
    if (await look()) return true;
    if (Date.now() >= until || !(await run.wait(voxelshareReviewTiming.pollMs))) return false;
  }
}

const statusOf = (answer: VoxelshareAnswer) =>
  isRecord(answer.data) && typeof answer.data.status === "number" ? answer.data.status : null;

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const token = await getUserVoxelshareToken(run.userId);
  if (!token) throw new PublishFailure("not-signed-in");
  const input = run.input;
  const state = run.state as State;
  // A draft holds only the first print profile: the rest aren't prepared or sent for one.
  const sending = input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;
  // What it kept is that account's: a try after another one's sign-in goes no further with it. By account, not
  // sign-in: a renewed one goes on.
  const account = voxelshareTokenAccount(token);
  if (state.account && account && state.account !== account) throw new PublishFailure("other-account");
  if (account) state.account = account;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      assetsPath: true,
      plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = VOXELSHARE_PUBLISH_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");
  if (input.source !== "original" && input.source !== "remix") {
    throw new PublishFailure("site-refused", "VoxelShare takes original models and remixes");
  }
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });
  const call = caller(run.userId, token, stillGoing);
  const privateFlag = input.visibility !== "public";

  if (!state.modelId) {
    if (!state.category) {
      const categories = await categoryOptions();
      const picked = categories.find((c) => c.id === input.categoryId);
      if (!picked) throw new PublishFailure("site-refused", "VoxelShare has no such category");
      state.category = picked.parentId
        ? { l1: Number(picked.parentId), l2: Number(picked.id) }
        : { l1: Number(picked.id), l2: 0 };
    }
    state.tagIds ??= await tagIdsOf(call, input.tags, checkpoint);
    await run.save({ state });

    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    state.pictures ??= {};
    for (const [i, id] of input.pictures.entries()) {
      if (state.pictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.pictures[id] = await uploadPicture(call, bytes, "model_image", i, checkpoint);
      await run.save({ state });
    }
    if (!state.cover) {
      const bytes = await coverCrop(await fs.readFile(previewImagePath(input.pictures[0], print.assetsPath)));
      state.cover = await upload(
        call,
        bytes,
        `/model/cover/${day()}/${randomUUID()}.jpg`,
        OP_IMAGE,
        "image/jpeg",
        checkpoint,
      );
      await run.save({ state });
    }
    state.profilePictures ??= {};
    for (const id of new Set(sending.flatMap((p) => p.pictures.slice(0, PROFILE_PICTURES_MAX)))) {
      if (state.profilePictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.profilePictures[id] = await uploadPicture(call, bytes, "print_config/image", 0, checkpoint);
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
          state.profiles[profile.plateId] = await profileOf(
            call,
            dir,
            plate,
            profile.printer,
            !profile.pictures.length,
            checkpoint,
          );
          await run.save({ state });
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // A try that asked for the model but had no answer: the draft with this run's cover (a file its storage named for
    // this run's upload alone) is the one it made, taken rather than made again.
    if (state.creating) {
      const cover = state.cover.key;
      const made = seen(
        await ownListed(call, "model_list", "draft", (item) => isFile(item.mainImage, cover), stillGoing),
        "drafts",
      );
      const id = siteId(made?.modelId);
      if (id) {
        state.modelId = id;
        const first = seen(
          await ownListed(call, "print_configs", "draft", (item) => isId(item.modelId, id), stillGoing),
          "draft print profiles",
        );
        state.firstProfileId = siteId(first?.id) || undefined;
        await run.drafted(editUrl(id));
        await run.save({ state });
      }
    }
  }

  const image = (file: SiteFile, aspectRatio: number) => ({ ...file, aspectRatio });
  /** A profile as its page sends one: its pictures those picked for it, else its first plate's, else the model's
   *  first; its description its title and then the model's, as its form asks for one. */
  const profileFields = (profile: PublishInput["profiles"][number], configId: string, op: number) => {
    const sent = state.profiles![profile.plateId];
    const picked = profile.pictures
      .slice(0, PROFILE_PICTURES_MAX)
      .map((id) => state.profilePictures![id])
      .filter(Boolean);
    const pictures = picked.length ? picked : [sent.plate ?? state.pictures![input.pictures[0]]];
    return {
      configId,
      name: profile.title,
      content: paragraphHtml(profile.title) + descriptionHtml(input.description),
      mainImage: image(pictures[0], PICTURE_RATIO),
      images: pictures.map((picture) => image(picture, PICTURE_RATIO)),
      tmfFile: sent.file,
      lang: LANG,
      md5: sent.md5,
      deviceModels: sent.devices,
      privateFlag,
      userOpStatus: op,
    };
  };
  const [first, ...rest] = sending;
  /** The model as its page sends it: its cover crop the first of its pictures, as its form puts it. */
  const modelFields = () => ({
    modelName: input.title,
    content: descriptionHtml(input.description),
    mainImage: image(state.cover!, COVER_RATIO),
    images: [
      image(state.cover!, COVER_RATIO),
      ...input.pictures.map((id) => image(state.pictures![id], PICTURE_RATIO)),
    ],
    lang: LANG,
    l1Cate: state.category!.l1,
    l2Cate: state.category!.l2,
    license,
    privateFlag,
    // Its form's own answers where Thingport doesn't ask: not made with AI, safe for work.
    aigc: input.aiGenerated ?? false,
    nsfw: false,
    tags: state.tagIds!.map((id) => ({ id })),
    sourceFiles: [],
    ...(input.source === "remix" && input.originalUrl ? { sourceInfo: { url: input.originalUrl } } : {}),
  });

  if (!state.modelId) {
    state.creating = true;
    await run.save({ state, step: "draft" });
    const created = await call("POST", "v3/model/publish", {
      ...modelFields(),
      userOpStatus: OP_DRAFT,
      publishTime: Math.floor(Date.now() / 1000),
      printConfig: profileFields(first, "", OP_DRAFT),
    });
    const id = idIn(created, "modelId");
    if (!id) throw new PublishFailure("site-refused", "VoxelShare made no model");
    state.modelId = id;
    state.firstProfileId = idIn(created, "configId") || undefined;
    // Its draft kept first, as the run's link: a Stop that came while it was made ends the run at the save.
    await run.drafted(editUrl(id));
    await run.save({ state });
  } else await run.drafted(editUrl(state.modelId));

  if (input.visibility === "draft") return { url: editUrl(state.modelId), externalId: null, draft: true };
  const modelId = state.modelId;

  if (!state.submitted) {
    // Its first profile's id, where the answer that made the draft didn't give it.
    if (!state.firstProfileId) {
      const found = seen(
        await ownListed(call, "print_configs", "draft", (item) => isId(item.modelId, modelId), stillGoing),
        "draft print profiles",
      );
      state.firstProfileId = siteId(found?.id) || undefined;
    }
    if (!state.firstProfileId) throw new PublishFailure("site-refused", "VoxelShare lost the draft's print profile");
    await run.save({ state, step: "reviewing" });
    // Submitted as its form submits a draft, once a time: asking again sends the same.
    await call("POST", "v3/model/publish", {
      id: modelId,
      ...modelFields(),
      userOpStatus: OP_SUBMIT,
      printConfig: profileFields(first, state.firstProfileId, OP_SUBMIT),
    });
    state.submitted = true;
    await run.save({ state, status: "reviewing" });
  }

  // The rest of its profiles, each added to it now: it takes them in review, each to be reviewed on its own.
  state.added ??= {};
  state.adding ??= {};
  for (const [i, profile] of rest.entries()) {
    if (state.added[profile.plateId]) continue;
    await run.save({ state, step: `profile ${i + 2} of ${input.profiles.length}` });
    const md5 = state.profiles![profile.plateId].md5;
    // The profiles this run has on the model already: another plate's 3MF can be the same bytes, so its digest alone
    // doesn't tell them apart.
    const taken = new Set([state.firstProfileId, ...Object.values(state.added).map((entry) => entry.id)]);
    const onModel = (item: Record<string, unknown>) =>
      isId(item.modelId, modelId) && item.md5 === md5 && !taken.has(siteId(item.id));
    // One asked for before, with no answer: the profile on the model with its 3MF that isn't one of those is the one it
    // added, taken rather than added again.
    if (state.adding[profile.plateId]) {
      let unsure = false;
      for (const status of ["auditing", "published", "failed"]) {
        const found = await ownListed(call, "print_configs", status, onModel, stillGoing);
        if (found === UNSURE) unsure = true;
        else if (siteId(found?.id)) {
          state.added[profile.plateId] = { id: siteId(found!.id) };
          break;
        }
      }
      if (!state.added[profile.plateId]) seen(unsure ? UNSURE : null, "print profiles");
    }
    if (!state.added[profile.plateId]) {
      state.adding[profile.plateId] = true;
      await run.save({ state });
      const added = await call("POST", "v3/model/print_config/add", {
        ...profileFields(profile, "", OP_SUBMIT),
        modelId,
      });
      const id = idIn(added, "configId");
      if (!id) throw new PublishFailure("site-refused", "VoxelShare added no print profile");
      state.added[profile.plateId] = { id };
    }
    await run.save({ state, status: "reviewing" });
  }

  // Private or public, it's checked first; its page is there once it's out.
  const modelOut = () =>
    reviewed(
      call,
      async () => statusOf(await call("GET", "v3/model/detail/info", { modelId })),
      "model_list",
      (item) => isId(item.modelId, modelId),
      stillGoing,
    );
  if (!(await awaitReview(run, modelOut))) return "pending";
  const page = voxelshareModelUrl(modelId);
  await run.published(page);

  // Then each further profile's own review, which the run waits for as it does the model's.
  for (const [i, profile] of rest.entries()) {
    const entry = state.added[profile.plateId];
    if (entry.approved) continue;
    await run.save({ state, step: `profile ${i + 2} of ${input.profiles.length}`, status: "reviewing" });
    const profileOut = () =>
      reviewed(
        call,
        async () => statusOf(await call("GET", "v3/model/detail/print_config_detail", { id: entry.id })),
        "print_configs",
        (item) => isId(item.id, entry.id),
        stillGoing,
      );
    if (!(await awaitReview(run, profileOut))) return "pending";
    entry.approved = true;
    await run.save({ state, status: "running" });
  }
  return { url: page, externalId: modelId, draft: false };
}

export const voxelsharePublisher: ProviderPublisher = {
  options: async () => ({ categories: await categoryOptions(), licenses: Object.keys(VOXELSHARE_PUBLISH_LICENSES) }),
  signedIn: async (userId) => Boolean(await getUserVoxelshareToken(userId)),
  publish,
};
