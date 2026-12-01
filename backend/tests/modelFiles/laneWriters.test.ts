import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { settleDetached } from "../../src/modelFiles/lane";
import { syncLicenseFile } from "../../src/services/licenseFile";
import { getPreviewMode, setPreviewMode } from "../../src/services/settingsService";
import { addUploadedFiles } from "../../src/services/uploadService";
import { checkLibraryInvariants, useStorageKit } from "../harness";

// The writers PR 9 put in the model's lane: a model's plates, supporting files, prepared print and LICENSE.txt change
// one turn at a time, and an add that fails takes back what it added before anything else of the model runs.

const app = createApp();
const kit = useStorageKit(app);

/** A temp file holding `bytes`, as an upload leaves one. */
function tempFile(name: string, bytes: Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lane-writers-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return file;
}

describe("a model's files, one change at a time", () => {
  it("holds a supporting file's delete and a licence sync until a save of the model's files is done", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["old-notes.txt"], license: "CC-BY-4.0" });
    const old = model.files.find((file) => file.role === "SUPPORTING")!;

    const saving = kit.pauseAt("fileState:path.taken");
    const save = kit.start(() =>
      request(app)
        .post(`/api/print/${model.print.id}/files`)
        .set(owner.auth)
        .attach("file", kit.distinctBytes(), "new-notes.txt"),
    );
    await saving.reachedBy(save);
    const queued = kit.pauseAt("lock:lane", 2);
    const removal = kit.start(() =>
      request(app).delete(`/api/print/${model.print.id}/files/${old.id}`).set(owner.auth),
    );
    const sync = kit.start(() => syncLicenseFile(model.print.id));
    await queued.reachedBy(sync);
    queued.release();
    // Both wait for the save's turn: nothing of them ran yet.
    expect(await prisma.printFile.findUnique({ where: { id: old.id } })).not.toBeNull();
    saving.release();

    expect((await save).status).toBe(200);
    expect((await removal).status).toBe(200);
    await sync;
    const names = (await prisma.printFile.findMany({ where: { printId: model.print.id } })).map((f) => f.filename);
    expect(names.toSorted()).toEqual(["LICENSE.txt", "new-notes.txt"]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes back every file of an add that fails before another change of the model runs", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Base.stl", "Top.stl"] });
    const plate = tempFile("Extra.stl", Buffer.from("solid extra endsolid"));
    const placing = kit.pauseAt("fileState:path.taken");
    const add = kit.start(() =>
      addUploadedFiles(owner.id, model.print.id, [
        { path: plate, originalname: "Extra.stl", mimetype: "model/stl", size: 20 } as never,
        // Gone before it's read: the add fails on it, after the plate is in.
        {
          path: path.join(os.tmpdir(), `lane-missing-${kit.nonce()}.txt`),
          originalname: "notes.txt",
          mimetype: "text/plain",
          size: 1,
        } as never,
      ]),
    );
    await placing.reachedBy(add);
    const queued = kit.pauseAt("lock:lane");
    const reorder = kit.start(() =>
      request(app)
        .post(`/api/print/${model.print.id}/plates/reorder`)
        .set(owner.auth)
        .send({ plate_ids: [model.plates[1].id, model.plates[0].id] }),
    );
    await queued.reachedBy(reorder);
    queued.release();
    placing.release();

    await expect(add).rejects.toThrow(/ENOENT/);
    // The reorder ran after the add's rollback: it lists exactly the plates the model had.
    expect((await reorder).status).toBe(200);
    const plates = await prisma.plate.findMany({ where: { printId: model.print.id }, orderBy: { position: "asc" } });
    expect(plates.map((p) => p.filename)).toEqual(["Top.stl", "Base.stl"]);
    expect(await prisma.printFile.count({ where: { printId: model.print.id } })).toBe(0);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("adds plates asked for at once one after the other, with positions 0 to n-1", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const post = (name: string) =>
      kit.start(() =>
        request(app)
          .post(`/api/print/${model.print.id}/plates`)
          .set(owner.auth)
          .attach("files", kit.distinctBytes(), name),
      );
    const results = await Promise.all(["a.stl", "b.stl", "c.stl", "d.stl"].map(post));
    expect(results.map((res) => res.status)).toEqual([200, 200, 200, 200]);
    const plates = await prisma.plate.findMany({ where: { printId: model.print.id }, orderBy: { position: "asc" } });
    expect(plates.map((p) => p.position)).toEqual([0, 1, 2, 3, 4]);
    await settleDetached();
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("starts a new model's renders once its turn has ended, never inside it", async () => {
    const owner = await kit.user();
    const mode = await getPreviewMode();
    const errors = vi.spyOn(console, "error");
    try {
      await setPreviewMode("automatic");
      const res = await request(app)
        .post("/api/upload")
        .set(owner.auth)
        .attach("files", kit.distinctBytes(), "Rendered.stl");
      expect(res.status).toBe(200);
      await settleDetached();
      // A worker started inside a turn throws under tests (Lane 4), and the render logs that it failed.
      const inside = errors.mock.calls.flat().filter((arg) => String(arg).includes("inside the"));
      expect(inside).toEqual([]);
    } finally {
      errors.mockRestore();
      await setPreviewMode(mode);
    }
  });
});
