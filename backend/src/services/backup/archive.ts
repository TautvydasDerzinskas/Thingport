import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { createLogger } from "../../logger";
import { startDetached } from "../../modelFiles/lane";
import { syncEntry } from "../../modelFiles/storageFs";
import { HttpError } from "../../utils/fileUtils";
import { TarFormatError, walkTarStream } from "../../utils/tarReader";
import { beginBackup } from "./busy";
import { asBackupError, BackupError } from "./errors";
import { canHold, sha256Of } from "./restoreFiles";
import { openStore } from "./runs";
import { type BackupManifest, type BackupStore, freeBytes, parseManifest, SPARE_BYTES } from "./store";

// A downloaded backup brought back: the browser sends the file in parts, as one of a whole library is far past what an
// upload may be, and each part is read into the backup folder as it comes, so the file itself is never kept. Once it's
// all there and every file is what the manifest says, it's a backup like any other, to restore or delete.

const log = createLogger("backup-upload");

/** The most one part may carry: under what a proxy in front lets through. */
export const PART_MAX_BYTES = 8 * 1024 * 1024;
const MANIFEST_MAX_BYTES = 512 * 1024 * 1024;
/** How long the browser may leave it without a part. */
export const uploadLimits = { idleMs: 5 * 60_000 };

type Upload = {
  id: string;
  size: number;
  received: number;
  sink: PassThrough;
  /** A part being taken: they come one after the other. */
  taking: boolean;
  finished: Promise<{ backup: string } | { error: BackupError }>;
  idle: NodeJS.Timeout | undefined;
  touch: () => void;
};
let current: Upload | null = null;

/** Starts taking a backup file of `size` bytes. One at a time, and not beside a backup. */
export async function startUpload(size: number): Promise<{ id: string }> {
  const place = beginBackup();
  if (!place) throw new HttpError(409, "A backup is running. Try again once it's done.", "busy");
  let store: BackupStore;
  try {
    store = await openStore();
    await store.prepare();
    const free = await freeBytes(store.root);
    if (free !== null && size + SPARE_BYTES > free) {
      throw new HttpError(409, "The disk with the backups doesn't have room for this file.", "no_space");
    }
  } catch (err) {
    place.done();
    throw err;
  }
  const sink = new PassThrough({ highWaterMark: 1 << 20 });
  // Its reader's failure is told by `finished`.
  sink.on("error", () => undefined);
  place.signal.addEventListener("abort", () => sink.destroy(new Error("stopped")), { once: true });
  let settle!: (result: Awaited<Upload["finished"]>) => void;
  const finished = new Promise<Awaited<Upload["finished"]>>((resolve) => {
    settle = resolve;
  });
  const upload: Upload = {
    id: crypto.randomUUID(),
    size,
    received: 0,
    sink,
    taking: false,
    finished,
    idle: undefined,
    touch: () => {
      clearTimeout(upload.idle);
      upload.idle = setTimeout(() => sink.destroy(new Error("The upload stopped coming.")), uploadLimits.idleMs);
      upload.idle.unref();
    },
  };
  upload.touch();
  current = upload;
  startDetached("backup-upload", async () => {
    try {
      settle({ backup: await readBackup(store, sink) });
    } catch (err) {
      const error =
        err instanceof TarFormatError
          ? new BackupError("not_a_backup", err.message)
          : place.signal.aborted
            ? new BackupError("stopped", "The upload was stopped.")
            : asBackupError(err);
      if (error.code !== "stopped") log.warn("a backup file couldn't be taken", { code: error.code, error: err });
      settle({ error });
      await store.prepare().catch(() => undefined);
      await store.collect().catch(() => undefined);
    } finally {
      // Whatever part is still being taken ends too.
      sink.destroy();
      clearTimeout(upload.idle);
      place.done();
    }
  });
  return { id: upload.id };
}

function find(id: string): Upload {
  if (current?.id !== id) throw new HttpError(404, "No such upload", "upload_gone");
  return current;
}

const failure = (error: BackupError) => new HttpError(409, error.message, error.code);

/** Takes the part of the file from `offset`. What came is counted as it comes, so a part cut off by the network goes
 *  on from `received` (uploadState) rather than from its start. */
