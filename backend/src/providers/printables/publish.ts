// Publishing a model to Printables, through what its own upload page calls on its GraphQL API, as the user, with the
// sign-in Thingport Grab sends (session.ts); a run with no fresh one waits for Grab to send one. Each file goes up to a
// form Printables hands out and is read there as an STL or 3MF, a G-code, a picture or something else; the model is
// saved with them as a draft, then published, which Printables may hold for approval first
// (docs/PROVIDER_DEVELOPMENT.md, Publishing).

import path from "node:path";
import { openAsBlob } from "node:fs";
import sharp from "sharp";
import { IMPORT_BROWSER_USER_AGENT } from "../../config";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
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
import { crc32cBase64OfFile } from "../../utils/crc32c";
import { fetchPublic } from "../../utils/remoteRequest";
import { credentialRequest } from "../credentialRequest";
import { PRINTABLES_LICENSE_IDS } from "./license";
import manifest from "./manifest.generated";
import { printablesAccessToken, printablesSignedIn, rejectPrintablesSession } from "./session";
import { printablesModelUrl } from "./urls.generated";
import { plateFileToPublish } from "../../services/publish/files";
import { managedPrintFilePath } from "../../services/printFileService";

const GRAPHQL = manifest.endpoints.graphql;
const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** Between calls: it throttles quick ones. Then how long a run waits on its files being read, and on an approval,
 *  before it gives way to the runs behind it, and between looks. */
