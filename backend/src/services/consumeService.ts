import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { prisma } from "../db";
import { CONSUME_DIR, IMPORT_MAX_BYTES, RENDERABLE_MODEL_EXTS } from "../config";
import { HttpError, guessMimeFromPath } from "../utils/fileUtils";
import { LEGACY, kindOfStored, standAloneOf } from "../files/kinds";
import { isJunk, normalizeFileName, numberedName, type NormalName } from "../files/names";
import { folderInModel, planIntake } from "../intake/plan";
import { listZipEntries, readZipEntry } from "../utils/zipReader";
import { normalizeZipEntryPath, resolveZipCategoryId } from "./zipService";
import { createPrint, savedSources, type NewPlateInput } from "./printCreation";
import { sha256OfRegularFile } from "./fileReuse";
import { saveFileFromTemp } from "./printFileService";
import { addPreviewImage, preferImageOverRenders } from "./previewImageService";
import { createNotification } from "./notificationService";
import { gltfReferencedFiles, isGltfName, packGltfFiles } from "./gltfPacker";
import { bootStaging, stagingPath } from "../modelFiles/staging";
import { isMissingError } from "../modelFiles/storageFs";

export const CONSUME_MODES = ["separate", "folder"] as const;
export type ConsumeMode = (typeof CONSUME_MODES)[number];

const MODE_KEY = "consume_mode";
const USER_KEY = "consume_user_id";

/** Inside the consume folder; never scanned, so what can't be imported isn't retried forever. */
export const NOT_IMPORTED_DIR = "Not imported";

const POLL_MS = 2000;
const PREVIEW_IMAGE_EXTS = LEGACY.photo;
// As for uploads: a bigger image is attached as a file instead of being read in as a preview.
const PREVIEW_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

export function consumeAvailable(dir = CONSUME_DIR): boolean {
  try {
    return fsSync.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export async function getConsumeMode(): Promise<ConsumeMode> {
  const row = await prisma.setting.findUnique({ where: { key: MODE_KEY } });
  return row?.value === "folder" ? "folder" : "separate";
}

/** The chosen account, or the oldest admin when none is chosen or it no longer exists. */
export async function getConsumeUserId(): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: USER_KEY } });
  if (typeof row?.value === "string") {
    const user = await prisma.user.findUnique({ where: { id: row.value }, select: { id: true } });
    if (user) return user.id;
  }
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } });
  return admin?.id ?? null;
}

