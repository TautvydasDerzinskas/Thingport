import path from "node:path";
import { prisma } from "../db";
import { STORAGE } from "../config";
import { fileState } from "../modelFiles/storageFs";
import { HttpError } from "../utils/fileUtils";
import { mapWithConcurrency } from "../utils/concurrency";
import { assetKindOf, listAssetFiles, type AssetKind } from "./modelAssets";
import { managedPrintFilePath, printFileStillNames } from "./printFileService";
import { plateStillNames } from "./printService";
import { planSupportingCleanup, type SupportingFilter } from "./supportingCleanup";
import type { StoredRow } from "../utils/sendStored";

// Administration's look at the managed model files, laid out as the storage template put them. The plates and
// supporting files come from their saved paths rather than a walk of the disk, so it's quick and only shows the
// models' own files; only those in the folder being looked at are checked on disk, through the file door, so one the
// disk can't read shows as unreadable rather than missing. Each model's pictures folder is read from disk, as most of
// what's in it has no row; a folder there the disk can't list is shown as unreadable too, rather than left out. A search
// looks across all of it the same way, and checks the disk only for the files it shows, or, asked for missing ones, for
// every model and supporting file it could match.

/** What a file is, in the groups the Storage card's bar draws. */
export const STORAGE_GROUPS = ["model", "supporting", "prepared", "pictures", "previews", "slicer"] as const;
export type StorageGroup = (typeof STORAGE_GROUPS)[number];
export type GroupBytes = Record<StorageGroup, number>;

export type StorageFolder = {
  name: string;
  path: string;
  label: string | null;
  files: number;
  bytes: number;
  /** Of those bytes, how many are of each group. */
  kinds: GroupBytes;
  /** A model's pictures folder. */
  pictures: boolean;
  /** The error's code (e.g. "EIO") when the disk couldn't list it, so what's in it may not all be shown. */
  error_code: string | null;
};
/** "unreadable": the disk couldn't say whether it's there (EIO, EACCES, ...), so it may still be. */
export type StorageFileLocation = "managed" | "source" | "missing" | "unreadable";
/** "plate" is a model file; "file" a supporting one; "prepared" the model's prepared print; "license" the LICENSE.txt
 *  Thingport writes; the rest are pictures. */
export type StorageFileKind = "plate" | "file" | "prepared" | "license" | AssetKind;
export type StorageFile = {
  name: string;
  path: string;
  /** The folder it's in, "" at the top. */
  folder: string;
  kind: StorageFileKind;
  plate_id: string | null;
  /** A supporting file's, the prepared print's or the licence's own id. */
  file_id: string | null;
  print_id: string;
  print_name: string;
  owner_id: string;
  owner_name: string;
  /** A supporting file's: "import" when an import kept it from the model's site, "added" otherwise (PrintFile.importedFrom
   *  null, which a clean-up of what imports kept spares). */
  origin: "import" | "added" | null;
  /** The model's site, with "import". */
  site: string | null;
  size: number;
  /** "source": read where it was picked up from (a tool's file), never from its own path; "missing": not there. */
  location: StorageFileLocation;
  /** With "unreadable", the error's code, e.g. "EIO". */
  error_code: string | null;
};
export type StorageListing = {
  path: string;
  crumbs: { name: string; path: string; label: string | null }[];
  folders: StorageFolder[];
  files: StorageFile[];
  /** All that's below the folder, its own files included. */
  total: { files: number; bytes: number; kinds: GroupBytes };
  /** The folder's own: the disk couldn't list all of it, so it may hold more than shown. */
  error_code: string | null;
};

export type StorageSearch = {
  /** Part of a file's name or its model's, in any case; "" for any. */
  text: string;
  /** Only files of these groups; none for any. */
  groups: readonly StorageGroup[];
  /** Only model, supporting and prepared files that aren't there. */
  missing: boolean;
  /** Only the files this clean-up of supporting files would delete now. */
  supporting: SupportingFilter | null;
};
export type StorageSearchResult = {
  /** The biggest first, `SEARCH_LIMIT` at most. */
  files: StorageFile[];
  total: { files: number; bytes: number };
};

type ModelRef = { id: string; name: string; userId: string; sourceProvider: string | null };
type Located = { location: StorageFileLocation; code: string | null };
type Entry = {
  /** Relative to storage, with "/". */
  path: string;
  size: number;
  kind: StorageFileKind;
  plateId: string | null;
  fileId: string | null;
  /** A supporting file an import kept. */
  imported: boolean;
  print: ModelRef;
  /** Only asked of the files in the folder being looked at. */
  location: () => Promise<Located>;
};

