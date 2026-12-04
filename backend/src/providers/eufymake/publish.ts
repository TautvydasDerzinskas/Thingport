// Publishing a model to eufyMake's Make it Real, through what its upload page (/upload) calls on its API, as the user,
// with the sign-in imports use. Each file goes to its storage at an address it signs. Each print profile is a project of
// eufyMake Studio's for an AnkerMake printer, which reads PrusaSlicer's layout: the 3MF check's copy, one per plate, in
// one filament, with what its page reads off it. One call makes the model with every profile, public whatever it's
// asked: a private one is locked straight after, as its owner's list locks one. Its pages show no review, so the model
// is out once it's made. docs/PROVIDER_DEVELOPMENT.md, Publishing.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { descriptionText } from "../../services/publish/description";
import { copyToPublish, readToPublish } from "../../services/publish/files";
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
import {
  checkEufymakeAuth,
  EufymakeAuthError,
  eufymakeModelUrl,
  eufymakeRequest,
  type EufymakeAnswer,
  type EufymakeAuth,
} from "./api";
import manifest from "./manifest.generated";
import { EUFYMAKE_PUBLISH_LICENSES } from "./license";
import { getUserEufymakeAuth, markEufymakeSessionRejected } from "./session";
import { eufymakeThreeMfRules } from "./threeMfRules";
import categories from "./uploadCategories.json";

