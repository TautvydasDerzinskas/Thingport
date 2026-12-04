// Publishing a model to Thingiverse through its official API, as the user, with their own app's sign-in (account.ts):
// never the instance's App Token, whose account isn't theirs. The Thing is made unpublished first, so everything after
// has one to belong to. Each picture and file goes up to the storage form Thingiverse hands out, on its own site, and is
// then finalized on the API. Last it's published, or left unpublished as a draft to finish there
// (docs/PROVIDER_DEVELOPMENT.md, Publishing).

import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { prisma } from "../../db";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { isCloudflareChallenge } from "../../services/flaresolverr";
import { previewImagePath } from "../../services/previewImageService";
import { managedPrintFilePath } from "../../services/printFileService";
import { descriptionMarkdown } from "../../services/publish/description";
import { plateFileToPublish } from "../../services/publish/files";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishInput,
  type PublishOptions,
  type PublishOutcome,
  type PublishRun,
} from "../../services/publish/types";
import { browserFetch } from "../../utils/browserFetch";
import { assertCredentialDestination, browserCredentialRequest } from "../credentialRequest";
import { rejectThingiverseUserToken, thingiverseUserAccount, thingiverseUserToken } from "./account";
import { THINGIVERSE_LICENSE_CODES } from "./license";
import manifest from "./manifest.generated";
import { thingiverseReadToken } from "./token";
import { parseThingiverseThingUrl, thingiverseThingUrl, urls } from "./urls.generated";

const API = manifest.endpoints.api;
const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** Between calls: it answers quick ones with a challenge. Then how long a run waits on a Thing it published to show as
 *  published before it gives way to the runs behind it, and between looks; and how long its categories are kept. */
