import type { TFunction } from "i18next";
import { UnauthorizedError } from "../../api/client";
import { NothingStandsAloneError, printsApi, type ArchiveImport, type UploadDryRun } from "../../api/prints";
import { categoryResolver, type UploadEntry } from "../../utils/uploadTree";
import type { ImportAsChoice, ImportAsConfig } from "./ImportAsDialog";
import { folderInModel } from "./ImportAsDialog/importAs";
import { addUploadResult, type UploadTally } from "./uploadToasts";

// How often an archive's import, running on the server, is asked how it's going.
const ARCHIVE_POLL_MS = 1000;
// Polls that may fail in a row, a restart or a dropped connection, before the import is reported lost.
const ARCHIVE_POLL_TRIES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server couldn't be asked about an archive's import: it may have started or not, and may still finish. */
class ArchiveStatusLost extends Error {}

const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const byPath = (a: UploadEntry, b: UploadEntry) =>
  a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true, sensitivity: "base" });

/** The path with " (n)" before its first dot, so a name read from its end keeps what it is: "Kit/body.stl" →
 *  "Kit/body (2).stl", "job.gcode.3mf" → "job (2).gcode.3mf". */
function numbered(path: string, n: number): string {
  const at = path.lastIndexOf("/") + 1;
  const name = path.slice(at);
  const dot = name.indexOf(".", 1);
  return dot > 0 ? `${path.slice(0, at)}${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${path} (${n})`;
}

/** Each entry by the path it's planned under. Two picked under one name from different folders (a search's results)
 *  both stay, the later numbered. */
function byPlannedPath(entries: readonly UploadEntry[]): Map<string, File> {
  const files = new Map<string, File>();
  for (const { relativePath, file } of entries) {
    let key = relativePath;
    for (let n = 2; files.has(key); n += 1) key = numbered(relativePath, n);
    files.set(key, file);
  }
  return files;
}

function failureLabel(name: string, err: unknown) {
  const message = (err instanceof Error ? err.message : typeof err === "string" ? err : "").trim();
  if (!message || message === "Upload failed") return name;
  // A refusal that names its file says it all.
  return message.startsWith(name) ? message : `${name} (${message})`;
}

/** What a set of picked paths is called in the dialog's title: its one folder, or its files' count. */
export function pickName(paths: readonly string[], files: (count: number) => string) {
  const roots = new Set(paths.map((path) => path.split("/")[0]));
  const [only] = roots;
  return roots.size === 1 && paths.some((path) => path.includes("/")) ? only : files(paths.length);
}

export type UploadFlowDeps = {
  categoryId?: string | null;
  t: TFunction;
  /** The "Import as" dialog, its turn taken among the other prompts; null when it was closed. */
  ask: (config: ImportAsConfig) => Promise<ImportAsChoice | null>;
  onUnauthorized?: () => void;
  /** Between polls of an archive's import. */
  wait?: (ms: number) => Promise<unknown>;
};

/** How picked files, folders and archives become models: the server plans them (D4), the "Import as" dialog asks
 *  where they could split, and each model goes up as planned. A sign-out is thrown, for the caller to end on. */
