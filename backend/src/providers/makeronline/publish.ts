// Publishing a model to MakerOnline, through what its upload page (/upload) calls on its API, as the user, with the
// sign-in imports use: no Risk-Token, which only its downloads ask for. Each file goes to its API as a form. Each print
// profile is an Anycubic Slicer Next project for an Anycubic printer, which its servers read (slicing it) before it's
// sent; the model is made with the first one and the rest added to it. A private model is there at once, a public one
// once its review is through. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { readMetadata } from "../../adapter/xml";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { previewImagePath } from "../../services/previewImageService";
import {
  descriptionHtml,
  descriptionHtmlWithin,
  htmlTextLength,
  paragraphHtml,
} from "../../services/publish/description";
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
import { readZipEntry } from "../../utils/zipReader";
import { MakeronlineAuthError, makeronlineModelUrl, makeronlineRequest, type MakeronlineAnswer } from "./api";
import { MAKERONLINE_PUBLISH_LICENSES } from "./license";
import manifest from "./manifest.generated";
import { getUserMakeronlineToken, markMakeronlineTokenRejected, normalizeMakeronlineToken } from "./session";
import { makeronlineThreeMfRules } from "./threeMfRules";

const log = createLogger("publish");
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on its servers reading a 3MF, and on a review before it gives way to the runs behind it, and
 *  between looks at each. */
export const makeronlineTiming = {
  readWaitMs: 5 * 60_000,
  readPollMs: 3_000,
  reviewWaitMs: 5 * 60_000,
  reviewPollMs: 30_000,
};

const CODE_OK = 0;
// A model's state there, as its uploads page files them.
const IN_REVIEW = 0;
const LIVE = 1;
const REJECTED = 2;
// What each upload is for (`scene_type`), as its page sends them: the model's pictures, a profile's 3MF, its pictures.
const SCENE_PICTURE = 2;
const SCENE_PROFILE = 5;
const SCENE_PROFILE_PICTURE = 6;
// Who may see it (`permissions`), and what it's printed on (`print_types`): FDM, as a 3MF profile is.
const PUBLIC = 1;
const PRIVATE = 2;
const FDM = 1;
// The formats its picture uploads are kept in: anything else goes as a JPEG.
const PICTURE_TYPES: Record<string, string> = { jpeg: "jpg", png: "png" };
// Characters a profile's file name may have.
const FILE_NAME_MAX = 150;
// Characters of text a profile's description may have, as its form counts them.
const PROFILE_DESC_MAX = 1000;
// The most of a 3MF's settings, and of a plate's picture, read out of it: one bigger is left unread.
const SETTINGS_LIMIT = 8 * 1024 * 1024;
const PLATE_PICTURE_LIMIT = 8 * 1024 * 1024;
// What its page sends of a print profile's 3MF, of what it and its servers' read of it say: only these, only where set.
const PRINT_FILE_KEYS = [
  "file_name",
  "file_size",
  "url",
  "simple_url",
  "thumbnail",
  "self_model",
  "printers",
  "nozzle",
  "layer",
  "plates",
  "parse_type",
] as const;

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** One of its ids, as text: its answers give them as numbers. */
const siteId = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : typeof value === "string" && /^\d{1,20}$/.test(value)
      ? value
      : "";
const httpsUrl = (value: unknown) => {
  const url = text(value);
  return URL.canParse(url) && new URL(url).protocol === "https:" ? url : "";
};
/** A setting its project gives as a list or as text with commas. */
const firstOf = (value: unknown) => (Array.isArray(value) ? text(value[0]) : (text(value).split(",")[0] ?? "")).trim();

/** Its draft in its upload form, where the user finishes it. */
const editUrl = (id: string) => `${manifest.site}/en/upload?id=${id}`;

/** One call to its API, as the user: a done answer, or the failure it is. */
type Call = (
  method: "GET" | "POST",
  apiPath: string,
  body?: Record<string, unknown> | FormData,
  timeoutMs?: number,
) => Promise<MakeronlineAnswer>;

