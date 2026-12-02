// Publishing a model to Snapmaker Space, through what its upload page (/creator/upload) calls on its API, as the user,
// with the sign-in imports use. Each file goes to its storage at an address it signs. Each print profile is a 3MF for
// the Snapmaker U1, the only printer its page takes one for, sent with what its page reads off it: its plates, their
// pictures and its nozzles. One call makes the model with every profile, a draft or submitted for review, and the run
// waits on the model's review and each profile's. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { readMetadata } from "../../adapter/xml";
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
import { readZipEntry } from "../../utils/zipReader";
import { SnapmakerAuthError, snapmakerModelUrl, snapmakerRequest, type SnapmakerAnswer } from "./api";
import { SNAPMAKER_PUBLISH_LICENSES } from "./license";
import manifest from "./manifest.generated";
import { getUserSnapmakerToken, markSnapmakerTokenRejected, normalizeSnapmakerToken } from "./session";
import { snapmakerThreeMfRules } from "./threeMfRules";

const log = createLogger("publish");
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
const BLOCKLIST_TIMEOUT_MS = 15_000;
/** How long a run waits on a review before it gives way to the runs behind it, and between looks. */
export const snapmakerReviewTiming = { waitMs: 5 * 60_000, pollMs: 30_000 };

const CODE_OK = 200;
// A model's or a profile's state there.
const DRAFT = 10;
const PENDING = 20;
const PUBLISHED = 30;
const REJECTED = 40;
// What it says of a model gone from it since, as Thingport puts it.
const GONE: Record<number, string> = {
  50: "Snapmaker Space has deleted the model",
  60: "Snapmaker Space has taken the model offline",
};
const PROFILE_GONE: Record<number, string> = {
  50: "Snapmaker Space has deleted one of the model's print profiles",
  60: "Snapmaker Space has taken one of the model's print profiles offline",
};
// Where its storage files each upload (`useType`): pictures, shown by anyone, and model files, kept private.
const PICTURE = "snapmaker/model";
const MODEL_FILE = "snapmaker/model-file";
// The formats its picture uploads take: anything else goes as a JPEG.
const PICTURE_TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif" };
// A tag shorter than this its form won't take.
const TAG_MIN = 2;
// Characters a profile's file name may have.
const FILE_NAME_MAX = 150;
// The most of a 3MF's settings, and of a plate's picture, read out of it: one bigger is left unread.
const SETTINGS_LIMIT = 8 * 1024 * 1024;
const PLATE_PICTURE_LIMIT = 8 * 1024 * 1024;
// The printer its page takes a profile for, by the name the profile's project gives it.
const PRINTER_MODEL = "Snapmaker U1";
// The brands its page turns a profile down for when its presets name one, as its own list has them.
const BLOCKLIST = "https://cdn-model.snapmaker.com/config/blacklist.json";

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);
// Only its own storage gets the files, at an address it signs, and only its own CDN is named as where they're shown.
const STORAGE_HOST = /^[a-z0-9-]+\.[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/;
const CDN_HOST = /^[a-z0-9-]+\.snapmaker\.com$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** One of its ids, as text: its answers give them as text, its lists sometimes as numbers. */
const siteId = (value: unknown) =>
  typeof value === "string" && /^\d{1,20}$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? String(value)
      : "";
/** A setting its project gives as a list or as text with commas, as its page reads one. */
const listOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value.map((v) => text(v)) : typeof value === "string" ? value.split(",") : []).map((v) =>
    v.trim(),
  );

/** Its draft in its upload form, where its publisher finishes it: the run's link until it has a page. */
const editUrl = (id: string) => `${manifest.site}/en/creator/upload?editId=${id}`;

/** One call to its API, as the user: a done answer, or the failure it is. */
type Call = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  apiPath: string,
  body?: Record<string, unknown>,
) => Promise<SnapmakerAnswer>;

const httpOk = (answer: SnapmakerAnswer) => answer.status >= 200 && answer.status < 300;

