import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";

/** `encrypted` is there only for a member stored encrypted, which is never read. */
export type ZipEntryInfo = { name: string; size: number; isDirectory: boolean; encrypted?: true };

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

function openZip(filePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) return reject(err || new Error("Failed to open zip"));
      resolve(zipfile);
    });
  });
}

/** A symbolic link, whose "contents" are the path it points at: never listed or read. Made on Unix or macOS (the high byte of "version made by" is 3 or 19), a
 *  member's mode is in the attributes' top half. */
function isLinkEntry(entry: yauzl.Entry): boolean {
  const host = entry.versionMadeBy >> 8;
  return (host === 3 || host === 19) && ((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK;
}

export async function listZipEntries(filePath: string): Promise<ZipEntryInfo[]> {
  const zipfile = await openZip(filePath);
  return new Promise((resolve, reject) => {
    const entries: ZipEntryInfo[] = [];
    zipfile.on("entry", (entry) => {
      const isDirectory = entry.fileName.endsWith("/");
      // A link is never read, so it isn't listed either: a caller reading all it lists would fail on it.
      if (!isLinkEntry(entry)) {
        const info: ZipEntryInfo = { name: entry.fileName, size: entry.uncompressedSize, isDirectory };
        entries.push(entry.isEncrypted() ? { ...info, encrypted: true } : info);
      }
      zipfile.readEntry();
    });
    zipfile.on("end", () => {
      zipfile.close();
      resolve(entries);
    });
    zipfile.on("error", (err) => {
      zipfile.close();
      reject(err);
    });
    zipfile.readEntry();
  });
}

/**
 * Null if the entry is missing, a directory, or over maxBytes. For small metadata files only.
 */
export async function readZipEntry(
  filePath: string,
  entryName: string,
  maxBytes: number,
  { ignoreCase = false }: { ignoreCase?: boolean } = {},
): Promise<Buffer | null> {
  const zipfile = await openZip(filePath);
  const name = ignoreCase ? entryName.toLowerCase() : entryName;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: Buffer | null, err?: Error) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      if (err) reject(err);
      else resolve(value);
    };
    zipfile.on("entry", (entry) => {
      const candidate = ignoreCase ? entry.fileName.toLowerCase() : entry.fileName;
      if (candidate !== name || entry.fileName.endsWith("/") || isLinkEntry(entry)) {
        zipfile.readEntry();
        return;
      }
      if (entry.uncompressedSize > maxBytes) {
        finish(null);
        return;
      }
      zipfile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          finish(null, err ?? undefined);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            stream.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => finish(Buffer.concat(chunks)));
        stream.on("error", (streamErr) => finish(null, streamErr));
      });
    });
    zipfile.on("end", () => finish(null));
    zipfile.on("error", (err) => finish(null, err));
    zipfile.readEntry();
  });
}

/**
 * At most the first `bytes` of an entry, however big it is: what the start of a large model file says, without
 * inflating its meshes. Null if the entry is missing or a directory.
 */
export async function readZipEntryHead(filePath: string, entryName: string, bytes: number): Promise<Buffer | null> {
  const zipfile = await openZip(filePath);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value: Buffer | null, err?: Error) => {
      if (settled) return;
      settled = true;
      zipfile.close();
      if (err) reject(err);
      else resolve(value);
    };
    zipfile.on("entry", (entry) => {
      if (entry.fileName !== entryName || entry.fileName.endsWith("/") || isLinkEntry(entry)) {
        zipfile.readEntry();
        return;
      }
      zipfile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          finish(null, err ?? undefined);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          total += chunk.length;
          if (total >= bytes) {
            stream.destroy();
            finish(Buffer.concat(chunks).subarray(0, bytes));
          }
        });
        stream.on("end", () => finish(Buffer.concat(chunks)));
        stream.on("error", (streamErr) => finish(null, streamErr));
      });
    });
    zipfile.on("end", () => finish(null));
    zipfile.on("error", (err) => finish(null, err));
    zipfile.readEntry();
  });
}

/** An entry whose bytes run past the cap -- including one whose own directory entry understated its size. */
class EntryOverCapError extends Error {}

/**
 * Writes one entry straight to destPath, holding none of it in memory, for the files too big to read the way
 * readZipEntry does. The bytes written, or null -- with no file left behind -- if the entry is missing, a directory,
 * or over maxBytes.
 */
export async function extractZipEntryToFile(
  filePath: string,
  entryName: string,
  destPath: string,
  maxBytes: number,
): Promise<number | null> {
  const zipfile = await openZip(filePath);
  let written: number | null = null;
  try {
    written = await new Promise<number | null>((resolve, reject) => {
      let settled = false;
      const finish = (value: number | null, err?: Error) => {
        if (settled) return;
        settled = true;
        zipfile.close();
        if (err) reject(err);
        else resolve(value);
      };
      zipfile.on("entry", (entry) => {
        if (entry.fileName !== entryName || entry.fileName.endsWith("/") || isLinkEntry(entry)) {
          zipfile.readEntry();
          return;
        }
        if (entry.uncompressedSize > maxBytes) {
          finish(null);
          return;
        }
        zipfile.openReadStream(entry, (err, stream) => {
          if (err || !stream) {
            finish(null, err ?? undefined);
            return;
          }
          let total = 0;
          const capped = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              total += chunk.length;
              done(total > maxBytes ? new EntryOverCapError() : null, chunk);
            },
          });
          pipeline(stream, capped, createWriteStream(destPath)).then(
            () => finish(total),
            (pipeErr: Error) => finish(null, pipeErr instanceof EntryOverCapError ? undefined : pipeErr),
          );
        });
      });
      zipfile.on("end", () => finish(null));
      zipfile.on("error", (err) => finish(null, err));
      zipfile.readEntry();
    });
  } finally {
    if (written === null) await fs.rm(destPath, { force: true }).catch(() => undefined);
  }
  return written;
}

/**
 * Streams entries in one pass. `onEntry` must consume or destroy the stream before returning.
 */
export async function walkZipEntries(
  filePath: string,
  shouldExtract: (entry: ZipEntryInfo) => boolean,
  onEntry: (entry: ZipEntryInfo, stream: NodeJS.ReadableStream) => Promise<void>,
): Promise<void> {
  const zipfile = await openZip(filePath);
  await new Promise<void>((resolve, reject) => {
    zipfile.on("entry", (entry) => {
      const isDirectory = entry.fileName.endsWith("/");
      const info: ZipEntryInfo = { name: entry.fileName, size: entry.uncompressedSize, isDirectory };
      if (isDirectory || isLinkEntry(entry) || !shouldExtract(info)) {
        zipfile.readEntry();
        return;
      }
      zipfile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          zipfile.readEntry();
          return;
        }
        onEntry(info, stream)
          .catch(() => undefined)
          .finally(() => zipfile.readEntry());
      });
    });
    zipfile.on("end", () => {
      zipfile.close();
      resolve();
    });
    zipfile.on("error", (err) => {
      zipfile.close();
      reject(err);
    });
    zipfile.readEntry();
  });
}
