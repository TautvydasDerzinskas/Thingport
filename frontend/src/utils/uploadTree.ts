import { categoriesApi, type Category } from "../api/categories";

export type UploadEntry = {
  file: File;
  relativePath: string;
};

type FileSystemEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => FileSystemDirectoryReader;
};

type FileSystemDirectoryReader = {
  readEntries: (success: (entries: FileSystemEntry[]) => void, error?: (err: unknown) => void) => void;
};

function normalizeRelativePath(path: string) {
  const trimmed = (path || "").replace(/\\/g, "/").replace(/^\/+/, "");
  return trimmed || "";
}

export function entriesFromFileList(files: FileList | File[]): UploadEntry[] {
  return Array.from(files || []).map((file) => {
    const anyFile = file as File & { webkitRelativePath?: string };
    const relativePath = normalizeRelativePath(anyFile.webkitRelativePath || file.name);
    return { file, relativePath: relativePath || file.name };
  });
}

async function readAllEntries(reader: FileSystemDirectoryReader) {
  const entries: FileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch.length) break;
    entries.push(...batch);
  }
  return entries;
}

async function traverseEntry(entry: FileSystemEntry, parentPath: string, output: UploadEntry[]) {
  const entryPath = normalizeRelativePath(parentPath ? `${parentPath}/${entry.name}` : entry.name);
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file?.(resolve, reject));
    output.push({ file, relativePath: entryPath || file.name });
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const entries = await readAllEntries(reader);
    await Promise.all(entries.map((child) => traverseEntry(child, entryPath, output)));
  }
}

export async function entriesFromDataTransfer(dataTransfer: DataTransfer): Promise<UploadEntry[]> {
  const output: UploadEntry[] = [];
  const items = Array.from(dataTransfer.items || []);
  const entryItems = items
    .map((item) => (item as unknown as { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.())
    .filter(Boolean) as FileSystemEntry[];

  if (entryItems.length) {
    await Promise.all(entryItems.map((entry) => traverseEntry(entry, "", output)));
    return output;
  }

  for (const item of items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (!file) continue;
    const anyFile = file as File & { webkitRelativePath?: string };
    const relativePath = normalizeRelativePath(anyFile.webkitRelativePath || file.name);
    output.push({ file, relativePath: relativePath || file.name });
  }

  if (!output.length) {
    return entriesFromFileList(dataTransfer.files || []);
  }
  return output;
}

/** Finds or creates the category path under `baseCategoryId`, one segment per level. */
export function categoryResolver(baseCategoryId: string | null) {
  const cache = new Map<string, string>();
  // Folders reuse a same-named category in the same place, so uploading a tree twice doesn't duplicate it.
  let existing: Category[] | null = null;

  const child = async (parentId: string | null, key: string, name: string) => {
    const cached = cache.get(key);
    if (cached) return cached;
    existing ??= await categoriesApi.list();
    // At the top level only a folder is reused: uploaded folders shouldn't merge into a starter category.
    const match = existing.find(
      (c) => (c.parent_id ?? null) === parentId && c.name === name && (parentId || c.kind === "folder"),
    );
    const id = match ? match.id : ((await categoriesApi.create(name, [], parentId || undefined)) as { id: string }).id;
    cache.set(key, id);
    return id;
  };

  return async (segments: string[]) => {
    let categoryId = baseCategoryId;
    let key = baseCategoryId || "root";
    for (const segment of segments) {
      key = `${key}/${segment}`;
      categoryId = await child(categoryId, key, segment);
    }
    return categoryId;
  };
}

// OS metadata a folder pick drags along, never meant as content.
const SYSTEM_FILES = new Set(["thumbs.db", "desktop.ini"]);

export function isSystemFile(name: string) {
  return name.startsWith(".") || SYSTEM_FILES.has(name.toLowerCase());
}