function caller(userId: string, token: string): Call {
  return async (method, apiPath, body, timeoutMs) => {
    let answer: MakeronlineAnswer;
    try {
      answer = await makeronlineRequest(method, apiPath, body ?? null, token, timeoutMs);
    } catch (err) {
      if (err instanceof MakeronlineAuthError) {
        await markMakeronlineTokenRejected(userId, token);
        throw new PublishFailure("not-signed-in");
      }
      // Tried again as the site out of reach, its cause kept in the log: the run logs only what isn't a PublishFailure.
      log.warn("a MakerOnline request failed", { path: apiPath, error: err });
      throw new PublishFailure("site-unreachable", null, true);
    }
    // Its own failures come as a code other than 0; an HTTP failure is one whatever its body says.
    if (answer.status >= 500 || answer.code === null) throw new PublishFailure("site-unreachable", null, true);
    if (answer.status < 200 || answer.status >= 300 || answer.code !== CODE_OK) {
      throw new PublishFailure("site-refused", answer.message ?? `HTTP ${answer.status}, code ${answer.code}`);
    }
    return answer;
  };
}

/** A file as its API keeps it: where it's had from, its smaller picture where it's one, and the key its other calls
 *  name it by. */
type Uploaded = { url: string; thumbnail: string; key: string };

/** Sends a file for `scene`, as its page does. `checkpoint` (the run's save) comes first, so a run cancelled meanwhile
 *  sends no more. */
async function upload(
  call: Call,
  bytes: Buffer,
  name: string,
  scene: number,
  checkpoint: () => Promise<void>,
  extra: Record<string, string> = {},
): Promise<Uploaded> {
  await checkpoint();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), name);
  form.append("scene_type", String(scene));
  for (const [key, value] of Object.entries(extra)) form.append(key, value);
  const answer = await call("POST", "/file/upload", form, UPLOAD_TIMEOUT_MS);
  const data = isRecord(answer.data) ? answer.data : {};
  const url = httpsUrl(data.url);
  const key = text(data.key);
  if (!url || !/^[\w-]{1,64}$/.test(key))
    throw new PublishFailure("upload-failed", "MakerOnline kept no address for a file");
  return { url, thumbnail: httpsUrl(data.thumbnail_url), key };
}

/** A picture, in a format its pages keep (a JPEG where it's another): none for one that doesn't read as a picture, as
 *  only the caller knows whether that's worth failing for. */
async function uploadPicture(
  call: Call,
  bytes: Buffer,
  name: string,
  scene: number,
  checkpoint: () => Promise<void>,
): Promise<Uploaded | null> {
  let picture: { sent: Buffer; ext: string };
  try {
    const { format } = await sharp(bytes).metadata();
    if (!format) return null;
    const kept = PICTURE_TYPES[format];
    picture = kept
      ? { sent: bytes, ext: kept }
      : { sent: await sharp(bytes).rotate().jpeg({ quality: 90 }).toBuffer(), ext: "jpg" };
  } catch {
    // sharp turns down an empty buffer as it's given one, before reading it.
    return null;
  }
  return upload(call, picture.sent, `${name}.${picture.ext}`, scene, checkpoint);
}

/** A picture the user picked that doesn't read as one fails the run: it isn't left out unsaid. */
const notShown = (): never => {
  throw new PublishFailure("upload-failed", "A picture isn't one MakerOnline shows");
};

/** A picture as its form sends one: the first is the model's cover. */
const pictureField = (picture: Uploaded, i: number) => ({
  url: picture.url,
  thumbnail_url: picture.thumbnail,
  is_main: i === 0 ? 1 : 0,
});

/** The first plate the project lists that has a picture: its picture's entry. */
function firstPlatePicture(xml: string): string | null {
  const plates: { id: number; picture: string }[] = [];
  for (const [, body] of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/gi)) {
    const at = body.search(/<model_instance/i);
    const meta = readMetadata(at >= 0 ? body.slice(0, at) : body);
    const id = Number.parseInt(meta.plater_id ?? "", 10);
    if (id > 0 && meta.thumbnail_file) plates.push({ id, picture: meta.thumbnail_file });
  }
  return plates.toSorted((a, b) => a.id - b.id)[0]?.picture ?? null;
}

