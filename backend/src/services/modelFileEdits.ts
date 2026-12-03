import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Plate, Prisma, Print, PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { STORAGE } from "../config";
import { createLogger } from "../logger";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { keptFileName, normalizeFileName, preservesFileExtension } from "../files/names";
import { LEGACY, type FileRole } from "../files/kinds";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { assertLane, withModel, type Lane } from "../modelFiles/lane";
import { abort, beginOp, commit, move } from "../modelFiles/journal";
import { inspectPreparedPrint, isPreparedPrintFilename } from "./preparedPrint";
import {
  addPlatesToPrint,
  canBePlate,
  fileToPlateIn,
  makePreparedPrint,
  plateToFileIn,
  renamePlate,
  sniffPlateAfter,
  type ReadFacts,
} from "./printCreation";
import { managedPrintFilePath, saveFile } from "./printFileService";
import { availableFilename, managedPlatePath, printFileStoragePathFor, pruneEmptyStorageDirs } from "./printService";
import { withGltfPacked, type UploadedFile } from "./uploadService";

// A model's files changed one request at a time, as its page, the REST API and the MCP tools do it: an addition answers
// for each file, any file renames, and what a file is to its model (a plate, a supporting file or the prepared print)
// changes on its own.

const log = createLogger("model-files");

/** What an added file is asked to be: a plate, or a file kept beside the plates. */
export type AddAs = "plate" | "supporting";

/** One file's answer. */
export type AddedFile =
  | { name: string; ok: true; id: string; filename: string; kind: FileRole }
  | { name: string; ok: false; status: number; error: string; code?: string };

/** A file of the model after a change: its id (a new one when it changed between plate and file), name and role. */
export type ChangedFile = { id: string; filename: string; kind: FileRole };

/** Where an added file goes (D4-L): a model file Thingport shows is a plate, anything else is kept beside them, and a
 *  sliced file kept beside them is the prepared print while the model has none (D4-J, printFileService). `as` says
 *  otherwise, though only a file that makes a plate on its own can be one. */
export function additionRole(name: string, as?: AddAs): AddAs {
  const kept = normalizeFileName(name);
  if (as === "plate" && !canBePlate(kept)) {
    throw new HttpError(400, "Only a model, laser or sliced file can be a plate", "not_a_plate");
  }
  if (as) return as;
  // As an upload makes plates: a sliced 3MF is a 3MF too, but it's a print.
  return LEGACY.renderable.has(path.extname(kept).toLowerCase()) && !isPreparedPrintFilename(kept)
    ? "plate"
    : "supporting";
}

/** The keys a request's `opId` gives each of its files, so a retry answers with what the first one saved. */
function keysOf(userId: string, printId: string, opId: string, at: number) {
  const hash = crypto.createHash("sha256").update(`${userId}:${printId}:${opId}:${at}`).digest("hex");
  return { uploadId: hash.slice(0, 32), clientKey: `files:${hash}` };
}

function failure(name: string, error: unknown): AddedFile {
  if (error instanceof HttpError) {
    return { name, ok: false, status: error.status, error: error.message, ...(error.code ? { code: error.code } : {}) };
  }
  log.warn("couldn't add a file to a model", { name, error });
  return { name, ok: false, status: 500, error: "The file couldn't be saved" };
}

/**
 * Adds files to one of the user's models, each on its own: a file that can't be saved is answered as such and the
 * others still go in. A .gltf is packed with the files it names first. With `opId`, the same request again (the same
 * files in the same order) answers with what the first one saved instead of adding them twice.
 */
