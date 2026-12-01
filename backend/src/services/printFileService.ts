import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { createLogger } from "../logger";
import { prisma } from "../db";
import { STORAGE, IMPORT_MAX_BYTES } from "../config";
import { withStorageLock } from "../utils/storageLock";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { normalizeFileName } from "../files/names";
import { normalizeFolder } from "../utils/fileFolder";
import { isPreparedPrintFilename, inspectPreparedPrint } from "./preparedPrint";
import { pruneEmptyStorageDirs, renderPrintFileStoragePath } from "./printService";
import { reuseMarker, shareStoredCopy } from "./fileReuse";
import { findStoredCopies } from "./storedContent";
import { normalizeGeneratorScript } from "../utils/scriptLineEndings";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { fileState, type StorageSite } from "../modelFiles/storageFs";
import { assertLane, withModel, type Lane } from "../modelFiles/lane";
import type { Prisma, Print, PrintFile } from "@prisma/client";

const log = createLogger("model-files");

export function managedPrintFilePath(printFile: Pick<PrintFile, "storagePath">): string {
  const candidate = path.resolve(STORAGE, printFile.storagePath);
  const root = path.resolve(STORAGE);
  if (candidate === root || !candidate.startsWith(root + path.sep)) {
    throw new HttpError(400, "Related file resolved outside storage");
  }
  return candidate;
}

/** Whether the file's row, read again by id, is still the model's, in its role, at its path, and with `prepared` still
 *  its prepared print, as another may have taken its place: what a download asks once the file is open
 *  (utils/sendStored.ts). */
export async function printFileStillNames(
  file: Pick<PrintFile, "id" | "printId" | "role" | "storagePath">,
  { prepared = false } = {},
): Promise<boolean> {
  const count = await prisma.printFile.count({
    where: {
      id: file.id,
      printId: file.printId,
      role: file.role,
      storagePath: file.storagePath,
      ...(prepared ? { preparedFor: { is: { id: file.printId } } } : {}),
    },
  });
  return count > 0;
}

export async function listSupportingFiles(printId: string): Promise<PrintFile[]> {
  return prisma.printFile.findMany({
    // One still "pending" is a save under way, with no file yet.
    where: { printId, role: "SUPPORTING", storagePath: { not: PENDING_STORAGE_PATH } },
    orderBy: [{ filename: "asc" }, { id: "asc" }],
  });
}

/** Never over another file: a link fails on one that's there, where a rename would replace it. Only the placing is
 *  under the storage lock (the file reuse backfill's swap renames over a path it has just checked, and mustn't land
 *  after a file saved at a path its row just freed); removing the temp file is not. */
async function placeUpload(tempPath: string, destination: string): Promise<void> {
  await withStorageLock(() => linkOrCopy(tempPath, destination));
  await fs.rm(tempPath, { force: true });
}

async function linkOrCopy(tempPath: string, destination: string): Promise<void> {
  try {
    await fs.link(tempPath, destination);
  } catch (err: any) {
    if (err?.code === "EEXIST") throw new HttpError(409, "Another file was just saved at the same path; try again");
    // Another disk, or one without hard links.
    try {
      await fs.copyFile(tempPath, destination, fsSync.constants.COPYFILE_EXCL);
    } catch (copyErr: any) {
      if (copyErr?.code === "EEXIST") {
        throw new HttpError(409, "Another file was just saved at the same path; try again");
      }
      throw copyErr;
    }
  }
}

/**
 * Saves an uploaded file onto a print, beside its plates where the storage structure puts them. The role comes
 * from the filename (a .3mf containing gcode becomes PREPARED) unless `role` is given, as for a copy of a file whose
 * role is already known; a new PREPARED file replaces the existing one.
 */
export async function saveFileFromTemp(
  userId: string,
  printId: string,
  tempPath: string,
  originalFilename: string,
  contentType: string | null | undefined,
  options: SaveFileOptions = {},
): Promise<Print> {
  // Whose it is is checked before the lane (Lane 5), and again in the turn.
  await ownPrint(userId, printId);
  return withModel(printId, "save-file", (lane) =>
    saveFileFromTempIn(lane, userId, printId, tempPath, originalFilename, contentType, options),
  );
}

type SaveFileOptions = { role?: "SUPPORTING" | "PREPARED"; folder?: string | null };

async function ownPrint(userId: string, printId: string): Promise<Print> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new HttpError(404, "Print not found");
  return print;
}

