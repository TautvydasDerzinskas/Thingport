import crypto from "node:crypto";
import { z } from "zod";
import { prisma } from "../../db";
import { HttpError } from "../../utils/fileUtils";
import { type LockedKey, newKey, Sealer, unlockKey } from "./crypt";
import { asBackupError, BackupError, type BackupErrorCode } from "./errors";
import { type DriveConfig, DrivePlace } from "./drive";
import { bytes, type Place, PlaceFileMissing, readAll } from "./place";
import { PlaceStore } from "./placeStore";
import { type S3Config, S3Place } from "./s3";
import { type BackupInfo, parseJson } from "./store";

// The places backups are copied to, as this instance knows them, with the keys to get in: a row of settings, so it's
// in backups too. A restore keeps the row there is (database.ts), or it would turn to the places of back then.

export const PLACES_KEY = "backup_places";

export const S3_SERVICES = ["aws", "r2", "b2", "other"] as const;

/** place.json: read by whoever connects to it. */
const markerSchema = z.object({
  format: z.literal(1),
  id: z.string().uuid(),
  /** How to get the key from the password; null when it isn't encrypted. */
  encryption: z
    .object({
      kdf: z.literal("scrypt"),
      // Bounded, as it's what the server is made to work through.
      n: z
        .number()
        .int()
        .min(2)
        .max(1 << 18)
        .refine((n) => (n & (n - 1)) === 0),
      r: z.number().int().min(1).max(16),
      p: z.number().int().min(1).max(8),
      salt: z.string().max(200),
      key: z.string().max(400),
    })
    .nullable(),
});
type Marker = z.infer<typeof markerSchema>;
const MARKER = "place.json";
const OWNER = "owner.json";
const SMALL = 64 * 1024;

export type PlaceFailure = { code: BackupErrorCode; message: string; at: string };

/** What kind of place it is, and how to get in. */
export type PlaceTarget =
  { kind: "s3"; service: (typeof S3_SERVICES)[number]; s3: S3Config } | { kind: "drive"; drive: DriveConfig };

export type BackupPlace = PlaceTarget & {
  id: string;
  /** Off: nothing more is copied there, and what's there stays, to restore or delete. */
  enabled: boolean;
  /** Its place.json, written again should it be lost: without it the password opens nothing. */
  marker: Marker;
  /** What encrypts it, base64; null when nothing does. */
  key: string | null;
  /** What owner.json says while it's this instance that copies there. */
  owner: string;
  /** The backups there when it was last looked at. */
  backups: BackupInfo[];
  /** Backups deleted here, still to be deleted there. */
  removing: string[];
  /** Why copying failed last, until it works. */
  error: PlaceFailure | null;
  /** An admin stopped the copying; the next backup starts it again. */
  stopped: boolean;
  /** Something may be there that no backup names, from a copy or a deletion cut off. */
  unsettled: boolean;
  /** Files were sent straight from storage for a backup still to be made (away.ts): they stay for its next try. */
  seeding?: boolean;
};

export async function readPlaces(db: Pick<typeof prisma, "setting"> = prisma): Promise<BackupPlace[]> {
  const row = await db.setting.findUnique({ where: { key: PLACES_KEY } });
  return ((row?.value as { places?: BackupPlace[] } | undefined)?.places ?? []) as BackupPlace[];
}

// One change at a time, as each writes all of the row.
let last: Promise<unknown> = Promise.resolve();

export function changePlaces(change: (places: BackupPlace[]) => BackupPlace[]): Promise<void> {
  // In a transaction, so both are of one database: an admin may switch to another in between.
  const mine = last.then(() =>
    prisma.$transaction(
      async (db) => {
        const value = { places: change(await readPlaces(db)) };
        await db.setting.upsert({
          where: { key: PLACES_KEY },
          create: { key: PLACES_KEY, value },
          update: { value },
        });
      },
      { maxWait: 10_000, timeout: 30_000 },
    ),
  );
  last = mine.catch(() => undefined);
  return mine;
}

/** Changes one place, if it's still there. */
export const changePlace = (id: string, change: (place: BackupPlace) => Partial<BackupPlace>): Promise<void> =>
  changePlaces((places) =>
    places.map((place) => (place.id === id ? ({ ...place, ...change(place) } as BackupPlace) : place)),
  );

export const openPlace = (place: PlaceTarget, tries?: number): Place =>
  place.kind === "s3" ? new S3Place(place.s3, tries) : new DrivePlace(place.drive, tries);

export const placeStore = (place: PlaceTarget & Pick<BackupPlace, "key">): PlaceStore =>
  new PlaceStore(openPlace(place), place.key ? new Sealer(Buffer.from(place.key, "base64")) : null);

async function readJson(at: Place, name: string, signal: AbortSignal): Promise<unknown> {
  try {
    return parseJson((await readAll(at.read(name, signal), SMALL)).toString("utf8"));
  } catch (err) {
    if (err instanceof PlaceFileMissing) return undefined;
    throw err;
  }
}

async function writeJson(at: Place, name: string, value: unknown, signal: AbortSignal): Promise<void> {
  const data = Buffer.from(JSON.stringify(value));
  await at.put(name, data.length, bytes(data), signal);
}

const ownerOf = (value: unknown): string | null => {
  const owner = (value as { owner?: unknown } | null | undefined)?.owner;
  return typeof owner === "string" ? owner : null;
};

