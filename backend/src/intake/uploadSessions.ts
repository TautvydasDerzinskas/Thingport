import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { IMPORT_MAX_BYTES } from "../config";
import { kindOfStored, type Kind } from "../files/kinds";
import { isJunk, normalizeFileName, normalizeZipEntryPath } from "../files/names";
import { stagingPath } from "../modelFiles/staging";
import {
  archiveKind,
  archiveRefusal,
  extractArchiveEntryToFile,
  isOpenedArchiveName,
  listArchiveEntries,
  withoutArchiveExtension,
} from "../utils/archiveReader";
import { createLogger } from "../logger";
import { HttpError } from "../utils/fileUtils";
import { WRAPPED_DEPTH } from "./archive";
import { dryRun, type DryRun, type PlanMode } from "./plan";

// An uploaded zip or tar is read on the server: staged once, listed, planned, and then imported as the person picked
// (D4). Each is staged in this boot's staging folder, so what a crash or restart leaves goes at the next start
// (Staging 2); one never imported goes after STAGED_FOR, and its import's outcome is kept for DONE_FOR to be read.

const log = createLogger("upload-sessions");

const STAGED_FOR = 60 * 60_000;
const DONE_FOR = 10 * 60_000;
// How often a server with staged archives looks for ones past their time, uploads or not.
const SWEEP_EVERY = 5 * 60_000;

export type ArchiveEntry = { path: string; size: number; kind: Kind };
export type SessionState = "staged" | "importing" | "done" | "failed";

type Session = {
  id: string;
  userId: string;
  archive: string;
  name: string;
  paths: Set<string>;
  state: SessionState;
  processed: number;
  total: number;
  printIds: string[];
  failed: string[];
  error: { detail: string; code?: string } | null;
  touched: number;
};

const sessions = new Map<string, Session>();
let sweeper: NodeJS.Timeout | null = null;

const remove = (file: string) => fs.rm(file, { force: true }).catch(() => undefined);

/** Whether the session is past its time: a staged archive no one imported, or an import's outcome no one read. */
function expired(session: Session, now = Date.now()): boolean {
  if (session.state === "importing") return false;
  return now - session.touched >= (session.state === "staged" ? STAGED_FOR : DONE_FOR);
}

