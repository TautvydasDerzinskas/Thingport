import fsSync from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { checkpoint, checkpointSync } from "./checkpoints";

// The door storage code asks the disk through about a stored file (docs/STORAGE_DEVELOPMENT.md, Fs 1 and Fs 2): only
// ENOENT and ENOTDIR mean a file is missing, what's there but isn't a regular file isn't one, and any other error stops
// the operation, so nothing is deleted or reported missing on a disk that only failed to answer. Each call names its
// site, so a test's checkpoints and faults point at one call. Calls go through the fs objects, as tests spy on them.

/** Every call site, by name. */
export const STORAGE_SITES = [
  "plate.file",
  "serve.plate",
  "serve.supporting",
  "serve.prepared",
  "serve.browser",
  "zip.entry",
  "send.file",
  "mcp.file",
  "partner.file",
  "copy.source",
  "path.taken",
  "browser.location",
  "scan.plate",
  "repair.look",
  "repair.sweep",
  "repair.gallery",
  "missing.look",
  "migrate.export",
  "publish.file",
  "rename.look",
  "backup.file",
  "journal.place",
  "journal.undo",
  "journal.remove",
  "journal.move",
  "journal.target",
  "journal.landed",
  "journal.source",
] as const;
export type StorageSite = (typeof STORAGE_SITES)[number];

/** Locks that serialise storage work, each with a checkpoint a caller reaches as it queues for the lock. */
export const LOCK_SITES = ["lane", "claim"] as const;
export type LockSite = (typeof LOCK_SITES)[number];

/** The checkpoints the door reaches: before each look, before each open, once a file is open, before each removal and
 *  each rename; and where a caller has queued for a lane or the claim. */
export type DoorCheckpoint =
  | `fileState:${StorageSite}`
  | `open:${StorageSite}`
  | `opened:${StorageSite}`
  | `remove:${StorageSite}`
  | `rename:${StorageSite}`
  | `lock:${LockSite}`
  // Before an operation's commit, once its files are in place: a test can stop it between the two.
  | "commit:journal"
  // Between a model's row and the rest of it, in the one snapshot GET /print/:id reads (printLoader.ts).
  | "read:print";
export const DOOR_CHECKPOINTS: ReadonlySet<string> = new Set([
  ...STORAGE_SITES.flatMap((site) => [
    `fileState:${site}`,
    `open:${site}`,
    `opened:${site}`,
    `remove:${site}`,
    `rename:${site}`,
  ]),
  ...LOCK_SITES.map((site) => `lock:${site}`),
  "commit:journal",
  "read:print",
]);

/** Reached once a caller has queued for a lane or the claim, so a test can see it waits its turn. Never holds the caller
 *  up: a pause here only marks that it was reached. */
export function lockQueued(site: LockSite, key: string): void {
  // A test's fault here, thrown at once or later, has nothing to stop: the caller is queued either way.
  try {
    void Promise.resolve(checkpoint(`lock:${site}`, { path: key })).catch(() => undefined);
  } catch {
    // Ignored, as above.
  }
}

export type FileState =
  | { state: "file"; size: number; mtimeNs: string; ino: string; ctimeNs: string }
  | { state: "missing" }
  // `blocked`: a folder on the way is a file (ENOTDIR), so nothing can be put there under any name.
  | { state: "not-a-file"; blocked?: true };

/** A stored file opened to be read, and what it was when it was opened. */
export type OpenedFile = { handle: FileHandle; size: number; mtimeNs: string; ino: string; ctimeNs: string };

/** The codes that mean nothing is there. */
export function isMissingError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function stateOf(stat: fsSync.BigIntStats): FileState {
  return stat.isFile()
    ? {
        state: "file",
        size: Number(stat.size),
        mtimeNs: String(stat.mtimeNs),
        ino: String(stat.ino),
        ctimeNs: String(stat.ctimeNs),
      }
    : { state: "not-a-file" };
}

/** What is at `abs`. Follows a final link, as the existsSync checks it replaces did. */
export async function fileState(abs: string, site: StorageSite): Promise<FileState> {
  try {
    await checkpoint(`fileState:${site}`, { path: abs });
    return stateOf(await fs.stat(abs, { bigint: true }));
  } catch (err) {
    if (isMissingError(err)) return { state: "missing" };
    throw err;
  }
}

/** fileState for code that can't wait, with the same answers. */
export function fileStateSync(abs: string, site: StorageSite): FileState {
  try {
    checkpointSync(`fileState:${site}`, { path: abs });
    const stat = fsSync.statSync(abs, { bigint: true, throwIfNoEntry: false });
    return stat ? stateOf(stat) : { state: "missing" };
  } catch (err) {
    if (isMissingError(err)) return { state: "missing" };
    throw err;
  }
}