function caller(userId: string, token: string): Call {
  return async (method, apiPath, body) => {
    let answer: SnapmakerAnswer;
    try {
      answer = await snapmakerRequest(method, apiPath, body ?? null, token);
    } catch (err) {
      if (err instanceof SnapmakerAuthError) {
        await markSnapmakerTokenRejected(userId, token);
        throw new PublishFailure("not-signed-in");
      }
      // Tried again as the site out of reach, its cause kept in the log: the run logs only what isn't a PublishFailure.
      log.warn("a Snapmaker Space request failed", { path: apiPath, error: err });
      throw new PublishFailure("site-unreachable", null, true);
    }
    // Its own failures come as a code other than 200; an HTTP failure is one whatever its body says.
    if (answer.status >= 500 || answer.code === null) throw new PublishFailure("site-unreachable", null, true);
    if (!httpOk(answer) || answer.code !== CODE_OK) {
      throw new PublishFailure("site-refused", answer.message ?? `HTTP ${answer.status}, code ${answer.code}`);
    }
    return answer;
  };
}

/** Puts a file in its storage, at the address it signs for it, under `useType`: where it's had from after, the key it
 *  named under its CDN's address, or for a model file (kept private) its downloads' address. `checkpoint` (the run's save) comes before each call, so a run cancelled meanwhile
 *  sends no more. */
async function upload(
  call: Call,
  bytes: Buffer,
  name: string,
  useType: string,
  contentType: string,
  checkpoint: () => Promise<void>,
): Promise<{ key: string; url: string }> {
  await checkpoint();
  const answer = await call("POST", "/model/upload", { useType, fileNames: [name] });
  const slot = isRecord(answer.data) ? answer.data : {};
  const signed = text(Array.isArray(slot.urls) ? slot.urls[0] : "");
  const key = text(Array.isArray(slot.keys) ? slot.keys[0] : "");
  // As its page reads it: the CDN's address where it gives one, else its downloads'.
  const prefix = (text(slot.cdnPrefix) || text(slot.workerDomain)).replace(/\/+$/, "");
  const target = URL.canParse(signed) ? new URL(signed) : null;
  const shown = URL.canParse(prefix) ? new URL(prefix) : null;
  if (
    !target ||
    target.protocol !== "https:" ||
    !STORAGE_HOST.test(target.hostname) ||
    !shown ||
    shown.protocol !== "https:" ||
    !CDN_HOST.test(shown.hostname) ||
    !/^[\w./-]+$/.test(key)
  ) {
    throw new PublishFailure("site-refused", "Snapmaker Space gave storage Thingport won't send files to");
  }
  await checkpoint();
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const res = await fetchPublic(target.href, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  // Its answer isn't read: let go, as one left unread holds on to its connection.
  await res?.body?.cancel().catch(() => undefined);
  if (!res?.ok) throw new PublishFailure("upload-failed", res ? `HTTP ${res.status}` : null, true);
  return { key, url: `${prefix}/${key}` };
}

/** A picture, in a format its pages take (a JPEG where it's another), shown from its CDN: none for one that doesn't
 *  read as a picture, as only the caller knows whether that's worth failing for. */
async function uploadPicture(
  call: Call,
  bytes: Buffer,
  name: string,
  checkpoint: () => Promise<void>,
): Promise<string | null> {
  let picture: { sent: Buffer; ext: string; type: string };
  try {
    const { format } = await sharp(bytes).metadata();
    if (!format) return null;
    const kept = PICTURE_TYPES[format];
    picture = kept
      ? { sent: bytes, ext: format === "jpeg" ? "jpg" : format, type: kept }
      : { sent: await sharp(bytes).rotate().jpeg({ quality: 90 }).toBuffer(), ext: "jpg", type: "image/jpeg" };
  } catch {
    // sharp turns down an empty buffer as it's given one, before reading it.
    return null;
  }
  return (await upload(call, picture.sent, `${name}.${picture.ext}`, PICTURE, picture.type, checkpoint)).url;
}

/** A picture the user picked that doesn't read as one fails the run: it isn't left out unsaid. */
const notShown = (): never => {
  throw new PublishFailure("upload-failed", "A picture isn't one Snapmaker Space shows");
};

type Blocked = { vendor: string; nameKeywords: string[]; vendorKeywords: string[] };

/** Its list of the brands it turns a profile down for; none where it can't be read, as its page goes on then. */
async function blocklist(): Promise<Blocked[]> {
  try {
    const res = await fetchPublic(BLOCKLIST, { redirect: "error", signal: AbortSignal.timeout(BLOCKLIST_TIMEOUT_MS) });
    // A failed answer's body let go unread, as one left holds on to its connection.
    if (!res.ok) await res.body?.cancel().catch(() => undefined);
    const body: unknown = res.ok ? await res.json() : null;
    const entries = isRecord(body) && Array.isArray(body.entries) ? body.entries.filter(isRecord) : [];
    return entries.map((entry) => ({
      vendor: text(entry.vendor),
      nameKeywords: listOf(entry.nameKeywords).filter(Boolean),
      vendorKeywords: listOf(entry.vendorKeywords).filter(Boolean),
    }));
  } catch {
    return [];
  }
}

/** The brand a project's presets name that its page turns a profile down for, as its page checks them: a filament's,
 *  the process's or the printer's preset name with one of its words in it, or a filament's vendor (but "Generic"). */
export function blockedBrand(settings: Record<string, unknown>, entries: Blocked[]): string | null {
  const names = [
    ...listOf(settings.filament_settings_id),
    ...listOf(settings.print_settings_id).slice(0, 1),
    ...listOf(settings.printer_settings_id).slice(0, 1),
  ].map((name) => name.toLowerCase());
  for (const name of names.filter(Boolean)) {
    const hit = entries.find((entry) => entry.nameKeywords.some((word) => name.includes(word.toLowerCase())));
    if (hit) return hit.vendor;
  }
  for (const vendor of listOf(settings.filament_vendor).map((v) => v.toLowerCase())) {
    if (!vendor || vendor === "generic") continue;
    const hit = entries.find((entry) => entry.vendorKeywords.some((word) => vendor.includes(word.toLowerCase())));
    if (hit) return hit.vendor;
  }
  return null;
}

/** Each plate the project lists, as its page reads them: its number, its name and its picture's entry. */
function platesOf(xml: string): { id: number; name: string; picture: string }[] {
  const plates: { id: number; name: string; picture: string }[] = [];
  for (const [, body] of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/gi)) {
    const at = body.search(/<model_instance/i);
    const meta = readMetadata(at >= 0 ? body.slice(0, at) : body);
    const id = Number.parseInt(meta.plater_id ?? "", 10);
    if (!(id > 0)) continue;
    plates.push({ id, name: meta.plater_name || `Plate ${id}`, picture: meta.thumbnail_file ?? "" });
  }
  return plates.toSorted((a, b) => a.id - b.id);
}