export const thingiverseTiming = {
  paceMs: 500,
  publishedWaitMs: 2 * 60_000,
  pollMs: 5_000,
  categoriesMs: 24 * 60 * 60_000,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Its refusal in its own words: `{ error }`, or the `{ errors: [...] }` its publish call answers with. */
function errorText(data: unknown): string | null {
  if (!isRecord(data)) return null;
  const lines = [data.error, ...(Array.isArray(data.errors) ? data.errors : [])]
    .map((e) => (isRecord(e) ? text(e.message) || text(e.error) : text(e)))
    .filter(Boolean);
  return lines.join("; ").slice(0, 500) || null;
}

/** Thingiverse turned the user's sign-in down: it's marked so, and the run ends asking for a new one. */
class SignInRefused extends Error {
  constructor(readonly token: string) {
    super("Thingiverse turned the sign-in down");
  }
}

type Body = Record<string, unknown> | URLSearchParams;

/** One call to its API as the user. `cancelled`: the run's, asked once the call has waited its turn, so a Stop meanwhile
 *  sends nothing. */
async function call(
  token: string,
  method: "GET" | "POST" | "PATCH",
  url: string,
  body: Body | null = null,
  cancelled?: () => boolean,
): Promise<unknown> {
  await pause(thingiverseTiming.paceMs);
  if (cancelled?.()) throw new PublishFailure("cancelled");
  const form = body instanceof URLSearchParams;
  let res: Response;
  try {
    res = await browserCredentialRequest("thingiverse-api", url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" } : {}),
      },
      body: body ? (form ? body.toString() : JSON.stringify(body)) : undefined,
      timeoutMs: CALL_TIMEOUT_MS,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    throw new PublishFailure("site-unreachable", null, true);
  }
  if (res.status === 429 || res.status >= 500 || isCloudflareChallenge(res.headers)) {
    await res.body?.cancel().catch(() => undefined);
    throw new PublishFailure("site-unreachable", null, true);
  }
  let read: string;
  try {
    read = await res.text();
  } catch {
    // Cut off as its answer came in: as out of reach as one that never came.
    throw new PublishFailure("site-unreachable", null, true);
  }
  let data: unknown = null;
  try {
    data = JSON.parse(read);
  } catch {
    // Not JSON: said below.
  }
  if (res.status === 401) throw new SignInRefused(token);
  // A denial without its JSON is Cloudflare's, which says nothing of the sign-in.
  if (res.status === 403 && data === null) throw new PublishFailure("site-unreachable", null, true);
  if (!res.ok || data === null) throw new PublishFailure("site-refused", errorText(data) ?? `HTTP ${res.status}`);
  if (isRecord(data) && Array.isArray(data.errors) && data.errors.length) {
    throw new PublishFailure("site-refused", errorText(data));
  }
  return data;
}

let categories: { at: number; rows: PublishOptions["categories"] } | null = null;

/** Its categories, each top one's from its own page (read again after a day). `cancelled`: a run's, so a Stop sends no
 *  more of their calls. */
async function categoryRows(token: string, cancelled?: () => boolean): Promise<PublishOptions["categories"]> {
  if (categories && Date.now() - categories.at < thingiverseTiming.categoriesMs) return categories.rows;
  const rows: PublishOptions["categories"] = [];
  for (const top of records(await call(token, "GET", `${API}/categories`, null, cancelled))) {
    const id = text(top.id);
    if (!id) continue;
    rows.push({ id, name: text(top.name), parentId: null });
    if (!text(top.slug)) continue;
    const page = await call(token, "GET", `${API}/categories/${encodeURIComponent(text(top.slug))}`, null, cancelled);
    for (const child of records(isRecord(page) ? page.children : [])) {
      if (text(child.id)) rows.push({ id: text(child.id), name: text(child.name), parentId: id });
    }
  }
  categories = { at: Date.now(), rows };
  return rows;
}

/** Where a file goes up to, from its answer: a form on its own site only, which takes no sign-in. */
function storageTarget(raw: unknown): URL {
  let url: URL | null = null;
  try {
    url = new URL(text(raw));
  } catch {
    // Said below.
  }
  if (!url || url.protocol !== "https:" || url.port || url.username || !urls.isHost(url.hostname)) {
    throw new PublishFailure("site-refused", "Thingiverse gave an upload address Thingport won't send files to");
  }
  return url;
}

/** Where an upload is finalized, from the same answer: its API only, as that call carries the sign-in. */
function finalizeTarget(raw: unknown): URL {
  try {
    return assertCredentialDestination("thingiverse-api", text(raw));
  } catch {
    throw new PublishFailure("site-refused", "Thingiverse gave an address Thingport won't send the sign-in to");
  }
}

/** Uploads one file to the Thing as its API has it done: a storage form to post it to, then finalized with that form's
 *  fields. Its id there: a picture's is its image's. `file` finds it once the form is in hand, as it may have moved
 *  while Thingiverse handed that out. */
async function upload(
  run: PublishRun,
  token: string,
  thingId: string,
  file: () => Promise<string>,
  name: string,
): Promise<string> {
  const handed = await call(token, "POST", `${API}/things/${thingId}/files`, { filename: name }, run.cancelled);
  const fields = isRecord(handed) && isRecord(handed.fields) ? handed.fields : {};
  const target = storageTarget(isRecord(handed) ? handed.action : null);
  const finalize = finalizeTarget(fields.success_action_redirect);
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, text(value));
  // Last, as a storage form's policy has it.
  const where = await file();
  // Moved as it was found, it's found again on the next try. Gone by what the disk says of it then, as the error
  // opening it throws differs between Node releases; one it can't read, or a disk failing, isn't tried again.
  let blob: Blob;
  try {
    blob = await openAsBlob(where);
  } catch (err) {
    const gone = await stat(where).then(
      () => false,
      (missing: NodeJS.ErrnoException) => missing.code === "ENOENT" || missing.code === "ENOTDIR",
    );
    if (gone) throw new PublishFailure("upload-failed", name, true);
    throw err;
  }
  form.append("file", blob, name);
  // A Stop that came while Thingiverse handed out its form sends no file.
  if (run.cancelled()) throw new PublishFailure("cancelled");
  const posted = await browserFetch(target.href, {
    method: "POST",
    body: form,
    redirect: "manual",
    timeoutMs: UPLOAD_TIMEOUT_MS,
  }).catch(() => null);
  await posted?.body?.cancel().catch(() => undefined);
  if (!posted?.ok) throw new PublishFailure("upload-failed", posted ? `HTTP ${posted.status}` : null, true);
  const finalized = await call(
    token,
    "POST",
    finalize.href,
    new URLSearchParams(Object.entries(fields).map(([key, value]): [string, string] => [key, text(value)])),
    run.cancelled,
  );
  const id = text(isRecord(finalized) ? finalized.id : "");
  if (!id) throw new PublishFailure("upload-failed", `Thingiverse kept no file for ${name}`);
  return id;
}

/** A Thing's draft on its site, where its owner edits it. */
const editUrlOf = (thingId: string) => `${manifest.site}/thing:${thingId}/edit`;

/** The Thing a remix names as its ancestor, where its original is one: Thingiverse links it as remixed from that. */
const ancestorOf = (input: PublishInput) =>
  input.source === "remix" && input.originalUrl ? (parseThingiverseThingUrl(input.originalUrl)?.thingId ?? null) : null;

