import crypto from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { ADAPTED_3MFS, STORAGE } from "../../config";
import { isInternalPath, MIGRATE_FOLDER, RESTORE_FOLDER } from "../../modelFiles/staging";
import {
  entryState,
  isMissingError,
  listFolder,
  makeFolder,
  pruneEmptyFolders,
  removeTree,
  renameEntry,
  syncEntry,
} from "../../modelFiles/storageFs";
import { BackupError } from "./errors";
import { findFiles, type FoundFile, unfiledRuns } from "./snapshot";
import type { BackupSource } from "./source";
import { type BackupFile, type BackupManifest, freeBytes, SPARE_BYTES } from "./store";

// Puts the storage folder back as a backup has it. Every file that differs is copied next to storage first, while
// people go on working; then, with the database in place, each takes its place by a rename. What to do is written down
// before the first of them (plan.json), so a stop part-way is finished at the next start:
//
//   .restore/<id>/plan.json   the restore's marker, and each path to put or take away
//   .restore/<id>/new/<n>     the file for the plan's nth path
//   .restore/<id>/old/<n>     what was at that path, until all of it is done

const SITE = "backup.file";
const ROOT = path.join(STORAGE, RESTORE_FOLDER);

const planSchema = z.object({
  marker: z.string().min(1),
  /** `put`: whether the backup has a file there; without one, what's there goes. */
  steps: z.array(z.object({ path: z.string().min(1), put: z.boolean() })),
});
export type RestorePlan = z.infer<typeof planSchema>;

/** The run folder of Migrate's a path is in, which holds the files of models it couldn't file (unfiledRuns). */
function migrateRun(relative: string): string | null {
  const [top, run, ...rest] = relative.split("/");
  return top === MIGRATE_FOLDER && run && run !== "uploads" && rest.length ? `${top}/${run}` : null;
}

/** Whether a path a backup names is one of storage's: a backup may be a file somebody was handed. */
export function isStoragePath(relative: string): boolean {
  return (
    !relative.includes("\0") &&
    !relative.includes("\\") &&
    relative.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    (!isInternalPath(relative) || migrateRun(relative) !== null)
  );
}

/** Whether files at these paths can all be in storage at once: each a path of storage's, and none in another. */
export function canHold(files: readonly { path: string }[]): boolean {
  const paths = new Set(files.map((file) => file.path));
  return files.every(({ path: at }) => {
    if (!isStoragePath(at)) return false;
    for (let end = at.lastIndexOf("/"); end > 0; end = at.lastIndexOf("/", end - 1)) {
      if (paths.has(at.slice(0, end))) return false;
    }
    return true;
  });
}

export async function sha256Of(file: string, signal?: AbortSignal): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), hash, { signal });
  return hash.digest("hex");
}

/** Copies an object, refusing one that isn't what its name says. */
async function copyObject(source: BackupSource, file: BackupFile, to: string, signal: AbortSignal): Promise<void> {
  const hash = crypto.createHash("sha256");
  try {
    await pipeline(
      source.open(file),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(to, { mode: 0o644 }),
      { signal },
    );
  } catch (err) {
    if (isMissingError(err)) throw new BackupError("damaged", `${file.path} is missing from the backup.`);
    throw err;
  }
  if (hash.digest("hex") !== file.sha256) throw new BackupError("damaged", `${file.path} is damaged in the backup.`);
  // Its age comes back with it, as clean-ups and the storage browser go by it.
  const at = Number(BigInt(file.mtimeNs) / 1_000_000n) / 1000;
  await fs.utimes(to, at, at);
  await syncEntry(to);
}

/** Whether a path is `folder`, or in it; "." is all of storage. */
const isWithin = (at: string, folder: string) => folder === "." || at === folder || at.startsWith(`${folder}/`);

const stamp = (file: FoundFile) => `${file.size}:${file.mtimeNs}:${file.dev}:${file.ino}:${file.ctimeNs}`;