/** A print profile's 3MF as it went up: what its page reads off it, and its first plate's picture there. */
type Sent = {
  key: string;
  url: string;
  fileName: string;
  size: number;
  layer: number | null;
  nozzle: string;
  picture: Uploaded | null;
};

/** The profile's 3MF as MakerOnline takes it (the 3MF check's copy for the Anycubic printer, where one was needed), and
 *  its first plate's picture, sent. What its page would turn down isn't. */
async function sendProfile(
  call: Call,
  dir: string,
  plate: { id: string; filename: string; storagePath: string; sourcePath: string | null },
  printer: PublishInput["profiles"][number]["printer"],
  checkpoint: () => Promise<void>,
): Promise<Sent> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await fs.copyFile(plateFileToPublish(plate), src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, makeronlineThreeMfRules, { printer });
  // One that's no project whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the Anycubic one included, and its servers would fail it.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) {
    throw new PublishFailure("site-refused", `Fix ${plate.filename} in Anycubic Slicer Next first (${left.problem})`);
  }
  const sent = fixed.written ? copy : src;
  const bytes = await fs.readFile(sent);
  // Each entry read up to a cap, in any case as the 3MF check reads them: one packed small can unpack to far more.
  const entry = (name: string, limit: number) => readZipEntry(sent, name, limit, { ignoreCase: true });
  const settings: unknown = JSON.parse(
    (await entry("Metadata/project_settings.config", SETTINGS_LIMIT))?.toString("utf8") ?? "{}",
  );
  const project = isRecord(settings) ? settings : {};
  // What its page asks of a profile before it takes one: a project for an Anycubic printer, or one Anycubic Slicer
  // Next marks as its own.
  const marked = (await entry("Metadata/slice_info.config", SETTINGS_LIMIT))?.toString("utf8").includes("ACNEXT");
  if (!text(project.printer_model).includes("Anycubic") && !marked) {
    throw new PublishFailure("site-refused", "MakerOnline takes print profiles for Anycubic printers only");
  }
  const base = plate.filename.replace(/\.3mf$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  const fileName = `${base.slice(0, FILE_NAME_MAX - 4)}.3mf`;
  // Its plate's picture first, its 3MF last: one cut short is tried again whole, and so sends again only what's small.
  const at = firstPlatePicture((await entry("Metadata/model_settings.config", SETTINGS_LIMIT))?.toString("utf8") ?? "");
  // One past its cap, unreadable, or that doesn't read as a picture goes without one.
  const read = at ? await entry(at, PLATE_PICTURE_LIMIT).catch(() => null) : null;
  const picture = read ? await uploadPicture(call, read, "plate_1", SCENE_PROFILE_PICTURE, checkpoint) : null;
  // A project its page reads as Anycubic Slicer Next's, as every copy is: its plates come with it.
  const file = await upload(call, bytes, fileName, SCENE_PROFILE, checkpoint, { is_plate: "1" });
  const layer = Number.parseFloat(firstOf(project.layer_height));
  return {
    key: file.key,
    url: file.url,
    fileName,
    size: bytes.length,
    layer: Number.isFinite(layer) && layer > 0 ? layer : null,
    nozzle: firstOf(project.nozzle_diameter),
    picture,
  };
}

/** Why its servers couldn't read a 3MF, as its page shows it: what they said, and each plate's warning. */
function readFailure(fileName: string, reason: unknown): string {
  const said = (isRecord(reason) ? text(reason.error_string) : text(reason)).trim();
  const plates = (isRecord(reason) && Array.isArray(reason.sliced_plates) ? reason.sliced_plates : [])
    .filter(isRecord)
    .map((p) => [text(p.plate_index) && `plate ${text(p.plate_index)}`, text(p.warning_message).trim()].filter(Boolean))
    .filter((p) => p.length)
    .map((p) => p.join(": "));
  return [`MakerOnline couldn't read ${fileName}`, said, ...plates].filter(Boolean).join(". ");
}