export async function setConsumeSettings(patch: { mode?: ConsumeMode; userId?: string }): Promise<void> {
  if (patch.userId && !(await prisma.user.findUnique({ where: { id: patch.userId }, select: { id: true } }))) {
    throw new HttpError(400, "User not found");
  }
  for (const [key, value] of [
    [MODE_KEY, patch.mode],
    [USER_KEY, patch.userId],
  ] as const) {
    if (value === undefined) continue;
    await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
}

type FoundFile = { abs: string; rel: string; size: number; mtimeMs: number };

async function walk(root: string, dir = root, out: FoundFile[] = []): Promise<FoundFile[]> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (isJunk(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir === root && entry.name === NOT_IMPORTED_DIR) continue;
      await walk(root, abs, out);
    } else if (entry.isFile()) {
      const stat = await fs.stat(abs);
      out.push({
        abs,
        rel: path.relative(root, abs).split(path.sep).join("/"),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }
  return out;
}

function signature(files: FoundFile[]) {
  return files
    .map((f) => `${f.rel}:${f.size}:${f.mtimeMs}`)
    .toSorted()
    .join("\n");
}

/**
 * One file to import. `rel` is its place in the tree, with a zip standing in for a folder. Files are
 * copied into storage and the source removed only once that worked, so a failure can still set it aside.
 */
type Item = {
  rel: string;
  path: string;
  size: number;
  /** What it came from, as it was found: a file's path, size, mtime and bytes' digest, with a zip's entry after it. A
   *  model's key is made from its sources, and its operation keeps them, so a run cut off after the model was saved, or
   *  part-way through removing them, doesn't save it again; a file changed since is a new source. */
  source: string;
  /** This run's own copy, not a file in the consume folder: a zip's entry (with the zip it came from) or a packed
   *  scene. Nothing else writes it, so it goes without the check a found file gets. */
  own?: { archive?: string };
};

/** The key a model made from these items saves under (Journal 6). */
function modelKey(userId: string, items: Item[]): string {
  const sources = items.map((item) => item.source).toSorted();
  return `consume:${userId}:${crypto.createHash("sha256").update(sources.join("\n")).digest("hex")}`;
}

const sourceOf = (file: FoundFile) => `${file.rel}:${file.size}:${file.mtimeMs}`;

/** A file's source as it is now: what was read of it when found, and a digest of its bytes. One over the size limit,
 *  which is set aside unread, or one that can't be read, goes without one. */
async function fileSource(file: FoundFile): Promise<string> {
  if (file.size > IMPORT_MAX_BYTES) return `${sourceOf(file)}:unread`;
  return `${sourceOf(file)}:${await sha256OfRegularFile(file.abs).catch(() => "unread")}`;
}

/** A loose file's source as it is now, looked at again just before a saved one is removed; null when it's gone. A look
 *  that fails otherwise stops the run, before anything is removed on its word. */
async function currentSource(item: Item): Promise<string | null> {
  let stat: fsSync.Stats;
  try {
    stat = await fs.stat(item.path);
  } catch (err) {
    if (isMissingError(err)) return null;
    throw err;
  }
  return fileSource({ abs: item.path, rel: item.rel, size: stat.size, mtimeMs: stat.mtimeMs });
}
/** Where a file of the consume folder waits while it's looked at before it goes, under the run's own folder and its
 *  path: hidden, so no run takes it, and put back from there at the next start when a stop left it (putBackAside). */
const ASIDE_DIR = ".thingport-removing";

/** Removes a file in the consume folder while `asFound` still says yes to its path, size and mtime (`sourceOf`), so one
 *  written over it meanwhile stays for the next run. It's taken aside by a rename first and looked at there, so what's
 *  looked at is what goes: a file written to its path after that is a new one, and stays. One that changed, or whose
 *  look fails, is put back, never over a newer file. True only when it went and nothing new is at its path: what stays
 *  is counted as kept, so the watcher comes back for it. */
async function removeAsFound(
  root: string,
  abs: string,
  rel: string,
  asFound: (now: string) => boolean,
): Promise<boolean> {
  const aside = path.join(root, ASIDE_DIR, crypto.randomBytes(8).toString("hex"), ...rel.split("/"));
  try {
    await fs.mkdir(path.dirname(aside), { recursive: true });
    await fs.rename(abs, aside);
  } catch (err) {
    await pruneAside(root, aside);
    if (isMissingError(err) && !(await taken(abs))) return true;
    console.warn("Consume folder: left", rel, "for the next run:", err);
    return false;
  }
  let same = false;
  try {
    const stat = await fs.stat(aside);
    same = asFound(sourceOf({ abs, rel, size: stat.size, mtimeMs: stat.mtimeMs }));
    if (!same) console.warn("Consume folder: left", rel, "for the next run: it changed while it was imported");
  } catch (err) {
    console.warn("Consume folder: left", rel, "for the next run:", err);
  }
  if (same) await fs.rm(aside, { force: true });
  else {
    await putBack(aside, abs).catch((err) =>
      console.warn("Consume folder: couldn't put", rel, "back; the next start does:", err),
    );
  }
  await pruneAside(root, aside);
  if (!same) return false;
  // A file written to its path since it was taken aside is a new one, kept for the next run like any other.
  if (await taken(abs)) {
    console.warn("Consume folder: left", rel, "for the next run: a new file arrived at its path");
    return false;
  }
  return true;
}

/** Puts a file taken aside back at its path, or beside it numbered when a newer file has taken it: never over one. */
async function putBack(aside: string, abs: string): Promise<void> {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const dir = path.dirname(abs);
  const name = path.basename(abs) as NormalName;
  for (let n = 1; n <= 1000; n++) {
    // Numbered as any second file of a name is, keeping a compound extension: "job (2).gcode.3mf".
    const target = n === 1 ? abs : path.join(dir, numberedName(name, n));
    try {
      await fs.link(aside, target);
      await fs.rm(aside, { force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      // Linked back already, by a put-back a stop cut off before it removed the file aside: only that is left to do.
      if (code === "EEXIST" && (await sameFile(aside, target))) {
        await fs.rm(aside, { force: true });
        return;
      }
      if (code === "EEXIST") continue;
      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code ?? "")) throw err;
      // A share without hard links: renamed where nothing is, which leaves only a moment for another file to arrive.
      if (await taken(target)) continue;
      await fs.rename(aside, target);
      return;
    }
  }
  throw new Error(`No free name beside ${abs}`);
}

/** Whether two names are one file (a hard link's two names). A look that fails says they aren't. */
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [one, other] = await Promise.all([fs.lstat(a, { bigint: true }), fs.lstat(b, { bigint: true })]);
    return one.ino === other.ino && one.dev === other.dev;
  } catch {
    return false;
  }
}

/** Whether anything is at `abs`. A look that fails counts as something there, so nothing is put over it. */
async function taken(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch (err) {
    return !isMissingError(err);
  }
}

/** Removes the empty folders a file taken aside leaves, up to ASIDE_DIR itself. */
async function pruneAside(root: string, aside: string): Promise<void> {
  const top = path.join(root, ASIDE_DIR);
  for (let at = path.dirname(aside); at.startsWith(top); at = path.dirname(at)) {
    try {
      await fs.rmdir(at);
    } catch {
      return;
    }
  }
}

/** Puts back every file a run took aside and didn't finish with, as a stop in the middle of a removal leaves it. One a
 *  model was saved from, still in the library, is removed instead, by its source under its own path: put back beside a
 *  newer file of its name, it would be another source and go in twice. A zip some of whose entries were saved goes back
 *  to its path, or to Not imported when a newer one has it. Any other is imported by the next run. */
export async function putBackAside(root: string): Promise<void> {
  const top = path.join(root, ASIDE_DIR);
  let entries: fsSync.Dirent[];
  try {
    entries = await fs.readdir(top, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (!isMissingError(err)) console.warn("Consume folder: couldn't look at", top, err);
    return;
  }
  const userId = entries.some((entry) => entry.isFile()) ? await getConsumeUserId() : null;
  const saved = userId ? await savedSources(`consume:${userId}:`) : new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const aside = path.join(entry.parentPath, entry.name);
    // Under the run's folder, then the file's own path.
    const [, ...rel] = path.relative(top, aside).split(path.sep);
    try {
      const stat = await fs.stat(aside);
      const found = { abs: aside, rel: rel.join("/"), size: stat.size, mtimeMs: stat.mtimeMs };
      const home = path.join(root, ...rel);
      if (extOf(found.rel) === ".zip") {
        // Its entries are saved under its own path, size and mtime: put back at its path they're known, but beside a
        // newer zip of its name they wouldn't be. One with any entry saved then waits in Not imported, whole.
        const zip = `${sourceOf(found)}!`;
        const someSaved = [...saved.keys()].some((key) => key.startsWith(zip) || key.startsWith(`picture:${zip}`));
        if (someSaved && (await taken(home))) {
          await moveFile(aside, await freePath(path.join(root, NOT_IMPORTED_DIR, ...rel)));
        } else await putBack(aside, home);
      } else {
        const source = await fileSource(found);
        if (saved.has(source) || saved.has(`picture:${source}`)) await fs.rm(aside, { force: true });
        else await putBack(aside, home);
      }
      await pruneAside(root, aside);
    } catch (err) {
      console.warn("Consume folder: couldn't put", rel.join("/"), "back from", top, err);
    }
  }
}