/** Its description, which Thingiverse writes as Markdown. A remix of something that isn't a Thing, which it can't name
 *  as an ancestor, credits its original there. */
function descriptionOf(input: PublishInput): string {
  const description = descriptionMarkdown(input.description);
  const original = input.source === "remix" ? input.originalUrl : null;
  if (!original || ancestorOf(input) || description.includes(original)) return description;
  return [description, `Remix of ${original}`].filter(Boolean).join("\n\n");
}

type State = {
  /** The account it started on, so a run that comes back to another sends nothing to a Thing that isn't its. */
  account?: string | null;
  thingId?: string;
  /** Set as the call that makes its Thing goes: one cut short leaves it unknown whether Thingiverse made it. */
  making?: boolean;
  /** Each picture's and file's id there, by its key ("picture:<id>", "plate:<id>", "file:<id>"), once it's up. */
  uploads?: Record<string, string>;
  cover?: boolean;
  published?: boolean;
};

async function publish(run: PublishRun): Promise<PublishOutcome | "pending"> {
  try {
    return await send(run);
  } catch (err) {
    if (!(err instanceof SignInRefused)) throw err;
    // No longer offered as a sign-in either, so its tile says so too.
    await rejectThingiverseUserToken(run.userId, err.token);
    throw new PublishFailure("not-signed-in");
  }
}

