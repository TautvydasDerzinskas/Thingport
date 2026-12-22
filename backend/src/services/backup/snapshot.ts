import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ADAPTED_3MFS, STORAGE } from "../../config";
import { prisma } from "../../db";
import { isInternalPath, MIGRATE_FOLDER } from "../../modelFiles/staging";
import { isMissingError, openStored } from "../../modelFiles/storageFs";
import type { BackupFile, BackupStore } from "./store";

// Reads storage into a backup: what's there, and a copy of each file the folder doesn't have yet. A file is known to be
// unchanged by its size, times and inode, so a later backup reads only what's new or changed.

const CHUNK = 1 << 20;

/** A file found in storage, by its path there with "/" between folders, and how it's known. */
export type FoundFile = Pick<BackupFile, "path" | "size" | "mtimeNs" | "dev" | "ino" | "ctimeNs">;

export type Found = { files: FoundFile[]; unreadable: string[] };

/** Migrate's run folders that models still have their files in: ones it couldn't file, until a storage move does. */
export async function unfiledRuns(): Promise<string[]> {
  const startsWith = `${MIGRATE_FOLDER}${path.sep}`;
  const [models, plates, files] = await Promise.all([
    prisma.print.findMany({ where: { assetsPath: { startsWith } }, select: { assetsPath: true } }),
    prisma.plate.findMany({ where: { storagePath: { startsWith } }, select: { storagePath: true } }),
    prisma.printFile.findMany({ where: { storagePath: { startsWith } }, select: { storagePath: true } }),
  ]);
  const paths = [...models.map((one) => one.assetsPath), ...[...plates, ...files].map((one) => one.storagePath)];
  return [...new Set(paths.map((at) => at!.split(path.sep).slice(0, 2).join("/")))];
}

/** Every file of storage a backup holds: all but storage's own folders, the backups themselves, and the copies made
 *  for slicers, which are made again when asked for. `unfiled` are Migrate's folders it does hold (unfiledRuns).
 *  Links are followed, as the files behind them are the library's. */
export async function findFiles(root: string, signal: AbortSignal, unfiled: readonly string[] = []): Promise<Found> {
  const found: Found = { files: [], unreadable: [] };
  const backups = await fs.realpath(root).catch(() => path.resolve(root));
  const walk = async (dir: string, relative: string, above: readonly string[]): Promise<void> => {
    signal.throwIfAborted();
    let entries;
    let real: string;
    try {
      real = await fs.realpath(dir);
      // A link to a folder it's in would never end; the backups are left out wherever they are.
      if (above.includes(real) || real === backups) return;
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (!isMissingError(err)) found.unreadable.push(relative || ".");
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const at = relative ? `${relative}/${entry.name}` : entry.name;
      if (full === ADAPTED_3MFS) continue;
      const kept = unfiled.some((run) => `${at}/`.startsWith(`${run}/`) || run.startsWith(`${at}/`));
      if (isInternalPath(at) && !kept) continue;
      if (entry.isDirectory()) {
        await walk(full, at, [...above, real]);
        continue;
      }
      try {
        const stat = await fs.stat(full, { bigint: true });
        if (stat.isDirectory()) await walk(full, at, [...above, real]);
        else if (stat.isFile()) {
          found.files.push({
            path: at,
            size: Number(stat.size),
            mtimeNs: String(stat.mtimeNs),
            dev: String(stat.dev),
            ino: String(stat.ino),
            ctimeNs: String(stat.ctimeNs),
          });
        }
      } catch (err) {
        // Gone since the folder was read, or a link to nothing.
        if (!isMissingError(err)) found.unreadable.push(at);
      }
    }
  };
  await walk(STORAGE, "", []);
  return found;
}