/** Removes a consumed file once what it held is in. One of this run's own (a zip's entry, a packed scene) goes at once;
 *  a file in the consume folder only while it's still the one that was read (removeAsFound). */
async function removeSource(root: string, item: Item): Promise<boolean> {
  if (!item.own) return removeAsFound(root, item.path, item.rel, (now) => item.source.startsWith(`${now}:`));
  await fs.rm(item.path, { force: true });
  return true;
}

/** What became of a create that answered with an error, by its key: saved (its operation committed and the model is
 *  there), not settled yet, or not saved. A look that fails counts as not settled, so nothing is set aside on its word. */
async function createOutcome(key: string): Promise<{ saved: string } | "unsettled" | "none"> {
  try {
    const op = await prisma.modelOperation.findUnique({
      where: { clientKey: key },
      select: { status: true, printId: true },
    });
    if (op?.status === "RUNNING") return "unsettled";
    if (op?.status !== "COMMITTED" || !op.printId) return "none";
    const there = await prisma.print.findUnique({ where: { id: op.printId }, select: { id: true } });
    return there ? { saved: there.id } : "none";
  } catch {
    return "unsettled";
  }
}

const digest = (bytes: Buffer) => crypto.createHash("sha256").update(bytes).digest("hex");

/** `kept`: files left for a later run, changed while they were imported or with a save not settled yet. */
export type ConsumeSummary = { models: number; files: number; failed: string[]; printIds: string[]; kept: number };

/** A file's extension by its name as it will be kept, so "part.STL " is an STL here as well. */
const extOf = (rel: string) => path.extname(normalizeFileName(path.basename(rel))).toLowerCase();
const foldersOf = (rel: string) => rel.split("/").slice(0, -1);
const byName = (a: Item, b: Item) =>
  path.basename(a.rel).localeCompare(path.basename(b.rel), undefined, { numeric: true, sensitivity: "base" });

/** Staged on the storage disk, so placing the file is a rename (Staging 1). */
async function tempPath(): Promise<string> {
  return stagingPath("consume");
}

/** The same, for a step that names its files at once: this boot's staging folder is made first. */
function tempPathIn(staging: string): () => string {
  return () => path.join(staging, `consume-${crypto.randomBytes(8).toString("hex")}`);
}

async function moveFile(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (err: any) {
    if (err?.code !== "EXDEV") throw err;
    await fs.copyFile(from, to);
    await fs.rm(from, { force: true });
  }
}

/** A new folder at `target`, numbered while that's taken: made here, so nothing else has it. */
async function freshFolder(target: string): Promise<string> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? target : `${target} (${n})`;
    try {
      await fs.mkdir(candidate);
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== "EEXIST") throw err;
    }
  }
  throw new Error(`No free folder for ${target}`);
}

/** Puts `from` at `to`, never over a file (EEXIST), and answers the file it put there: the same file by a hard link
 *  where the disk allows one (so a write to the original before it goes is kept), else a copy. Looked at right after:
 *  gone by then is ENOENT, and another file there (put in its place meanwhile: told from a link's source by its inode,
 *  from a copy's by its bytes) is EEXIST, a place taken, never known as this one. */
