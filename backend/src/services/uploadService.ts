import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Prisma, Print } from "@prisma/client";
import { prisma } from "../db";
import { RENDERABLE_MODEL_EXTS } from "../config";
import { HttpError, mimeFromContentType } from "../utils/fileUtils";
import { normalizeFileName } from "../files/names";
import { addPlatesIn, createPrint, removePlateIn, type NewPlateInput, type PrintMetaInput } from "./printCreation";
import { deletePreparedFileIn, deleteSupportingFileIn, saveFileFromTempIn } from "./printFileService";
import { withModel, type Lane } from "../modelFiles/lane";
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
};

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
  if (!files.some((f) => isGltfName(f.originalname))) return { files, glbs: [] };
  const named = files.map((file) => ({ name: file.originalname, path: file.path, file }));
  // Staged on the storage disk, as the uploads they're packed from are (Staging 1).
  const staging = await bootStaging();
  const { files: left } = await packGltfFiles(
    named,
    () => path.join(staging, `glb-${crypto.randomBytes(8).toString("hex")}.glb`),
    (gltf, glbPath, glbName) => ({
      name: glbName,
      path: glbPath,
      file: { ...gltf.file, path: glbPath, originalname: glbName, mimetype: "model/gltf-binary" },
    }),
    options,
  );
  const glbs = left.filter((f) => !files.includes(f.file)).map((f) => f.path);
  return { files: left.map((f) => f.file), glbs };
}

const removeAll = (paths: string[]) => Promise.all(paths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));

/** One model from `files`: the renderable ones become its plates and the rest supporting files. If nothing is
 *  renderable, every file becomes a plate so the model still has one. All or nothing: a file that can't be stored
 *  takes the model with it. */
export async function createUploadedModel(
  userId: string,
  meta: PrintMetaInput,
  uploaded: UploadedFile[],
): Promise<Print> {
  const { files, glbs } = await withGltfPacked(uploaded);
  try {
    return await createModelFrom(userId, meta, files);
  } finally {
    // Moved into storage when the model was made; still here when it wasn't.
    await removeAll(glbs);
  }
}

async function createModelFrom(userId: string, meta: PrintMetaInput, files: UploadedFile[]): Promise<Print> {
  const renderable = files.filter(isRenderable);
  const supporting = renderable.length ? files.filter((f) => !isRenderable(f)) : [];
  const plateFiles = renderable.length ? renderable : files;

  const plateInputs: NewPlateInput[] = plateFiles.map((f) => {
    const safeName = normalizeFileName(f.originalname);
    return {
      filename: safeName,
      mime: mimeFromContentType(f.mimetype, safeName),
      tempFilePath: f.path,
      sourceInstanceId: f.profile?.id,
      profile: f.profile?.stored,
    };
  });
  const nameHint = path.parse(plateInputs[0].filename).name;
  // The rest saved in the same create: the first sliced file is the prepared print, any others supporting (D4-J).
  const { print } = await createPrint(userId, meta, nameHint, plateInputs, {
    files: supporting.map((f) => ({ tempFilePath: f.path, filename: f.originalname, mime: f.mimetype })),
  });

  void recordActivity(userId, "upload", print.id, print.name);
  void createLog({ userId, action: "model_uploaded", targetId: print.id, details: { name: print.name } });
  return print;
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
  return withModel(print.id, "add-files", (lane) => addFilesIn(lane, userId, print, files));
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