const USER_FOLDER_RE = /^u-(.+)$/;
// Pictures folders are read a few at a time, so a big library doesn't open every one at once; so are the files of
// the folder being looked at.
const PICTURE_FOLDER_READS = 16;
const FILE_LOOKS = 16;
// A search answers with the biggest files it matched, and counts the rest.
export const SEARCH_LIMIT = 200;
// Storage paths are written with the server's separator; the page always gets "/".
const toSlash = (p: string) => p.split(path.sep).join("/");
const toNative = (p: string) => p.split("/").join(path.sep);
const MODEL_SELECT = { select: { id: true, name: true, userId: true, sourceProvider: true } } as const;
const errorCode = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code ?? "UNKNOWN";

export function groupOf(kind: StorageFileKind): StorageGroup {
  if (kind === "plate") return "model";
  if (kind === "file" || kind === "license") return "supporting";
  if (kind === "prepared") return "prepared";
  if (kind === "preview") return "previews";
  if (kind === "slicer") return "slicer";
  return "pictures";
}

const noBytes = (): GroupBytes => ({ model: 0, supporting: 0, prepared: 0, pictures: 0, previews: 0, slicer: 0 });

function normalizeFolder(raw: string): string {
  const parts = raw.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) throw new HttpError(400, "Invalid folder");
  return parts.join("/");
}

async function userNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, displayName: true },
  });
  return new Map(users.map((user) => [user.id, user.displayName]));
}

async function userLabels(folderNames: string[]): Promise<Map<string, string>> {
  const names = await userNames(folderNames.flatMap((name) => USER_FOLDER_RE.exec(name)?.[1] ?? []));
  return new Map([...names].map(([id, name]) => [`u-${id}`, name]));
}

const byName = (a: { name: string; label?: string | null }, b: { name: string; label?: string | null }) =>
  (a.label ?? a.name).localeCompare(b.label ?? b.name, undefined, { numeric: true });

/** A row's file as the browser shows it: `there` when a file is at `abs`, "missing" when nothing or a folder is, and
 *  "unreadable", with the error's code, when the disk couldn't say. */
async function look(abs: string, there: "managed" | "source"): Promise<Located> {
  try {
    const { state } = await fileState(abs, "browser.location");
    return { location: state === "file" ? there : "missing", code: null };
  } catch (err) {
    return { location: "unreadable", code: errorCode(err) };
  }
}

// A plate with a sourcePath (a tool's) is read there only: nothing at its storagePath is its own.
const plateLocation = (storagePath: string, sourcePath: string | null) =>
  sourcePath ? look(sourcePath, "source") : look(path.join(STORAGE, storagePath), "managed");

/** Every file of the models below `folder`, or of the one whose pictures folder it's in, and each folder among their
 *  pictures the disk couldn't list, with the error's code. */
async function entriesUnder(
  folder: string,
  { pictures: withPictures = true } = {},
): Promise<{ entries: Entry[]; pictureFolders: Set<string>; unreadableFolders: Map<string, string> }> {
  const below = folder ? { startsWith: toNative(folder) + path.sep } : undefined;
  const parts = folder ? folder.split("/") : [];
  // Inside a pictures folder, the model it belongs to is found by the folder or one above it.
  const enclosing = parts.map((_, index) => toNative(parts.slice(0, index + 1).join("/")));
  const [plates, files, homes] = await Promise.all([
    prisma.plate.findMany({
      where: below ? { storagePath: below } : undefined,
      select: { id: true, storagePath: true, sourcePath: true, size: true, print: MODEL_SELECT },
    }),
    prisma.printFile.findMany({
      where: below ? { storagePath: below } : undefined,
      select: { id: true, storagePath: true, size: true, role: true, importedFrom: true, print: MODEL_SELECT },
    }),
    withPictures
      ? prisma.print.findMany({
          where: below
            ? { OR: [{ assetsPath: below }, { assetsPath: { in: enclosing } }] }
            : { assetsPath: { not: null } },
          select: { id: true, name: true, userId: true, sourceProvider: true, assetsPath: true },
        })
      : [],
  ]);

  const entries: Entry[] = [
    ...plates.map((plate) => ({
      path: toSlash(plate.storagePath),
      size: Number(plate.size),
      kind: "plate" as const,
      plateId: plate.id,
      fileId: null,
      imported: false,
      print: plate.print,
      location: () => plateLocation(plate.storagePath, plate.sourcePath),
    })),
    ...files.map((file) => ({
      path: toSlash(file.storagePath),
      size: Number(file.size),
      kind:
        file.role === "LICENSE"
          ? ("license" as const)
          : file.role === "PREPARED"
            ? ("prepared" as const)
            : ("file" as const),
      plateId: null,
      fileId: file.id,
      imported: file.importedFrom !== null,
      print: file.print,
      location: () => look(path.join(STORAGE, file.storagePath), "managed"),
    })),
  ];
  // Another model's files can be in a pictures folder, when a category puts them there; they're listed as its own.
  // The deepest folders go first, so a model's pictures folder inside another's keeps its pictures.
  const listed = new Set(entries.map((entry) => entry.path));
  const unreadableFolders = new Map<string, string>();
  const deepestFirst = homes.toSorted((a, b) => b.assetsPath!.length - a.assetsPath!.length);
  const pictures = await mapWithConcurrency(deepestFirst, PICTURE_FOLDER_READS, async (print) => {
    const home = toSlash(print.assetsPath!);
    const found = await listAssetFiles(print.assetsPath!);
    for (const unreadable of found.unreadable) {
      unreadableFolders.set(unreadable.path ? `${home}/${unreadable.path}` : home, unreadable.code);
    }
    return found.files.map((file) => ({
      path: `${home}/${file.path}`,
      size: file.size,
      kind: assetKindOf(file.path),
      plateId: null,
      fileId: null,
      imported: false,
      print: { id: print.id, name: print.name, userId: print.userId, sourceProvider: print.sourceProvider },
      location: async (): Promise<Located> => ({ location: "managed", code: null }),
    }));
  });
  for (const picture of pictures.flat()) {
    if (listed.has(picture.path)) continue;
    listed.add(picture.path);
    entries.push(picture);
  }
  return { entries, pictureFolders: new Set(homes.map((print) => toSlash(print.assetsPath!))), unreadableFolders };
}

