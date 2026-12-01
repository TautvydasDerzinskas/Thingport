import type { Plate } from "@prisma/client";
import { resolvePlateFilePath } from "../printCreation";
import { PublishFailure } from "./types";

/** A plate's file to publish, through the file door (Fs 1): a tool's plate is read where the tool keeps it, a disk that
 *  can't answer throws, and one that's gone stops the publish as a profile whose file is gone. */
export function plateFileToPublish(plate: Pick<Plate, "filename" | "storagePath" | "sourcePath">): string {
  const file = resolvePlateFilePath(plate);
  if (!file) throw new PublishFailure("profile-gone", plate.filename);
  return file;
}
