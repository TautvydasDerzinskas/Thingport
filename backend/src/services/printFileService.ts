import fs from "node:fs/promises";
import path from "node:path";
import { createLogger } from "../logger";
import { prisma } from "../db";
import { STORAGE, IMPORT_MAX_BYTES } from "../config";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { keptFileName, normalizeFileName, preservesFileExtension } from "../files/names";
import { normalizeFolder } from "../utils/fileFolder";
import { isPreparedPrintFilename, inspectPreparedPrint } from "./preparedPrint";
import {
  availableFilename,
  printFileStoragePathFor,
  pruneEmptyStorageDirs,
  renderPrintFileStoragePath,
} from "./printService";
import { reuseMarker, sha256OfRegularFile, shareStoredCopy } from "./fileReuse";
import { findStoredCopies } from "./storedContent";
import { normalizeGeneratorScript } from "../utils/scriptLineEndings";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { standAloneFiles } from "../modelFiles/standAlone";
import { entryState, fileState, type StorageSite } from "../modelFiles/storageFs";
import { assertLane, raiseRevision, withModel, type Lane } from "../modelFiles/lane";
import {
  abandon,
  beginOp,
  bytesAfter,
  commit,
  move,
  place,
  removeWithRows,
  stayed,
  type Moved,
  type Stamp,
} from "../modelFiles/journal";
import { stagingPath } from "../modelFiles/staging";
import { Prisma } from "@prisma/client";
import type { Print, PrintFile } from "@prisma/client";
import { readFrom, type ReadFacts } from "./printCreation";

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

/**
 * Saves an uploaded file onto a print, beside its plates where the storage structure puts them, named apart from the
 * model's other files in its folder. The role comes from the filename unless `role` is given (SaveFileOptions). The
 * file is staged before the model's turn (Lane 4) and placed in it through the journal: files first, rows last
 * (Journal 1).
 */
export async function saveFileFromTemp(
  userId: string,
  printId: string,
  tempPath: string,
  originalFilename: string,
  contentType: string | null | undefined,
  options: SaveFileOptions = {},
): Promise<PrintFile> {
  // Whose it is is checked before the lane (Lane 5), and again in the turn.
  await ownPrint(userId, printId);
  const staged = await stageSupportingFile(tempPath, originalFilename, options);
  try {
    // Answered with the row its commit wrote: nothing read after it can make a save that went through look failed.
    const saved = await withModel(printId, "save-file", (lane) =>
      saveStagedFileIn(lane, userId, printId, staged, contentType, options),
    );
    await markSharedFileRow(saved.id, staged);
    return saved;
  } finally {
    await staged.dispose();
  }
}

/** saveFileFromTemp, answering with the file's row. */
export async function saveFile(
  userId: string,
  printId: string,
  tempPath: string,
  originalFilename: string,
  contentType: string | null | undefined,
  options: SaveFileOptions = {},
): Promise<PrintFile> {
  // Whose it is is checked before the lane (Lane 5), and again in the turn.
  await ownPrint(userId, printId);
  const staged = await stageSupportingFile(tempPath, originalFilename, options);
  try {
    const saved = await withModel(printId, "save-file", (lane) =>
      saveStagedFileIn(lane, userId, printId, staged, contentType, options),
    );
    await markSharedFileRow(saved.id, staged);
    return saved;
  } finally {
    await staged.dispose();
  }
}

export type SaveFileOptions = {
  /** Given for a copy of a file whose role is known, and then a prepared print takes the slot, the one before kept as
   *  a supporting file. Otherwise a sliced file takes the prepared slot only while it's empty, and is kept as a
   *  supporting file when it isn't (D4-J): replacing the model's print is a choice of its own
   *  (modelFileEdits.setModelFileRole). */
  role?: "SUPPORTING" | "PREPARED";
  folder?: string | null;
  /** The key a request named this save by: the same key again answers with the file the first one saved. */
  clientKey?: string;
  /** What was sent, hashed, when it isn't the file itself (a .gltf packed into a GLB): the key's repeat is checked
   *  against it. */
  keyedSha256?: string;
  /** The upload ID the same request would have saved it under as a plate: refused once that store has it, so one key
   *  never names a plate and a supporting file. */
  plateKey?: string;
  /** Where an import found it on the model's site (PrintFile.importedFrom), so a restore can fetch it again. */
  importedFrom?: string | null;
};

