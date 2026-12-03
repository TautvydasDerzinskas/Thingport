import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { faults, pauseAt, track } from "./harness/lifecycle";
import { disputeTransactions } from "./helpers/transactions";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import JSZip from "jszip";
import { createApp } from "../src/app";
import { IMPORT_MAX_BYTES } from "../src/config";
import { createPrint } from "../src/services/printCreation";
import { prisma } from "../src/db";
import { bootStaging } from "../src/modelFiles/staging";
import { previewImagePath } from "../src/services/previewImageService";
import { plateThumbPath } from "../src/services/printService";
import { plateAssetHome, printAssetHome } from "../src/services/modelAssets";
import {
  NOT_IMPORTED_DIR,
  consumeFolder,
  setConsumeSettings,
  startConsumeWatcher,
} from "../src/services/consumeService";

const app = createApp();
const STL =
  "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
let userId: string;
let token: string;
let dir: string;

function put(rel: string, contents: string | Buffer) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents);
}

async function printsNamed(name: string) {
  return prisma.print.findMany({
    where: { userId, name },
    include: { plates: true, previewImages: true, files: true, category: true },
  });
}

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Consumer", email: `consume-${Date.now()}@example.com`, password: "password123" });
  userId = res.body.user.id;
  token = res.body.token;
  await setConsumeSettings({ userId });
});

afterAll(async () => {
  await prisma.setting.deleteMany({ where: { key: { in: ["consume_mode", "consume_user_id"] } } });
});

