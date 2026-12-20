import path from "node:path";
import crypto from "node:crypto";
import type { RequestHandler } from "express";
import multer from "multer";
import { IMPORT_MAX_BYTES, IMPORT_MAX_MB, IMPORT_MAX_SETTING, type ImportMax } from "./config";
import { bootStaging } from "./modelFiles/staging";
import { HttpError } from "./utils/fileUtils";

const diskStorage = multer.diskStorage({
  // On the storage disk, so a model's file is placed by a rename, not copied in full (Staging 1).
  destination: (_req, _file, cb) => {
    bootStaging().then(
      (dir) => cb(null, dir),
      (err: Error) => cb(err, ""),
    );
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "");
    cb(null, `thingport-upload-${crypto.randomBytes(8).toString("hex")}${ext}`);
  },
});

// Browsers send UTF-8 filenames but multer defaults to Latin-1.
const defParamCharset = "utf8";

/** `handler`'s refusals as the HTTP errors they are: multer's own carry no status, so they'd answer 500 and say nothing.
 *  A file over the limit is a 413 that names it, the limit and the setting it came from, the one that raises it. */
export function sayingWhyRefused(
  handler: RequestHandler,
  limit: ImportMax = { mb: IMPORT_MAX_MB, setting: IMPORT_MAX_SETTING },
): RequestHandler {
  return (req, res, next) =>
    handler(req, res, (err?: unknown) => {
      if (!(err instanceof multer.MulterError)) return next(err);
      if (err.code !== "LIMIT_FILE_SIZE") return next(new HttpError(400, err.message));
      // multer 2 names the file; its types don't say so yet.
      const name = (err as { filename?: unknown }).filename;
      const file = typeof name === "string" && name ? name : "A file";
      next(
        new HttpError(
          413,
          `${file} is larger than ${limit.mb} MB, the most this Thingport instance takes for one file. ` +
            `An admin can raise it with ${limit.setting}.`,
          "file_too_large",
        ),
      );
    });
}

const modelMulter = multer({ storage: diskStorage, limits: { fileSize: IMPORT_MAX_BYTES }, defParamCharset });

/** Disk-backed, since model files can be large. */
export const modelUpload = {
  array: (field: string) => sayingWhyRefused(modelMulter.array(field)),
  fields: (fields: readonly multer.Field[]) => sayingWhyRefused(modelMulter.fields(fields)),
};

/** At most this many pictures in one request, as they're held in memory until it's handled; the app sends more in
 *  batches. */
export const PICTURE_UPLOAD_MAX_FILES = 20;

/** The largest picture the gallery takes. */
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

export const thumbnailUpload = multer({
  storage: multer.memoryStorage(),
  // Each picture may come with its upload ID, and a few other fields besides.
  limits: { fileSize: PICTURE_MAX_BYTES + 1, files: PICTURE_UPLOAD_MAX_FILES, parts: PICTURE_UPLOAD_MAX_FILES * 2 + 8 },
  defParamCharset,
});