async function placeFile(from: string, to: string): Promise<fsSync.BigIntStats> {
  let linked = true;
  try {
    await fs.link(from, to);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code ?? "";
    if (!["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(code)) throw err;
    linked = false;
    await fs.copyFile(from, to, fsSync.constants.COPYFILE_EXCL);
  }
  const there = await fs.lstat(to, { bigint: true }).catch(() => null);
  if (!there?.isFile()) throw Object.assign(new Error(`${to} went before it was looked at`), { code: "ENOENT" });
  const ours = linked
    ? await fs.lstat(from, { bigint: true }).then(
        (source) => sameLook(source, there, false),
        () => false,
      )
    : await withBytesOf(to, from).then((held) => !!held && sameLook(held, there));
  if (!ours) throw Object.assign(new Error(`Another file took the place of ${to}`), { code: "EEXIST" });
  return there;
}

/** Whether two looks found the same file: its inode on its disk, and, unless only that's asked, unchanged. */
function sameLook(a: fsSync.BigIntStats, b: fsSync.BigIntStats, unchanged = true): boolean {
  if (a.ino !== b.ino || a.dev !== b.dev) return false;
  return !unchanged || (a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
}

/** The file at `at` when it has the bytes `of` has, looked at before and after they're read: one replaced or written
 *  to meanwhile is another file, whatever was read of the one opened. Null otherwise. */
async function withBytesOf(at: string, of: string): Promise<fsSync.BigIntStats | null> {
  const before = await fs.lstat(at, { bigint: true }).catch(() => null);
  if (!before?.isFile()) return null;
  const [there, own] = await Promise.all([
    sha256OfRegularFile(at).catch(() => null),
    sha256OfRegularFile(of).catch(() => null),
  ]);
  if (!there || there !== own) return null;
  const after = await fs.lstat(at, { bigint: true }).catch(() => null);
  return after && sameLook(before, after) ? after : null;
}

/** A place a copy can't go: a file there, or one where a folder on its way goes. */
function isPlaceTaken(err: unknown): boolean {
  return ["EEXIST", "ENOTDIR", "EISDIR"].includes((err as NodeJS.ErrnoException | null)?.code ?? "");
}

async function freePath(target: string) {
  const { dir, name, ext } = path.parse(target);
  let candidate = target;
  for (let n = 2; fsSync.existsSync(candidate); n++) candidate = path.join(dir, `${name} (${n})${ext}`);
  return candidate;
}

/**
 * A zip is unpacked as if it were a folder named after it. When everything in it already sits in
 * one top folder (Benchy.zip holding Benchy/...), that folder is used instead of nesting it twice.
 */
async function expandZip(file: FoundFile): Promise<Item[]> {
  // Placed by the normalized path, read by the name in the zip ("./Benchy/benchy.stl" -> "Benchy/benchy.stl").
  const entries = (await listZipEntries(file.abs))
    .filter((e) => !e.isDirectory)
    .map((e) => ({ rawName: e.name, name: normalizeZipEntryPath(e.name) }))
    .filter((e): e is { rawName: string; name: string } => Boolean(e.name) && !isJunk(e.name!));
  const parent = path.posix.dirname(file.rel) === "." ? "" : path.posix.dirname(file.rel);
  const tops = new Set(entries.map((e) => e.name.split("/")[0]));
  const selfFoldered = tops.size === 1 && entries.every((e) => e.name.includes("/"));
  const prefix = selfFoldered ? parent : path.posix.join(parent, path.parse(file.rel).name);

  const items: Item[] = [];
  try {
    for (const entry of entries) {
      // All or nothing: the zip is deleted afterwards, so a skipped entry would be lost.
      const buffer = await readZipEntry(file.abs, entry.rawName, IMPORT_MAX_BYTES);
      if (!buffer) throw new Error(`Couldn't extract ${entry.name} (too large or unreadable)`);
      const tmp = await tempPath();
      await fs.writeFile(tmp, buffer);
      items.push({
        rel: path.posix.join(prefix, entry.name),
        path: tmp,
        size: buffer.length,
        source: `${sourceOf(file)}!${entry.rawName}:${digest(buffer)}`,
        own: { archive: file.abs },
      });
    }
  } catch (err) {
    for (const item of items) await fs.rm(item.path, { force: true });
    throw err;
  }
  return items;
}

/** Imports everything currently in `dir` for its owner, then notifies them. */
export async function consumeFolder(dir = CONSUME_DIR): Promise<ConsumeSummary | null> {
  await putBackAside(dir);
  const files = await walk(dir);
  if (!files.length) return null;
  const userId = await getConsumeUserId();
  if (!userId) {
    console.warn("Consume folder: no admin account to import for; leaving files in place.");
    return null;
  }
  const mode = await getConsumeMode();
  const summary: ConsumeSummary = { models: 0, files: 0, failed: [], printIds: [], kept: 0 };

  // Each .glb packed here from a .gltf, and the files it was packed from: those stay where they are until it's in.
  const packedFrom = new Map<Item, Item[]>();

  /** Removes a source that went in; one it keeps for a later run is counted, so the watcher comes back for it. */
  const gone = async (item: Item) => {
    if (!(await removeSource(dir, item))) summary.kept += 1;
  };
  // Items whose save isn't settled, with the files such a packed scene was packed from and the zips of its entries:
  // kept for the next run, even when a scene that went in shares them. This run's own copies of them go at its end,
  // as another scene may use them until then: the next run makes its own, and a staged file's maker removes it.
  const held = new Set<string>();
  const heldSources = new Set<Item>();
  const hold = (items: Item[]) => {
    for (const item of items) {
      summary.kept += 1;
      for (const one of [item, ...(packedFrom.get(item) ?? [])]) {
        heldSources.add(one);
        if (one.own?.archive) held.add(one.own.archive);
      }
      packedFrom.delete(item);
    }
  };

  const notImported = async (item: Item) => {
    const sources = packedFrom.get(item);
    if (sources) {
      packedFrom.delete(item);
      await fs.rm(item.path, { force: true });
      // Its files go aside with it (placeSceneAside), so the .gltf set aside has them beside it, even where another
      // scene's copy of one went elsewhere. One another scene still needs stays for it; the rest go. A scene that can't
      // be set aside keeps its files, and their zip, for the next run.
      const stillUsed = new Set([...[...packedFrom.values()].flat(), ...heldSources]);
      if (!(await placeSceneAside(sources))) {
        hold(sources);
        return;
      }
      countAside(sources);
      for (const source of sources) if (!stillUsed.has(source)) await gone(source);
      return;
    }
    await setAside(item, false);
  };

  const setAside = async (item: Item, copy: boolean) => {
    summary.failed.push(item.rel);
    try {
      const to = await freePath(path.join(dir, NOT_IMPORTED_DIR, item.rel));
      if (copy) {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(item.path, to);
      } else {
        await moveFile(item.path, to);
      }
    } catch (err) {
      console.error("Consume folder: couldn't set aside", item.rel, err);
    }
  };

  // Where each file set aside with a scene went, with what it was there: one is placed at each place a scene needs it.
  type Copy = { ino: bigint; size: bigint; mtimeNs: bigint };
  type Placed = { item: Item; at: string; copy: Copy };
  const asideAt = new Map<Item, Map<string, Copy>>();
  // The places this run set a file aside at and still holds: never another scene's to reuse, as a rollback may take
  // one back from under it.
  const placedThisRun = new Set<string>();
  const countedAside = new Set<Item>();
  const asideRoot = path.join(dir, NOT_IMPORTED_DIR);
  const sameCopy = (stat: fsSync.BigIntStats | null, copy: Copy) =>
    !!stat?.isFile() && stat.ino === copy.ino && stat.size === copy.size && stat.mtimeNs === copy.mtimeNs;
  const lookAt = (at: string) => fs.lstat(at, { bigint: true }).catch(() => null);
  /** Takes back files this run set aside, each only while it's still the one placed: one put there since stays. */
  const takeBack = async (placed: Placed[]) => {
    for (const { item, at, copy } of placed) {
      if (sameCopy(await lookAt(at), copy)) {
        await fs.rm(at, { force: true }).then(
          () => placedThisRun.delete(at),
          () => undefined,
        );
      }
      asideAt.get(item)?.delete(at);
    }
  };
  /** Counts a scene's files among those set aside, each once. */
  const countAside = (scene: Item[]) => {
    for (const item of scene) {
      if (countedAside.has(item)) continue;
      countedAside.add(item);
      summary.failed.push(item.rel);
    }
  };
  /** Sets a scene's files aside together, each at its path beside the others, so it can be fixed and dropped in again
   *  whole: under Not imported, or, when one of those places is taken or in the way (another zip's scene with the same
   *  paths, a file where a folder goes), in a new folder of its own. Each is linked there where the disk allows it (the
   *  same file, so nothing written to the original before it goes is lost), else copied; never over a file: one
   *  there, or put there meanwhile, stays, what was placed of the scene is taken back, and it tries the next folder. A
   *  file already aside where this scene needs it, still as it was placed or with the same bytes, isn't placed again.
   *  The originals stay for the caller. Returns what it placed, or null, nothing of it aside, when it can't be placed. */
  const placeSceneAside = async (scene: Item[]): Promise<Placed[] | null> => {
    const named = scene.find((item) => isGltfName(item.rel)) ?? scene[0];
    for (let attempt = 0; attempt < 5; attempt++) {
      const made: Placed[] = [];
      try {
        const base = attempt === 0 ? asideRoot : await freshFolder(path.join(asideRoot, path.parse(named.rel).name));
        for (const item of scene) {
          const to = path.join(base, item.rel);
          const copied = asideAt.get(item)?.get(to);
          if (copied) {
            // Set aside here for another scene: still that file, it serves this one too. Gone (moved away since), it's
            // placed again; another file there is a place taken.
            const there = await fs.lstat(to, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
              if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
              throw err;
            });
            if (there) {
              if (sameCopy(there, copied)) continue;
              throw Object.assign(new Error(`${to} is no longer the file set aside`), { code: "EEXIST" });
            }
          }
          await fs.mkdir(path.dirname(to), { recursive: true });
          let stat: fsSync.BigIntStats;
          try {
            // What it is, to take back only it and for a later scene to tell it by. One gone before it's looked at
            // isn't placed: the scene isn't aside, and its sources stay.
            stat = await placeFile(item.path, to);
          } catch (err) {
            // A file already there with its bytes serves (set aside by an earlier run that kept its zip, or the same
            // file dropped again), so a scene is never set aside twice; it isn't this run's to take back. One this run
            // set aside for another scene doesn't: a rollback may take it back.
            if (isPlaceTaken(err) && !placedThisRun.has(to) && (await withBytesOf(to, item.path))) continue;
            throw err;
          }
          made.push({ item, at: to, copy: { ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs } });
        }
      } catch (err) {
        await takeBack(made);
        if (isPlaceTaken(err)) continue;
        console.error("Consume folder: couldn't set aside", named.rel, err);
        return null;
      }
      for (const { item, at, copy } of made) {
        asideAt.set(item, (asideAt.get(item) ?? new Map<string, Copy>()).set(at, copy));
        placedThisRun.add(at);
      }
      return made;
    }
    console.error("Consume folder: no place to set aside", named.rel);
    return null;
  };

  const items: Item[] = [];
  const zips: FoundFile[] = [];
  for (const file of files) {
    if (extOf(file.abs) !== ".zip") {
      items.push({
        rel: file.rel,
        path: file.abs,
        size: file.size,
        source: await fileSource(file),
      });
      continue;
    }
    try {
      items.push(...(await expandZip(file)));
      zips.push(file);
    } catch (err) {
      console.error("Consume folder: unreadable zip", file.rel, err);
      await notImported({ rel: file.rel, path: file.abs, size: file.size, source: sourceOf(file) });
    }
  }

  // The same cap as every other way in.
  let importable: Item[] = [];
  for (const item of items) {
    if (item.size > IMPORT_MAX_BYTES) await notImported(item);
    else importable.push(item);
  }

  // Already in a model a run cut off before it removed them saved: they go now, saved nothing again, before any is
  // packed. A loose file is looked at again first, and one changed since it was read is imported instead. A folder's
  // picture saved with its model is added to that model, as the run would have.
  const saved = await savedSources(`consume:${userId}:`);
  const resumed = new Map<string, Item[]>();
  const fresh: Item[] = [];
  // Saved already, but kept until the scenes below are packed: a changed scene may still need an unchanged buffer.
  const alreadyIn: Item[] = [];
  for (const item of importable) {
    const pictureOf = saved.get(`picture:${item.source}`);
    const modelOf = saved.get(item.source);
    if (!modelOf && !pictureOf) {
      fresh.push(item);
      continue;
    }
    // A zip's entry is this run's own copy.
    const now = item.own ? item.source : await currentSource(item);
    if (now !== item.source) {
      // Changed since it was read: imported as what it is now, under a key of its own.
      if (!now) continue;
      item.source = now;
      fresh.push(item);
    } else if (pictureOf) {
      resumed.set(pictureOf, [...(resumed.get(pictureOf) ?? []), item]);
    } else {
      alreadyIn.push(item);
    }
  }
  importable = fresh;

  // A .gltf goes in as one .glb holding it and the files it points at, so its textures don't become models of their
  // own and a texture folder isn't split from the scene that uses it.
  // Taken before any is packed, so scenes sharing a .bin or a texture each get it.
  const loose = [...importable, ...alreadyIn].filter((item) => !isGltfName(item.rel));
  const packable = (item: Item) => ({ name: item.rel, path: item.path, item });
  // A scene packs with the files that came as it did: a zip's from that zip, a found one's from the folder, as two zips
  // can hold the same paths.
  const sameOrigin = (a: Item, b: Item) => (a.own?.archive ?? null) === (b.own?.archive ?? null);
  const unpacked: Item[][] = [];
  for (const gltf of importable.filter((item) => isGltfName(item.rel))) {
    const near = loose.filter((item) => sameOrigin(item, gltf));
    try {
      const candidates = [gltf, ...near];
      const { files: left, packed } = await packGltfFiles(
        candidates.map(packable),
        tempPathIn(await bootStaging()),
        (_, glbPath, glbName) => ({
          name: glbName,
          path: glbPath,
          item: { rel: glbName, path: glbPath, size: 0, source: "", own: {} },
        }),
      );
      const glb = left.find((file) => !candidates.includes(file.item))!.item;
      glb.size = (await fs.stat(glb.path)).size;
      const used = new Set(packed.map((file) => file.item));
      glb.source = [...used]
        .map((file) => file.source)
        .toSorted()
        .join("+");
      importable = importable.flatMap((item) => (item === gltf ? [glb] : used.has(item) ? [] : [item]));
      packedFrom.set(glb, [...used]);
    } catch (err) {
      console.error("Consume folder: couldn't pack", gltf.rel, err);
      const referenced = await gltfReferencedFiles(near.map(packable), packable(gltf));
      const scene = new Set([gltf, ...referenced.map((file) => file.item)]);
      importable = importable.filter((item) => !scene.has(item));
      unpacked.push([...scene]);
    }
  }
  // A .gltf that couldn't be packed goes aside with the files it points at (placeSceneAside), rather than its textures
  // becoming models. Once every such scene is aside, its files go, save one a scene that did pack uses, which stays for
  // it. One whose scene couldn't be set aside stays for the next run, with its zip; and a zip's scenes go aside
  // together or not at all, as the next run would find the others' files in the way and set them aside again: theirs
  // are taken back, and they wait with it.
  const packedSources = new Set([...packedFrom.values()].flat());
  const placedScenes: { scene: Item[]; placed: Placed[] }[] = [];
  const waiting = new Set<string>();
  for (const scene of unpacked) {
    const placed = await placeSceneAside(scene);
    if (placed) {
      placedScenes.push({ scene, placed });
      continue;
    }
    hold(scene);
    for (const item of scene) if (item.own?.archive) waiting.add(item.own.archive);
  }
  for (const { scene, placed } of placedScenes) {
    if (scene.some((item) => item.own?.archive && waiting.has(item.own.archive))) {
      await takeBack(placed);
      hold(scene);
    } else {
      countAside(scene);
    }
  }
  const unpackedItems = new Set(unpacked.flat());
  for (const item of unpackedItems) {
    if (!heldSources.has(item) && !packedSources.has(item)) await gone(item);
  }
  // The saved files no scene used go now; one a scene used goes with that scene's sources once it's in.
  for (const item of alreadyIn) {
    if (!packedSources.has(item) && !unpackedItems.has(item)) await gone(item);
  }

  const categoryCache = new Map<string, string>();
  const categoryFor = (folders: string[]) =>
    resolveZipCategoryId(userId, null, [...folders, "_"].join("/"), categoryCache);

  /** A copy of the item for its create, which renames what it's given into place, checked against the bytes the scan
   *  read: a model's sources name what it keeps. One changed since is set aside, for a later run. */
  const checkedCopy = async (item: Item, copies: string[]): Promise<string> => {
    const copy = await tempPath();
    copies.push(copy);
    await fs.copyFile(item.path, copy);
    if (!item.own && !item.source.endsWith(`:${await sha256OfRegularFile(copy)}`)) {
      throw new Error(`${item.rel} changed while it was being imported`);
    }
    return copy;
  };

  /** What a model is saved from, for its operation to keep: each item, the files a packed scene was made of, and the
   *  pictures a folder's model is to get. */
  const sourcesOf = (made: Item[], pictures: Item[] = []) => [
    ...made.flatMap((item) => [item.source, ...(packedFrom.get(item) ?? []).map((one) => one.source)]),
    ...pictures.map((picture) => `picture:${picture.source}`),
  ];

  /** What a file makes on its own (D4-A K3): a plate, a model with no plates (a script or CAD file), or nothing. */
  const standsAs = (item: Item) => standAloneOf(kindOfStored(path.basename(item.rel)));

  const importEach = async (item: Item) => {
    // A zip inside a zip stays a plate until the server plans how archives become models.
    const zip = extOf(item.rel) === ".zip";
    // A picture or document on its own makes no model (D4-B): it's set aside.
    if (!zip && !standsAs(item)) return notImported(item);
    const copies: string[] = [];
    const key = modelKey(userId, [item]);
    const counted = (printId: string) => {
      summary.models += 1;
      summary.files += 1;
      summary.printIds.push(printId);
    };
    try {
      const filename = normalizeFileName(path.basename(item.rel));
      const file = { filename, mime: guessMimeFromPath(filename), tempFilePath: await checkedCopy(item, copies) };
      // A script or CAD file is a model with no plates, standing on it.
      const p0 = standsAs(item) === "p0";
      const { print } = await createPrint(
        userId,
        {
          categoryId: await categoryFor(foldersOf(item.rel)),
          categorySource: "MANUAL",
        },
        path.parse(filename).name,
        p0 ? [] : [file],
        { clientKey: key, sources: sourcesOf([item]), files: p0 ? [file] : [] },
      );
      await gone(item);
      counted(print.id);
    } catch (err) {
      // An error after the commit, or one whose outcome isn't known yet, isn't a file to set aside.
      const outcome = await createOutcome(key);
      if (typeof outcome === "object") {
        await gone(item);
        counted(outcome.saved);
      } else if (outcome === "unsettled") {
        console.warn("Consume folder: left", item.rel, "for the next run: its save hasn't settled", err);
        hold([item]);
      } else {
        console.error("Consume folder: import failed for", item.rel, err);
        await notImported(item);
      }
    } finally {
      for (const copy of copies) await fs.rm(copy, { force: true }).catch(() => undefined);
    }
  };

  /** One model from a folder: its 3D files the plates, or with none its laser and sliced files, or with neither none
   *  (it stands on its scripts and CAD files, D4-A K3); its other files saved with them in the one create (the first
   *  sliced file its prepared print, D4-J), and its pictures added after. */
  const importFolder = async (folders: string[], group: Item[]) => {
    const sorted = group.toSorted(byName);
    const renderable = sorted.filter((i) => RENDERABLE_MODEL_EXTS.has(extOf(i.rel)));
    const plates = renderable.length ? renderable : sorted.filter((i) => standsAs(i) === "plate");
    const pictures = sorted.filter(
      (i) => !plates.includes(i) && PREVIEW_IMAGE_EXTS.has(extOf(i.rel)) && i.size <= PREVIEW_IMAGE_MAX_BYTES,
    );
    const others = sorted.filter((i) => !plates.includes(i) && !pictures.includes(i));
    const name = folders[folders.length - 1];
    let printId: string;
    let firstPlateId: string | undefined;
    const copies: string[] = [];
    const key = modelKey(userId, [...plates, ...others]);
    try {
      const inputs: NewPlateInput[] = [];
      for (const item of plates) {
        const filename = normalizeFileName(path.basename(item.rel));
        inputs.push({
          filename,
          mime: guessMimeFromPath(filename),
          tempFilePath: await checkedCopy(item, copies),
          folder: folderInModel(item.rel, { root: folders.join("/") }),
        });
      }
      const kept = [];
      for (const item of others) {
        const filename = path.basename(item.rel);
        // A file of a folder inside the model's, which joined it, keeps that folder.
        const folder = folderInModel(item.rel, { root: folders.join("/") });
        kept.push({
          tempFilePath: await checkedCopy(item, copies),
          filename,
          mime: guessMimeFromPath(filename),
          folder,
        });
      }
      const { print, plates: created } = await createPrint(
        userId,
        {
          title: name,
          categoryId: await categoryFor(folders.slice(0, -1)),
          categorySource: "MANUAL",
        },
        name,
        inputs,
        {
          files: kept,
          clientKey: key,
          sources: sourcesOf([...plates, ...others], pictures),
        },
      );
      printId = print.id;
      firstPlateId = created[0]?.id;
      for (const item of [...plates, ...others]) await gone(item);
    } catch (err) {
      // An error after the commit, or one whose outcome isn't known yet, isn't a folder to set aside.
      const outcome = await createOutcome(key);
      if (outcome === "unsettled") {
        console.warn("Consume folder: left", folders.join("/"), "for the next run: its save hasn't settled", err);
        hold(group);
        return;
      }
      if (outcome === "none") {
        console.error("Consume folder: import failed for", folders.join("/"), err);
        for (const item of group) await notImported(item);
        return;
      }
      printId = outcome.saved;
      const first = await prisma.plate.findFirst({
        where: { printId },
        orderBy: { position: "asc" },
        select: { id: true },
      });
      firstPlateId = first?.id;
      for (const item of [...plates, ...others]) await gone(item);
    } finally {
      for (const copy of copies) await fs.rm(copy, { force: true }).catch(() => undefined);
    }
    summary.models += 1;
    summary.files += plates.length + others.length;
    summary.printIds.push(printId);
    await addPictures(printId, firstPlateId, pictures, folders.join("/"));
  };

  /** A folder's pictures added to its model, the first taking over from renders; one it can't show kept as a file, in
   *  its folder under the model's `root` (at the model's top when a run cut off left the root unknown). */
  const addPictures = async (printId: string, firstPlateId: string | undefined, pictures: Item[], root?: string) => {
    let preferred = false;
    for (const item of pictures) {
      try {
        const buffer = await fs.readFile(item.path);
        if (await addPreviewImage(printId, buffer, { keepExif: true })) {
          if (!preferred) {
            preferred = true;
            await preferImageOverRenders(printId, firstPlateId, buffer, true);
          }
        } else {
          // Not one it can show: kept beside the model as a file, as before. saveFileFromTemp moves what it's given.
          const copy = await tempPath();
          await fs.copyFile(item.path, copy);
          try {
            const filename = path.basename(item.rel);
            await saveFileFromTemp(userId, printId, copy, filename, guessMimeFromPath(filename), {
              folder: root === undefined ? null : folderInModel(item.rel, { root }),
            });
          } finally {
            await fs.rm(copy, { force: true });
          }
        }
        await gone(item);
        summary.files += 1;
      } catch (err) {
        console.error("Consume folder: couldn't add", item.rel, err);
        await notImported(item);
      }
    }
  };

  if (mode === "folder") {
    // A folder with a file that stands on its own is a model, the folders inside it with none joining it (intake/plan.ts);
    // the files at the top, and those under no such folder, are each tried alone.
    const plan = planIntake(
      importable.map((item) => item.rel),
      "folder",
    );
    // Every item at a path: two zips can each bring one there.
    const byRel = new Map<string, Item[]>();
    for (const item of importable) byRel.set(item.rel, [...(byRel.get(item.rel) ?? []), item]);
    const planned = new Set(plan.models.flatMap((model) => model.files));
    for (const model of plan.models) {
      const group = model.files.flatMap((rel) => byRel.get(rel) ?? []);
      if (model.root) await importFolder(model.root.split("/"), group);
      else for (const item of group) await importEach(item);
    }
    for (const item of importable) if (!planned.has(item.rel)) await importEach(item);
  } else {
    for (const item of importable) await importEach(item);
  }

  // A folder's pictures a run cut off before it added them, to the model saved with them.
  for (const [printId, pictures] of resumed) {
    const first = await prisma.plate.findFirst({
      where: { printId },
      orderBy: { position: "asc" },
      select: { id: true },
    });
    await addPictures(printId, first?.id, pictures.toSorted(byName));
  }

  // What's left here went in: the .glbs that didn't were set aside with their files.
  for (const sources of packedFrom.values()) {
    for (const source of sources) if (!heldSources.has(source)) await gone(source);
  }
  // A zip goes only while it's still the one that was read: one written over it since is kept for the next run.
  for (const zip of zips) {
    if (held.has(zip.abs)) continue;
    if (!(await removeAsFound(dir, zip.abs, zip.rel, (now) => now === sourceOf(zip)))) summary.kept += 1;
  }
  // One left behind is collected at the next start, so it doesn't fail the run.
  for (const one of heldSources) {
    if (!one.own) continue;
    await fs
      .rm(one.path, { force: true })
      .catch((err) => console.warn("Consume folder: couldn't remove", one.path, err));
  }
  await removeEmptyFolders(dir, files);

  if (summary.models || summary.failed.length) {
    await createNotification(userId, consumeNotification(summary)).catch((err) =>
      console.error("Consume folder: notification failed", err),
    );
  }
  return summary;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function consumeNotification({ models, files, failed, printIds }: ConsumeSummary) {
  const bodyParts = [`${plural(files, "file")} moved into the library.`];
  if (failed.length) {
    bodyParts.push(
      `${plural(failed.length, "file")} couldn't be imported and ${failed.length === 1 ? "was" : "were"} moved to "${NOT_IMPORTED_DIR}" in the consume folder.`,
    );
  }
  return {
    type: "consume" as const,
    title: `Imported ${plural(models, "model")} from the consume folder`,
    body: bodyParts.join(" "),
    internalPath: models === 1 ? `/models/${printIds[0]}` : "/models",
  };
}

/** Only folders this batch emptied, so a folder being copied in right now isn't touched. */
async function removeEmptyFolders(root: string, files: FoundFile[]) {
  const dirs = new Set<string>();
  for (const file of files) {
    for (let dir = path.dirname(file.abs); dir.startsWith(root + path.sep); dir = path.dirname(dir)) dirs.add(dir);
  }
  // Deepest first, so a parent is checked after its children are gone.
  for (const dir of [...dirs].toSorted((a, b) => b.length - a.length)) {
    try {
      const left = (await fs.readdir(dir)).filter((name) => !isJunk(name));
      if (left.length) continue;
      await fs.rm(dir, { recursive: true, force: true });
    } catch {}
  }
}

let timer: NodeJS.Timeout | null = null;

/**
 * Polls rather than watching for events: those don't reliably cross Docker bind mounts or network
 * shares. A batch is taken once two polls in a row see the same files, so a copy still in progress
 * isn't picked up half-written.
 */
const RETRY_MIN_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

export function startConsumeWatcher(dir = CONSUME_DIR): void {
  if (timer) return;
  console.log(
    consumeAvailable(dir) ? `Watching consume folder ${dir}` : `No consume folder at ${dir}; not watching it`,
  );
  let running = false;
  let previous: string | null = null;
  // What a batch left behind (e.g. a file that couldn't even be set aside), so it isn't redone.
  let leftover: string | null = null;
  let retryAt = Infinity;
  let retryAfter = RETRY_MIN_MS;
  // What a stop left aside, back where it was before the first look.
  if (consumeAvailable(dir)) {
    void putBackAside(dir).catch((err) => console.warn("Consume folder: couldn't put back what a stop left", err));
  }
  timer = setInterval(async () => {
    if (running || !consumeAvailable(dir)) return;
    running = true;
    try {
      const current = signature(await walk(dir));
      if (!current || current !== previous || (current === leftover && Date.now() < retryAt)) {
        previous = current;
        return;
      }
      const summary = await consumeFolder(dir);
      leftover = previous = signature(await walk(dir));
      // Files kept for a later run are looked at again after a while, longer each time they're still kept.
      if (summary?.kept) {
        retryAt = Date.now() + retryAfter;
        retryAfter = Math.min(retryAfter * 2, RETRY_MAX_MS);
      } else {
        retryAt = Infinity;
        retryAfter = RETRY_MIN_MS;
      }
    } catch (err) {
      console.error("Consume folder: scan failed", err);
    } finally {
      running = false;
    }
  }, POLL_MS);
  timer.unref();
}
