import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Plate, Print, PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { isJunk, keptFileName, normalizeFileName } from "../files/names";
import { LEGACY, type FileRole } from "../files/kinds";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { entryState } from "../modelFiles/storageFs";
import { assertLane, withModel, type Lane } from "../modelFiles/lane";
import { inspectPreparedPrint, isPreparedPrintFilename } from "./preparedPrint";
import {
  addPlatesToPrint,
  canBePlate,
  fileToPlateIn,
  plateToFileIn,
  renamePlateIn,
  factsMoved,
  factsStill,
  readFrom,
  sniffPlateAfter,
  type ReadFacts,
} from "./printCreation";
import {
  assertPreparedStillThere,
  managedPrintFilePath,
  putFileBackIn,
  renameFileMovingIn,
  renameFileRowIn,
  saveFile,
  setFileRoleIn,
} from "./printFileService";
import { managedPlatePath } from "./printService";
import { withGltfPacked, type UploadedFile } from "./uploadService";
import { gltfReferencedFiles, isGltfName } from "./gltfPacker";
import { sha256OfRegularFile } from "./fileReuse";

// A model's files changed by one request each, as its page, the REST API and the MCP tools do it: an addition answers
// for each file, any file renames, and what a file is to its model (a plate, a supporting file or the prepared print)
// changes on its own.

const log = createLogger("model-files");

/** What an added file is asked to be: a plate, or a file kept beside the plates. */
export type AddAs = "plate" | "supporting";

/** A file that couldn't be added, and why. */
export type FailedFile = { name: string; ok: false; status: number; error: string; code?: string };

/** One file's answer. */
export type AddedFile = { name: string; ok: true; id: string; filename: string; kind: FileRole } | FailedFile;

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

/** additionRole, with an unroled 3MF read for what it holds: one with G-code in it is a print whatever its name, so it
 *  goes beside the plates, as the model's prepared print while it has none (D4-J). */
async function roleOfAddition(filePath: string, name: string, as?: AddAs): Promise<AddAs> {
  const role = additionRole(name, as);
  const kept = normalizeFileName(name);
  if (as || role !== "plate" || path.extname(kept).toLowerCase() !== ".3mf") return role;
  return (await inspectPreparedPrint(filePath, kept)) ? "supporting" : "plate";
}

/** What a file's keys were used as before, if they were: a plate (its upload ID) or a file beside the plates (its
 *  operation key). */
async function keyUsedAs(printId: string, keys: ReturnType<typeof keysOf>): Promise<AddAs | null> {
  const plate = await prisma.plateUploadAttempt.findUnique({
    where: { printId_clientUploadId: { printId, clientUploadId: keys.uploadId } },
    select: { printId: true },
  });
  if (plate) return "plate";
  const file = await prisma.modelOperation.findUnique({ where: { clientKey: keys.clientKey }, select: { id: true } });
  return file ? "supporting" : null;
}

/** Whether a file's keys were used by a try that failed, so saved nothing: a plate's upload that failed, or a file's
 *  operation that was aborted. */
async function keyFailed(printId: string, keys: ReturnType<typeof keysOf>): Promise<boolean> {
  const plate = await prisma.plateUploadAttempt.findUnique({
    where: { printId_clientUploadId: { printId, clientUploadId: keys.uploadId } },
    select: { status: true },
  });
  if (plate) return plate.status === "failed";
  const file = await prisma.modelOperation.findUnique({
    where: { clientKey: keys.clientKey },
    select: { status: true },
  });
  return file?.status === "ABORTED";
}

/** The keys a request's `opId` gives each of its files, so a retry answers with what the first one saved. */
function keysOf(userId: string, printId: string, opId: string, at: number) {
  const hash = crypto.createHash("sha256").update(`${userId}:${printId}:${opId}:${at}`).digest("hex");
  return { uploadId: hash.slice(0, 32), clientKey: `files:${hash}` };
}

/** Whether a file's failure leaves it unknown whether it was saved: a server error, a timeout, or the same request's
 *  first try still under way, which can still save it. */
