import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app";
import { makePrint, nonce, register, tempFile } from "./helpers/fileReuse";
import { isGeneratorScript, keepGeneratorScripts } from "../src/services/printCreation";
import { prisma } from "../src/db";
import { NAME_MAX_BYTES } from "../src/files/names";

// A generator script reaches a model as a supporting file, never as a plate, and reaches it once however many
// times it is offered: a model's script comes down again with every MakerOnline profile after the first (see
// importService's addProfiles), and storing each copy would leave the model holding "box.scad", "box (1).scad"
// and on, every one of them the same bytes.

const app = createApp();
let userId: string;
let dir: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "script-keeping-"));
  userId = (await register(app, "script-keeping", "owner")).id;
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const SCRIPT = "box_width = 40;\n";

/** The supporting files the model holds, by name. */
const filesOf = async (printId: string) =>
  (await prisma.printFile.findMany({ where: { printId }, orderBy: { createdAt: "asc" } })).map((file) => file.filename);

describe("keepGeneratorScripts", () => {
  it("keeps a script beside the model as a supporting file", async () => {
    const { print } = await makePrint(dir, userId, "Kept");

    await keepGeneratorScripts(userId, print.id, [{ filename: "box.scad", tempFilePath: tempFile(dir, SCRIPT) }]);

    expect(await filesOf(print.id)).toEqual(["box.scad"]);
    // The model's plate is untouched: a script is never one.
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(1);
  });

  it("skips a script the model already has under that name", async () => {
    const { print } = await makePrint(dir, userId, "Twice");
    const script = () => ({ filename: "box.scad", tempFilePath: tempFile(dir, SCRIPT) });

    await keepGeneratorScripts(userId, print.id, [script()]);
    await keepGeneratorScripts(userId, print.id, [script()]);

    expect(await filesOf(print.id)).toEqual(["box.scad"]);
  });

  it("stores the first of several copies offered at once", async () => {
    const { print } = await makePrint(dir, userId, "Together");

    await keepGeneratorScripts(userId, print.id, [
      { filename: "box.scad", tempFilePath: tempFile(dir, SCRIPT) },
      { filename: "box.scad", tempFilePath: tempFile(dir, SCRIPT) },
      { filename: "lid.scad", tempFilePath: tempFile(dir, "lid = 1;\n") },
    ]);

    expect(await filesOf(print.id)).toEqual(["box.scad", "lid.scad"]);
  });

  it("compares names as they will be stored, not as they arrived", async () => {
    const { print } = await makePrint(dir, userId, "Sanitized");
    await keepGeneratorScripts(userId, print.id, [{ filename: "box.scad", tempFilePath: tempFile(dir, SCRIPT) }]);
    // A zip entry's padded name is stored trimmed, so it is the trimmed name a second copy collides with.
    await keepGeneratorScripts(userId, print.id, [{ filename: "  box.scad  ", tempFilePath: tempFile(dir, SCRIPT) }]);

    expect(await filesOf(print.id)).toEqual(["box.scad"]);
  });

  it("keeps a script numbered beside a plate of its name, and only once however often it comes", async () => {
    const { print } = await makePrint(dir, userId, "Legacy");
    // A plate named as the script, as a padded name could make before names were read as stored.
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    await prisma.plate.update({ where: { id: plate.id }, data: { filename: "part.scad" } });
    const script = () => ({ filename: "part.scad", tempFilePath: tempFile(dir, SCRIPT) });

    await keepGeneratorScripts(userId, print.id, [script()]);
    await keepGeneratorScripts(userId, print.id, [script()]);
    expect(await filesOf(print.id)).toEqual(["part (2).scad"]);
    // Another version of it isn't a repeat: it's kept too.
    await keepGeneratorScripts(userId, print.id, [{ filename: "part.scad", tempFilePath: tempFile(dir, "w = 2;\n") }]);

    expect(await filesOf(print.id)).toEqual(["part (2).scad", "part (3).scad"]);
  });

  it("knows a repeat by its numbered copy when numbering cut its name to fit", async () => {
    const { print } = await makePrint(dir, userId, "Long");
    const name = `${"a".repeat(235)}.scad`;
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    await prisma.plate.update({ where: { id: plate.id }, data: { filename: name } });
    const script = () => ({ filename: name, tempFilePath: tempFile(dir, SCRIPT) });

    await keepGeneratorScripts(userId, print.id, [script()]);
    await keepGeneratorScripts(userId, print.id, [script()]);

    const kept = await filesOf(print.id);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^a+ \(2\)\.scad$/);
    expect(Buffer.byteLength(kept[0])).toBeLessThanOrEqual(NAME_MAX_BYTES);
  });

  it("knows a repeat beside a plate of its name by its bytes as stored, line endings and all", async () => {
    const { print } = await makePrint(dir, userId, "Endings");
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    await prisma.plate.update({ where: { id: plate.id }, data: { filename: "part.scad" } });
    const script = () => ({ filename: "part.scad", tempFilePath: tempFile(dir, "width = 40;\r\n") });

    await keepGeneratorScripts(userId, print.id, [script()]);
    await keepGeneratorScripts(userId, print.id, [script()]);

    expect(await filesOf(print.id)).toEqual(["part (2).scad"]);
  });

  it("keeps a script beside a plate of its name though one with its bytes is kept in another folder", async () => {
    const { print } = await makePrint(dir, userId, "Folders");
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    await prisma.plate.update({ where: { id: plate.id }, data: { filename: "part.scad", folder: "parts" } });
    const script = (folder: string) => ({ filename: "part.scad", folder, tempFilePath: tempFile(dir, SCRIPT) });

    await keepGeneratorScripts(userId, print.id, [script("examples")]);
    await keepGeneratorScripts(userId, print.id, [script("parts")]);

    const kept = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { createdAt: "asc" } });
    expect(kept.map((file) => [file.folder, file.filename])).toEqual([
      ["examples", "part.scad"],
      ["parts", "part (2).scad"],
    ]);
  });

  it("keeps a script beside a plate of its name though another script in its folder has its bytes", async () => {
    const { print } = await makePrint(dir, userId, "Example");
    const [plate] = await prisma.plate.findMany({ where: { printId: print.id } });
    await prisma.plate.update({ where: { id: plate.id }, data: { filename: "part.scad" } });
    const script = (filename: string) => ({ filename, tempFilePath: tempFile(dir, SCRIPT) });

    await keepGeneratorScripts(userId, print.id, [script("example.scad")]);
    await keepGeneratorScripts(userId, print.id, [script("part.scad")]);

    expect((await filesOf(print.id)).toSorted()).toEqual(["example.scad", "part (2).scad"]);
  });

  it("tells a script by the name it's stored under, so a padded one is never taken for a plate", () => {
    expect(isGeneratorScript("part.scad ")).toBe(true);
    expect(isGeneratorScript(" part.SCAD")).toBe(true);
    expect(isGeneratorScript("part.stl ")).toBe(false);
  });

  it("leaves the model made when a script won't store", async () => {
    const { print } = await makePrint(dir, userId, "Missing");

    // Nothing to read: the script is lost, but the model and its plates are what the user asked for.
    await expect(
      keepGeneratorScripts(userId, print.id, [
        { filename: "box.scad", tempFilePath: path.join(dir, `absent-${nonce()}`) },
      ]),
    ).resolves.toBeUndefined();

    expect(await filesOf(print.id)).toEqual([]);
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(1);
  });

  it("asks nothing of the database when there are no scripts", async () => {
    const { print } = await makePrint(dir, userId, "None");

    await keepGeneratorScripts(userId, print.id, []);

    expect(await filesOf(print.id)).toEqual([]);
  });
});
