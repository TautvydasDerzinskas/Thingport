import fs from "node:fs/promises";
import path from "node:path";
import type { Plate } from "@prisma/client";
import { prisma } from "../../db";
import { withModel } from "../../modelFiles/lane";
import { PENDING_STORAGE_PATH } from "../../modelFiles/pending";
import { fileState } from "../../modelFiles/storageFs";
import { resolvePlateFilePath } from "../printCreation";
import { managedPrintFilePath } from "../printFileService";
import { previewImagePath } from "../previewImageService";
import { PublishFailure } from "./types";

/** What a publish reads of a model: a plate's file, a supporting file's, or a picture, by its row's id. */
export type FileToPublish = { printId: string; kind: "plate" | "file" | "picture"; id: string };

/** A plate's file to publish, through the file door (Fs 1): a tool's plate is read where the tool keeps it, a disk that
 *  can't answer throws, and one that's gone stops the publish as a profile whose file is gone. */
export function plateFileToPublish(plate: Pick<Plate, "filename" | "storagePath" | "sourcePath">): string {
  const file = resolvePlateFilePath(plate, "publish.file");
  if (!file) throw new PublishFailure("profile-gone", plate.filename);
  return file;
}

/** Where its file is now, found as it's about to be read: its row read again, so one moved since the run began (a
 *  relocation, say) is read where it is now. A plate's or a supporting file's is asked about through the file door
 *  (Fs 1): one that's gone stops the publish as a profile whose file is gone, and a disk that can't answer throws. A
 *  picture's is where the model keeps its pictures now. */
export async function findToPublish(source: FileToPublish): Promise<string> {
  try {
    return await lookFor(source);
  } catch (err) {
    if (!(err instanceof PublishFailure) || err.code !== "profile-gone") throw err;
    // A turn of the model's lane moves its files and records where they went as one operation: one not where its row
    // said is looked for again in a turn, once any such move is done.
    return withModel(source.printId, "publish.find", () => lookFor(source));
  }
}

/** findToPublish's look, once. */
async function lookFor(source: FileToPublish): Promise<string> {
  const where = { id: source.id, printId: source.printId };
  if (source.kind === "plate") {
    const plate = await prisma.plate.findFirst({
      where,
      select: { filename: true, storagePath: true, sourcePath: true },
    });
    if (!plate) throw new PublishFailure("profile-gone");
    return plateFileToPublish(plate);
  }
  if (source.kind === "file") {
    const row = await prisma.printFile.findFirst({
      where: { ...where, storagePath: { not: PENDING_STORAGE_PATH } },
      select: { filename: true, storagePath: true },
    });
    if (!row) throw new PublishFailure("profile-gone");
    // Read where its row says, as its download is.
    const file = managedPrintFilePath(row);
    if ((await fileState(file, "publish.file")).state !== "file")
      throw new PublishFailure("profile-gone", row.filename);
    return file;
  }
  const print = await prisma.print.findUnique({ where: { id: source.printId }, select: { assetsPath: true } });
  if (!print) throw new PublishFailure("model-gone");
  return previewImagePath(source.id, print.assetsPath);
}

/** `use` run on its file as findToPublish finds it. One that went from there as it was used (moved once it was found)
 *  fails the try as one to try again, when it's found anew; the error it failed with differs between Node releases, so
 *  the file door says whether it went. Any other failure is `use`'s own. */
export async function withFileToPublish<T>(source: FileToPublish, use: (file: string) => Promise<T>): Promise<T> {
  const file = await findToPublish(source);
  try {
    return await use(file);
  } catch (err) {
    if (err instanceof PublishFailure) throw err;
    if ((await fileState(file, "publish.file")).state !== "file") {
      throw new PublishFailure("upload-failed", path.basename(file), true);
    }
    throw err;
  }
}

/** Its file's bytes, read as withFileToPublish has it. */
export const readToPublish = (source: FileToPublish): Promise<Buffer> =>
  withFileToPublish(source, (file) => fs.readFile(file));

/** Its file copied to `to`, a file of the run's own: what's checked is what's sent, whatever happens to it meanwhile. */
export const copyToPublish = (source: FileToPublish, to: string): Promise<void> =>
  withFileToPublish(source, (file) => fs.copyFile(file, to));
