import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { settleDetached, withModel } from "../../src/modelFiles/lane";
import { renamePlate } from "../../src/services/printCreation";
import { plateThumbPath, saveThumbFromFile } from "../../src/services/printService";
import { previewImagePath } from "../../src/services/previewImageService";
import { storePlateFormat } from "../../src/services/threeMfFormat";
import { checkLibraryInvariants, faults, useStorageKit } from "../harness";

// PR 11's writers in the model's lane: moves of a model's files, and its pictures, change one turn at a time, so a
// picture can't land in a folder its model has just left, and derived data read before a change is dropped.

const app = createApp();
const kit = useStorageKit(app);

const picture = () =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();

async function renamed(owner: { auth: { Authorization: string } }, printId: string, name: string) {
  return request(app).post(`/api/print/${printId}/meta`).set(owner.auth).send({ name });
}

describe("moves and pictures, one change of a model at a time", () => {
  it("holds a picture until a move of its model's files is done, then stores it in the folder the model moved to", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { gallery: 1 });
    const moving = kit.pauseAt("fileState:journal.move");
    const rename = kit.start(() => renamed(owner, model.print.id, `Moved ${kit.nonce()}`));
    await moving.reachedBy(rename);
    const queued = kit.pauseAt("lock:lane");
    const upload = kit.start(async () =>
      request(app)
        .post(`/api/print/${model.print.id}/preview-images`)
        .set(owner.auth)
        .attach("files", await picture(), "photo.png"),
    );
    await queued.reachedBy(upload);
    queued.release();
    moving.release();

    expect((await rename).status).toBe(200);
    expect((await upload).status).toBe(200);
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    expect(print.assetsPath).not.toBe(model.print.assetsPath);
    const images = await prisma.previewImage.findMany({ where: { printId: model.print.id } });
    expect(images).toHaveLength(2);
    for (const image of images) expect(fs.existsSync(previewImagePath(image.id, print.assetsPath))).toBe(true);
    await settleDetached();
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("lays a model's files out by the name saved last, whichever rename's move runs first", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["notes.txt"] });
    const first = `First ${kit.nonce()}`;
    const last = `Last ${kit.nonce()}`;
    const moving = kit.pauseAt("fileState:journal.move");
    const one = kit.start(() => renamed(owner, model.print.id, first));
    await moving.reachedBy(one);
    // Saved while the first rename's move holds the model; its own move waits for that turn.
    const queued = kit.pauseAt("lock:lane");
    const two = kit.start(() => renamed(owner, model.print.id, last));
    await queued.reachedBy(two);
    queued.release();
    moving.release();

    expect((await one).status).toBe(200);
    expect((await two).status).toBe(200);
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id }, include: { plates: true } });
    expect(print.name).toBe(last);
    for (const plate of print.plates) expect(plate.storagePath).toContain(last);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers an edit that saved with 200 when its files couldn't move, and the same edit again moves them", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const name = `Renamed ${kit.nonce()}`;
    faults.at("fileState:journal.move", 1, "EIO");
    const res = await renamed(owner, model.print.id, name);
    expect(res.status).toBe(200);
    const stuck = await prisma.plate.findFirstOrThrow({ where: { printId: model.print.id } });
    expect(stuck.storagePath).toBe(model.plates[0].storagePath);
    expect(fs.existsSync(path.join(STORAGE, stuck.storagePath))).toBe(true);

    expect((await renamed(owner, model.print.id, name)).status).toBe(200);
    const moved = await prisma.plate.findFirstOrThrow({ where: { printId: model.print.id } });
    expect(moved.storagePath).toContain(name);
    expect(fs.existsSync(path.join(STORAGE, moved.storagePath))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("drops a 3MF's format read before its file changed, rather than keep it for the new file", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const plate = model.plates[0];
    const file = path.join(STORAGE, plate.storagePath);
    // A 3MF the format reader takes: its keep is queued behind a held turn, and the file changes meanwhile.
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    zip.file("3D/3dmodel.model", '<?xml version="1.0"?><model unit="millimeter"><resources/><build/></model>');
    fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
    let release!: () => void;
    const held = withModel(plate.printId, "held", () => new Promise<void>((resolve) => (release = resolve)));
    const read = await storePlateFormat(plate.id, "Part.3mf", file);
    fs.appendFileSync(file, "changed since");
    release();
    await held;
    await settleDetached();
    expect(read).not.toBeNull();
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).format).toBeNull();
    fs.writeFileSync(file, plate.bytes);
  });

  it("chooses a model's pictures folder in the turn of a thumbnail that's the model's first picture", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const plate = model.plates[0];
    // A model from before pictures had a folder of their own.
    await prisma.print.update({ where: { id: model.print.id }, data: { assetsPath: null } });
    const source = path.join(kit.tempStorage(), `thumb-${kit.nonce()}.png`);
    fs.writeFileSync(source, await picture());
    expect(await saveThumbFromFile(plate.id, source)).toBe(true);
    const { assetsPath } = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    expect(assetsPath).not.toBeNull();
    expect(fs.existsSync(plateThumbPath(plate.id, assetsPath))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("removes a removed plate's thumbnail from the folder a rename moved it to while the removal waited", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Base.stl", "Top.stl"] });
    const going = model.plates[1];
    const source = path.join(kit.tempStorage(), `thumb-${kit.nonce()}.png`);
    fs.writeFileSync(source, await picture());
    expect(await saveThumbFromFile(going.id, source)).toBe(true);
    const before = (await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } })).assetsPath;
    const moving = kit.pauseAt("fileState:journal.move");
    const rename = kit.start(() =>
      request(app)
        .post(`/api/print/${model.print.id}/meta`)
        .set(owner.auth)
        .send({ name: `Renamed ${kit.nonce()}` }),
    );
    await moving.reachedBy(rename);
    const queued = kit.pauseAt("lock:lane", 1, { path: model.print.id });
    const removal = kit.start(() =>
      request(app).delete(`/api/print/${model.print.id}/plates/${going.id}`).set(owner.auth),
    );
    await queued.reachedBy(removal);
    queued.release();
    moving.release();

    expect((await rename).status).toBe(200);
    expect((await removal).status).toBe(200);
    const { assetsPath } = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    expect(assetsPath).not.toBe(before);
    expect(fs.existsSync(plateThumbPath(going.id, assetsPath))).toBe(false);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("moves a renamed plate's file under the model's name as it is in the rename's turn", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Base.stl", "Top.stl"] });
    // Read before the model's own rename, as a request does before it waits for the turn.
    const stale = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    const name = `Since ${kit.nonce()}`;
    expect((await renamed(owner, model.print.id, name)).status).toBe(200);
    await renamePlate(stale, model.plates[0].id, "Bottom.stl");
    const plates = await prisma.plate.findMany({ where: { printId: model.print.id } });
    for (const plate of plates) expect(plate.storagePath).toContain(name);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});