export function outcomeUnknown(result: { status: number; code?: string }): boolean {
  return result.status >= 500 || result.status === 408 || result.code === "operation_in_progress";
}

/** How much an answer says of a file: saved, then not known whether it was, then refused. */
function answerRank(answer: AddedFile): number {
  if (answer.ok) return 2;
  return outcomeUnknown(answer) ? 1 : 0;
}

/** A file's failure as it's answered: an HttpError's status and code, anything else a 500 (its outcome unknown). */
export function failedFile(name: string, error: unknown): FailedFile {
  if (error instanceof HttpError) {
    return { name, ok: false, status: error.status, error: error.message, ...(error.code ? { code: error.code } : {}) };
  }
  log.warn("couldn't add a file to a model", { name, error });
  return { name, ok: false, status: 500, error: "The file couldn't be saved" };
}

/**
 * Adds files to one of the user's models, each on its own: a file that can't be saved is answered as such and the
 * others still go in. A .gltf is packed with the files it names first, and junk (isJunk) is answered as left out. With `opId`, the same request again (the same
 * files in the same order) answers with what the first one saved instead of adding them twice.
 */
export async function addModelFiles(
  userId: string,
  printId: string,
  uploads: (UploadedFile & { as?: AddAs; keyAt?: number })[],
  { opId }: { opId?: string } = {},
): Promise<AddedFile[]> {
  if (!(await prisma.print.count({ where: { id: printId, userId } }))) throw new HttpError(404, "Print not found");
  // Each answer at its upload's place, so the first upload's is first.
  const answers = new Map<number, AddedFile>();
  // Read by their names as they'll be kept, so " .DS_Store " is junk and "scene.gltf " a scene; answered by the names
  // they were sent as.
  // A leading "./" names the folder it's sent from, not part of the name: "./part.stl" isn't "._part.stl".
  const named = uploads.map((file) => ({
    ...file,
    originalname: normalizeFileName(file.originalname.replace(/^(?:\.[\\/])+/, "")),
  }));
  const atOf = new Map(named.map((file, at) => [file, at]));
  // What a computer leaves among files is left out, as an upload and the consume folder leave it.
  // Each part of its path too, as it'll be kept: "a/ .gltf " is "a/.gltf".
  const keptParts = (sent: string) =>
    sent
      .replace(/\\/g, "/")
      .split("/")
      .map((part) => (part && part !== "." && part !== ".." ? normalizeFileName(part) : part))
      .join("/");
  const kept = named.filter((file, at) => {
    const sent = uploads[at].originalname;
    if (!isJunk(sent) && !isJunk(keptParts(sent)) && !isJunk(file.originalname)) return true;
    answers.set(at, {
      name: uploads[at].originalname,
      ok: false,
      status: 400,
      error: "A file a computer leaves beside others, left out",
      code: "junk",
    });
    return false;
  });
  const { files, glbs, partsOf, sentOf, unpacked } = await packEach(
    kept,
    atOf,
    (file) => uploads[atOf.get(file)!].originalname,
    answers,
    !!opId,
  );
  try {
    // The files a scene took that an earlier try of this request saved on their own answer from their own receipts.
    const replayed = new Set<(typeof files)[number]>();
    if (opId) {
      const keyOf = (file: (typeof files)[number]) => {
        const at = atOf.get(file)!;
        return keysOf(userId, printId, opId, uploads[at].keyAt ?? at);
      };
      // A scene an earlier try saved, or is saving, that can't be packed this time: the files it names went in with it,
      // so they're answered as it is now, not saved again beside it. One whose try failed saved none of them.
      const held = new Set<(typeof files)[number]>();
      for (const [gltf, parts] of unpacked) {
        if (!(await keyUsedAs(printId, keyOf(gltf))) || (await keyFailed(printId, keyOf(gltf)))) continue;
        const answer = answers.get(atOf.get(gltf)!)!;
        for (const part of parts) {
          held.add(part);
          // Two scenes that share it: not known over refused, as the parts of scenes that went in are answered.
          const partAt = atOf.get(part)!;
          const was = answers.get(partAt);
          if (!was || (!was.ok && answerRank(answer) >= answerRank(was))) {
            answers.set(partAt, { ...answer, name: uploads[partAt].originalname });
          }
        }
      }
      for (const part of new Set([...[...partsOf.values()].flat(), ...held])) {
        if (await keyUsedAs(printId, keyOf(part))) replayed.add(part);
      }
      const now = [...files.filter((file) => !held.has(file)), ...replayed];
      files.splice(0, files.length, ...new Set(now));
      files.sort((a, b) => atOf.get(a)! - atOf.get(b)!);
    }
    for (const file of files) {
      const at = atOf.get(file)!;
      const name = file.originalname;
      // Answered by the name it was sent as: a packed scene by its .gltf's.
      const sent = uploads[at].originalname;
      // Keyed by its place in the request as it was sent, which a caller's filtering before here can't shift.
      const keys = opId ? keysOf(userId, printId, opId, uploads[at].keyAt ?? at) : undefined;
      let answer: AddedFile;
      try {
        // A packed scene's repeat is checked against its .gltf as sent and what it packed to: either differing is
        // other bytes.
        const gltfSent = sentOf.get(file);
        const sentSha256 =
          keys && gltfSent
            ? crypto
                .createHash("sha256")
                .update(`${gltfSent}:${await sha256OfRegularFile(file.path)}`)
                .digest("hex")
            : undefined;
        // A key used before goes the way it went then, so its check of the bytes is the one that saved them.
        const usedAs = keys ? await keyUsedAs(printId, keys) : null;
        if ((usedAs ?? (await roleOfAddition(file.path, name, file.as))) === "plate") {
          const filename = normalizeFileName(name);
          const [plate] = await addPlatesToPrint(userId, printId, [
            {
              filename,
              mime: mimeFromContentType(file.mimetype, filename),
              tempFilePath: file.path,
              clientUploadId: keys?.uploadId,
              submittedSha256: sentSha256,
              fileKey: keys?.clientKey,
            },
          ]);
          answer = { name: sent, ok: true, id: plate.id, filename: plate.filename, kind: "plate" };
        } else {
          const saved = await saveFile(userId, printId, file.path, name, file.mimetype, {
            // Asked for as a supporting file, a sliced one stays one.
            ...(file.as === "supporting" ? { role: "SUPPORTING" as const } : {}),
            clientKey: keys?.clientKey,
            keyedSha256: sentSha256,
            plateKey: keys?.uploadId,
          });
          answer = { name: sent, ok: true, id: saved.id, filename: saved.filename, kind: roleOf(saved) };
        }
      } catch (error) {
        answer = failedFile(sent, error);
      }
      answers.set(at, answer);
      // The files a scene was packed with are answered as it is.
      // A part in a scene that went in is in, whatever another scene that shares it does.
      for (const part of partsOf.get(file) ?? []) {
        // One with a receipt of its own answers from it, an error too.
        if (replayed.has(part)) continue;
        const partAt = atOf.get(part)!;
        // Saved over not known, and not known over refused: a part another scene may have saved stays one to try
        // again with the same key, though a later scene is refused.
        const was = answers.get(partAt);
        if (!was || (!was.ok && answerRank(answer) >= answerRank(was))) {
          answers.set(partAt, { ...answer, name: uploads[partAt].originalname });
        }
      }
    }
    // Each by the name it was sent as.
    return [...answers.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([at, answer]) => ({ ...answer, name: uploads[at].originalname }));
  } finally {
    await Promise.all(glbs.map((glb) => fs.rm(glb, { force: true }).catch(() => undefined)));
  }
}

