import { setTimeout as wait } from "node:timers/promises";
import { accessToken, type DriveSignIn, google, parsed } from "./driveSignIn";
import { BackupError, type PlaceErrorCode } from "./errors";
import { type Answer, type Asked, readOn, send, textOf, unreachable } from "./http";
import { type Place, type PlaceEntry, PlaceFileMissing } from "./place";

// A folder in a Google Drive. All files are in it side by side, under their whole name ("packs/0f3a..."), as Drive keeps
// files by an id and lets several have one name. Which part they're of ("packs") is also a property of theirs, to list by.

export type DriveConfig = DriveSignIn & {
  folderId: string;
  /** The folder's name when it was connected. */
  folder: string;
  /** Whose Drive it is, where Google says. */
  email: string | null;
};

/** What's sent at once, and again when it fails: a multiple of 256 KiB, as Drive asks. */
const PART_BYTES = 16 * 1024 * 1024;
const REQUEST_MS = 30 * 60_000;
const FOLDER = "application/vnd.google-apps.folder";

export const driveLimits = { tries: 6, waitMs: 1000 };

const REASONS: Record<string, PlaceErrorCode> = {
  storageQuotaExceeded: "place_full",
  numChildrenInNonRootLimitExceeded: "place_full",
  accessNotConfigured: "drive_off",
  SERVICE_DISABLED: "drive_off",
  insufficientPermissions: "drive_refused",
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: "drive_refused",
};
/** Refusals that pass by waiting. */
const SLOW_DOWN = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

function refusal(status: number, text: string): { error: BackupError; reasons: string[] } {
  const said = parsed(text).error as
    { message?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } | undefined;
  const lists = [said?.errors, said?.details].filter((list) => Array.isArray(list));
  const reasons = lists.flat().flatMap((one) => one?.reason ?? []);
  const known =
    reasons.map((reason) => REASONS[reason]).find(Boolean) ?? (status === 401 ? "drive_signed_out" : "place_failed");
  const message = [`HTTP ${status}`, reasons[0], said?.message].filter(Boolean).join(": ").slice(0, 500);
  return { error: new BackupError(known, message), reasons };
}

const quoted = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
/** What a file's `part` property says: the first folder of its name. */
const partOf = (name: string) => (name.includes("/") ? name.slice(0, name.indexOf("/")) : "top");

type DriveFile = { id: string; name: string; size?: string };

/** Drive's API for one sign-in. */
class Drive {
  constructor(
    private readonly signIn: DriveSignIn,
    readonly tries: number,
  ) {}