/** saveFileFromTemp, in a turn of the model's lane. */
export async function saveFileFromTempIn(
  lane: Lane,
  userId: string,
  printId: string,
  tempPath: string,
  originalFilename: string,
  contentType: string | null | undefined,
  { role: givenRole, folder: givenFolder }: SaveFileOptions = {},
): Promise<Print> {
  assertLane(lane, printId);
  const print = await ownPrint(userId, printId);

  const safeName = normalizeFileName(originalFilename || "supporting-file");
  let role: "SUPPORTING" | "PREPARED" = givenRole ?? (isPreparedPrintFilename(safeName) ? "PREPARED" : "SUPPORTING");
  const mime = mimeFromContentType(contentType, safeName);
  const folder = normalizeFolder(givenFolder);

  const record = await prisma.printFile.create({
    data: {
      printId: print.id,
      filename: safeName,
      folder,
      mime,
      role,
      storagePath: PENDING_STORAGE_PATH,
    },
  });
  let destination: string | null = null;

  try {
    // Before normalisation, not after: an oversized upload is refused without anything reading through it.
    if ((await fs.stat(tempPath)).size > IMPORT_MAX_BYTES) {
      throw new HttpError(413, "Related file exceeds size limit");
    }
    await normalizeGeneratorScript(tempPath, safeName);
    // Again, since dropping each CRLF's CR leaves the file shorter than it arrived.
    const stat = await fs.stat(tempPath);
    // Claimed in the database first, so two uploads of one name can't both pick the same place.
    const storagePath = await renderPrintFileStoragePath(print, safeName, folder);
    await prisma.printFile.update({ where: { id: record.id }, data: { storagePath } });
    destination = path.join(STORAGE, storagePath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    // A clone of a stored copy of the same bytes (any user's, any kind of file) when the admin setting allows; the
    // upload is then only clutter, not a reason to fail.
    let contentSha256: string | null = null;
    let shared = false;
    try {
      ({ contentSha256, shared } = await shareStoredCopy(tempPath, destination, findStoredCopies));
    } catch (err) {
      // Sharing only saves space: stored as usual, with no hash recorded. Another file at the path is a conflict.
      if (err instanceof HttpError && err.status === 409) throw err;
    }
    if (shared) await fs.rm(tempPath, { force: true }).catch(() => undefined);
    else await placeUpload(tempPath, destination);
    const marker = await reuseMarker(destination, shared, contentSha256);

    let metadata: Record<string, unknown> | null = null;
    if (role === "PREPARED" || safeName.toLowerCase().endsWith(".3mf")) {
      metadata = (await inspectPreparedPrint(destination, safeName)) as Record<string, unknown> | null;
    }
    if (metadata && !givenRole) role = "PREPARED";

    let oldPreparedPath: string | null = null;
    let oldPreparedId: string | null = null;
    const updatedPrint = await lane.tx(async (tx) => {
      const currentPrint = await tx.print.findUnique({ where: { id: printId } });
      if (!currentPrint) throw new HttpError(404, "Print not found");
      await tx.printFile.update({
        where: { id: record.id },
        data: {
          size: stat.size,
          contentSha256,
          ...marker,
          role,
          metadata: (metadata as Prisma.InputJsonValue | undefined) ?? undefined,
        },
      });
      if (role === "PREPARED") {
        if (currentPrint.preparedFileId && currentPrint.preparedFileId !== record.id) {
          const old = await tx.printFile.findUnique({ where: { id: currentPrint.preparedFileId } });
          if (old) {
            oldPreparedPath = managedPrintFilePath(old);
            oldPreparedId = old.id;
          }
        }
        await tx.print.update({ where: { id: printId }, data: { preparedFileId: record.id } });
        if (oldPreparedId) {
          await tx.printFile.delete({ where: { id: oldPreparedId } });
        }
      }
      return tx.print.findUniqueOrThrow({ where: { id: printId } });
    });

    if (oldPreparedPath) {
      await fs.rm(oldPreparedPath, { force: true }).catch(() => undefined);
      await pruneEmptyStorageDirs(path.dirname(oldPreparedPath));
    }
    return updatedPrint;
  } catch (err) {
    // Only once it's ours: a 409 above means the file there is another one's.
    if (destination && !(err instanceof HttpError && err.status === 409)) {
      await fs.rm(destination, { force: true }).catch(() => undefined);
      await pruneEmptyStorageDirs(path.dirname(destination));
    }
    await prisma.printFile.delete({ where: { id: record.id } }).catch(() => undefined);
    throw err;
  }
}

export async function deleteSupportingFile(userId: string, printId: string, fileId: string): Promise<Print> {
  await ownPrint(userId, printId);
  return withModel(printId, "delete-file", (lane) => deleteSupportingFileIn(lane, printId, fileId));
}

/** deleteSupportingFile, in a turn of the model's lane, whose owner was checked before it. */
export async function deleteSupportingFileIn(lane: Lane, printId: string, fileId: string): Promise<Print> {
  assertLane(lane, printId);
  const record = await prisma.printFile.findUnique({ where: { id: fileId } });
  if (!record || record.printId !== printId || record.role !== "SUPPORTING") {
    throw new HttpError(404, "Supporting file not found");
  }
  const filePath = managedPrintFilePath(record);
  await prisma.printFile.delete({ where: { id: fileId } });
  await fs.rm(filePath, { force: true }).catch(() => undefined);
  await pruneEmptyStorageDirs(path.dirname(filePath));
  return prisma.print.findUniqueOrThrow({ where: { id: printId } });
}

/** Where the row's file is, or null for a path that leads out of storage: nothing to keep, and nothing to look for. */
export function printFilePathOrNull(row: Pick<PrintFile, "storagePath">): string | null {
  try {
    return managedPrintFilePath(row);
  } catch {
    return null;
  }
}

/** Whether the row's file is there. Only a regular file is: a folder at its path, or a path out of storage, is gone.
 *  A disk that can't answer throws (Fs 1), since that says nothing about the file. */
async function printFileThere(row: Pick<PrintFile, "storagePath">, site: StorageSite): Promise<boolean> {
  const where = printFilePathOrNull(row);
  if (where === null) return false;
  return (await fileState(where, site)).state === "file";
}

/** A repair's first look at the model's other files, before it removes anything: throws when the disk can't answer
 *  for one of them. Which of them are gone is removeMissingPrintFiles' to decide, once the plates are swapped. */
export async function lookAtPrintFiles(printId: string): Promise<void> {
  const rows = await prisma.printFile.findMany({ where: { printId }, orderBy: { id: "asc" } });
  // A file still being saved has no place yet to look at.
  for (const row of rows) if (row.storagePath !== PENDING_STORAGE_PATH) await printFileThere(row, "repair.look");
}

/** Drops the rows of a print's files -- supporting, prepared or LICENSE.txt -- whose files are gone, and keeps the rest.
 *  A folder at a row's path counts as gone, and stays where it is. Deleting a prepared print's row empties the model's
 *  prepared slot (Print.preparedFile is SetNull). A file the disk can't answer for keeps its row, and the others'
 *  answers still count: an error on one file says nothing about another, and a script whose file went must go, or its
 *  download is taken for one still there. */
export function removeMissingPrintFiles(printId: string): Promise<void> {
  return withModel(printId, "drop-missing-files", (lane) => removeMissingPrintFilesIn(lane, printId));
}

/** removeMissingPrintFiles, in a turn of the model's lane. */
export function removeMissingPrintFilesIn(lane: Lane, printId: string): Promise<void> {
  assertLane(lane, printId);
  // Rows read, looked at and dropped in one storage-lock turn: a move renames a file and then saves its new path under
  // the lock, so a path read outside it could be one the file has just left.
  return withStorageLock(async () => {
    const rows = await prisma.printFile.findMany({ where: { printId }, orderBy: { id: "asc" } });
    const gone: PrintFile[] = [];
    for (const row of rows) {
      if (row.storagePath === PENDING_STORAGE_PATH) continue;
      try {
        if (!(await printFileThere(row, "repair.sweep"))) gone.push(row);
      } catch (error) {
        log.warn("couldn't look at a repaired model's file, so its row stays", { print: printId, file: row.id, error });
      }
    }
    if (!gone.length) return;
    await prisma.printFile.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });
    for (const row of gone) {
      const where = printFilePathOrNull(row);
      if (where) await pruneEmptyStorageDirs(path.dirname(where));
    }
  });
}