/** A shared supporting file is checked against its hash after its turn, as the check reads the whole file (Lane 4), and
 *  the check recorded in a short turn of its own while the row still names that file. Best-effort: the marker only
 *  spares a later check. */
export async function markSharedFileRow(
  rowId: string,
  { shared, contentSha256 }: Pick<StagedFile, "shared" | "contentSha256">,
): Promise<void> {
  if (!shared || !contentSha256) return;
  try {
    const now = await prisma.printFile.findUnique({ where: { id: rowId } });
    if (!now) return;
    const marker = await reuseMarker(managedPrintFilePath(now), true, contentSha256);
    if (!Object.keys(marker).length) return;
    await withModel(now.printId, "reuse-marker", (lane) =>
      lane.tx((tx) => tx.printFile.updateMany({ where: { id: now.id, storagePath: now.storagePath }, data: marker })),
    );
  } catch (error) {
    log.warn("couldn't record that a supporting file shares a stored copy", { file: rowId, error });
  }
}

async function ownPrint(userId: string, printId: string): Promise<Print> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new HttpError(404, "Print not found");
  return print;
}

/** saveFileFromTemp, in a turn of the model's lane: the file is staged in the caller's turn. */
export async function saveFileFromTempIn(
  lane: Lane,
  userId: string,
  printId: string,
  tempPath: string,
  originalFilename: string,
  contentType: string | null | undefined,
  options: SaveFileOptions = {},
): Promise<PrintFile> {
  assertLane(lane, printId);
  await ownPrint(userId, printId);
  const staged = await stageSupportingFile(tempPath, originalFilename, options);
  try {
    return await placeStagedFileIn(lane, userId, printId, staged, contentType, options);
  } finally {
    await staged.dispose();
  }
}

/** A file staged before the turn (stageSupportingFile, Lane 4), placed in it; the caller disposes of it. */
export async function placeStagedFileIn(
  lane: Lane,
  userId: string,
  printId: string,
  staged: StagedFile,
  contentType: string | null | undefined,
  options: SaveFileOptions = {},
): Promise<PrintFile> {
  assertLane(lane, printId);
  const saved = await saveStagedFileIn(lane, userId, printId, staged, contentType, options);
  const { shared, contentSha256 } = staged;
  lane.afterCommit("reuse marker", () => markSharedFileRow(saved.id, { shared, contentSha256 }));
  return saved;
}

/** A supporting file ready to place: its name, the file to rename into place (a stored copy's clone where the admin
 *  setting shares identical files, Staging 6), and what was read of it. */
export type StagedFile = {
  safeName: string;
  file: string;
  size: number;
  contentSha256: string | null;
  shared: boolean;
  metadata: Record<string, unknown> | null;
  /** The hash of the bytes as sent when the save has a key, which a repeat of the key compares; null without one. */
  keyedSha256: string | null;
  dispose: () => Promise<void>;
};

/** The size check, line endings, sharing and a 3MF's print facts, before any turn. The upload itself is the staged file
 *  unless a clone of a stored copy takes its place. */