const log = createLogger("publish");
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const CODE_OK = 0;
// Its yes/no flags.
const YES = 1;
const NO = 2;
// What its storage files each upload as (`file_type`).
const MODEL_FILE = 1015;
const PICTURE = 1016;
// The formats its picture uploads take: anything else goes as a JPEG.
const PICTURE_TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
// The small cover its lists show: the first picture, this high at most, as its page makes it.
const COVER_TINY_HEIGHT = 600;
// What its form takes of a tag: no longer than this, without these characters (spaces split tags in its form).
const TAG_MAX = 30;
const TAGS_MAX = 20;
const TAG_SPLIT = /[\s`~!@#$%^&*()_\-+=<>?:"{}|,./;'\\[\]·！￥…（）—《》？：“”【】、；‘’，。]+/u;
// Characters a profile's file name may have, its .3mf counted.
const FILE_NAME_MAX = 150;
// The most of a 3MF's settings, and of its picture, read out of it: one bigger is left unread.
const SETTINGS_LIMIT = 8 * 1024 * 1024;
const PICTURE_LIMIT = 8 * 1024 * 1024;

/** A 3MF that isn't a project: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);
// Only its own storage gets the files, at an address it signs.
const STORAGE_HOST = /^makeitreal-[a-z0-9-]+\.s3(\.dualstack)?\.[a-z0-9-]+\.amazonaws\.com$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const modelIdOf = (value: unknown) => (/^[0-9a-f]{32}$/.test(text(value)) ? text(value) : "");

/** One call to its API as the user (`uploads` the one naming storage): a done answer, or the failure it is. */
type Call = (apiPath: string, body: Record<string, unknown>, endpoint?: "api" | "uploads") => Promise<EufymakeAnswer>;

function caller(userId: string, auth: EufymakeAuth): Call {
  return async (apiPath, body, endpoint = "api") => {
    let answer: EufymakeAnswer;
    try {
      answer = await eufymakeRequest(apiPath, body, auth, endpoint);
    } catch (err) {
      if (err instanceof EufymakeAuthError) {
        await markEufymakeSessionRejected(userId);
        throw new PublishFailure("not-signed-in");
      }
      // Tried again as the site out of reach, its cause kept in the log: the run logs only what isn't a PublishFailure.
      log.warn("an eufyMake request failed", { path: apiPath, error: err });
      throw new PublishFailure("site-unreachable", null, true);
    }
    if (answer.code === null) throw new PublishFailure("site-unreachable", null, true);
    if (answer.code !== CODE_OK) throw new PublishFailure("site-refused", answer.message ?? `code ${answer.code}`);
    return answer;
  };
}

/** Puts a file in its storage, at the address it signs for it, as `type`: its key there, which the model names it by.
 *  `checkpoint` (the run's save) comes before each call, so a run cancelled meanwhile sends no more. */
async function upload(
  call: Call,
  bytes: Buffer,
  name: string,
  type: number,
  contentType: string,
  checkpoint: () => Promise<void>,
): Promise<string> {
  await checkpoint();
  const answer = await call("get_uptoken_general", { file_name: name, file_type: type }, "uploads");
  const slot = isRecord(answer.data) ? answer.data : {};
  const signed = text(slot.up_token);
  const key = text(slot.key_prefix);
  const target = URL.canParse(signed) ? new URL(signed) : null;
  if (
    !target ||
    target.protocol !== "https:" ||
    !STORAGE_HOST.test(target.hostname) ||
    !key.startsWith("/") ||
    key.includes("..") ||
    /\p{Cc}/u.test(key)
  ) {
    throw new PublishFailure("site-refused", "eufyMake gave storage Thingport won't send files to");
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
  return key;
}

/** A picture in a format its pages take (a JPEG where it's another), as `name` with its extension: none for one that
 *  doesn't read as a picture. */
async function asPicture(bytes: Buffer, name: string): Promise<{ bytes: Buffer; name: string; type: string } | null> {
  try {
    const { format } = await sharp(bytes).metadata();
    if (!format) return null;
    const kept = PICTURE_TYPES[format];
    if (kept) return { bytes, name: `${name}.${format === "jpeg" ? "jpg" : format}`, type: kept };
    return {
      bytes: await sharp(bytes).rotate().jpeg({ quality: 90 }).toBuffer(),
      name: `${name}.jpg`,
      type: "image/jpeg",
    };
  } catch {
    // sharp turns down an empty buffer as it's given one, before reading it.
    return null;
  }
}

/** A picture the user picked that doesn't read as one fails the run: it isn't left out unsaid. */
const notShown = (): never => {
  throw new PublishFailure("upload-failed", "A picture isn't one eufyMake shows");
};

/** A model's tags as its form makes them: split where it won't take a character (a space among them), each no longer
 *  than it takes, the same one once, as many as it takes. */
export function eufymakeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const word of tags.flatMap((tag) => tag.split(TAG_SPLIT))) {
    if (!word || word.length > TAG_MAX || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out.slice(0, TAGS_MAX);
}

/** A project of eufyMake Studio's settings (Metadata/Slic3r_PE.config), as its page reads them. */
function prusaSettings(config: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const line of config.split("\n")) {
    const m = /^\s*;\s*(\w+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) settings[m[1]] = m[2];
  }
  return settings;
}

/** The printer its page names a profile for, by its print preset's name. */
function printerOf(printPreset: string): string {
  if (printPreset.includes("M5C-B")) return "M5C-B";
  if (printPreset.includes("M5C")) return "M5C";
  return printPreset.includes("M5") ? "M5" : printPreset;
}

/** The material its page names a profile's filament by: without quotes, and an AnkerMake one without the brand. */
function materialOf(filamentType: string): string {
  const plain = filamentType.replaceAll('"', "");
  if (!plain.startsWith("AnkerMake")) return plain;
  const rest = plain.split(" ").slice(1).join(" ");
  return rest === "PLA+ Basic" ? "PLA+" : rest;
}

const number = (value: string | undefined) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** A print profile as it goes up: its 3MF's key in its storage, its picture's, and what its page reads off it. */
type SentProfile = {
  name: string;
  size: number;
  key: string;
  coverKey: string;
  printer: string;
  material: string;
  nozzle: string;
  layerHeight: number;
  infill: number;
  walls: number;
};

/** A profile's file name: its title, a plate's number where its 3MF goes as several, and .3mf. */
function fileNameOf(title: string, plate: number | null): string {
  const base = `${title.trim() || "Print profile"}${plate === null ? "" : ` (plate ${plate})`}`
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")
    .slice(0, FILE_NAME_MAX - 4);
  return `${base}.3mf`;
}

/** One 3MF of the user's as eufyMake takes it, in its storage: a project of eufyMake Studio's for the printer, sent as
 *  it is, else the 3MF check's copy of each plate with something on it. What only the slicer can fix isn't sent. */
async function profilesOf(
  call: Call,
  dir: string,
  plate: { id: string; printId: string; filename: string },
  profile: PublishInput["profiles"][number],
  checkpoint: () => Promise<void>,
): Promise<SentProfile[]> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await copyToPublish({ printId: plate.printId, kind: "plate", id: plate.id }, src);
  const copyOf = (n: number) => path.join(dir, `${plate.id}.${n}.3mf`);
  const first = await fixThreeMf(src, copyOf(0), eufymakeThreeMfRules, { printer: profile.printer });
  if (first.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) throw new PublishFailure("not-publishable");
  if (first.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  const left = first.issues.find((issue) => issue.fix === null);
  if (left) {
    throw new PublishFailure("site-refused", `Fix ${plate.filename} in eufyMake Studio first (${left.problem})`);
  }
  // Each plate a copy of its own, the first made already.
  const plates = first.plates && first.plates.length > 1 ? first.plates : null;
  const files: { file: string; plate: number | null }[] = [{ file: first.written ? copyOf(0) : src, plate: null }];
  if (plates) {
    files[0].plate = plates[0];
    for (const [i, n] of plates.slice(1).entries()) {
      const each = await fixThreeMf(src, copyOf(i + 1), eufymakeThreeMfRules, { printer: profile.printer, plate: n });
      if (!each.written)
        throw new PublishFailure("site-refused", `Thingport couldn't copy plate ${n} of ${plate.filename}`);
      files.push({ file: copyOf(i + 1), plate: n });
    }
  }

  const sent: SentProfile[] = [];
  for (const { file, plate: n } of files) {
    const bytes = await fs.readFile(file);
    // Each entry read up to a cap, in any case as the 3MF check reads them: one packed small can unpack to far more.
    const entry = (name: string, limit: number) => readZipEntry(file, name, limit, { ignoreCase: true });
    const config = (await entry("Metadata/Slic3r_PE.config", SETTINGS_LIMIT))?.toString("utf8");
    if (!config) throw new PublishFailure("site-refused", "eufyMake takes print profiles of eufyMake Studio's only");
    const settings = prusaSettings(config);
    const name = fileNameOf(profile.title, n);
    // Its picture first, its 3MF last: one cut short is tried again whole, and so sends again only what's small.
    const thumbnail = await entry("Metadata/thumbnail.png", PICTURE_LIMIT).catch(() => null);
    const picture = thumbnail ? await asPicture(thumbnail, "thumbnail") : null;
    const coverKey = picture ? await upload(call, picture.bytes, picture.name, PICTURE, picture.type, checkpoint) : "";
    const key = await upload(call, bytes, name, MODEL_FILE, "application/octet-stream", checkpoint);
    sent.push({
      name,
      size: bytes.length,
      key,
      coverKey,
      printer: printerOf(settings.print_settings_id ?? ""),
      material: materialOf(settings.filament_type ?? ""),
      nozzle: settings.nozzle_diameter ?? "",
      layerHeight: number(settings.layer_height),
      infill: number(settings.fill_density?.replaceAll("%", "")),
      walls: number(settings.perimeters),
    });
  }
  return sent;
}