export async function takePart(id: string, offset: number, body: Readable): Promise<{ received: number }> {
  const upload = find(id);
  if (upload.taking) throw new HttpError(409, "The part before is still coming.", "part_busy");
  if (offset !== upload.received) throw new HttpError(409, "That isn't the part that comes next.", "wrong_offset");
  upload.taking = true;
  // The reader ending early, on an error, ends the wait for it to take more.
  const over = upload.finished.then((result) => {
    throw "error" in result ? failure(result.error) : new HttpError(409, "There's more than the file held.");
  });
  over.catch(() => undefined);
  let taken = 0;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      upload.touch();
      // Counted, as a request needn't say its length.
      if ((taken += chunk.length) > PART_MAX_BYTES) throw new HttpError(413, "The part is too large.");
      if (upload.received + chunk.length > upload.size) throw new HttpError(400, "There's more than the file's size.");
      if (upload.sink.destroyed) await over;
      upload.received += chunk.length;
      if (!upload.sink.write(chunk)) {
        await Promise.race([new Promise<void>((resolve) => upload.sink.once("drain", resolve)), over]);
      }
    }
    if (upload.received === upload.size) upload.sink.end();
    return { received: upload.received };
  } finally {
    upload.taking = false;
  }
}

export function uploadState(id: string): { received: number } {
  return { received: find(id).received };
}

/** Waits for the whole file to be read and checked, once every part is in, and returns the backup's id. */
export async function finishUpload(id: string): Promise<string> {
  const upload = find(id);
  if (upload.received !== upload.size) throw new HttpError(409, "The file isn't all here yet.", "wrong_offset");
  // The last part's request may have been cut off with all of it here, before it could say so.
  if (!upload.sink.writableEnded) upload.sink.end();
  const result = await upload.finished;
  if ("error" in result) throw failure(result.error);
  return result.backup;
}

export function cancelUpload(id: string): void {
  if (current?.id === id) current.sink.destroy(new Error("stopped"));
}

/** Reads a backup file into the folder. Its manifest comes first and says what each file after it must be. */
async function readBackup(store: BackupStore, stream: Readable): Promise<string> {
  const objects = await store.objects();
  let manifest: BackupManifest | null = null;
  let folder = "";
  let wanted = new Map<string, { size: number; sha256: string }>();
  let dumped = false;
  /** Objects here already that hold what they should: one damaged since is replaced by the file's. */
  const sound = new Set<string>();
  const isSound = async (sha256: string) => {
    if (!sound.has(sha256) && (await sha256Of(store.objectPath(sha256)).catch(() => null)) === sha256)
      sound.add(sha256);
    return sound.has(sha256);
  };

  await walkTarStream(stream, async (entry, body) => {
    if (entry.type === "directory") return;
    if (entry.type !== "file") throw new BackupError("not_a_backup", `${entry.name} isn't a file.`);
    if (!manifest) {
      const temp = store.tempPath();
      if (!/^thingport-backup-[^/]+\/manifest\.json$/.test(entry.name)) {
        throw new BackupError("not_a_backup", "The file isn't a Thingport backup.");
      }
      if ((await body.copyTo(temp, MANIFEST_MAX_BYTES)) === null) throw new BackupError("not_a_backup", "Too large.");
      manifest = parseManifest(await fs.readFile(temp, "utf8"));
      await fs.rm(temp, { force: true });
      if (!manifest || !canHold(manifest.files)) {
        throw new BackupError("not_a_backup", "The file's manifest can't be read.");
      }
      const { id } = manifest.info;
      if ((await store.list()).some((backup) => backup.id === id)) {
        throw new BackupError("already_here", "This backup is in the list already.");
      }
      folder = entry.name.slice(0, -"manifest.json".length);
      wanted = new Map(manifest.files.map((file) => [`storage/${file.path}`, file]));
      await fs.mkdir(store.partialPath(id), { mode: 0o700 });
      return;
    }
    const name = entry.name.startsWith(folder) ? entry.name.slice(folder.length) : "";
    const database = name === "database.dump";
    const expected = database ? manifest.database : wanted.get(name);
    if (!expected || entry.size !== expected.size) throw damaged(entry.name);
    wanted.delete(name);
    // Many files of a library are here already, from the backups before.
    if (!database && objects.get(expected.sha256) === expected.size && (await isSound(expected.sha256))) return;
    const target = database ? path.join(store.partialPath(manifest.info.id), "database.dump") : store.tempPath();
    await body.copyTo(target, expected.size);
    if ((await sha256Of(target)) !== expected.sha256) throw damaged(entry.name);
    // On the disk before the backup is listed.
    await syncEntry(target);
    if (database) dumped = true;
    else {
      await store.placeObject(target, expected.sha256);
      objects.set(expected.sha256, expected.size);
      sound.add(expected.sha256);
    }
  });

  // Assigned in the walk, which the compiler doesn't follow.
  const read = manifest as BackupManifest | null;
  if (!read) throw new BackupError("not_a_backup", "The file isn't a Thingport backup.");
  if (!dumped || wanted.size) throw new BackupError("damaged", `The file ends before its last ${wanted.size} files.`);
  // Kept until it's deleted, however it was made: clearing out old automatic ones isn't for one somebody brought.
  await store.finish({ ...read, info: { ...read.info, trigger: "manual" } });
  return read.info.id;
}

const damaged = (name: string) => new BackupError("damaged", `${name} isn't what the backup says it is.`);
