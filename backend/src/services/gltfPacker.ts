import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "../utils/fileUtils";
import { PACKED_SCENE_EXTENSION } from "../files/kinds";
import { normalizeFileName } from "../files/names";

// A .gltf is a JSON scene whose geometry sits in .bin files and whose textures sit in image files beside it, found by
// relative path. Thingport stores a model's files apart and serves them by id, so those paths would lead nowhere: a
// .gltf is packed here with the files it uses into one .glb, the same scene in a single file, and that is what's kept.

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ktx2": "image/ktx2",
};

type GltfJson = {
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string }[];
  [key: string]: unknown;
};

export const isGltfName = (name: string) => path.extname(name).toLowerCase() === PACKED_SCENE_EXTENSION;

const isDataUri = (uri: string) => uri.startsWith("data:");
const isRemoteUri = (uri: string) => /^[a-z][a-z0-9+.-]*:/i.test(uri) && !isDataUri(uri);

function decodeDataUri(uri: string): { bytes: Buffer; mime: string } | null {
  const match = /^data:([^;,]*)((?:;[^;,]*)*?),(.*)$/s.exec(uri);
  if (!match) return null;
  const base64 = match[2].split(";").includes("base64");
  try {
    const bytes = base64 ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]), "utf8");
    return { bytes, mime: match[1] };
  } catch {
    // A stray % in the payload: unreadable, as a missing file is.
    return null;
  }
}

function parseGltf(bytes: Buffer, name: string): GltfJson {
  try {
    const json = JSON.parse(bytes.toString("utf8").replace(/^﻿/, "")) as GltfJson;
    if (json && typeof json === "object" && !Array.isArray(json)) return json;
  } catch {
    // Falls through to the error below.
  }
  throw new HttpError(400, `${name} isn't a readable glTF file`);
}

/** The files a .gltf points at (its .bin buffers and textures), as written in it: relative paths, not data URIs. */
export function gltfFileReferences(bytes: Buffer, name = "scene.gltf"): string[] {
  const json = parseGltf(bytes, name);
  const uris = [...(json.buffers ?? []), ...(json.images ?? [])]
    .map((entry) => entry.uri)
    .filter((uri): uri is string => typeof uri === "string" && !isDataUri(uri) && !isRemoteUri(uri));
  return [...new Set(uris)];
}

const pad4 = (length: number) => (4 - (length % 4)) % 4;

/**
 * The .gltf in `bytes` as one .glb, with every buffer and texture it points at read through `read` (a relative URI
 * in, the file's bytes out, with the name of the file they came from when it's known, or null when it isn't there).
 * A missing buffer is an error, since the scene has no geometry without it; a missing texture is left pointing where
 * it did, and the scene shows without it.
 */