export async function deletePreparedFile(userId: string, printId: string): Promise<Print> {
  if (!(await prisma.print.count({ where: { id: printId, userId } })))
    throw new HttpError(404, "No prepared print file");
  return withModel(printId, "delete-prepared", (lane) => deletePreparedFileIn(lane, printId));
}

/** deletePreparedFile, in a turn of the model's lane, whose owner was checked before it. */
export async function deletePreparedFileIn(lane: Lane, printId: string): Promise<Print> {
  assertLane(lane, printId);
  const print = await prisma.print.findUnique({ where: { id: printId } });
  if (!print || !print.preparedFileId) throw new HttpError(404, "No prepared print file");
  const record = await prisma.printFile.findUnique({ where: { id: print.preparedFileId } });
  if (!record || record.printId !== printId || record.role !== "PREPARED") {
    throw new HttpError(404, "No prepared print file");
  }
  const filePath = managedPrintFilePath(record);
  await lane.tx(async (tx) => {
    await tx.print.update({ where: { id: printId }, data: { preparedFileId: null } });
    await tx.printFile.delete({ where: { id: record.id } });
  });
  await fs.rm(filePath, { force: true }).catch(() => undefined);
  await pruneEmptyStorageDirs(path.dirname(filePath));
  return prisma.print.findUniqueOrThrow({ where: { id: printId } });
}