export async function stageSupportingFile(
  tempPath: string,
  originalFilename: string,
  { role: givenRole, folder, clientKey, keyedSha256: sent }: SaveFileOptions,
): Promise<StagedFile> {
  const safeName = keptFileName(normalizeFileName(originalFilename || "supporting-file"), normalizeFolder(folder));
  const role = givenRole ?? (isPreparedPrintFilename(safeName) ? "PREPARED" : "SUPPORTING");
  // Before normalisation, not after: an oversized upload is refused without anything reading through it.
  if ((await fs.stat(tempPath)).size > IMPORT_MAX_BYTES) {
    throw new HttpError(413, "Related file exceeds size limit");
  }
  // A keyed save's repeat is checked against the bytes sent, so they're hashed before line endings change them, and
  // here, before any turn (Lane 4).
  const keyedSha256 = clientKey ? (sent ?? (await sha256OfRegularFile(tempPath))) : null;
  await normalizeGeneratorScript(tempPath, safeName);
  // Again, since dropping each CRLF's CR leaves the file shorter than it arrived.
  const { size } = await fs.stat(tempPath);
  const clone = await stagingPath("shared");
  let contentSha256: string | null = null;
  let shared = false;
  try {
    ({ contentSha256, shared } = await shareStoredCopy(tempPath, clone, findStoredCopies));
  } catch (err) {
    // Sharing only saves space: stored as usual, with no hash recorded.
    log.warn("couldn't share a stored copy of a supporting file", { error: err });
  }
  const file = shared ? clone : tempPath;
  let metadata: Record<string, unknown> | null = null;
  if (role === "PREPARED" || safeName.toLowerCase().endsWith(".3mf")) {
    metadata = (await inspectPreparedPrint(file, safeName)) as Record<string, unknown> | null;
  }
  return {
    safeName,
    file,
    size,
    contentSha256,
    shared,
    metadata,
    keyedSha256,
    dispose: async () => {
      await fs.rm(clone, { force: true }).catch(() => undefined);
      // The upload goes either way: placed, it was renamed; shared, the clone took its place.
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
    },
  };
}

/** Places a staged supporting file in the model's turn, journalled, and commits its row with the operation (Journal 1,
 *  3). A prepared print it takes the place of is kept as a supporting file. A keyed repeat answers from its receipt
 *  before anything is chosen for it. */
