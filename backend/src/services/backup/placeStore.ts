import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { isMissingError } from "../../modelFiles/storageFs";
import { type Sealer, sealedSize } from "./crypt";
import { BackupError } from "./errors";
import { bytes, inParallel, type Place, PlaceFileMissing, readAll } from "./place";
import { type BackupInfo, type BackupManifest, infoSchema, isBackupId, parseJson, parseManifest } from "./store";

// Backups as a place has them, laid out as the backup folder is (store.ts), with small files put together:
//
//   place.json              what the place is, and its key locked with the password (places.ts)
//   owner.json              which instance copies there (places.ts)
//   objects/ab/abcdef...    a file's bytes, named by their SHA-256
//   packs/<random>          many small files' bytes one after the other, then the list of them and that list's length:
//                           some places take only a few new files a second
//   sets/<id>/              database.dump, manifest.json.gz and, last, info.json, which makes it a backup
//
// With a password every file is encrypted (crypt.ts), each small one on its own, and an object is named by a keyed
// hash. A copy cut off leaves objects and packs that no backup names yet; the next one finds them and goes on.

/** A file under this goes in a pack. */
const SMALL_BYTES = 4 * 1024 * 1024;
const PACK_BYTES = 16 * 1024 * 1024;
const PACK_FILES = 2000;
const PACK_END = "TPK1";
/** Read of a pack's end at first: the list of a usual one is in it. */
const PACK_TAIL = 32 * 1024;
const AT_ONCE = 4;
/** Packs kept while they're read from: files are asked for pack by pack (inOrder). */
const PACKS_HELD = 2;
const MANIFEST_MAX = 512 * 1024 * 1024;

const zip = promisify<Buffer, Buffer>(gzip);
const unzip = promisify<Buffer, { maxOutputLength: number }, Buffer>(gunzip);

type InPack = { pack: string; offset: number; size: number };
type Wanted = { sha256: string; size: number };

const damaged = (what: string) => new BackupError("damaged", `${what} is missing or damaged in the copy.`);

const isDamaged = (err: unknown) => err instanceof BackupError && err.code === "damaged";

/** What a place holds, as one look found it. */
export type PlaceIndex = {
  objects: Map<string, number>;
  packs: Map<string, number>;
  packed: Map<string, InPack>;
};

export class PlaceStore {
  constructor(
    readonly place: Place,
    private readonly sealer: Sealer | null,
  ) {}

  private seal(what: string, body: AsyncIterable<Buffer>): AsyncIterable<Buffer> {
    return this.sealer ? this.sealer.seal(what, body) : body;
  }
  private open(what: string, body: AsyncIterable<Buffer>): AsyncIterable<Buffer> {
    return this.sealer ? this.sealer.open(what, body) : body;
  }
  private stored(size: number): number {
    return this.sealer ? sealedSize(size) : size;
  }

  private objectName(sha256: string): string {
    const name = this.sealer ? this.sealer.nameFor(sha256) : sha256;
    return `objects/${name.slice(0, 2)}/${name}`;
  }

  private async writeSmall(name: string, data: Buffer, signal: AbortSignal): Promise<void> {
    await this.place.put(name, this.stored(data.length), this.seal(name, bytes(data)), signal);
  }

  private async readSmall(name: string, signal: AbortSignal, max: number): Promise<Buffer | null> {
    try {
      return await readAll(this.open(name, this.place.read(name, signal)), max);
    } catch (err) {
      if (err instanceof PlaceFileMissing) return null;
      throw err;
    }
  }

  /** Everything there, the packs' lists included. */
  async index(signal: AbortSignal): Promise<PlaceIndex> {
    const index: PlaceIndex = { objects: new Map(), packs: new Map(), packed: new Map() };
    for await (const { name, size } of this.place.list("objects/", signal)) index.objects.set(name, size);
    for await (const { name, size } of this.place.list("packs/", signal)) index.packs.set(name, size);
    const read = [...index.packs].map(([name, size]) => async (each: AbortSignal) => {
      for (const [sha256, offset, length] of await this.packList(name, size, each)) {
        index.packed.set(sha256, { pack: name, offset, size: length });
      }
    });
    await inParallel(read, AT_ONCE * 2, signal);
    return index;
  }

