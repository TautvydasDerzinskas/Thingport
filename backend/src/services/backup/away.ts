import path from "node:path";
import { STORAGE } from "../../config";
import { createLogger } from "../../logger";
import { beginBackup, isHeld } from "./busy";
import { notePlaceFailure, pauseCopies } from "./copies";
import { type BackupPlace, changePlace, checkPlace, placeStore, readPlaces } from "./places";
import type { PlaceIndex, PlaceStore } from "./placeStore";
import { readBackupSettings } from "./settings";
import { findFiles, KnownFiles, readFileFacts, unfiledRuns } from "./snapshot";
import { type BackupFile, type BackupManifest, BackupStore, backupRoot } from "./store";

// Backups for a server that keeps none (settings' keepHere), as there may be no room for a second library on it. The
// files a place hasn't got are sent there straight from storage first. The backup that's then made as ever finds them
// known, so it copies only what changed meanwhile; that and the database are sent, and nothing of it stays here. It's
// a backup once a place has all of it. A place that fails goes without it, and only when all do does the backup fail.

const log = createLogger("backup-away");

export type AwayProgress = (bytes: number, totalBytes: number) => void;

type Target = { place: BackupPlace; store: PlaceStore; index: PlaceIndex };

/** The places backups go to instead of staying here; empty when they stay. */
export async function awayPlaces(): Promise<BackupPlace[]> {
  if ((await readBackupSettings()).keepHere) return [];
  return (await readPlaces()).filter((place) => place.enabled);
}

export class AwayRun {
  /** What's known of storage's files, and the objects every place has, for the backup to copy the rest. */
  known = new KnownFiles([], new Map());
  objects = new Map<string, number>();
  /** Bytes sent straight from storage. */
  addedBytes = 0;
  private resume: (() => void) | null = null;

  private constructor(
    private targets: Target[],
    private readonly signal: AbortSignal,
    private readonly progress: AwayProgress,
  ) {}

  /** Sends storage's files to `places`. Copying to them waits until `end`: it would clear what no backup names yet. */
  static async start(
    places: readonly BackupPlace[],
    root: string,
    signal: AbortSignal,
    progress: AwayProgress,
  ): Promise<AwayRun> {
    const run = new AwayRun([], signal, progress);
    run.resume = await pauseCopies();
    try {
      await run.each(
        places.map((place) => ({ place, store: placeStore(place) })),
        async ({ place, store }) => {
          await checkPlace(place, store.place, signal);
          run.targets.push({ place, store, index: await store.index(signal) });
        },
      );
      const files = await run.look(root);
      const pathOf = new Map(files.map((file) => [file.sha256, path.join(STORAGE, file.path)]));
      await run.each([...run.targets], async (target) => {
        await changePlace(target.place.id, () => ({ seeding: true }));
        const bytes = await run.send(target, files, (sha256) => pathOf.get(sha256)!, true);
        // The place that lacked most says what's new.
        run.addedBytes = Math.max(run.addedBytes, bytes);
      });
      for (const { sha256, size } of files) {
        if (run.targets.every(({ store, index }) => store.has(index, { sha256, size }))) run.objects.set(sha256, size);
      }
      run.known = new KnownFiles(files, run.objects);
      return run;
    } catch (err) {
      run.end();
      throw err;
    }
  }

  /** Does `work` for each place, one after the other. One it fails for is left out; throws once none is left. */
  private async each<T extends { place: BackupPlace }>(all: readonly T[], work: (one: T) => Promise<void>) {
    let failure: unknown = null;
    let worked = 0;
    for (const one of all) {
      try {
        await work(one);
        worked += 1;
      } catch (err) {
        this.signal.throwIfAborted();
        failure ??= err;
        this.targets = this.targets.filter(({ place }) => place.id !== one.place.id);
        await notePlaceFailure(one.place, err);
      }
    }
    if (!worked) throw failure;
  }