export async function addModelFiles(
  userId: string,
  printId: string,
  uploads: (UploadedFile & { as?: AddAs })[],
  { opId }: { opId?: string } = {},
): Promise<AddedFile[]> {
  if (!(await prisma.print.count({ where: { id: printId, userId } }))) throw new HttpError(404, "Print not found");
  const { files, glbs } = await withGltfPacked(uploads);
  try {
    const results: AddedFile[] = [];
    for (const [at, file] of files.entries()) {
      const name = file.originalname;
      const keys = opId ? keysOf(userId, printId, opId, at) : undefined;
      try {
        if (additionRole(name, file.as) === "plate") {
          const filename = normalizeFileName(name);
          const [plate] = await addPlatesToPrint(userId, printId, [
            {
              filename,
              mime: mimeFromContentType(file.mimetype, filename),
              tempFilePath: file.path,
              clientUploadId: keys?.uploadId,
            },
          ]);
          results.push({ name, ok: true, id: plate.id, filename: plate.filename, kind: "plate" });
        } else {
          const saved = await saveFile(userId, printId, file.path, name, file.mimetype, {
            // Asked for as a supporting file, a sliced one stays one.
            ...(file.as === "supporting" ? { role: "SUPPORTING" as const } : {}),
            clientKey: keys?.clientKey,
          });
          results.push({ name, ok: true, id: saved.id, filename: saved.filename, kind: roleOf(saved) });
        }
      } catch (error) {
        results.push(failure(name, error));
      }
    }
    return results;
  } finally {
    await Promise.all(glbs.map((glb) => fs.rm(glb, { force: true }).catch(() => undefined)));
  }
}

function roleOf(file: Pick<PrintFile, "role">): FileRole {
  return file.role === "PREPARED" ? "prepared" : "supporting";
}

async function ownPrint(userId: string, printId: string): Promise<Print> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new HttpError(404, "Print not found");
  return print;
}

/** The model's file by its id, a plate or a file beside them; Thingport's own LICENSE.txt isn't one. */
async function fileOf(printId: string, fileId: string) {
  const plate = await prisma.plate.findFirst({ where: { id: fileId, printId } });
  if (plate) return { plate } as const;
  const file = await prisma.printFile.findFirst({
    where: {
      id: fileId,
      printId,
      role: { in: ["SUPPORTING", "PREPARED"] },
      storagePath: { not: PENDING_STORAGE_PATH },
    },
  });
  if (!file) throw new HttpError(404, "File not found");
  return { file } as const;
}

/** Renames one of the model's files, keeping its extension. A name another of its files in that folder has gets a
 *  number; a file of a model's named LICENSE.txt is kept as "LICENSE (original).txt" (D4-O). */
export async function renameModelFile(
  userId: string,
  printId: string,
  fileId: string,
  name: string,
): Promise<ChangedFile> {
  const print = await ownPrint(userId, printId);
  if (!name.trim()) throw new HttpError(400, "A file needs a name");
  const found = await fileOf(printId, fileId);
  if (found.plate) {
    const filename = await renamePlate(print, fileId, name);
    return { id: fileId, filename, kind: "plate" };
  }
  return withModel(printId, "rename-file", (lane) => renameFileIn(lane, printId, fileId, name));
}

async function renameFileIn(lane: Lane, printId: string, fileId: string, name: string): Promise<ChangedFile> {
  assertLane(lane, printId);
  // Read again in the turn: a rename or role change may have gone first.
  const { file: record } = await fileOf(printId, fileId);
  if (!record) throw new HttpError(404, "File not found");
  if (!preservesFileExtension(record.filename, name)) throw new HttpError(400, "Keep the file's original extension");
  const target = keptFileName(normalizeFileName(name));
  if (target === record.filename) return { id: record.id, filename: record.filename, kind: roleOf(record) };
  const filename =
    target.toLowerCase() === record.filename.toLowerCase()
      ? target
      : await availableFilename(printId, target, record.folder, { fileId: record.id });
  const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
  const storagePath = await printFileStoragePathFor(print, { ...record, printFileId: record.id }, filename);
  const from = managedPrintFilePath(record);
  const to = path.join(STORAGE, storagePath);

  const begun = await beginOp(lane, "rename-file", { printId, userId: print.userId });
  if ("replay" in begun) throw new Error("A rename has no key to replay");
  const { op } = begun;
  try {
    if (from !== to && (await move(op, from, to)) === "missing") {
      throw new HttpError(409, "The file is missing from storage", "file_missing");
    }
  } catch (err) {
    await abort(op);
    throw err;
  }
  const renamed = await commit(
    op,
    (tx) => tx.printFile.update({ where: { id: record.id }, data: { filename, storagePath } }),
    { reread: async () => prisma.printFile.findUniqueOrThrow({ where: { id: record.id } }) },
  );
  if (from !== to) await pruneEmptyStorageDirs(path.dirname(from)).catch(() => undefined);
  return { id: renamed.id, filename: renamed.filename, kind: roleOf(renamed) };
}

