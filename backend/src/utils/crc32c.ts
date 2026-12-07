// CRC-32C (Castagnoli), as Google Cloud Storage checks an upload by: base64 of its four bytes, big-endian.
import fs from "node:fs";

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function update(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}

export function crc32c(bytes: Uint8Array): number {
  return (update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

/** The file's CRC-32C as Cloud Storage writes it: base64 of its four bytes, read as it streams. */
export async function crc32cBase64OfFile(file: string): Promise<string> {
  let crc = 0xffffffff;
  for await (const chunk of fs.createReadStream(file)) crc = update(crc, chunk as Buffer);
  const value = (crc ^ 0xffffffff) >>> 0;
  return Buffer.from([value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]).toString("base64");
}