/** The rows of `entries`, as the page gets them, each looked for on disk. */
async function filesOut(entries: Entry[]): Promise<StorageFile[]> {
  const owners = await userNames(entries.map((entry) => entry.print.userId));
  return mapWithConcurrency(entries, FILE_LOOKS, async (entry): Promise<StorageFile> => {
    const { location, code } = await entry.location();
    const slash = entry.path.lastIndexOf("/");
    const origin = entry.kind === "file" ? (entry.imported ? "import" : "added") : null;
    return {
      name: entry.path.slice(slash + 1),
      path: entry.path,
      folder: slash === -1 ? "" : entry.path.slice(0, slash),
      kind: entry.kind,
      plate_id: entry.plateId,
      file_id: entry.fileId,
      print_id: entry.print.id,
      print_name: entry.print.name,
      owner_id: entry.print.userId,
      owner_name: owners.get(entry.print.userId) ?? "",
      origin,
      site: origin === "import" ? entry.print.sourceProvider : null,
      size: entry.size,
      location,
      error_code: code,
    };
  });
}

/** One folder: the folders in it, with how many files and bytes of each group each holds below it, and its own files. */
export async function listStorageFolder(rawFolder: string): Promise<StorageListing> {
  const folder = normalizeFolder(rawFolder);
  const prefix = folder ? `${folder}/` : "";
  const { entries, pictureFolders, unreadableFolders } = await entriesUnder(folder);

  const folders = new Map<string, StorageFolder>();
  const summaryOf = (name: string): StorageFolder => {
    const entryPath = prefix + name;
    const summary = folders.get(name) ?? {
      name,
      path: entryPath,
      label: null,
      files: 0,
      bytes: 0,
      kinds: noBytes(),
      pictures: pictureFolders.has(entryPath),
      error_code: null,
    };
    folders.set(name, summary);
    return summary;
  };
  const total = { files: 0, bytes: 0, kinds: noBytes() };
  const here: Entry[] = [];
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    total.files += 1;
    total.bytes += entry.size;
    total.kinds[groupOf(entry.kind)] += entry.size;
    const relative = entry.path.slice(prefix.length);
    const slash = relative.indexOf("/");
    if (slash === -1) {
      here.push(entry);
      continue;
    }
    const summary = summaryOf(relative.slice(0, slash));
    summary.files += 1;
    summary.bytes += entry.size;
    summary.kinds[groupOf(entry.kind)] += entry.size;
  }
  // A folder the disk couldn't list carries its error, and the folders on the way down to it are listed however
  // little else is in them, so it isn't hidden at any level.
  for (const [unreadable, code] of unreadableFolders) {
    if (!unreadable.startsWith(prefix)) continue;
    const relative = unreadable.slice(prefix.length);
    const slash = relative.indexOf("/");
    if (slash === -1) summaryOf(relative).error_code = code;
    else summaryOf(relative.slice(0, slash));
  }
  // The folder asked for is one the disk couldn't list: say that, not that it isn't there.
  const ownError = folder ? unreadableFolders.get(folder) : undefined;
  if (ownError && !folders.size && !here.length) {
    throw new HttpError(500, `The disk couldn't read this folder (${ownError})`, "folder_unreadable");
  }
  if (folder && !folders.size && !here.length) throw new HttpError(404, "No such folder");
  const files = await filesOut(here);

  const parts = folder ? folder.split("/") : [];
  // Only the top level is per user, as u-<id>.
  const labels = await userLabels(folder ? parts.slice(0, 1) : [...folders.keys()]);
  if (!folder) for (const summary of folders.values()) summary.label = labels.get(summary.name) ?? null;
  return {
    path: folder,
    crumbs: parts.map((name, index) => ({
      name,
      path: parts.slice(0, index + 1).join("/"),
      label: index === 0 ? (labels.get(name) ?? null) : null,
    })),
    folders: [...folders.values()].toSorted(byName),
    files: files.toSorted(byName),
    total,
    error_code: ownError ?? null,
  };
}