/** Each .gltf among `files` packed on its own with the files it names, so one that can't be is answered as such and
 *  the rest go on. A .glb takes its .gltf's place among the answers; the files it took are its `partsOf`. */
async function packEach<T extends UploadedFile>(
  files: T[],
  atOf: Map<T, number>,
  sentName: (file: T) => string,
  answers: Map<number, AddedFile>,
  keyed: boolean,
): Promise<{ files: T[]; glbs: string[]; partsOf: Map<T, T[]>; sentOf: Map<T, string>; unpacked: Map<T, T[]> }> {
  // Packed under the names they were sent as, which a scene names them by and a kept name may have changed; a scene
  // whose name sent doesn't read as a .gltf (a trailing space) is packed under its kept file name, in the folder it
  // was sent in, which its files are found from.
  const asSent = new Map(
    files.map((file) => {
      const sent = sentName(file);
      let name = sent;
      if (isGltfName(file.originalname) && !isGltfName(sent)) {
        const folder = path.posix.dirname(sent.replace(/\\/g, "/"));
        const base = normalizeFileName(path.posix.basename(sent.replace(/\\/g, "/")));
        name = folder === "." ? base : `${folder}/${base}`;
      }
      return [file, { ...file, originalname: name }] as const;
    }),
  );
  const sentFile = (file: T) => asSent.get(file)!;
  // Each scene finds its files among all the others: two scenes can share a buffer or a texture.
  const others = files.filter((file) => !isGltfName(file.originalname));
  const used = new Set<T>();
  const out: T[] = [];
  const glbs: string[] = [];
  const partsOf = new Map<T, T[]>();
  const sentOf = new Map<T, string>();
  // Each .gltf that couldn't be packed, with the files it names.
  const unpacked = new Map<T, T[]>();
  for (const gltf of files.filter((file) => isGltfName(file.originalname))) {
    try {
      // The .gltf as sent, which packing writes out again: read only for a keyed request's repeat to be told by.
      const sent = keyed ? await sha256OfRegularFile(gltf.path) : undefined;
      // A caller's names, which may have lost their folders.
      // That scene alone: a file the batch keeps as one of the files packs as none, whatever its name sent reads as.
      const packed = await withGltfPacked([sentFile(gltf), ...others.map(sentFile)], {
        looseNames: true,
        scenePath: gltf.path,
      });
      glbs.push(...packed.glbs);
      const sentOthers = new Set(others.map(sentFile));
      const made = packed.files.find((file) => !sentOthers.has(file));
      if (made) {
        // Kept under a kept name, as every file is.
        const glb = { ...made, originalname: normalizeFileName(made.originalname) };
        const parts = others.filter((file) => !packed.files.includes(sentFile(file)));
        for (const part of parts) used.add(part);
        atOf.set(glb, atOf.get(gltf)!);
        partsOf.set(glb, parts);
        if (sent) sentOf.set(glb, sent);
        out.push(glb);
      }
    } catch (error) {
      answers.set(atOf.get(gltf)!, failedFile(gltf.originalname, error));
      const packables = others.map((file) => ({ name: sentFile(file).originalname, path: file.path, file }));
      // Read as packing reads them.
      const named = await gltfReferencedFiles(
        packables,
        { name: sentFile(gltf).originalname, path: gltf.path, file: gltf },
        { looseNames: true },
      );
      unpacked.set(
        gltf,
        named.map((one) => one.file),
      );
    }
  }
  // A file a scene took is in it, not kept beside it as well.
  const left = others.filter((file) => !used.has(file));
  return {
    files: [...out, ...left].toSorted((a, b) => atOf.get(a)! - atOf.get(b)!),
    glbs,
    partsOf,
    sentOf,
    unpacked,
  };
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
  await ownPrint(userId, printId);
  if (!name.trim()) throw new HttpError(400, "A file needs a name");
  await fileOf(printId, fileId);
  return withModel(printId, "rename-file", (lane) => renameIn(lane, printId, fileId, name));
}

