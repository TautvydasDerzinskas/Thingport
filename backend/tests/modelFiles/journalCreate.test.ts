import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { reconcileAtBoot } from "../../src/modelFiles/journal";
import { removeModel } from "../../src/modelFiles/removeModel";
import { createPrint, type NewModelFile, type NewPlateInput } from "../../src/services/printCreation";
import { copyPrintToLibrary } from "../../src/services/modelCopyService";
import { saveFileFromTemp } from "../../src/services/printFileService";
import { createUploadedModel } from "../../src/services/uploadService";
import { checkLibraryInvariants, faults, pauseAt, useStorageKit } from "../harness";
import { uniqueImage } from "../helpers/fileReuse";
import { disputeTransactions } from "../helpers/transactions";

// A new model is stored whole or not at all (Journal 1): one operation places its files and one commit writes its row,
// plates and files, so no model is listed before its files are in and a crash or an error leaves none half made.

// Every model readable to a copier, as one in a public collection is: copies here are about files, not sharing.
vi.mock("../../src/services/socialService", async (original) => ({
  ...(await original<typeof import("../../src/services/socialService")>()),
  readablePrintWhere: async () => ({}),
}));

const app = createApp();
const kit = useStorageKit(app);

const at = (relative: string) => path.join(STORAGE, relative);
const SOLID = "solid part\nendsolid part\n";

function temp(name: string, body: string | Buffer = kit.distinctBytes()): string {
  const file = path.join(kit.tempStorage(), `${kit.nonce()}-${name}`);
  fs.writeFileSync(file, body);
  return file;
}

const plates = (...names: string[]): NewPlateInput[] =>
  names.map((filename) => ({ filename, tempFilePath: temp(filename, `${SOLID}${kit.nonce()}`) }));

const files = (...names: string[]): NewModelFile[] =>
  names.map((filename) => ({ tempFilePath: temp(filename), filename }));

const modelsNamed = (userId: string, title: string) =>
  prisma.print.findMany({ where: { userId, title }, include: { plates: true, files: true } });