type State = {
  /** Whose account it's on there, by its user id. */
  account?: string;
  /** The model's pictures by picture id, and its small cover: each by its key in its storage. */
  pictures?: Record<string, string>;
  coverTiny?: string;
  /** Each 3MF's profiles as they went up, by its plate. */
  profiles?: Record<string, SentProfile[]>;
  /** The model's id there, once it's made. */
  modelId?: string;
  /** The model was asked for: an answer that never came may still have made it, found by its small cover (a file of
   *  this run's own, which its storage named) before it's asked for again. */
  creating?: true;
  /** A private model, locked. */
  locked?: true;
};

type Category = { id: number; name: string; parentId: number | null };

/** Its categories, as its upload form offers them: each group, and those in it. */
function categoryOptions(): PublishOptions["categories"] {
  return (categories as Category[]).map((c) => ({
    id: String(c.id),
    name: c.name,
    parentId: c.parentId === null ? null : String(c.parentId),
  }));
}

/** The category its form sends for one picked (`sub_type`), with its group (`type`): none for one it doesn't offer, or
 *  a group, which isn't picked on its own. */
function categoryOf(id: string | null): { type: number; subType: number } | null {
  const all = categories as Category[];
  const picked = all.find((c) => String(c.id) === id);
  if (!picked || all.some((c) => c.parentId === picked.id)) return null;
  // Its groups are its categories' thousands, a category of its own at the top among them.
  return { type: Math.floor(picked.id / 1000) * 1000, subType: picked.id };
}