export function createUploadFlow({ categoryId, t, ask, onUnauthorized, wait = sleep }: UploadFlowDeps) {
  /** For what the dialog reads while open: a sign-out shows, and the dialog shows the failure. */
  const notingSignOut = (err: unknown): never => {
    if (err instanceof UnauthorizedError) onUnauthorized?.();
    throw err;
  };

  /** The person's choice where the files could split (D4-D), else the shape's own mode at once; null if cancelled. */
  const choose = async (config: ImportAsConfig): Promise<ImportAsChoice | null> => {
    const { dryRun } = config;
    if (dryRun.asks) return ask(config);
    const paths = config.entries.map((entry) => entry.path);
    return { mode: dryRun.default_mode, paths, plan: dryRun.plans[dryRun.default_mode] };
  };

  /** Asks how a staged archive's import is going until it ends. */
  const archiveOutcome = async (id: string): Promise<ArchiveImport> => {
    let misses = 0;
    for (;;) {
      await wait(ARCHIVE_POLL_MS);
      try {
        const status = await printsApi.archiveImport(id);
        if (status.state === "done" || status.state === "failed") return status;
        misses = 0;
      } catch (err) {
        if (err instanceof UnauthorizedError) throw err;
        if (++misses >= ARCHIVE_POLL_TRIES) throw new ArchiveStatusLost("", { cause: err });
      }
    }
  };

  /** Starts the staged archive's import. A start whose answer didn't come may still have started: the session says.
   *  One still staged wasn't, and is let go; one that can't be asked is lost track of (ArchiveStatusLost). */
  const startImport = async (id: string, body: Parameters<typeof printsApi.importArchive>[1]) => {
    try {
      await printsApi.importArchive(id, body);
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      let state;
      try {
        ({ state } = await printsApi.archiveImport(id));
      } catch (check) {
        if (check instanceof UnauthorizedError) throw check;
        throw new ArchiveStatusLost("", { cause: err });
      }
      if (state === "staged") {
        void printsApi.dropArchive(id);
        throw err;
      }
    }
  };

  /** A zip or tar: read on the server, planned there, and imported there in the background (D4). Its library folder
   *  is made only once it's to be imported. */
  const importArchive = async (file: File, tally: UploadTally, categoryOf: () => Promise<string | null>) => {
    let staged;
    try {
      staged = await printsApi.stageArchive(file);
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      console.error("Reading the archive failed for", file.name, err);
      addUploadResult(tally, { uploaded: 0, failed: [failureLabel(file.name, err)] });
      return;
    }
    const { id, entries } = staged;
    const sizes = new Map(entries.map((entry) => [entry.path, entry.size]));
    const choice = await choose({
      name: staged.name,
      entries,
      dryRun: staged,
      replan: (ticked) =>
        printsApi
          .planUpload(
            ticked,
            ticked.map((path) => sizes.get(path) ?? 0),
          )
          .catch(notingSignOut),
    });
    if (!choice || !choice.plan.counts.models) {
      // Nothing in it makes a model: it's named with the files that weren't added.
      if (choice) tally.refused.push(file.name);
      void printsApi.dropArchive(id);
      return;
    }
    let category: string | null;
    try {
      category = await categoryOf();
    } catch (err) {
      void printsApi.dropArchive(id);
      if (err instanceof UnauthorizedError) throw err;
      console.error("Category creation failed for", file.name, err);
      addUploadResult(tally, { uploaded: 0, failed: [failureLabel(file.name, err)] });
      return;
    }
    try {
      await startImport(id, { entries: choice.paths, mode: choice.mode, category_id: category });
      const outcome = await archiveOutcome(id);
      if (outcome.state === "failed") {
        addUploadResult(tally, { uploaded: 0, failed: [failureLabel(file.name, outcome.error?.detail)] });
        return;
      }
      // The server names what no model took with what failed with its model; the plan tells them apart.
      const skipped = new Set(choice.plan.skipped);
      addUploadResult(tally, {
        uploaded: outcome.prints.length,
        prints: outcome.prints,
        refused: outcome.failed.filter((path) => skipped.has(path)).map(lastSegment),
        failed: outcome.failed.filter((path) => !skipped.has(path)).map(lastSegment),
      });
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      if (err instanceof ArchiveStatusLost) {
        console.error("Lost track of the archive import for", file.name, err.cause);
        addUploadResult(tally, { uploaded: 0, failed: [], unchecked: [file.name] });
        return;
      }
      console.error("Archive import failed for", file.name, err);
      addUploadResult(tally, { uploaded: 0, failed: [failureLabel(file.name, err)] });
    }
  };

  /** Picked files and folders: planned by the server, then one request per model, each file in its folder there. A
   *  zip or tar no model takes is read as an archive of its own, filed in its folder's library folder. */
  const uploadPlanned = async (picked: UploadEntry[], tally: UploadTally) => {
    // Files picked go in the order picked; a folder's in name order, not the order the browser read them in.
    const entries = picked.some((entry) => entry.relativePath.includes("/")) ? picked.toSorted(byPath) : picked;
    const files = byPlannedPath(entries);
    const paths = [...files.keys()];
    const sizesOf = (some: readonly string[]) => some.map((path) => files.get(path)?.size ?? 0);
    const name = pickName(paths, (count) => t("importAs.files", { count }));
    let dryRun: UploadDryRun;
    try {
      dryRun = await printsApi.planUpload(paths, sizesOf(paths));
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      console.error("Upload plan failed for", name, err);
      addUploadResult(tally, { uploaded: 0, failed: [failureLabel(name, err)] });
      return;
    }
    const choice = await choose({
      name,
      entries: paths.map((path) => ({ path, size: files.get(path)?.size ?? 0 })),
      dryRun,
      replan: (ticked) => printsApi.planUpload(ticked, sizesOf(ticked)).catch(notingSignOut),
      opensArchives: true,
    });
    if (!choice) return;
    const opened = new Set(dryRun.archives);
    const archives = choice.plan.skipped.filter((path) => opened.has(path));
    tally.refused.push(...choice.plan.skipped.filter((path) => !opened.has(path)).map(lastSegment));

    const resolveCategory = categoryResolver(categoryId || null);
    // Batches upload without a notification per request; they get one summary at the end.
    const batched = choice.plan.models.length > 1;
    for (const model of choice.plan.models) {
      // One model of a folder is named after the folder, filed in the folders above it, as a model per folder is.
      const root = model.root ? model.root.split("/") : [];
      const modelName = model.name ?? root.at(-1);
      const label = modelName ?? lastSegment(model.files[0]);
      try {
        const category = await resolveCategory(model.name === null ? root.slice(0, -1) : model.category);
        const result = await printsApi.upload(
          model.files.flatMap((path) => files.get(path) ?? []),
          {
            category_id: category || undefined,
            mode: "multiplate",
            notify: !batched,
            name: modelName,
            folders: model.files.map((path) => folderInModel(path, model.root)),
          },
        );
        addUploadResult(tally, { uploaded: 1, failed: [], prints: result.prints, batched });
      } catch (err) {
        if (err instanceof UnauthorizedError) throw err;
        if (err instanceof NothingStandsAloneError) {
          addUploadResult(tally, { uploaded: 0, failed: [], refused: model.files.map(lastSegment), batched });
          continue;
        }
        console.error("Upload failed for", label, err);
        addUploadResult(tally, { uploaded: 0, failed: [failureLabel(label, err)], batched });
      }
    }
    for (const path of archives) {
      const file = files.get(path);
      if (file) await importArchive(file, tally, () => resolveCategory(path.split("/").slice(0, -1)));
    }
  };

  return { choose, uploadPlanned };
}
