import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Prisma, Print } from "@prisma/client";
import { prisma } from "../db";
import { RENDERABLE_MODEL_EXTS } from "../config";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { normalizeFileName } from "../files/names";
import {
  addPlatesIn,
  createPrint,
  currentImportKey,
  removePlateIn,
  type NewPlateInput,
  type PrintMetaInput,
} from "./printCreation";
import { deletePreparedFileIn, deleteSupportingFileIn, saveFileFromTemp, saveFileFromTempIn } from "./printFileService";
import { withModel, type Lane } from "../modelFiles/lane";
import { OperationUnsettledError } from "../modelFiles/journal";
import { isPreparedPrintFilename } from "./preparedPrint";
import {
  addPreviewImage,
  addPreviewImageForUpload,
  preferImageOverRenders,
  resumePreviewUploadCoverQuietly,
} from "./previewImageService";
import { recordActivity } from "./activityService";
import { createLog } from "./auditLog";
import { isGltfName, packGltfFiles, type PackOptions } from "./gltfPacker";
import { bootStaging } from "../modelFiles/staging";
import { LEGACY, kindOfStored, standAloneOf } from "../files/kinds";
import { byFolderAndName, nothingStandsAlone } from "../modelFiles/standAlone";
import { PICTURE_MAX_BYTES } from "../uploadMiddleware";
import { createLogger } from "../logger";

const log = createLogger("upload");

// A model made from the user's own files, as + Add > Upload makes it. Shared by POST /upload and the MCP
// upload_model tool, so both build the same model and leave the same trail.

export type UploadedFile = {
  /** A temp file, moved into storage. */
  path: string;
  /** Untrusted; sanitized here. */
  originalname: string;
  mimetype?: string | null;
  /** A plate that is a print profile (Plate.sourceInstanceId), with what's known of it (Plate.profile): Studio's
   *  saves. */
  profile?: { id: string; stored: Prisma.JsonObject };
  /** Where it sat in the folder or archive it came from (PrintFile.folder); untrusted, normalized by createPrint. */
  folder?: string | null;
};

/** How a model of one's own files is made: `clientKey` keys its create (Journal 6), `nameHint` names it without a
 *  title (a folder's or a zip's name; else its first plate's, script's or CAD file's), and `record` false leaves out the
 *  upload's activity and audit lines, for a way in that keeps its own (a zip import's job). */
/** `describe`: false when the caller checks the description itself once the model is complete, as an import does. */
export type OwnModelOptions = { clientKey?: string; nameHint?: string; record?: boolean; describe?: boolean };

/** By the name as it will be kept, so "part.STL " is an STL. */
function isRenderable(file: UploadedFile): boolean {
  return RENDERABLE_MODEL_EXTS.has(path.extname(normalizeFileName(file.originalname)).toLowerCase());
}

/** `files` with each .gltf packed, with the files it points at, into one .glb that takes its place. The files it
 *  used leave the list, for the caller to clean up with the rest; the .glbs are new temp files. */
export async function withGltfPacked<T extends UploadedFile>(
  files: T[],
  options: PackOptions = {},
): Promise<{ files: T[]; glbs: string[] }> {
  // A scene whose name sent doesn't read as a .gltf (a trailing space or dot, which a zip can bring) packs under the
  // name it would be kept as.
  const sent = files.map((file) => {
    const kept = normalizeFileName(file.originalname);
    return !isGltfName(file.originalname) && isGltfName(kept) ? { ...file, originalname: kept } : file;
  });
  if (!sent.some((f) => isGltfName(f.originalname))) return { files, glbs: [] };
  // By its path where it has a folder, so a scene's references resolve in its own folder, never in another's.
  const named = sent.map((file) => ({
    name: file.folder ? path.posix.join(file.folder, file.originalname) : file.originalname,
    path: file.path,
    file,
  }));
  // Staged on the storage disk, as the uploads they're packed from are (Staging 1).
  const staging = await bootStaging();
  const { files: left } = await packGltfFiles(
    named,
    () => path.join(staging, `glb-${crypto.randomBytes(8).toString("hex")}.glb`),
    (gltf, glbPath, glbName) => ({
      name: glbName,
      path: glbPath,
      file: { ...gltf.file, path: glbPath, originalname: path.posix.basename(glbName), mimetype: "model/gltf-binary" },
    }),
    options,
  );
  const glbs = left.filter((f) => !sent.includes(f.file)).map((f) => f.path);
  return { files: left.map((f) => f.file), glbs };
}

