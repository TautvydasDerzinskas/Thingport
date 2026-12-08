// A tar written byte by byte, so a test can hold entries no archiver would make: links, paths outside its folder.

export type TarItem = {
  name: string;
  body?: Buffer | string;
  type?: string;
  linkname?: string;
  /** The size field as written, in place of the body's size: a damaged or crafted header. */
  rawSize?: string;
};

/** One ustar header, its checksum filled in. */
function header({ name, type = "0", linkname = "", rawSize }: TarItem, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write("0000644\0", 100);
  block.write("0000000\0", 108);
  block.write("0000000\0", 116);
  block.write(rawSize ?? `${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.fill(" ", 148, 156);
  block.write(type, 156);
  block.write(linkname, 157);
  block.write("ustar\0", 257);
  block.write("00", 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

export function tar(items: TarItem[]): Buffer {
  const parts: Buffer[] = [];
  for (const item of items) {
    const body = Buffer.from(item.body ?? "");
    parts.push(header(item, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
