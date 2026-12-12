import path from "node:path";
import { kindOfStored, standAloneOf } from "../files/kinds";
import { isJunk, normalizeFileName } from "../files/names";
import { isGltfName } from "../services/gltfPacker";

// How a set of files becomes models (D4): one model, a model per folder, or a model per file. It reads paths alone, so
// a dry run (POST /upload/plan) counts what the import then makes. Junk is dropped without a word; a file no model
// takes is `skipped`, for the way in to name.

export const PLAN_MODES = ["one", "folder", "files"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];

export type PlannedModel = {
  /** Its folder's name, or its file's without the extension; null for a model of the files at the top, which the way
   *  in names (the zip's name, a title). */
  name: string | null;
  /** The folders above it, outermost first: the category path it goes in. */
  category: string[];
  /** Its folder ("" at the top): each file's own folder in the model is its path under this. */
  root: string;
  /** Its files' paths, as given, in order. */
  files: string[];
};

export type IntakePlan = { mode: PlanMode; models: PlannedModel[]; skipped: string[] };

const folderOf = (file: string) => {
  const dir = path.posix.dirname(file);
  return dir === "." ? "" : dir;
};
const segments = (folder: string) => (folder ? folder.split("/") : []);
const nameOf = (file: string) => {
  const base = path.posix.basename(file);
  const ext = path.posix.extname(base);
  return ext && ext !== base ? base.slice(0, -ext.length) : base;
};

/** Whether the file makes a model on its own: a mesh, laser or sliced file, a script or a CAD source (K3). */
export function standsAlone(file: string): boolean {
  return standAloneOf(kindOfStored(path.posix.basename(file))) !== false;
}

/** A model's files beside what it stands on (D4-A): its plates, or with none its scripts and CAD files. A CAD file
 *  beside a mesh is one of them. */
export function supportingFiles(files: readonly string[]): string[] {
  const roles = files.map((file) => standAloneOf(kindOfStored(path.posix.basename(file))));
  const stands = roles.includes("plate") ? "plate" : "p0";
  return files.filter((_, at) => roles[at] !== stands);
}

/** The folders that hold a file that stands alone, each a model in "folder" mode, by path. */
function modelFolders(files: readonly string[]): string[] {
  return [...new Set(files.filter(standsAlone).map(folderOf))].toSorted();
}

/** The deepest folder of `roots` that holds `file`, or is above it; undefined when none does. */
function homeOf(file: string, roots: ReadonlySet<string>): string | undefined {
  for (let folder = folderOf(file); ; folder = folderOf(folder)) {
    if (roots.has(folder)) return folder;
    if (!folder) return undefined;
  }
}

// By the name it would be kept as, as standsAlone reads it: a trailing space or dot doesn't hide a scene.
const isScene = (file: string) => isGltfName(normalizeFileName(path.posix.basename(file)));

/** What each .gltf takes beside it in "files" mode: the scene parts and pictures in its folder and below, each going to
 *  the scene of the nearest folder above it that holds one, and to none where that folder holds two. */
function sceneCompanions(files: readonly string[], standing: ReadonlySet<string>): Map<string, string[]> {
  const scenesIn = new Map<string, string[]>();
  for (const scene of [...standing].filter(isScene)) {
    const folder = folderOf(scene);
    const held = scenesIn.get(folder);
    if (held) held.push(scene);
    else scenesIn.set(folder, [scene]);
  }
  const companions = new Map<string, string[]>();
  if (!scenesIn.size) return companions;
  for (const part of files) {
    const kind = kindOfStored(path.posix.basename(part));
    if (standing.has(part) || (kind !== "scene-part" && kind !== "picture")) continue;
    for (let folder = folderOf(part); ; folder = folderOf(folder)) {
      const scenes = scenesIn.get(folder);
      if (scenes) {
        if (scenes.length === 1) {
          const taken = companions.get(scenes[0]);
          if (taken) taken.push(part);
          else companions.set(scenes[0], [part]);
        }
        break;
      }
      if (!folder) break;
    }
  }
  return companions;
}

/** The folder every file shares, "" when they share none. */
function sharedFolder(files: readonly string[]): string {
  const [first, ...rest] = files.map((file) => segments(folderOf(file)));
  if (!first) return "";
  let shared = first.length;
  for (const each of rest) {
    let at = 0;
    while (at < shared && each[at] === first[at]) at++;
    shared = at;
  }
  return first.slice(0, shared).join("/");
}

/**
 * The plan for `paths` in `mode`:
 * - "one": every file in one model, when one of them stands alone; else none, and every file skipped.
 * - "folder": a folder holding a file that stands alone is a model; a folder inside it that holds none joins it, and
 *   the folders above it are its category path. Folders side by side never join (D4-E). A file under no such folder is
 *   skipped.
 * - "files": each file that stands alone is a model of its own; a .gltf's model takes the scene parts and pictures
 *   in its folder and below, but those of a folder with another scene of its own (sceneCompanions). Anything else is
 *   skipped.
 */
export function planIntake(paths: readonly string[], mode: PlanMode): IntakePlan {
  const files = [...new Set(paths)].filter((file) => !isJunk(file));
  if (mode === "one") {
    if (!files.some(standsAlone)) return { mode, models: [], skipped: files };
    const root = sharedFolder(files);
    return { mode, models: [{ name: null, category: [], root, files }], skipped: [] };
  }
  if (mode === "folder") {
    const roots = modelFolders(files);
    const byRoot = new Map<string, string[]>(roots.map((root) => [root, []]));
    const rootSet = new Set(roots);
    const skipped: string[] = [];
    for (const file of files) {
      const root = homeOf(file, rootSet);
      if (root === undefined) skipped.push(file);
      else byRoot.get(root)!.push(file);
    }
    const models = roots.map((root) => {
      const parts = segments(root);
      return { name: parts.at(-1) ?? null, category: parts.slice(0, -1), root, files: byRoot.get(root)! };
    });
    return { mode, models, skipped };
  }
  const standing = files.filter(standsAlone);
  const companions = sceneCompanions(files, new Set(standing));
  const taken = new Set([...standing, ...[...companions.values()].flat()]);
  const models: PlannedModel[] = standing.map((file) => {
    const root = folderOf(file);
    return { name: nameOf(file), category: segments(root), root, files: [file, ...(companions.get(file) ?? [])] };
  });
  return { mode, models, skipped: files.filter((file) => !taken.has(file)) };
}

/** A zip's default (D4-C), by its shape: one model, unless two or more folders each hold a file that stands alone. */
export function defaultMode(paths: readonly string[]): "one" | "folder" {
  return modelFolders(paths.filter((file) => !isJunk(file))).length >= 2 ? "folder" : "one";
}

/** Whether the files could become more than one model (D4-D): only then does an upload ask how. */
export function couldSplit(paths: readonly string[]): boolean {
  return [...new Set(paths)].filter((file) => !isJunk(file) && standsAlone(file)).length >= 2;
}

/** A file's folder in its planned model: its own folder under the model's, null at the model's top. */
export function folderInModel(file: string, model: Pick<PlannedModel, "root">): string | null {
  const folder = folderOf(file);
  const under = model.root ? folder.slice(model.root.length + 1) : folder;
  return under || null;
}