const removeAll = (paths: string[]) => Promise.all(paths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));

/** One model from `files`, each where its kind says (D4-A K3, D4-I): its model files are its plates, or with none its
 *  laser and sliced files; with neither it has no plates and stands on its scripts and CAD files. Beside them, a raster
 *  picture up to the gallery's limit is a photo and the rest are supporting files. Files none of which stands on its
 *  own are refused, named (D4-B). All or nothing: a file that can't be stored takes the model with it; only its photos
 *  are added after. */
export async function createUploadedModel(
  userId: string,
  meta: PrintMetaInput,
  uploaded: UploadedFile[],
  options: OwnModelOptions = {},
): Promise<Print> {
  const { files, glbs } = await withGltfPacked(uploaded);
  try {
    return await createModelFrom(userId, meta, files, options);
  } finally {
    // Moved into storage when the model was made; still here when it wasn't.
    await removeAll(glbs);
  }
}

/** Where each of a model's files goes: its plates, the photos for its gallery and the files kept beside them. */
export async function sortUpload(
  files: UploadedFile[],
): Promise<{ plates: UploadedFile[]; photos: UploadedFile[]; supporting: UploadedFile[] }> {
  const kindOf = (f: UploadedFile) => kindOfStored(normalizeFileName(f.originalname));
  const renderable = files.filter(isRenderable);
  const plates = renderable.length ? renderable : files.filter((f) => standAloneOf(kindOf(f)) === "plate");
  if (!plates.length && !files.some((f) => standAloneOf(kindOf(f)) === "p0")) {
    throw nothingStandsAlone(files.map((f) => normalizeFileName(f.originalname)));
  }
  const rest = files.filter((f) => !plates.includes(f));
  const photos: UploadedFile[] = [];
  for (const f of rest) {
    const ext = path.extname(normalizeFileName(f.originalname)).toLowerCase();
    if (LEGACY.photo.has(ext) && (await fs.stat(f.path)).size <= PICTURE_MAX_BYTES) photos.push(f);
  }
  return { plates, photos, supporting: rest.filter((f) => !photos.includes(f)) };
}