const RECORDED: ReadonlySet<StorageFileKind> = new Set(["plate", "file", "prepared", "license"]);
const bySize = (a: Entry, b: Entry) => b.size - a.size || a.path.localeCompare(b.path);

/** Files across all of storage that match `search`, the biggest first, with how many matched and their size. A file
 *  that isn't there counts its listed size. Pictures are read from disk only when the search could match one. */
export async function searchStorage(search: StorageSearch): Promise<StorageSearchResult> {
  const text = search.text.trim().toLowerCase();
  const groups = new Set(search.groups);
  const pictures =
    !search.missing &&
    !search.supporting &&
    (!groups.size || ["pictures", "previews", "slicer"].some((g) => groups.has(g as StorageGroup)));
  const { entries } = await entriesUnder("", { pictures });
  const going = search.supporting
    ? new Set(
        (await planSupportingCleanup(search.supporting)).models.flatMap((model) => model.going.map((row) => row.id)),
      )
    : null;
  let matched = entries.filter(
    (entry) =>
      (!groups.size || groups.has(groupOf(entry.kind))) &&
      (!going || (entry.fileId !== null && going.has(entry.fileId))) &&
      (!search.missing || RECORDED.has(entry.kind)) &&
      (!text ||
        entry.path
          .slice(entry.path.lastIndexOf("/") + 1)
          .toLowerCase()
          .includes(text) ||
        entry.print.name.toLowerCase().includes(text)),
  );
  if (search.missing) {
    const looked = await mapWithConcurrency(matched, FILE_LOOKS, async (entry) => ({
      entry,
      missing: (await entry.location()).location === "missing",
    }));
    matched = looked.filter((one) => one.missing).map((one) => one.entry);
  }
  matched.sort(bySize);
  return {
    files: await filesOut(matched.slice(0, SEARCH_LIMIT)),
    total: { files: matched.length, bytes: matched.reduce((sum, entry) => sum + entry.size, 0) },
  };
}

/** The stored file at `rawPath` as a download reads it: a model file, a supporting, prepared or licence file by its
 *  row, or else a file in a model's pictures folder, while the model keeps that folder. 404 for anything else. */
export async function storedFileAt(rawPath: string): Promise<StoredRow & { name: string; mime: string }> {
  const relative = normalizeFolder(rawPath);
  if (!relative) throw new HttpError(404, "Not found");
  const native = toNative(relative);
  const name = relative.slice(relative.lastIndexOf("/") + 1);
  const site = "serve.browser" as const;
  const plate = await prisma.plate.findFirst({
    where: { storagePath: native },
    select: { id: true, storagePath: true, sourcePath: true, mime: true },
  });
  if (plate) {
    return {
      name,
      mime: plate.mime,
      filePath: plate.sourcePath ?? path.join(STORAGE, plate.storagePath),
      site,
      stillNames: () => plateStillNames(plate),
    };
  }
  const file = await prisma.printFile.findUnique({
    where: { storagePath: native },
    select: { id: true, printId: true, role: true, storagePath: true, mime: true },
  });
  if (file) {
    return {
      name,
      mime: file.mime,
      filePath: managedPrintFilePath(file),
      site,
      stillNames: () => printFileStillNames(file),
    };
  }
  const parts = relative.split("/");
  const enclosing = parts.slice(0, -1).map((_, index) => toNative(parts.slice(0, index + 1).join("/")));
  const home = await prisma.print.findFirst({
    where: { assetsPath: { in: enclosing } },
    orderBy: { assetsPath: "desc" },
    select: { id: true, assetsPath: true },
  });
  if (!home) throw new HttpError(404, "Not found");
  return {
    name,
    mime: "application/octet-stream",
    filePath: path.join(STORAGE, native),
    site,
    stillNames: async () => (await prisma.print.count({ where: { id: home.id, assetsPath: home.assetsPath } })) > 0,
  };
}
