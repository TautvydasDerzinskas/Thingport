import fs from "node:fs/promises";
import path from "node:path";
import { STORAGE } from "../../config";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { pauseTurns, startDetached } from "../../modelFiles/lane";
import { HttpError } from "../../utils/fileUtils";
import { createLog } from "../auditLog";
import { migrationBusy } from "../migrate/busy";
import { createNotification } from "../notificationService";
import { getBackendVersion } from "../versionService";
import { awayPlaces, AwayRun, clearHere } from "./away";
import { beginBackup, isHeld, stopBackup } from "./busy";
import { copyNow, leaveCopy, removeFromPlaces, startCopies } from "./copies";
import { dumpDatabase } from "./dump";
import { asBackupError, BackupError } from "./errors";
import { readBackupSettings, saveBackupError } from "./settings";
import { copyFiles, findFiles, KnownFiles, type Pass, unfiledRuns, withGone } from "./snapshot";
import {
  type BackupInfo,
  type BackupManifest,
  BackupStore,
  backupRoot,
  freeBytes,
  newBackupId,
  SPARE_BYTES,
} from "./store";

// Making a backup. The files are copied while people go on working, again and again until little is left to copy. Then
// every model is held still for a moment (pauseTurns) while the database is dumped and the last few changes copied, so
// each file the dump names is in the backup, at the path the dump gives it.

const log = createLogger("backup");

/** What may be left to copy while every model is held. */
const LAST_PASS_BYTES = 32 * 1024 * 1024;
const MAX_PASSES = 5;
const PAUSE_MS = 60_000;

/** "sending" only for a backup that isn't kept here (away.ts). */
export type BackupStep = "looking" | "sending" | "files" | "database";
export type BackupProgress = {
  step: BackupStep;
  files: number;
  totalFiles: number;
  bytes: number;
  totalBytes: number;
};

let progress: BackupProgress | null = null;
export const backupProgress = (): BackupProgress | null => progress;

export async function openStore(): Promise<BackupStore> {
  return new BackupStore((await backupRoot()).path);
}

export type BackupFolder = {
  path: string;
  mounted: boolean;
  /** On the disk storage is on, so one failing takes both. */
  same_disk: boolean;
  free_bytes: number | null;
  used_bytes: number;
};

export async function backupFolder(): Promise<BackupFolder> {
  const root = await backupRoot();
  const store = new BackupStore(root.path);
  const [here, storage, free, used] = await Promise.all([
    fs.stat(root.mounted ? root.path : STORAGE),
    fs.stat(STORAGE),
    freeBytes(root.mounted ? root.path : STORAGE),
    store.usedBytes(),
  ]);
  return {
    path: root.path,
    mounted: root.mounted,
    same_disk: here.dev === storage.dev,
    free_bytes: free,
    used_bytes: used,
  };
}

const onSending = (bytes: number, totalBytes: number): void => {
  progress = { step: "sending", files: 0, totalFiles: 0, bytes, totalBytes };
};

async function make(
  store: BackupStore,
  trigger: BackupInfo["trigger"],
  signal: AbortSignal,
  away: AwayRun | null,
): Promise<BackupInfo> {
  await store.prepare();
  const objects = away?.objects ?? new Map<string, number>();
  for (const [sha256, size] of await store.objects()) objects.set(sha256, size);
  const last = (await store.list())[0];
  const before = last ? await store.manifest(last.id) : null;
  const known = away?.known ?? new KnownFiles(before?.files ?? [], objects);
  let found = await findFiles(store.root, signal, await unfiledRuns());

  // The database's dump is written whole each time: about as big as the last one.
  const missing = found.files.reduce(
    (sum, file) => sum + (known.sha256(file) ? 0 : file.size),
    before?.database.size ?? 0,
  );
  const free = await freeBytes(store.root);
  if (free !== null && missing + SPARE_BYTES > free) {
    throw new BackupError("no_space", `The backup needs ${missing} bytes more, and the disk has ${free} free.`);
  }

  progress = {
    step: "files",
    files: 0,
    totalFiles: found.files.length,
    bytes: 0,
    totalBytes: found.files.reduce((sum, file) => sum + file.size, 0),
  };
  let added = 0;
  for (let passes = 1; ; passes++) {
    const pass = await copyFiles(store, found, known, objects, signal, (file) => {
      // Later passes go over the same files again: the first one's count stands.
      if (passes > 1 || !progress) return;
      progress.files += 1;
      progress.bytes += file.size;
    });
    added += pass.addedBytes;
    if ((passes > 1 && pass.copiedBytes <= LAST_PASS_BYTES) || passes >= MAX_PASSES) break;
    found = await findFiles(store.root, signal, await unfiledRuns());
  }

  if (progress) progress = { ...progress, step: "database" };
  const info = { id: newBackupId(), createdAt: new Date().toISOString() };
  const partial = store.partialPath(info.id);
  await fs.mkdir(partial, { mode: 0o700 });
  const release = await pauseTurns(PAUSE_MS, signal);
  if (!release) {
    signal.throwIfAborted();
    throw new BackupError("models_busy", "Models' files were being saved the whole time.");
  }
  let database: BackupManifest["database"];
  let models: number;
  let pass: Pass;
  try {
    signal.throwIfAborted();
    // Migrate brings its models outside the turns held here.
    if (migrationBusy()) throw new BackupError("migrating", "A migration is under way.");
    info.createdAt = new Date().toISOString();
    models = await prisma.print.count();
    const copyPass = async () =>
      copyFiles(store, await findFiles(store.root, signal, await unfiledRuns()), known, objects, signal);
    // Profile pictures and the like change without a model's turn. Copied before the dump and after it, whichever the
    // dump names is held.
    const first = await copyPass();
    database = await dumpDatabase(path.join(partial, "database.dump"), signal, async () => {
      const left = await freeBytes(store.root);
      return left === null || left > SPARE_BYTES;
    });
    pass = withGone(first, await copyPass());
  } finally {
    release();
  }
  added += pass.addedBytes;

  const manifest: BackupManifest = {
    info: {
      format: 1,
      ...info,
      trigger,
      version: getBackendVersion(),
      models,
      files: pass.files.length,
      bytes: pass.files.reduce((sum, file) => sum + file.size, database.size),
      addedBytes: added + (away?.addedBytes ?? 0) + database.size,
      unreadable: pass.unreadable.length,
    },
    database,
    files: pass.files,
    unreadable: pass.unreadable,
  };
  signal.throwIfAborted();
  if (away) await away.finish(manifest, store, path.join(partial, "database.dump"));
  else await store.finish(manifest);
  return manifest.info;
}