export const printablesTiming = { paceMs: 400, processedWaitMs: 5 * 60_000, approvalWaitMs: 5 * 60_000, pollMs: 5_000 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Its `errors { field messages }`, as one line a person can read. */
function errorsText(errors: unknown): string | null {
  if (!Array.isArray(errors) || !errors.length) return null;
  const lines = errors
    .filter(isRecord)
    .map((e) => {
      const messages = Array.isArray(e.messages) ? e.messages.map(text).filter(Boolean).join(" ") : text(e.message);
      return [text(e.field), messages].filter(Boolean).join(": ");
    })
    .filter(Boolean);
  return lines.join("; ").slice(0, 500) || null;
}

/** `cancelled`: the run's, asked once the call has waited its turn, so a Stop meanwhile sends nothing. `whole`: an
 *  answer that came with errors is no answer, rather than as much of one as it holds. */
type CallOptions = { cancelled?: () => boolean; whole?: boolean };

async function graphql(
  token: string | null,
  query: string,
  variables: Record<string, unknown> = {},
  { cancelled, whole = false }: CallOptions = {},
) {
  await pause(printablesTiming.paceMs);
  if (cancelled?.()) throw new PublishFailure("cancelled");
  let res: Response;
  try {
    res = await credentialRequest("printables-api", GRAPHQL, {
      method: "POST",
      headers: {
        "User-Agent": IMPORT_BROWSER_USER_AGENT,
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: manifest.site,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  // Turned down: it waits for a fresh sign-in, as a run that has none does.
  if (res.status === 401 && token) throw new NeedsSignIn(token);
  if (res.status === 401) throw new PublishFailure("not-signed-in");
  if (res.status === 429 || res.status >= 500) throw new PublishFailure("site-unreachable", null, true);
  const message = errorsText(body?.errors);
  if (message && /throttl/i.test(message)) throw new PublishFailure("site-unreachable", message, true);
  // A sign-in it no longer takes, said in its answer: waited out as a 401 is. Not being allowed something is a refusal.
  if (message && /not authenticated|unauthenticated|\blog ?in\b/i.test(message)) {
    if (token) throw new NeedsSignIn(token);
    throw new PublishFailure("not-signed-in", message);
  }
  if (message && /permission/i.test(message)) throw new PublishFailure("site-refused", message);
  if (message && whole) throw new PublishFailure("site-unreachable", message, true);
  if (!res.ok || !body || !isRecord(body.data))
    throw new PublishFailure("site-refused", message ?? `HTTP ${res.status}`);
  return body.data;
}

/** A mutation's own answer, `{ ok errors output }`, or its refusal in its own words. */
async function mutate(
  token: string,
  query: string,
  variables: Record<string, unknown>,
  field: string,
  cancelled: () => boolean,
) {
  const data = await graphql(token, query, variables, { cancelled });
  const answer = isRecord(data[field]) ? data[field] : {};
  if (answer.ok === false || !("ok" in answer)) {
    throw new PublishFailure("site-refused", errorsText(answer.errors) ?? `Printables refused ${field}`);
  }
  return answer;
}

/** No fresh sign-in: the run waits for Thingport Grab to send one. `rejected`, the token Printables turned down. */
class NeedsSignIn extends Error {
  constructor(readonly rejected: string | null = null) {
    super("Printables needs a fresh sign-in");
  }
}

async function tokenOf(userId: string): Promise<string> {
  const token = await printablesAccessToken(userId);
  if (!token) throw new NeedsSignIn();
  return token;
}

const UPLOAD = `mutation UploadModel($fileName: String!, $folder: String!, $unzip: Boolean!, $imageHeight: Int, $imageWidth: Int) {
  upload: printFileUpload2(fileName: $fileName, folder: $folder, unzip: $unzip, imageHeight: $imageHeight, imageWidth: $imageWidth) {
    ok errors { field messages } uploadData { url fields } fileUpload { id }
  }
}`;
const UPLOAD_FINISHED = `mutation UploadModelFinished($fileUploadId: ID!, $crc32c: String) {
  uploadFinished: printFileUploadFinished(fileUploadId: $fileUploadId, crc32c: $crc32c) { ok errors { field messages } output { id } }
}`;
const POLL = `query PollFileUploads($ids: [ID!]!) {
  fileUploads: modelFileUploads(ids: $ids) {
    id isProcessed notInspectedFiles
    gcodes { id name folder } stls { id name folder } slas { id name folder } otherFiles { id name folder } images { id }
  }
}`;
const MODEL_UPDATE = `mutation ModelUpdate($id: ID, $name: String, $summary: String, $description: String, $category: ID,
  $tags: [ID], $license: ID, $authorship: PrintAuthorshipEnum, $remixParents: [ID], $remixDescription: String,
  $draft: Boolean, $nsfw: Boolean, $aiGenerated: Boolean, $politicalContent: Boolean, $mainImage: ID,
  $stls: [STLFileInputType], $gcodes: [GcodeFileInputType], $slas: [SLAFileInputType], $otherFiles: [OtherFileInputType],
  $images: [PrintImageInputType]) {
  modelUpdate(id: $id, name: $name, summary: $summary, description: $description, category: $category, tags: $tags,
    license: $license, authorship: $authorship, remixParents: $remixParents, remixDescription: $remixDescription,
    draft: $draft, nsfw: $nsfw, aiGenerated: $aiGenerated, politicalContent: $politicalContent, mainImage: $mainImage,
    stls: $stls, gcodes: $gcodes, slas: $slas, otherFiles: $otherFiles, images: $images) {
    ok errors { field messages } output { id slug }
  }
}`;
const PUBLISH_REQUEST = `mutation PrintPublishRequest($printId: ID!) {
  printPublishRequest(printId: $printId) { ok errors { field messages } output { id status } }
}`;
const MODEL_STATE = `query ModelState($id: ID!) {
  model: print(id: $id) { id slug datePublished draftReason publishApprovalRequired publishRequests { id status } }
}`;

/** One file as Printables read it, by the kind it filed it as. */
type Read = { kind: "stls" | "gcodes" | "slas" | "otherFiles" | "images"; id: string; name: string; folder: string };

type State = {
  modelId?: string;
  /** Each file's upload, by its key ("picture:<id>", "plate:<id>", "file:<id>"), once it's up. */
  uploads?: Record<string, string>;
  /** What Printables read each upload as, once it has. */
  read?: Record<string, Read[]>;
  saved?: boolean;
  requested?: boolean;
};

/** Uploads one file as its page does: a form to post it to, then word that it's up, with its checksum. */
async function uploadFile(
  run: PublishRun,
  token: string,
  file: string,
  name: string,
  folder: string,
  image: boolean,
): Promise<string> {
  const ext = path.extname(name);
  const fileName = `${path.basename(name, ext).slice(0, 150 - ext.length)}${ext}`;
  let size: { imageWidth?: number; imageHeight?: number } = {};
  if (image) {
    const meta = await sharp(file)
      .metadata()
      .catch(() => null);
    if (meta?.width && meta.height) size = { imageWidth: meta.width, imageHeight: meta.height };
  }
  const answer = await mutate(token, UPLOAD, { fileName, folder, unzip: false, ...size }, "upload", run.cancelled);
  const data = isRecord(answer.uploadData) ? answer.uploadData : {};
  const uploadId = text(isRecord(answer.fileUpload) ? answer.fileUpload.id : "");
  const target = uploadTarget(data.url);
  if (!uploadId) throw new PublishFailure("site-refused", "Printables gave no upload");
  const form = new FormData();
  for (const [key, value] of Object.entries(isRecord(data.fields) ? data.fields : {})) form.set(key, text(value));
  form.append("file", await openAsBlob(file), fileName);
  // A Stop that came while Printables handed out its address sends no file.
  if (run.cancelled()) throw new PublishFailure("cancelled");
  // Connected only to an address it resolved and checked: a name that resolves onto the instance's network is refused.
  const posted = await fetchPublic(target.href, {
    method: "POST",
    body: form,
    redirect: "error",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch(() => null);
  if (!posted?.ok) throw new PublishFailure("upload-failed", posted ? `HTTP ${posted.status}` : null, true);
  await mutate(
    token,
    UPLOAD_FINISHED,
    { fileUploadId: uploadId, crc32c: await crc32cBase64OfFile(file) },
    "uploadFinished",
    run.cancelled,
  );
  return uploadId;
}

/** The address a file goes to, from Printables' answer: only a web address, never one on the instance's network. */
function uploadTarget(raw: unknown): URL {
  let url: URL;
  try {
    url = new URL(text(raw));
  } catch {
    throw new PublishFailure("site-refused", "Printables gave no upload address");
  }
  if (url.protocol !== "https:" || /^[\d.]+$|^\[|:/.test(url.hostname) || !url.hostname.includes(".")) {
    throw new PublishFailure("site-refused", "Printables gave an upload address Thingport won't send files to");
  }
  return url;
}

/** Waits for Printables to read the uploads; null while it hasn't after this run's share of waiting. */
async function awaitRead(run: PublishRun, token: string, uploads: string[]): Promise<Record<string, Read[]> | null> {
  const until = Date.now() + printablesTiming.processedWaitMs;
  for (;;) {
    // A read cut short (errors beside a part of it) would send the model without the files it left out: tried again.
    const data = await graphql(token, POLL, { ids: uploads }, { whole: true });
    const all = (Array.isArray(data.fileUploads) ? data.fileUploads : []).filter(isRecord);
    const refused = all.flatMap((u) => (Array.isArray(u.notInspectedFiles) ? u.notInspectedFiles : []));
    if (refused.length) {
      const first = isRecord(refused[0]) ? refused[0] : {};
      const name = text(first.virtual_filename) || text(first.filename);
      throw new PublishFailure("site-refused", [name, text(first.error)].filter(Boolean).join(": ") || null);
    }
    if (all.length >= uploads.length && all.every((u) => u.isProcessed === true)) {
      return Object.fromEntries(
        all.map((u) => [
          text(u.id),
          (["stls", "gcodes", "slas", "otherFiles", "images"] as const).flatMap((kind) =>
            (Array.isArray(u[kind]) ? u[kind] : []).filter(isRecord).map((f) => ({
              kind,
              id: text(f.id),
              name: text(f.name),
              folder: text(f.folder),
            })),
          ),
        ]),
      );
    }
    if (Date.now() >= until || !(await run.wait(printablesTiming.pollMs))) return null;
  }
}

/** Its authorship for a source: a model of one's own, a remix, or another's posted as it is. */
const AUTHORSHIP: Record<PublishInput["source"], string> = { original: "author", remix: "remix", reupload: "reupload" };

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  try {
    return await send(run);
  } catch (err) {
    if (!(err instanceof NeedsSignIn)) throw err;
    // One Printables turned down is no longer offered as a sign-in, so the connection says so too.
    if (err.rejected) await rejectPrintablesSession(run.userId, err.rejected);
    // Grab, asking whether a run waits (printablesWanted), renews it in the browser and sends it.
    await run.save({ step: "sign-in", status: "reviewing" });
    return "pending";
  }
}

async function send(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const token = await tokenOf(run.userId);
  const input = run.input;
  const state = run.state as State;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      assetsPath: true,
      plates: { select: { id: true, filename: true, folder: true, storagePath: true, sourcePath: true } },
      files: {
        where: { storagePath: { not: PENDING_STORAGE_PATH } },
        select: { id: true, filename: true, folder: true, storagePath: true },
      },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = Object.entries(PRINTABLES_LICENSE_IDS).find(([, id]) => id === input.license)?.[0];
  if (!license) throw new PublishFailure("license-not-offered");

  const details = {
    name: input.title,
    summary: input.summary,
    description: descriptionHtml(input.description),
    category: input.categoryId,
    tags: input.tags,
    license,
    authorship: AUTHORSHIP[input.source],
    remixParents: input.source === "original" || !input.originalUrl ? [] : [input.originalUrl],
    remixDescription: input.source === "remix" ? input.remixNote : null,
    nsfw: false,
    aiGenerated: input.aiGenerated ?? false,
    politicalContent: false,
  };

  // Saved as a draft first, as its page does, so everything after has a model to belong to.
  if (!state.modelId) {
    await run.save({ step: "draft" });
    const answer = await mutate(token, MODEL_UPDATE, { ...details, draft: true }, "modelUpdate", run.cancelled);
    const id = text(isRecord(answer.output) ? answer.output.id : "");
    if (!id) throw new PublishFailure("site-refused", "Printables made no model");
    state.modelId = id;
    await run.save({ state });
  }
  // Its draft there until it's out: what the user finishes or removes, should a later step fail.
  const editUrl = `${manifest.site}/model/${state.modelId}/edit`;
  await run.drafted(editUrl);

  // Each picture and file, kept as it goes up: a run cut short doesn't send it again.
  state.uploads ??= {};
  // Each file is found only when it goes up: one sent already may since have gone from here.
  const sources: { key: string; file: () => string; name: string; folder: string; image: boolean }[] = [
    ...input.pictures.map((id, i) => ({
      key: `picture:${id}`,
      file: () => previewImagePath(id, print.assetsPath),
      name: `picture-${i + 1}.jpg`,
      folder: "",
      image: true,
    })),
    ...input.files.map((f) => {
      const plate = f.kind === "plate" ? print.plates.find((p) => p.id === f.id) : undefined;
      const row = plate ?? (f.kind === "plate" ? undefined : print.files.find((p) => p.id === f.id));
      if (!row) throw new PublishFailure("profile-gone");
      return {
        key: `${f.kind}:${f.id}`,
        // A plate through the file door; a supporting file is read where its row says, as its download is.
        file: () => (plate ? plateFileToPublish(plate) : managedPrintFilePath(row)),
        name: row.filename,
        folder: row.folder ?? "",
        image: false,
      };
    }),
  ];
  for (const source of sources) {
    if (state.uploads[source.key]) continue;
    await run.save({ step: "uploading" });
    const fresh = await tokenOf(run.userId);
    state.uploads[source.key] = await uploadFile(run, fresh, source.file(), source.name, source.folder, source.image);
    await run.save({ state });
  }

  if (!state.read) {
    await run.save({ step: "reading" });
    const read = await awaitRead(run, await tokenOf(run.userId), Object.values(state.uploads));
    if (!read) return "pending";
    state.read = read;
    await run.save({ state });
  }

  if (!state.saved) {
    const all = sources.flatMap((s) => state.read![state.uploads![s.key]] ?? []);
    const files = (kind: Read["kind"]) =>
      all.filter((f) => f.kind === kind).map((f) => ({ id: f.id, folder: f.folder, name: f.name, note: "" }));
    // Pictures in the order picked, the cover first.
    const images = input.pictures.flatMap((id) =>
      (state.read![state.uploads![`picture:${id}`]] ?? [])
        .filter((f) => f.kind === "images")
        .map((f) => ({ id: f.id })),
    );
    await mutate(
      await tokenOf(run.userId),
      MODEL_UPDATE,
      {
        ...details,
        id: state.modelId,
        draft: true,
        stls: files("stls"),
        gcodes: files("gcodes"),
        slas: files("slas"),
        otherFiles: files("otherFiles"),
        images,
        mainImage: images[0]?.id ?? null,
      },
      "modelUpdate",
      run.cancelled,
    );
    state.saved = true;
    await run.save({ state });
  }

  if (input.visibility === "draft") return { url: editUrl, externalId: null, draft: true };

  if (!state.requested) {
    // A Stop that came while its sign-in was read, or as the call waited its turn, stops it before the model goes public.
    await mutate(
      await tokenOf(run.userId),
      PUBLISH_REQUEST,
      { printId: state.modelId },
      "printPublishRequest",
      run.cancelled,
    );
    state.requested = true;
    await run.save({ state, step: "reviewing", status: "reviewing" });
  } else {
    // Back from a wait for a fresh sign-in, say: it says it waits on Printables again, not for a sign-in.
    await run.save({ step: "reviewing", status: "reviewing" });
  }
  // Published at once, or held for Printables' approval, which a draft reason says it turned down.
  const until = Date.now() + printablesTiming.approvalWaitMs;
  for (;;) {
    const data = await graphql(await tokenOf(run.userId), MODEL_STATE, { id: state.modelId });
    const model = isRecord(data.model) ? data.model : {};
    if (text(model.datePublished)) {
      return { url: printablesModelUrl(state.modelId!), externalId: state.modelId!, draft: false };
    }
    const requests = (Array.isArray(model.publishRequests) ? model.publishRequests : []).filter(isRecord);
    if (requests.some((r) => /reject|denied|declined/i.test(text(r.status)))) {
      throw new PublishFailure("rejected", text(model.draftReason) || null);
    }
    if (Date.now() >= until || !(await run.wait(printablesTiming.pollMs))) return "pending";
  }
}

type LicenseRow = { id: string; selectable: boolean; afterRemix: string[] };
let licenses: { at: number; rows: LicenseRow[] } | null = null;

/** Its licences, and which a remix of each may take, from its own public list (read again after an hour). */
async function licenseRows(): Promise<LicenseRow[]> {
  if (licenses && Date.now() - licenses.at < 60 * 60_000) return licenses.rows;
  // Kept an hour: an answer with errors beside it isn't kept as the whole list.
  const data = await graphql(
    null,
    "query Licenses { licenses { id isSelectable allowedLicensesAfterRemixing { id } } }",
    {},
    { whole: true },
  );
  const rows = (Array.isArray(data.licenses) ? data.licenses : []).filter(isRecord).map((l) => ({
    id: text(l.id),
    selectable: l.isSelectable === true,
    afterRemix: (Array.isArray(l.allowedLicensesAfterRemixing) ? l.allowedLicensesAfterRemixing : [])
      .filter(isRecord)
      .map((a) => text(a.id)),
  }));
  licenses = { at: Date.now(), rows };
  return rows;
}

let categories: { at: number; rows: PublishOptions["categories"] } | null = null;

/** Its category tree, from its own public list (read again after a day). */
async function categoryRows(): Promise<PublishOptions["categories"]> {
  if (categories && Date.now() - categories.at < 24 * 60 * 60_000) return categories.rows;
  const data = await graphql(
    null,
    "query Categories { categories { id name level path { id } } }",
    {},
    { whole: true },
  );
  const rows = (Array.isArray(data.categories) ? data.categories : []).filter(isRecord).map((c) => {
    const trail = (Array.isArray(c.path) ? c.path : []).filter(isRecord).map((p) => text(p.id));
    const parent = trail.findLast((id) => id !== text(c.id)) ?? null;
    return { id: text(c.id), name: text(c.name), parentId: parent };
  });
  categories = { at: Date.now(), rows };
  return rows;
}

async function options(): Promise<PublishOptions> {
  const [rows, tree] = await Promise.all([licenseRows(), categoryRows()]);
  const thingport = (id: string) => PRINTABLES_LICENSE_IDS[id];
  const offered = rows.filter((r) => r.selectable && thingport(r.id));
  return {
    categories: tree,
    licenses: offered.map((r) => thingport(r.id)),
    remixLicenses: Object.fromEntries(
      offered.map((r) => [thingport(r.id), r.afterRemix.map(thingport).filter((id): id is string => Boolean(id))]),
    ),
  };
}

export const printablesPublisher: ProviderPublisher = {
  options,
  signedIn: printablesSignedIn,
  publish,
};