/** The print profile's 3MF as its servers read it, waited on as its page does: the entry its form sends for it. */
async function readBySite(call: Call, run: PublishRun, sent: Sent): Promise<Record<string, unknown>> {
  const until = Date.now() + makeronlineTiming.readWaitMs;
  for (;;) {
    await run.save({ step: "reading" });
    const answer = await call("POST", "/file/parse-info", { file_type: 1, file_key: [sent.key] });
    const entry = isRecord(answer.data) ? answer.data[sent.key] : null;
    const read: Record<string, unknown> = isRecord(entry) ? entry : {};
    if (read.result === "parseFail") throw new PublishFailure("site-refused", readFailure(sent.fileName, read.reason));
    if (read.result === "parseSuccess") {
      // As its page puts it together: its servers' read, the upload's, and its own read of the project.
      const nozzle = firstOf(read.nozzle) || sent.nozzle;
      const plates = Array.isArray(read.plates) ? read.plates.filter(isRecord) : [];
      const whole: Record<string, unknown> = {
        ...read,
        file_name: sent.fileName,
        file_size: sent.size,
        url: sent.url,
        self_model: 1,
        layer: sent.layer ?? (typeof plates[0]?.layer === "number" ? plates[0].layer : null),
        nozzle,
      };
      return Object.fromEntries(PRINT_FILE_KEYS.filter((key) => whole[key]).map((key) => [key, whole[key]]));
    }
    // Still reading: tried again after a while, a try that's waited long enough ends to be tried again later.
    if (Date.now() >= until) {
      throw new PublishFailure("site-refused", `MakerOnline didn't finish reading ${sent.fileName}`, true);
    }
    await run.wait(makeronlineTiming.readPollMs);
  }
}

// Pages of the user's own models looked through for one, at most: those made since sit before it.
const PAGE_SIZE = 20;
const PAGES_MAX = 20;
/** A search that went through its pages without reaching the list's end: it can't say the thing isn't there. */
const UNSURE = Symbol("unsure");
// The user's own lists, as its uploads page asks for them: every model sent, or the drafts.
const LIST_SENT = -1;
const LIST_DRAFTS = 3;

/** The user's own models (sent, or drafts) that `match`, as its uploads page lists them, newest first, a page at a
 *  time until one's found or the list ends: UNSURE past its pages, or for a page it can't read. */
async function ownListed(
  call: Call,
  list: number,
  matches: (item: Record<string, unknown>) => boolean,
  checkpoint: () => Promise<void>,
): Promise<Record<string, unknown>[] | typeof UNSURE> {
  for (let page = 1; page <= PAGES_MAX; page++) {
    await checkpoint();
    const answer = await call("GET", `/user/personal/index?page=${page}&page_size=${PAGE_SIZE}&status=${list}&sort=1`);
    const items: unknown[] | null = isRecord(answer.data) && Array.isArray(answer.data.data) ? answer.data.data : null;
    if (!items) return UNSURE;
    const found = items.filter(isRecord).filter(matches);
    if (found.length) return found;
    // A row it can't read may be the one looked for.
    if (!items.every(isRecord)) return UNSURE;
    if (items.length < PAGE_SIZE) return [];
  }
  return UNSURE;
}

const unsure = () =>
  new PublishFailure("site-refused", "Thingport couldn't look through all your models on MakerOnline: see them there");
const unsureProfiles = () =>
  new PublishFailure(
    "site-refused",
    "Thingport couldn't read the model's print profiles on MakerOnline: see them there",
  );

/** A picture of its own by the name its API stored it under, whichever copy an address is of: its lists name the
 *  cover by its smaller one (`…_thumbnail.jpg`). */
const pictureName = (url: string) =>
  (new URL(url).pathname.split("/").pop() ?? "").replace(/\.[^.]+$/, "").replace(/_thumbnail$/, "");