/** `abs` opened for reading, or null when no regular file is there; other errors throw. Reaches `open:<site>` before
 *  opening and `opened:<site>` once open, so a test can change the disk or the row in between. The caller checks that
 *  its row, read again, still names this path before reading (Fs 2), and closes the handle; on an error once it's
 *  open, it's closed here. NONBLOCK, so a FIFO put in a file's place answers at once rather than holding a thread.
 *  `follow: false` (a move's source) opens no link: one there is no file of the model's (Fs 1), answered as null. */
export async function openStored(
  abs: string,
  site: StorageSite,
  { follow = true }: { follow?: boolean } = {},
): Promise<OpenedFile | null> {
  let handle: FileHandle;
  // Where the open can't refuse a link itself (Windows has no O_NOFOLLOW), one is looked for first. One put there
  // after that look is followed to a file moved to make room for it, which its caller's look at the file opened
  // refuses (its change time moved) before a byte is read.
  const noFollow = fsSync.constants.O_NOFOLLOW;
  try {
    await checkpoint(`open:${site}`, { path: abs });
    if (!follow && noFollow === undefined && (await fs.lstat(abs)).isSymbolicLink()) return null;
    handle = await fs.open(
      abs,
      fsSync.constants.O_RDONLY | fsSync.constants.O_NONBLOCK | (follow ? 0 : (noFollow ?? 0)),
    );
  } catch (err) {
    if (isMissingError(err)) return null;
    if (!follow && (err as NodeJS.ErrnoException | null)?.code === "ELOOP") return null;
    throw err;
  }
  try {
    await checkpoint(`opened:${site}`, { path: abs });
    const stat = await handle.stat({ bigint: true });
    if (stat.isFile()) {
      return {
        handle,
        size: Number(stat.size),
        mtimeNs: String(stat.mtimeNs),
        ino: String(stat.ino),
        ctimeNs: String(stat.ctimeNs),
      };
    }
  } catch (err) {
    await handle.close().catch(() => undefined);
    throw err;
  }
  await handle.close();
  return null;
}

/** Removes the file at `abs`, as rm -f does: nothing there is fine, and any other error throws. */
export async function removeFile(abs: string, site: StorageSite): Promise<void> {
  try {
    await checkpoint(`remove:${site}`, { path: abs });
    await fs.rm(abs, { force: true });
  } catch (err) {
    if (!isMissingError(err)) throw err;
  }
}

/** What is at `abs` itself, a final link not followed: a place is free only where nothing is (ENOENT). Anything else in
 *  the way, a folder or a link included, isn't a file and holds the place. */
export async function entryState(abs: string, site: StorageSite): Promise<FileState> {
  try {
    await checkpoint(`fileState:${site}`, { path: abs });
    return stateOf(await fs.lstat(abs, { bigint: true }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "missing" };
    if ((err as NodeJS.ErrnoException)?.code === "ENOTDIR") return { state: "not-a-file", blocked: true };
    throw err;
  }
}

/** Whether a file is still the one journalled (Journal 8): size and nanosecond mtime, which a rename keeps and a
 *  remount changes neither of. */
export function sameIdentity(state: FileState, identity: { size: number; mtimeNs: string } | null): boolean {
  return !!identity && state.state === "file" && state.size === identity.size && state.mtimeNs === identity.mtimeNs;
}

/** Whether two paths name one entry: the same path, or another spelling of it in folders that fold case, which find a
 *  case-only rename's target already there. A second hard link at a name differing only in case, on a disk that tells
 *  case apart, is an entry of its own: its folder lists both spellings. */
export async function sameEntry(a: string, b: string, site: StorageSite): Promise<boolean> {
  await checkpoint(`fileState:${site}`, { path: b });
  try {
    const [x, y] = await Promise.all([fs.lstat(a, { bigint: true }), fs.lstat(b, { bigint: true })]);
    if (x.dev !== y.dev || x.ino !== y.ino) return false;
    if (a === b) return true;
    const [as, bs] = [a.split(sep), b.split(sep)];
    if (as.length !== bs.length) return false;
    for (let i = 1; i < bs.length; i++) {
      if (as[i] === bs[i]) continue;
      if (as[i].toLowerCase() !== bs[i].toLowerCase()) return false;
      // Folded, a folder lists one spelling of a name, as stored; both listed are two entries.
      const names = await fs.readdir(bs.slice(0, i).join(sep) || sep);
      if (names.includes(as[i]) && names.includes(bs[i])) return false;
    }
    return true;
  } catch (err) {
    if (isMissingError(err)) return false;
    throw err;
  }
}

/** Renames `from` to `to`, after the checkpoint `rename:<site>`: a test can stop an operation just before its file
 *  moves. */
export async function renameEntry(from: string, to: string, site: StorageSite): Promise<void> {
  await checkpoint(`rename:${site}`, { path: to });
  await fs.rename(from, to);
}

/** A file opened to be flushed. Windows flushes only through a handle that may write, so a file kept read-only there
 *  (a copy keeps its source's attribute) is made writable first: it's the journal's own, staged or just placed.
 *  Elsewhere a read-only handle flushes, and the file's mode is left as it is. */
async function openToFlush(abs: string): Promise<FileHandle> {
  if (process.platform !== "win32") return await fs.open(abs, fsSync.constants.O_RDONLY);
  try {
    return await fs.open(abs, fsSync.constants.O_RDWR);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "EPERM" && code !== "EACCES") throw err;
    await fs.chmod(abs, 0o666);
    return await fs.open(abs, fsSync.constants.O_RDWR);
  }
}