async function createModelFrom(
  userId: string,
  meta: PrintMetaInput,
  files: UploadedFile[],
  { clientKey, nameHint: named, record = true, describe }: OwnModelOptions,
): Promise<Print> {
  const { plates: plateFiles, photos, supporting } = await sortUpload(files);

  const plateInputs: NewPlateInput[] = plateFiles.map((f) => {
    const safeName = normalizeFileName(f.originalname);
    return {
      filename: safeName,
      mime: mimeFromContentType(f.mimetype, safeName),
      tempFilePath: f.path,
      sourceInstanceId: f.profile?.id,
      profile: f.profile?.stored,
      folder: f.folder,
    };
  });
  // Named after its first plate, or with none the script, then the CAD file, it stands on.
  const standing = supporting
    .map((f) => ({ id: f.path, filename: normalizeFileName(f.originalname) }))
    .map((f) => ({ ...f, kind: kindOfStored(f.filename) }))
    .filter((f) => standAloneOf(f.kind) === "p0")
    .toSorted((a, b) => (a.kind === b.kind ? byFolderAndName(a, b) : a.kind === "script" ? -1 : 1));
  const nameHint = named ?? path.parse(plateInputs[0]?.filename ?? standing[0].filename).name;
  // The rest saved in the same create: the first sliced file is the prepared print, any others supporting (D4-J).
  const { print, replayed } = await createPrint(userId, meta, nameHint, plateInputs, {
    files: supporting.map((f) => ({
      tempFilePath: f.path,
      filename: f.originalname,
      mime: f.mimetype,
      folder: f.folder,
    })),
    clientKey,
    describe,
  });
  if (record) await recordUpload(userId, print, replayed);
  // Its photos once it's made: a gallery photo isn't what the model is, so one that can't be added doesn't undo it. One
  // the gallery can't show, or never reached, is kept beside the model as a file instead, as before. A keyed create
  // adds each one once however often it's asked (its answer lost, or a step after it failed and was retried): a repeat
  // finds those that went in, and adds the rest.
  if (photos.length) {
    const key = clientKey ?? currentImportKey();
    const fileKey = (at: number) => (key ? `${key}:photo-file:${at}` : undefined);
    // One the first go kept as a file stays one: the gallery isn't offered it again.
    const kept = replayed
      ? await keyedSaves(
          print.id,
          photos.map((_, at) => fileKey(at)!),
        )
      : new Set<string>();
    const offered = [...photos.keys()].filter((at) => !kept.has(fileKey(at)!));
    const shown: boolean[] = [];
    let answered = 0;
    try {
      await addUploadedPreviewImages(
        print.id,
        (async function* () {
          for (const at of offered) yield await fs.readFile(photos[at].path);
        })(),
        {
          uploadIds: key ? offered.map((at) => `${key}:photo:${at}`) : undefined,
          onImageResult: (imageId) => {
            shown[offered[answered++]] = imageId !== null;
          },
        },
      );
    } catch (error) {
      log.warn("couldn't add an upload's photos to its model", { printId: print.id, error });
    }
    for (const [at, f] of photos.entries()) {
      if (shown[at] || kept.has(fileKey(at)!)) continue;
      // Under a key of its own, so a repeat answers with the file the first one kept.
      await saveFileFromTemp(userId, print.id, f.path, f.originalname, f.mimetype, {
        folder: f.folder,
        clientKey: fileKey(at),
      }).catch((error: unknown) => {
        // An outcome still unread is the model's next turn to settle, not a photo lost: the upload answers it (503).
        if (error instanceof OperationUnsettledError) throw error;
        log.warn("couldn't keep an upload's photo beside its model", { printId: print.id, error });
      });
    }
  }

  return print;
}

/** The upload's activity and log entry, each once: a repeat of a keyed create adds what its first go didn't get to
 *  (its model committed, and it failed before them). */
async function recordUpload(userId: string, print: Print, replayed: boolean): Promise<void> {
  const [active, logged] = replayed
    ? await Promise.all([
        prisma.activity.count({ where: { userId, kind: "upload", printId: print.id } }),
        prisma.log.count({ where: { userId, action: "model_uploaded", targetId: print.id } }),
      ])
    : [0, 0];
  await Promise.all([
    active ? undefined : recordActivity(userId, "upload", print.id, print.name),
    logged
      ? undefined
      : createLog({ userId, action: "model_uploaded", targetId: print.id, details: { name: print.name } }),
  ]);
}

/** Which of these keys a save to the model went through under. */
async function keyedSaves(printId: string, keys: string[]): Promise<Set<string>> {
  const done = await prisma.modelOperation.findMany({
    where: { printId, clientKey: { in: keys }, status: "COMMITTED" },
    select: { clientKey: true },
  });
  return new Set(done.flatMap((op) => (op.clientKey ? [op.clientKey] : [])));
}

export type FileKind = "plate" | "supporting";

/** Adds files to one of the user's models in one turn of its lane, as Studio's save to the library does, and on a
 *  failure takes back the ones saved before it as far as it can (one whose undo fails stays): 3D files become
 *  plates and the rest supporting files unless `kind` says otherwise, and a sliced print takes the prepared slot only
 *  while it's empty (D4-J) and never when `kind` says supporting. Without a `kind` it goes by the name alone: a 3MF
 *  isn't opened to see whether it's sliced, as addModelFiles does, so a caller with one gives its kind (Studio gives
 *  every file's). One request at a time, each file answered on its own, is modelFileEdits.addModelFiles. */