// Pages of the user's own models looked through for one, at most: those made since sit before it.
const PAGE_SIZE = 30;
const PAGES_MAX = 20;
const TEN_YEARS_S = 10 * 365 * 24 * 3600;

/** The user's model whose small cover is `coverTiny`, as their own page lists them, newest first: null where it's not
 *  there; a failure where the list couldn't be gone through. Gone through though the run is stopped meanwhile: a model
 *  it made is out there, which the run then keeps the page of, private ones locked, and a stopped run isn't tried again. */
async function ownModel(call: Call, account: string, coverTiny: string | undefined): Promise<string | null> {
  if (!coverTiny) return null;
  for (let page = 1; page <= PAGES_MAX; page++) {
    const answer = await call("model/get_model_list", {
      sort: ["create_time:desc"],
      pagination: { page, page_size: PAGE_SIZE },
      filters: { update_time: { $gte: Math.floor(Date.now() / 1000) - TEN_YEARS_S }, user_id: { $eq: account } },
    });
    if (!isRecord(answer.data) || !Array.isArray(answer.data.models)) break;
    const items: unknown[] = answer.data.models;
    // A row is read by its small cover: one without one may be the one looked for.
    const readable = (item: unknown): item is Record<string, unknown> =>
      isRecord(item) && typeof item.cover_tiny_key === "string";
    const found = items.filter(readable).find((item) => text(item.cover_tiny_key) === coverTiny);
    if (found) {
      const id = modelIdOf(found.model_id);
      if (id) return id;
      break;
    }
    if (!items.every(readable)) break;
    if (items.length < PAGE_SIZE) return null;
  }
  throw new PublishFailure(
    "site-refused",
    "Thingport couldn't look through all your models on eufyMake: see them there",
  );
}

