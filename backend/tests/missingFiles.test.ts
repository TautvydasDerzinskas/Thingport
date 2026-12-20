import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { makePrint, register, tempFile, uniqueImage, upload } from "./helpers/fileReuse";
import { modelFilesMissing, scanMissingFiles } from "../src/services/missingFilesService";
import { replaceModelPlates } from "../src/services/modelFilesReplace";
import { replaceModelFiles } from "../src/services/importService";
import { addPreviewImage } from "../src/services/previewImageService";
import { setSiteFilesLimit } from "../src/services/settingsService";
import { withModel } from "../src/modelFiles/lane";

// Finding the models whose files are gone, and the repair that deletes them. Re-importing is not covered here: it
// talks to the providers, which the import suites stand up their own servers for.

const app = createApp();
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

let dir: string;
let owner: { id: string; token: string };

async function waitForRun(token: string) {
  for (let i = 0; i < 200; i++) {
    const res = await request(app).get("/api/prints/repair/run").set(auth(token));
    if (!res.body.run?.running) return res;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the repair run did not finish");
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-missing-files-"));
  owner = await register(app, "missing-files", "Owner");
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("models whose files are gone", () => {
  it("counts only the models with no file left, and says they have nothing to fetch from", async () => {
    const broken = await makePrint(dir, owner.id, "Broken");
    const whole = await makePrint(dir, owner.id, "Whole");
    // The accident: the file goes, the row stays.
    fs.rmSync(path.join(STORAGE, broken.plate.storagePath), { force: true });

    const scan = await scanMissingFiles(owner.id);
    expect(scan.broken.map((model) => model.id)).toEqual([broken.print.id]);
    expect(scan.total).toBeGreaterThanOrEqual(2);
    // An upload has no provider to ask for its file again.
    expect(scan.broken[0].route).toBe("none");
    expect(scan.broken[0].sourceUrl).toBeNull();

    expect(await modelFilesMissing([whole.plate])).toBe(false);
    expect(await modelFilesMissing([])).toBe(false);
  });

  it("reports the count over the API, and prompts only once it's a fair share of the library", async () => {
    const res = await request(app).get("/api/prints/missing-files?refresh=1").set(auth(owner.token));
    expect(res.status).toBe(200);
    expect(res.body.broken).toBe(1);
    expect(res.body.no_source).toBe(1);
    expect(res.body.by_provider).toEqual([{ provider: null, count: 1 }]);
    // One model of two is a fair share, but one lost file is not an accident worth interrupting over.
    expect(res.body.prompt).toBe(false);
  });

  it("deletes the models with no files and leaves the rest alone", async () => {
    const before = await prisma.print.count({ where: { userId: owner.id } });
    const started = await request(app).post("/api/prints/repair").set(auth(owner.token)).send({ action: "delete" });
    expect(started.status).toBe(200);
    expect(started.body.run.action).toBe("delete");

    const finished = await waitForRun(owner.token);
    expect(finished.body.run.deleted).toBe(1);
    expect(finished.body.run.failed).toBe(0);
    expect(await prisma.print.count({ where: { userId: owner.id } })).toBe(before - 1);

    const after = await request(app).get("/api/prints/missing-files").set(auth(owner.token));
    expect(after.body.broken).toBe(0);
  });

  it("puts the plates back when a replacement fails halfway, so the model is still found", async () => {
    const model = await makePrint(dir, owner.id, "Halfway");
    // A model can lose its plate files alone: its supporting files are still there, and still its own afterwards.
    const note = await upload(dir, owner.id, model.print.id, "notes.txt", "keep me");
    fs.rmSync(path.join(STORAGE, model.plate.storagePath), { force: true });

    await expect(
      withModel(model.print.id, "repair", (lane) =>
        replaceModelPlates(lane, owner.id, model.print.id, [
          { filename: "first.stl", tempFilePath: tempFile(dir, "solid first\nendsolid\n") },
          // Nothing at this path, so the second plate throws where the first has already been stored.
          { filename: "second.stl", tempFilePath: path.join(dir, "not-here.stl") },
        ]),
      ),
    ).rejects.toThrow(/ENOENT/);

    const plates = await prisma.plate.findMany({ where: { printId: model.print.id } });
    expect(plates.map((plate) => plate.id)).toEqual([model.plate.id]);
    expect(plates[0].storagePath).toBe(model.plate.storagePath);
    expect(await prisma.printFile.findUnique({ where: { id: note.id } })).not.toBeNull();
    expect(fs.existsSync(path.join(STORAGE, note.storagePath))).toBe(true);
    // As broken as it was, rather than a model with no plates at all -- which the scan passes over, leaving it
    // beyond repair.
    const scan = await scanMissingFiles(owner.id);
    expect(scan.broken.map((broken) => broken.id)).toContain(model.print.id);
  });

  it("touches nothing when the files came back while they were being fetched", async () => {
    const model = await makePrint(dir, owner.id, "Came back");

    // The repair read the library before the download, which takes minutes: by now a Grab import of the same model,
    // or an upload, has put its files back, and taking them away for these would be the accident.
    const replaced = await replaceModelFiles(owner.id, model.print.id, {
      inputs: [{ filename: "fetched.stl", tempFilePath: tempFile(dir, "solid fetched\nendsolid\n") }],
      coverImageUrl: null,
      galleryImages: [],
      profiles: {},
    });

    expect(replaced).toBeNull();
    const plates = await prisma.plate.findMany({ where: { printId: model.print.id } });
    expect(plates.map((plate) => plate.id)).toEqual([model.plate.id]);
    expect(fs.existsSync(path.join(STORAGE, model.plate.storagePath))).toBe(true);
  });

  it("keeps the pictures the model has when the source's can't be fetched", async () => {
    const model = await makePrint(dir, owner.id, "Pictures");
    // The owner's own photograph of the printed model, which the source has no copy of.
    const photo = await addPreviewImage(model.print.id, await uniqueImage("jpeg"));
    expect(photo).not.toBeNull();
    fs.rmSync(path.join(STORAGE, model.plate.storagePath), { force: true });

    const replaced = await replaceModelFiles(owner.id, model.print.id, {
      inputs: [{ filename: "fetched.stl", tempFilePath: tempFile(dir, "solid fetched\nendsolid\n") }],
      coverImageUrl: "http://127.0.0.1:1/cover.jpg",
      galleryImages: [{ url: "http://127.0.0.1:1/one.jpg", filename: "one.jpg" }],
      profiles: {},
    });

    expect(replaced).not.toBeNull();
    // Nothing answered on either address, so the gallery is the one the owner has been looking at.
    const images = await prisma.previewImage.findMany({ where: { printId: model.print.id } });
    expect(images.map((image) => image.id)).toEqual([photo!.id]);
  });

  it("refuses an action it doesn't know, and a request with no sign-in", async () => {
    const bad = await request(app).post("/api/prints/repair").set(auth(owner.token)).send({ action: "shred" });
    expect(bad.status).toBe(400);
    const anonymous = await request(app).get("/api/prints/missing-files");
    expect(anonymous.status).toBe(401);
  });
});

describe("supporting files gone from models that still stand", () => {
  let user: { id: string; token: string };
  const gone = (row: { storagePath: string }) => fs.rmSync(path.join(STORAGE, row.storagePath), { force: true });

  beforeAll(async () => {
    user = await register(app, "missing-supporting", "Keeper");
  });

  it("counts them apart from broken models, by how each can come back, and never prompts for them", async () => {
    // From a site that lists its files: one it gave, and one its owner added.
    const listed = await makePrint(dir, user.id, "Listed");
    await prisma.print.update({
      where: { id: listed.print.id },
      data: { sourceProvider: "printables", sourceExternalId: "1000001" },
    });
    const guide = await upload(dir, user.id, listed.print.id, "guide.pdf", "%PDF-1.4 guide");
    const notes = await upload(dir, user.id, listed.print.id, "notes.txt", "mine");
    await prisma.printFile.update({ where: { id: guide.id }, data: { importedFrom: "Docs/guide.pdf" } });
    // From a zip site, which restores from the model's page only.
    const zipped = await makePrint(dir, user.id, "Zipped");
    await prisma.print.update({
      where: { id: zipped.print.id },
      data: { sourceProvider: "makerworld", sourceExternalId: "1000002" },
    });
    const readme = await upload(dir, user.id, zipped.print.id, "README.md", "# Read me");
    await prisma.printFile.update({ where: { id: readme.id }, data: { importedFrom: "README.md" } });
    // A broken model's supporting files are its repair's, not counted here.
    const broken = await makePrint(dir, user.id, "Broken");
    const brokenNote = await upload(dir, user.id, broken.print.id, "parts.txt", "parts");
    for (const row of [guide, notes, readme, broken.plate, brokenNote]) gone(row);

    const scan = await scanMissingFiles(user.id);
    expect(scan.broken.map((model) => model.id)).toEqual([broken.print.id]);
    expect(scan.supporting.toSorted((a, b) => (a.id < b.id ? -1 : 1))).toEqual(
      [
        { id: listed.print.id, provider: "printables", restorable: [guide.id], fromZip: [], lost: [notes.id] },
        { id: zipped.print.id, provider: "makerworld", restorable: [], fromZip: [readme.id], lost: [] },
      ].toSorted((a, b) => (a.id < b.id ? -1 : 1)),
    );

    const res = await request(app).get("/api/prints/missing-files?refresh=1").set(auth(user.token));
    expect(res.body.supporting).toEqual({ missing: 3, restorable: 1, from_zip: 1, lost: 1, models: 2, sites: 1 });
    expect(res.body.prompt).toBe(false);
  });

  it("removes the entries of those that can't come back, and leaves those a site can give back", async () => {
    const started = await request(app).post("/api/prints/repair").set(auth(user.token)).send({ action: "remove" });
    expect(started.status).toBe(200);
    const finished = await waitForRun(user.token);
    expect(finished.body.run).toMatchObject({ action: "remove", total: 1, repaired: 1, files: 1, failed: 0 });

    const after = await request(app).get("/api/prints/missing-files?refresh=1").set(auth(user.token));
    expect(after.body.supporting).toEqual({ missing: 2, restorable: 1, from_zip: 1, lost: 0, models: 2, sites: 1 });
    expect(await prisma.printFile.count({ where: { filename: "notes.txt", print: { userId: user.id } } })).toBe(0);
  });

  it("counts a site's file past the admin's limit as one that can't come back, as a restore wouldn't ask for it", async () => {
    await setSiteFilesLimit("off");
    try {
      const res = await request(app).get("/api/prints/missing-files?refresh=1").set(auth(user.token));
      expect(res.body.supporting).toEqual({ missing: 2, restorable: 0, from_zip: 0, lost: 2, models: 2, sites: 0 });
    } finally {
      await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
    }
  });
});
