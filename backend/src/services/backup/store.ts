import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BACKUP_DIR, STORAGE } from "../../config";
import { BACKUPS_FOLDER } from "../../modelFiles/staging";
import { isMissingError, listFolder, makeFolder, removeTree, syncEntry } from "../../modelFiles/storageFs";

// Where backups are kept:
//
//   objects/ab/abcdef...   each file's bytes once, named by their SHA-256, whichever backups hold it
//   sets/<id>/             one backup: info.json (what the page lists), manifest.json (its files, each with its
//                          object) and database.dump
//   sets/.partial-<id>/    one being made, or left by a crash
//   tmp/                   an object being written
//
// So a backup after the first takes only what's new or changed, and any of them is still whole on its own. The folder
// is all there is: a new instance given it finds the backups in it.

const FORMAT = 1;
const ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/;
const PARTIAL = ".partial-";

/** A file of storage in a backup: its path there, size, the SHA-256 its object is named by, and how the file was known
 *  when it was read, so the next backup can tell it's unchanged without reading it. */
const fileSchema = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mtimeNs: z.string().regex(/^-?\d+$/),
  dev: z.string(),
  ino: z.string(),
  ctimeNs: z.string(),
});
export type BackupFile = z.infer<typeof fileSchema>;

export const infoSchema = z.object({
  format: z.literal(FORMAT),
  id: z.string().regex(ID),
  createdAt: z.string().datetime(),
  /** "auto" ones make room for newer ones; the ones an admin made stay until deleted. */
  trigger: z.enum(["manual", "auto"]),
  version: z.string().nullable(),
  models: z.number().int(),
  files: z.number().int(),
  /** Everything in it: its files and the database. */
  bytes: z.number().int(),
  /** What it added to the folder. */
  addedBytes: z.number().int(),
  /** Files that couldn't be read, which it's without. */
  unreadable: z.number().int(),
});
export type BackupInfo = z.infer<typeof infoSchema>;