/** renameModelFile, in a turn of the model's lane the caller holds. */
async function renameIn(lane: Lane, printId: string, fileId: string, name: string): Promise<ChangedFile> {
  const found = await fileOf(printId, fileId);
  if (found.plate) {
    const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
    return { id: fileId, filename: await renamePlateIn(lane, print, fileId, name), kind: "plate" };
  }
  return renameFileIn(lane, printId, fileId, name);
}

async function renameFileIn(lane: Lane, printId: string, fileId: string, name: string): Promise<ChangedFile> {
  assertLane(lane, printId);
  // Read again in the turn: a rename or role change may have gone first.
  const { file } = await fileOf(printId, fileId);
  if (!file) throw new HttpError(404, "File not found");
  const renamed = await renameFileRowIn(lane, file, name);
  return { id: renamed.id, filename: renamed.filename, kind: roleOf(renamed) };
}

/** Renames a file, or changes what it is, or both: the role change is checked first, so a request it would refuse
 *  renames nothing. A plate leaving the plates goes to its new name in the role change's own operation; a file
 *  refused after its rename (a disk failing) gets its name back. */
export async function changeModelFile(
  userId: string,
  printId: string,
  fileId: string,
  change: { name?: string; role?: FileRole },
): Promise<ChangedFile | undefined> {
  if (change.name === undefined) {
    return change.role === undefined ? undefined : setModelFileRole(userId, printId, fileId, change.role);
  }
  if (change.role === undefined) return renameModelFile(userId, printId, fileId, change.name);
  const { name, role } = change;
  await ownPrint(userId, printId);
  if (!name.trim()) throw new HttpError(400, "A file needs a name");
  const facts = role === "prepared" ? await factsBefore(await fileOf(printId, fileId)) : null;
  // One turn, so nothing else changes the model between the check, the rename and the role change: only a disk
  // failing the change after the rename can refuse it, and then the name is put back in the same turn.
  const { changed, plate } = await withModel(printId, "change-file", async (lane) => {
    const before = await fileOf(printId, fileId);
    // A role it has already is no change, as it is sent alone: only the rename is made, never refused by a check the
    // file needn't pass again.
    if (before.plate ? role === "plate" : roleOf(before.file) === role) {
      return { changed: await renameIn(lane, printId, fileId, name), plate: null };
    }
    // Checked as it will be named, as the writer checks it after the rename: a name the role can't take (a junk one,
    // for a plate) renames nothing.
    const kept = keptFileName(normalizeFileName(name), (before.plate ?? before.file).folder);
    await checkRole(
      printId,
      before.plate ? { plate: { ...before.plate, filename: kept } } : { file: { ...before.file, filename: kept } },
      role,
      facts,
    );
    // The prepared print it would replace too, so a refusal for it renames nothing; the writer looks again after.
    if (role === "prepared") await assertPreparedStillThere(printId, fileId);
    if (before.plate) return roleIn(lane, printId, fileId, role, facts, name);
    // Its facts follow it through the rename's move: the same file, or across disks the copy made of it.
    const { renamed, moved } = await renameFileMovingIn(lane, before.file, name);
    try {
      return await roleIn(lane, printId, renamed.id, role, factsMoved(facts, moved));
    } catch (error) {
      // Its own name and place again, as they were: not a number beside a file named alike.
      const now = await prisma.printFile.findUnique({ where: { id: renamed.id } });
      if (now && (now.filename !== before.file.filename || now.storagePath !== before.file.storagePath)) {
        await putFileBackIn(lane, now, before.file, moved === "stayed" ? undefined : moved.now).catch((undo: unknown) =>
          log.warn("couldn't put a file's name back after its role change failed", { file: renamed.id, undo }),
        );
      }
      throw error;
    }
  });
  if (plate) await sniffPlateAfter(plate);
  return changed;
}