  /** Storage's files with their SHA-256: read only where the last backup in a place doesn't know them. */
  private async look(root: string): Promise<BackupFile[]> {
    const before: BackupFile[] = [];
    for (const { place, store } of this.targets) {
      const last = place.backups[0];
      const manifest = last && (await store.manifest(last.id, this.signal).catch(() => null));
      this.signal.throwIfAborted();
      if (manifest) before.push(...manifest.files);
    }
    const seen = new KnownFiles(before, new Map(before.map(({ sha256, size }) => [sha256, size])));
    const found = await findFiles(root, this.signal, await unfiledRuns());
    const files: BackupFile[] = [];
    for (const file of found.files) {
      const sha256 = seen.sha256(file);
      const facts = sha256 ? { ...file, sha256 } : await readFileFacts(file, this.signal);
      if (facts) files.push(facts);
    }
    return files;
  }

  private async send(
    { place, store, index }: Target,
    files: readonly BackupFile[],
    pathOf: (sha256: string) => string,
    loose: boolean,
  ): Promise<number> {
    const missing = store.missing(index, files);
    if (!missing.length) return 0;
    await changePlace(place.id, () => ({ unsettled: true }));
    const total = missing.reduce((sum, { size }) => sum + size, 0);
    let sent = 0;
    this.progress(0, total);
    await store.sendFiles(index, missing, pathOf, this.signal, (size) => this.progress((sent += size), total), loose);
    return total;
  }

  /** Sends the backup made: what `folder` holds of it, and its dump. */
  async finish(manifest: BackupManifest, folder: BackupStore, dump: string): Promise<void> {
    await this.each([...this.targets], async (target) => {
      const { place, store } = target;
      await this.send(target, manifest.files, (sha256) => folder.objectPath(sha256), false);
      // Turned off, disconnected or taken over while the files were sent.
      if (!(await readPlaces()).some(({ id, enabled }) => id === place.id && enabled)) {
        throw new Error("The place was turned off meanwhile.");
      }
      await checkPlace(place, store.place, this.signal);
      let sent = 0;
      const { size } = manifest.database;
      this.progress(0, size);
      await store.sendSet(manifest, dump, this.signal, (more) => this.progress((sent += more), size));
      await changePlace(place.id, ({ backups }) => ({
        backups: [manifest.info, ...backups],
        error: null,
        seeding: false,
      }));
      log.info("backup sent to a place", { id: manifest.info.id, place: place.id });
    });
  }

  /** Lets copying go on, which also clears what was sent for nothing, once a backup is there. */
  end(): void {
    this.resume?.();
    this.resume = null;
  }
}

const LOOK_MS = 60_000;

/** The ids of the backups in a place, asked now: one deleted there by hand is still in what's remembered of it, so
 *  that's put right too, and it's copied again. */
async function idsThere(place: BackupPlace): Promise<Set<string>> {
  const found = await placeStore(place).list(place.backups, AbortSignal.timeout(LOOK_MS));
  const ids = new Set(found.map(({ id }) => id));
  const lost = new Set(place.backups.map(({ id }) => id).filter((id) => !ids.has(id)));
  if (lost.size) {
    await changePlace(place.id, ({ backups }) => ({ backups: backups.filter(({ id }) => !lost.has(id)) }));
  }
  return ids;
}

/** Deletes the backups here that every place they go to has, once none is to stay here. Throws, deleting none, when a
 *  place can't be asked. */
export async function clearHere(): Promise<void> {
  const places = await awayPlaces();
  if (!places.length) return;
  const store = new BackupStore((await backupRoot()).path);
  const everywhere = (id: string) => places.every(({ backups }) => backups.some((backup) => backup.id === id));
  if (!(await store.list()).some(({ id }) => everywhere(id) && !isHeld(id))) return;
  const there: Set<string>[] = [];
  for (const place of places) there.push(await idsThere(place));
  const isThere = (id: string) => there.every((ids) => ids.has(id));
  const slot = beginBackup();
  if (!slot) return;
  try {
    for (const { id } of await store.list()) if (isThere(id) && !isHeld(id)) await store.remove(id);
    await store.collect();
  } finally {
    slot.done();
  }
}