/** The user's sign-in there and whose account it is: what a run keeps is that account's. */
async function accountSignIn(userId: string): Promise<{ auth: EufymakeAuth; account: string }> {
  const auth = await getUserEufymakeAuth(userId);
  if (!auth) throw new PublishFailure("not-signed-in");
  const who = await checkEufymakeAuth(auth);
  if (who === "unreachable") throw new PublishFailure("site-unreachable", null, true);
  if (who === "rejected") {
    await markEufymakeSessionRejected(userId);
    throw new PublishFailure("not-signed-in");
  }
  return { auth, account: who.userId };
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const input = run.input;
  const state = run.state as State;
  const { auth, account } = await accountSignIn(run.userId);
  // What it kept is that account's: a try after another one's sign-in goes no further with it.
  if (state.account && state.account !== account) throw new PublishFailure("other-account");
  state.account = account;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      plates: { select: { id: true, printId: true, filename: true } },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = EUFYMAKE_PUBLISH_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");
  if (input.source !== "original" && input.source !== "remix") {
    throw new PublishFailure("site-refused", "eufyMake takes original models and remixes");
  }
  const category = categoryOf(input.categoryId);
  if (!category) throw new PublishFailure("site-refused", "eufyMake doesn't offer that category");
  // It needs one, and takes it as plain text, in which a picture is its alt text: one off the web with none is nothing.
  const description = descriptionText(input.description);
  if (!description) throw new PublishFailure("no-description");
  // Measured as it goes, as plain text: a reference link written once has its address wherever it's used.
  if (description.length > manifest.capabilities.publish.descriptionMax) throw new PublishFailure("description-long");
  const checkpoint = () => run.save({ step: "uploading" });
  const call = caller(run.userId, auth);
  const isPrivate = input.visibility === "private";
  // The model a request with a lost answer made.
  const lookForMade = () => ownModel(call, account, state.coverTiny);

  if (!state.modelId) {
    // Every picture and profile it hasn't sent yet: a run cut short part way goes on with the rest.
    state.pictures ??= {};
    for (const [i, id] of input.pictures.entries()) {
      if (state.pictures[id]) continue;
      const bytes = await readToPublish({ printId: run.printId, kind: "picture", id });
      const picture = (await asPicture(bytes, `picture-${i + 1}`)) ?? notShown();
      state.pictures[id] = await upload(call, picture.bytes, picture.name, PICTURE, picture.type, checkpoint);
      await run.save({ state });
    }
    // Its small cover, made from the first picture as its page makes it.
    if (!state.coverTiny) {
      const tiny = await sharp(await readToPublish({ printId: run.printId, kind: "picture", id: input.pictures[0] }))
        .rotate()
        .resize({ height: COVER_TINY_HEIGHT, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer()
        .catch(notShown);
      state.coverTiny = await upload(call, tiny, "cover-tiny.jpg", PICTURE, "image/jpeg", checkpoint);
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
          state.profiles[profile.plateId] = await profilesOf(call, dir, plate, profile, checkpoint);
          await run.save({ state });
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }

    // A try that asked for the model but had no answer: the model with this run's small cover is the one it made,
    // taken rather than made again.
    // Not kept yet: a private one is locked first.
    if (state.creating) state.modelId = (await lookForMade()) ?? undefined;
  }

  if (!state.modelId) {
    state.creating = true;
    await run.save({ state, step: "uploading" });
    const now = Math.floor(Date.now() / 1000);
    const asked = call("model/upload_model", {
      // Taken as public whatever it's sent: a private model is locked after.
      private_flag: isPrivate ? YES : NO,
      model_name: input.title,
      description,
      type: category.type,
      sub_type: category.subType,
      source: input.source === "remix" ? 2 : 1,
      tags: eufymakeTags(input.tags),
      license,
      adult_flag: NO,
      user_id: account,
      // Its model files: it makes a zip of the print profiles where there are none.
      model_file_keys: [],
      cover_keys: input.pictures.map((id) => state.pictures![id]),
      cover_tiny_key: state.coverTiny ?? "",
      print_infos: input.profiles.flatMap((p) =>
        state.profiles![p.plateId].map((sent) => ({
          model_id: "",
          multi_colors: NO,
          print_name: sent.name,
          print_size: sent.size,
          update_time: now,
          printer: sent.printer,
          material: sent.material,
          nozzle: sent.nozzle,
          print_layer_height: sent.layerHeight,
          print_infill: sent.infill,
          walls_num: sent.walls,
          print_time: 0,
          print_weight: 0,
          file_3mf_key: sent.key,
          cover_key: sent.coverKey,
        })),
      ),
      origin_model_url: input.source === "remix" ? (input.originalUrl ?? "") : "",
      origin_model_id: "",
      origin_model_description: "",
      origin_model_title: "",
      origin_model_pic: "",
      print_time: YES,
      with_print: YES,
    });
    let lost: PublishFailure | null = null;
    const made = await asked.catch((err: unknown) => {
      if (!(err instanceof PublishFailure && err.retry)) throw err;
      lost = err;
      return null;
    });
    // An answer lost, or without the model's id, is as good as lost: the model is looked for now, a private one locked
    // below and the page kept, as a run stopped meanwhile isn't tried again. Not found, it's looked for again when the
    // run is tried again, before it's made again.
    const id =
      modelIdOf(isRecord(made?.data) ? made.data.model_id : null) || ((await lookForMade().catch(() => null)) ?? "");
    if (!id) throw lost ?? new PublishFailure("site-refused", "eufyMake made no model", true);
    state.modelId = id;
  }
  const modelId = state.modelId;

  // A private model is locked before the run keeps it, so a Stop meanwhile doesn't leave it out for anyone to see. One
  // the site wouldn't lock is out there: its page is the run's link, the run says so, and it's tried again, the model
  // kept; not once the site turned the sign-in down, which a try again can't get past.
  if (isPrivate && !state.locked) {
    await call("user/lock_model", { model_id: modelId, type: YES }).catch(async (err: unknown) => {
      await run.drafted(eufymakeModelUrl(modelId));
      const signedOut = err instanceof PublishFailure && err.code === "not-signed-in";
      throw new PublishFailure("left-public", err instanceof PublishFailure ? err.siteMessage : null, !signedOut);
    });
    state.locked = true;
  }
  // Its page is the run's before the save a Stop ends it on: a stopped run keeps it.
  const url = eufymakeModelUrl(modelId);
  await run.published(url);
  await run.save({ state });
  return { url, externalId: modelId, draft: false };
}

export const eufymakePublisher: ProviderPublisher = {
  options: async () => ({ categories: categoryOptions(), licenses: Object.keys(EUFYMAKE_PUBLISH_LICENSES) }),
  signedIn: async (userId) => Boolean(await getUserEufymakeAuth(userId)),
  publish,
};
