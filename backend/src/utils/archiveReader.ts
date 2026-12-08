import fs from "node:fs/promises";
import { IMPORT_MAX_BYTES } from "../config";
import { extractZipEntryToFile, listZipEntries, type ZipEntryInfo } from "./zipReader";
import { walkTar } from "./tarReader";

// The one archive reader imports open archives with (D4-H): a zip, or a tar plain or gzipped (.tar, .tar.gz, .tgz),
// told apart by their first bytes, read the same way and held to the same caps. 7z and rar aren't opened: they're
// kept as files. Only plain files and folders are listed: a link or a device in a tar, and an entry whose path leaves
// the archive's folder or runs past the length cap, is left out, so nothing can be read through or written by one.

export type ArchiveEntryInfo = ZipEntryInfo;

/** More than this many entries is refused whole, as a bomb of empty files would cost as much to list as to open. */
export const ARCHIVE_MAX_ENTRIES = 20_000;
/** An entry's path longer than this is left out: no folder Thingport makes is that deep. */
export const ARCHIVE_MAX_PATH = 1024;
/** A tar is read through to reach each entry, so one that unpacks to more than this is refused whole: a small .tgz
 *  can unpack to far more than it weighs. */
export const ARCHIVE_MAX_UNPACKED = 4 * IMPORT_MAX_BYTES;

/** The names archives the reader opens end in, each told by its contents too (archiveKind). */
export const OPENED_ARCHIVE_EXTENSIONS = [".zip", ".tar", ".tar.gz", ".tgz"] as const;

export class ArchiveTooLargeError extends Error {
  constructor(message = `The archive holds more than ${ARCHIVE_MAX_ENTRIES} files`) {
    super(message);
  }
}

/** Counts a tar's entries, refusing it past the cap. */
function entryCap() {
  let seen = 0;
  return () => {
    if (++seen > ARCHIVE_MAX_ENTRIES) throw new ArchiveTooLargeError();
  };
}

/** What a tar may unpack to as it's read through, every byte counted, headers and skipped bodies too. */
function unpackCap(maxUnpacked: number) {
  return {
    maxBytes: maxUnpacked,
    tooLarge: () => new ArchiveTooLargeError("The archive unpacks to more than Thingport reads"),
  };
}

/** `name` less the archive extension the reader opens it by ("Base/32mm.tar.gz" gives "Base/32mm"). */
export function withoutArchiveExtension(name: string): string {
  const lower = name.toLowerCase();
  const ext = OPENED_ARCHIVE_EXTENSIONS.find((one) => lower.endsWith(one));
  return ext ? name.slice(0, -ext.length) : name;
}

/** Whether `name` is an archive the reader opens. */
export function isOpenedArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return OPENED_ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** What the file is, by its first bytes: a zip ("PK"), a gzip (a .tar.gz) or a tar ("ustar" at 257), else null. */
export async function archiveKind(filePath: string): Promise<"zip" | "tar" | null> {
  const handle = await fs.open(filePath, "r");
  try {
    const head = Buffer.alloc(263);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (bytesRead >= 4 && head[0] === 0x50 && head[1] === 0x4b) return "zip";
    if (bytesRead >= 2 && head[0] === 0x1f && head[1] === 0x8b) return "tar";
    if (bytesRead >= 262 && head.subarray(257, 262).toString("latin1") === "ustar") return "tar";
    return null;
  } finally {
    await handle.close();
  }
}

/** A path that stays in the archive's folder: no "..", and not absolute. */
function staysInside(name: string): boolean {
  const parts = name.replace(/\\/g, "/").split("/");
  // Absolute, or on a drive ("C:foo" too), leaves it.
  return name.length <= ARCHIVE_MAX_PATH && !/^([a-z]:|\/)/i.test(name.replace(/\\/g, "/")) && !parts.includes("..");
}

/** The archive's plain files and folders, in order. Throws for a file that isn't a zip or a tar, or one past the caps. */
export async function listArchiveEntries(
  filePath: string,
  { maxUnpacked = ARCHIVE_MAX_UNPACKED }: { maxUnpacked?: number } = {},
): Promise<ArchiveEntryInfo[]> {
  const kind = await archiveKind(filePath);
  if (kind === "zip") {
    const entries = await listZipEntries(filePath);
    if (entries.length > ARCHIVE_MAX_ENTRIES) throw new ArchiveTooLargeError();
    return entries.filter((entry) => !entry.isLink && staysInside(entry.name));
  }
  if (kind !== "tar") throw new Error("Not an archive Thingport opens");
  const entries: ArchiveEntryInfo[] = [];
  const count = entryCap();
  await walkTar(
    filePath,
    (entry) => {
      count();
      if (entry.type === "other" || !staysInside(entry.name)) return;
      const isDirectory = entry.type === "directory" || entry.name.endsWith("/");
      entries.push({ name: entry.name, size: isDirectory ? 0 : entry.size, isDirectory });
    },
    unpackCap(maxUnpacked),
  );
  return entries;
}

/** Writes the plain file named `entryName` to `destPath`: the bytes written, or null when it's missing, not a plain
 *  file, outside the archive's folder or over `maxBytes` (nothing is left at `destPath` then). */
export async function extractArchiveEntryToFile(
  filePath: string,
  entryName: string,
  destPath: string,
  maxBytes: number,
): Promise<number | null> {
  const [written] = await extractArchiveEntriesToFiles(filePath, [{ name: entryName, destPath, maxBytes }]);
  return written;
}

/** extractArchiveEntryToFile for several entries, in one pass over a tar rather than one each: the bytes written for
 *  each, in the order asked. */
export async function extractArchiveEntriesToFiles(
  filePath: string,
  wanted: readonly { name: string; destPath: string; maxBytes: number }[],
  { maxUnpacked = ARCHIVE_MAX_UNPACKED }: { maxUnpacked?: number } = {},
): Promise<(number | null)[]> {
  const written: (number | null)[] = wanted.map(() => null);
  const kind = await archiveKind(filePath);
  if (kind === "zip") {
    // Only what the listing offers: a link stored in the zip is never read as a file.
    const plain = new Set(
      (await listZipEntries(filePath))
        .filter((entry) => !entry.isLink && !entry.isDirectory)
        .map((entry) => entry.name),
    );
    for (const [at, one] of wanted.entries()) {
      if (!plain.has(one.name)) continue;
      if (staysInside(one.name))
        written[at] = await extractZipEntryToFile(filePath, one.name, one.destPath, one.maxBytes);
    }
    return written;
  }
  if (kind !== "tar") return written;
  const left = new Map<string, number>();
  for (const [at, one] of wanted.entries()) if (staysInside(one.name) && !left.has(one.name)) left.set(one.name, at);
  if (!left.size) return written;
  const count = entryCap();
  await walkTar(
    filePath,
    async (entry, body) => {
      count();
      const at = entry.type === "file" ? left.get(entry.name) : undefined;
      if (at === undefined) return;
      left.delete(entry.name);
      written[at] = await body.copyTo(wanted[at].destPath, wanted[at].maxBytes);
      return left.size ? undefined : "stop";
    },
    unpackCap(maxUnpacked),
  );
  return written;
}
