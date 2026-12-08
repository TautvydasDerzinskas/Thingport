import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import {
  extractArchiveEntriesToFiles,
  extractArchiveEntryToFile,
  isOpenedArchiveName,
  listArchiveEntries,
} from "../src/utils/archiveReader";
import { tar, type TarItem } from "./helpers/tar";

// The one archive reader (D4-H): a tar, plain or gzipped, read like a zip under the same caps; only plain files and
// folders whose paths stay inside it are listed or read; a 7z isn't opened.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-reader-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function file(name: string, bytes: Buffer): string {
  const at = path.join(dir, name);
  fs.writeFileSync(at, bytes);
  return at;
}

const LONG = `${"deep/".repeat(30)}part.stl`;
const items: TarItem[] = [
  { name: "model.stl", body: "solid model endsolid" },
  { name: "docs/", type: "5" },
  { name: "docs/guide.pdf", body: "%PDF-1.4 guide" },
  // A link to somewhere else, and paths leaving the archive's folder: never listed, never read.
  { name: "link.stl", type: "2", linkname: "/etc/passwd" },
  { name: "../evil.stl", body: "solid evil endsolid" },
  { name: "/etc/cron.stl", body: "solid cron endsolid" },
  // A GNU long name: the next entry's name, longer than a header holds.
  { name: "././@LongLink", type: "L", body: `${LONG}\0` },
  { name: LONG.slice(0, 100), body: "solid deep endsolid" },
];

