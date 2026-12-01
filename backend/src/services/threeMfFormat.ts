// Which kind of 3MF a plate is (src/adapter/format.ts), read from its small files when it's stored and kept on the
// plate, so a model page knows which slicers want an adapted copy without opening anything.

import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { Prisma, type Plate } from "@prisma/client";
import { prisma } from "../db";
import { classify3mf, plainModelScanner, storedFormat, type PlainModelScan, type ThreeMfFormat } from "../adapter";
import { listZipEntries, readZipEntry, readZipEntryHead, walkZipEntries } from "../utils/zipReader";
import { assertLane, laneBusy, startDetached, withModel, type Lane } from "../modelFiles/lane";

const SMALL_FILE_LIMIT = 16 * 1024 * 1024;
// Far more than the Application and OrcaSlicer tags at the top of a model file take.
const MODEL_HEAD_BYTES = 64 * 1024;

// A plain 3MF's colours can be anywhere in its models, after meshes; past this much it's left uncounted.
const PLAIN_SCAN_BYTES = 512 * 1024 * 1024;

/** A plain 3MF's models read through once, the root's and those its objects come from, by the adapter's scanner
 *  (src/adapter/plainScan.ts). Null for one too big to read through. */
async function scanPlainModel(filePath: string): Promise<PlainModelScan | null> {
  const scanner = plainModelScanner();
  let read = 0;
  let tooBig = false;
  await walkZipEntries(
    filePath,
    (entry) => /\.model$/i.test(entry.name),
    async (_entry, stream) => {
      const decoder = new StringDecoder("utf8");
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        read += chunk.length;
        if (read > PLAIN_SCAN_BYTES) {
          tooBig = true;
          (stream as Readable).destroy();
          return;
        }
        scanner.add(decoder.write(chunk));
      }
      scanner.endFile();
    },
  );
  return tooBig ? null : scanner.result();
}

export function isThreeMfFile(filename: string): boolean {
  return path.extname(filename).toLowerCase() === ".3mf";
}

/** What kind of 3MF the file at `filePath` is, or null for one that isn't a zip. */
export async function readThreeMfFormat(filePath: string): Promise<ThreeMfFormat | null> {
  let entries: string[];
  try {
    entries = (await listZipEntries(filePath)).filter((entry) => !entry.isDirectory).map((entry) => entry.name);
  } catch {
    return null;
  }
  const named = (name: string) => entries.find((entry) => entry.toLowerCase() === name) ?? null;
  const read = async (name: string): Promise<string | null> => {
    const entry = named(name);
    if (!entry) return null;
    const buf = await readZipEntry(filePath, entry, SMALL_FILE_LIMIT).catch(() => null);
    return buf ? buf.toString("utf-8") : null;
  };
  const root = named("3d/3dmodel.model");
  const head = root ? await readZipEntryHead(filePath, root, MODEL_HEAD_BYTES).catch(() => null) : null;
  const [projectSettings, modelSettings, prusaConfig] = await Promise.all([
    read("metadata/project_settings.config"),
    read("metadata/model_settings.config"),
    read("metadata/slic3r_pe.config"),
  ]);
  const files = {
    entries,
    modelHead: head ? head.toString("utf-8") : null,
    projectSettings,
    modelSettings,
    prusaConfig,
  };
  const format = classify3mf(files);
  if (format.kind !== "plain" || !root) return format;
  const plainModel = await scanPlainModel(filePath).catch(() => null);
  return classify3mf({ ...files, plainModel });
}

/** The file a format was read from, as it was, kept beside it: one changed in place since (a file kept where it was
 *  imported from can be) is read again. */
type FileStamp = { size: number; mtimeMs: number };

function stampIn(value: unknown): FileStamp | null {
  const file = value && typeof value === "object" ? (value as { file?: Partial<FileStamp> }).file : null;
  return file && typeof file.size === "number" && typeof file.mtimeMs === "number"
    ? { size: file.size, mtimeMs: file.mtimeMs }
    : null;
}

async function stampOf(filePath: string): Promise<FileStamp | null> {
  try {
    const { size, mtimeMs } = await fs.stat(filePath);
    return { size, mtimeMs: Math.floor(mtimeMs) };
  } catch {
    return null;
  }
}

/** Reads and keeps the plate's format. Never throws: a format it can't read is left for the next look. Read before
 *  any turn; kept in the caller's turn of the plate's model (`lane`), else in a short one of its own while the model is
 *  free, or queued for one while it's busy, so a page asking for it never waits on the model. Kept only while the file
 *  is still the one read (Fs 3). */