/** A restore's files, being made ready. `prepare` may be run again: it copies only what changed since. */
export class RestoreStaging {
  readonly folder: string;
  /** Files of storage found to hold what the backup has, by path, as they were when they were read. */
  private readonly same = new Map<string, string>();
  private readonly copied = new Map<string, number>();
  private steps: RestorePlan["steps"] = [];
  private next = 0;

  constructor(
    readonly id: string,
    private readonly root: string,
    private readonly source: BackupSource,
    private readonly manifest: BackupManifest,
  ) {
    this.folder = path.join(ROOT, id);
  }

  /** The restore's own folder, for what else it needs: it goes with it. */
  async makeFolder(): Promise<string> {
    await fs.mkdir(this.folder, { recursive: true, mode: 0o700 });
    return this.folder;
  }

  /** Copies what storage doesn't have. `each` is told every file's size once it's dealt with. */
  async prepare(signal: AbortSignal, each: (size: number) => void = () => undefined): Promise<void> {
    await fs.mkdir(path.join(this.folder, "new"), { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(this.folder, "old"), { recursive: true, mode: 0o700 });
    // The backup's, and the ones now here, whose models go.
    const named = this.manifest.files.flatMap((file) => migrateRun(file.path) ?? []);
    const runs = [...new Set([...named, ...(await unfiledRuns())])];
    const { files, unreadable } = await findFiles(this.root, signal, runs);
    // What the backup couldn't read either, and so has nothing of, stays as it is.
    const unknown = (at: string) => this.manifest.unreadable.some((one) => isWithin(at, one));
    const blind = unreadable.find((at) => !unknown(at) || this.manifest.files.some((file) => isWithin(file.path, at)));
    if (blind !== undefined)
      throw new BackupError("storage_unreadable", `${blind} in the storage folder can't be read.`);
    const here = new Map(files.map((file) => [file.path, file]));
    const steps: (RestorePlan["steps"][number] & { from?: number })[] = [];
    const wanted: { step: (typeof steps)[number]; file: BackupFile }[] = [];
    for (const file of this.manifest.files) {
      signal.throwIfAborted();
      const found = here.get(file.path);
      here.delete(file.path);
      if (found && (await this.holds(found, file, signal))) {
        each(file.size);
        continue;
      }
      const step: (typeof steps)[number] = { path: file.path, put: true, from: this.copied.get(file.path) };
      steps.push(step);
      if (step.from === undefined) wanted.push({ step, file });
      else each(file.size);
    }
    const bytes = wanted.reduce((sum, { file }) => sum + file.size, 0);
    const free = await freeBytes(this.folder);
    if (free !== null && bytes + SPARE_BYTES > free) {
      throw new BackupError(
        "no_space",
        `The restore needs ${bytes} bytes beside the library, and the disk has ${free} free.`,
      );
    }
    const stepOf = new Map(wanted.map(({ step, file }) => [file, step]));
    for (const file of this.source.inOrder(wanted.map((one) => one.file))) {
      const step = stepOf.get(file)!;
      const copy = this.next++;
      await copyObject(this.source, file, path.join(this.folder, "new", String(copy)), signal);
      this.copied.set(file.path, copy);
      step.from = copy;
      each(file.size);
    }
    // Added since the backup.
    for (const extra of here.keys()) if (!unknown(extra)) steps.push({ path: extra, put: false });
    this.steps = steps;
    this.sources = steps.map((step) => step.from ?? null);
  }

  private sources: (number | null)[] = [];

  private async holds(found: FoundFile, wanted: BackupFile, signal: AbortSignal): Promise<boolean> {
    if (found.size !== wanted.size) return false;
    // Untouched since the backup read it.
    if (stamp(found) === stamp(wanted)) return true;
    if (this.same.get(found.path) === stamp(found)) return true;
    const now = await sha256Of(path.join(STORAGE, found.path), signal).catch((err: NodeJS.ErrnoException) => {
      if (signal.aborted) throw err;
      // Deleted since it was listed.
      if (isMissingError(err)) return null;
      throw new BackupError("storage_unreadable", `${found.path} in the storage folder can't be read: ${err.message}`);
    });
    const same = now === wanted.sha256;
    if (same) this.same.set(found.path, stamp(found));
    return same;
  }

  /** Writes the plan down: from here the next start can finish it. */
  async commit(marker: string): Promise<RestorePlan> {
    // Named by their step, now that the steps are settled.
    const placed = path.join(this.folder, "new");
    const ready = path.join(this.folder, "ready");
    await fs.mkdir(ready, { mode: 0o700 });
    for (const [index, from] of this.sources.entries()) {
      if (from !== null) await renameEntry(path.join(placed, String(from)), path.join(ready, String(index)), SITE);
    }
    await removeTree(placed);
    await renameEntry(ready, placed, SITE);
    const plan: RestorePlan = { marker, steps: this.steps.map(({ path: at, put }) => ({ path: at, put })) };
    const temp = path.join(this.folder, "plan.tmp");
    await fs.writeFile(temp, JSON.stringify(plan), { mode: 0o600 });
    await syncEntry(temp);
    await syncEntry(placed);
    await renameEntry(temp, path.join(this.folder, "plan.json"), SITE);
    await syncEntry(this.folder);
    return plan;
  }

  async discard(): Promise<void> {
    await removeTree(this.folder);
  }
}

/** A rename, or where storage spans disks a copy beside the target and a rename there. */
async function moveFile(from: string, to: string): Promise<void> {
  try {
    await renameEntry(from, to, SITE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    const temp = `${to}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.copyFile(from, temp);
    await syncEntry(temp);
    await renameEntry(temp, to, SITE);
    await fs.rm(from, { force: true });
  }
}

/** Sets aside a folder standing where the backup has a file. The backup's plan has emptied it of files by then. */
async function moveFolder(from: string, to: string): Promise<void> {
  try {
    await renameEntry(from, to, SITE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await removeTree(from);
  }
}

/** Carries a plan out, from wherever an earlier try got to, and returns the paths it couldn't. */
export async function carryOut(folder: string, plan: RestorePlan): Promise<string[]> {
  const failed: string[] = [];
  const exists = async (at: string) => (await entryState(at, SITE)).state !== "missing";
  const order = [...plan.steps.entries()];
  // What goes first, so a folder standing where the backup has a file holds none by then.
  for (const [index, step] of [...order.filter(([, s]) => !s.put), ...order.filter(([, s]) => s.put)]) {
    if (!isStoragePath(step.path)) continue;
    const target = path.join(STORAGE, step.path);
    const fresh = path.join(folder, "new", String(index));
    const old = path.join(folder, "old", String(index));
    try {
      // Its new file is gone from here: an earlier try placed it.
      if (step.put && !(await exists(fresh))) continue;
      const now = await entryState(target, SITE);
      if (now.state === "file") {
        if (!(await exists(old))) await moveFile(target, old);
        // Copied to another disk, and stopped before it was removed here.
        else if (!step.put) await fs.rm(target, { force: true });
      }
      if (step.put) {
        const there = await fs.lstat(target).catch(() => null);
        if (there?.isDirectory()) await moveFolder(target, `${old}.folder`);
        await makeFolder(path.dirname(target));
        await moveFile(fresh, target);
      } else await pruneEmptyFolders(path.dirname(target), STORAGE);
    } catch (err) {
      console.error(`Restoring ${step.path} failed:`, err);
      failed.push(step.path);
    }
  }
  return failed;
}

/** Restores a stop left, each with its plan; one with no plan had changed nothing. */
export async function leftRestores(): Promise<{ folder: string; plan: RestorePlan | null }[]> {
  const found = [];
  for (const name of await listFolder(ROOT)) {
    const folder = path.join(ROOT, name);
    const text = await fs.readFile(path.join(folder, "plan.json"), "utf8").catch((err: unknown) => {
      if (isMissingError(err)) return null;
      throw err;
    });
    found.push({ folder, plan: text === null ? null : planSchema.parse(JSON.parse(text)) });
  }
  return found;
}

/** Drops what was replaced, and the copies made for slicers: they're of the models as they were before. */
export async function finishFiles(folder: string): Promise<void> {
  for (const name of await listFolder(ADAPTED_3MFS)) await removeTree(path.join(ADAPTED_3MFS, name));
  await removeTree(folder);
}
