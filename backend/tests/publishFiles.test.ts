import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { withModel } from "../src/modelFiles/lane";
import { previewImagePath } from "../src/services/previewImageService";
import { resolvePlateFilePath } from "../src/services/printCreation";
import { managedPrintFilePath } from "../src/services/printFileService";
import { managedPlatePath } from "../src/services/printService";
import {
  type FileToPublish,
  copyToPublish,
  findToPublish,
  readToPublish,
  withFileToPublish,
} from "../src/services/publish/files";
import { PublishFailure } from "../src/services/publish/types";
import { faults, hits } from "./harness/lifecycle";
import { moveModel } from "./helpers/publishMove";

// What a publish reads of a model, found as it's about to be read: where its row says now, through the file door for
// a plate's or a supporting file's file (Fs 1), so a file moved since the run began is read where it is now, one that's
// gone stops the publish, and a disk that can't answer isn't read as one that's gone.

const app = createApp();
const stamp = Date.now();
let token = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** A model with a plate, a supporting file and a picture, each as a publish names it. */
async function model(): Promise<{
  printId: string;
  plate: FileToPublish;
  file: FileToPublish;
  picture: FileToPublish;
}> {
  const made = await request(app)
    .post("/api/upload")
    .set(auth())
    .attach("files", Buffer.from("solid coin\nendsolid coin"), `coin-${stamp}-${Math.random()}.stl`);
  expect(made.status).toBe(200);
  const printId: string = made.body.prints[0].id;
  const notes = await request(app)
    .post(`/api/print/${printId}/files`)
    .set(auth())
    .attach("file", Buffer.from("Print it flat."), "notes.txt");
  expect(notes.status).toBe(200);
  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();
  const pictured = await request(app)
    .post(`/api/print/${printId}/preview-images`)
    .set(auth())
    .attach("files", png, "photo.png");
  expect(pictured.status).toBe(200);
  const plate = await prisma.plate.findFirstOrThrow({ where: { printId } });
  const file = await prisma.printFile.findFirstOrThrow({ where: { printId, filename: "notes.txt" } });
  const picture = await prisma.previewImage.findFirstOrThrow({ where: { printId } });
  return {
    printId,
    plate: { printId, kind: "plate", id: plate.id },
    file: { printId, kind: "file", id: file.id },
    picture: { printId, kind: "picture", id: picture.id },
  };
}

const failure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (err: unknown) => (err instanceof PublishFailure ? { code: err.code, retry: err.retry } : err),
  );

describe("a model's files as a publish reads them", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Publish files", email: `pubfiles-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: `pubfiles-${stamp}@example.com` } }).catch(() => undefined);
  });

  it("reads each where it is now, once the model's files moved", async () => {
    const { printId, plate, file, picture } = await model();
    const before = await Promise.all([plate, file, picture].map(findToPublish));
    const { to } = await moveModel(printId);
    const after = await Promise.all([plate, file, picture].map(findToPublish));
    expect(after[0]).toBe(to);
    for (const [i, now] of after.entries()) {
      expect(now).not.toBe(before[i]);
      expect(fs.existsSync(now)).toBe(true);
    }
    expect((await readToPublish(file)).toString()).toBe("Print it flat.");
    const copy = `${to}.copy`;
    await copyToPublish(plate, copy);
    expect(fs.readFileSync(copy, "utf8")).toContain("solid coin");
    fs.unlinkSync(copy);
  });

  it("finds one a move took from where its row said, once the move has recorded where it went", async () => {
    const { printId, plate } = await model();
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const storagePath = path.join(path.dirname(row.storagePath), `moved-${path.basename(row.storagePath)}`);
    const from = managedPlatePath(row);
    const to = managedPlatePath({ storagePath });
    let renamed!: () => void;
    let release!: () => void;
    const hasRenamed = new Promise<void>((resolve) => (renamed = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    // A move, as a turn makes one: the file goes first, and its row says where once it's there.
    const move = withModel(printId, "test.move", async () => {
      fs.renameSync(from, to);
      renamed();
      await held;
      await prisma.plate.update({ where: { id: plate.id }, data: { storagePath } });
    });
    await hasRenamed;
    const found = findToPublish(plate);
    // Looked where the row still says, and found nothing there.
    await vi.waitFor(() => expect(hits("fileState:publish.file")).toBeGreaterThan(0));
    release();
    await move;
    expect(await found).toBe(to);
  });

  it("stops the publish as a profile gone once a plate's or a supporting file's file is", async () => {
    const { plate, file } = await model();
    const plateRow = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    fs.unlinkSync(resolvePlateFilePath(plateRow)!);
    expect(await failure(findToPublish(plate))).toEqual({ code: "profile-gone", retry: false });
    const fileRow = await prisma.printFile.findUniqueOrThrow({ where: { id: file.id } });
    fs.unlinkSync(managedPrintFilePath(fileRow));
    expect(await failure(findToPublish(file))).toEqual({ code: "profile-gone", retry: false });
  });

  it("stops on a disk that can't answer, rather than reading its file as gone", async () => {
    const { plate, file } = await model();
    const plateRow = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    faults.at("fileState:publish.file", 1, "EIO", { path: resolvePlateFilePath(plateRow)! });
    expect(await failure(findToPublish(plate))).toMatchObject({ code: "EIO" });
    const fileRow = await prisma.printFile.findUniqueOrThrow({ where: { id: file.id } });
    faults.at("fileState:publish.file", 1, "EIO", { path: managedPrintFilePath(fileRow) });
    expect(await failure(findToPublish(file))).toMatchObject({ code: "EIO" });
  });

  it("tries again with one that went as it was read, but not one that's there and failed", async () => {
    const { printId, picture } = await model();
    const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
    const at = previewImagePath(picture.id, print.assetsPath);
    // Moved away as it's read: tried again, whatever error reading it threw.
    const gone = withFileToPublish(picture, async (found) => {
      fs.renameSync(found, `${found}.away`);
      throw Object.assign(new TypeError("Unable to open file as blob"), { code: "ERR_INVALID_ARG_VALUE" });
    });
    expect(await failure(gone)).toEqual({ code: "upload-failed", retry: true });
    fs.renameSync(`${at}.away`, at);
    // There, and failing for a reason of its own: that failure stands.
    const unreadable = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    expect(await failure(withFileToPublish(picture, () => Promise.reject(unreadable)))).toBe(unreadable);
    const refused = new PublishFailure("site-refused", "no");
    expect(await failure(withFileToPublish(picture, () => Promise.reject(refused)))).toEqual({
      code: "site-refused",
      retry: false,
    });
  });
});