/** Waits on a review: true once `look` says it's through, false while it's still going after this run's share of
 *  waiting. */
async function awaitReview(run: PublishRun, look: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + makeronlineTiming.reviewWaitMs;
  for (;;) {
    if (await look()) return true;
    if (Date.now() >= until || !(await run.wait(makeronlineTiming.reviewPollMs))) return false;
  }
}

/** Why its review turned the model down, as its uploads page shows it (`review_msg`): none where it gives none, or
 *  can't be read, as the model is turned down whatever it says. */
async function rejection(call: Call, modelId: string): Promise<string | null> {
  try {
    const answer = await call("GET", `/user/personal/review?id=${modelId}`);
    return (isRecord(answer.data) ? text(answer.data.review_msg) : "").trim() || null;
  } catch (err) {
    if (err instanceof PublishFailure && err.code === "not-signed-in") throw err;
    return null;
  }
}

type State = {
  /** Whose account it's on there, by the user id its sign-in names. */
  account?: string;
  /** The model's pictures, and those picked for its print profiles, by picture id, as its API keeps them. */
  pictures?: Record<string, Uploaded>;
  profilePictures?: Record<string, Uploaded>;
  /** Each print profile's 3MF as it went up, and its servers' read of it, by its plate. */
  sent?: Record<string, Sent>;
  read?: Record<string, Record<string, unknown>>;
  /** The model's id on the site, once it's made, and whether it's out. */
  modelId?: string;
  live?: true;
  /** The model was asked for: an answer that never came may still have made it, found by its cover (a picture of this
   *  run's own) before it's asked for again. */
  creating?: true;
  /** Each further profile's id once it's added, by its plate; and those asked for with the profiles there before. */
  added?: Record<string, string>;
  adding?: Record<string, { before: string[] }>;
};