/** A print profile as it goes up: its 3MF in its storage (by its key there and the address it's named by), what its
 *  page reads off it, and each plate with its picture there. */
type Profile = {
  key: string;
  url: string;
  fileName: string;
  size: number;
  nozzle: number[];
  plates: { id: number; name: string; picture: string | null }[];
};

/** The profile's 3MF as Snapmaker Space takes it (the 3MF check's copy for the U1, where one was needed), and its
 *  plates' pictures, in its storage. What its page would turn down isn't sent. */
async function profileOf(
  call: Call,
  dir: string,
  plate: { id: string; filename: string; storagePath: string; sourcePath: string | null },
  printer: PublishInput["profiles"][number]["printer"],
  blocked: Blocked[],
  checkpoint: () => Promise<void>,
): Promise<Profile> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await fs.copyFile(plateFileToPublish(plate), src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, snapmakerThreeMfRules, { printer });
  // One that's no project whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  // What only the slicer can fix gets no copy, the U1's own included, and its review would turn it down: nothing of it
  // goes, as the wizard says to fix it there first.
  const left = fixed.issues.find((issue) => issue.fix === null);
  if (left) {
    throw new PublishFailure("site-refused", `Fix ${plate.filename} in Snapmaker Orca first (${left.problem})`);
  }
  const sent = fixed.written ? copy : src;
  const bytes = await fs.readFile(sent);
  // Each entry read up to a cap, in any case as the 3MF check reads them: one packed small can unpack to far more.
  const entry = (name: string, limit: number) => readZipEntry(sent, name, limit, { ignoreCase: true });
  const settings: unknown = JSON.parse(
    (await entry("Metadata/project_settings.config", SETTINGS_LIMIT))?.toString("utf8") ?? "{}",
  );
  const project = isRecord(settings) ? settings : {};
  // What its page asks of a profile before it takes one: a project for the U1, on a process preset, no other brand's
  // presets named.
  if (text(project.printer_model).trim() !== PRINTER_MODEL) {
    throw new PublishFailure("site-refused", `Snapmaker Space takes print profiles for the ${PRINTER_MODEL} only`);
  }
  if (!listOf(project.print_settings_id)[0]) {
    throw new PublishFailure("site-refused", "Snapmaker Space turns down a print profile that names no process preset");
  }
  const brand = blockedBrand(project, blocked);
  if (brand) {
    throw new PublishFailure("site-refused", `Snapmaker Space turns down a print profile whose presets name ${brand}`);
  }
  const base = plate.filename.replace(/\.3mf$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  const fileName = `${base.slice(0, FILE_NAME_MAX - 4)}.3mf`;
  // Its plates' pictures first, its 3MF last: one cut short is tried again whole, and so sends again only what's small.
  const plates: Profile["plates"] = [];
  for (const each of platesOf(
    (await entry("Metadata/model_settings.config", SETTINGS_LIMIT))?.toString("utf8") ?? "",
  )) {
    // One past its cap, unreadable, or that doesn't read as a picture goes without one.
    const read = each.picture ? await entry(each.picture, PLATE_PICTURE_LIMIT).catch(() => null) : null;
    const picture = read ? await uploadPicture(call, read, `plate_${each.id}`, checkpoint) : null;
    plates.push({ id: each.id, name: each.name, picture });
  }
  const file = await upload(call, bytes, fileName, MODEL_FILE, "application/octet-stream", checkpoint);
  return {
    key: file.key,
    url: file.url,
    fileName,
    size: bytes.length,
    nozzle: listOf(project.nozzle_diameter)
      .map(Number.parseFloat)
      .filter((n) => Number.isFinite(n)),
    plates,
  };
}

