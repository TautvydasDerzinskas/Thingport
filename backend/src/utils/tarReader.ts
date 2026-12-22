import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { pipeline, type Readable, type Writable } from "node:stream";
import { once } from "node:events";
import { createGunzip } from "node:zlib";

// A tar archive, plain or gzipped (.tar, .tar.gz, .tgz), read in one pass with Node's own zlib (D4-H: no dependency
// for it). Only plain files and folders are told apart; a link, a device or anything else is "other", which the
// archive reader never offers, so nothing is read through one.

/** An entry: `size` is its body's, whatever its type, as that much is read to pass it. */
export type TarEntry = { name: string; size: number; type: "file" | "directory" | "other" };

/** What an entry's body offers while it's the one being read: copied to a file, or left to be skipped. */
export type TarBody = {
  /** Writes the body to `destPath`: its size, or null when it's over `maxBytes` (nothing is left at `destPath`). */
  copyTo(destPath: string, maxBytes: number): Promise<number | null>;
};

const BLOCK = 512;
/** A long name or a pax header bigger than this is refused rather than held: no real one comes near it. */
const MAX_HEADER_BODY = 64 * 1024;

export class TarFormatError extends Error {}

const DAMAGED = "Not a tar archive, or a damaged one";

/** A stream read in exact amounts, refused once more than `maxBytes` has come through it. */
class ByteReader {
  private chunks: Buffer[] = [];
  private length = 0;
  private ended = false;
  private pulled = 0;
  private readonly source: AsyncIterator<Buffer>;

  constructor(
    stream: Readable,
    private readonly maxBytes: number,
    private readonly tooLarge: () => Error,
  ) {
    this.source = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  private async fill(n: number): Promise<boolean> {
    while (this.length < n && !this.ended) {
      const next = await this.source.next().catch((err: unknown) => {
        // A gzip that's corrupt or cut short is a damaged archive, not the disk failing.
        if (
          typeof (err as NodeJS.ErrnoException).code === "string" &&
          (err as NodeJS.ErrnoException).code!.startsWith("Z_")
        )
          throw new TarFormatError(DAMAGED);
        throw err;
      });
      if (next.done) {
        this.ended = true;
        break;
      }
      this.chunks.push(next.value);
      this.length += next.value.length;
      // What's read through counts, not what headers say: a skipped body unpacks as much as a kept one.
      this.pulled += next.value.length;
      if (this.pulled > this.maxBytes) throw this.tooLarge();
    }
    return this.length >= n;
  }

  /** Exactly `n` bytes, or null when the stream ends first. */
  async read(n: number): Promise<Buffer | null> {
    if (!(await this.fill(n))) return null;
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    this.chunks = all.length > n ? [all.subarray(n)] : [];
    this.length = all.length - n;
    return all.subarray(0, n);
  }

  /** Hands the next `n` bytes to `each`, a chunk at a time; false when the stream ends first. */
  async take(n: number, each: (chunk: Buffer) => Promise<void> | void): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (!this.length && !(await this.fill(1))) return false;
      const head = this.chunks[0];
      const part = head.length > left ? head.subarray(0, left) : head;
      if (head.length > left) this.chunks[0] = head.subarray(left);
      else this.chunks.shift();
      this.length -= part.length;
      left -= part.length;
      await each(part);
    }
    return true;
  }

  async close(): Promise<void> {
    await this.source.return?.();
  }
}

function text(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
}

/** Octal, or base-256 when the first byte's top bit is set (a GNU tar's large file); anything else, a negative size
 *  among them, is a damaged archive. */
function sizeOf(block: Buffer): number {
  const raw = block.subarray(124, 136);
  let value: number;
  if (raw[0] & 0x80) {
    if (raw[0] === 0xff) throw new TarFormatError(DAMAGED);
    value = raw[0] & 0x7f;
    for (let i = 1; i < raw.length; i++) value = value * 256 + raw[i];
  } else {
    const octal = text(block, 124, 12).trim();
    value = !octal ? 0 : /^[0-7]+$/.test(octal) ? parseInt(octal, 8) : NaN;
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new TarFormatError(DAMAGED);
  return value;
}

function checksumHolds(block: Buffer): boolean {
  const stored = parseInt(text(block, 148, 8).trim(), 8);
  if (Number.isNaN(stored)) return false;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : block[i];
  return sum === stored;
}

/** The `path` and `size` of a pax header's "length key=value\n" records, where it has them. A size that isn't a whole
 *  number of bytes is a damaged archive, as in a header. */
function paxRecords(body: Buffer): { path: string | null; size: number | null } {
  let at = 0;
  const found: { path: string | null; size: number | null } = { path: null, size: null };
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space === -1) break;
    const digits = body.subarray(at, space).toString("utf8");
    if (!/^\d+$/.test(digits)) break;
    const length = Number(digits);
    // A record holds its length, a space and a newline at least, so each one moves on.
    if (length <= space - at + 1 || at + length > body.length) break;
    const record = body.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    const key = equals === -1 ? null : record.slice(0, equals);
    const value = record.slice(equals + 1);
    if (key === "path") found.path = value;
    if (key === "size") {
      const size = /^\d+$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(size)) throw new TarFormatError(DAMAGED);
      found.size = size;
    }
    at += length;
  }
  return found;
}

async function isGzip(filePath: string): Promise<boolean> {
  const handle = await fs.open(filePath, "r");
  try {
    const head = Buffer.alloc(2);
    const { bytesRead } = await handle.read(head, 0, 2, 0);
    return bytesRead === 2 && head[0] === 0x1f && head[1] === 0x8b;
  } finally {
    await handle.close();
  }
}

