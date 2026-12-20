import fs from "node:fs/promises";
import { kindUnder } from "./categoryService";
import path from "node:path";
import { prisma } from "../db";
import { HttpError, guessMimeFromPath } from "../utils/fileUtils";
import { isJunk, normalizeFileName, normalizeZipEntryPath } from "../files/names";
import { kindOfStored, type Kind } from "../files/kinds";

export { normalizeZipEntryPath };
import { IMPORT_MAX_BYTES } from "../config";
import {
  archiveRefusal,
  extractArchiveEntriesToFiles,
  extractArchiveEntryToFile,
  isOpenedArchiveName,
  listArchiveEntries,
} from "../utils/archiveReader";
import { OperationUnsettledError } from "../modelFiles/journal";
import { WRAPPED_DEPTH } from "../intake/archive";
import { validateParentCategory } from "./categoryService";
import { attachImportedPreviewImages } from "./importService";
import { localizeDescriptionImages } from "./descriptionImageService";
import type { PrintMetaInput } from "./printCreation";
import { createUploadedModel, type UploadedFile } from "./uploadService";
import { folderInModel, planIntake, type PlanMode } from "../intake/plan";
import { nothingStandsAlone } from "../modelFiles/standAlone";
import type { Print, Plate, PreviewImage } from "@prisma/client";
import { stagingPath } from "../modelFiles/staging";

/** An entry as a zip's listing offers it, with its kind (files/kinds.ts) for a client to show or group by. */
export type ZipEntrySummary = { path: string; size: number; kind: Kind };

