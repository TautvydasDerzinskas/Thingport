import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { OperationUnsettledError } from "../src/modelFiles/journal";
import { withModel } from "../src/modelFiles/lane";
import { extractZipEntriesToPrints } from "../src/services/zipService";
import { checkLibraryInvariants, faults, useStorageKit, type KitUser } from "./harness";
import { contentOf, zipOf } from "./intake/files";

// A photo uploaded beside model files that the gallery can't show is kept beside the model as a file instead (intake
// shape 10c). That save comes after the model is made, so it can't undo the model, and its outcome can go unread.

const keeping = vi.hoisted(() => ({ fails: null as null | (() => Error) }));
vi.mock("../src/services/printFileService", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/printFileService")>();
  return {
    ...original,
    saveFileFromTemp: (...args: Parameters<typeof original.saveFileFromTemp>) =>
      keeping.fails ? Promise.reject(keeping.fails()) : original.saveFileFromTemp(...args),
  };
});

const app = createApp();
const kit = useStorageKit(app);

afterEach(() => {
  keeping.fails = null;
});

/** The owner's library once the model's next turn has settled whatever was left unread: rows, files and operations agree. */
async function settledLibraryOf(owner: KitUser) {
  for (const print of await prisma.print.findMany({ where: { userId: owner.id }, select: { id: true } })) {
    await withModel(print.id, "look", async () => undefined);
  }
  return checkLibraryInvariants({ userIds: [owner.id] });
}

async function uploadWithBrokenPhoto(owner: KitUser) {
  const seed = kit.nonce();
  return request(app)
    .post("/api/upload")
    .set({ Authorization: `Bearer ${owner.token}` })
    .field("mode", "multiplate")
    .attach("files", await contentOf("Vase.stl", seed), "Vase.stl")
    .attach("files", await contentOf("broken.png", seed), "broken.png");
}

describe("a photo the gallery can't show, in an upload", () => {
  it("answers an upload whose photo's save went unread as still settling, keeping the model it made", async () => {
    const owner = await kit.user();
    keeping.fails = () => new OperationUnsettledError();
    const res = await uploadWithBrokenPhoto(owner);
    expect([res.status, res.body.code]).toEqual([503, "still_settling"]);
    expect(await prisma.print.count({ where: { userId: owner.id } })).toBe(1);
    expect(await settledLibraryOf(owner)).toEqual([]);
  });

  it("answers still settling when the photo's file couldn't be taken back after its placement failed", async () => {
    const owner = await kit.user();
    // The real save: the photo is renamed into place, journalling where it went fails, and so does taking it back.
    const write = prisma.modelOperation.update.bind(prisma.modelOperation);
    let refused = false;
    const spy = vi.spyOn(prisma.modelOperation, "update").mockImplementation(((args: {
      data: { entries?: { t: string; path?: string }[] };
    }) => {
      const last = args.data.entries?.at(-1);
      if (!refused && last?.t === "placed" && last.path?.endsWith("broken.png")) {
        refused = true;
        return Promise.reject(new Error("the database went away"));
      }
      return write(args as never);
    }) as never);
    faults.at("remove:journal.undo", 1, "EIO");
    try {
      const res = await uploadWithBrokenPhoto(owner);
      expect(refused).toBe(true);
      expect([res.status, res.body.code]).toEqual([503, "still_settling"]);
      expect(await prisma.print.count({ where: { userId: owner.id } })).toBe(1);
    } finally {
      spy.mockRestore();
    }
    // The undo failed once: the model's next turn takes the photo's file back, and nothing is left over.
    expect(await settledLibraryOf(owner)).toEqual([]);
  });

  it("still makes the model when the photo can't be kept for another reason", async () => {
    const owner = await kit.user();
    keeping.fails = () => new Error("the disk is full");
    const res = await uploadWithBrokenPhoto(owner);
    expect(res.status).toBe(200);
    expect(res.body.prints[0].plates.map((plate: { filename: string }) => plate.filename)).toEqual(["Vase.stl"]);
    expect(res.body.prints[0].supporting_files).toEqual([]);
    expect(await settledLibraryOf(owner)).toEqual([]);
  });

  it("leaves a zip's model whose photo's save went unread to the job's retry, not reported failed", async () => {
    const owner = await kit.user();
    const zipPath = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "thingport-test-")), "Vase.zip");
    await fs.writeFile(zipPath, await zipOf({ "Vase.stl": null, "broken.png": null }, kit.nonce()));
    keeping.fails = () => new OperationUnsettledError();
    await expect(
      extractZipEntriesToPrints(owner.id, zipPath, ["Vase.stl", "broken.png"], { mode: "one", jobId: kit.nonce() }),
    ).rejects.toBeInstanceOf(OperationUnsettledError);
    expect(await prisma.print.count({ where: { userId: owner.id } })).toBe(1);
    expect(await settledLibraryOf(owner)).toEqual([]);
  });
});