/** Drops the sessions past their time, and stops looking once none is left. */
async function sweep(now = Date.now()): Promise<void> {
  for (const [id, session] of sessions) {
    if (!expired(session, now)) continue;
    sessions.delete(id);
    await remove(session.archive);
  }
  if (!sessions.size && sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
}

/** Sweeps while any session is held, so an hour unused is the end of one even when nothing else is uploaded. */
function keepSweeping(): void {
  if (sweeper) return;
  sweeper = setInterval(() => void sweep(), SWEEP_EVERY);
  sweeper.unref();
}

/** The archive's files, each once by its path: junk and folders left out, and an archive holding nothing but another
 *  opened down to it (D4-H). Returns the archive that holds them, which may be one taken out of the one given. */
async function listed(archive: string, depth = 0): Promise<{ archive: string; entries: ArchiveEntry[] }> {
  const byPath = new Map<string, { raw: string; size: number }>();
  for (const entry of await listArchiveEntries(archive).catch((err: unknown) => {
    throw archiveRefusal(err);
  })) {
    const name = normalizeZipEntryPath(entry.name);
    if (entry.isDirectory || !name || isJunk(name)) continue;
    // Two entries can normalize to one path ("a.stl" and "./a.stl"); the one named exactly that wins.
    if (!byPath.has(name) || entry.name === name) byPath.set(name, { raw: entry.name, size: entry.size });
  }
  const [only, ...others] = [...byPath.keys()];
  const kept = only ? normalizeFileName(path.posix.basename(only)) : "";
  if (only && !others.length && isOpenedArchiveName(kept) && depth < WRAPPED_DEPTH) {
    const inner = await stagingPath("upload", path.posix.extname(kept));
    // An inner "archive" that isn't one, or can't be taken out whole or looked at, is listed as the file it is.
    let opened = false;
    try {
      opened =
        (await extractArchiveEntryToFile(archive, byPath.get(only)!.raw, inner, IMPORT_MAX_BYTES)) !== null &&
        (await archiveKind(inner)) !== null;
    } catch (err) {
      log.warn("couldn't take an archive out of an upload", { error: err });
    }
    if (opened) {
      try {
        const read = await listed(inner, depth + 1);
        await remove(archive);
        return read;
      } catch (err) {
        // One past the unpack limit is refused, as it would be on its own.
        if (err instanceof HttpError && err.status === 413) {
          await remove(inner);
          throw err;
        }
        // One that can't be read past its signature (a damaged tar) is listed as the file it is, as above.
        log.warn("couldn't read an archive inside an upload", { error: err });
      }
    }
    await remove(inner);
  }
  const entries = [...byPath].map(([name, { size }]) => ({
    path: name,
    size,
    kind: kindOfStored(path.posix.basename(name)),
  }));
  return { archive, entries: entries.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
}

/** Stages an uploaded archive (moved from `tempPath`) for its owner, and answers with its files and the dry run of
 *  each mode over them. Refuses a file that isn't a zip or tar, or one with no files in it. */
export async function stageArchive(
  userId: string,
  tempPath: string,
  originalName: string,
): Promise<{ id: string; name: string; entries: ArchiveEntry[] } & DryRun> {
  await sweep();
  const name = normalizeFileName(originalName);
  const staged = await stagingPath("upload", path.posix.extname(name));
  await fs.rename(tempPath, staged);
  let archive = staged;
  try {
    if (!(await archiveKind(staged))) throw new HttpError(415, `${name} isn't a zip or tar archive`, "not_an_archive");
    const read = await listed(staged);
    archive = read.archive;
    if (!read.entries.length) throw new HttpError(400, `No files found in ${name}`);
    const id = randomBytes(12).toString("hex");
    sessions.set(id, {
      id,
      userId,
      archive,
      name,
      paths: new Set(read.entries.map((entry) => entry.path)),
      state: "staged",
      processed: 0,
      total: 0,
      printIds: [],
      failed: [],
      error: null,
      touched: Date.now(),
    });
    keepSweeping();
    const paths = read.entries.map((entry) => entry.path);
    const sizes = new Map(read.entries.map((entry) => [entry.path, entry.size]));
    return { id, name, entries: read.entries, ...dryRun(paths, sizes) };
  } catch (err) {
    await remove(archive);
    throw err;
  }
}

/** The owner's session: another account's, like one that has gone or is past its time, isn't found. */
function own(userId: string, id: string): Session {
  const session = sessions.get(id);
  if (session && expired(session)) {
    sessions.delete(id);
    void remove(session.archive);
  } else if (session?.userId === userId) {
    return session;
  }
  throw new HttpError(404, "This upload has expired: upload it again");
}

export type ArchiveImport = { entries: string[]; mode: PlanMode; categoryId: string | null };
export type RunArchiveImport = (
  archive: string,
  request: ArchiveImport & { zipName: string },
  onProgress: (processed: number, total: number) => void,
) => Promise<{ printIds: string[]; failed: string[] }>;

/** Starts importing the owner's staged archive as picked, once; the archive goes when it's done. Entries the archive
 *  doesn't hold are refused. */
export function startArchiveImport(userId: string, id: string, request: ArchiveImport, run: RunArchiveImport): void {
  const session = own(userId, id);
  if (session.state !== "staged") throw new HttpError(409, "This upload is already being imported");
  const unknown = request.entries.find((entry) => !session.paths.has(entry));
  if (unknown !== undefined) throw new HttpError(400, `${unknown} isn't in ${session.name}`);
  if (!request.entries.length) throw new HttpError(400, "No files to import");
  Object.assign(session, { state: "importing", total: request.entries.length, touched: Date.now() });
  const onProgress = (processed: number, total: number) => Object.assign(session, { processed, total });
  void run(session.archive, { ...request, zipName: withoutArchiveExtension(session.name) }, onProgress)
    .then(({ printIds, failed }) => Object.assign(session, { state: "done", printIds, failed }))
    .catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : "The import failed";
      const code = err instanceof HttpError ? err.code : undefined;
      Object.assign(session, { state: "failed", error: { detail, code } });
    })
    .finally(() => {
      session.touched = Date.now();
      return remove(session.archive);
    });
}

/** Where the owner's archive import is. */
export function archiveSession(
  userId: string,
  id: string,
): Pick<Session, "state" | "processed" | "total" | "printIds" | "failed" | "error"> {
  const { state, processed, total, printIds, failed, error } = own(userId, id);
  return { state, processed, total, printIds, failed, error };
}

/** Drops the owner's staged archive, unless it's being imported. */
export async function dropArchiveSession(userId: string, id: string): Promise<void> {
  const session = own(userId, id);
  if (session.state === "importing") throw new HttpError(409, "This upload is being imported");
  sessions.delete(id);
  await remove(session.archive);
}

/** For tests: every session gone, and its archive with it. */
export async function resetArchiveSessionsForTest(): Promise<void> {
  for (const session of sessions.values()) await remove(session.archive);
  sessions.clear();
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}

/** For tests: sweeps as if `ms` had passed. */
export function sweepArchiveSessionsForTest(ms: number): Promise<void> {
  return sweep(Date.now() + ms);
}