export async function packGltf(
  bytes: Buffer,
  name: string,
  read: (uri: string) => Promise<Buffer | { data: Buffer; name: string } | null>,
): Promise<Buffer> {
  const json = parseGltf(bytes, name);
  const readFile = async (uri: string) => {
    const found = await read(uri);
    return found === null || Buffer.isBuffer(found) ? { data: found, name: undefined } : found;
  };
  const parts: Buffer[] = [];
  let length = 0;
  const append = (data: Buffer) => {
    const offset = length;
    parts.push(data);
    length += data.length;
    const padding = pad4(data.length);
    if (padding) {
      parts.push(Buffer.alloc(padding));
      length += padding;
    }
    return offset;
  };

  const bufferOffsets: number[] = [];
  for (const buffer of json.buffers ?? []) {
    const uri = buffer.uri;
    let data: Buffer | null = null;
    if (typeof uri === "string") {
      data = isDataUri(uri)
        ? (decodeDataUri(uri)?.bytes ?? null)
        : isRemoteUri(uri)
          ? null
          : (await readFile(uri)).data;
    }
    if (!data) {
      throw new HttpError(400, `${name} needs ${uri ?? "a buffer"}, which wasn't uploaded with it`);
    }
    if (data.length < buffer.byteLength) {
      throw new HttpError(400, `${uri} is shorter than ${name} says it is`);
    }
    bufferOffsets.push(append(data.subarray(0, buffer.byteLength)));
  }

  const bufferViews = json.bufferViews ?? [];
  for (const view of bufferViews) {
    const base = bufferOffsets[view.buffer];
    if (base === undefined) throw new HttpError(400, `${name} isn't a readable glTF file`);
    view.byteOffset = base + (view.byteOffset ?? 0);
    view.buffer = 0;
  }

  for (const image of json.images ?? []) {
    const uri = image.uri;
    if (typeof uri !== "string" || isRemoteUri(uri)) continue;
    const decoded = isDataUri(uri) ? decodeDataUri(uri) : null;
    const found = decoded || isDataUri(uri) ? null : await readFile(uri);
    const data = decoded ? decoded.bytes : (found?.data ?? null);
    if (!data) continue;
    // Typed by the file it was found as, under the name it's kept by: a scene's name for it, or the name it was sent
    // under, can only lead to it ("texture.jpg%20", "texture.jpg ").
    const typedBy = found?.name ? normalizeFileName(path.basename(found.name)) : uri.split(/[?#]/)[0];
    const mimeType = image.mimeType || decoded?.mime || IMAGE_MIME[path.extname(typedBy).toLowerCase()] || "image/png";
    bufferViews.push({ buffer: 0, byteOffset: append(data), byteLength: data.length });
    image.bufferView = bufferViews.length - 1;
    image.mimeType = mimeType;
    delete image.uri;
  }

  if (bufferViews.length) json.bufferViews = bufferViews;
  if (length) json.buffers = [{ byteLength: length }];
  else delete json.buffers;

  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(pad4(jsonBytes.length), 0x20)]);
  const binChunk = Buffer.concat(parts);
  const total = 12 + 8 + jsonChunk.length + (length ? 8 + binChunk.length : 0);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const chunkHeader = (size: number, type: number) => {
    const out = Buffer.alloc(8);
    out.writeUInt32LE(size, 0);
    out.writeUInt32LE(type, 4);
    return out;
  };
  return Buffer.concat([
    header,
    chunkHeader(jsonChunk.length, CHUNK_JSON),
    jsonChunk,
    ...(length ? [chunkHeader(binChunk.length, CHUNK_BIN), binChunk] : []),
  ]);
}

/** A file among others, as its relative path (or bare name) and where its bytes are on disk. */
export type PackableFile = { name: string; path: string };

/** `uri`, as written in the .gltf at `gltfName`, among `files`: by its path from the .gltf's folder, else by its
 *  file name alone, when only one file in the folder that path names has it, or one sent without a folder (an upload
 *  carries names, not folders). A file in a folder below isn't taken for a bare name: it may be another scene's. */