/** Throws unless the place is still the one connected, with this instance the one that copies there. */
export async function checkPlace(place: BackupPlace, at: Place, signal: AbortSignal): Promise<void> {
  const marker = await readJson(at, MARKER, signal);
  if (marker === undefined) await writeJson(at, MARKER, place.marker, signal);
  else if (markerSchema.safeParse(marker).data?.id !== place.marker.id) {
    throw new BackupError("place_changed", "The folder isn't the one that was connected.");
  }
  const owner = await readJson(at, OWNER, signal);
  if (owner === undefined) await writeJson(at, OWNER, { owner: place.owner }, signal);
  else if (ownerOf(owner) !== place.owner) {
    throw new BackupError("place_taken", "Another Thingport instance copies its backups to this folder now.");
  }
}

/** Does there all that copying and restoring will. */
async function tryOut(at: Place, signal: AbortSignal): Promise<void> {
  const name = `test-${crypto.randomBytes(8).toString("hex")}`;
  const data = crypto.randomBytes(64);
  await at.put(name, data.length, bytes(data), signal);
  try {
    let listed = false;
    for await (const entry of at.list(name, signal)) listed ||= entry.name === name && entry.size === data.length;
    const part = await readAll(at.read(name, signal, { start: 16, end: 48 }), SMALL).catch((err: unknown) => {
      if (err instanceof PlaceFileMissing) return null;
      throw err;
    });
    if (!listed || !part?.equals(data.subarray(16, 48))) {
      throw new BackupError("place_failed", "What was written there didn't come back the same.");
    }
  } finally {
    await at.remove(name, signal);
  }
}

export const CONNECT_MS = 60_000;

/** A failure of the place's, as an answer to the admin who's connecting it. */
export function asAnswer(err: unknown): never {
  if (err instanceof HttpError) throw err;
  // Out of time: the one way this is aborted.
  const { name } = err as Error;
  const error =
    name === "TimeoutError" ? new BackupError("place_unreachable", "It didn't answer in time.") : asBackupError(err);
  throw new HttpError(409, error.message, error.code);
}

/** Tries a place out and adds it. One that holds backups already is taken as it is, with its password; `takeOver` when
 *  another instance still copies there. Returns it with the backups found. */
export async function connectPlace(
  input: PlaceTarget,
  { password, takeOver }: { password: string | null; takeOver: boolean },
): Promise<BackupPlace> {
  const signal = AbortSignal.timeout(CONNECT_MS);
  try {
    const at = openPlace(input, 2);
    await tryOut(at, signal);
    const found = await readJson(at, MARKER, signal);
    let marker: Marker;
    let key: Buffer | null = null;
    if (found === undefined) {
      let encryption: LockedKey | null = null;
      if (password) ({ key, locked: encryption } = await newKey(password));
      marker = { format: 1, id: crypto.randomUUID(), encryption };
    } else {
      const read = markerSchema.safeParse(found);
      if (!read.success) throw new BackupError("place_changed", "The folder's place.json can't be read.");
      marker = read.data;
      if ((await readPlaces()).some((place) => place.marker.id === marker.id)) {
        throw new BackupError("place_already", "This folder is connected already.");
      }
      if (marker.encryption && !password) throw new BackupError("place_password_needed", "It's encrypted.");
      if (!marker.encryption && password) throw new BackupError("place_not_encrypted", "It isn't encrypted.");
      if (marker.encryption) {
        key = await unlockKey(marker.encryption, password!);
        if (!key) throw new BackupError("place_password", "That isn't its password.");
      }
      if (!takeOver && ownerOf(await readJson(at, OWNER, signal))) {
        throw new BackupError("place_taken", "Another Thingport instance copies its backups to this folder.");
      }
    }
    const place: BackupPlace = {
      ...input,
      id: crypto.randomUUID(),
      enabled: true,
      marker,
      key: key?.toString("base64") ?? null,
      owner: crypto.randomUUID(),
      backups: [],
      removing: [],
      error: null,
      stopped: false,
      unsettled: found !== undefined,
    };
    if (found === undefined) await writeJson(at, MARKER, marker, signal);
    place.backups = await placeStore(place).list([], signal);
    await writeJson(at, OWNER, { owner: place.owner }, signal);
    await changePlaces((places) => [...places, place]);
    return place;
  } catch (err) {
    return asAnswer(err);
  }
}

/** Changes how a place is reached: new keys, or an address that moved. It has to be the same place still. */
export async function reconnectPlace(place: BackupPlace, input: PlaceTarget): Promise<void> {
  const signal = AbortSignal.timeout(CONNECT_MS);
  try {
    const at = openPlace(input, 2);
    await tryOut(at, signal);
    if (markerSchema.safeParse(await readJson(at, MARKER, signal)).data?.id !== place.marker.id) {
      throw new BackupError("place_changed", "The folder isn't the one that was connected.");
    }
    await changePlace(place.id, () => ({ ...input, error: null, stopped: false }));
  } catch (err) {
    asAnswer(err);
  }
}

/** Makes this the instance that copies there again, once another has taken it over. */
export async function takePlace(place: BackupPlace): Promise<void> {
  const signal = AbortSignal.timeout(CONNECT_MS);
  try {
    await writeJson(openPlace(place, 2), OWNER, { owner: place.owner }, signal);
  } catch (err) {
    asAnswer(err);
  }
}

/** Forgets a place. Its backups stay there; it's left free for another instance, where it can be reached. */
export async function forgetPlace(place: BackupPlace): Promise<void> {
  await changePlaces((places) => places.filter((one) => one.id !== place.id));
  const signal = AbortSignal.timeout(10_000);
  const at = openPlace(place, 1);
  try {
    if (ownerOf(await readJson(at, OWNER, signal)) === place.owner) await at.remove(OWNER, signal);
  } catch {
    // Whoever connects to it next is asked first.
  }
}
