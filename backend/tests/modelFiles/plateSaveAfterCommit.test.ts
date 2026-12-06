import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { addUploadedFiles } from "../../src/services/uploadService";
import { checkLibraryInvariants, useStorageKit } from "../harness";

// What a plate's save does after its row is in (its thumbnail, its 3MF format, its renders) is best-effort: a failure
// there is logged and the save stands, so a failed request never leaves a plate behind that a retry would add again.

vi.mock("../../src/services/threeMfFormat", async (original) => ({
  ...(await original<typeof import("../../src/services/threeMfFormat")>()),
  storePlateFormat: vi.fn<() => Promise<void>>(async () => {
    throw new Error("The format couldn't be read");
  }),
}));

const app = createApp();
const kit = useStorageKit(app);

describe("a plate's save after its commit", () => {
  it("keeps a plate whose format can't be read, and answers 200", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const res = await request(app)
      .post(`/api/print/${model.print.id}/plates`)
      .set(owner.auth)
      .attach("files", kit.distinctBytes(), "Sliced.3mf");
    expect(res.status).toBe(200);
    expect(await prisma.plate.count({ where: { printId: model.print.id } })).toBe(2);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps every file of an add whose plate's format can't be read", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const plate = path.join(kit.tempStorage(), `sliced-${kit.nonce()}.3mf`);
    const notes = path.join(kit.tempStorage(), `notes-${kit.nonce()}.txt`);
    fs.writeFileSync(plate, kit.distinctBytes());
    fs.writeFileSync(notes, "notes");
    const added = await addUploadedFiles(owner.id, model.print.id, [
      { path: plate, originalname: "Sliced.3mf", mimetype: "model/3mf", size: 64, kind: "plate" } as never,
      { path: notes, originalname: "notes.txt", mimetype: "text/plain", size: 5 } as never,
    ]);
    expect(added).toEqual({ plates: 1, files: 1 });
    expect(await prisma.plate.count({ where: { printId: model.print.id } })).toBe(2);
    expect(await prisma.printFile.count({ where: { printId: model.print.id } })).toBe(1);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps a sliced file sent as a supporting file as one, the prepared slot left empty", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Plate.stl"] });
    const gcode = path.join(kit.tempStorage(), `print-${kit.nonce()}.gcode`);
    fs.writeFileSync(gcode, "; estimated printing time (normal mode) = 1h\nG28\n");
    const added = await addUploadedFiles(owner.id, model.print.id, [
      { path: gcode, originalname: "print.gcode", mimetype: "text/plain", size: 1, kind: "supporting" } as never,
    ]);
    expect(added).toEqual({ plates: 0, files: 1 });
    const saved = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id } });
    expect(saved.role).toBe("SUPPORTING");
    expect((await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } })).preparedFileId).toBeNull();
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});