function findReferenced<T extends PackableFile>(
  files: T[],
  gltfName: string,
  uri: string,
  { looseNames = false }: PackOptions = {},
): T | undefined {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // A stray % in a file name: match it as written.
  }
  const rawFolder = path.posix.dirname(gltfName.replace(/\\/g, "/"));
  const rawPathOf = (file: T) => path.posix.normalize(file.name.replace(/\\/g, "/"));
  // The file named exactly as the scene writes it, first: two names can differ only in how they're composed. Two
  // sent under that name are neither, whichever came first.
  const exact = files.filter((file) => rawPathOf(file) === path.posix.normalize(path.posix.join(rawFolder, decoded)));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const folder = rawFolder.normalize("NFC");
  const wanted = path.posix.normalize(path.posix.join(folder, decoded.normalize("NFC")));
  const pathOf = (file: T) => rawPathOf(file).normalize("NFC");
  // Read from disk, the scene's own folder is the one spelled as it is there, so a file is taken only from a path that
  // begins with it so spelled, as far as the scene's path stays in it: a folder composed otherwise is another folder
  // where names aren't composed. What the scene writes past it may be composed either way.
  const relParts = path.posix.normalize(decoded).split("/");
  let ups = 0;
  while (relParts[ups] === "..") ups += 1;
  const ownParts = path.posix.normalize(rawFolder) === "." ? [] : path.posix.normalize(rawFolder).split("/");
  const own = ownParts.slice(0, Math.max(0, ownParts.length - ups));
  const inOwnFolder = (file: T) => {
    if (looseNames) return true;
    const parts = rawPathOf(file).split("/");
    return own.every((part, at) => parts[at] === part);
  };
  // A file's folder, and the one the scene names: in any case where names may have lost their folders' spelling on
  // the way; as spelled where they're read from disk, which may tell "Left" and "left" apart, the scene's own folder
  // as spelled there.
  const dirKey = (relative: string) =>
    looseNames ? path.posix.dirname(relative).toLowerCase() : path.posix.dirname(relative);
  const sameDir = (file: T) => dirKey(pathOf(file)) === dirKey(wanted) && inOwnFolder(file);
  const baseKey = (relative: string) => path.posix.basename(relative).toLowerCase();
  const kept = (name: string) => normalizeFileName(name).normalize("NFC").toLowerCase();
  // ".." stays itself: kept, it would read as a folder of that name ("imported-file").
  const keptPath = (relative: string) =>
    relative
      .split("/")
      .map((part) => (part === ".." ? part : kept(part)))
      .join("/");
  const keptName = (relative: string) => kept(path.posix.basename(relative));
  // In the folder spelled as the scene writes it first, then in one only composed alike, or in another case from a
  // caller's names: the folder it names, when it's there, before another that only reads the same, for every way a
  // name is matched in it.
  const rawWantedDir = path.posix.dirname(path.posix.normalize(path.posix.join(rawFolder, decoded)));
  const asWritten = (file: T) => sameDir(file) && path.posix.dirname(rawPathOf(file)) === rawWantedDir;
  for (const inDir of [asWritten, sameDir]) {
    // Composed on both sides, as names are kept, but only when that finds one file: a scene written on one
    // system names a file another composed.
    const byPath = files.filter((file) => pathOf(file) === wanted && inDir(file));
    if (byPath.length === 1) return byPath[0];
    if (byPath.length > 1) return undefined;
    // Then the whole path, its name in any case, when that finds one file: "Base.png" for a scene's "base.png".
    const byCase = files.filter((file) => inDir(file) && baseKey(pathOf(file)) === baseKey(wanted));
    if (byCase.length === 1) return byCase[0];
    if (byCase.length > 1) return undefined;
    // Then by its whole path as it'll be kept: "textures/base.png " sent for "textures/base.png", before any file of
    // its name alone is taken. From a folder read from disk only the name is read as kept, as a folder spelled
    // otherwise is another folder.
    // A caller's names as kept, whole, once the folder as written has none: its folders may have been padded too.
    const byKeptPath = files.filter((file) =>
      looseNames && inDir === sameDir
        ? keptPath(pathOf(file)) === keptPath(wanted)
        : inDir(file) && keptName(pathOf(file)) === keptName(wanted),
    );
    if (byKeptPath.length) return byKeptPath.length === 1 ? byKeptPath[0] : undefined;
  }
  // By its name alone, then by its name as it'll be kept ("buffer.bin " sent for a scene's "buffer.bin"), each when
  // that finds one file: first among those beside the scene and in the folder it names, then, from a caller's names,
  // among files that came without folders, wherever the scene is; so one in another folder is never taken for it, and
  // one beside it goes before one that lost its folder. That folder is read as kept only from a caller's names; on disk
  // a folder spelled otherwise is another.
  const base = path.posix.basename(wanted).toLowerCase();
  const inFolder = (file: T) => folder === "." || pathOf(file).startsWith(`${folder}/`);
  const bare = (file: T) => !pathOf(file).includes("/");
  // Beside the scene, in its own folder: as spelled there on disk, in any case among a caller's names.
  const besideScene = (file: T) =>
    looseNames
      ? dirKey(pathOf(file)) === folder.toLowerCase()
      : path.posix.dirname(rawPathOf(file)) === path.posix.normalize(rawFolder);
  const keptDir = (relative: string) => {
    const parent = path.posix.dirname(relative);
    return parent === "." ? "" : keptPath(parent);
  };
  const sameKeptDir = (file: T) => keptDir(pathOf(file)) === keptDir(wanted);
  const near = [
    (file: T, inItsFolder: (file: T) => boolean) => besideScene(file) || (inFolder(file) && inItsFolder(file)),
    (file: T) => looseNames && bare(file),
  ];
  for (const among of near) {
    const byName = files.filter(
      (file) => path.posix.basename(pathOf(file)).toLowerCase() === base && among(file, sameDir),
    );
    if (byName.length) return byName.length === 1 ? byName[0] : undefined;
    const byKept = files.filter(
      (file) =>
        kept(path.posix.basename(pathOf(file))) === kept(base) && among(file, looseNames ? sameKeptDir : sameDir),
    );
    if (byKept.length) return byKept.length === 1 ? byKept[0] : undefined;
  }
  return undefined;
}

