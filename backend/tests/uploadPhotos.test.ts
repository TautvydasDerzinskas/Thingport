import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { OperationUnsettledError } from "../src/modelFiles/journal";
import { useStorageKit, type KitUser } from "./harness";
import { contentOf } from "./intake/files";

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
  });

  it("still makes the model when the photo can't be kept for another reason", async () => {
    const owner = await kit.user();
    keeping.fails = () => new Error("the disk is full");
    const res = await uploadWithBrokenPhoto(owner);
    expect(res.status).toBe(200);
    expect(res.body.prints[0].plates.map((plate: { filename: string }) => plate.filename)).toEqual(["Vase.stl"]);
    expect(res.body.prints[0].supporting_files).toEqual([]);
  });
});