/** Its categories, as its upload form offers them: each top one, and those under it. */
async function categoryOptions(): Promise<PublishOptions["categories"]> {
  let answer: MakeronlineAnswer;
  try {
    answer = await makeronlineRequest("GET", "/category/options", null, null);
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  const tops = Array.isArray(answer.data) ? answer.data.filter(isRecord) : [];
  if (answer.code !== CODE_OK || !tops.length) throw new PublishFailure("site-unreachable", answer.message, true);
  const options: PublishOptions["categories"] = [];
  for (const top of tops) {
    const id = siteId(top.id);
    if (!id || !text(top.name)) continue;
    options.push({ id, name: text(top.name), parentId: null });
    for (const sub of (Array.isArray(top.children) ? top.children : []).filter(isRecord)) {
      if (siteId(sub.id) && text(sub.name)) options.push({ id: siteId(sub.id), name: text(sub.name), parentId: id });
    }
  }
  return options;
}

/** The user's sign-in there, where it names whose account it is: what a run keeps is that account's, so one that names
 *  none publishes nothing. */
async function accountSignIn(userId: string): Promise<{ token: string; account: string } | null> {
  const token = await getUserMakeronlineToken(userId);
  const account = token ? normalizeMakeronlineToken(token)?.userId : null;
  return token && account ? { token, account } : null;
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const signIn = await accountSignIn(run.userId);
  if (!signIn) throw new PublishFailure("not-signed-in");
  const { token, account } = signIn;
  const input = run.input;
  const state = run.state as State;
  const draft = input.visibility === "draft";
  const isPublic = input.visibility === "public";
  // A draft holds only the first print profile: the rest aren't prepared or sent for one.
  const sending = draft ? input.profiles.slice(0, 1) : input.profiles;
  // What it kept is that account's: a try after another one's sign-in goes no further with it. By account, not
  // sign-in: a renewed one goes on.
  if (state.account && state.account !== account) throw new PublishFailure("other-account");
  state.account = account;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      assetsPath: true,
      plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = MAKERONLINE_PUBLISH_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");
  if (input.source !== "original" && input.source !== "remix") {
    throw new PublishFailure("site-refused", "MakerOnline takes original models and remixes");
  }
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });
  const call = caller(run.userId, token);

  if (!state.modelId) {
    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    state.pictures ??= {};
    for (const [i, id] of input.pictures.entries()) {
      if (state.pictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.pictures[id] =
        (await uploadPicture(call, bytes, `picture-${i + 1}`, SCENE_PICTURE, checkpoint)) ?? notShown();
      await run.save({ state });
    }
    state.profilePictures ??= {};
    for (const id of new Set(sending.flatMap((p) => p.pictures))) {
      if (state.profilePictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.profilePictures[id] =
        (await uploadPicture(call, bytes, "profile-picture", SCENE_PROFILE_PICTURE, checkpoint)) ?? notShown();
      await run.save({ state });
    }
    state.sent ??= {};
    if (sending.some((p) => !state.sent![p.plateId])) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
      try {
        for (const profile of sending) {
          if (state.sent[profile.plateId]) continue;
          const plate = print.plates.find((p) => p.id === profile.plateId);
          if (!plate) throw new PublishFailure("profile-gone");
          state.sent[profile.plateId] = await sendProfile(call, dir, plate, profile.printer, checkpoint);
          await run.save({ state });
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    // Each read by its servers before anything is made of them: one they can't read fails the run with nothing made.
    state.read ??= {};
    for (const profile of sending) {
      if (state.read[profile.plateId]) continue;
      state.read[profile.plateId] = await readBySite(call, run, state.sent[profile.plateId]);
      await run.save({ state });
    }

    // A try that asked for the model but had no answer: the model with this run's cover (a picture its API stored for
    // this run's upload alone) is the one it made, taken rather than made again.
    if (state.creating) {
      const cover = pictureName(state.pictures[input.pictures[0]].url);
      const shows = (item: Record<string, unknown>) =>
        [item.main_image, item.main_thumb_image].some((url) => httpsUrl(url) && pictureName(text(url)) === cover);
      const found = await ownListed(call, draft ? LIST_DRAFTS : LIST_SENT, shows, stillGoing);
      if (found === UNSURE) throw unsure();
      const id = siteId(found[0]?.mold_id);
      // Its row found but its id unreadable: it's there, so it isn't made again.
      if (found.length && !id) throw unsure();
      if (id) {
        state.modelId = id;
        await run.save({ state });
      }
    }
  }

  /** A profile as its form sends one: its pictures those picked for it, else its plate's, else the model's cover; its
   *  description its title and then as much of the model's as its form takes. */
  const profileFields = (profile: PublishInput["profiles"][number]) => {
    const picked = profile.pictures.map((id) => state.profilePictures![id]).filter(Boolean);
    const plate = state.sent![profile.plateId].picture;
    const shown = picked.length ? picked : [plate ?? state.pictures![input.pictures[0]]];
    const title = paragraphHtml(profile.title);
    return {
      print_files: [state.read![profile.plateId]],
      print_images: shown.map(pictureField),
      print_title: profile.title,
      print_desc: title + descriptionHtmlWithin(input.description, PROFILE_DESC_MAX - htmlTextLength(title)),
    };
  };
  const [first, ...rest] = sending;

  if (!state.modelId) {
    state.creating = true;
    await run.save({ state, ...(draft ? { step: "draft" } : {}) });
    const made = await call("POST", draft ? "/mold/save-draft" : "/mold/create", {
      source: input.source === "remix" ? 2 : 1,
      ai_help: input.aiGenerated ? 1 : 0,
      license,
      original_link: input.source === "remix" ? (input.originalUrl ?? "") : "",
      is_anycubic_life_hacks: 0,
      images: input.pictures.map((id, i) => pictureField(state.pictures![id], i)),
      title: input.title,
      category_id: Number(input.categoryId),
      tags: input.tags.map((tag) => tag.trim()).filter(Boolean),
      // A draft is its owner's alone until it's finished there.
      permissions: isPublic ? PUBLIC : PRIVATE,
      print_types: [FDM],
      desc: descriptionHtml(input.description),
      is_adult_nsfw: 0,
      is_sync: 0,
      is_related_kits: 0,
      store_kit_ids: [],
      print_file_type: 1,
      parse_type: 1,
      ...profileFields(first),
      files: [],
      exclusive_type: 0,
      is_free: 1,
    });
    const data = isRecord(made.data) ? made.data : {};
    const id = siteId(data.id);
    // An answer without the model's id is as good as lost: tried again, the model is looked for before it's made again.
    if (!id) throw new PublishFailure("site-refused", "MakerOnline made no model", true);
    state.modelId = id;
    if (data.status === LIVE) state.live = true;
  }
  const modelId = state.modelId;
  const page = makeronlineModelUrl(modelId);
  // Its link kept first, a draft's in its upload form, a model's page as soon as it's out (until then the user's to see
  // to there): a Stop that came while it was made ends the run at the save.
  if (draft) await run.drafted(editUrl(modelId));
  else if (state.live) await run.published(page);
  else await run.drafted(page);
  await run.save({ state });
  if (draft) return { url: editUrl(modelId), externalId: null, draft: true };

  // The rest of its profiles, each added to it.
  state.added ??= {};
  for (const [i, profile] of rest.entries()) {
    if (state.added[profile.plateId]) continue;
    // A list it can't read, or a row of it, may hold the profile looked for or one there before: nothing more is added
    // on it.
    const listed = async () => {
      await stillGoing();
      const answer = await call("GET", `/mold/print-profiles?mold_id=${modelId}`);
      if (!Array.isArray(answer.data) || !answer.data.every(isRecord)) throw unsureProfiles();
      return answer.data.filter(isRecord);
    };
    // One asked for before, with no answer: a profile of its title that wasn't there then is the one it added, taken
    // rather than added again.
    const asked = state.adding?.[profile.plateId];
    if (asked) {
      const before = new Set(asked.before);
      const earlier = (await listed()).find(
        (p) => text(p.title) === profile.title && siteId(p.id) && !before.has(siteId(p.id)),
      );
      if (earlier) {
        state.added[profile.plateId] = siteId(earlier.id);
        await run.save({ state });
        continue;
      }
    }
    const there = await listed();
    state.adding = { ...state.adding, [profile.plateId]: { before: there.map((p) => siteId(p.id)).filter(Boolean) } };
    await run.save({ state, step: `profile ${i + 2} of ${sending.length}` });
    const added = await call("POST", "/print-profile/create", { mold_id: Number(modelId), ...profileFields(profile) });
    const id = siteId(isRecord(added.data) ? added.data.id : null);
    if (!id) throw new PublishFailure("site-refused", "MakerOnline added no print profile");
    state.added[profile.plateId] = id;
    await run.save({ state });
  }

  if (!state.live) {
    await run.save({ state, step: "reviewing", status: "reviewing" });
    // Its owner's read of the model: out, still in review, or turned down.
    const look = async () => {
      await stillGoing();
      const info = (await call("GET", `/mold/edit-info?id=${modelId}`)).data;
      const record = isRecord(info) ? info : {};
      if (record.is_offline === 1) throw new PublishFailure("site-refused", "MakerOnline has taken the model offline");
      if (record.status === REJECTED) throw new PublishFailure("rejected", await rejection(call, modelId));
      // A state it can't read isn't an end: it's looked at again.
      if (record.status === IN_REVIEW || typeof record.status !== "number") return false;
      if (record.status !== LIVE)
        throw new PublishFailure("site-refused", "MakerOnline didn't take the model for review");
      return true;
    };
    if (!(await awaitReview(run, look))) return "pending";
    state.live = true;
    await run.save({ state });
    await run.published(page);
  }
  return { url: page, externalId: modelId, draft: false };
}

export const makeronlinePublisher: ProviderPublisher = {
  options: async () => ({
    categories: await categoryOptions(),
    licenses: Object.keys(MAKERONLINE_PUBLISH_LICENSES),
  }),
  signedIn: async (userId) => Boolean(await accountSignIn(userId)),
  publish,
};