describe("a new model", () => {
  it("is stored whole in one operation: its row, plates and files, with the first sliced file its prepared print", async () => {
    const owner = await kit.user();
    const title = `Whole ${kit.nonce()}`;
    const { print, plates: made } = await createPrint(owner.id, { title }, title, plates("Left.stl", "Right.stl"), {
      files: files("notes.pdf", "first.gcode", "second.gcode"),
    });

    expect(made.map((plate) => plate.filename)).toEqual(["Left.stl", "Right.stl"]);
    expect(made.every((plate) => fs.existsSync(at(plate.storagePath)))).toBe(true);
    const kept = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { filename: "asc" } });
    expect(kept.map((file) => [file.filename, file.role])).toEqual([
      ["first.gcode", "PREPARED"],
      ["notes.pdf", "SUPPORTING"],
      ["second.gcode", "SUPPORTING"],
    ]);
    expect(print.preparedFileId).toBe(kept[0].id);
    expect(kept.every((file) => fs.existsSync(at(file.storagePath)))).toBe(true);
    expect(print.assetsPath).not.toBeNull();
    expect(await prisma.modelOperation.count({ where: { printId: print.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("gives the prepared slot to the file given the role, over a sliced one without it before", async () => {
    const owner = await kit.user();
    const title = `Chosen ${kit.nonce()}`;
    const [auto, chosen] = files("auto.gcode", "chosen.gcode");
    const { print } = await createPrint(owner.id, { title }, title, plates("Part.stl"), {
      files: [auto, { ...chosen, role: "PREPARED" }],
    });
    const kept = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { filename: "asc" } });
    expect(kept.map((file) => [file.filename, file.role])).toEqual([
      ["auto.gcode", "SUPPORTING"],
      ["chosen.gcode", "PREPARED"],
    ]);
    expect(print.preparedFileId).toBe(kept[1].id);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("numbers the second of two files of one name, rather than refuse the create", async () => {
    const owner = await kit.user();
    const title = `Two notes ${kit.nonce()}`;
    const { print } = await createPrint(owner.id, { title }, title, plates("Part.stl"), {
      files: files("notes.pdf", "notes.pdf"),
    });
    const kept = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { storagePath: "asc" } });
    expect(kept.map((file) => path.basename(file.storagePath))).toEqual(["notes (2).pdf", "notes.pdf"]);
    expect(kept.every((file) => fs.existsSync(at(file.storagePath)))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("lists no model while its files go in, and leaves none when its commit rolls back", async () => {
    const owner = await kit.user();
    const title = `Rolled back ${kit.nonce()}`;
    const inputs = plates("Part.stl");
    const committing = pauseAt("commit:journal");
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    const creating = kit.start(() => createPrint(owner.id, { title }, title, inputs, { files: files("notes.txt") }));
    try {
      await committing.reachedBy(creating);
      expect(await modelsNamed(owner.id, title)).toEqual([]);
      committing.release();
      await expect(creating).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    expect(await modelsNamed(owner.id, title)).toEqual([]);
    expect(fs.existsSync(inputs[0].tempFilePath!)).toBe(false);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers with the model when its commit went through but the answer was lost", async () => {
    const owner = await kit.user();
    const title = `Lost answer ${kit.nonce()}`;
    const lost = disputeTransactions({ caller: "commit", outcome: "commit unanswered" });
    let made: Awaited<ReturnType<typeof createPrint>>;
    try {
      made = await createPrint(owner.id, { title }, title, plates("Part.stl"));
    } finally {
      lost.mockRestore();
    }
    const [stored] = await modelsNamed(owner.id, title);
    expect(stored.id).toBe(made.print.id);
    expect(made.plates.map((plate) => plate.id)).toEqual(stored.plates.map((plate) => plate.id));
    expect(fs.existsSync(at(stored.plates[0].storagePath))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes back a create cut off before its commit at the next start, leaving no model", async () => {
    const owner = await kit.user();
    const title = `Cut off ${kit.nonce()}`;
    const committing = pauseAt("commit:journal");
    const creating = kit.start(() => createPrint(owner.id, { title }, title, plates("Part.stl", "Other.stl")));
    await committing.reachedBy(creating);
    const [op] = await prisma.modelOperation.findMany({
      where: { userId: owner.id, kind: "create", status: "RUNNING" },
    });
    const placed = (op.entries as { t: string; candidates?: string[] }[])
      .flatMap((entry) => entry.candidates?.slice(0, 1) ?? [])
      .filter((file) => fs.existsSync(file));
    expect(placed).toHaveLength(2);
    // As the next start finds it: another boot's, still running.
    await prisma.modelOperation.update({ where: { id: op.id }, data: { bootId: "crashed" } });
    expect(await reconcileAtBoot({ bootIds: ["crashed"] })).toMatchObject({ aborted: 1, unknown: 0 });
    committing.release();
    await expect(creating).rejects.toThrow("settled before it could commit");

    expect(placed.some((file) => fs.existsSync(file))).toBe(false);
    expect(await modelsNamed(owner.id, title)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers a repeat of its key with the model the first made, and makes it again once that was deleted", async () => {
    const owner = await kit.user();
    const title = `Keyed ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    const first = await createPrint(owner.id, { title }, title, plates("Part.stl"), { clientKey });
    const again = plates("Part.stl");
    const second = await createPrint(owner.id, { title }, title, again, { clientKey });

    expect(second.print.id).toBe(first.print.id);
    expect(await modelsNamed(owner.id, title)).toHaveLength(1);
    expect(fs.existsSync(again[0].tempFilePath!)).toBe(false);

    expect((await request(app).delete(`/api/print/${first.print.id}`).set(owner.auth)).status).toBe(200);
    expect(await prisma.print.count({ where: { id: first.print.id } })).toBe(0);
    const third = await createPrint(owner.id, { title }, title, plates("Part.stl"), { clientKey });
    expect(third.print.id).toBe(first.print.id);
    expect(await modelsNamed(owner.id, title)).toHaveLength(1);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("adds each of a keyed upload's photos once, when its create is asked again after it went through", async () => {
    const owner = await kit.user();
    const title = `Keyed photos ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    const part = `${SOLID}${kit.nonce()}`;
    const [front, back] = [await uniqueImage(), await uniqueImage()];
    const upload = (...photos: Buffer[]) => [
      { path: temp("Part.stl", part), originalname: "Part.stl", mimetype: "model/stl" },
      ...photos.map((bytes, n) => ({
        path: temp(`photo-${n}.png`, bytes),
        originalname: `photo-${n}.png`,
        mimetype: "image/png",
      })),
    ];
    // The first go stopped after its first photo; the repeat brings both.
    const first = await createUploadedModel(owner.id, { title }, upload(front), { clientKey });
    const again = await createUploadedModel(owner.id, { title }, upload(front, back), { clientKey });

    expect(again.id).toBe(first.id);
    expect(await prisma.previewImage.count({ where: { printId: first.id, generated: false } })).toBe(2);
    // Neither kept beside it as a file instead.
    expect(await prisma.printFile.count({ where: { printId: first.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("leaves a photo the first go kept as a file out of the gallery when the create is asked again", async () => {
    const owner = await kit.user();
    const title = `Kept photo ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    const part = `${SOLID}${kit.nonce()}`;
    const photo = await uniqueImage();
    const stl = () => ({ path: temp("Part.stl", part), originalname: "Part.stl", mimetype: "model/stl" });
    // The first go made the model and, its gallery failing, kept the photo as a file under the photo's own key.
    const first = await createUploadedModel(owner.id, { title }, [stl()], { clientKey });
    await saveFileFromTemp(owner.id, first.id, temp("photo.png", photo), "photo.png", "image/png", {
      clientKey: `${clientKey}:photo-file:0`,
    });
    const again = await createUploadedModel(
      owner.id,
      { title },
      [stl(), { path: temp("photo.png", photo), originalname: "photo.png", mimetype: "image/png" }],
      { clientKey },
    );

    expect(again.id).toBe(first.id);
    expect(await prisma.previewImage.count({ where: { printId: first.id, generated: false } })).toBe(0);
    expect((await prisma.printFile.findMany({ where: { printId: first.id } })).map((file) => file.filename)).toEqual([
      "photo.png",
    ]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("records a keyed upload once, on a repeat when the first go made the model but failed before recording it", async () => {
    const owner = await kit.user();
    const title = `Recorded ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    const part = `${SOLID}${kit.nonce()}`;
    const stl = () => [{ path: temp("Part.stl", part), originalname: "Part.stl", mimetype: "model/stl" }];
    // The first go's model committed; nothing recorded the upload.
    const first = await createPrint(owner.id, { title }, title, plates("Part.stl"), { clientKey });
    await createUploadedModel(owner.id, { title }, stl(), { clientKey });
    await createUploadedModel(owner.id, { title }, stl(), { clientKey });

    const where = { userId: owner.id };
    expect(await prisma.activity.count({ where: { ...where, kind: "upload", printId: first.print.id } })).toBe(1);
    expect(await prisma.log.count({ where: { ...where, action: "model_uploaded", targetId: first.print.id } })).toBe(1);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("adds the photo to a model its key makes again once the first was deleted, though that one kept it as a file", async () => {
    const owner = await kit.user();
    const title = `Remade photo ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    const part = `${SOLID}${kit.nonce()}`;
    const photo = await uniqueImage();
    const stl = () => ({ path: temp("Part.stl", part), originalname: "Part.stl", mimetype: "model/stl" });
    const upload = () => [stl(), { path: temp("photo.png", photo), originalname: "photo.png", mimetype: "image/png" }];
    // The first model kept its photo as a file, under the photo's own key, and was deleted.
    const first = await createUploadedModel(owner.id, { title }, [stl()], { clientKey });
    await saveFileFromTemp(owner.id, first.id, temp("photo.png", photo), "photo.png", "image/png", {
      clientKey: `${clientKey}:photo-file:0`,
    });
    expect((await request(app).delete(`/api/print/${first.id}`).set(owner.auth)).status).toBe(200);

    const remade = await createUploadedModel(owner.id, { title }, upload(), { clientKey });
    const again = await createUploadedModel(owner.id, { title }, upload(), { clientKey });

    expect([remade.id, again.id]).toEqual([first.id, first.id]);
    expect(await prisma.previewImage.count({ where: { printId: first.id, generated: false } })).toBe(1);
    expect(await prisma.printFile.count({ where: { printId: first.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("runs again under its key after an attempt that failed placing its files", async () => {
    const owner = await kit.user();
    const title = `Retried ${kit.nonce()}`;
    const clientKey = `test:${kit.nonce()}`;
    faults.at("rename:journal.place", 1, "ENOSPC");
    await expect(createPrint(owner.id, { title }, title, plates("Part.stl"), { clientKey })).rejects.toThrow("ENOSPC");
    expect(await modelsNamed(owner.id, title)).toEqual([]);

    const { print } = await createPrint(owner.id, { title }, title, plates("Part.stl"), { clientKey });
    const [stored] = await modelsNamed(owner.id, title);
    expect(stored.id).toBe(print.id);
    expect(fs.existsSync(at(stored.plates[0].storagePath))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("is named apart from a model saved meanwhile under its name, and its files follow that name", async () => {
    const owner = await kit.user();
    const title = `Same name ${kit.nonce()}`;
    const committing = pauseAt("commit:journal");
    const creating = kit.start(() => createPrint(owner.id, {}, title, plates("Part.stl")));
    await committing.reachedBy(creating);
    const meanwhile = await createPrint(owner.id, {}, title, plates("Part.stl"));
    committing.release();
    const { print } = await creating;

    expect(meanwhile.print.name).toBe(title);
    expect(print.name).toBe(`${title} (2)`);
    // The create answers once its files have followed the name.
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    expect(plate.storagePath.split(/[\\/]/)).toContain(print.name);
    expect(fs.existsSync(at(plate.storagePath))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("numbers a kept file named as a plate, as a copy of a model with a sliced copy of its plate brings", async () => {
    const owner = await kit.user();
    const title = `Same name ${kit.nonce()}`;
    const made = await createPrint(owner.id, { title }, title, plates("Part.stl"), { files: files("Part.stl") });

    // Named apart from the plate, as one added later would be, and placed by that name.
    const [file] = await prisma.printFile.findMany({ where: { printId: made.print.id } });
    expect(file.filename).toBe("Part (2).stl");
    expect(path.basename(file.storagePath)).toBe("Part (2).stl");
    expect(file.storagePath).not.toBe(made.plates[0].storagePath);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("copies a model whole, its files keeping their roles, or leaves no copy when its commit rolls back", async () => {
    const owner = await kit.user();
    const copier = await kit.user();
    const model = await kit.model(owner, { supporting: ["notes.txt"], prepared: "ready.gcode" });
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(copyPrintToLibrary(copier.id, model.print.id)).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    expect(await prisma.print.count({ where: { userId: copier.id } })).toBe(0);

    // Its files go in with its plates: none is listed while the last of them is placed.
    const placing = pauseAt("rename:journal.place", 3);
    const copying = kit.start(() => copyPrintToLibrary(copier.id, model.print.id));
    await placing.reachedBy(copying);
    expect(await prisma.print.count({ where: { userId: copier.id } })).toBe(0);
    placing.release();
    const { print } = await copying;
    const kept = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { filename: "asc" } });
    expect(kept.filter((file) => file.role !== "LICENSE").map((file) => [file.filename, file.role])).toEqual([
      ["notes.txt", "SUPPORTING"],
      ["ready.gcode", "PREPARED"],
    ]);
    expect(print.preparedFileId).toBe(kept.find((file) => file.role === "PREPARED")!.id);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("stores two thousand files in one create, within its time", async () => {
    const owner = await kit.user();
    const title = `Many ${kit.nonce()}`;
    const many = Array.from({ length: 2000 }, (_, n) => `part-${n}.stl`);
    const started = Date.now();
    const { print, plates: made } = await createPrint(owner.id, { title }, title, plates(...many));
    try {
      expect(made).toHaveLength(2000);
      expect(Date.now() - started).toBeLessThan(120_000);
      expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(2000);
      expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
    } finally {
      // Gone again: the files after this one share the database, and a storage move there would lay it all out.
      await removeModel(print.id);
    }
  }, 180_000);
});