  /** One request, tried again when the connection or Drive fails. Its answer is 2xx, or a status in `also`. */
  async ask(url: URL, signal: AbortSignal, asked: Asked = {}, also: readonly number[] = []): Promise<Answer> {
    let refused: string | undefined;
    for (let attempt = 1; ; attempt++) {
      let failure: BackupError;
      try {
        const token = await accessToken(this.signIn, signal, refused);
        const res = await send(
          url,
          { ...asked, headers: { ...asked.headers, Authorization: `Bearer ${token}` } },
          AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
        );
        if ((res.status >= 200 && res.status < 300) || also.includes(res.status)) return res;
        const { error, reasons } = refusal(res.status, await textOf(res));
        failure = error;
        if (res.status === 401 && refused === undefined) {
          // Taken back early: a new one is asked for, once.
          refused = token;
          attempt -= 1;
          continue;
        }
        if (reasons.includes("cannotDownloadAbusiveFile") && !url.searchParams.has("acknowledgeAbuse")) {
          // Google took a file for malware. It's the admin's own backup, and it's checked against its SHA-256.
          url.searchParams.set("acknowledgeAbuse", "true");
          continue;
        }
        const passes = res.status >= 500 || res.status === 429 || res.status === 408;
        if (failure.code !== "place_failed" || !(passes || reasons.some((reason) => SLOW_DOWN.has(reason))))
          throw failure;
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof BackupError && err.code !== "place_unreachable") throw err;
        failure = err instanceof BackupError ? err : unreachable(err);
      }
      if (attempt >= this.tries) throw failure;
      await wait(driveLimits.waitMs * 2 ** (attempt - 1), undefined, { signal });
    }
  }

  url(path: string, query: Record<string, string> = {}): URL {
    const url = new URL(`${google.api}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url;
  }

  async json(url: URL, signal: AbortSignal, asked?: Asked): Promise<Record<string, unknown>> {
    return parsed(await textOf(await this.ask(url, signal, asked)));
  }

  /** The files `q` finds, the newest first. */
  async *find(q: string, signal: AbortSignal): AsyncGenerator<DriveFile> {
    let token = "";
    do {
      const query: Record<string, string> = {
        q: `${q} and trashed = false`,
        fields: "nextPageToken,files(id,name,size)",
        orderBy: "modifiedTime desc",
        pageSize: "1000",
      };
      if (token) query.pageToken = token;
      const answer = await this.json(this.url("/drive/v3/files", query), signal);
      yield* (answer.files ?? []) as DriveFile[];
      token = typeof answer.nextPageToken === "string" ? answer.nextPageToken : "";
    } while (token);
  }
}

/** Finds the folder of that name this client made, or makes it, and says whose Drive it's in. */
export async function openFolder(signIn: DriveSignIn, folder: string, signal: AbortSignal): Promise<DriveConfig> {
  const drive = new Drive(signIn, 2);
  let folderId: string | undefined;
  for await (const { id } of drive.find(`name = ${quoted(folder)} and mimeType = '${FOLDER}'`, signal)) folderId ??= id;
  if (!folderId) {
    const made = await drive.json(drive.url("/drive/v3/files", { fields: "id" }), signal, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: Buffer.from(JSON.stringify({ name: folder, mimeType: FOLDER })),
    });
    if (typeof made.id !== "string") throw new BackupError("place_failed", "Google Drive didn't make the folder.");
    folderId = made.id;
  }
  return { ...signIn, folderId, folder, email: await emailOf(signIn, signal) };
}

/** Whose Drive it is. Only shown, so nothing fails without it. */
export async function emailOf(signIn: DriveSignIn, signal: AbortSignal): Promise<string | null> {
  const drive = new Drive(signIn, 1);
  try {
    const { user } = await drive.json(drive.url("/drive/v3/about", { fields: "user(emailAddress)" }), signal);
    const email = (user as { emailAddress?: unknown } | undefined)?.emailAddress;
    return typeof email === "string" ? email : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export class DrivePlace implements Place {
  private readonly drive: Drive;
  /** The ids of files seen, by name, the newest first. */
  private readonly ids = new Map<string, string[]>();
  /** Parts listed whole: a file of theirs that isn't in `ids` isn't there. Only this instance writes to them. */
  private readonly listed = new Set<string>();
  /** Files written and deleted here, as a listing may be of a moment before: a backup whose files looked unused for it
   *  would lose them. */
  private readonly written = new Map<string, DriveFile>();
  private readonly gone = new Set<string>();
  private opened: Promise<void> | null = null;

  constructor(
    private readonly config: DriveConfig,
    tries = driveLimits.tries,
  ) {
    this.drive = new Drive(config, tries);
  }

  /** Files written to a folder in the trash go with it, unseen, so that's looked at first. */
  private open(signal: AbortSignal): Promise<void> {
    this.opened ??= (async () => {
      const url = this.drive.url(`/drive/v3/files/${encodeURIComponent(this.config.folderId)}`, { fields: "trashed" });
      const res = await this.drive.ask(url, signal, {}, [404]);
      const text = await textOf(res);
      if (res.status === 404 || parsed(text).trashed !== false) {
        throw new BackupError("drive_folder_gone", "The folder was deleted, or is another account's or project's.");
      }
    })();
    return this.opened;
  }

  private async idsOf(name: string, signal: AbortSignal): Promise<string[]> {
    const known = this.ids.get(name);
    if (known?.length || this.listed.has(partOf(name))) return known ?? [];
    await this.open(signal);
    const found: string[] = [];
    const q = `${quoted(this.config.folderId)} in parents and name = ${quoted(name)}`;
    for await (const { id } of this.drive.find(q, signal)) if (!this.gone.has(id)) found.push(id);
    if (found.length) this.ids.set(name, found);
    return found;
  }

  async put(name: string, size: number, body: AsyncIterable<Buffer>, signal: AbortSignal): Promise<void> {
    await this.open(signal);
    const [existing] = await this.idsOf(name, signal);
    const session = await this.begin(name, existing, size, signal);
    let held: Buffer[] = [];
    let length = 0;
    let sent = 0;
    let id: string | null = null;
    const sendPart = async () => {
      const part = Buffer.concat(held);
      held = [];
      length = 0;
      id = await this.sendPart(session, part, sent, size, signal);
      sent += part.length;
    };
    for await (const chunk of body) {
      for (let rest = chunk; rest.length;) {
        // More is coming, so this isn't the last: that one waits for the body to end well, as it makes the file.
        if (length === PART_BYTES) await sendPart();
        const taken = rest.subarray(0, PART_BYTES - length);
        held.push(taken);
        length += taken.length;
        rest = rest.subarray(taken.length);
      }
    }
    if (sent + length !== size) throw new BackupError("place_failed", `${name} isn't as long as it should be.`);
    await sendPart();
    if (!id) throw new BackupError("place_failed", "Google Drive didn't say what it stored.");
    if (!existing) this.ids.set(name, [id]);
    this.written.set(name, { id, name, size: String(size) });
  }

  private async begin(name: string, id: string | undefined, size: number, signal: AbortSignal): Promise<URL> {
    const { folderId } = this.config;
    const file = id ? {} : { name, parents: [folderId], appProperties: { part: partOf(name) } };
    const path = `/upload/drive/v3/files${id ? `/${encodeURIComponent(id)}` : ""}`;
    const res = await this.drive.ask(this.drive.url(path, { uploadType: "resumable", fields: "id" }), signal, {
      method: id ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/octet-stream",
        "X-Upload-Content-Length": String(size),
      },
      body: Buffer.from(JSON.stringify(file)),
    });
    await textOf(res);
    const { location } = res.headers;
    if (!location || !URL.canParse(location))
      throw new BackupError("place_failed", "Google Drive didn't start the upload.");
    return new URL(location);
  }

  /** Sends one part, going on from what came of it when that's cut off. The file's id once it's whole, else null. */
  private async sendPart(
    session: URL,
    part: Buffer,
    start: number,
    size: number,
    signal: AbortSignal,
  ): Promise<string | null> {
    const end = start + part.length;
    /** How much of the file Drive has, and whether that's to be asked first. */
    let at = start;
    let unsure = false;
    for (let failures = 0; ;) {
      let failure: BackupError;
      try {
        // Without a token: the session's address is what lets one in.
        const asked = unsure
          ? { headers: { "Content-Range": `bytes */${size}` } }
          : {
              headers: part.length ? { "Content-Range": `bytes ${at}-${end - 1}/${size}` } : undefined,
              body: part.subarray(at - start),
            };
        const limit = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
        const res = await send(session, { method: "PUT", ...asked }, limit);
        const text = await textOf(res);
        if (res.status === 200 || res.status === 201) {
          const { id } = parsed(text);
          return typeof id === "string" ? id : null;
        }
        if (res.status === 308) {
          const has = Number(/^bytes=0-(\d+)$/.exec(res.headers.range ?? "")?.[1] ?? -1) + 1;
          if (has < start || has > end) throw new BackupError("place_failed", "Google Drive lost part of the upload.");
          if (has === end) return null;
          if (has > at) failures = 0;
          at = has;
          if (unsure) {
            unsure = false;
            continue;
          }
          failure = new BackupError("place_failed", "Google Drive didn't take all that was sent.");
        } else {
          const refused = refusal(res.status, text);
          failure = refused.error;
          const passes = res.status >= 500 || res.status === 429 || refused.reasons.some((one) => SLOW_DOWN.has(one));
          if (!passes) throw failure;
          unsure = true;
        }
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof BackupError) throw err;
        failure = unreachable(err);
        unsure = true;
      }
      if (++failures >= this.drive.tries) throw failure;
      await wait(driveLimits.waitMs * 2 ** (failures - 1), undefined, { signal });
    }
  }

  async *read(name: string, signal: AbortSignal, range?: { start: number; end: number }): AsyncGenerator<Buffer> {
    const ask = async (headers: Record<string, string>): Promise<Answer> => {
      // Once more when it's gone under the id it had: another instance may have written it anew.
      for (const again of [true, false]) {
        const [id] = await this.idsOf(name, signal);
        if (!id) break;
        const url = this.drive.url(`/drive/v3/files/${encodeURIComponent(id)}`, { alt: "media" });
        const res = await this.drive.ask(url, signal, { headers }, [404]);
        if (res.status !== 404) return res;
        res.body.resume();
        this.ids.delete(name);
        if (!again) break;
      }
      throw new PlaceFileMissing(name);
    };
    yield* readOn(ask, range, signal, { tries: this.drive.tries, waitMs: driveLimits.waitMs });
  }

  async *list(prefix: string, signal: AbortSignal): AsyncGenerator<PlaceEntry> {
    await this.open(signal);
    const part = partOf(prefix);
    const q = `${quoted(this.config.folderId)} in parents and appProperties has { key='part' and value=${quoted(part)} }`;
    const found = new Map<string, { ids: string[]; size: number }>();
    for await (const { id, name, size } of this.drive.find(q, signal)) {
      if (this.gone.has(id)) continue;
      const one = found.get(name);
      if (one) one.ids.push(id);
      else found.set(name, { ids: [id], size: Number(size ?? 0) });
    }
    for (const [name, { id, size }] of this.written) {
      if (partOf(name) === part && !found.has(name)) found.set(name, { ids: [id], size: Number(size) });
    }
    for (const name of this.ids.keys()) if (partOf(name) === part) this.ids.delete(name);
    for (const [name, { ids }] of found) this.ids.set(name, ids);
    if (part !== "top") this.listed.add(part);
    for (const [name, { size }] of found) if (name.startsWith(prefix)) yield { name, size };
  }

  async remove(name: string, signal: AbortSignal): Promise<void> {
    for (const id of await this.idsOf(name, signal)) {
      // Past the trash, where it would still take room.
      const url = this.drive.url(`/drive/v3/files/${encodeURIComponent(id)}`);
      await textOf(await this.drive.ask(url, signal, { method: "DELETE" }, [404]));
      this.gone.add(id);
    }
    this.ids.delete(name);
    this.written.delete(name);
  }

  /** Nothing to do: Google drops uploads never finished after a week, and they take none of the Drive's room. */
  async tidy(): Promise<void> {}
}