/** What setModelFileRole would refuse, refused before anything changes. */
async function checkRole(
  printId: string,
  found: Awaited<ReturnType<typeof fileOf>>,
  role: FileRole,
  facts: ReadFacts | null,
): Promise<void> {
  if (found.plate) {
    if (role === "plate") return;
    if (found.plate.sourcePath) throw new HttpError(409, "A tool's file stays one of its model's plates", "tool_plate");
    if (found.plate.sourceInstanceId) {
      throw new HttpError(409, "A print profile's file stays one of its model's plates", "profile_plate");
    }
    if ((await prisma.plate.count({ where: { printId } })) <= 1) {
      throw new HttpError(409, "A model's only plate stays a plate", "last_plate");
    }
    if (
      role === "prepared" &&
      !isPreparedPrintFilename(found.plate.filename) &&
      !(await factsStill(facts, found.plate.storagePath))
    ) {
      throw new HttpError(400, "Only a sliced file can be the model's prepared print", "not_sliced");
    }
    return;
  }
  if (role === "plate" && !canBePlate(found.file.filename)) {
    throw new HttpError(400, "Only a model, laser or sliced file can be a plate", "not_a_plate");
  }
  if (role === "prepared" && !isPreparedPrintFilename(found.file.filename)) {
    // By a reading of the file as it is, not what its row holds of it.
    if (!(await factsStill(facts, found.file.storagePath))) {
      throw new HttpError(400, "Only a sliced file can be the model's prepared print", "not_sliced");
    }
  }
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
  const { changed, plate } = await withModel(printId, "file-role", (lane) =>
    roleIn(lane, printId, fileId, role, facts),
  );
  // Its thumbnail and format once the turn has ended (Lane 4).
  if (plate) await sniffPlateAfter(plate);
  return changed;
}

