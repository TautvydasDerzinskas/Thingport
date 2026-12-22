import { createLogger } from "../../logger";
import { prisma } from "../../db";
import { startDetached } from "../../modelFiles/lane";
import { createNotification } from "../notificationService";
import { backupsClosed, holdBackup, isHeld, noteBackupChange, onHaltCopies } from "./busy";
import { asBackupError, BackupError } from "./errors";
import { restoreProgress } from "./gate";
import { type BackupPlace, changePlace, checkPlace, placeStore, readPlaces } from "./places";
import { readBackupSettings } from "./settings";
import { type BackupInfo, BackupStore, backupRoot } from "./store";

// Copies the backups of the backup folder to the places set for them, and keeps those in step: older automatic ones
// go, and ones deleted here go there too. On its own, beside backups and people's work, as it may take hours: it takes
// neither the place a backup runs in nor any model's turn, and only reads the folder. The newest backup goes first. One
// that fails or is cut off, by a stop of the server too, leaves what it sent, and the next try goes on from there.

const log = createLogger("backup-copy");

/** How long after a failure it's tried again. */
const RETRY_MS = 30 * 60_000;

export type CopyProgress = { place: string; backup: string; bytes: number; totalBytes: number };

let progress: CopyProgress | null = null;
export const copyProgress = (): CopyProgress | null => progress;

/** Whether it's at work, also before and between backups, for the page to look often. */
export const copiesActive = (): boolean => round !== null;

type Round = { stop: AbortController; ended: Promise<void> };
let round: Round | null = null;
/** The backup being copied, and how to leave only it. */
let current: { id: string; leave: AbortController; ended: Promise<void> } | null = null;
let again = false;
let paused = 0;
/** Places to try now, however lately they failed. */
const forced = new Set<string>();
/** Backups being deleted. */
const leaving = new Set<string>();

onHaltCopies(() => round?.stop.abort());

const newestFirst = (a: BackupInfo, b: BackupInfo) => b.createdAt.localeCompare(a.createdAt);

/** What a place is without: the backups to copy there, newest first, and the automatic ones past the number kept. */
export function placeWork(
  local: readonly BackupInfo[],
  there: readonly BackupInfo[],
  keep: number,
): { copy: BackupInfo[]; prune: BackupInfo[] } {
  const has = new Set(there.map(({ id }) => id));
  // Counted with the ones there, or an old one would be copied only to be deleted again.
  const automatic = [...there, ...local.filter(({ id }) => !has.has(id))]
    .filter((backup) => backup.trigger === "auto")
    .toSorted(newestFirst);
  const kept = new Set(automatic.slice(0, keep).map(({ id }) => id));
  return {
    copy: local
      .filter((backup) => !has.has(backup.id) && (backup.trigger === "manual" || kept.has(backup.id)))
      .toSorted(newestFirst),
    prune: there.filter((backup) => backup.trigger === "auto" && !kept.has(backup.id)),
  };
}

const openFolder = async () => new BackupStore((await backupRoot()).path);

/** How many automatic backups a place keeps: all while they're off, as here. A new server's setting would else delete
 *  most of what an old one's bucket has before it could be restored. */
async function keptThere(): Promise<number> {
  const { schedule, keep } = await readBackupSettings();
  return schedule === "off" ? Number.POSITIVE_INFINITY : keep;
}

const isDue = (place: BackupPlace, now: number) =>
  forced.has(place.id) || (!place.stopped && (!place.error || Date.parse(place.error.at) + RETRY_MS <= now));

/** The places with something to do now. */
async function duePlaces(done: ReadonlySet<string>): Promise<BackupPlace[]> {
  const places = await readPlaces();
  if (!places.length) return [];
  const [local, keep] = await Promise.all([openFolder().then((store) => store.list()), keptThere()]);
  const due = places.filter((place) => {
    if (done.has(place.id) || !isDue(place, Date.now())) return false;
    if (place.removing.length) return true;
    if (!place.enabled) return false;
    // Whether it works again, also when the backup it failed at is gone since.
    if (place.error) return true;
    // Sent for nothing, or left by a deletion cut off.
    if (place.unsettled && !place.seeding) return true;
    const { copy, prune } = placeWork(local, place.backups, keep);
    return copy.length > 0 || prune.some(({ id }) => !isHeld(id));
  });
  // Asked for with nothing to do: not to be remembered, or it would be tried again as soon as it next failed.
  for (const place of places) if (!due.includes(place)) forced.delete(place.id);
  return due;
}