/** Deletes the oldest automatic backups past the number kept. One being downloaded waits for the next time. */
async function prune(store: BackupStore, keep: number): Promise<void> {
  const automatic = (await store.list()).filter((backup) => backup.trigger === "auto");
  for (const { id } of automatic.slice(keep)) if (!isHeld(id)) await store.remove(id);
}

function resultMessage(result: BackupInfo | BackupError) {
  if (result instanceof BackupError) return { key: "backupFailed" };
  if (result.unreadable) return { key: "backupIncomplete", values: { count: result.unreadable } };
  return { key: "backupDone", values: { count: result.models } };
}

async function tell(userIds: string[], result: BackupInfo | BackupError): Promise<void> {
  for (const userId of userIds) {
    await createNotification(userId, {
      type: "general",
      title: result instanceof BackupError ? "A backup failed" : "Backup finished",
      message: resultMessage(result),
      body: null,
      internalPath: "/admin-backups",
    }).catch((err: unknown) => log.warn("couldn't tell an admin about a backup", { error: err }));
  }
}

/** Starts a backup, and returns once it's under way. `adminId` is who asked; an automatic one has none, and tells every
 *  admin when it fails. Refused while another is running, or a migration is. `first` is done before anything else, once
 *  nothing can keep it from running. Resolves `finished` when it ends. */
export function startBackup(
  adminId: string | null,
  first: () => Promise<void> = async () => undefined,
): { finished: Promise<BackupInfo | null> } {
  if (migrationBusy()) throw new HttpError(409, "A migration is under way. Let it finish first.", "migrating");
  const place = beginBackup();
  if (!place) throw new HttpError(409, "A backup is running already.", "busy");
  progress = { step: "looking", files: 0, totalFiles: 0, bytes: 0, totalBytes: 0 };
  let settle!: (info: BackupInfo | null) => void;
  const finished = new Promise<BackupInfo | null>((resolve) => {
    settle = resolve;
  });
  startDetached("backup", async () => {
    let info: BackupInfo | null = null;
    try {
      await first();
      const store = await openStore();
      const started = Date.now();
      const places = await awayPlaces();
      let away: AwayRun | null = null;
      try {
        if (places.length) away = await AwayRun.start(places, store.root, place.signal, onSending);
        info = await make(store, adminId ? "manual" : "auto", place.signal, away);
      } finally {
        away?.end();
        // Its partial folder, and on a failure what it copied, which no backup names. All of one sent away, too.
        if (!info || away) await store.prepare().catch(() => undefined);
        else if (!adminId) await prune(store, (await readBackupSettings()).keep);
        await store.collect().catch((err: unknown) => log.warn("couldn't clear unused files", { error: err }));
      }
      log.info("backup made", { id: info.id, files: info.files, added: info.addedBytes, ms: Date.now() - started });
      await saveBackupError(null);
      await copyNow().catch((err: unknown) => log.warn("couldn't start copying a backup", { error: err }));
      if (adminId) {
        void createLog({ userId: adminId, action: "backup_created", details: { id: info.id, models: info.models } });
        await tell([adminId], info);
      }
    } catch (err) {
      const error = asBackupError(err);
      // Stopped by an admin, or by a stop of the server: nothing went wrong.
      if (error.code === "stopped") return;
      log.error("a backup failed", { code: error.code, error: err });
      await saveBackupError({ code: error.code, message: error.message, at: new Date().toISOString() });
      const admins = adminId
        ? [adminId]
        : (await prisma.user.findMany({ where: { role: "ADMIN" }, select: { id: true } })).map(({ id }) => id);
      await tell(admins, error);
    } finally {
      progress = null;
      place.done();
      if (info) await clearHere().catch((err: unknown) => log.warn("couldn't clear backups kept here", { error: err }));
      settle(info);
    }
  });
  return { finished };
}

export function cancelBackup(): void {
  if (!progress || !stopBackup()) throw new HttpError(409, "No backup is running.", "not_running");
}

/** Deletes a backup here, and has it deleted from the places it was copied to. */
export async function deleteBackup(id: string, adminId: string): Promise<void> {
  const place = beginBackup();
  if (!place) throw new HttpError(409, "A backup is running. Delete it once that's done.", "busy");
  const stay = await leaveCopy(id);
  try {
    const store = await openStore();
    if (isHeld(id)) throw new HttpError(409, "It's being downloaded. Delete it once that's done.", "in_use");
    const here = (await store.list()).some((backup) => backup.id === id);
    const there = await removeFromPlaces(id);
    if (!here && !there) throw new HttpError(404, "No such backup");
    if (here) {
      await store.remove(id);
      await store.collect();
    }
    void createLog({ userId: adminId, action: "backup_deleted", details: { id } });
  } finally {
    stay();
    startCopies();
    place.done();
  }
}
