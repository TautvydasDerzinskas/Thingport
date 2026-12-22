// The headers of a plain tar (POSIX ustar, with pax records for what ustar can't say): long or non-ASCII names, and
// files over 8 GB. Any tar reads it. Uncompressed, so its exact size is known before the first byte is sent.

const BLOCK = 512;
const USTAR_MAX_SIZE = 0o77777777777;

/** A name ending in "/" is a folder. */
export type TarFile = { name: string; size: number; mtime: Date; mode?: number };

function header(name: string, size: number, mtime: Date, mode: number, type: "0" | "5" | "x"): Buffer {
  const block = Buffer.alloc(BLOCK);
  const octal = (value: number, at: number, length: number) =>
    block.write(value.toString(8).padStart(length - 1, "0"), at, length - 1, "ascii");
  block.write(name, 0, 100, "utf8");
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  // The pax record says a bigger one.
  octal(size > USTAR_MAX_SIZE ? 0 : size, 124, 12);
  octal(Math.max(0, Math.floor(mtime.getTime() / 1000)), 136, 12);
  block.write("        ", 148, "ascii");
  block.write(type, 156, "ascii");
  block.write("ustar\u000000", 257, "latin1");
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}

/** "length key=value\n", where the length counts its own digits. */
function paxRecord(key: string, value: string): Buffer {
  const rest = Buffer.byteLength(` ${key}=${value}\n`);
  let length = rest + String(rest).length;
  if (rest + String(length).length !== length) length = rest + String(length).length;
  return Buffer.from(`${length} ${key}=${value}\n`);
}

/** How many zero bytes follow a body of `size` bytes. */
export function tarPadding(size: number): number {
  return (BLOCK - (size % BLOCK)) % BLOCK;
}

/** What goes before a file's body. */
export function tarHeader(file: TarFile): Buffer {
  const plain = Buffer.byteLength(file.name) <= 100 && /^[\x20-\x7e]*$/.test(file.name);
  const mode = file.mode ?? 0o644;
  const records: Buffer[] = [];
  if (!plain) records.push(paxRecord("path", file.name));
  if (file.size > USTAR_MAX_SIZE) records.push(paxRecord("size", String(file.size)));
  // A reader without pax sees this name, cut to fit; one with it, the record's.
  const short = plain ? file.name : file.name.replace(/[^\x20-\x7e]/g, "_").slice(-100);
  const own = header(short, file.size, file.mtime, mode, file.name.endsWith("/") ? "5" : "0");
  if (!records.length) return own;
  const body = Buffer.concat(records);
  return Buffer.concat([
    header("PaxHeader", body.length, file.mtime, 0o644, "x"),
    body,
    Buffer.alloc(tarPadding(body.length)),
    own,
  ]);
}

/** The two empty blocks a tar ends with. */
export const TAR_END = Buffer.alloc(BLOCK * 2);

/** The whole tar's size. */
export function tarSize(files: TarFile[]): number {
  return files.reduce((sum, file) => sum + tarHeader(file).length + file.size + tarPadding(file.size), TAR_END.length);
}