/** The archive's bytes, gunzipped where it's gzipped, and how to let go of every stream under them. */
async function openTar(filePath: string): Promise<{ stream: Readable; destroy: () => void }> {
  const gzipped = await isGzip(filePath);
  const file = createReadStream(filePath);
  if (!gzipped) return { stream: file, destroy: () => file.destroy() };
  const gunzip = createGunzip();
  // pipeline hands a read error on to the gunzip, and closes the file with it.
  pipeline(file, gunzip, () => undefined);
  return {
    stream: gunzip,
    destroy: () => {
      gunzip.destroy();
      file.destroy();
    },
  };
}

/** Writes a chunk, waiting for the sink to drain when it asks; `finished` rejects once the sink has failed. */
async function write(sink: Writable, chunk: Buffer, finished: Promise<void>): Promise<void> {
  if (sink.errored) throw sink.errored;
  if (!sink.write(chunk)) await Promise.race([once(sink, "drain"), finished]);
}

/**
 * Reads each entry in order and hands it to `onEntry`, which may copy its body (only while it's called) and returns
 * "stop" to end the walk there. A damaged or truncated archive throws TarFormatError; one that unpacks to more than
 * `maxBytes` throws what `tooLarge` gives.
 */
export async function walkTar(
  filePath: string,
  onEntry: (entry: TarEntry, body: TarBody) => Promise<"stop" | void> | "stop" | void,
  {
    maxBytes: unpackLimit = Number.POSITIVE_INFINITY,
    tooLarge = () => new TarFormatError("The archive unpacks to too much"),
  }: { maxBytes?: number; tooLarge?: () => Error } = {},
): Promise<void> {
  await walkOpened(await openTar(filePath), onEntry, unpackLimit, tooLarge);
}

/** walkTar for an archive that's still coming, uncompressed: each entry is handed over as soon as it's here. */
export async function walkTarStream(stream: Readable, onEntry: Parameters<typeof walkTar>[1]): Promise<void> {
  const tooLarge = () => new TarFormatError(DAMAGED);
  // To its end: whoever sends it is still writing the padding after the last entry.
  const opened = { stream, destroy: () => stream.destroy(), toEnd: true };
  await walkOpened(opened, onEntry, Number.POSITIVE_INFINITY, tooLarge);
}

async function walkOpened(
  opened: { stream: Readable; destroy: () => void; toEnd?: boolean },
  onEntry: Parameters<typeof walkTar>[1],
  unpackLimit: number,
  tooLarge: () => Error,
): Promise<void> {
  const reader = new ByteReader(opened.stream, unpackLimit, tooLarge);
  const truncated = () => new TarFormatError("The archive ends partway through a file");
  try {
    let longName: string | null = null;
    let extendedName: string | null = null;
    // A pax header's size for the entry after it, which outranks the size in that entry's own header.
    let extendedSize: number | null = null;
    for (;;) {
      const block = await reader.read(BLOCK);
      // Two zero blocks end it; a stream that stops at a block's edge is read as ended too.
      if (!block || block.every((byte) => byte === 0)) {
        if (opened.toEnd) await reader.take(Number.POSITIVE_INFINITY, () => undefined);
        return;
      }
      if (!checksumHolds(block)) throw new TarFormatError(DAMAGED);
      const flag = block[156] === 0 ? "0" : String.fromCharCode(block[156]);
      const meta = flag === "L" || flag === "x" || flag === "g" || flag === "K";
      const size = (meta ? null : extendedSize) ?? sizeOf(block);
      const padded = Math.ceil(size / BLOCK) * BLOCK;
      if (flag === "L" || flag === "x") {
        if (size > MAX_HEADER_BODY) throw new TarFormatError(DAMAGED);
        const data = await reader.read(padded);
        if (!data) throw truncated();
        const body = data.subarray(0, size);
        if (flag === "L") longName = text(body, 0, size);
        else {
          const records = paxRecords(body);
          extendedName = records.path ?? extendedName;
          extendedSize = records.size ?? extendedSize;
        }
        continue;
      }
      if (flag === "g" || flag === "K") {
        if (!(await reader.take(padded, () => undefined))) throw truncated();
        continue;
      }
      const prefix = text(block, 257, 6).startsWith("ustar") ? text(block, 345, 155) : "";
      const base = text(block, 0, 100);
      const name = extendedName ?? longName ?? (prefix ? `${prefix}/${base}` : base);
      extendedName = null;
      extendedSize = null;
      longName = null;
      const type = flag === "0" || flag === "7" ? "file" : flag === "5" ? "directory" : "other";
      let consumed = false;
      const body: TarBody = {
        async copyTo(destPath, maxBytes) {
          if (consumed) throw new Error("An entry's body is read once");
          consumed = true;
          if (type !== "file" || size > maxBytes) {
            if (!(await reader.take(padded, () => undefined))) throw truncated();
            return null;
          }
          const sink = createWriteStream(destPath);
          // Listened for from the start: a write that fails between chunks rejects here rather than going unheard.
          const finished = new Promise<void>((resolve, reject) => {
            sink.once("error", reject);
            sink.once("close", resolve);
          });
          finished.catch(() => undefined);
          try {
            if (!(await reader.take(size, (chunk) => write(sink, chunk, finished)))) throw truncated();
            sink.end();
            await finished;
          } catch (err) {
            sink.destroy();
            await fs.rm(destPath, { force: true }).catch(() => undefined);
            throw err;
          }
          if (!(await reader.take(padded - size, () => undefined))) throw truncated();
          return size;
        },
      };
      const said = await onEntry({ name, size, type }, body);
      if (!consumed && !(await reader.take(padded, () => undefined))) throw truncated();
      if (said === "stop") return;
    }
  } finally {
    await reader.close().catch(() => undefined);
    opened.destroy();
  }
}
