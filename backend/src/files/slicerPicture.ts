import fs from "node:fs/promises";
import { preparedFormat } from "../services/preparedPrint";
import { kindOfStored } from "./kinds";

// The pictures slicers embed in a print they prepared, read offline from the file's start, where they write them. PNG
// and JPEG only: nothing here decodes QOI, which some write as well.

/** How much of a G-code file is read for its pictures: they come before the first move, and a few at 600 px fit. */
const GCODE_HEAD_BYTES = 8 * 1024 * 1024;
/** The most a picture may take, and how many blocks of a binary G-code file are looked at before giving up. */
const PICTURE_MAX_BYTES = 16 * 1024 * 1024;
const BGCODE_MAX_BLOCKS = 64;

type Found = { width: number; height: number; data: Buffer };

/** The largest picture a slicer embedded in a G-code (`.gcode`, `.gco`) or binary G-code (`.bgcode`) file, as PNG or
 *  JPEG bytes; null when it has none, or for any other file. */
export async function slicerPicture(file: string, filename: string): Promise<Buffer | null> {
  if (kindOfStored(filename) !== "sliced") return null;
  // A sliced 3MF's picture is read as a 3MF's.
  const format = preparedFormat(filename);
  const found =
    format === "bgcode"
      ? await bgcodePictures(file)
      : format === "gcode"
        ? gcodePictures(await readHead(file, GCODE_HEAD_BYTES))
        : [];
  const largest = found.toSorted((a, b) => b.width * b.height - a.width * a.height)[0];
  return largest?.data ?? null;
}

async function readHead(file: string, bytes: number): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString("latin1");
  } finally {
    await handle.close();
  }
}

// "; thumbnail begin 300x300 12345", or "; thumbnail_JPG begin ..." for another format, up to "; thumbnail end", each
// line between a comment of base64. PrusaSlicer, OrcaSlicer, Bambu Studio and Cura write them so.
const BEGIN = /^;\s*thumbnail(?:_(?:PNG|JPG|QOI))?\s+begin\s+(\d+)\s*x\s*(\d+)/i;
const END = /^;\s*thumbnail(?:_(?:PNG|JPG|QOI))?\s+end/i;
// Snapmaker Luban's: one line, a data URL.
const DATA_URL = /^;\s*thumbnail:\s*data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)/i;

/** The pictures in a G-code file's text. */
export function gcodePictures(text: string): Found[] {
  const found: Found[] = [];
  let open: { width: number; height: number; lines: string[] } | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (open) {
      if (END.test(line)) {
        push(found, open.width, open.height, Buffer.from(open.lines.join(""), "base64"));
        open = null;
      } else if (line.startsWith(";")) {
        open.lines.push(line.slice(1).trim());
      } else {
        // A block that never ends isn't a picture.
        open = null;
      }
      continue;
    }
    const begin = BEGIN.exec(line);
    if (begin) {
      open = { width: Number(begin[1]), height: Number(begin[2]), lines: [] };
      continue;
    }
    const url = DATA_URL.exec(line);
    if (url) push(found, 0, 0, Buffer.from(url[2], "base64"));
    // Past the first move, there are no more.
    if (/^G[01]\s/i.test(line)) break;
  }
  return found;
}

function push(found: Found[], width: number, height: number, data: Buffer) {
  if (!data.length || data.length > PICTURE_MAX_BYTES || !isPicture(data)) return;
  found.push({ width: width || 1, height: height || 1, data });
}

/** PNG or JPEG bytes, by their signature: a QOI picture, or a block that only claims to be one, isn't. */
function isPicture(data: Buffer): boolean {
  const png = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return png || (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff);
}

// Prusa's binary G-code: "GCDE", a version and a checksum type, then blocks, each a header (type, compression, size,
// and its compressed size when compressed), its parameters, its data and a CRC32 when the file has checksums.
// Thumbnail blocks (type 5) hold a picture as it is: format (0 PNG, 1 JPEG, 2 QOI), width and height as parameters.
const BLOCK_GCODE = 1;
const BLOCK_THUMBNAIL = 5;

async function bgcodePictures(file: string): Promise<Found[]> {
  const handle = await fs.open(file, "r");
  const found: Found[] = [];
  try {
    const read = async (at: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, at);
      return bytesRead === length ? buffer : null;
    };
    const head = await read(0, 10);
    if (!head || head.toString("latin1", 0, 4) !== "GCDE") return found;
    const checksum = head.readUInt16LE(8) === 1 ? 4 : 0;
    let at = 10;
    for (let i = 0; i < BGCODE_MAX_BLOCKS; i++) {
      const header = await read(at, 8);
      if (!header) break;
      const type = header.readUInt16LE(0);
      const compression = header.readUInt16LE(2);
      let size = header.readUInt32LE(4);
      at += 8;
      if (compression !== 0) {
        const compressed = await read(at, 4);
        if (!compressed) break;
        size = compressed.readUInt32LE(0);
        at += 4;
      }
      // The G-code starts: no picture comes after it.
      if (type === BLOCK_GCODE) break;
      const params = type === BLOCK_THUMBNAIL ? 6 : 2;
      if (type === BLOCK_THUMBNAIL && compression === 0 && size <= PICTURE_MAX_BYTES) {
        const meta = await read(at, params);
        const data = meta && meta.readUInt16LE(0) !== 2 ? await read(at + params, size) : null;
        if (meta && data) push(found, meta.readUInt16LE(2), meta.readUInt16LE(4), data);
      }
      at += params + size + checksum;
    }
  } finally {
    await handle.close();
  }
  return found;
}