/** Copies what's to be copied, unless it's being done, and returns at once. */
export function startCopies(): void {
  if (round) {
    again = true;
    return;
  }
  if (paused || backupsClosed() || restoreProgress()) return;
  const stop = new AbortController();
  let settle!: () => void;
  round = { stop, ended: new Promise<void>((resolve) => (settle = resolve)) };
  startDetached("backup copies", async () => {
    try {
      let done = new Set<string>();
      do {
        if (again) done = new Set();
        again = false;
        for (const place of await duePlaces(done)) {
          if (stop.signal.aborted) return;
          done.add(place.id);
          forced.delete(place.id);
          await copyTo(place, stop.signal);
        }
      } while (again && !stop.signal.aborted);
    } finally {
      round = null;
      progress = null;
      settle();
      // Asked for as the last round ended.
      if (again && !stop.signal.aborted) startCopies();
      again = false;
    }
  });
}

/** Tries now: every place, or one, also where it failed or was stopped. */
export async function copyNow(placeId?: string): Promise<void> {
  for (const place of await readPlaces()) {
    if (placeId ? place.id !== placeId : !place.enabled) continue;
    forced.add(place.id);
    if (place.stopped) await changePlace(place.id, () => ({ stopped: false }));
  }
  startCopies();
}

/** Stops the copying until the next backup is made. */
export async function cancelCopies(): Promise<boolean> {
  if (!progress) return false;
  const { place } = progress;
  await changePlace(place, () => ({ stopped: true }));
  const resume = await pauseCopies();
  // Asked for by a backup made while this one was copied.
  forced.delete(place);
  resume();
  noteBackupChange();
  return true;
}

/** Cuts the copying off and keeps it from starting until the returned call, which starts it again. */
export async function pauseCopies(): Promise<() => void> {
  paused += 1;
  round?.stop.abort();
  await round?.ended;
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    paused -= 1;
    startCopies();
  };
}

/** Leaves a backup that's being deleted, if it's the one being copied, until the returned call. */
export async function leaveCopy(id: string): Promise<() => void> {
  leaving.add(id);
  if (current?.id === id) {
    current.leave.abort();
    await current.ended;
  }
  return () => void leaving.delete(id);
}

/** Has a backup deleted from every place that has it, or may: an unsettled one can have got it with the answer lost.
 *  Returns whether there's such a backup, `here` when this server has it. */
export async function removeFromPlaces(id: string, here: boolean): Promise<boolean> {
  const places = await readPlaces();
  const has = (place: BackupPlace) => place.backups.some((backup) => backup.id === id);
  if (!here && !places.some(has)) return false;
  for (const place of places.filter((one) => has(one) || one.unsettled)) {
    await changePlace(place.id, ({ removing, backups }) => ({
      removing: [...new Set([...removing, id])],
      backups: backups.filter((backup) => backup.id !== id),
    }));
    forced.add(place.id);
  }
  return true;
}

async function copyTo(place: BackupPlace, signal: AbortSignal): Promise<void> {
  try {
    await settlePlace(place, signal);
    if (place.error) await changePlace(place.id, () => ({ error: null }));
  } catch (err) {
    // Stopped: what's left is due as before.
    if (signal.aborted) return;
    await notePlaceFailure(place, err);
  } finally {
    progress = null;
    noteBackupChange();
  }
}

/** Keeps why a place failed, for the page and the next try. */
export async function notePlaceFailure(place: BackupPlace, err: unknown): Promise<void> {
  const error = asBackupError(err);
  log.warn("backups couldn't be copied to a place", { place: place.id, code: error.code, error: err });
  await changePlace(place.id, () => ({
    error: { code: error.code, message: error.message, at: new Date().toISOString() },
  }));
  // Once, not at each try.
  if (!place.error) await tellAdmins();
}

async function tellAdmins(): Promise<void> {
  for (const { id } of await prisma.user.findMany({ where: { role: "ADMIN" }, select: { id: true } })) {
    await createNotification(id, {
      type: "general",
      title: "A backup couldn't be copied",
      message: { key: "backupCopyFailed" },
      body: null,
      internalPath: "/admin-backups",
    }).catch((err: unknown) => log.warn("couldn't tell an admin about a copy", { error: err }));
  }
}