/**
 * Changes what one of the model's files is to it:
 * - the prepared print: a sliced file, plate or supporting file, and the one before is kept as a supporting file;
 * - a supporting file: the prepared print's slot empties, or a plate leaves the plates (never the model's only one);
 * - a plate: a supporting file or the prepared print that makes a plate on its own, after the model's last plate.
 * A file that changes between plate and file gets a new id, which the answer gives.
 */
export async function setModelFileRole(
  userId: string,
  printId: string,
  fileId: string,
  role: FileRole,
): Promise<ChangedFile> {
  await ownPrint(userId, printId);
  const before = await fileOf(printId, fileId);
  const facts = role === "prepared" ? await factsBefore(before) : null;
  let plate: Plate | null = null;
  const changed = await withModel(printId, "file-role", async (lane): Promise<ChangedFile> => {
    const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
    const found = await fileOf(printId, fileId);
    if (found.plate) {
      if (role === "plate") return { id: found.plate.id, filename: found.plate.filename, kind: "plate" };
      const made = await plateToFileIn(
        lane,
        print,
        found.plate.id,
        role === "prepared" ? "PREPARED" : "SUPPORTING",
        facts,
      );
      return { id: made.id, filename: made.filename, kind: roleOf(made) };
    }
    const record = found.file;
    if (role === "plate") {
      plate = await fileToPlateIn(lane, print, record.id);
      return { id: plate.id, filename: plate.filename, kind: "plate" };
    }
    if (roleOf(record) === role) return { id: record.id, filename: record.filename, kind: role };
    if (role === "supporting") {
      // The slot empties; the file stays where it is.
      const kept = await lane.tx(async (tx) => {
        await tx.print.updateMany({
          where: { id: printId, preparedFileId: record.id },
          data: { preparedFileId: null },
        });
        return tx.printFile.update({ where: { id: record.id }, data: { role: "SUPPORTING" } });
      });
      return { id: kept.id, filename: kept.filename, kind: "supporting" };
    }
    const metadata = record.metadata ?? (facts?.at === record.storagePath ? facts.metadata : null);
    if (!isPreparedPrintFilename(record.filename) && !metadata) {
      throw new HttpError(400, "Only a sliced file can be the model's prepared print", "not_sliced");
    }
    const made = await lane.tx(async (tx) => {
      if (!record.metadata && metadata) {
        await tx.printFile.update({
          where: { id: record.id },
          data: { metadata: metadata as unknown as Prisma.InputJsonValue },
        });
      }
      await makePreparedPrint(tx, printId, record.id);
      return tx.printFile.findUniqueOrThrow({ where: { id: record.id } });
    });
    return { id: made.id, filename: made.filename, kind: "prepared" };
  });
  // Its thumbnail and format once the turn has ended (Lane 4).
  if (plate) await sniffPlateAfter(plate);
  return changed;
}

/** A file's sliced facts, read before the turn (Lane 4) from where it is now: the turn takes them only while it's still
 *  there. None for a file that has them. */
async function factsBefore(found: Awaited<ReturnType<typeof fileOf>>): Promise<ReadFacts | null> {
  if (found.plate) {
    if (found.plate.sourcePath || !isPreparedPrintFilename(found.plate.filename)) return null;
    return {
      at: found.plate.storagePath,
      metadata: await inspectPreparedPrint(managedPlatePath(found.plate), found.plate.filename),
    };
  }
  if (found.file.metadata) return null;
  return {
    at: found.file.storagePath,
    metadata: await inspectPreparedPrint(managedPrintFilePath(found.file), found.file.filename),
  };
}
