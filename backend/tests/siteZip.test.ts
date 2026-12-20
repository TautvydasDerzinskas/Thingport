import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";

// No pacing between MakerWorld calls here; config.ts reads it on load, so it's hoisted.
vi.hoisted(() => {
  process.env.IMPORT_MAKERWORLD_CALL_DELAY_MS = "0";
});
vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { setUserMakerworldCookie } from "../src/providers/makerworld/session";
import { BOOT_ID, STAGING } from "../src/modelFiles/staging";
import { downloadLinkedModelFiles, replaceModelFiles } from "../src/services/importService";
import { setSiteFilesLimit } from "../src/services/settingsService";
import { checkLibraryInvariants, faults } from "./harness";
import { keptSiteFiles } from "./providers/contract";
import { SITE_EXTRAS, SITE_EXTRAS_KEPT, stl, threeMf } from "./providers/support";

// A site's zip, opened by the import's zip path: what it holds beside the design is kept as supporting files, and a
// zip with no mesh in it brings its CAD and sliced files as the model's own. Shown through MakerWorld's raw-files zip,
// what a design with no print profiles downloads as; the zip sites' own specs show it per site.

const app = createApp();
const stamp = Date.now();
let token: string;
let designs = 0;
const auth = () => ({ Authorization: `Bearer ${token}` });
const originalFetch = global.fetch;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

async function zipOf(entries: Record<string, Buffer | string>): Promise<Buffer> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer" });
}

/** A design with no print profiles, whose download is the zip of its raw files; given `designId`, that design's zip
 *  as the site has it now. */
function serveRawZip(zip: Buffer, designId = String((stamp % 1_000_000_000) + ++designs)): string {
  global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
    const url = String(input);
    if (url === `https://api.bambulab.com/v1/design-service/design/${designId}`) {
      return json({
        id: Number(designId),
        title: "Raw Files Design",
        modelId: `model-${designId}`,
        instances: [],
        designCreator: { uid: 42, name: "A Creator" },
        designExtension: { model_files: [] },
      });
    }
    if (url.includes(`/design/${designId}/model?modelType=all&type=download`)) {
      return json({ name: "", url: `https://s3.example.com/${designId}-all.zip` });
    }
    if (url === `https://s3.example.com/${designId}-all.zip`) {
      return new Response(zip as unknown as BodyInit, { headers: { "content-type": "application/zip" } });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return designId;
}

async function importDesign(designId: string, extra: Record<string, unknown> = {}) {
  const res = await request(app)
    .post("/api/import")
    .set(auth())
    .send({
      url: `https://makerworld.com/en/models/${designId}-raw`,
      makerworld_cookie: "token=test-bearer",
      ...extra,
    });
  expect(res.status).toBe(200);
  return { printId: (res.body.print?.id ?? res.body.id) as string, skipped: res.body.skipped_files };
}

/** The zips left in staging: none once an import is done with its own. */
async function stagedZips(): Promise<string[]> {
  const found = await fs.readdir(STAGING, { recursive: true }).catch(() => [] as string[]);
  return found.filter((name) => path.extname(String(name)) === ".zip").map(String);
}

/** Everything this run has staged, files and folders, by path within its folder: other test files stage beside it. */
async function staged(): Promise<string[]> {
  const mine = path.join(STAGING, BOOT_ID);
  return (await fs.readdir(mine, { recursive: true }).catch(() => [] as string[])).map(String).toSorted();
}

/** Restores the model's missing site files as its owner, signed in to MakerWorld as a restore from the queue is. */
async function restore(printId: string) {
  const owner = await prisma.user.findFirstOrThrow({ where: { email: `site-zip-${stamp}@example.com` } });
  await setUserMakerworldCookie(owner.id, "token=test-bearer");
  return request(app).post(`/api/print/${printId}/files/missing/restore`).set(auth()).send({});
}

const platesOf = (printId: string) =>
  prisma.plate.findMany({ where: { printId }, select: { filename: true }, orderBy: { position: "asc" } });

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Site Zip", email: `site-zip-${stamp}@example.com`, password: "password123" });
  token = res.body.token;
});