/** How a file is now, with its SHA-256; null when it can't be read, or changed meanwhile. */
export async function readFileFacts(file: FoundFile, signal: AbortSignal): Promise<BackupFile | null> {
  const opened = await openStored(sourcePath(file.path), "backup.file").catch(asReadErrorOrNull);
  if (!opened) return null;
  try {
    const hash = crypto.createHash("sha256");
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, opened.size + 1));
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead } = await opened.handle.read(chunk, 0, chunk.length, size);
      if (!bytesRead) break;
      hash.update(chunk.subarray(0, bytesRead));
      size += bytesRead;
    }
    const after = await opened.handle.stat({ bigint: true });
    if (size !== opened.size || String(after.mtimeNs) !== opened.mtimeNs || Number(after.size) !== size) return null;
    const { mtimeNs, ino, ctimeNs } = opened;
    return { path: file.path, size, sha256: hash.digest("hex"), mtimeNs, dev: String(after.dev), ino, ctimeNs };
  } catch (err) {
    return asReadErrorOrNull(err);
  } finally {
    await opened.handle.close();
  }
}

/** What earlier reads know of files: by path, and by inode for one renamed since, whose bytes are the same. */
export class KnownFiles {
  private readonly byPath = new Map<string, BackupFile>();
  private readonly byInode = new Map<string, BackupFile>();

  constructor(
    files: Iterable<BackupFile>,
    private readonly objects: ReadonlyMap<string, number>,
  ) {
    for (const file of files) this.add(file);
  }

  add(file: BackupFile): void {
    this.byPath.set(file.path, file);
    this.byInode.set(inodeKey(file), file);
  }

  /** The SHA-256 of `file` as found, when it's known and its object is there. */
  sha256(file: FoundFile): string | null {
    const same = this.byPath.get(file.path);
    let known: BackupFile | undefined;
    if (same) {
      const unchanged =
        same.size === file.size &&
        same.mtimeNs === file.mtimeNs &&
        same.ino === file.ino &&
        same.ctimeNs === file.ctimeNs;
      if (unchanged) known = same;
    } else {
      // Not by ctime, which the rename changed. One edited in place with its mtime put back, then renamed, would pass:
      // telling it apart means reading every renamed file, which after a storage move is the whole library.
      known = this.byInode.get(inodeKey(file));
    }
    return known && this.objects.get(known.sha256) === file.size ? known.sha256 : null;
  }
}

// With its disk: storage may span several through links, each counting inodes from its own start.
const inodeKey = (file: FoundFile) => `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`;

const sourcePath = (relative: string) => path.join(STORAGE, ...relative.split("/"));

/** What copying a file came to: the file as read, null when it's gone, or "changed" when it was written meanwhile. */
type Copied = { file: BackupFile; added: number } | null | "changed";

/** Copies one file into the folder, unless its bytes are there already. */
async function copyFile(
  store: BackupStore,
  relative: string,
  objects: Map<string, number>,
  signal: AbortSignal,
): Promise<Copied> {
  const opened = await openStored(sourcePath(relative), "backup.file").catch(asReadError);
  if (!opened) return null;
  const temp = store.tempPath();
  try {
    const target = await fs.open(temp, "wx", 0o600);
    const hash = crypto.createHash("sha256");
    let size = 0;
    try {
      // A byte more than it holds, to see it end: most of a library's files are far smaller than a chunk.
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, opened.size + 1));
      for (;;) {
        signal.throwIfAborted();
        const { bytesRead } = await opened.handle.read(chunk, 0, chunk.length, size).catch(asReadError);
        if (!bytesRead) break;
        const part = chunk.subarray(0, bytesRead);
        hash.update(part);
        let written = 0;
        while (written < bytesRead) written += (await target.write(part, written)).bytesWritten;
        size += bytesRead;
      }
      await target.sync();
    } finally {
      await target.close();
    }
    const after = await opened.handle.stat({ bigint: true });
    if (size !== opened.size || String(after.mtimeNs) !== opened.mtimeNs || Number(after.size) !== size) {
      return "changed";
    }
    const sha256 = hash.digest("hex");
    const file: BackupFile = {
      path: relative,
      size,
      sha256,
      mtimeNs: opened.mtimeNs,
      dev: String(after.dev),
      ino: opened.ino,
      ctimeNs: opened.ctimeNs,
    };
    // One of another size was cut short, by a full disk or someone's hand: it's written again.
    if (objects.get(sha256) === size) return { file, added: 0 };
    // Before it's placed, so another file of the same bytes copied meanwhile isn't counted twice.
    objects.set(sha256, size);
    await store.placeObject(temp, sha256);
    return { file, added: size };
  } finally {
    await opened.handle.close();
    await fs.rm(temp, { force: true });
  }
}