async function saveStagedFileIn(
  lane: Lane,
  userId: string,
  printId: string,
  staged: StagedFile,
  contentType: string | null | undefined,
  { role: givenRole, folder: givenFolder, clientKey, plateKey, importedFrom = null }: SaveFileOptions,
): Promise<PrintFile> {
  const print = await ownPrint(userId, printId);
  const plateKeyed =
    plateKey &&
    (await prisma.plateUploadAttempt.findUnique({
      where: { printId_clientUploadId: { printId, clientUploadId: plateKey } },
    }));
  if (plateKeyed) {
    throw new HttpError(409, "This request's key was already used for a different file", "operation_key_reused");
  }
  let role: "SUPPORTING" | "PREPARED" =
    givenRole ?? (isPreparedPrintFilename(staged.safeName) ? "PREPARED" : "SUPPORTING");
  if (staged.metadata && !givenRole) role = "PREPARED";
  // Only a role given replaces the model's print; one read from the name takes an empty slot (D4-J).
  if (role === "PREPARED" && !givenRole && print.preparedFileId) role = "SUPPORTING";
  const mime = mimeFromContentType(contentType, staged.safeName);
  const folder = normalizeFolder(givenFolder);

  const begun = await beginOp(lane, "add-files", {
    printId,
    userId,
    clientKey,
    fingerprint: staged.keyedSha256 ?? staged.contentSha256,
  });
  if ("replay" in begun) {
    const first = begun.replay as {
      fileId?: string;
      sha256?: string | null;
      filename?: string;
      role?: "SUPPORTING" | "PREPARED";
    } | null;
    // A key names one file: other bytes under it are another file, which a replay would report as saved.
    const sha256 = staged.keyedSha256 ?? staged.contentSha256;
    if (first?.sha256 && sha256 && first.sha256 !== sha256) {
      throw new HttpError(409, "This request's key was already used for a different file", "operation_key_reused");
    }
    const fileId = first?.fileId;
    const saved = fileId ? await prisma.printFile.findFirst({ where: { id: fileId, printId } }) : null;
    if (!saved) throw new HttpError(409, "The file this request saved before has gone since", "operation_result_gone");
    // Answered as the first request was: a rename or another print made since doesn't change what it saved.
    return { ...saved, filename: first?.filename ?? saved.filename, role: first?.role ?? saved.role };
  }
  const { op } = begun;
  let placed: string;
  let safeName: string;
  try {
    // A prepared print it replaces becomes a supporting file, so it's looked at first.
    if (role === "PREPARED") await assertPreparedStillThere(printId);
    safeName = await availableFilename(printId, staged.safeName, folder);
    const storagePath = await renderPrintFileStoragePath(print, safeName, folder);
    placed = await place(op, staged.file, [path.join(STORAGE, storagePath)]);
  } catch (err) {
    // A placement that couldn't be taken back is the model's next turn to settle: answered as that (503), not as saved
    // or lost.
    throw await abandon(op, err);
  }
  const placedPath = path.relative(STORAGE, placed);
  const saved = await commit(
    op,
    async (tx) => {
      const created = await tx.printFile.create({
        data: {
          printId,
          filename: safeName,
          folder,
          mime,
          role,
          storagePath: placedPath,
          size: staged.size,
          contentSha256: staged.contentSha256,
          metadata: (staged.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
          importedFrom,
        },
      });
      // The print before it, if any, stays as a supporting file.
      if (role === "PREPARED") await makePreparedPrint(tx, printId, created.id);
      return created;
    },
    {
      result: (created) => ({
        fileId: created.id,
        sha256: staged.keyedSha256 ?? staged.contentSha256,
        filename: created.filename,
        role,
      }),
      reread: async () => {
        const created = await prisma.printFile.findFirst({ where: { printId, storagePath: placedPath } });
        if (!created) throw new Error("The saved file's row is gone");
        return created;
      },
    },
  );
  return saved;
}

/** Refuses a removal of some of the model's files or a rename of one that would leave a model with no plates nothing to
 *  stand on (P0 1): its last scripts or CAD files deleted, or the last renamed to something else (".box.scad" is junk).
 *  Read in the model's turn, so no other change takes the second-last meanwhile. */
async function refuseLosingLastStanding(
  printId: string,
  change: { removing: ReadonlySet<string> } | { renaming: string; to: string },
): Promise<void> {
  const [plates, files] = await Promise.all([
    prisma.plate.findMany({ where: { printId }, select: { id: true, filename: true, position: true } }),
    prisma.printFile.findMany({ where: { printId }, select: { id: true, filename: true, role: true, folder: true } }),
  ]);
  if (plates.length) return;
  const after =
    "removing" in change
      ? files.filter((file) => !change.removing.has(file.id))
      : files.map((file) => (file.id === change.renaming ? { ...file, filename: change.to } : file));
  if (standAloneFiles({ plates, files }).length && !standAloneFiles({ plates, files: after }).length) {
    throw new HttpError(
      409,
      "A model with no plates keeps its last script or CAD file; delete the model instead",
      "last_stand_alone_file",
    );
  }
}

/** Renames one of the model's supporting files or its prepared print in a turn of its lane, keeping its extension: its
 *  file moves to where the new name puts it and its row changes in the same operation (Journal 1, 3). A name another of
 *  the model's files in its folder has gets a number; one of Thingport's own is kept apart (keptFileName). */
export async function renameFileRowIn(lane: Lane, record: PrintFile, name: string): Promise<PrintFile> {
  return (await renameFileMovingIn(lane, record, name)).renamed;
}

/** renameFileRowIn, with what its move did: "stayed" for a file left where it was. */
export async function renameFileMovingIn(
  lane: Lane,
  record: PrintFile,
  name: string,
): Promise<{ renamed: PrintFile; moved: Moved | "stayed" }> {
  assertLane(lane, record.printId);
  const { printId } = record;
  if (!preservesFileExtension(record.filename, name)) throw new HttpError(400, "Keep the file's original extension");
  const target = keptFileName(normalizeFileName(name), record.folder);
  if (target === record.filename) return { renamed: record, moved: "stayed" };
  if (record.role === "SUPPORTING") await refuseLosingLastStanding(printId, { renaming: record.id, to: target });
  // Its own name aside, against every other file of its folder: a case-only change keeps its spelling while it's free.
  const filename = await availableFilename(printId, target, record.folder, { fileId: record.id });
  const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
  const storagePath = await printFileStoragePathFor(print, { ...record, printFileId: record.id }, filename);
  return moveFileRowIn(lane, record, print.userId, filename, storagePath);
}

/** A file's name and place put back as they were, after a change in the same turn failed: no number, as the place was
 *  its own a moment ago. */
export async function putFileBackIn(
  lane: Lane,
  record: PrintFile,
  was: Pick<PrintFile, "filename" | "storagePath">,
  landed?: Stamp,
): Promise<PrintFile> {
  assertLane(lane, record.printId);
  const print = await prisma.print.findUniqueOrThrow({ where: { id: record.printId } });
  // Only the file the change moved there (`landed`): another put in its place since stays, and the put-back fails.
  // Known by its inode, size and modified time: a move the failed change made and undid since renamed it, which moved
  // its change time.
  const file = landed && { ino: landed.ino, size: landed.size, mtimeNs: landed.mtimeNs };
  return (await moveFileRowIn(lane, record, print.userId, was.filename, was.storagePath, file)).renamed;
}

/** Moves a file to `storagePath` under `filename`, its row switched in the same operation. */
async function moveFileRowIn(
  lane: Lane,
  record: PrintFile,
  userId: string,
  filename: string,
  storagePath: string,
  expected?: Stamp,
): Promise<{ renamed: PrintFile; moved: Moved | "stayed" }> {
  const { printId } = record;
  const from = managedPrintFilePath(record);
  const to = path.join(STORAGE, storagePath);

  const begun = await beginOp(lane, "rename-file", { printId, userId });
  if ("replay" in begun) throw new Error("A rename has no key to replay");
  const { op } = begun;
  let moved: Moved | "stayed";
  try {
    // Staying where it is (two long names cut to one place), it's looked at as a move would look at it.
    const found = from === to ? await stayed(from) : await move(op, from, to, expected);
    if (found === "missing") {
      throw new HttpError(409, "The file is missing from storage", "file_missing");
    }
    moved = "was" in found ? found : "stayed";
    // The last look before the commit, after the folders' syncs: no row is written for a file that isn't there, or
    // isn't the one the move landed (or found staying), as the row keeps what was known of that (Journal 1, Fs 3).
    const landed = "was" in found ? found.now : found;
    const now = await entryState(to, "rename.look");
    if (now.state !== "file") throw new HttpError(409, "The file is missing from storage", "file_missing");
    if (
      now.ino !== landed.ino ||
      now.size !== landed.size ||
      now.mtimeNs !== landed.mtimeNs ||
      (landed.ctimeNs !== undefined && now.ctimeNs !== landed.ctimeNs)
    ) {
      throw new HttpError(409, "The file changed while it was being renamed; try again", "file_changed");
    }
  } catch (err) {
    throw await abandon(op, err);
  }
  const renamed = await commit(
    op,
    (tx) =>
      tx.printFile.update({
        where: { id: record.id },
        data: {
          filename,
          storagePath,
          ...bytesAfter(moved, record),
          // What was read of a prepared print is of the bytes before a write as it moved (Fs 3).
          ...(moved !== "stayed" && moved.rewritten ? { metadata: Prisma.DbNull } : {}),
        },
      }),
    { reread: async () => prisma.printFile.findUniqueOrThrow({ where: { id: record.id } }) },
  );
  if (from !== to) await pruneEmptyStorageDirs(path.dirname(from)).catch(() => undefined);
  return { renamed, moved };
}

/** Makes one of the model's files beside its plates its prepared print, keeping the one before as a supporting file, or
 *  its prepared print a supporting file, emptying the slot, in a turn of its lane. Only a sliced file can be the print:
 *  one by its name, or one whose facts were read (`facts`, kept on its row while it's still the file read). Its file
 *  stays where it is. */
export async function setFileRoleIn(
  lane: Lane,
  record: PrintFile,
  role: "SUPPORTING" | "PREPARED",
  facts: ReadFacts | null,
): Promise<PrintFile> {
  assertLane(lane, record.printId);
  const { printId } = record;
  // The one it replaces first, as it becomes a supporting file, so the look at this one below is the last before the
  // change and decides both whether it's there and whether it's sliced.
  if (role === "PREPARED") await assertPreparedStillThere(printId, record.id);
  // Either way, a file that isn't there keeps its row as it is: not following a link, as one is no file of the
  // model's, and a disk that can't answer throws (Fs 1).
  const now = await entryState(managedPrintFilePath(record), "rename.look");
  if (now.state !== "file") throw new HttpError(409, "The file is missing from storage", "file_missing");
  if (role === "SUPPORTING") {
    return lane.tx(async (tx) => {
      await tx.print.updateMany({ where: { id: printId, preparedFileId: record.id }, data: { preparedFileId: null } });
      return tx.printFile.update({ where: { id: record.id }, data: { role: "SUPPORTING" } });
    });
  }
  // The same look decides both: a print that isn't there can't take the slot from one that is, and its facts are kept
  // only while it's the file they were read from (inode, size and modified time, and change time where it's known).
  const same = !!facts && readFrom(now, facts);
  const metadata = same ? facts.metadata : null;
  if (!isPreparedPrintFilename(record.filename) && !metadata) {
    throw new HttpError(400, "Only a sliced file can be the model's prepared print", "not_sliced");
  }
  // Not the file its facts were read from (written over since, or not there when they were read): its hash may be of
  // other bytes too, for the backfill to read again. Its size stays the one it was saved with.
  const writtenOver = !same;
  return lane.tx(async (tx) => {
    // What was read of it now, or nothing: what its row held may be of bytes written over since (Fs 3).
    await tx.printFile.update({
      where: { id: record.id },
      data: {
        metadata: metadata ? (metadata as Prisma.InputJsonValue) : Prisma.DbNull,
        ...(writtenOver ? { contentSha256: null } : {}),
      },
    });
    await makePreparedPrint(tx, printId, record.id);
    return tx.printFile.findUniqueOrThrow({ where: { id: record.id } });
  });
}

/** The model's prepared print, unless it's `incoming`, looked at before another takes its place: one that isn't there,
 *  a link included, keeps it, as its own role change would (Fs 1). Called in the model's turn, before anything is
 *  placed. */
export async function assertPreparedStillThere(printId: string, incoming?: string): Promise<void> {
  const print = await prisma.print.findUnique({ where: { id: printId }, select: { preparedFileId: true } });
  if (!print?.preparedFileId || print.preparedFileId === incoming) return;
  const current = await prisma.printFile.findUnique({ where: { id: print.preparedFileId } });
  if (!current) return;
  if ((await entryState(managedPrintFilePath(current), "rename.look")).state !== "file") {
    throw new HttpError(409, "The model's prepared print is missing from storage", "file_missing");
  }
}

/** Makes the file the model's prepared print, keeping the one before as a supporting file. */
export async function makePreparedPrint(tx: Prisma.TransactionClient, printId: string, fileId: string): Promise<void> {
  const print = await tx.print.findUniqueOrThrow({ where: { id: printId }, select: { preparedFileId: true } });
  if (print.preparedFileId && print.preparedFileId !== fileId) {
    await tx.printFile.update({ where: { id: print.preparedFileId }, data: { role: "SUPPORTING" } });
  }
  await tx.printFile.update({ where: { id: fileId }, data: { role: "PREPARED" } });
  await tx.print.update({ where: { id: printId }, data: { preparedFileId: fileId } });
}

export async function deleteSupportingFile(userId: string, printId: string, fileId: string): Promise<Print> {
  await ownPrint(userId, printId);
  return withModel(printId, "delete-file", (lane) => deleteSupportingFileIn(lane, printId, fileId));
}

/** deleteSupportingFile, in a turn of the model's lane, whose owner was checked before it. */
export async function deleteSupportingFileIn(lane: Lane, printId: string, fileId: string): Promise<Print> {
  await deleteSupportingFilesIn(lane, printId, [fileId]);
  return prisma.print.findUniqueOrThrow({ where: { id: printId } });
}

/** Deletes some of the model's supporting files at once, in a turn of its lane: all of them or, refused, none. A model
 *  with no plates keeps a script or CAD source to stand on (P0 1). Hands back the rows that went. */
export async function deleteSupportingFilesIn(
  lane: Lane,
  printId: string,
  fileIds: readonly string[],
): Promise<PrintFile[]> {
  assertLane(lane, printId);
  const ids = new Set(fileIds);
  const records = await prisma.printFile.findMany({ where: { id: { in: [...ids] }, printId, role: "SUPPORTING" } });
  if (!ids.size || records.length !== ids.size) throw new HttpError(404, "Supporting file not found");
  await refuseLosingLastStanding(printId, { removing: ids });
  // The files go once the rows' removal commits (Journal 5).
  await removeWithRows(lane, printId, "delete-file", records.map(managedPrintFilePath), (tx) =>
    tx.printFile.deleteMany({ where: { id: { in: [...ids] } } }),
  );
  return records;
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
export async function printFileThere(row: Pick<PrintFile, "storagePath">, site: StorageSite): Promise<boolean> {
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
export async function removeMissingPrintFiles(printId: string): Promise<void> {
  await withModel(printId, "drop-missing-files", (lane) => removeMissingPrintFilesIn(lane, printId));
}

/** Resets a model's author and source, so it reads as its owner's own upload, in its turn: its files' places on the site
 *  go too, as a source linked later is another model, which no restore asks. */
export async function resetPrintSource(printId: string): Promise<void> {
  await withModel(printId, "reset-source", (lane) =>
    lane.tx(async (tx) => {
      await tx.print.update({
        where: { id: printId },
        data: { authorId: null, creator: null, sourceProvider: null, sourceExternalId: null },
      });
      await tx.printFile.updateMany({ where: { printId }, data: { importedFrom: null } });
    }),
  );
}
/** removeMissingPrintFiles, in a turn of the model's lane. A row in `spare` stays even when its file is gone, and those
 *  are answered: what a model with no plates stands on, which a repair stores into rather than drops (P0 3). Given
 *  `strict`, a file the disk can't answer for throws before any row is dropped. */
export async function removeMissingPrintFilesIn(
  lane: Lane,
  printId: string,
  spare: ReadonlySet<string> = new Set(),
  { strict = false, dropped: said }: { strict?: boolean; dropped?: string[] } = {},
): Promise<PrintFile[]> {
  assertLane(lane, printId);
  // Rows read, looked at and dropped in the model's turn: its moves take the turn too, so no path read here is one a
  // file has just left.
  const rows = await prisma.printFile.findMany({ where: { printId }, orderBy: { id: "asc" } });
  const gone: PrintFile[] = [];
  for (const row of rows) {
    if (row.storagePath === PENDING_STORAGE_PATH) continue;
    try {
      if (!(await printFileThere(row, "repair.sweep"))) gone.push(row);
    } catch (error) {
      // A removal the owner asked for (`strict`) stops there, before it drops anything (Fs 1).
      if (strict) throw error;
      log.warn("couldn't look at a repaired model's file, so its row stays", { print: printId, file: row.id, error });
    }
  }
  const dropped = gone.filter((row) => !spare.has(row.id));
  if (dropped.length) {
    // With the model's revision, which no turn's commit raises here; raised as every turn raises it, leaving updatedAt.
    await prisma.$transaction(async (tx) => {
      await tx.printFile.deleteMany({ where: { id: { in: dropped.map((row) => row.id) } } });
      await raiseRevision(tx, [printId]);
    });
    said?.push(...dropped.map((row) => row.id));
    for (const row of dropped) {
      const where = printFilePathOrNull(row);
      if (where) await pruneEmptyStorageDirs(path.dirname(where));
    }
  }
  return gone.filter((row) => spare.has(row.id));
}

/** Stores a file into the row of one whose file is gone, in the model's turn: placed where the row's name puts it now and
 *  the row pointed at it in the operation's commit, so the row never leaves. That is how a repair gives a model with no
 *  plates back what it stands on: no failure, the database's included, leaves it standing on nothing, which the scan
 *  would pass over (P0 3). The row keeps its id, name, folder and role. */
export async function refillFileRowIn(
  lane: Lane,
  userId: string,
  printId: string,
  row: PrintFile,
  tempPath: string,
  contentType: string | null | undefined,
): Promise<PrintFile> {
  assertLane(lane, printId);
  const print = await ownPrint(userId, printId);
  const staged = await stageSupportingFile(tempPath, row.filename, { folder: row.folder });
  try {
    const begun = await beginOp(lane, "repair", { printId, userId });
    if ("replay" in begun) throw new Error("An unkeyed operation answered as a replay");
    const { op } = begun;
    let placed: string;
    try {
      const storagePath = await printFileStoragePathFor(
        print,
        { ...row, printFileId: row.id, refill: true },
        row.filename,
      );
      placed = await place(op, staged.file, [path.join(STORAGE, storagePath)]);
    } catch (err) {
      // A placement that couldn't be taken back may still sit at the row's place, where it would count as stored until
      // the model's next turn settles it.
      throw await abandon(op, err);
    }
    const marker = await reuseMarker(placed, staged.shared, staged.contentSha256);
    const placedPath = path.relative(STORAGE, placed);
    return await commit(
      op,
      async (tx) => {
        const { count } = await tx.printFile.updateMany({
          where: { id: row.id, printId, storagePath: row.storagePath },
          data: {
            storagePath: placedPath,
            size: staged.size,
            mime: mimeFromContentType(contentType, row.filename),
            contentSha256: staged.contentSha256,
            // The old file's sharing marker described a file that's gone.
            reuseIno: null,
            reuseCtimeNs: null,
            ...marker,
            metadata: staged.metadata ? (staged.metadata as Prisma.InputJsonValue) : Prisma.DbNull,
          },
        });
        // Only the row as it was read: one changed since is another row's business, and the placement is taken back.
        if (count !== 1) throw new Error("The row to store into changed");
        return tx.printFile.findUniqueOrThrow({ where: { id: row.id } });
      },
      {
        reread: async () => {
          const refilled = await prisma.printFile.findFirst({ where: { id: row.id, storagePath: placedPath } });
          if (!refilled) throw new Error("The refilled file's row is gone");
          return refilled;
        },
      },
    );
  } finally {
    await staged.dispose();
  }
}

export async function deletePreparedFile(userId: string, printId: string, fileId?: string): Promise<Print> {
  if (!(await prisma.print.count({ where: { id: printId, userId } })))
    throw new HttpError(404, "No prepared print file");
  return withModel(printId, "delete-prepared", (lane) => deletePreparedFileIn(lane, printId, fileId));
}

/** deletePreparedFile, in a turn of the model's lane, whose owner was checked before it. With `fileId`, only while
 *  that file is still the print: a role change landing first leaves every file as it is. */
export async function deletePreparedFileIn(lane: Lane, printId: string, fileId?: string): Promise<Print> {
  assertLane(lane, printId);
  const print = await prisma.print.findUnique({ where: { id: printId } });
  if (!print) throw new HttpError(404, "No prepared print file");
  // Asked for by id, an emptied slot is a change landing first too.
  if (fileId !== undefined && print.preparedFileId !== fileId) {
    throw new HttpError(409, "That file isn't the model's prepared print any more", "not_prepared");
  }
  if (!print.preparedFileId) throw new HttpError(404, "No prepared print file");
  const record = await prisma.printFile.findUnique({ where: { id: print.preparedFileId } });
  if (!record || record.printId !== printId || record.role !== "PREPARED") {
    throw new HttpError(404, "No prepared print file");
  }
  await removeWithRows(lane, printId, "delete-prepared", [managedPrintFilePath(record)], async (tx) => {
    await tx.print.update({ where: { id: printId }, data: { preparedFileId: null } });
    await tx.printFile.delete({ where: { id: record.id } });
  });
  return prisma.print.findUniqueOrThrow({ where: { id: printId } });
}

/** At start-up: a model's rows left at the placeholder path a save started from before files came first (Journal 1),
 *  which name no file. Their model's turn; how many went. */
export function dropPendingRows(printId: string): Promise<number> {
  return withModel(printId, "drop-pending", async () => {
    const { count } = await prisma.printFile.deleteMany({ where: { printId, storagePath: PENDING_STORAGE_PATH } });
    return count;
  });
}