async function send(run: PublishRun): Promise<PublishOutcome | "pending"> {
  const input = run.input;
  const state = run.state as State;
  const signedIn = await thingiverseUserAccount(run.userId);
  if (!signedIn) throw new PublishFailure("not-signed-in");
  if (state.account && signedIn.account && state.account !== signedIn.account) {
    throw new PublishFailure("other-account");
  }
  state.account ??= signedIn.account;
  const { token } = signedIn;
  const print = await prisma.print.findUnique({
    where: { id: run.printId },
    select: {
      assetsPath: true,
      plates: { select: { id: true, filename: true, storagePath: true, sourcePath: true } },
      files: {
        where: { storagePath: { not: PENDING_STORAGE_PATH } },
        select: { id: true, filename: true, folder: true, storagePath: true },
      },
    },
  });
  if (!print) throw new PublishFailure("model-gone");
  const license = Object.entries(THINGIVERSE_LICENSE_CODES).find(([, id]) => id === input.license)?.[0];
  if (!license) throw new PublishFailure("license-not-offered");

  // Made unpublished first, as every new Thing is, so everything after has one to belong to. Not as a work in progress,
  // which a Thing still says once it's published.
  // Asked again, it could make a second: the user looks on Thingiverse instead.
  if (!state.thingId && state.making) throw new PublishFailure("made-unknown");
  if (!state.thingId) {
    // Thingiverse publishes none without one, and pictures from here don't go: one that's only those leaves it none.
    const description = descriptionOf(input);
    if (!description) throw new PublishFailure("no-description");
    // It's made with its category's name; only a change takes the id.
    const category = (await categoryRows(token, run.cancelled)).find((c) => c.id === input.categoryId);
    if (!category) throw new PublishFailure("site-refused", "Thingiverse no longer has that category");
    const ancestor = ancestorOf(input);
    state.making = true;
    await run.save({ state, step: "draft" });
    const made = await call(
      token,
      "POST",
      `${API}/things`,
      {
        name: input.title,
        license,
        category: category.name,
        description,
        tags: input.tags,
        ...(ancestor ? { is_remix: true, ancestors: [Number(ancestor)] } : {}),
      },
      run.cancelled,
    ).catch((err: unknown) => {
      // Sent, but its answer lost: whether it's there is unknown, so it isn't sent again.
      throw err instanceof PublishFailure && err.retry ? new PublishFailure("made-unknown") : err;
    });
    const id = text(isRecord(made) ? made.id : "");
    if (!id) throw new PublishFailure("site-refused", "Thingiverse made no Thing");
    state.thingId = id;
    delete state.making;
    // Before the save, which ends a run stopped as the call went: its draft is the run's link even so.
    await run.drafted(editUrlOf(id));
    await run.save({ state });
  }
  const thingId = state.thingId;
  // Its draft there until it's out: what the user finishes or removes, should a later step fail.
  const editUrl = editUrlOf(thingId);
  await run.drafted(editUrl);

  // Each picture and file, kept as it goes up: a run cut short doesn't send it again. Thingiverse keeps no folders.
  const uploads = (state.uploads ??= {});
  // One sent already may since have gone from here, and is left out before its row is looked for; where each is read
  // again as it goes up, as the model's files may have moved since.
  const sources: { key: string; file: () => Promise<string>; name: string }[] = [
    ...input.pictures.map((id, i) => ({
      key: `picture:${id}`,
      file: async () => {
        const now = await prisma.print.findUnique({ where: { id: run.printId }, select: { assetsPath: true } });
        if (!now) throw new PublishFailure("model-gone");
        return previewImagePath(id, now.assetsPath);
      },
      name: `picture-${i + 1}.jpg`,
    })),
    ...input.files
      .filter((f) => !uploads[`${f.kind}:${f.id}`])
      .map((f) => {
        const plate = f.kind === "plate" ? print.plates.find((p) => p.id === f.id) : undefined;
        const row = plate ?? (f.kind === "plate" ? undefined : print.files.find((p) => p.id === f.id));
        if (!row) throw new PublishFailure("profile-gone");
        return {
          key: `${f.kind}:${f.id}`,
          // A plate through the file door; a supporting file is read where its row says, as its download is.
          file: async () => {
            const where = { id: f.id, printId: run.printId };
            if (plate) {
              const now = await prisma.plate.findFirst({
                where,
                select: { filename: true, storagePath: true, sourcePath: true },
              });
              if (!now) throw new PublishFailure("profile-gone");
              return plateFileToPublish(now);
            }
            const now = await prisma.printFile.findFirst({
              where: { ...where, storagePath: { not: PENDING_STORAGE_PATH } },
              select: { storagePath: true },
            });
            if (!now) throw new PublishFailure("profile-gone");
            return managedPrintFilePath(now);
          },
          name: row.filename,
        };
      }),
  ];
  for (const source of sources) {
    if (uploads[source.key]) continue;
    await run.save({ step: "uploading" });
    uploads[source.key] = await upload(run, token, thingId, source.file, source.name);
    await run.save({ state });
  }

  // The first picture picked is its cover.
  const cover = input.pictures.length ? uploads[`picture:${input.pictures[0]}`] : undefined;
  if (cover && !state.cover) {
    await call(token, "PATCH", `${API}/things/${thingId}/images/${cover}`, { rank: 0, featured: true }, run.cancelled);
    state.cover = true;
    await run.save({ state });
  }

  if (input.visibility === "draft") return { url: editUrl, externalId: null, draft: true };

  // Public once it took the call, as it reviews nothing first: the run's link and among the model's from now on, though
  // the look below doesn't see it yet or the run stops, a Stop that came as the call went included.
  const page = thingiverseThingUrl(thingId);
  if (!state.published) {
    await run.save({ step: "reviewing", status: "reviewing" });
    // A Stop that came as the call waited its turn stops it before the Thing goes public.
    await call(token, "POST", `${API}/things/${thingId}/publish`, null, run.cancelled);
    state.published = true;
    // Before the save, which ends a run stopped meanwhile.
    await run.published(page);
    await run.save({ state });
  } else await run.published(page);
  // Out once it says it's published; until then it's looked at again, later on too.
  const until = Date.now() + thingiverseTiming.publishedWaitMs;
  for (;;) {
    const thing = await call(token, "GET", `${API}/things/${thingId}`, null, run.cancelled);
    if (isRecord(thing) && (thing.is_published === true || Number(thing.is_published) === 1)) {
      return { url: page, externalId: thingId, draft: false };
    }
    if (Date.now() >= until || !(await run.wait(thingiverseTiming.pollMs))) {
      await run.save({ step: "reviewing", status: "reviewing" });
      return "pending";
    }
  }
}

/** Its licences and categories: these read with the user's own sign-in, else the instance's App Token, and none
 *  without either, as the wizard then asks for a sign-in anyway. */
async function options(userId: string): Promise<PublishOptions> {
  const licenses = Object.values(THINGIVERSE_LICENSE_CODES);
  const token = (await thingiverseUserToken(userId)) ?? (await thingiverseReadToken(userId))?.token;
  if (!token) return { categories: categories?.rows ?? [], licenses };
  try {
    return { categories: await categoryRows(token), licenses };
  } catch (err) {
    if (!(err instanceof SignInRefused)) throw err;
    // The user's own one turned down: marked so, and the wizard asks for a new one.
    await rejectThingiverseUserToken(userId, err.token);
    return { categories: [], licenses };
  }
}

export const thingiversePublisher: ProviderPublisher = {
  options,
  signedIn: async (userId) => Boolean(await thingiverseUserToken(userId)),
  publish,
};
