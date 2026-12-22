import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { STORAGE } from "../../config";
import { isMissingError } from "../../modelFiles/storageFs";
import { BackupError } from "./errors";
import { type BackupPlace, placeStore, readPlaces } from "./places";
import { type BackupInfo, type BackupManifest, BackupStore, backupRoot, freeBytes, SPARE_BYTES } from "./store";

// Where a backup is read from, to restore or download it: the folder here when it has it, else a place that does.

export type BackupSource = {
  /** Null when it can't be read. */
  manifest: BackupManifest | null;
  /** A file's bytes, to be checked by whoever reads them. */
  open: (file: { sha256: string; size: number }) => AsyncIterable<Buffer>;
  /** `files` in the order they're quickest to read in. */
  inOrder: <T extends { sha256: string; size: number }>(files: readonly T[]) => T[];
  readDump: () => AsyncIterable<Buffer>;
  /** Whether everything it names is there, by its size. */
  whole: () => Promise<boolean>;
  /** The dump's path on this server; null for one that has to be fetched first (fetchDump). */
  dump: string | null;
};

export type Placed = BackupInfo & { onServer: boolean; places: string[] };

/** Every backup there is, newest first, with where it is. */
export async function allBackups(places?: readonly BackupPlace[]): Promise<Placed[]> {
  const store = new BackupStore((await backupRoot()).path);
  const found = new Map(
    (await store.list()).map((info) => [info.id, { ...info, onServer: true, places: [] } as Placed]),
  );
  for (const place of places ?? (await readPlaces())) {
    for (const info of place.backups) {
      const one = found.get(info.id) ?? { ...info, onServer: false, places: [] };
      one.places.push(place.id);
      found.set(info.id, one);
    }
  }
  return [...found.values()].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** Opens a backup where all of it is, else where its manifest can be read; null when it's nowhere. */
export async function openBackup(id: string, signal: AbortSignal): Promise<BackupSource | null> {
  const store = new BackupStore((await backupRoot()).path);
  const broken: BackupSource[] = [];
  let failure: unknown = null;
  if ((await store.list()).some((backup) => backup.id === id)) {
    const manifest = await store.manifest(id).catch((err: unknown) => {
      failure = err;
      return null;
    });
    const source: BackupSource = {
      manifest,
      open: (file) => createReadStream(store.objectPath(file.sha256), { highWaterMark: 1 << 20 }),
      readDump: () => createReadStream(store.dumpPath(id), { highWaterMark: 1 << 20 }),
      inOrder: (files) => [...files],
      dump: store.dumpPath(id),
      whole: async () => {
        const sizeOf = (file: string) =>
          fs.stat(file).then(
            (stat) => stat.size,
            (err: unknown) => {
              if (isMissingError(err)) return null;
              throw err;
            },
          );
        if (!manifest || (await sizeOf(store.dumpPath(id))) !== manifest.database.size) return false;
        for (const { sha256, size } of manifest.files) {
          if ((await sizeOf(store.objectPath(sha256))) !== size) return false;
        }
        return true;
      },
    };
    const whole = await source.whole().catch((err: unknown) => {
      failure ??= err;
      return false;
    });
    if (whole) return source;
    broken.push(source);
  }
  const holding = (await readPlaces()).filter((place) => place.backups.some((backup) => backup.id === id));
  for (const place of holding) {
    try {
      const there = placeStore(place);
      const manifest = await there.manifest(id, signal);
      const index = await there.index(signal);
      const source: BackupSource = {
        manifest,
        open: there.reader(index, signal),
        readDump: () => there.readDump(id, signal),
        inOrder: (files) => there.inOrder(index, files),
        dump: null,
        whole: async () =>
          manifest !== null &&
          manifest.files.every((file) => there.has(index, file)) &&
          (await there.hasDump(manifest, signal)),
      };
      if (await source.whole()) return source;
      broken.push(source);
    } catch (err) {
      signal.throwIfAborted();
      failure ??= err;
    }
  }
  // What's left of one may do for a restore: files the library still has aren't read from it.
  const left = broken.find(({ manifest }) => manifest);
  if (left) return left;
  if (failure) throw failure;
  return broken[0] ?? null;
}

/** Brings a backup's dump to this server, as `file`. */
export async function fetchDump(
  source: BackupSource,
  file: string,
  signal: AbortSignal,
  each: (size: number) => void,
): Promise<void> {
  const size = source.manifest?.database.size ?? 0;
  const free = await freeBytes(STORAGE);
  if (free !== null && size + SPARE_BYTES > free) {
    throw new BackupError("no_space", `The backup's database is ${size} bytes, and the disk has ${free} free.`);
  }
  await pipeline(
    source.readDump(),
    async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        each(chunk.length);
        yield chunk;
      }
    },
    // It holds password hashes and sign-ins.
    createWriteStream(file, { mode: 0o600 }),
    { signal },
  );
}
