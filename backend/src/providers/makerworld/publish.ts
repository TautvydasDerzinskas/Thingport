// Publishing a model to MakerWorld, through what its own upload pages call on api.bambulab.com with the user's sign-in
// (docs/PROVIDER_DEVELOPMENT.md, Publishing). A design holds one print profile as it's first sent; each further one is
// added to it once MakerWorld has approved it, so a model with several goes in turns, each waiting on a review.

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { firstValue } from "../../adapter/settings";
import { IMPORT_BROWSER_USER_AGENT } from "../../config";
import { prisma } from "../../db";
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
import { credentialRequest } from "../credentialRequest";
import { extractMakerworldBearerToken } from "./api";
import categories from "./categories.json";
import manifest from "./manifest.generated";
import { getUserMakerworldCookie } from "./session";
import { makerworldThreeMfRules } from "./threeMfRules";
import { makerworldModelUrl } from "./urls.generated";
import { copyToPublish, readToPublish } from "../../services/publish/files";

const API = manifest.endpoints.cloudApi;
const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** How long a run waits on a review before it gives way to the runs behind it, and between looks at it. A private
 *  design's review took two minutes once and thirty another time. */
export const reviewTiming = { waitMs: 5 * 60_000, pollMs: 60_000 };

// Its licences by the names its form sends, for Thingport's ids of them. Its exclusive licence is for its exclusive
// programme, which a model joins on the site.
const SITE_LICENSES: Record<string, string> = {
  sdfl: "Standard Digital File License",
  "makerworld-sdfl-community": "Standard Digital File License - Community Use",
  "makerworld-sdfl-ppo": "Standard Digital File License - Platform Print Only (SDFL-PPO)",
  "CC-BY-4.0": "BY",
  "CC-BY-SA-4.0": "BY-SA",
  "CC-BY-NC-4.0": "BY-NC",
  "CC-BY-NC-SA-4.0": "BY-NC-SA",
  "CC-BY-ND-4.0": "BY-ND",
  "CC-BY-NC-ND-4.0": "BY-NC-ND",
  "CC0-1.0": "CC0",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

/** What MakerWorld said, where it said anything a person can read. */
function siteMessage(data: unknown): string | null {
  if (!isRecord(data)) return null;
  for (const key of ["message", "msg", "error", "detail"]) {
    const value = text(data[key]).trim();
    if (value) return value.slice(0, 500);
  }
  return null;
}

async function cloud(token: string, method: string, apiPath: string, body?: unknown) {
  let res: Response;
  try {
    res = await credentialRequest("makerworld-cloud", `${API}${apiPath}`, {
      method,
      headers: {
        "User-Agent": IMPORT_BROWSER_USER_AGENT,
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "X-BBL-Client-Type": "web",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  const raw = await res.text().catch(() => "");
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (res.status === 401) throw new PublishFailure("not-signed-in");
  if (res.status >= 500) throw new PublishFailure("site-unreachable", siteMessage(data), true);
  if (!res.ok) throw new PublishFailure("site-refused", siteMessage(data) ?? `HTTP ${res.status}`);
  return isRecord(data) ? data : {};
}

async function bearerOf(userId: string): Promise<string | null> {
  return extractMakerworldBearerToken(await getUserMakerworldCookie(userId));
}

/** An upload address from MakerWorld's answer: the bytes go only to a web address, never one on the instance's own
 *  network. */
function uploadTarget(raw: unknown): URL {
  let url: URL;
  try {
    url = new URL(text(raw));
  } catch {
    throw new PublishFailure("site-refused", "MakerWorld gave no upload address");
  }
  if (url.protocol !== "https:" || /^[\d.]+$|^\[|:/.test(url.hostname) || !url.hostname.includes(".")) {
    throw new PublishFailure("site-refused", "MakerWorld gave an upload address Thingport won't send files to");
  }
  return url;
}

type Uploaded = { name: string; size: number; url: string };

/** Uploads the files as the site's form does: it hands out an address for each, which the bytes are put to, and the
 *  file is then known by its address on its CDN. `checkpoint` (the run's save) comes before each file, so a run
 *  cancelled part way sends no more. */
async function upload(
  token: string,
  files: { read: () => Promise<Buffer>; name: string }[],
  checkpoint: () => Promise<void>,
): Promise<Uploaded[]> {
  if (!files.length) return [];
  const day = new Date().toISOString().slice(0, 10);
  const answer = await cloud(token, "POST", "/design-user-service/my/upload", {
    useType: "makerworld/model",
    fileNames: files.map((f) => `${day}_${randomBytes(7).toString("hex")}${path.extname(f.name).toLowerCase()}`),
  });
  const urls = Array.isArray(answer.urls) ? answer.urls : [];
  const prefix = text(answer.cdnPrefix).replace(/\/+$/, "");
  if (!prefix || urls.length !== files.length)
    throw new PublishFailure("site-refused", "MakerWorld gave no upload address");
  const out: Uploaded[] = [];
  for (const [i, f] of files.entries()) {
    const target = uploadTarget(urls[i]);
    await checkpoint();
    const bytes = await f.read();
    // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
    const put = await fetchPublic(target.href, {
      method: "PUT",
      body: bytes,
      redirect: "error",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    }).catch(() => null);
    if (!put?.ok) throw new PublishFailure("upload-failed", put ? `HTTP ${put.status}` : null, true);
    out.push({ name: f.name, size: bytes.length, url: `${prefix}${target.pathname}` });
  }
  return out;
}

type Compat = { devModelName: string; devProductName: string; nozzleDiameter: number };
const toCompat = (c: unknown): Compat | null =>
  isRecord(c)
    ? {
        devModelName: text(c.dev_model_name),
        devProductName: text(c.dev_product_name),
        nozzleDiameter: Number(c.nozzle_diameter),
      }
    : null;

/** What the site says a printer's profiles also print on. */
type Compatibility = { compatibility: Compat | null; otherCompatibility: Compat[] };

/** A 3MF that isn't a project the site can slice: sliced already, unreadable, or with no print settings. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);

/** A print profile as it goes up: its 3MF and plate pictures on the site, and the printer the copy is for; then what
 *  that printer's profiles also print on, looked up once the files are up and kept apart, so a failed look-up doesn't
 *  send them again. */
type ProfileFiles = {
  model3Mf: Uploaded;
  details: string[];
  printer: { model: string; variant: number; settingsId: string };
  projectSettings: { layerHeight: string; wallLoops: string; sparseInfillDensity: string };
} & Partial<Compatibility>;

async function compatibilityOf(token: string, settingsId: string): Promise<Compatibility> {
  const compat = await cloud(
    token,
    "GET",
    `/iot-service/api/slicer/device/compatibility?dev_setting_name=${encodeURIComponent(settingsId)}`,
  );
  return {
    compatibility: toCompat(compat.compatibility),
    otherCompatibility: (Array.isArray(compat.other_compatibility) ? compat.other_compatibility : [])
      .map(toCompat)
      .filter((c): c is Compat => c !== null),
  };
}

/** The profile's 3MF as MakerWorld takes it (the 3MF check's copy, where one was needed), with what the site reads
 *  off it: its printer, three of its settings and its plates' pictures, which the site wants with each profile. */
async function profileFiles(
  token: string,
  dir: string,
  plate: { id: string; printId: string; filename: string },
  printer: PublishInput["profiles"][number]["printer"],
  checkpoint: () => Promise<void>,
): Promise<ProfileFiles> {
  // Read once, into a file of the run's own: what's checked is what's sent, whatever happens to the plate's file meanwhile.
  const src = path.join(dir, `${plate.id}.source.3mf`);
  await copyToPublish({ printId: plate.printId, kind: "plate", id: plate.id }, src);
  const copy = path.join(dir, `${plate.id}.3mf`);
  const fixed = await fixThreeMf(src, copy, makerworldThreeMfRules, { printer });
  // One the site can't take whatever the copy changes, as the wizard holds back too: nothing of it goes.
  if (fixed.issues.some((issue) => UNPUBLISHABLE.has(issue.problem))) {
    throw new PublishFailure("not-publishable");
  }
  if (fixed.needsPrinter) throw new PublishFailure("needs-printer", plate.filename);
  const file = fixed.written ? copy : src;
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((await zip.file("Metadata/project_settings.config")?.async("string")) ?? "{}");
    if (isRecord(parsed)) settings = parsed;
  } catch {
    // Read as having none: the site's check says what it lacks.
  }
  const setting = (key: string) => text(firstValue(settings[key]));
  const settingsId = setting("printer_settings_id");
  // Its nozzle, which a file without one would send as 0 ("" read as a number).
  const variant = Number(setting("printer_variant"));
  if (!settingsId || !(variant > 0)) throw new PublishFailure("needs-printer", plate.filename);

  const pictures = Object.keys(zip.files)
    .map((name) => ({ name, n: Number(/^Metadata\/plate_(\d+)\.png$/.exec(name)?.[1]) }))
    .filter((entry) => Number.isInteger(entry.n))
    .toSorted((a, b) => a.n - b.n);
  const pictureFiles: { read: () => Promise<Buffer>; name: string }[] = [];
  for (const picture of pictures) {
    const out = path.join(dir, `${plate.id}-plate_${picture.n}.png`);
    await fs.writeFile(out, await zip.file(picture.name)!.async("nodebuffer"));
    pictureFiles.push({ read: () => fs.readFile(out), name: `plate_${picture.n}.png` });
  }
  const name = /\.3mf$/i.test(plate.filename) ? plate.filename : `${plate.filename}.3mf`;
  const [model3Mf, ...details] = await upload(
    token,
    [{ read: () => fs.readFile(file), name }, ...pictureFiles],
    checkpoint,
  );
  return {
    model3Mf,
    details: details.map((d) => d.url),
    printer: { model: setting("printer_model"), variant, settingsId },
    projectSettings: {
      layerHeight: setting("layer_height"),
      wallLoops: setting("wall_loops"),
      sparseInfillDensity: setting("sparse_infill_density"),
    },
  };
}

/** A remix's original, as the site keeps one: by its `link` (a `url` there is dropped, found by the live check). */
const originalOf = (input: PublishInput) =>
  input.source === "remix" && input.originalUrl ? [{ link: input.originalUrl }] : [];

type State = {
  pictures?: Record<string, string>;
  profiles?: Record<string, ProfileFiles>;
  draftId?: number;
  submitted?: boolean;
  designId?: number;
  modelId?: string;
  /** Each further profile's draft, by the plate it's of, and whether it was submitted and approved. */
  added?: Record<string, { draftId: number; submitted?: boolean; approved?: boolean }>;
};

const picture = (url: string, i: number) => ({ name: `picture-${i + 1}.jpg`, url });

const DRAFTS_PAGE = 50;

type Review =
  { state: "reviewing" } | { state: "approved"; designId: number } | { state: "rejected"; reason: string | null };

/** Where a submitted draft stands: still in review, or approved as a design, or turned down and why. Each status's
 *  first page is looked through first, then the rest of each list that has more, a page at a time. */
async function reviewOf(token: string, draftId: number): Promise<Review> {
  const statuses = ["approved", "rejected", "reviewing", "editing"];
  // The draft, if it's on that page of a status's list, and the ids the page holds.
  const lookUp = async (status: string, offset: number) => {
    const list = await cloud(
      token,
      "GET",
      `/design-service/my/drafts?offset=${offset}&limit=${DRAFTS_PAGE}&status=${status}`,
    );
    const hits = Array.isArray(list.hits) ? list.hits : [];
    const hit = hits.find((d) => isRecord(d) && Number(d.id) === draftId);
    return { hit: isRecord(hit) ? hit : null, ids: hits.map((d) => Number(isRecord(d) ? d.id : NaN)) };
  };
  const found = async (status: string, hit: Record<string, unknown>): Promise<Review> => {
    const designId = Number(hit.designId);
    if (status === "approved" && designId) return { state: "approved", designId };
    if (status === "rejected") return { state: "rejected", reason: await rejectionOf(token, draftId) };
    // "editing" is where a draft goes back to after a failed slice check, which says so in a message.
    if (status === "editing") {
      const reason = await rejectionOf(token, draftId);
      if (reason) return { state: "rejected", reason };
    }
    return { state: "reviewing" };
  };

  const longer: { status: string; seen: Set<number> }[] = [];
  for (const status of statuses) {
    const { hit, ids } = await lookUp(status, 0);
    if (hit) return found(status, hit);
    if (ids.length >= DRAFTS_PAGE) longer.push({ status, seen: new Set(ids) });
  }
  for (const { status, seen } of longer) {
    for (let offset = DRAFTS_PAGE; ; offset += DRAFTS_PAGE) {
      const { hit, ids } = await lookUp(status, offset);
      if (hit) return found(status, hit);
      // A short page is the list's last; one with nothing new is a list that doesn't page.
      const fresh = ids.filter((id) => !seen.has(id));
      if (ids.length < DRAFTS_PAGE || !fresh.length) break;
      for (const id of fresh) seen.add(id);
    }
  }
  return { state: "reviewing" };
}

/** Why the site turned a draft down, from the message it sent: its slice check's words, with the plate. */
async function rejectionOf(token: string, draftId: number): Promise<string | null> {
  const messages = await cloud(token, "GET", "/user-service/my/messages?type=2&offset=0&limit=50").catch(() => ({}));
  for (const message of Array.isArray((messages as Record<string, unknown>).hits)
    ? (messages as { hits: unknown[] }).hits
    : []) {
    if (!isRecord(message)) continue;
    for (const value of Object.values(message)) {
      const info = isRecord(value) && isRecord(value.draftInfo) ? value.draftInfo : null;
      if (!info || Number(info.id) !== draftId) continue;
      const desc = text(info.resultDesc).trim();
      const plate = text(info.resultPlate).trim();
      return [plate ? `Plate ${plate}` : "", desc].filter(Boolean).join(": ") || null;
    }
  }
  return null;
}

/** Waits for the review of the draft; null while it's still going after this run's share of waiting. */
async function awaitReview(run: PublishRun, token: string, draftId: number): Promise<number | null> {
  const until = Date.now() + reviewTiming.waitMs;
  for (;;) {
    const review = await reviewOf(token, draftId);
    if (review.state === "approved") return review.designId;
    if (review.state === "rejected") throw new PublishFailure("rejected", review.reason);
    if (Date.now() >= until || !(await run.wait(reviewTiming.pollMs))) return null;
  }
}

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const token = await bearerOf(run.userId);
  if (!token) throw new PublishFailure("not-signed-in");
  const input = run.input;
  const state = run.state as State;
  const isPrivate = input.visibility !== "public";
  // A draft holds only the first print profile: the rest aren't prepared or sent for one.
  const sending = input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: { plates: { select: { id: true, printId: true, filename: true } } },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = SITE_LICENSES[input.license];
  if (!license) throw new PublishFailure("license-not-offered");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-publish-"));
  try {
    // Pictures, and then each profile's files, kept as they go up: a run cut short doesn't send them again.
    if (!state.pictures) {
      await run.save({ step: "uploading" });
      const ids = [...new Set([...input.pictures, ...sending.flatMap((p) => p.pictures)])];
      const files = ids.map((id, i) => ({
        read: () => readToPublish({ printId: run.printId, kind: "picture", id }),
        name: `picture-${i + 1}.jpg`,
      }));
      const sent = await upload(token, files, () => run.save({ step: "uploading" }));
      state.pictures = Object.fromEntries(ids.map((id, i) => [id, sent[i].url]));
      await run.save({ state });
    }
    state.profiles ??= {};
    for (const profile of sending) {
      let files = state.profiles[profile.plateId];
      if (!files) {
        const plate = print.plates.find((p) => p.id === profile.plateId);
        if (!plate) throw new PublishFailure("profile-gone");
        files = await profileFiles(token, dir, plate, profile.printer, () => run.save({ step: "uploading" }));
        state.profiles[profile.plateId] = files;
        await run.save({ state });
      }
      if (!files.otherCompatibility) {
        Object.assign(files, await compatibilityOf(token, files.printer.settingsId));
        await run.save({ state });
      }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  const pics = (ids: string[]) => ids.map((id, i) => picture(state.pictures![id], i));
  const profileFields = (profile: PublishInput["profiles"][number]) => {
    const files = state.profiles![profile.plateId];
    const own = pics(profile.pictures.length ? profile.pictures : input.pictures.slice(0, 1));
    return {
      profileTitle: profile.title,
      profileSummary: "",
      profileCover: own[0]?.url ?? "",
      auxiliaryPictures: own,
      details: files.details,
      model3Mf: files.model3Mf,
      printer: files.printer,
      compatibility: files.compatibility ?? null,
      otherCompatibility: files.otherCompatibility ?? [],
      projectSettings: files.projectSettings,
    };
  };
  const [first, ...rest] = sending;
  const design = {
    title: input.title,
    summary: descriptionHtml(input.description),
    categoryId: Number(input.categoryId),
    tags: input.tags,
    cover: state.pictures![input.pictures[0]],
    nsfw: false,
    modelId: "",
    profileId: 0,
    license,
    region: "",
    modelSource: input.source,
    original: originalOf(input),
    realPictures: pics(input.pictures),
    designPictures: [],
    modelFiles: [],
    designSetting: { submitAsPrivate: isPrivate, makerLab: "", makerLabVersion: "" },
    draftSetting: { createStep: "", createWith3mf: true, customGCode: false },
    instanceSetting: {
      submitAsPrivate: isPrivate,
      isPrinterPresetChanged: false,
      isPrinterTested: false,
      isDonateToAuthor: false,
      makerLab: "",
      makerLabVersion: "",
    },
    syncToMWGlobal: false,
    paidSetting: { isPaid: false, crowdfunding: 0 },
    isAIGC: false,
    ...profileFields(first),
  };

  if (!state.draftId) {
    await run.save({ step: "draft" });
    const created = await cloud(token, "POST", "/design-service/my/draft", {
      ...design,
      mode: "uploadFile",
      clickWhich: "save",
    });
    const draftId = Number(created.id);
    if (!draftId) throw new PublishFailure("site-refused", siteMessage(created) ?? "MakerWorld made no draft");
    state.draftId = draftId;
    await run.save({ state });
  }
  const draftUrl = `${manifest.site}/en/my/models/drafts/${state.draftId}/edit`;
  await run.drafted(draftUrl);
  if (input.visibility === "draft") return { url: draftUrl, externalId: null, draft: true };

  if (!state.submitted) {
    await cloud(token, "PUT", `/design-service/my/draft/${state.draftId}`, {
      ...design,
      id: state.draftId,
      mode: "editModelDraft",
      clickWhich: "publish",
    });
    // A Stop that came while the draft was updated stops it here, before it goes for review.
    await run.save({ state });
    await cloud(token, "POST", `/design-service/my/draft/${state.draftId}/submit`, {});
    state.submitted = true;
    await run.save({ state, step: "reviewing", status: "reviewing" });
  }
  if (!state.designId) {
    const designId = await awaitReview(run, token, state.draftId);
    if (!designId) return "pending";
    // Its page is there from now on, whatever comes of the profiles after the first.
    await run.published(makerworldModelUrl(String(designId)));
    const read = await cloud(token, "GET", `/design-service/design/${designId}`);
    const modelId = text(read.modelId);
    // The further profiles are sent against it: an answer without one (cut short) is looked up again.
    if (rest.length && !modelId) throw new PublishFailure("site-unreachable", null, true);
    state.designId = designId;
    state.modelId = modelId;
    await run.save({ state, status: "running" });
  }

  // The rest of its profiles, each one a draft of its own against the design.
  state.added ??= {};
  for (const [i, profile] of rest.entries()) {
    const added = state.added[profile.plateId];
    if (added?.approved) continue;
    await run.save({ step: `profile ${i + 2} of ${input.profiles.length}`, status: "running" });
    if (!added) {
      const created = await cloud(token, "POST", "/design-service/my/draft", {
        ...profileFields(profile),
        title: profile.title,
        modelId: state.modelId,
        parentId: state.designId,
        profileId: 0,
        modelSource: "profile",
        mode: "addProfile",
        clickWhich: "publish",
        original: [],
        instanceSetting: {
          submitAsPrivate: isPrivate,
          isPrinterPresetChanged: false,
          isPrinterTested: true,
          isDonateToAuthor: false,
          makerLab: "",
          makerLabVersion: "",
        },
        draftSetting: { customGCode: false },
        unsupportedDevModels: [],
        syncToMWGlobal: true,
      });
      const draftId = Number(created.id);
      if (!draftId) throw new PublishFailure("site-refused", siteMessage(created) ?? "MakerWorld made no draft");
      state.added[profile.plateId] = { draftId };
      await run.save({ state });
    }
    const entry = state.added[profile.plateId];
    if (!entry.submitted) {
      await cloud(token, "POST", `/design-service/my/draft/${entry.draftId}/submit`, {});
      entry.submitted = true;
      await run.save({ state, status: "reviewing" });
    }
    if (!(await awaitReview(run, token, entry.draftId))) return "pending";
    entry.approved = true;
    await run.save({ state, status: "running" });
  }
  return { url: makerworldModelUrl(String(state.designId)), externalId: String(state.designId), draft: false };
}

/** Its categories by id, a sub-category under its parent's ("3D Printer/Test Models"). */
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

export const makerworldPublisher: ProviderPublisher = {
  options: async () => ({ categories: categoryOptions(), licenses: Object.keys(SITE_LICENSES) }),
  signedIn: async (userId) => Boolean(await bearerOf(userId)),
  publish,
};