/** Flushes a file, or a folder so the renames in it survive a power cut. A folder some shares can't flush (EINVAL,
 *  EISDIR, EPERM) is let be; a file's failure throws. */
export async function syncEntry(abs: string): Promise<void> {
  const folder = (await fs.stat(abs)).isDirectory();
  const handle = folder ? await fs.open(abs, fsSync.constants.O_RDONLY) : await openToFlush(abs);
  try {
    await handle.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (!folder || (code !== "EINVAL" && code !== "EISDIR" && code !== "EPERM")) throw err;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** A folder and the ones above it. */
export async function makeFolder(abs: string): Promise<void> {
  await fs.mkdir(abs, { recursive: true });
}

/** The names in a folder; none where it isn't there. */
export async function listFolder(abs: string): Promise<string[]> {
  try {
    return await fs.readdir(abs);
  } catch (err) {
    if (isMissingError(err)) return [];
    throw err;
  }
}

/** A folder and all in it, as rm -rf does: for staging, which holds no model's file. */
export async function removeTree(abs: string): Promise<void> {
  await fs.rm(abs, { recursive: true, force: true });
}

/** A copy of `from` at `to`, never over a file there: a placement across disks (EXDEV). */
/** Copies the first `size` bytes `source` holds (its size when opened) to a new file at `to` (EEXIST when one is
 *  there), with the source's permissions: the bytes of the file opened, whatever its path holds by now,
 *  and no more of them however long a writer keeps adding. ESHORT when the source or the copy ends up another size.
 *  Returns the copy as written, from its own handle, and tells `tell.written` it first (`tell.opened` its inode
 *  once it's made). The source handle stays open, for
 *  its caller to close. */
export async function copyOpened(
  source: FileHandle,
  to: string,
  size: number,
  tell: {
    opened?: (ino: string) => void;
    written?: (made: { size: number; mtimeNs: string; ino: string; ctimeNs: string }) => void;
  } = {},
): Promise<{ size: number; mtimeNs: string; ino: string; ctimeNs: string }> {
  const mode = (await source.stat()).mode & 0o777;
  const target = await fs.open(to, "wx", mode);
  try {
    // Its inode, before a byte is written: a write that fails part-way still leaves the caller the file it made.
    tell.opened?.(String((await target.stat({ bigint: true })).ino));
    // Set again, as the process's umask narrows the mode a file is made with. Where the disk lets it: a share that
    // sets modes itself refuses, and keeps its own.
    await target.chmod(mode).catch(() => undefined);
    // Read and written by position, so neither handle is closed by a stream's end.
    const chunk = Buffer.allocUnsafe(1 << 20);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await source.read(chunk, 0, Math.min(chunk.length, size - at), at);
      if (!bytesRead) break;
      let written = 0;
      while (written < bytesRead) written += (await target.write(chunk, written, bytesRead - written)).bytesWritten;
      at += bytesRead;
    }
    // Flushed through its own handle, which may write: reopened to flush, a read-only copy would be made writable on
    // Windows first, which moves the change time it's known by.
    await target.sync();
    const stat = await target.stat({ bigint: true });
    // Its change time too, which a write that puts the bytes and modified time back still moves.
    const made = {
      size: Number(stat.size),
      mtimeNs: String(stat.mtimeNs),
      ino: String(stat.ino),
      ctimeNs: String(stat.ctimeNs),
    };
    // Told before it's refused and before the handle closes, so the caller has the copy's stamp whatever fails after:
    // its undo takes away only that file, not one put at its name since.
    tell.written?.(made);
    // Cut short (made shorter as it was copied): not a copy of the file opened, whatever it's made into after.
    if (at < size) throw Object.assign(new Error(`The file copied to ${to} was cut short`), { code: "ESHORT" });
    // Not the bytes copied (another writer cut or added to it since): no copy of the file opened either.
    if (made.size !== size) throw Object.assign(new Error(`The copy at ${to} was changed`), { code: "ESHORT" });
    return made;
  } finally {
    await target.close();
  }
}

/** Removes `from` and the folders above it while they're empty, up to (never) `root`: rmdir only, so a folder with
 *  anything in it stays, and one a writer fills meanwhile stops the walk (Staging 5). */
export async function pruneEmptyFolders(from: string, root: string): Promise<void> {
  let dir = from;
  while (isInside(dir, root)) {
    try {
      await fs.rmdir(dir);
    } catch {
      return;
    }
    dir = dirname(dir);
  }
}

/** Whether `dir` is below `root` (never `root` itself), in the platform's path rules. */
function isInside(dir: string, root: string): boolean {
  const rel = relative(root, dir);
  return rel !== "" && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}
