import path from "node:path";
import { normalizeFileName, normalizeZipEntryPath } from "../files/names";
import type { UploadedFile } from "../services/uploadService";
import { isOpenedArchiveName, withoutArchiveExtension } from "../utils/archiveReader";
import { HttpError } from "../utils/fileUtils";
import { ownArchiveFiles } from "./archive";
import { planIntake } from "./plan";

/** One model's files from an upload: `from`, the request's files they came from; `temp`, files its caller removes once
 *  the model is made or refused. */
export type UploadGroup = { files: UploadedFile[]; from: UploadedFile[]; nameHint?: string; temp: string[] };

/** Each sent file's folder in its model, from a request's `folders` (a JSON array, one per file in the order sent);
 *  none without it. A folder that climbs out ("..") is refused. */
export function uploadFolders(raw: string | undefined, count: number): (string | null)[] {
  if (!raw) return Array.from({ length: count }, () => null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed) || parsed.length !== count) {
    throw new HttpError(400, "folders must list one folder (or null) per file sent");
  }
  return parsed.map((folder) => {
    if (folder === null || folder === "") return null;
    const clean = typeof folder === "string" && folder.length <= 1000 ? normalizeZipEntryPath(folder) : null;
    if (!clean) throw new HttpError(400, "A folder must be a path within the model");
    return clean;
  });
}

/** The path with " (n)" before its name's first dot, so a name read from its end keeps what it is:
 *  "Kit/body.stl" → "Kit/body (2).stl", "job.gcode.3mf" → "job (2).gcode.3mf". */
export function numberedPath(at: string, n: number): string {
  const slash = at.lastIndexOf("/") + 1;
  const name = at.slice(slash);
  const dot = name.indexOf(".", 1);
  return dot > 0 ? `${at.slice(0, slash)}${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${at} (${n})`;
}

/**
 * How one upload request's files become models (D4). A lone archive is one model of its files, as a link to one is
 * (D4-F). "multiplate" is one model of them all; "separate" is planned as a model per file, so a .gltf takes the parts
 * and pictures beside it rather than failing without them. `skipped`: files no model takes, for the caller to name.
 */
export async function uploadGroups(
  files: UploadedFile[],
  mode: "separate" | "multiplate",
  name?: string,
): Promise<{ groups: UploadGroup[]; skipped: UploadedFile[] }> {
  const [only] = files;
  const kept = only ? normalizeFileName(only.originalname) : "";
  if (files.length === 1 && isOpenedArchiveName(kept)) {
    const inner = await ownArchiveFiles(only.path);
    return {
      groups: [
        {
          files: inner,
          from: [only],
          nameHint: name ?? withoutArchiveExtension(kept),
          temp: inner.map((file) => file.path),
        },
      ],
      skipped: [],
    };
  }
  if (mode === "multiplate" || files.length === 1) {
    return { groups: [{ files, from: files, nameHint: name, temp: [] }], skipped: [] };
  }

  // By path, each file once: two picked files of one name are two models, as two picks of it would be.
  const byPath = new Map<string, UploadedFile>();
  for (const file of files) {
    const base = normalizeFileName(file.originalname);
    const at = file.folder ? path.posix.join(file.folder, base) : base;
    let key = at;
    for (let n = 2; byPath.has(key); n += 1) key = numberedPath(at, n);
    byPath.set(key, file);
  }
  const plan = planIntake([...byPath.keys()], "files");
  const pick = (keys: readonly string[]) => keys.flatMap((key) => byPath.get(key) ?? []);
  return {
    groups: plan.models.map((model) => ({ files: pick(model.files), from: pick(model.files), temp: [] })),
    skipped: pick(plan.skipped),
  };
}