async function settlePlace(place: BackupPlace, signal: AbortSignal): Promise<void> {
  const folder = await openFolder();
  const store = placeStore(place);
  const check = () => checkPlace(place, store.place, signal);
  await check();
  await store.place.tidy(signal).catch((err: unknown) => {
    // Not every service can, and it's only tidying.
    signal.throwIfAborted();
    log.debug("couldn't clear unfinished uploads", { place: place.id, error: err });
  });

  const saved = await readPlaces().then((places) => places.find(({ id }) => id === place.id));
  if (!saved) return;
  let there = await store.list(saved.backups, signal);
  const save = () =>
    changePlace(place.id, ({ removing }) => ({ backups: there.filter(({ id }) => !removing.includes(id)) }));
  const drop = async (ids: readonly string[]) => {
    for (const id of ids) {
      if (isHeld(id)) continue;
      await changePlace(place.id, () => ({ unsettled: true }));
      await store.removeSet(id, signal);
      there = there.filter((backup) => backup.id !== id);
      await changePlace(place.id, ({ removing }) => ({ removing: removing.filter((one) => one !== id) }));
    }
  };
  let collect = saved.unsettled || saved.removing.length > 0;
  await drop(saved.removing);
  await save();

  const { keepHere } = await readBackupSettings();
  const index = await store.index(signal);
  let failure: unknown = null;
  if (saved.enabled) {
    const { copy } = placeWork(await folder.list(), there, await keptThere());
    if (copy.length) await changePlace(place.id, () => ({ unsettled: true }));
    for (const info of copy) {
      signal.throwIfAborted();
      if (leaving.has(info.id)) continue;
      const leave = new AbortController();
      let settle!: () => void;
      current = { id: info.id, leave, ended: new Promise<void>((resolve) => (settle = resolve)) };
      const release = holdBackup(info.id);
      try {
        const manifest = await folder.manifest(info.id);
        // Deleted since they were listed.
        if (!manifest) continue;
        const both = AbortSignal.any([signal, leave.signal]);
        const missing = store.missing(index, manifest.files);
        progress = {
          place: place.id,
          backup: info.id,
          bytes: 0,
          totalBytes: missing.reduce((sum, file) => sum + file.size, manifest.database.size),
        };
        const each = (size: number) => {
          if (progress) progress.bytes += size;
        };
        noteBackupChange();
        // Most damage shows in the sizes: found before hours of sending the rest of it.
        const here = missing.length ? await folder.objects() : new Map<string, number>();
        const lost = missing.find((file) => here.get(file.sha256) !== file.size);
        if (lost) throw new BackupError("damaged", `${lost.sha256} is missing or damaged in the backup.`);
        await store.sendFiles(index, missing, (sha256) => folder.objectPath(sha256), both, each);
        // Another instance may have taken the folder over meanwhile, and cleared what no backup of its own names.
        await check();
        await store.sendSet(manifest, folder.dumpPath(info.id), both, each);
        there = [info, ...there].toSorted(newestFirst);
        await save();
        log.info("backup copied", { id: info.id, place: place.id, bytes: progress.totalBytes });
      } catch (err) {
        signal.throwIfAborted();
        if (leave.signal.aborted) {
          collect = true;
          continue;
        }
        // A damaged one keeps none of the others from being copied; any other failure would be theirs too.
        if (asBackupError(err).code !== "damaged") throw err;
        failure ??= err;
      } finally {
        progress = null;
        release();
        current = null;
        settle();
        noteBackupChange();
      }
    }
    // Read again: copying may have taken hours, and an admin may have had more kept since.
    const { prune } = placeWork([], there, await keptThere());
    if (prune.length) collect = true;
    await drop(prune.map(({ id }) => id));
    await save();
  }
  // Not after a failure: what was sent would go, only to be sent again at the next try.
  if (failure) throw failure;
  if (collect && saved.seeding && saved.enabled && !keepHere) return;
  if (collect) {
    await check();
    await store.collect(index, (id) => folder.manifest(id), signal);
  }
  await changePlace(place.id, () => ({ unsettled: false, seeding: false }));
}