  private async packList(name: string, size: number, signal: AbortSignal): Promise<[string, number, number][]> {
    let tail = await readAll(this.place.read(name, signal, { start: Math.max(0, size - PACK_TAIL), end: size }));
    // One that isn't a pack is taken for one with nothing in it, so it's cleared with the unused.
    if (tail.length < 8 || tail.toString("latin1", tail.length - 4) !== PACK_END) return [];
    const length = tail.readUInt32BE(tail.length - 8);
    if (length + 8 > size) return [];
    if (length + 8 > tail.length) {
      tail = await readAll(this.place.read(name, signal, { start: size - length - 8, end: size }));
    }
    const list = tail.subarray(tail.length - 8 - length, tail.length - 8);
    try {
      return JSON.parse((await readAll(this.open(`${name}#list`, bytes(list)))).toString("utf8"));
    } catch (err) {
      if (err instanceof SyntaxError || (err instanceof BackupError && err.code === "damaged")) return [];
      throw err;
    }
  }

  has(index: PlaceIndex, file: Wanted): boolean {
    return (
      index.packed.get(file.sha256)?.size === file.size ||
      index.objects.get(this.objectName(file.sha256)) === this.stored(file.size)
    );
  }

  /** The backups there, newest first. `known` are ones read before: what a backup is never changes. */
  async list(known: readonly BackupInfo[], signal: AbortSignal): Promise<BackupInfo[]> {
    const before = new Map(known.map((info) => [info.id, info]));
    const found: BackupInfo[] = [];
    for (const id of (await this.sets(signal)).whole) {
      const text = before.has(id) ? null : await this.readSmall(`sets/${id}/info.json`, signal, 1 << 20);
      const info = before.get(id) ?? infoSchema.safeParse(parseJson(text?.toString("utf8") ?? "")).data;
      if (info?.id === id) found.push(info);
    }
    return found.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  /** The ids of the backups there, and the files of ones cut off as they were sent or deleted. */
  private async sets(signal: AbortSignal): Promise<{ whole: string[]; partial: string[] }> {
    const files = new Map<string, string[]>();
    for await (const { name } of this.place.list("sets/", signal)) {
      const id = name.split("/")[1];
      if (isBackupId(id)) files.set(id, [...(files.get(id) ?? []), name]);
    }
    const whole = [...files].filter(([id, names]) => names.includes(`sets/${id}/info.json`)).map(([id]) => id);
    return { whole, partial: [...files].flatMap(([id, names]) => (whole.includes(id) ? [] : names)) };
  }

  /** A backup's files, or null when it can't be read. */
  async manifest(id: string, signal: AbortSignal): Promise<BackupManifest | null> {
    const data = await this.readSmall(`sets/${id}/manifest.json.gz`, signal, MANIFEST_MAX);
    if (!data) return null;
    const text = await unzip(data, { maxOutputLength: MANIFEST_MAX }).catch(() => null);
    const manifest = text && parseManifest(text.toString("utf8"));
    return manifest?.info.id === id ? manifest : null;
  }

  async hasDump({ info, database }: BackupManifest, signal: AbortSignal): Promise<boolean> {
    const dump = `sets/${info.id}/database.dump`;
    for await (const { name, size } of this.place.list(dump, signal)) {
      if (name === dump) return size === this.stored(database.size);
    }
    return false;
  }

  readDump(id: string, signal: AbortSignal): AsyncIterable<Buffer> {
    const name = `sets/${id}/database.dump`;
    return missingAsDamaged(this.open(name, this.place.read(name, signal)), "The database");
  }

  /** What sending `files` takes: each once, without what's there. */
  missing(index: PlaceIndex, files: readonly Wanted[]): Wanted[] {
    const seen = new Set<string>();
    return files.filter((file) => {
      if (seen.has(file.sha256)) return false;
      seen.add(file.sha256);
      return !this.has(index, file);
    });
  }

  /** Sends `missing`, read with `pathOf`, and adds it to the index as it goes. `each` is told the bytes read. With
   *  `loose` a file that isn't what it should be is left out, else it stops the sending. */
  async sendFiles(
    index: PlaceIndex,
    missing: readonly Wanted[],
    pathOf: (sha256: string) => string,
    signal: AbortSignal,
    each: (size: number) => void,
    loose = false,
  ): Promise<void> {
    const tasks: ((signal: AbortSignal) => Promise<void>)[] = [];
    let group: Wanted[] = [];
    let grouped = 0;
    const pack = () => {
      const files = group;
      if (files.length) tasks.push((stop) => this.sendPack(index, files, pathOf, stop, each, loose));
      group = [];
      grouped = 0;
    };
    for (const file of missing) {
      if (file.size >= SMALL_BYTES) {
        tasks.push(async (stop) => {
          const name = this.objectName(file.sha256);
          const body = checked(pathOf(file.sha256), file, each);
          try {
            await this.place.put(name, this.stored(file.size), this.seal(name, body), stop);
          } catch (err) {
            if (loose && isDamaged(err)) return;
            throw err;
          }
          index.objects.set(name, this.stored(file.size));
        });
        continue;
      }
      if (grouped + file.size > PACK_BYTES || group.length >= PACK_FILES) pack();
      group.push(file);
      grouped += file.size;
    }
    pack();
    await inParallel(tasks, AT_ONCE, signal);
  }

  private async sendPack(
    index: PlaceIndex,
    files: readonly Wanted[],
    pathOf: (sha256: string) => string,
    signal: AbortSignal,
    each: (size: number) => void,
    loose: boolean,
  ): Promise<void> {
    const name = `packs/${crypto.randomBytes(16).toString("hex")}`;
    const parts: Buffer[] = [];
    const list: [string, number, number][] = [];
    let offset = 0;
    for (const file of files) {
      signal.throwIfAborted();
      const body = this.seal(`packed/${file.sha256}`, checked(pathOf(file.sha256), file, each));
      const data = await readAll(body).catch((err: unknown) => {
        if (loose && isDamaged(err)) return null;
        throw err;
      });
      if (!data) continue;
      list.push([file.sha256, offset, file.size]);
      parts.push(data);
      offset += data.length;
    }
    if (!list.length) return;
    const listing = await readAll(this.seal(`${name}#list`, bytes(Buffer.from(JSON.stringify(list)))));
    const end = Buffer.alloc(8);
    end.writeUInt32BE(listing.length);
    end.write(PACK_END, 4, "latin1");
    const size = offset + listing.length + end.length;
    await this.place.put(name, size, bytes(...parts, listing, end), signal);
    index.packs.set(name, size);
    for (const [sha256, at, length] of list) index.packed.set(sha256, { pack: name, offset: at, size: length });
  }

  /** Makes the backup one of the place's, once all its files are there. */
  async sendSet(
    manifest: BackupManifest,
    dump: string,
    signal: AbortSignal,
    each: (size: number) => void,
  ): Promise<void> {
    const at = `sets/${manifest.info.id}`;
    const { database } = manifest;
    const body = checked(dump, database, each);
    await this.place.put(
      `${at}/database.dump`,
      this.stored(database.size),
      this.seal(`${at}/database.dump`, body),
      signal,
    );
    await this.writeSmall(`${at}/manifest.json.gz`, await zip(Buffer.from(JSON.stringify(manifest))), signal);
    await this.writeSmall(`${at}/info.json`, Buffer.from(JSON.stringify(manifest.info)), signal);
  }

  /** Its info first: from then it's no backup, whatever is left of it. */
  async removeSet(id: string, signal: AbortSignal): Promise<void> {
    for (const file of ["info.json", "manifest.json.gz", "database.dump"]) {
      await this.place.remove(`sets/${id}/${file}`, signal);
    }
  }

  /** Deletes what no backup there names. As in the folder, nothing goes while any backup's manifest can't be read.
   *  `local` answers from a manifest this server has, to read fewer. */
  async collect(
    index: PlaceIndex,
    local: (id: string) => Promise<BackupManifest | null>,
    signal: AbortSignal,
  ): Promise<void> {
    const { whole, partial } = await this.sets(signal);
    const used = new Set<string>();
    for (const id of whole) {
      const manifest = (await local(id)) ?? (await this.manifest(id, signal));
      if (!manifest) return;
      for (const file of manifest.files) used.add(file.sha256);
    }
    const usedNames = new Set([...used].map((sha256) => this.objectName(sha256)));
    const usedPacks = new Set([...used].flatMap((sha256) => index.packed.get(sha256)?.pack ?? []));
    const spare = [
      ...partial,
      ...[...index.objects.keys()].filter((name) => !usedNames.has(name)),
      ...[...index.packs.keys()].filter((name) => !usedPacks.has(name)),
    ];
    await inParallel(
      spare.map((name) => (stop) => this.place.remove(name, stop)),
      AT_ONCE * 2,
      signal,
    );
  }

  /** `files` in the order to read them in, so each pack is fetched once. */
  inOrder<T extends Wanted>(index: PlaceIndex, files: readonly T[]): T[] {
    const at = (file: T) => index.packed.get(file.sha256);
    return files.toSorted((a, b) => {
      const [one, other] = [at(a), at(b)];
      return (one?.pack ?? "").localeCompare(other?.pack ?? "") || (one?.offset ?? 0) - (other?.offset ?? 0);
    });
  }

  /** Reads the files of its backups, holding the packs read last. */
  reader(index: PlaceIndex, signal: AbortSignal): (file: Wanted) => AsyncIterable<Buffer> {
    const held = new Map<string, Promise<Buffer>>();
    const packOf = (name: string): Promise<Buffer> => {
      const pack = held.get(name) ?? readAll(this.place.read(name, signal), 2 * (PACK_BYTES + SMALL_BYTES));
      held.delete(name);
      held.set(name, pack);
      if (held.size > PACKS_HELD) held.delete(held.keys().next().value!);
      return pack;
    };
    const small = async function* (this: PlaceStore, sha256: string, at: InPack) {
      const pack = await packOf(at.pack);
      const data = pack.subarray(at.offset, at.offset + this.stored(at.size));
      yield* this.open(`packed/${sha256}`, bytes(data));
    }.bind(this);
    return (file) => {
      const at = index.packed.get(file.sha256);
      if (at) return missingAsDamaged(small(file.sha256, at), "A file");
      const name = this.objectName(file.sha256);
      return missingAsDamaged(this.open(name, this.place.read(name, signal)), "A file");
    };
  }
}

async function* missingAsDamaged(body: AsyncIterable<Buffer>, what: string): AsyncGenerator<Buffer> {
  try {
    yield* body;
  } catch (err) {
    if (err instanceof PlaceFileMissing) throw damaged(what);
    throw err;
  }
}

/** A file of the folder as it's sent: throws at its end when it isn't what the backup says, so it isn't kept there. */
async function* checked(file: string, expected: Wanted, each: (size: number) => void): AsyncGenerator<Buffer> {
  const hash = crypto.createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      size += chunk.length;
      each(chunk.length);
      yield chunk;
    }
  } catch (err) {
    if (isMissingError(err) || (err as NodeJS.ErrnoException).code === "EACCES")
      throw new BackupError("damaged", `${expected.sha256} is missing from the backup.`);
    throw err;
  }
  if (size !== expected.size || hash.digest("hex") !== expected.sha256) {
    throw new BackupError("damaged", `${expected.sha256} is damaged in the backup.`);
  }
}
