import path from "node:path";
import { kindOfStored, LEGACY, standAloneOf } from "../files/kinds";
import { isJunk, normalizeFileName } from "../files/names";
import { isGltfName } from "../services/gltfPacker";
import { PICTURE_MAX_BYTES } from "../uploadMiddleware";
import { isOpenedArchiveName } from "../utils/archiveReader";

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

export type RoleCounts = { plates: number; supporting: number; pictures: number };

/** What a model's files become, as an upload sorts them (sortUpload): its renderable meshes are its plates, or with
 *  none its laser and sliced files; a raster picture up to the gallery's limit is a picture; the rest are supporting
 *  files, apart from what a plate-less model stands on (its scripts and CAD files, D4-A) and a scene's parts, which
 *  pack into its .glb. A size left out counts as within the limit. */
export function roleCounts(files: readonly string[], sizes?: ReadonlyMap<string, number>): RoleCounts {
  const ext = (file: string) => path.posix.extname(normalizeFileName(path.posix.basename(file))).toLowerCase();
  const kind = (file: string) => kindOfStored(path.posix.basename(file));
  // A scene is packed into a .glb before the upload sorts it, so it's drawn as one is.
  const renderable = files.filter((file) => LEGACY.renderable.has(ext(file)) || isScene(file));
  const plates = renderable.length ? renderable : files.filter((file) => standAloneOf(kind(file)) === "plate");
  const packs = files.some(isScene);
  const rest = files.filter(
    (file) =>
      !plates.includes(file) &&
      !(packs && kind(file) === "scene-part") &&
      !(!plates.length && standAloneOf(kind(file)) === "p0"),
  );
  const pictures = rest.filter(
    (file) => LEGACY.photo.has(ext(file)) && (sizes?.get(file) ?? 0) <= PICTURE_MAX_BYTES,
  ).length;
  return { plates: plates.length, supporting: rest.length - pictures, pictures };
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
 *  the scene of the nearest folder above it that holds one. Where that folder holds two, a part goes to the one whose
 *  name it shares ("ship.bin" to "ship.gltf", as exporters write them), and to none otherwise. */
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
        const scene = scenes.length === 1 ? scenes[0] : scenes.find((one) => nameOf(one) === nameOf(part));
        if (scene) {
          const taken = companions.get(scene);
          if (taken) taken.push(part);
          else companions.set(scene, [part]);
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

export type PlanCounts = RoleCounts & { models: number; skipped: number };
export type DryRun = {
  default_mode: "one" | "folder";
  asks: boolean;
  /** The paths that make a model on their own, and those the server opens as an archive: what a client shows and
   *  sends on, without a list of kinds of its own. */
  stand_alone: string[];
  archives: string[];
  plans: Record<PlanMode, { models: PlannedModel[]; skipped: string[]; counts: PlanCounts }>;
};

/** What each mode would make of the paths, the mode their shape proposes (D4-C), and whether to ask (D4-D): the
 *  answer to a dry run, of an upload's paths or an archive's entries (with their sizes). */
export function dryRun(paths: readonly string[], sizes?: ReadonlyMap<string, number>): DryRun {
  const plans = Object.fromEntries(
    PLAN_MODES.map((mode) => {
      const { models, skipped } = planIntake(paths, mode);
      const roles = models.map((model) => roleCounts(model.files, sizes));
      const sum = (key: keyof RoleCounts) => roles.reduce((total, one) => total + one[key], 0);
      const counts = {
        models: models.length,
        plates: sum("plates"),
        supporting: sum("supporting"),
        pictures: sum("pictures"),
        skipped: skipped.length,
      };
      return [mode, { models, skipped, counts }];
    }),
  ) as DryRun["plans"];
  const kept = [...new Set(paths)].filter((file) => !isJunk(file));
  return {
    default_mode: defaultMode(paths),
    asks: couldSplit(paths),
    stand_alone: kept.filter(standsAlone),
    archives: kept.filter((file) => isOpenedArchiveName(normalizeFileName(path.posix.basename(file)))),
    plans,
  };
}