function sanitizeCategoryName(name: string): string {
  const cleaned = (name || "").replace(/\0/g, "").trim().replace(/\//g, "_").replace(/\\/g, "_");
  return cleaned || "category";
}

/** Lists every real (non-directory) entry in a zip archive, path-normalized and sorted. Refuses one past the caps the
 *  import holds it to (413), or that can't be read (400), before any of it is picked. */
export async function listZipEntries(zipPath: string): Promise<ZipEntrySummary[]> {
  const raw = await listArchiveEntries(zipPath).catch((err: unknown) => {
    throw archiveRefusal(err);
  });
  const entries: ZipEntrySummary[] = [];
  for (const entry of raw) {
    if (entry.isDirectory) continue;
    const name = normalizeZipEntryPath(entry.name);
    // What the zip's system left in it is never offered, so no client ticks it.
    if (!name || isJunk(name)) continue;
    entries.push({ path: name, size: entry.size, kind: kindOfStored(path.posix.basename(name)) });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

type CategoryCache = Map<string, string>;

async function getOrCreateCategory(
  userId: string,
  parentId: string | null,
  parentKey: string,
  name: string,
  cache: CategoryCache,
): Promise<string> {
  const key = `${parentKey}/${name}`;
  const cached = cache.get(key);
  if (cached) return cached;
  // At the top level only a folder is reused: a zip's folders shouldn't merge into a starter category.
  const kind = await kindUnder(userId, parentId, "folder");
  const existing = await prisma.category.findFirst({ where: { userId, parentId, name, kind } });
  if (existing) {
    cache.set(key, existing.id);
    return existing.id;
  }
  const category = await prisma.category.create({ data: { userId, name, parentId, kind, tags: [] } });
  cache.set(key, category.id);
  return category.id;
}

/** Recreates the zip's directory structure as nested Categories, returning the leaf category id
 * for one entry's path. */
export async function resolveZipCategoryId(
  userId: string,
  baseCategoryId: string | null,
  entryPath: string,
  cache: CategoryCache,
): Promise<string | null> {
  const segments = entryPath.split("/").slice(0, -1).filter(Boolean);
  if (!segments.length) return baseCategoryId;
  let targetId = baseCategoryId;
  let parentKey = baseCategoryId || "root";
  for (const segment of segments) {
    const safe = sanitizeCategoryName(segment);
    if (!safe) continue;
    targetId = await getOrCreateCategory(userId, targetId, parentKey, safe, cache);
    parentKey = `${parentKey}/${safe}`;
  }
  return targetId;
}

export type ZipExtractOptions = {
  title?: string | null;
  notes?: string | null;
  tags?: string[];
  categoryId?: string | null;
  creator?: string | null;
  authorId?: string | null;
  previewImageUrl?: string | null;
  galleryImages?: { url: string; filename: string }[];
  /** A job's id: each model saves under a key of it, so a run of the job again doesn't save it twice. */
  jobId?: string;
  /** How the entries become models (intake/plan.ts); "files", a model each, as a job stored before modes did. */
  mode?: PlanMode;
  /** What a model of the zip's top-level files is named, without a title: the zip's own name. */
  zipName?: string;
};

type ZipPrint = Print & { plates: Plate[]; previewImages: PreviewImage[] };

/**
 * Makes models of selected zip entries, as `options.mode` plans them (intake/plan.ts): one model, a model per folder or
 * a model per file, each sorted as an upload of one's own files is (createUploadedModel). A model goes in the Category
 * tree of the folders above it, recreated under options.categoryId, if any. Returns the models made, and the entries
 * none took or that failed with their model (missing, a directory, or over the size cap). Refuses entries none of
 * which stands alone, named.
 */
export async function extractZipEntriesToPrints(
  userId: string,
  zipPath: string,
  selections: string[],
  options: ZipExtractOptions,
  onProgress?: (processed: number, total: number, imported: number, failed: number) => void,
  depth = 0,
): Promise<{ prints: ZipPrint[]; failed: string[] }> {
  const normalized = selections.map((s) => normalizeZipEntryPath(s));
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const name of normalized) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    ordered.push(name);
  }
  if (!ordered.length) throw new HttpError(400, "No zip entries selected");

  if (options.categoryId) {
    await validateParentCategory(userId, options.categoryId);
  }

  // Normalized path -> the entry's own name in the zip, which extracting it matches exactly
  // ("./Benchy/benchy.stl" is listed as "Benchy/benchy.stl").
  const raw = await listArchiveEntries(zipPath);
  const entryMap = new Map<string, { isDirectory: boolean; size: number; rawName: string }>();
  for (const entry of raw) {
    const name = normalizeZipEntryPath(entry.name);
    if (!name) continue;
    // Two entries can normalize to one path ("a.stl" and "./a.stl"); the one named exactly that wins.
    if (entryMap.has(name) && entry.name !== name) continue;
    entryMap.set(name, { isDirectory: entry.isDirectory, size: entry.size, rawName: entry.name });
  }

  // A selection of one archive alone is what it wraps (D4-H): every file in it takes its place.
  const [only] = ordered;
  const wrapper = ordered.length === 1 ? entryMap.get(only) : undefined;
  // By the name it would be kept as: "inner.zip " is an archive too.
  const kept = only ? normalizeFileName(path.posix.basename(only)) : "";
  if (wrapper && !wrapper.isDirectory && isOpenedArchiveName(kept) && depth < WRAPPED_DEPTH) {
    const inner = await stagingPath("zip", path.posix.extname(kept));
    try {
      if ((await extractArchiveEntryToFile(zipPath, wrapper.rawName, inner, IMPORT_MAX_BYTES)) !== null) {
        const entries = (await listArchiveEntries(inner)).flatMap((entry) => {
          const name = entry.isDirectory ? null : normalizeZipEntryPath(entry.name);
          return name && !isJunk(name) ? [name] : [];
        });
        if (entries.length) {
          return await extractZipEntriesToPrints(userId, inner, entries, options, onProgress, depth + 1);
        }
      }
    } finally {
      await fs.rm(inner, { force: true }).catch(() => undefined);
    }
  }

  const mode = options.mode ?? "files";
  const plan = planIntake(ordered, mode);
  if (!plan.models.length) throw nothingStandsAlone(plan.skipped.map((entry) => path.posix.basename(entry)));

  const prints: ZipPrint[] = [];
  const failed: string[] = [...plan.skipped];
  const categoryCache: CategoryCache = new Map();
  const total = plan.models.length;
  onProgress?.(0, total, 0, failed.length);

  for (const [n, model] of plan.models.entries()) {
    const staged: UploadedFile[] = [];
    try {
      const wanted: { name: string; destPath: string; maxBytes: number }[] = [];
      for (const entryName of model.files) {
        const info = entryMap.get(entryName);
        if (!info || info.isDirectory) throw new Error(`No file ${entryName} in the zip`);
        const tempPath = await stagingPath("zip");
        const filename = path.posix.basename(entryName);
        staged.push({
          path: tempPath,
          originalname: filename,
          mimetype: guessMimeFromPath(filename),
          folder: folderInModel(entryName, model),
        });
        wanted.push({ name: info.rawName, destPath: tempPath, maxBytes: IMPORT_MAX_BYTES });
      }
      // One pass over a tar for the model's files, not one each.
      if ((await extractArchiveEntriesToFiles(zipPath, wanted)).includes(null)) {
        throw new Error("Extracted file exceeds size limit or could not be read");
      }
      const targetCategoryId = await resolveZipCategoryId(
        userId,
        options.categoryId ?? null,
        [...model.category, "_"].join("/"),
        categoryCache,
      );
      const name = model.name ?? options.zipName ?? path.parse(path.posix.basename(model.files[0])).name;
      // A resolved page title (e.g. MakerWorld's design name) is the same for every model the zip makes, so with more
      // than one each keeps it with its own name after it, rather than all taking it outright as a lone one does.
      const resolvedTitle = options.title && total > 1 ? `${options.title} (${name})` : options.title;
      const meta: PrintMetaInput = {
        title: resolvedTitle ?? null,
        notes: options.notes ?? null,
        tags: options.tags ?? [],
        categoryId: targetCategoryId,
        categorySource: targetCategoryId ? "MANUAL" : null,
        creator: options.creator ?? null,
        authorId: options.authorId ?? null,
      };
      // Per file, keyed by the entry's place in the selection, as jobs stored before modes were.
      const key = mode === "files" ? `${ordered.indexOf(model.files[0])}` : `${mode}:${n}`;
      const print = await createUploadedModel(userId, meta, staged, {
        clientKey: options.jobId ? `job:${options.jobId}:${key}` : undefined,
        record: false,
        nameHint: name,
      });
      const first = await prisma.plate.findFirst({ where: { printId: print.id }, orderBy: { position: "asc" } });
      await attachImportedPreviewImages(print.id, first?.id, options.previewImageUrl, options.galleryImages ?? []);
      await localizeDescriptionImages(print.id);
      const [plates, previewImages] = await Promise.all([
        prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } }),
        prisma.previewImage.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } }),
      ]);
      prints.push({ ...print, plates, previewImages });
    } catch (error) {
      // A save whose outcome is unknown is settled, never guessed: a queued job's retry finds the model by its key.
      // With no job to retry (an uploaded archive), it's named with its files, as an upload's is, and the rest go on.
      if (error instanceof OperationUnsettledError && options.jobId) throw error;
      failed.push(...model.files);
    } finally {
      await Promise.all(staged.map((file) => fs.rm(file.path, { force: true }).catch(() => undefined)));
    }
    onProgress?.(n + 1, total, prints.length, failed.length);
  }

  return { prints, failed };
}