export async function addUploadedFiles(
  userId: string,
  printId: string,
  uploaded: (UploadedFile & { kind?: FileKind })[],
): Promise<{ plates: number; files: number }> {
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new HttpError(404, "Print not found");
  const { files, glbs } = await withGltfPacked(uploaded);
  try {
    return await addFilesTo(userId, print, files);
  } finally {
    await removeAll(glbs);
  }
}

/** In one turn of the model's lane, so a failure takes back what it added before anything else changes the model. */
function addFilesTo(
  userId: string,
  print: Print,
  files: (UploadedFile & { kind?: FileKind })[],
): Promise<{ plates: number; files: number }> {
  return withModel(print.id, "add-files", async (lane) => {
    // Read again in the turn: a rename that moved the model's files meanwhile names the plates' folder now.
    const now = await prisma.print.findUnique({ where: { id: print.id } });
    if (!now) throw new HttpError(404, "Print not found");
    return addFilesIn(lane, userId, now, files);
  });
}

async function addFilesIn(
  lane: Lane,
  userId: string,
  print: Print,
  files: (UploadedFile & { kind?: FileKind })[],
): Promise<{ plates: number; files: number }> {
  const printId = print.id;
  const isPlate = (f: (typeof files)[number]) =>
    f.kind ? f.kind === "plate" : isRenderable(f) && !isPreparedPrintFilename(normalizeFileName(f.originalname));

  const plateIds: string[] = [];
  const before = new Set(
    (await prisma.printFile.findMany({ where: { printId }, select: { id: true } })).map((f) => f.id),
  );
  try {
    for (const f of files) {
      if (isPlate(f)) {
        const safeName = normalizeFileName(f.originalname);
        const [plate] = await addPlatesIn(lane, print, [
          {
            filename: safeName,
            mime: mimeFromContentType(f.mimetype, safeName),
            tempFilePath: f.path,
            sourceInstanceId: f.profile?.id,
            profile: f.profile?.stored,
          },
        ]);
        plateIds.push(plate.id);
      } else {
        // Asked for as a supporting file, it stays one: a sliced file sent so doesn't take the prepared slot.
        const options = f.kind === "supporting" ? { role: "SUPPORTING" as const } : {};
        await saveFileFromTempIn(lane, userId, printId, f.path, f.originalname, f.mimetype, options);
      }
    }
  } catch (err) {
    for (const plateId of plateIds) await removePlateIn(lane, print, plateId).catch(() => undefined);
    const added = await prisma.printFile.findMany({ where: { printId, id: { notIn: [...before] } } });
    for (const file of added) {
      const undo =
        file.role === "PREPARED" ? deletePreparedFileIn(lane, printId) : deleteSupportingFileIn(lane, printId, file.id);
      await undo.catch(() => undefined);
    }
    throw err;
  }
  return { plates: plateIds.length, files: files.length - plateIds.length };
}

/** Adds pictures to a model's gallery; the first that decodes becomes its cover in place of our render. Undecodable
 *  ones are skipped. Returns the added ones' ids. An async iterable is read one picture at a time. */
export async function addUploadedPreviewImages(
  printId: string,
  buffers: Iterable<Buffer> | AsyncIterable<Buffer>,
  { uploadIds, onImageResult }: { uploadIds?: string[]; onImageResult?: (imageId: string | null) => void } = {},
): Promise<string[]> {
  const firstPlate = uploadIds
    ? null
    : await prisma.plate.findFirst({ where: { printId }, orderBy: { position: "asc" } });
  const added: string[] = [];
  let nextUpload = 0;
  for await (const buffer of buffers) {
    const uploadId = uploadIds?.[nextUpload++];
    const imageId = uploadId
      ? await addPreviewImageForUpload(printId, uploadId, buffer)
      : ((await addPreviewImage(printId, buffer, { keepExif: true }))?.id ?? null);
    onImageResult?.(imageId);
    if (!imageId) continue;
    if (!uploadIds && !added.length) await preferImageOverRenders(printId, firstPlate?.id, buffer, true);
    added.push(imageId);
  }
  if (uploadIds) await resumePreviewUploadCoverQuietly(printId);
  return added;
}