export type Pass = { files: BackupFile[]; unreadable: string[]; copiedBytes: number; addedBytes: number };

/** `after`, with the files `before` holds that were gone by then. */
export function withGone(before: Pass, after: Pass): Pass {
  const there = new Set([...after.files.map((file) => file.path), ...after.unreadable]);
  const gone = <T>(all: T[], at: (one: T) => string) => all.filter((one) => !there.has(at(one)));
  return {
    files: [...after.files, ...gone(before.files, (file) => file.path)],
    unreadable: [...after.unreadable, ...gone(before.unreadable, (file) => file)],
    copiedBytes: before.copiedBytes + after.copiedBytes,
    addedBytes: before.addedBytes + after.addedBytes,
  };
}

const TRIES = 3;
/** Files copied at once. Each is flushed to the disk before the next, which for small files is most of the time. */
const AT_ONCE = 4;

/** Copies what `found` holds that the folder hasn't got. `each` is told of every file once it's in. */
export async function copyFiles(
  store: BackupStore,
  found: Found,
  known: KnownFiles,
  objects: Map<string, number>,
  signal: AbortSignal,
  each: (file: FoundFile) => void = () => undefined,
): Promise<Pass> {
  const pass: Pass = { files: [], unreadable: [...found.unreadable], copiedBytes: 0, addedBytes: 0 };
  // By their place in `found`, so a backup lists its files in the folder's order whichever was done first.
  const held: (BackupFile | null)[] = found.files.map(() => null);
  let next = 0;
  const stop = new AbortController();
  const work = async () => {
    while (next < found.files.length && !stop.signal.aborted) {
      signal.throwIfAborted();
      const index = next++;
      const file = found.files[index];
      const sha256 = known.sha256(file);
      if (sha256) {
        held[index] = { ...file, sha256 };
        each(file);
        continue;
      }
      let copied: Copied = "changed";
      try {
        for (let tries = 0; copied === "changed" && tries < TRIES; tries++) {
          copied = await copyFile(store, file.path, objects, signal);
        }
      } catch (err) {
        if (signal.aborted || !(err instanceof ReadError)) throw err;
      }
      if (copied === "changed") pass.unreadable.push(file.path);
      else if (copied) {
        held[index] = copied.file;
        pass.copiedBytes += copied.file.size;
        pass.addedBytes += copied.added;
      }
      each(file);
    }
  };
  // All of them end before an error is thrown: what's left of the folder is cleared after it.
  const workers = Array.from({ length: AT_ONCE }, () =>
    work().catch((err: unknown) => {
      stop.abort();
      throw err;
    }),
  );
  for (const result of await Promise.allSettled(workers)) if (result.status === "rejected") throw result.reason;
  pass.files = held.filter((file) => file !== null);
  for (const file of pass.files) known.add(file);
  return pass;
}

/** An error reading one file, which the backup goes on without and says so; one writing to the folder stops it. */
class ReadError extends Error {}

/** One that can't be read is left for the backup itself, which says so. */
function asReadErrorOrNull(err: unknown): null {
  const { code } = err as NodeJS.ErrnoException;
  if (["EACCES", "EPERM", "EIO", "ENOENT"].includes(code ?? "")) return null;
  throw err;
}

function asReadError(err: unknown): never {
  const { code } = err as NodeJS.ErrnoException;
  if (code === "EACCES" || code === "EPERM" || code === "EIO") throw new ReadError(code, { cause: err });
  throw err;
}