/** setModelFileRole, in a turn of the model's lane the caller holds: the change, and a plate it made, whose thumbnail
 *  the caller makes after the turn. A plate leaving the plates takes `name` with it, when one is given. */
async function roleIn(
  lane: Lane,
  printId: string,
  fileId: string,
  role: FileRole,
  facts: ReadFacts | null,
  name?: string,
): Promise<{ changed: ChangedFile; plate: Plate | null }> {
  const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
  const found = await fileOf(printId, fileId);
  if (found.plate) {
    if (role === "plate")
      return { changed: { id: found.plate.id, filename: found.plate.filename, kind: "plate" }, plate: null };
    const made = await plateToFileIn(
      lane,
      print,
      found.plate.id,
      role === "prepared" ? "PREPARED" : "SUPPORTING",
      facts,
      name,
    );
    return { changed: { id: made.id, filename: made.filename, kind: roleOf(made) }, plate: null };
  }
  const record = found.file;
  if (role === "plate") {
    const plate = await fileToPlateIn(lane, print, record.id);
    return { changed: { id: plate.id, filename: plate.filename, kind: "plate" }, plate };
  }
  if (roleOf(record) === role)
    return { changed: { id: record.id, filename: record.filename, kind: role }, plate: null };
  // Its facts, kept only while it's still the file read: a row's metadata may be of bytes written over since.
  const made = await setFileRoleIn(lane, record, role === "prepared" ? "PREPARED" : "SUPPORTING", facts);
  return { changed: { id: made.id, filename: made.filename, kind: roleOf(made) }, plate: null };
}

/** A file's sliced facts, read before the turn (Lane 4) from where it is now, with its size and mtime: the turn takes
 *  them only while it's still that file (factsStill). None for a file that has them, or isn't there. */
async function factsBefore(found: Awaited<ReturnType<typeof fileOf>>): Promise<ReadFacts | null> {
  // Any plate but a tool's: a sliced 3MF may be named as any 3MF is, and the inspector looks at nothing else.
  if (found.plate?.sourcePath) return null;
  const { filename } = found.plate ?? found.file;
  const abs = found.plate ? managedPlatePath(found.plate) : managedPrintFilePath(found.file);
  // Not following a link, so a file of the model's that's a link is never read (Fs 1).
  const seen = await entryState(abs, "rename.look");
  if (seen.state !== "file") return null;
  const metadata = await inspectPreparedPrint(abs, filename);
  // Read again after: facts read while another file took its place are no file's. They're answered as of the file
  // first seen, with nothing read, which the file there now isn't: so nothing is taken of them, and its hash goes.
  const after = await entryState(abs, "rename.look");
  const first = { ino: seen.ino, size: seen.size, mtimeNs: seen.mtimeNs, ctimeNs: seen.ctimeNs };
  const same = after.state === "file" && readFrom(after, { ...first, metadata: null });
  return { ...first, metadata: same ? metadata : null };
}