const manifestSchema = z.object({
  info: infoSchema,
  database: z.object({ size: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  files: z.array(fileSchema),
  unreadable: z.array(z.string()),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

/** The folder backups are kept in: the one mounted for them, else storage's own. Storage or another folder in it isn't
 *  one: what's there is taken for the library's, and a backup leaves out the folder backups are in. */
export async function backupRoot(): Promise<{ path: string; mounted: boolean }> {
  const inside = { path: path.join(STORAGE, BACKUPS_FOLDER), mounted: false };
  try {
    if (!(await fs.stat(BACKUP_DIR)).isDirectory()) return inside;
    const [backups, storage] = await Promise.all([fs.realpath(BACKUP_DIR), fs.realpath(STORAGE)]);
    if (`${backups}${path.sep}`.startsWith(`${storage}${path.sep}`)) return inside;
    return { path: BACKUP_DIR, mounted: true };
  } catch (err) {
    if (isMissingError(err)) return inside;
    throw err;
  }
}

/** A new backup's id: when it was made, and enough to tell two of one second apart. */
export function newBackupId(at = new Date()): string {
  const [day, time] = at.toISOString().split("T");
  const tail = crypto.randomInt(36 ** 4).toString(36);
  return `${day.replaceAll("-", "")}-${time.slice(0, 8).replaceAll(":", "")}-${tail.padStart(4, "0")}`;
}

/** Room left on the disk after a backup or a restore, as the library and the database share it more often than not. */
export const SPARE_BYTES = 512 * 1024 * 1024;

/** The bytes a folder's disk has free for this user; null where it can't say. */
export async function freeBytes(folder: string): Promise<number | null> {
  const stats = await fs.statfs(folder).catch(() => null);
  return stats ? stats.bavail * stats.bsize : null;
}

export const isBackupId = (id: string): boolean => ID.test(id);

/** The folder's paths. A database dump holds password hashes and sign-ins, so only the app's user may read any of it. */
export class BackupStore {
  constructor(readonly root: string) {}

  objectPath(sha256: string): string {
    return path.join(this.root, "objects", sha256.slice(0, 2), sha256);
  }

  setPath(id: string): string {
    if (!isBackupId(id)) throw new Error(`Not a backup's id: ${id}`);
    return path.join(this.root, "sets", id);
  }

  partialPath(id: string): string {
    if (!isBackupId(id)) throw new Error(`Not a backup's id: ${id}`);
    return path.join(this.root, "sets", `${PARTIAL}${id}`);
  }

  dumpPath(id: string): string {
    return path.join(this.setPath(id), "database.dump");
  }

  tempPath(): string {
    return path.join(this.root, "tmp", crypto.randomBytes(12).toString("hex"));
  }

  /** Makes the folders, and clears what a backup cut short left. Only while no other is running. */
  async prepare(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await removeTree(path.join(this.root, "tmp"));
    for (const name of await listFolder(path.join(this.root, "sets"))) {
      if (name.startsWith(PARTIAL)) await removeTree(path.join(this.root, "sets", name));
    }
    for (const folder of ["objects", "sets", "tmp"]) {
      await fs.mkdir(path.join(this.root, folder), { recursive: true, mode: 0o700 });
    }
  }

  /** Every object there is, by its name, with its size. */
  async objects(): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    const folder = path.join(this.root, "objects");
    for (const prefix of await listFolder(folder)) {
      for (const name of await listFolder(path.join(folder, prefix))) {
        const stat = await fs.stat(path.join(folder, prefix, name));
        if (stat.isFile()) found.set(name, stat.size);
      }
    }
    return found;
  }

  /** What the backups take: each object once, and every backup's own dump. */
  async usedBytes(): Promise<number> {
    let used = 0;
    for (const size of (await this.objects()).values()) used += size;
    for (const id of await listFolder(path.join(this.root, "sets"))) {
      if (!isBackupId(id)) continue;
      used += await fs.stat(this.dumpPath(id)).then(
        (stat) => stat.size,
        () => 0,
      );
    }
    return used;
  }

  /** Puts a written temporary file in place as the object it holds. */
  async placeObject(temp: string, sha256: string): Promise<void> {
    const target = this.objectPath(sha256);
    await makeFolder(path.dirname(target));
    await fs.rename(temp, target);
  }

  /** The backups, newest first. One whose info can't be read isn't listed, and keeps its files (see collect). */
  async list(): Promise<BackupInfo[]> {
    const found: BackupInfo[] = [];
    for (const id of await listFolder(path.join(this.root, "sets"))) {
      if (!isBackupId(id)) continue;
      const text = await fs.readFile(path.join(this.setPath(id), "info.json"), "utf8").catch(() => "");
      const info = infoSchema.safeParse(parseJson(text));
      if (info.success && info.data.id === id) found.push(info.data);
    }
    return found.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  /** A backup's files, or null when there's no such backup or its manifest can't be read. */
  async manifest(id: string): Promise<BackupManifest | null> {
    if (!isBackupId(id)) return null;
    try {
      const read = parseManifest(await fs.readFile(path.join(this.setPath(id), "manifest.json"), "utf8"));
      return read?.info.id === id ? read : null;
    } catch (err) {
      if (isMissingError(err)) return null;
      throw err;
    }
  }

  /** Writes what a finished backup is into its partial folder, then gives it its name: it's there whole, or not. */
  async finish(manifest: BackupManifest): Promise<void> {
    const partial = this.partialPath(manifest.info.id);
    await writeSynced(path.join(partial, "manifest.json"), JSON.stringify(manifest));
    await writeSynced(path.join(partial, "info.json"), JSON.stringify(manifest.info));
    await syncEntry(partial);
    // The objects' own folders, so none it names is lost to a power cut after it.
    const objects = path.join(this.root, "objects");
    for (const prefix of await listFolder(objects)) await syncEntry(path.join(objects, prefix));
    await syncEntry(objects);
    await fs.rename(partial, this.setPath(manifest.info.id));
    await syncEntry(path.join(this.root, "sets"));
  }

  async remove(id: string): Promise<void> {
    await removeTree(this.setPath(id));
  }

  /** Deletes the objects no backup names, and returns the bytes freed. Nothing goes while any backup's manifest can't
   *  be read: what it names isn't known. */
  async collect(): Promise<number> {
    const used = new Set<string>();
    for (const id of await listFolder(path.join(this.root, "sets"))) {
      if (!isBackupId(id)) continue;
      const manifest = await this.manifest(id);
      if (!manifest) return 0;
      for (const file of manifest.files) used.add(file.sha256);
    }
    let freed = 0;
    for (const [sha256, size] of await this.objects()) {
      if (used.has(sha256)) continue;
      await fs.rm(this.objectPath(sha256), { force: true });
      freed += size;
    }
    return freed;
  }
}

/** A manifest's text, or null when it isn't one. */
export function parseManifest(text: string): BackupManifest | null {
  const read = manifestSchema.safeParse(parseJson(text));
  return read.success ? read.data : null;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function writeSynced(file: string, text: string): Promise<void> {
  await fs.writeFile(file, text, { mode: 0o600 });
  await syncEntry(file);
}