type State = {
  /** Whose account it's on there, by the user id its sign-in names. */
  account?: string;
  /** The model's pictures, and those put up for its print profiles, by picture id: where its CDN shows each. */
  pictures?: Record<string, string>;
  profilePictures?: Record<string, string>;
  profiles?: Record<string, Profile>;
  /** The model's id on the site, once it's made, and each profile's, by its plate. */
  modelId?: string;
  profileIds?: Record<string, string>;
  /** The model was asked for: an answer that never came may still have made it, found by its cover (a file of this
   *  run's own, which its storage named) before it's asked for again. */
  creating?: true;
  /** The model, where the site left it a draft though it was submitted, sent on its own since; and each profile so. */
  submittedModel?: true;
  submittedProfiles?: Record<string, true>;
};

/** Its categories, as its upload form offers them: each top one, and those under it. */
async function categoryOptions(): Promise<PublishOptions["categories"]> {
  let answer: SnapmakerAnswer;
  try {
    answer = await snapmakerRequest("GET", "/model/category/tree", null, null);
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  // Its tree has one root ("Categories") over the top ones.
  const roots = Array.isArray(answer.data) ? answer.data.filter(isRecord) : [];
  if (!httpOk(answer) || answer.code !== CODE_OK || !roots.length) {
    throw new PublishFailure("site-unreachable", answer.message, true);
  }
  const options: PublishOptions["categories"] = [];
  for (const top of roots.flatMap((root) => (Array.isArray(root.children) ? root.children.filter(isRecord) : []))) {
    const id = siteId(top.id);
    if (!id || !text(top.nameKey)) continue;
    options.push({ id, name: text(top.nameKey), parentId: null });
    for (const sub of (Array.isArray(top.children) ? top.children : []).filter(isRecord)) {
      if (siteId(sub.id) && text(sub.nameKey))
        options.push({ id: siteId(sub.id), name: text(sub.nameKey), parentId: id });
    }
  }
  return options;
}

// Pages of the user's own models or profiles looked through for one, at most: those made since sit before it.
const PAGE_SIZE = 30;
const PAGES_MAX = 20;
/** A search that went through its pages without reaching the list's end: it can't say the thing isn't there. */
const UNSURE = Symbol("unsure");

/** The user's own models (`my`) or print profiles (`my/print-profiles`) that `match`, as its creator page lists them,
 *  newest first, a page at a time until the list ends or what's found is all that's wanted (`done`): UNSURE past its
 *  pages, or for a page it can't read. A run stopped meanwhile asks for no more. */
async function ownListed(
  call: Call,
  kind: "my" | "my/print-profiles",
  matches: (item: Record<string, unknown>) => boolean,
  done: (found: Record<string, unknown>[]) => boolean,
  checkpoint: () => Promise<void>,
): Promise<Record<string, unknown>[] | typeof UNSURE> {
  const found: Record<string, unknown>[] = [];
  for (let page = 1; page <= PAGES_MAX; page++) {
    await checkpoint();
    const answer = await call("GET", `/model/${kind}?page=${page}&pageSize=${PAGE_SIZE}`);
    if (!isRecord(answer.data) || !Array.isArray(answer.data.list)) return UNSURE;
    const items: unknown[] = answer.data.list;
    found.push(...items.filter(isRecord).filter(matches));
    if (done(found)) return found;
    // A row it can't read may be the one looked for.
    if (!items.every(isRecord)) return UNSURE;
    if (items.length < PAGE_SIZE) return found;
  }
  return UNSURE;
}

const any = (found: Record<string, unknown>[]) => found.length > 0;

/** What a search found. One that couldn't tell ends the run, rather than have it make again what may be there. */
function seen(result: Record<string, unknown>[] | typeof UNSURE, what: string): Record<string, unknown>[] {
  if (result !== UNSURE) return result;
  throw unsure(what);
}

const unsure = (what: string) =>
  new PublishFailure(
    "site-refused",
    `Thingport couldn't look through all your ${what} on Snapmaker Space: see them there`,
  );

/** Each of the run's profiles by its plate, from those the site lists for the model: by its 3MF's key in its storage,
 *  which this run's upload alone was given. */
function profileIdsOf(profiles: Record<string, Profile>, listed: Record<string, unknown>[]): Record<string, string> {
  const ids: Record<string, string> = {};
  for (const [plateId, profile] of Object.entries(profiles)) {
    const item = listed.find((each) =>
      [each.file_url, each.fileUrl, each.sourceFileUrl].some((url) => text(url).endsWith(`/${profile.key}`)),
    );
    const id = siteId(item?.id);
    if (id) ids[plateId] = id;
  }
  return ids;
}

/** Waits on a review: true once `look` says it's through, false while it's still going after this run's share of
 *  waiting. */
async function awaitReview(run: PublishRun, look: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + snapmakerReviewTiming.waitMs;
  for (;;) {
    if (await look()) return true;
    if (Date.now() >= until || !(await run.wait(snapmakerReviewTiming.pollMs))) return false;
  }
}

/** The user's sign-in there, where it names whose account it is: what a run keeps is that account's, so one that names
 *  none publishes nothing. */
async function accountSignIn(userId: string): Promise<{ token: string; account: string } | null> {
  const token = await getUserSnapmakerToken(userId);
  const account = token ? normalizeSnapmakerToken(token)?.userId : null;
  return token && account ? { token, account } : null;
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const signIn = await accountSignIn(run.userId);
  if (!signIn) throw new PublishFailure("not-signed-in");
  const { token, account } = signIn;
  const input = run.input;
  const state = run.state as State;
  // A draft holds only the first print profile: the rest aren't prepared or sent for one.
  const sending = input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;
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
  const licenseId = SNAPMAKER_PUBLISH_LICENSES[input.license];
  if (!licenseId) throw new PublishFailure("license-not-offered");
  if (input.source !== "original" && input.source !== "remix") {
    throw new PublishFailure("site-refused", "Snapmaker Space takes original models and remixes");
  }
  const checkpoint = () => run.save({ step: "uploading" });
  // The same, the step shown left as it is.
  const stillGoing = () => run.save({ state });
  const call = caller(run.userId, token);
  const isPublic = input.visibility === "public";

  if (!state.modelId) {
    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    state.pictures ??= {};
    for (const [i, id] of input.pictures.entries()) {
      if (state.pictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.pictures[id] = (await uploadPicture(call, bytes, `picture-${i + 1}`, checkpoint)) ?? notShown();
      await run.save({ state });
    }
    state.profilePictures ??= {};
    for (const id of new Set(sending.flatMap((p) => p.pictures))) {
      if (state.profilePictures[id]) continue;
      const bytes = await fs.readFile(previewImagePath(id, print.assetsPath));
      state.profilePictures[id] = (await uploadPicture(call, bytes, "profile-picture", checkpoint)) ?? notShown();
      await run.save({ state });
    }
    state.profiles ??= {};
    if (sending.some((p) => !state.profiles![p.plateId])) {
      await checkpoint();
      const blocked = await blocklist();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
      try {
        for (const profile of sending) {
          if (state.profiles[profile.plateId]) continue;
          const plate = print.plates.find((p) => p.id === profile.plateId);
          if (!plate) throw new PublishFailure("profile-gone");
          state.profiles[profile.plateId] = await profileOf(call, dir, plate, profile.printer, blocked, checkpoint);
          await run.save({ state });
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // A try that asked for the model but had no answer: the model with this run's cover (a file its storage named for
    // this run's upload alone) is the one it made, taken rather than made again.
    // Its profiles' ids are looked up after, as for an answer that didn't give them; a draft needs none.
    if (state.creating) {
      const cover = state.pictures[input.pictures[0]];
      const [made] = seen(
        await ownListed(call, "my", (item) => text(item.cover_url) === cover, any, stillGoing),
        "models",
      );
      const id = siteId(made?.id);
      // Its row found but its id unreadable: it's there, so it isn't made again.
      if (made && !id) throw unsure("models");
      if (id) {
        state.modelId = id;
        await run.save({ state });
      }
    }
  }

  const description = descriptionHtml(input.description);
  /** A profile as its page sends one: its pictures those picked for it, else its first plate's, else the model's
   *  first; its description its title and then the model's, as its form asks for one. */
  const profileFields = (profile: PublishInput["profiles"][number]) => {
    const sent = state.profiles![profile.plateId];
    const picked = profile.pictures.map((id) => state.profilePictures![id]).filter(Boolean);
    const plate = sent.plates.find((p) => p.picture)?.picture;
    return {
      name: profile.title,
      model: sent.url,
      gcode: sent.url,
      fileName: sent.fileName,
      fileSize: sent.size,
      nozzle: sent.nozzle,
      pics: picked.length ? picked : [plate ?? state.pictures![input.pictures[0]]],
      desc: paragraphHtml(profile.title) + description,
      weight: 0,
      secs: 0,
      isPublic,
      isNsfw: false,
      filaments: [],
      partitions: sent.plates.map((p) => ({
        id: p.id,
        name: p.name,
        weight: 0,
        secs: 0,
        pics: p.picture ? [p.picture] : [],
        filaments: [],
      })),
    };
  };

  if (!state.modelId) {
    state.creating = true;
    await run.save({ state, step: input.visibility === "draft" ? "draft" : "reviewing" });
    const tags = [...new Set(input.tags.map((tag) => tag.trim()).filter((tag) => tag.length >= TAG_MIN))];
    const made = await call("POST", "/model/save", {
      action: input.visibility === "draft" ? "draft" : "submit",
      title: input.title,
      description,
      categoryId: Number(input.categoryId),
      licenseId,
      tags,
      // Its cover the first picture, which its gallery shows with the rest.
      cover_url: state.pictures![input.pictures[0]],
      pics: input.pictures.map((id) => state.pictures![id]),
      profiles: sending.map(profileFields),
      fileStructure: { folders: [], rootFiles: [] },
      isPublic,
      isNsfw: false,
      docs: [],
      remixType: input.source === "remix" ? 1 : 0,
      derivationSources: input.source === "remix" && input.originalUrl ? [input.originalUrl] : [],
    });
    const data = isRecord(made.data) ? made.data : {};
    const id = siteId(data.id);
    // An answer without the model's id is as good as lost: tried again, the model is looked for before it's made again.
    if (!id) throw new PublishFailure("site-refused", "Snapmaker Space made no model", true);
    state.modelId = id;
    state.profileIds = profileIdsOf(
      state.profiles!,
      (Array.isArray(data.insertedProfiles) ? data.insertedProfiles : []).filter(isRecord),
    );
    // Its draft kept first, as the run's link: a Stop that came while it was made ends the run at the save.
    await run.drafted(editUrl(id));
    await run.save({ state, ...(input.visibility === "draft" ? {} : { status: "reviewing" as const }) });
  } else await run.drafted(editUrl(state.modelId));

  if (input.visibility === "draft") return { url: editUrl(state.modelId), externalId: null, draft: true };
  const modelId = state.modelId;
  // Each profile's id, where the answer that made the model didn't give it: those the site lists for the model.
  if (sending.some((p) => !state.profileIds?.[p.plateId])) {
    const allOf = (found: Record<string, unknown>[]) => {
      const ids = { ...profileIdsOf(state.profiles!, found), ...state.profileIds };
      return sending.every((p) => ids[p.plateId]);
    };
    const listed = seen(
      await ownListed(call, "my/print-profiles", (item) => siteId(item.model_id) === modelId, allOf, stillGoing),
      "print profiles",
    );
    state.profileIds = { ...profileIdsOf(state.profiles!, listed), ...state.profileIds };
    await run.save({ state });
  }
  if (sending.some((p) => !state.profileIds?.[p.plateId])) {
    throw new PublishFailure("site-refused", "Snapmaker Space lost one of the model's print profiles");
  }

  // Its model and its profiles, as its form reads them back to its owner: each one's state there.
  const detail = async () => {
    await run.save({ state });
    const data = (await call("POST", "/model/edit-detail", { id: modelId })).data;
    const record = isRecord(data) ? data : {};
    const profiles = (Array.isArray(record.printProfiles) ? record.printProfiles : []).filter(isRecord);
    return {
      status: typeof record.status === "number" ? record.status : null,
      profile: (id: string) => {
        const item = profiles.find((each) => siteId(each.id) === id);
        return typeof item?.status === "number" ? item.status : null;
      },
    };
  };
  /** Why its review turned the model down, or a profile (`profileId`), as its creator page says: none where it can't
   *  be read, as the review's end is known either way. A Stop still ends the run. */
  const reason = async (profileId?: string) => {
    try {
      const found = profileId
        ? await ownListed(call, "my/print-profiles", (item) => siteId(item.id) === profileId, any, stillGoing)
        : await ownListed(call, "my", (item) => siteId(item.id) === modelId, any, stillGoing);
      const item = found === UNSURE ? null : found[0];
      return text(item?.review_note).trim() || text(item?.offline_note).trim() || null;
    } catch (err) {
      if (err instanceof PublishFailure) return null;
      throw err;
    }
  };

  // Private or public, it's reviewed first; its page is there once it's out, and each profile once its own is.
  state.submittedProfiles ??= {};
  let announced = false;
  const out = async () => {
    const now = await detail();
    if (now.status === REJECTED) throw new PublishFailure("rejected", await reason());
    // Left a draft though it was submitted: sent on its own, as its upload page then sends one, once.
    if (now.status === DRAFT && !state.submittedModel) {
      await run.save({ state });
      await call("PATCH", `/model/${modelId}/status`, { action: "submit" });
      state.submittedModel = true;
      await run.save({ state });
      return false;
    }
    // A state it can't read, or a draft its one submit hasn't moved on yet, isn't an end: it's looked at again.
    if (now.status === null || now.status === DRAFT) return false;
    if (now.status !== PENDING && now.status !== PUBLISHED) {
      throw new PublishFailure("site-refused", GONE[now.status] ?? "Snapmaker Space didn't take the model for review");
    }
    // Its page is there once the model is out, whatever comes of a profile's review.
    if (now.status === PUBLISHED && !announced) {
      await run.published(snapmakerModelUrl(modelId));
      announced = true;
    }
    for (const profile of sending) {
      const id = state.profileIds![profile.plateId];
      const status = now.profile(id);
      if (status === REJECTED) throw new PublishFailure("rejected", await reason(id));
      if (status !== null && PROFILE_GONE[status]) {
        throw new PublishFailure("site-refused", (await reason(id)) ?? PROFILE_GONE[status]);
      }
      // One left a draft is sent on its own, as its creator page sends one, once.
      if (status === DRAFT && !state.submittedProfiles![id]) {
        await run.save({ state });
        await call("PATCH", `/model/profiles/${id}/status`, { action: "submit" });
        state.submittedProfiles![id] = true;
        await run.save({ state });
      }
    }
    if (now.status !== PUBLISHED) return false;
    return sending.every((profile) => now.profile(state.profileIds![profile.plateId]) === PUBLISHED);
  };
  if (!(await awaitReview(run, out))) return "pending";
  return { url: snapmakerModelUrl(modelId), externalId: modelId, draft: false };
}

export const snapmakerPublisher: ProviderPublisher = {
  options: async () => ({
    categories: await categoryOptions(),
    licenses: Object.keys(SNAPMAKER_PUBLISH_LICENSES),
  }),
  signedIn: async (userId) => Boolean(await accountSignIn(userId)),
  publish,
};