export async function storePlateFormat(
  plateId: string,
  filename: string,
  filePath: string,
  lane?: Lane,
): Promise<ThreeMfFormat | null> {
  if (!isThreeMfFile(filename)) return null;
  let format: ThreeMfFormat | null;
  let file: FileStamp | null;
  try {
    file = await stampOf(filePath);
    format = await readThreeMfFormat(filePath);
    if (!format || !file) return null;
  } catch (err) {
    console.warn(`Reading the 3MF format of plate ${plateId} failed:`, err);
    return null;
  }
  const keep = { format, file };
  if (lane) await keepPlateFormat(lane, plateId, filePath, keep);
  else {
    // Best-effort like the keep itself: a lookup that fails leaves the format for the next look.
    const plate = await prisma.plate
      .findUnique({ where: { id: plateId }, select: { printId: true } })
      .catch((err: unknown) => {
        console.warn(`Couldn't queue keeping plate ${plateId}'s 3MF format:`, err);
        return null;
      });
    if (plate) {
      const keepIt = () =>
        withModel(plate.printId, "plate-format", (turn) => keepPlateFormat(turn, plateId, filePath, keep));
      if (laneBusy(plate.printId)) startDetached("plate format", keepIt);
      else await keepIt().catch((err: unknown) => console.warn(`Keeping plate ${plateId}'s 3MF format failed:`, err));
    }
  }
  return format;
}

async function keepPlateFormat(
  lane: Lane,
  plateId: string,
  filePath: string,
  { format, file }: { format: ThreeMfFormat; file: FileStamp },
): Promise<void> {
  try {
    const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } });
    if (!plate) return;
    assertLane(lane, plate.printId);
    // Dropped when the file changed since it was read: the next look reads the new one.
    const now = await stampOf(filePath);
    if (!now || now.size !== file.size || now.mtimeMs !== file.mtimeMs) return;
    const stored = { ...format, file } as unknown as Prisma.InputJsonValue;
    await prisma.plate.updateMany({ where: { id: plateId }, data: { format: stored } });
  } catch (err) {
    console.warn(`Keeping the 3MF format of plate ${plateId} failed:`, err);
  }
}

/** The plate's format as stored, when it's from the current classification. */
export function plateFormatOf(plate: Pick<Plate, "format">): ThreeMfFormat | null {
  return storedFormat(plate.format);
}

/** The stored format when it was read from the file at `filePath` as it is now. */
async function currentFormat(plate: Pick<Plate, "format">, filePath: string): Promise<ThreeMfFormat | null> {
  const format = plateFormatOf(plate);
  const was = stampIn(plate.format);
  if (!format || !was) return null;
  const now = await stampOf(filePath);
  return now && now.size === was.size && now.mtimeMs === was.mtimeMs ? format : null;
}

// Each is a few small reads, but a model can have dozens of files; the rest are read on its next open.
const FILL_PER_REQUEST = 40;

/** Reads the formats of the plates `where` finds that have none from their file as it is now: 3MFs stored before
 *  formats were, or changed since. */
export async function fillPlateFormats(
  where: Prisma.PlateWhereInput,
  resolveFile: (plate: Pick<Plate, "storagePath" | "sourcePath">) => string | null,
): Promise<void> {
  const plates = await prisma.plate.findMany({
    where,
    select: { id: true, filename: true, format: true, storagePath: true, sourcePath: true },
  });
  let read = 0;
  for (const plate of plates) {
    if (read >= FILL_PER_REQUEST) break;
    if (!isThreeMfFile(plate.filename)) continue;
    let filePath: string | null;
    try {
      filePath = resolveFile(plate);
    } catch (err) {
      // Read on a later look: the page this fills for still opens.
      console.warn(`Couldn't look at plate ${plate.id}'s file for its 3MF format:`, err);
      continue;
    }
    if (!filePath || (await currentFormat(plate, filePath))) continue;
    await storePlateFormat(plate.id, plate.filename, filePath);
    read++;
  }
}

/** The plate's format, read and kept first when it has none from the file as it is now. */
export async function ensurePlateFormat(
  plate: Pick<Plate, "id" | "filename" | "format">,
  filePath: string,
): Promise<ThreeMfFormat | null> {
  return (await currentFormat(plate, filePath)) ?? (await storePlateFormat(plate.id, plate.filename, filePath));
}