describe("a tar", () => {
  it("is opened like a zip, gzipped or not, by what's in it rather than its name", async () => {
    for (const [name, bytes] of [
      ["parts.tgz", gzipSync(tar(items))],
      ["parts.tar", tar(items)],
      ["named-wrong.bin", gzipSync(tar(items))],
    ] as const) {
      const entries = await listArchiveEntries(file(name, bytes));
      expect(entries.map((entry) => [entry.name, entry.isDirectory])).toEqual([
        ["model.stl", false],
        ["docs/", true],
        ["docs/guide.pdf", false],
        [LONG, false],
      ]);
      expect(entries[0].size).toBe("solid model endsolid".length);
    }
    expect(isOpenedArchiveName("Parts.TAR.GZ")).toBe(true);
    expect(isOpenedArchiveName("parts.7z")).toBe(false);
  });

  it("reads a plain file to the cap, and nothing through a link or out of its folder", async () => {
    const archive = file("read.tgz", gzipSync(tar(items)));
    const dest = path.join(dir, "out.stl");
    expect(await extractArchiveEntryToFile(archive, "model.stl", dest, 1000)).toBe(20);
    expect(fs.readFileSync(dest, "utf8")).toBe("solid model endsolid");
    expect(await extractArchiveEntryToFile(archive, LONG, path.join(dir, "deep.stl"), 1000)).toBe(19);
    // Over the cap: nothing written.
    const capped = path.join(dir, "capped.stl");
    expect(await extractArchiveEntryToFile(archive, "model.stl", capped, 5)).toBeNull();
    expect(fs.existsSync(capped)).toBe(false);
    for (const name of ["link.stl", "../evil.stl", "/etc/cron.stl"]) {
      const at = path.join(dir, "never.stl");
      expect(await extractArchiveEntryToFile(archive, name, at, 1000)).toBeNull();
      expect(fs.existsSync(at)).toBe(false);
    }
  });

  it("refuses one that ends partway through a file", async () => {
    const whole = tar([{ name: "model.stl", body: "x".repeat(2000) }]);
    await expect(listArchiveEntries(file("cut.tar", whole.subarray(0, 1024)))).rejects.toThrow(/ends partway/);
  });

  it("refuses one that unpacks past the cap, or names an entry with more than it would hold", async () => {
    const big = file(
      "big.tgz",
      gzipSync(
        tar([
          { name: "a.stl", body: "x".repeat(3000) },
          { name: "b.stl", body: "y" },
        ]),
      ),
    );
    await expect(listArchiveEntries(big, { maxUnpacked: 2000 })).rejects.toThrow(/unpacks to more/);
    await expect(
      extractArchiveEntriesToFiles(big, [{ name: "b.stl", destPath: path.join(dir, "b.stl"), maxBytes: 10 }], {
        maxUnpacked: 2000,
      }),
    ).rejects.toThrow(/unpacks to more/);
    const longName = tar([
      { name: "././@LongLink", type: "L", body: "x".repeat(70 * 1024) },
      { name: "a.stl", body: "a" },
    ]);
    await expect(listArchiveEntries(file("long.tar", longName))).rejects.toThrow(/damaged/);
  });

  it("refuses a header whose size is no size, and counts what a skipped header's body unpacks to", async () => {
    for (const rawSize of ["zzzzzzzzzzz\0", "-1000000000\0"]) {
      const bad = file("bad-size.tar", tar([{ name: "a.stl", body: "a", rawSize }]));
      await expect(listArchiveEntries(bad)).rejects.toThrow(/damaged/);
    }
    // A global pax header is passed over, not read, but what it unpacks to counts all the same.
    const global = file(
      "global.tgz",
      gzipSync(
        tar([
          { name: "g", type: "g", body: "x".repeat(5000) },
          { name: "a.stl", body: "a" },
        ]),
      ),
    );
    await expect(listArchiveEntries(global, { maxUnpacked: 2000 })).rejects.toThrow(/unpacks to more/);
    expect((await listArchiveEntries(global)).map((entry) => entry.name)).toEqual(["a.stl"]);
  });

  it("calls a corrupt or cut-short gzip a damaged archive, not a disk's failure", async () => {
    const whole = gzipSync(tar(items));
    const corrupt = Buffer.from(whole);
    corrupt.fill(0x55, 20, 60);
    for (const [name, bytes] of [
      ["corrupt.tgz", corrupt],
      ["cut.tgz", whole.subarray(0, Math.floor(whole.length / 2))],
    ] as const) {
      const failed = await listArchiveEntries(file(name, bytes)).catch((err: unknown) => err);
      expect(failed).toBeInstanceOf(Error);
      expect((failed as NodeJS.ErrnoException).code).toBeUndefined();
    }
  });

  it("answers a write that fails partway with its error, rather than letting it go unheard", async () => {
    const archive = file("sink.tgz", gzipSync(tar([{ name: "big.stl", body: "x".repeat(200_000) }])));
    await expect(
      extractArchiveEntryToFile(archive, "big.stl", path.join(dir, "no-such-folder", "big.stl"), 1_000_000),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads past a pax record whose length runs backwards, rather than circling in it", async () => {
    const pax = file(
      "pax.tar",
      tar([
        { name: "PaxHeader", type: "x", body: "-1000 path=x\n" },
        { name: "a.stl", body: "a" },
      ]),
    );
    expect((await listArchiveEntries(pax)).map((entry) => entry.name)).toEqual(["a.stl"]);
  });

  const FDS = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
  it.skipIf(!fs.existsSync(FDS))("lets go of the archive's file when a walk stops early or fails", async () => {
    const open = () => fs.readdirSync(FDS).length;
    const archive = file("fds.tgz", gzipSync(tar(items)));
    const before = open();
    for (let round = 0; round < 5; round++) {
      await extractArchiveEntryToFile(archive, "model.stl", path.join(dir, `fd-${round}.stl`), 1000);
      await expect(listArchiveEntries(archive, { maxUnpacked: 600 })).rejects.toThrow(/unpacks to more/);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(open()).toBeLessThanOrEqual(before);
  });

  it("writes several entries in one pass, each to the cap, in the order asked", async () => {
    const archive = file("several.tgz", gzipSync(tar(items)));
    const at = (name: string) => path.join(dir, `several-${name.replace(/\W/g, "_")}`);
    const written = await extractArchiveEntriesToFiles(archive, [
      { name: "docs/guide.pdf", destPath: at("guide"), maxBytes: 1000 },
      { name: "model.stl", destPath: at("model"), maxBytes: 1000 },
      { name: "missing.stl", destPath: at("missing"), maxBytes: 1000 },
      { name: "link.stl", destPath: at("link"), maxBytes: 1000 },
    ]);
    expect(written).toEqual([14, 20, null, null]);
    expect(fs.readFileSync(at("model"), "utf8")).toBe("solid model endsolid");
    expect(fs.existsSync(at("missing")) || fs.existsSync(at("link"))).toBe(false);
  });
});

describe("a zip and a 7z", () => {
  it("lists a zip's files the same way, and refuses one with a path that leaves its folder", async () => {
    const zip = new JSZip();
    zip.file("docs/guide.pdf", "%PDF-1.4 guide");
    zip.file("model.stl", "solid model endsolid");
    const entries = await listArchiveEntries(file("parts.zip", await zip.generateAsync({ type: "nodebuffer" })));
    expect(entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name)).toEqual([
      "docs/guide.pdf",
      "model.stl",
    ]);
    // The zip reader refuses the whole archive, as it always has.
    zip.file("../evil.stl", "solid evil endsolid");
    const evil = file("evil.zip", await zip.generateAsync({ type: "nodebuffer" }));
    await expect(listArchiveEntries(evil)).rejects.toThrow(/invalid relative path/);
  });

  it("leaves out a link stored in a zip, and never reads one as a file", async () => {
    const zip = new JSZip();
    zip.file("model.stl", "solid model endsolid");
    // A Unix symbolic link: its mode in the attributes' top half, its "contents" the path it points at.
    zip.file("part.stl", "/etc/passwd", { unixPermissions: 0o120777 });
    const linked = file("linked.zip", await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }));
    expect((await listArchiveEntries(linked)).map((entry) => entry.name)).toEqual(["model.stl"]);
    expect(await extractArchiveEntryToFile(linked, "part.stl", path.join(dir, "link.stl"), 1000)).toBeNull();
    expect(fs.existsSync(path.join(dir, "link.stl"))).toBe(false);
  });

  it("doesn't open a 7z: it's kept as a file", async () => {
    const sevenZip = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4, ...Buffer.alloc(300)]);
    await expect(listArchiveEntries(file("parts.7z", sevenZip))).rejects.toThrow(/Not an archive/);
  });
});
