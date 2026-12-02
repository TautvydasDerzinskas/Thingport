import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { addUploadedFiles } from "../../src/services/uploadService";
import { useStorageKit } from "../harness";

// The lane taken out (a mutation, committed): each writer runs at once, with no turn. The scenarios the lane's own
// tests pin (tests/api.test.ts, "plate add/remove/reorder/rename") must then go wrong, or those tests prove nothing.

// The write guard goes too: it would stop these writes outside a turn before they could go wrong.
vi.mock("../../src/modelFiles/writeGuard", () => ({
  writeGuard: (params: unknown, next: (params: unknown) => Promise<unknown>) => next(params),
  guardedWrite: () => null,
}));

vi.mock("../../src/modelFiles/lane", async (original) => {
  const lane = await original<typeof import("../../src/modelFiles/lane")>();
  const { prisma: db } = await import("../../src/db");
  const unguarded = <T>(printIds: readonly string[], label: string, fn: (l: never) => Promise<T>) =>
    fn({
      printIds,
      label,
      open: true,
      tx: (write: never) => db.$transaction(write),
      afterCommit: (_: string, task: () => unknown) => void Promise.resolve().then(task),
    } as never);
  return {
    ...lane,
    withModel: <T>(id: string, label: string, fn: (l: never) => Promise<T>) => unguarded([id], label, fn),
    withModels: unguarded,
  };
});

const app = createApp();
const kit = useStorageKit(app);

async function twoPlates() {
  const owner = await kit.user();
  const model = await kit.model(owner, { plates: ["Left.stl", "Right.stl"] });
  return { owner, model, a: model.plates[0], b: model.plates[1] };
}

describe("with the lane taken out", () => {
  it("reorders a model's plates in the middle of an add, which then lists three", async () => {
    const { owner, model, a, b } = await twoPlates();
    const notes = path.join(kit.tempStorage(), `notes-${kit.nonce()}.txt`);
    const plate = path.join(kit.tempStorage(), `extra-${kit.nonce()}.stl`);
    fs.writeFileSync(notes, "notes");
    fs.writeFileSync(plate, "solid extra endsolid");
    // The third look for a free path is the supporting file's, after the plate's row is in (the plate's place and its
    // fallback are the first two).
    const fileLook = kit.pauseAt("fileState:path.taken", 3);
    const add = kit.start(() =>
      addUploadedFiles(owner.id, model.print.id, [
        { path: plate, originalname: "Extra.stl", mimetype: "model/stl", size: 20 } as never,
        { path: notes, originalname: "notes.txt", mimetype: "text/plain", size: 5 } as never,
      ]),
    );
    await fileLook.reachedBy(add);
    try {
      // Nothing holds it: the reorder lists the two plates it knows while the model has three.
      const res = await request(app)
        .post(`/api/print/${model.print.id}/plates/reorder`)
        .set(owner.auth)
        .send({ plate_ids: [b.id, a.id] });
      expect(res.body.code).toBe("plate_set_changed");
    } finally {
      fileLook.release();
    }
    await add;
  });

  it("reorders a model's plates while a rename is still moving a file whose path it read", async () => {
    const { owner, model, a, b } = await twoPlates();
    const move = kit.pauseAt("fileState:journal.move");
    const rename = kit.start(() =>
      request(app)
        .post(`/api/print/${model.print.id}/plate/${a.id}/rename`)
        .set(owner.auth)
        .send({ filename: "Order.stl" }),
    );
    await move.reachedBy(rename);
    const reorder = kit.start(() =>
      request(app)
        .post(`/api/print/${model.print.id}/plates/reorder`)
        .set(owner.auth)
        .send({ plate_ids: [b.id, a.id] }),
    );
    try {
      await vi.waitFor(
        async () => expect((await prisma.plate.findUniqueOrThrow({ where: { id: a.id } })).position).toBe(1),
        { timeout: 5_000 },
      );
    } finally {
      move.release();
    }
    await Promise.allSettled([rename, reorder]);
  });
});