describe("a site's zip", () => {
  afterEach(async () => {
    global.fetch = originalFetch;
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  it("keeps what it holds beside the design, and leaves no zip behind", async () => {
    const { printId, skipped } = await importDesign(
      serveRawZip(await zipOf({ "keychain.stl": stl("keychain"), ...SITE_EXTRAS })),
    );
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.stl" }]);
    expect(await keptSiteFiles(printId)).toEqual(SITE_EXTRAS_KEPT);
    expect(skipped).toEqual([]);
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("keeps none with the limit Off, listing each, and still imports the design", async () => {
    await setSiteFilesLimit("off");
    const { printId, skipped } = await importDesign(
      serveRawZip(await zipOf({ "keychain.stl": stl("keychain"), ...SITE_EXTRAS })),
    );
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.stl" }]);
    expect(await keptSiteFiles(printId)).toEqual([]);
    expect(skipped.map((file: { name: string; reason: string }) => [file.name, file.reason]).toSorted()).toEqual([
      ["LICENSE.txt", "off"],
      ["README.md", "off"],
      ["docs/guide.pdf", "off"],
    ]);
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("keeps none with the import's switch off, listing each, and still imports the design and its own files", async () => {
    const { printId, skipped } = await importDesign(
      serveRawZip(await zipOf({ "keychain.stl": stl("keychain"), "keychain.scad": "cube(1);\n", ...SITE_EXTRAS })),
      { include_supporting_files: false },
    );
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.stl" }]);
    // The design's own files aren't a site's other files: its script comes whatever the switch says.
    expect((await keptSiteFiles(printId)).map((file) => file.filename)).toEqual(["keychain.scad"]);
    expect(skipped.map((file: { name: string; reason: string }) => [file.name, file.reason]).toSorted()).toEqual([
      ["LICENSE.txt", "off"],
      ["README.md", "off"],
      ["docs/guide.pdf", "off"],
    ]);
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("with no mesh in it, makes a model with no plates of its CAD files, kept beside it", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" })),
    );
    expect(await platesOf(printId)).toEqual([]);
    // The CAD file is the model's own, never one of the site's optional ones; the README is.
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "README.md", folder: null, role: "SUPPORTING", importedFrom: "README.md" },
      { filename: "hinge.f3d", folder: null, role: "SUPPORTING", importedFrom: "hinge.f3d" },
    ]);
  }, 120000);

  it("puts what sits above the design in the folders the design's files lost, as far as it sits in them", async () => {
    const { printId } = await importDesign(
      serveRawZip(
        await zipOf({
          "Benchy/STL/hull.stl": stl("hull"),
          "Benchy/STL/cabin.stl": stl("cabin"),
          "Benchy/README.md": "# Benchy\n",
          "Benchy/Docs/notes.txt": "0.2 mm layers\n",
        }),
      ),
    );
    expect((await platesOf(printId)).map((plate) => plate.filename).toSorted()).toEqual(["cabin.stl", "hull.stl"]);
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "README.md", folder: null, role: "SUPPORTING", importedFrom: "README.md" },
      { filename: "notes.txt", folder: "Docs", role: "SUPPORTING", importedFrom: "Docs/notes.txt" },
    ]);
  }, 120000);

  it("puts what sits beside the design in a folder named with two spaces in a row where the design went", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Wrap  Name/keychain.stl": stl("keychain"), "Wrap  Name/README.md": "# Wrap\n" })),
    );
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.stl" }]);
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "README.md", folder: null, role: "SUPPORTING", importedFrom: "README.md" },
    ]);
  }, 120000);

  it("never keeps a zip inside it whose files came out as the model's own", async () => {
    const { printId, skipped } = await importDesign(
      serveRawZip(
        await zipOf({ "keychain.stl": stl("keychain"), "source.zip": await zipOf({ "keychain.scad": "cube(10);\n" }) }),
      ),
    );
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.stl" }]);
    // The script in the folder named after the zip it came out of, as ever; the zip itself isn't kept as well.
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "keychain.scad", folder: "source", role: "SUPPORTING", importedFrom: null },
    ]);
    expect(skipped).toEqual([]);
  }, 120000);

  it("with no mesh in it, keeps a script from a zip inside it beside its CAD files", async () => {
    const { printId } = await importDesign(
      serveRawZip(
        await zipOf({ "hinge.f3d": "fusion design", "parts.zip": await zipOf({ "hinge.scad": "cube(5);\n" }) }),
      ),
    );
    expect(await platesOf(printId)).toEqual([]);
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "hinge.f3d", folder: null, role: "SUPPORTING", importedFrom: "hinge.f3d" },
      { filename: "hinge.scad", folder: null, role: "SUPPORTING", importedFrom: null },
    ]);
  }, 120000);

  it("with no mesh in it, gives its scripts, CAD files and the rest one folder basis", async () => {
    const { printId } = await importDesign(
      serveRawZip(
        await zipOf({ "design.f3d": "fusion design", "wrap/model.scad": "cube(5);\n", "wrap/README.md": "# Wrap\n" }),
      ),
    );
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "README.md", folder: "wrap", role: "SUPPORTING", importedFrom: "wrap/README.md" },
      { filename: "design.f3d", folder: null, role: "SUPPORTING", importedFrom: "design.f3d" },
      { filename: "model.scad", folder: "wrap", role: "SUPPORTING", importedFrom: null },
    ]);
  }, 120000);

  it("with no mesh in it, finds a CAD file in a zip within past a script at the top", async () => {
    const parts = await zipOf({ "design.f3d": "fusion design" });
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "model.scad": "cube(10);\n", "parts.zip": parts })),
    );
    expect(await platesOf(printId)).toEqual([]);
    // The CAD file is the model's own, remembering where it was; the zip it came in is never kept again beside it.
    expect(
      (await keptSiteFiles(printId)).map(({ filename, importedFrom }) => [filename, importedFrom !== null]),
    ).toEqual([
      ["design.f3d", true],
      ["model.scad", false],
    ]);
  }, 120000);

  it("with no mesh in it, keeps the folders of a script at the top that a zip within, holding the CAD file, keeps", async () => {
    const parts = await zipOf({ "design.f3d": "fusion design" });
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "wrap/model.scad": "cube(5);\n", "parts.zip": parts, "wrap/README.md": "# Wrap\n" })),
    );
    expect((await keptSiteFiles(printId)).map(({ filename, folder }) => [filename, folder])).toEqual([
      ["README.md", "wrap"],
      ["design.f3d", "parts"],
      ["model.scad", "wrap"],
    ]);
  }, 120000);

  it("with no mesh in it, keeps a script only a zip within past CAD files holds", async () => {
    const a = await zipOf({ "a.scad": "cube(1);\n" });
    const inner = await zipOf({ "b.scad": "cube(2);\n" });
    const b = await zipOf({ "design.f3d": "fusion design", "inner.zip": inner });
    const { printId } = await importDesign(serveRawZip(await zipOf({ "a.zip": a, "b.zip": b })));
    expect((await keptSiteFiles(printId)).map((file) => file.filename).toSorted()).toEqual([
      "a.scad",
      "b.scad",
      "design.f3d",
    ]);
  }, 120000);

  it("with no mesh in it, keeps each of two same-named scripts, whichever zip is listed first", async () => {
    const a = await zipOf({ "design.f3d": "fusion design", "inner.zip": await zipOf({ "model.scad": "cube(1);\n" }) });
    const b = await zipOf({ "model.scad": "cube(2);\n" });
    const { printId } = await importDesign(serveRawZip(await zipOf({ "a.zip": a, "b.zip": b })));
    const scripts = await prisma.printFile.findMany({ where: { printId, filename: { endsWith: ".scad" } } });
    expect(
      (await Promise.all(scripts.map((row) => fs.readFile(path.join(STORAGE, row.storagePath), "utf8")))).toSorted(),
    ).toEqual(["cube(1);\n", "cube(2);\n"]);
  }, 120000);

  it("repairs a model with no plates from its scripts, never making the zip a plate it didn't have", async () => {
    const designId = serveRawZip(await zipOf({ "box.scad": "cube(10);\n" }));
    const url = `https://makerworld.com/en/models/${designId}-raw`;
    const body = { url, makerworld_cookie: "token=test-bearer" };
    const plateless = await downloadLinkedModelFiles(url, body, { plateless: true });
    expect(plateless.inputs.map((input) => input.filename)).toEqual(["box.scad"]);
    // One whose plate is the zip itself, from before raw zips were opened so, gets it back.
    const zipped = await downloadLinkedModelFiles(url, body);
    expect(zipped.inputs.map((input) => path.extname(input.filename)).toSorted()).toEqual([".scad", ".zip"]);
    for (const input of [...plateless.inputs, ...zipped.inputs]) await fs.rm(input.tempFilePath!, { force: true });
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("gives back what it held, CAD files and all, by downloading it again", async () => {
    const designId = serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" }));
    const { printId } = await importDesign(designId);
    const kept = await prisma.printFile.findMany({
      where: { printId, role: "SUPPORTING" },
      orderBy: { filename: "asc" },
    });
    expect(kept.map((row) => row.importedFrom)).toEqual(["README.md", "hinge.f3d"]);
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));

    const res = await restore(printId);
    expect(res.status).toBe(200);
    expect({ restored: [...res.body.restored].toSorted(), left: res.body.left }).toEqual({
      restored: kept.map((row) => row.id).toSorted(),
      left: [],
    });
    const back = await prisma.printFile.findMany({
      where: { printId, role: "SUPPORTING" },
      orderBy: { filename: "asc" },
    });
    expect(
      await Promise.all(back.map(async (row) => await fs.readFile(path.join(STORAGE, row.storagePath), "utf8"))),
    ).toEqual(["# Hinge\n", "fusion design"]);
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("brings back the model's own CAD file whatever the limit, which doesn't count against the site's files", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" })),
    );
    const rowOf = (name: string) => prisma.printFile.findFirstOrThrow({ where: { printId, filename: name } });
    const [readme, cad] = [await rowOf("README.md"), await rowOf("hinge.f3d")];
    // A design bigger than the limit: the import kept it, as the model's own.
    await prisma.printFile.update({ where: { id: cad.id }, data: { size: 30 * 1024 * 1024 } });
    await setSiteFilesLimit(25);
    await fs.rm(path.join(STORAGE, readme.storagePath));
    const first = await restore(printId);
    expect({ restored: first.body.restored, left: first.body.left }).toEqual({ restored: [readme.id], left: [] });

    await setSiteFilesLimit("off");
    for (const row of [readme, cad]) await fs.rm(path.join(STORAGE, row.storagePath));
    const second = await restore(printId);
    expect({ restored: second.body.restored, left: second.body.left }).toEqual({
      restored: [cad.id],
      left: [{ name: "README.md", reason: "off", size: readme.size }],
    });
    expect(await fs.readFile(path.join(STORAGE, cad.storagePath), "utf8")).toBe("fusion design");
  }, 120000);

  it("charges a CAD file beside the model's 3D files against the limit, though the zip brings it as the design's", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" })),
    );
    const rowOf = (name: string) => prisma.printFile.findFirstOrThrow({ where: { printId, filename: name } });
    const [readme, cad] = [await rowOf("README.md"), await rowOf("hinge.f3d")];
    // A plate added since: the CAD file is one of the site's files like the rest now.
    const plate = path.join(path.dirname(readme.storagePath), "added.stl");
    await fs.writeFile(path.join(STORAGE, plate), stl("added"));
    await prisma.plate.create({
      data: { printId, position: 0, filename: "added.stl", mime: "model/stl", storagePath: plate },
    });
    // What the model keeps of the site's files leaves 5 bytes of the limit, short of the CAD file's 13.
    await setSiteFilesLimit(25);
    await prisma.printFile.update({ where: { id: readme.id }, data: { size: 25 * 1024 * 1024 - 5 } });
    await fs.rm(path.join(STORAGE, cad.storagePath));
    const first = await restore(printId);
    expect({ restored: first.body.restored, left: first.body.left }).toEqual({
      restored: [],
      left: [{ name: "hinge.f3d", reason: "limit", size: 13 }],
    });

    await prisma.printFile.update({ where: { id: readme.id }, data: { size: readme.size } });
    const second = await restore(printId);
    expect({ restored: second.body.restored, left: second.body.left }).toEqual({ restored: [cad.id], left: [] });
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("brings back the model's own CAD file with the limit Off, though the site's zip has a mesh in it now", async () => {
    const designId = serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" }));
    const { printId } = await importDesign(designId);
    const cad = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "hinge.f3d" } });
    // A mesh beside it since, so the zip offers the CAD file as one of the site's other files.
    serveRawZip(
      await zipOf({
        "Hinge/hinge.stl": stl("hinge"),
        "Hinge/hinge.f3d": "fusion design",
        "Hinge/README.md": "# Hinge\n",
      }),
      designId,
    );
    await setSiteFilesLimit("off");
    await fs.rm(path.join(STORAGE, cad.storagePath));
    const res = await restore(printId);
    expect({ restored: res.body.restored, left: res.body.left }).toEqual({ restored: [cad.id], left: [] });
    expect(await fs.readFile(path.join(STORAGE, cad.storagePath), "utf8")).toBe("fusion design");
    expect(await platesOf(printId)).toEqual([]);
  }, 120000);

  it("finds a file the zip still holds, though its own files share fewer top folders now", async () => {
    const designId = serveRawZip(await zipOf({ "CAD/hinge.f3d": "fusion design", "Box/README.md": "# Hinge\n" }));
    const { printId } = await importDesign(designId);
    const cad = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "hinge.f3d" } });
    expect(cad.importedFrom).toBe("hinge.f3d");
    // A mesh in a folder of its own since: the CAD file's place in the zip loses no top folder now.
    serveRawZip(
      await zipOf({ "STL/hinge.stl": stl("hinge"), "CAD/hinge.f3d": "fusion design", "Box/README.md": "# Hinge\n" }),
      designId,
    );
    await fs.rm(path.join(STORAGE, cad.storagePath));
    const res = await restore(printId);
    expect({ restored: res.body.restored, left: res.body.left }).toEqual({ restored: [cad.id], left: [] });
    expect(await fs.readFile(path.join(STORAGE, cad.storagePath), "utf8")).toBe("fusion design");
  }, 120000);

  it("stores a file again beside a folder that took its place, and leaves the folder", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Box/box.stl": stl("box"), "Box/README.md": "# Box\n" })),
    );
    const readme = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "README.md" } });
    const at = path.join(STORAGE, readme.storagePath);
    await fs.rm(at);
    await fs.mkdir(at);
    const res = await restore(printId);
    expect({ restored: res.body.restored, left: res.body.left }).toEqual({ restored: [readme.id], left: [] });
    const now = await prisma.printFile.findUniqueOrThrow({ where: { id: readme.id } });
    expect(now.storagePath).not.toBe(readme.storagePath);
    expect([now.filename, now.folder]).toEqual([readme.filename, readme.folder]);
    expect(await fs.readFile(path.join(STORAGE, now.storagePath), "utf8")).toBe("# Box\n");
    expect((await fs.stat(at)).isDirectory()).toBe(true);
  }, 120000);

  it("forgets the library's scan once a file is back, though putting back a later one fails", async () => {
    const { printId } = await importDesign(serveRawZip(await zipOf({ "a.f3d": "design a", "b.f3d": "design b" })));
    const cads = await prisma.printFile.findMany({ where: { printId } });
    for (const row of cads) await fs.rm(path.join(STORAGE, row.storagePath));
    const brokenCount = async (refresh: boolean) =>
      (
        await request(app)
          .get(`/api/prints/missing-files${refresh ? "?refresh=1" : ""}`)
          .set(auth())
      ).body.broken as number;
    const before = await brokenCount(true);
    // The second file's placing fails, after the first is in: the model stands on that one again. By its place, so
    // nothing else placing a file meanwhile shifts which one fails.
    const second = cads.find((row) => row.filename === "b.f3d")!;
    faults.at("rename:journal.place", 1, "ENOSPC", { path: path.join(STORAGE, second.storagePath) });
    const res = await restore(printId);
    expect(res.status).toBeGreaterThanOrEqual(500);
    const back = await prisma.printFile.findMany({ where: { printId } });
    const there = await Promise.all(
      back.map((row) =>
        fs.stat(path.join(STORAGE, row.storagePath)).then(
          () => true,
          () => false,
        ),
      ),
    );
    expect(there.filter(Boolean)).toHaveLength(1);
    expect(await brokenCount(false)).toBe(before - 1);
    // The model's library is whole but for the file that wasn't put back: no file left unowned or at the wrong size,
    // and no operation left running.
    const owner = await prisma.user.findFirstOrThrow({ where: { email: `site-zip-${stamp}@example.com` } });
    const folder = path.dirname(path.join(STORAGE, second.storagePath));
    const found = (await checkLibraryInvariants({ userIds: [owner.id] })).filter(
      (violation) => violation.printId === printId || violation.path?.startsWith(`${folder}${path.sep}`),
    );
    expect(found.map(({ rule, path: where }) => `${rule} ${where}`)).toEqual([
      `file-missing ${path.join(STORAGE, second.storagePath)}`,
    ]);
  }, 120000);

  it("leaves a file missing when two of the zip's entries are at its place, as neither can be told to be its", async () => {
    // Names alike but for their spaces, which a kept place doesn't keep.
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "A B/hinge.f3d": "design one", "A  B/hinge.f3d": "design two", "guide.pdf": "%PDF" })),
    );
    const rows = await prisma.printFile.findMany({
      where: { printId, filename: { endsWith: ".f3d" } },
      orderBy: { id: "asc" },
    });
    expect(new Set(rows.map((row) => row.importedFrom)).size).toBe(1);
    const second = rows[1];
    await fs.rm(path.join(STORAGE, second.storagePath));
    const res = await restore(printId);
    expect({
      restored: res.body.restored,
      left: res.body.left.map((file: { name: string; reason: string }) => [file.name, file.reason]),
    }).toEqual({
      restored: [],
      left: [[second.importedFrom, "fetch"]],
    });
  }, 120000);

  it("leaves nothing it took out of the zip behind, its scripts included", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Box/box.scad": "cube(10);", "Box/README.md": "# Box\n" })),
    );
    const readme = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "README.md" } });
    await fs.rm(path.join(STORAGE, readme.storagePath));
    const before = await staged();
    const res = await restore(printId);
    expect(res.body.restored).toEqual([readme.id]);
    // The script came out of the zip with the rest; what an earlier test lets go of may still be leaving.
    expect((await staged()).filter((name) => !before.includes(name) && path.extname(name) === ".scad")).toEqual([]);
  }, 120000);

  it("restores one model at a time: asked again while it downloads, answers 409", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Hinge/hinge.f3d": "fusion design", "Hinge/README.md": "# Hinge\n" })),
    );
    const readme = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "README.md" } });
    await fs.rm(path.join(STORAGE, readme.storagePath));
    const serve = global.fetch;
    let reached!: () => void;
    let release!: () => void;
    const asked = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      reached();
      await held;
      return serve(input, init);
    }) as typeof fetch;

    const first = restore(printId).then((res) => res);
    await asked;
    const second = await restore(printId);
    // Asked for a file that's there, too: the answer says one is running, not that nothing was missing.
    const hinge = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "hinge.f3d" } });
    const present = await request(app)
      .post(`/api/print/${printId}/files/missing/restore`)
      .set(auth())
      .send({ file_ids: [hinge.id] });
    release();
    expect([second.status, present.status]).toEqual([409, 409]);
    expect(second.body.code).toBe("site_files_restoring");
    expect((await first).body.restored).toEqual([readme.id]);
    // Done, it can be asked again.
    expect((await restore(printId)).status).toBe(200);
  }, 120000);

  it("repairs a model with no plates into its script's own row, in the folder the import gave it", async () => {
    const designId = serveRawZip(await zipOf({ "bundle/box.scad": "cube(10);\n", "other/case.fcstd": "freecad" }));
    const { printId } = await importDesign(designId);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "box.scad" } });
    expect(script.folder).toBe("bundle");
    for (const row of await prisma.printFile.findMany({ where: { printId } })) {
      await fs.rm(path.join(STORAGE, row.storagePath), { force: true });
    }
    const url = `https://makerworld.com/en/models/${designId}-raw`;
    const files = await downloadLinkedModelFiles(
      url,
      { url, makerworld_cookie: "token=test-bearer" },
      { plateless: true },
    );
    expect(files.inputs.map(({ filename, folder }) => [filename, folder])).toEqual([["box.scad", "bundle"]]);
    const { userId } = await prisma.print.findUniqueOrThrow({ where: { id: printId }, select: { userId: true } });
    expect(await replaceModelFiles(userId, printId, files)).not.toBeNull();
    const after = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "box.scad" } });
    expect([after.id, after.folder]).toEqual([script.id, "bundle"]);
    expect(await fs.readFile(path.join(STORAGE, after.storagePath), "utf8")).toBe("cube(10);\n");
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("with no mesh in it, makes plates of its sliced files", async () => {
    const { printId } = await importDesign(serveRawZip(await zipOf({ "keychain.gcode": "G28\nG1 X10 Y10\n" })));
    expect(await platesOf(printId)).toEqual([{ filename: "keychain.gcode" }]);
  }, 120000);

  it("with sliced 3MFs for its only plates, has no mesh: its CAD files are the model's own whatever the limit", async () => {
    await setSiteFilesLimit("off");
    const { printId, skipped } = await importDesign(
      serveRawZip(
        await zipOf({
          "Hinge/hinge_PLA.gcode.3mf": await threeMf("sliced"),
          "Hinge/CAD/hinge.f3d": "fusion design",
          "Hinge/README.md": "# Hinge\n",
        }),
      ),
    );
    expect(await platesOf(printId)).toEqual([{ filename: "hinge_PLA.gcode.3mf" }]);
    expect(await keptSiteFiles(printId)).toEqual([
      { filename: "hinge.f3d", folder: "CAD", role: "SUPPORTING", importedFrom: "CAD/hinge.f3d" },
    ]);
    // Never offered again as one of the site's files.
    expect(skipped.map((file: { name: string; reason: string }) => [file.name, file.reason])).toEqual([
      ["README.md", "off"],
    ]);
  }, 120000);

  it("with sliced 3MFs for its only plates, places them over the folder basis its CAD files are placed over", async () => {
    const { printId } = await importDesign(
      serveRawZip(await zipOf({ "Plates/hinge_PLA.gcode.3mf": await threeMf("sliced"), "CAD/hinge.f3d": "fusion" })),
    );
    const plates = await prisma.plate.findMany({ where: { printId }, select: { filename: true, folder: true } });
    expect(plates).toEqual([{ filename: "hinge_PLA.gcode.3mf", folder: "Plates" }]);
    expect((await keptSiteFiles(printId)).map((file) => [file.filename, file.folder])).toEqual([["hinge.f3d", "CAD"]]);
  }, 120000);

  it("with sliced 3MFs for its only plates, gives a repair those plates, in the folders its import gave them", async () => {
    const designId = serveRawZip(
      await zipOf({ "Plates/hinge_PLA.gcode.3mf": await threeMf("sliced"), "CAD/hinge.f3d": "fusion" }),
    );
    const url = `https://makerworld.com/en/models/${designId}-raw`;
    const files = await downloadLinkedModelFiles(url, { url, makerworld_cookie: "token=test-bearer" });
    expect(files.inputs.map(({ filename, folder }) => [filename, folder])).toEqual([["hinge_PLA.gcode.3mf", "Plates"]]);
    for (const input of files.inputs) await fs.rm(input.tempFilePath!, { force: true });
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("with no mesh in it, gives a repair its G-codes for plates, in the folders its import gave them", async () => {
    const designId = serveRawZip(await zipOf({ "Plates/keychain.gcode": "G28\n", "CAD/keychain.f3d": "fusion" }));
    const url = `https://makerworld.com/en/models/${designId}-raw`;
    const files = await downloadLinkedModelFiles(url, { url, makerworld_cookie: "token=test-bearer" });
    expect(files.inputs.map(({ filename, folder }) => [filename, folder])).toEqual([["keychain.gcode", "Plates"]]);
    for (const input of files.inputs) await fs.rm(input.tempFilePath!, { force: true });
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("with nothing in it to stand on, is the model's file itself, as before", async () => {
    const { printId } = await importDesign(serveRawZip(await zipOf({ "notes.pdf": "%PDF-1.4\n" })));
    expect((await platesOf(printId)).map((plate) => path.extname(plate.filename))).toEqual([".zip"]);
    expect(await keptSiteFiles(printId)).toEqual([]);
  }, 120000);
});

// A design with print profiles downloads one profile's 3MF, which carries none of the design's other files: those come
// from its raw-files zip, which costs one of the account's daily downloads, so only an import that keeps them asks for
// it, and only when the design's file list names one (Q11).

/** A design with two print profiles, whose file list names `listed`, and whose raw-files zip is `zip`; what was asked of
 *  MakerWorld, in order, in `fetched`. */
/** `rawZip: "missing"`: the raw files' link resolves, but the zip behind it doesn't download. */
function serveProfileDesign(
  zip: Buffer,
  listed: (string | Record<string, unknown>)[],
  { rawZip = "served" }: { rawZip?: "served" | "missing" } = {},
) {
  const designId = String((stamp % 1_000_000_000) + ++designs);
  const fetched: string[] = [];
  global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url === `https://api.bambulab.com/v1/design-service/design/${designId}`) {
      return json({
        id: Number(designId),
        title: "Profile Design",
        modelId: `model-${designId}`,
        instances: [
          { id: "1", profileId: "9001", title: "PLA" },
          { id: "2", profileId: "9002", title: "PETG" },
        ],
        defaultInstanceId: "1",
        designCreator: { uid: 42, name: "A Creator" },
        designExtension: {
          model_files: listed.map((file) => (typeof file === "string" ? { modelName: file, modelType: "" } : file)),
        },
      });
    }
    const instance = url.match(/\/design-service\/instance\/(\d+)\/f3mf/);
    if (instance) return json({ url: `https://s3.example.com/${designId}-${instance[1]}.3mf`, name: "keychain.3mf" });
    const profile = url.match(new RegExp(`^https://s3\\.example\\.com/${designId}-(\\d+)\\.3mf$`));
    if (profile) {
      return new Response((await threeMf(`profile-${profile[1]}`)) as unknown as BodyInit, {
        headers: { "content-type": "application/octet-stream" },
      });
    }
    if (url.includes(`/design/${designId}/model?modelType=all&type=download`)) {
      return json({ name: "", url: `https://s3.example.com/${designId}-all.zip` });
    }
    if (url === `https://s3.example.com/${designId}-all.zip` && rawZip === "served") {
      return new Response(zip as unknown as BodyInit, { headers: { "content-type": "application/zip" } });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { designId, fetched };
}

const RAW_ZIP_ASK = "modelType=all&type=download";

async function profileImport(designId: string, extra: Record<string, unknown> = {}, profile = "") {
  const res = await request(app)
    .post("/api/import")
    .set(auth())
    .send({
      url: `https://makerworld.com/en/models/${designId}-profiles${profile}`,
      makerworld_cookie: "token=test-bearer",
      ...extra,
    });
  expect(res.status).toBe(200);
  return res.body as { id?: string; print?: { id: string }; skipped_files?: { name: string; reason: string }[] };
}

async function importProfile(designId: string, extra: Record<string, unknown> = {}, profile = "") {
  const body = await profileImport(designId, extra, profile);
  return (body.print?.id ?? body.id) as string;
}

/** What an import said it left out, and why. */
const leftOut = (body: { skipped_files?: { name: string; reason: string }[] }) =>
  (body.skipped_files ?? []).map((file) => [file.name, file.reason]);

describe("a MakerWorld print profile's import", () => {
  const LISTED = ["keychain.stl", "README.md", "LICENSE.txt", "docs/guide.pdf"];
  const rawZip = async () => zipOf({ "keychain.stl": stl("keychain"), ...SITE_EXTRAS });

  afterEach(async () => {
    global.fetch = originalFetch;
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  it("keeps what the design's raw files hold beside the profile, leaving their meshes to the profile", async () => {
    const { designId, fetched } = serveProfileDesign(await rawZip(), LISTED);
    const body = await profileImport(designId);
    const printId = (body.print?.id ?? body.id)!;
    expect((await platesOf(printId)).map((plate) => path.extname(plate.filename))).toEqual([".3mf"]);
    expect(await keptSiteFiles(printId)).toEqual(SITE_EXTRAS_KEPT);
    // The design's list stands in only for a zip that didn't come: nothing is said left out twice.
    expect(leftOut(body)).toEqual([]);
    expect(fetched.filter((url) => url.includes(RAW_ZIP_ASK))).toHaveLength(1);
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("asks nothing of the raw files with the import's switch off, nor with the admin's limit Off", async () => {
    // Each file the design lists beside the profile is said left out, as the switch keeps none.
    const listedOff = [
      ["README.md", "off"],
      ["LICENSE.txt", "off"],
      ["docs/guide.pdf", "off"],
    ];
    const off = serveProfileDesign(await rawZip(), LISTED);
    const body = await profileImport(off.designId, { include_supporting_files: false });
    expect(await keptSiteFiles((body.print?.id ?? body.id)!)).toEqual([]);
    expect(leftOut(body)).toEqual(listedOff);
    expect(off.fetched.some((url) => url.includes(RAW_ZIP_ASK))).toBe(false);

    await setSiteFilesLimit("off");
    const limited = serveProfileDesign(await rawZip(), LISTED);
    // The switch can't keep what the admin's limit keeps none of.
    expect(leftOut(await profileImport(limited.designId, { include_supporting_files: true }))).toEqual(listedOff);
    expect(limited.fetched.some((url) => url.includes(RAW_ZIP_ASK))).toBe(false);
  }, 120000);

  it("says what the design lists didn't come when its raw files don't download", async () => {
    const { designId } = serveProfileDesign(await rawZip(), LISTED, { rawZip: "missing" });
    const body = await profileImport(designId);
    expect(await keptSiteFiles((body.print?.id ?? body.id)!)).toEqual([]);
    expect(leftOut(body)).toEqual([
      ["README.md", "fetch"],
      ["LICENSE.txt", "fetch"],
      ["docs/guide.pdf", "fetch"],
    ]);
  }, 120000);

  it("leaves the raw files' sliced files to the profile, which is the model's print", async () => {
    const zip = await zipOf({
      "keychain.stl": stl("keychain"),
      "keychain.gcode": Buffer.from("G28\n"),
      ...SITE_EXTRAS,
    });
    const { designId } = serveProfileDesign(zip, [...LISTED, "keychain.gcode"]);
    const printId = await importProfile(designId);
    expect(await keptSiteFiles(printId)).toEqual(SITE_EXTRAS_KEPT);
  }, 120000);

  it("keeps a design whose raw files are documents alone, and gives them back", async () => {
    const { designId } = serveProfileDesign(await zipOf({ ...SITE_EXTRAS }), LISTED.slice(1));
    const printId = await importProfile(designId);
    expect((await platesOf(printId)).map((plate) => path.extname(plate.filename))).toEqual([".3mf"]);
    expect(await keptSiteFiles(printId)).toEqual(SITE_EXTRAS_KEPT);
    expect(await stagedZips()).toEqual([]);

    const kept = await prisma.printFile.findMany({ where: { printId, role: "SUPPORTING" } });
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    const res = await restore(printId);
    expect(res.status).toBe(200);
    expect({ restored: [...res.body.restored].toSorted(), left: res.body.left }).toEqual({
      restored: kept.map((row) => row.id).toSorted(),
      left: [],
    });
    expect(await stagedZips()).toEqual([]);
  }, 120000);

  it("asks nothing of the raw files when the design lists only what the profile prints", async () => {
    // A folder's name has no extension, and doesn't pass for a file worth keeping; a sliced file is another print.
    const folder = { modelName: "Models", isDir: true, children: [{ modelName: "keychain.stl", modelType: "stl" }] };
    const { designId, fetched } = serveProfileDesign(await rawZip(), ["keychain.stl", "keychain.gcode.3mf", folder]);
    const printId = await importProfile(designId);
    expect(await keptSiteFiles(printId)).toEqual([]);
    expect(fetched.some((url) => url.includes(RAW_ZIP_ASK))).toBe(false);
  }, 120000);

  it("asks nothing of the raw files for a profile added to a model the library has", async () => {
    const { designId, fetched } = serveProfileDesign(await rawZip(), LISTED);
    const printId = await importProfile(designId);
    const asked = fetched.length;
    expect(await importProfile(designId, {}, "#profileId-2")).toBe(printId);
    expect(await platesOf(printId)).toHaveLength(2);
    expect(fetched.slice(asked).some((url) => url.includes(RAW_ZIP_ASK))).toBe(false);
  }, 120000);

  it("gives back what it kept by downloading the raw files again, not a profile", async () => {
    const { designId, fetched } = serveProfileDesign(await rawZip(), LISTED);
    const printId = await importProfile(designId);
    const kept = await prisma.printFile.findMany({ where: { printId, role: "SUPPORTING" } });
    expect(kept).toHaveLength(SITE_EXTRAS_KEPT.length);
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    const asked = fetched.length;

    const res = await restore(printId);
    expect(res.status).toBe(200);
    expect({ restored: [...res.body.restored].toSorted(), left: res.body.left }).toEqual({
      restored: kept.map((row) => row.id).toSorted(),
      left: [],
    });
    expect(fetched.slice(asked).filter((url) => url.includes(RAW_ZIP_ASK))).toHaveLength(1);
    expect(fetched.slice(asked).some((url) => url.includes("/f3mf"))).toBe(false);
    expect(await stagedZips()).toEqual([]);
  }, 120000);
});
