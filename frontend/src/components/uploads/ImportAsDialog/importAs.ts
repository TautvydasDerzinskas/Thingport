import type { ContentKind, PlanCounts, PlanMode, UploadDryRun } from "../../../api/prints";

// The "Import as" choice (mock 5A): how a zip's, a folder's or a pick's files become models, as the server plans them
// (backend/src/intake/plan.ts). The browser only offers the modes and shows the server's counts; it never sorts files.

export const PLAN_MODES: readonly PlanMode[] = ["one", "folder", "files"];

const LAST_MODE_KEY = "thingport.importAs.mode";

/** The modes worth offering: a model per folder only when some file sits in a folder. */
export function modesFor(paths: readonly string[]): PlanMode[] {
  return paths.some((path) => path.includes("/")) ? [...PLAN_MODES] : ["one", "files"];
}

/** The mode to start on: a model per folder where the files' shape proposes it (D4-C), otherwise the last one picked
 *  in this browser where it's offered, otherwise the shape's. */
export function startingMode(
  dryRun: Pick<UploadDryRun, "default_mode">,
  modes: readonly PlanMode[],
  last: PlanMode | null,
): PlanMode {
  if (dryRun.default_mode === "folder" && modes.includes("folder")) return "folder";
  if (last && modes.includes(last)) return last;
  return dryRun.default_mode;
}

/** The last mode picked in this browser, if any. */
export function lastMode(storage: Pick<Storage, "getItem"> | null = safeStorage()): PlanMode | null {
  const value = storage?.getItem(LAST_MODE_KEY) ?? null;
  return PLAN_MODES.find((mode) => mode === value) ?? null;
}

export function rememberMode(mode: PlanMode, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(LAST_MODE_KEY, mode);
  } catch {
    // Storage full or refused: the choice just isn't remembered.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export type CountKey = keyof PlanCounts;

/** A count line's parts, in order: the models always, the rest only when there are some. */
export function countParts(counts: PlanCounts): { key: CountKey; count: number }[] {
  const order: CountKey[] = ["models", "plates", "supporting", "pictures", "skipped"];
  return order.filter((key) => key === "models" || counts[key] > 0).map((key) => ({ key, count: counts[key] }));
}

/** A file's folder in its model: its path under the model's root, without its name; null at the model's top. */
export function folderInModel(file: string, root: string): string | null {
  const inside = root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file;
  const at = inside.lastIndexOf("/");
  return at > 0 ? inside.slice(0, at) : null;
}

/** Whether two sets hold the same paths. */
export function samePaths(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every((path) => a.has(path));
}

/** A file the dialog lists: its path in the zip or the pick, its size, and what it is where the server said. */
export type ImportAsEntry = { path: string; size: number; kind?: ContentKind | string };

/** What the server opens as an archive (its archiveReader's OPENED_ARCHIVE_EXTENSIONS). */
const ARCHIVE_EXTENSIONS = [".zip", ".tar", ".tar.gz", ".tgz"];

export function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** The kinds that make a model on their own (the server's standAloneOf), tagged as such in the list. */
const STANDS_ALONE = new Set(["mesh", "laser", "sliced", "cad", "script"]);

export function standsAloneKind(kind: string | undefined): boolean {
  return kind !== undefined && STANDS_ALONE.has(kind);
}

/** The short tag a row shows: the extension, upper-cased. */
export function extensionTag(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const at = name.lastIndexOf(".");
  return at > 0 ? name.slice(at + 1, at + 5).toUpperCase() : "";
}

export type TreeRow =
  | { type: "folder"; path: string; name: string; depth: number; files: string[] }
  | { type: "file"; path: string; name: string; depth: number; entry: ImportAsEntry };

type Folder = { folders: Map<string, Folder>; files: ImportAsEntry[] };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The entries as a tree, flattened to rows: in each folder its folders first, then its files, by name. A folder row
 *  carries every file below it, for its checkbox. */
export function treeRows(entries: readonly ImportAsEntry[]): TreeRow[] {
  const top: Folder = { folders: new Map(), files: [] };
  for (const entry of entries) {
    const parts = entry.path.split("/");
    parts.pop();
    let folder = top;
    for (const part of parts) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.push(entry);
  }
  const rows: TreeRow[] = [];
  const walk = (folder: Folder, at: string, depth: number): string[] => {
    const below: string[] = [];
    for (const name of [...folder.folders.keys()].toSorted(byName)) {
      const path = at ? `${at}/${name}` : name;
      const row: TreeRow = { type: "folder", path, name, depth, files: [] };
      rows.push(row);
      row.files = walk(folder.folders.get(name)!, path, depth + 1);
      below.push(...row.files);
    }
    for (const entry of folder.files.toSorted((a, b) => byName(a.path, b.path))) {
      rows.push({ type: "file", path: entry.path, name: entry.path.slice(at ? at.length + 1 : 0), depth, entry });
      below.push(entry.path);
    }
    return below;
  };
  walk(top, "", 0);
  return rows;
}

/** A folder's checkbox: every file below it ticked, some, or none. */
export function folderState(files: readonly string[], selected: ReadonlySet<string>): "all" | "some" | "none" {
  const ticked = files.filter((file) => selected.has(file)).length;
  if (!ticked) return "none";
  return ticked === files.length ? "all" : "some";
}

/** Ticks every file below a folder, or unticks them all when every one is ticked already. */
export function toggleFolder(files: readonly string[], selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected);
  const all = folderState(files, selected) === "all";
  for (const file of files) {
    if (all) next.delete(file);
    else next.add(file);
  }
  return next;
}