describe("consume folder", () => {
  it("imports each file as a model by default, recreating folders, and empties the folder", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Loose.stl", STL);
    put("Shelf/Gadgets/Clip.stl", STL);
    put("Shelf/notes.txt", "not a model");

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 2, files: 2, failed: ["Shelf/notes.txt"] });

    const [clip] = await printsNamed("Clip");
    expect(clip.category?.name).toBe("Gadgets");
    expect(clip.category?.kind).toBe("folder");
    expect((await printsNamed("Loose"))[0].categoryId).toBeNull();

    expect(fs.readdirSync(dir)).toEqual([NOT_IMPORTED_DIR]);
    expect(fs.existsSync(path.join(dir, NOT_IMPORTED_DIR, "Shelf/notes.txt"))).toBe(true);

    const notes = await request(app)
      .get("/api/notifications")
      .set({ Authorization: `Bearer ${token}` });
    expect(JSON.stringify(notes.body)).toContain("Imported 2 models from the consume folder");
  });

  it("makes a folder of model files one model, with its images as previews", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Robots/Walker/leg.stl", STL);
    put("Robots/Walker/body.stl", STL);
    put(
      "Robots/Walker/photo.jpg",
      await sharp({ create: { width: 80, height: 40, channels: 3, background: "#cc0000" } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .withExifMerge({ IFD0: { Artist: "Consume photographer" } })
        .toBuffer(),
    );
    put("Robots/Walker/readme.pdf", "pdf");

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1, files: 4, failed: [] });
    const [walker] = await printsNamed("Walker");
    expect(walker.plates.map((p) => p.filename).toSorted()).toEqual(["body.stl", "leg.stl"]);
    expect(walker.previewImages).toHaveLength(1);
    const firstPlate = walker.plates.find((plate) => plate.filename === "body.stl")!;
    for (const file of [
      previewImagePath(walker.previewImages[0].id, await printAssetHome(walker.id)),
      plateThumbPath(firstPlate.id, await plateAssetHome(firstPlate.id)),
    ]) {
      const metadata = await sharp(file).metadata();
      expect(metadata).toMatchObject({ width: 40, height: 80, orientation: 1 });
      expect(metadata.exif?.toString("latin1")).toContain("Consume photographer");
    }
    expect(walker.files.map((f) => f.filename)).toEqual(["readme.pdf"]);
    expect(walker.category?.name).toBe("Robots");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("unpacks a zip as a folder named after it", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const zip = new JSZip();
    zip.file("a.stl", STL);
    zip.file("b.stl", STL);
    put("Zipped Model.zip", await zip.generateAsync({ type: "nodebuffer" }));

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect((await printsNamed("Zipped Model"))[0].plates).toHaveLength(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("saves nothing twice when a run is cut off after its models were saved, a zip feeding several included", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("Cut A.stl", STL);
    zip.file("Cut B.stl", STL);
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    // Whole milliseconds, so the copy put back below is found as the same source.
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = () => {
      put("Cut.zip", bytes);
      fs.utimesSync(path.join(dir, "Cut.zip"), when, when);
    };
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 2, failed: [] });
    // As a stop after the models' commits but before the zip went leaves it: the next run finds both saved.
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Cut " } } })).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("saves nothing twice when a run stops part-way through removing a folder's files, but saves a file changed since", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = (rel: string, body: string) => {
      put(rel, body);
      fs.utimesSync(path.join(dir, rel), when, when);
    };
    drop("Halfway/one.stl", STL);
    drop("Halfway/two.stl", STL.replace("solid t", "solid u"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    // As a stop after the commit leaves it, with one of the folder's files not yet removed.
    drop("Halfway/two.stl", STL.replace("solid t", "solid u"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Halfway" } } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
    // The same name, size and time, but other bytes: a new file, saved.
    drop("Halfway/two.stl", STL.replace("solid t", "solid v"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
  });

  it("adds a folder's pictures to its saved model when a run stopped before it added them", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3366aa" } })
      .png()
      .toBuffer();
    const drop = (rel: string, body: string | Buffer) => {
      put(rel, body);
      fs.utimesSync(path.join(dir, rel), when, when);
    };
    drop("Pictured/part.stl", STL.replace("solid t", "solid p"));
    drop("Pictured/photo.png", photo);
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const [model] = await printsNamed("Pictured");
    await prisma.previewImage.deleteMany({ where: { printId: model.id } });
    // As a stop after the model's commit, before its picture went in, leaves it.
    drop("Pictured/photo.png", photo);
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Pictured" } } })).toBe(1);
    expect(await prisma.previewImage.count({ where: { printId: model.id } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("imports again a file whose model was deleted after a run that saved it stopped before removing it", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = () => {
      put("Deleted Since.stl", STL.replace("solid t", "solid w"));
      fs.utimesSync(path.join(dir, "Deleted Since.stl"), when, when);
    };
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 1 });
    const [first] = await printsNamed("Deleted Since");
    await request(app).delete(`/api/print/${first.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(await printsNamed("Deleted Since")).toHaveLength(1);
  });

  it("keeps a folder's second sliced file beside its first, which becomes the prepared print", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Sliced Two/part.stl", STL);
    put("Sliced Two/a.gcode", "; first\n");
    put("Sliced Two/b.gcode", "; second\n");

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const [model] = await printsNamed("Sliced Two");
    expect(model.files.map((file) => [file.filename, file.role]).toSorted()).toEqual([
      ["a.gcode", "PREPARED"],
      ["b.gcode", "SUPPORTING"],
    ]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("unpacks a zip whose paths start with ./, as macOS tar -a writes them", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("./Dotted/hull.stl", STL);
    zip.file("./Dotted/Parts/mast.stl", STL);
    put("dotted.zip", await zip.generateAsync({ type: "nodebuffer" }));

    expect(await consumeFolder(dir)).toMatchObject({ models: 2, files: 2, failed: [] });
    expect((await printsNamed("hull"))[0].category?.name).toBe("Dotted");
    expect((await printsNamed("mast"))[0].category?.name).toBe("Parts");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("picks up files dropped into a watched folder once they stop changing", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    startConsumeWatcher(dir);
    put("Dropped.stl", STL);
    for (let i = 0; i < 40 && fs.existsSync(path.join(dir, "Dropped.stl")); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(fs.existsSync(path.join(dir, "Dropped.stl"))).toBe(false);
    expect(await printsNamed("Dropped")).toHaveLength(1);
  }, 20000);

  it("leaves a file written over while it was imported for the next run, rather than remove the new bytes", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Rewritten!.stl", STL);
    const committing = pauseAt("commit:journal");
    const run = track(consumeFolder(dir));
    try {
      await committing.reachedBy(run);
      // A slicer's export over the same name, while the first bytes are being saved. A "!" in the name, as a zip's
      // entries have in their sources, doesn't make it one of the run's own copies.
      put("Rewritten!.stl", `${STL}\n`);
    } finally {
      committing.release();
    }
    expect(await run).toMatchObject({ models: 1, failed: [], kept: 1 });
    expect(fs.readFileSync(path.join(dir, "Rewritten!.stl"), "utf8")).toBe(`${STL}\n`);

    // The next run imports it as what it is now.
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Rewritten" } } })).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("counts a model saved before its create answered with an error, rather than set its file aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Answered.stl", STL);
    // The create's last read, after its commit, fails.
    const findMany = prisma.plate.findMany;
    let failed = false;
    const failing = vi.spyOn(prisma.plate, "findMany").mockImplementation(((...args: unknown[]) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      if (!failed && caller.includes("createPrint")) {
        failed = true;
        return Promise.reject(new Error("The database went away"));
      }
      return Reflect.apply(findMany, prisma.plate, args);
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
      expect(failed).toBe(true);
    } finally {
      failing.mockRestore();
    }
    expect(await printsNamed("Answered")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("keeps a zip written over while its entries were imported, and imports what it holds now next time", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zipOf = async (name: string) => {
      const zip = new JSZip();
      zip.file(name, STL);
      return zip.generateAsync({ type: "nodebuffer" });
    };
    put("Swapped.zip", await zipOf("Before.stl"));
    const committing = pauseAt("commit:journal");
    const run = track(consumeFolder(dir));
    try {
      await committing.reachedBy(run);
      put("Swapped.zip", await zipOf("Replacement.stl"));
    } finally {
      committing.release();
    }
    expect(await run).toMatchObject({ models: 1, failed: [], kept: 1 });
    expect(fs.readdirSync(dir)).toEqual(["Swapped.zip"]);

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 0 });
    expect(await printsNamed("Replacement")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("removes its own copy of a zip's entry whose save hasn't settled, keeping the zip for the next run", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("Unplaced.stl", STL);
    put("Unplaced.zip", await zip.generateAsync({ type: "nodebuffer" }));
    const staged = async () => fs.readdirSync(await bootStaging()).filter((name) => name.startsWith("consume-"));
    const before = await staged();
    // Its placing fails, so the entry's copy is still staged, and its operation reads as still running.
    faults.at("rename:journal.place", 1, "ENOSPC");
    const findUnique = prisma.modelOperation.findUnique;
    const running = vi.spyOn(prisma.modelOperation, "findUnique").mockImplementation(((...args: unknown[]) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      if (caller.includes("createOutcome")) return Promise.resolve({ status: "RUNNING", printId: null });
      return Reflect.apply(findUnique, prisma.modelOperation, args);
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [], kept: 1 });
    } finally {
      running.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(["Unplaced.zip"]);
    expect(await staged()).toEqual(before);
  });

  it("keeps a zip whose entry's save hasn't settled, rather than remove it or set it aside, and imports it next time", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("Pending.stl", STL);
    put("Pending.zip", await zip.generateAsync({ type: "nodebuffer" }));
    // The create fails, and its operation reads as still running: its outcome isn't known yet.
    const failing = disputeTransactions({ caller: "commit", outcome: "fails" });
    const findUnique = prisma.modelOperation.findUnique;
    const running = vi.spyOn(prisma.modelOperation, "findUnique").mockImplementation(((...args: unknown[]) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      if (caller.includes("createOutcome")) return Promise.resolve({ status: "RUNNING", printId: null });
      return Reflect.apply(findUnique, prisma.modelOperation, args);
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [], kept: 1 });
      expect(failing.unconsumed()).toEqual([]);
    } finally {
      failing.mockRestore();
      running.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(["Pending.zip"]);

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 0 });
    expect(await printsNamed("Pending")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("sets aside a folder whose model couldn't be created, leaving no half-made model", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Broken/a.stl", STL);
    put("Broken/b.stl", STL);
    fs.chmodSync(path.join(dir, "Broken/b.stl"), 0o000);

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 0, failed: ["Broken/a.stl", "Broken/b.stl"] });
    expect(await printsNamed("Broken")).toHaveLength(0);
    expect(fs.readdirSync(path.join(dir, NOT_IMPORTED_DIR, "Broken")).toSorted()).toEqual(["a.stl", "b.stl"]);
  });

  it("sets aside files over the import size limit", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Huge.stl", "");
    // Sparse, so it takes no real disk space.
    fs.truncateSync(path.join(dir, "Huge.stl"), IMPORT_MAX_BYTES + 1);

    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: ["Huge.stl"] });
    expect(await printsNamed("Huge")).toHaveLength(0);
  });
});

describe("createPrint", () => {
  it("removes a half-created print when a later plate fails", async () => {
    const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "plates-")), "first.stl");
    fs.writeFileSync(src, STL);
    await expect(
      createPrint(userId, { title: "Half made" }, "Half made", [
        { filename: "first.stl", copyFromPath: src },
        { filename: "second.stl", copyFromPath: `${src}.missing` },
      ]),
    ).rejects.toThrow(/ENOENT/);
    expect(await printsNamed("Half made")).toHaveLength(0);
    expect(await prisma.plate.count({ where: { print: { userId, name: "Half made" } } })).toBe(0);
    expect(fs.existsSync(src)).toBe(true);
  });
});

describe("consume settings routes", () => {
  let adminToken: string;

  beforeAll(async () => {
    const email = `consume-admin-${Date.now()}@example.com`;
    const res = await request(app).post("/api/register").send({ displayName: "Admin", email, password: "password123" });
    await prisma.user.update({ where: { id: res.body.user.id }, data: { role: "ADMIN" } });
    // Tokens carry the role from when they were issued.
    adminToken = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;
  });

  it("is admin-only", async () => {
    const res = await request(app)
      .get("/api/settings/consume")
      .set({ Authorization: `Bearer ${token}` });
    expect(res.status).toBe(403);
  });

  it("reports and saves the mode and owner", async () => {
    const admin = { Authorization: `Bearer ${adminToken}` };
    const res = await request(app).patch("/api/settings/consume").set(admin).send({ mode: "folder", user_id: userId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mode: "folder", user_id: userId, not_imported_dir: NOT_IMPORTED_DIR });
    expect(typeof res.body.available).toBe("boolean");
    expect((await request(app).get("/api/settings/consume").set(admin)).body.mode).toBe("folder");
  });

  it("rejects an unknown mode or user", async () => {
    const admin = { Authorization: `Bearer ${adminToken}` };
    expect((await request(app).patch("/api/settings/consume").set(admin).send({ mode: "zip" })).status).toBe(400);
    expect((await request(app).patch("/api/settings/consume").set(admin).send({ user_id: "nope" })).status).toBe(400);
  });
});