/**
 * Packs each .gltf among `files` with the files it points at. Returns what's left: the files no .gltf used, and for
 * each .gltf a .glb written to a new path from `tempPath`, named as the .gltf was (`made` gives it the rest of its
 * shape). The packed files leave the list but stay on disk, for the caller to clean up with the rest.
 */
/** The files among `files` the .gltf `gltf` points at, found as packing finds them; none when it can't be read. */
export async function gltfReferencedFiles<T extends PackableFile>(
  files: T[],
  gltf: T,
  options: PackOptions = {},
): Promise<T[]> {
  let uris: string[];
  try {
    uris = gltfFileReferences(await fs.readFile(gltf.path), path.basename(gltf.name));
  } catch {
    return [];
  }
  const found = uris.map((uri) => findReferenced(files, gltf.name, uri, options));
  return [...new Set(found.filter((file): file is T => !!file && !isGltfName(file.name)))];
}

/** `looseNames`: the names may have lost their folders on the way (a caller's own, as MCP and the API take them), so
 *  a file without one is taken for a scene wherever it is. Without, as a folder read from disk is, a file is only
 *  taken from the scene's folder or the one it names: a file at the top isn't another folder's. */
export type PackOptions = {
  looseNames?: boolean;
  /** Only the scene at this path is packed, for a caller that decided which of its files are scenes: another whose
   *  name reads as a .gltf (one sent as "a.gltf/", kept as "a.gltf_") is one of the files, which no scene takes. */
  scenePath?: string;
};

export async function packGltfFiles<T extends PackableFile>(
  files: T[],
  tempPath: () => string,
  made: (gltf: T, glbPath: string, glbName: string) => T,
  options: PackOptions = {},
): Promise<{ files: T[]; packed: T[] }> {
  const gltfs = files.filter(
    (file) => isGltfName(file.name) && (options.scenePath === undefined || file.path === options.scenePath),
  );
  if (!gltfs.length) return { files, packed: [] };

  const used = new Set<T>(gltfs);
  const glbs = new Map<T, T>();
  const written: string[] = [];
  try {
    for (const gltf of gltfs) {
      const bytes = await fs.readFile(gltf.path);
      const glb = await packGltf(bytes, path.basename(gltf.name), async (uri) => {
        const file = findReferenced(files, gltf.name, uri, options);
        if (!file || isGltfName(file.name)) return null;
        used.add(file);
        return { data: await fs.readFile(file.path), name: file.name };
      });
      const glbPath = tempPath();
      // Listed before it's written: a write that fails part-way leaves a file to clean up too.
      written.push(glbPath);
      await fs.writeFile(glbPath, glb);
      glbs.set(gltf, made(gltf, glbPath, gltf.name.replace(/\.gltf$/i, ".glb")));
    }
  } catch (err) {
    await Promise.all(written.map((file) => fs.rm(file, { force: true }).catch(() => undefined)));
    throw err;
  }
  return {
    files: files.flatMap((file) => (glbs.has(file) ? [glbs.get(file)!] : used.has(file) ? [] : [file])),
    packed: [...used],
  };
}
