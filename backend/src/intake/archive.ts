import fs from "node:fs/promises";
import path from "node:path";
import { IMPORT_MAX_BYTES } from "../config";
import { isJunk, normalizeFileName, normalizeZipEntryPath } from "../files/names";
import { stagingPath } from "../modelFiles/staging";
import { nothingStandsAlone } from "../modelFiles/standAlone";
import {
  archiveRefusal,
  extractArchiveEntriesToFiles,
  isOpenedArchiveName,
  listArchiveEntries,
} from "../utils/archiveReader";
import { guessMimeFromPath, HttpError } from "../utils/fileUtils";
import type { UploadedFile } from "../services/uploadService";
import { folderInModel, planIntake } from "./plan";

/** Says why the archive couldn't be read, to the upload or link it came by. */
const refuse = (err: unknown): never => {
  throw archiveRefusal(err);
};

/** How many archives that each hold nothing but the next are opened on the way to the files (D4-H). */
export const WRAPPED_DEPTH = 3;

/**
 * An archive of one's own files (a zip or tar link), as one model's files (D4-F): every entry but junk, each in its
 * folder under the one they all share, to be sorted as an upload is (createUploadedModel). An archive holding nothing
 * but another is opened down to it; one inside beside other files stays a file. Refuses an archive none of whose files
 * stands alone, naming them, and one whose file can't be read out of it. The caller removes the files' temp paths.
 */
export async function ownArchiveFiles(archivePath: string, depth = 0): Promise<UploadedFile[]> {
  const entries = new Map<string, string>();
  for (const entry of await listArchiveEntries(archivePath).catch(refuse)) {
    const name = normalizeZipEntryPath(entry.name);
    if (entry.isDirectory || !name || isJunk(name)) continue;
    // Two entries can normalize to one path ("a.stl" and "./a.stl"); the one named exactly that wins.
    if (!entries.has(name) || entry.name === name) entries.set(name, entry.name);
  }
  const [only, ...others] = [...entries.keys()];
  // By the name it would be kept as: "inner.zip " is an archive too.
  const kept = only ? normalizeFileName(path.posix.basename(only)) : "";
  if (only && !others.length && isOpenedArchiveName(kept) && depth < WRAPPED_DEPTH) {
    const inner = await stagingPath("zip", path.posix.extname(kept));
    try {
      await extractOrRefuse(archivePath, [{ name: entries.get(only)!, destPath: inner, shown: only }]);
      return await ownArchiveFiles(inner, depth + 1);
    } finally {
      await fs.rm(inner, { force: true }).catch(() => undefined);
    }
  }
  // By path, as a zip's entries are listed for picking, so either way in makes the same model.
  const [model] = planIntake([...entries.keys()].toSorted(), "one").models;
  if (!model) throw nothingStandsAlone([...entries.keys()].map((name) => path.posix.basename(name)));
  const files: UploadedFile[] = [];
  try {
    const wanted = [];
    for (const name of model.files) {
      const filename = path.posix.basename(name);
      const destPath = await stagingPath("zip");
      files.push({
        path: destPath,
        originalname: filename,
        mimetype: guessMimeFromPath(filename),
        folder: folderInModel(name, model),
      });
      wanted.push({ name: entries.get(name)!, destPath, shown: name });
    }
    await extractOrRefuse(archivePath, wanted);
    return files;
  } catch (err) {
    await Promise.all(files.map((file) => fs.rm(file.path, { force: true }).catch(() => undefined)));
    throw err;
  }
}

async function extractOrRefuse(
  archivePath: string,
  wanted: { name: string; destPath: string; shown: string }[],
): Promise<void> {
  const written = await extractArchiveEntriesToFiles(
    archivePath,
    wanted.map(({ name, destPath }) => ({ name, destPath, maxBytes: IMPORT_MAX_BYTES })),
  ).catch(refuse);
  const missed = wanted.find((_, at) => written[at] === null);
  if (missed) throw new HttpError(422, `${missed.shown} couldn't be read from the archive, or is too large to import`);
}
