import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { attachImportedPreviewImages } from "../src/services/importService";
import { ensureAssetHome, plateThumbPath, relocatePrint, saveThumbFromBytes } from "../src/services/printService";
import {
  addPreviewImage,
  addPreviewImageForUpload,
  galleryThumbPath,
  generateCardRender,
  lockPreviewGallery,
  previewImagePath,
  saveGeneratedPlateThumbnail,
} from "../src/services/previewImageService";
import { modelImagePath, modelImageState } from "../src/services/modelPreviewCache";
import { resolvePlateFilePath } from "../src/services/printCreation";
import { getPreviewMode, setPreviewMode } from "../src/services/settingsService";
import {
  assetPath,
  assetTarget,
  galleryImageFile,
  galleryThumbFile,
  legacyAssetPath,
  plateAssetHome,
  plateThumbFile,
  printAssetHome,
} from "../src/services/modelAssets";
import { MODEL_SUMMARY_SELECT, toModelSummary } from "../src/services/dashboardService";
import { MOSAICS, renderTagMosaic } from "../src/services/tagMosaicService";
import { STORAGE, TAG_MOSAICS } from "../src/config";
import { pauseAt, track } from "./harness/lifecycle";
import { blockedBy, sessionOf } from "./helpers/locks";
import { disputeTransactions } from "./helpers/transactions";

const app = createApp();
let token: string;
let userId: string;

const STL =
  "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
const auth = () => ({ Authorization: `Bearer ${token}` });

function png(r: number) {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 0, b: 0 } } })
    .png()
    .toBuffer();
}

// Recognize re-encoded pictures by their channels. Read bytes because sharp can cache a path whose file changed.
async function redOf(filePath: string) {
  return Math.round((await sharp(await fs.readFile(filePath)).stats()).channels[0].mean);
}
// A red test picture has no green; our own render's slate shading has plenty.
async function greenOf(filePath: string) {
  return Math.round((await sharp(await fs.readFile(filePath)).stats()).channels[1].mean);
}

async function uploadStl() {
  const res = await request(app).post("/api/upload").set(auth()).attach("files", Buffer.from(STL), "part.stl");
  expect(res.status).toBe(200);
  return res.body.prints[0] as { id: string; thumb_url: string | null };
}

// Each render is the test's own: none starts with an upload. One still running from an earlier test would save its
// thumbnail through the same function the tests here hold or dispute by name, whichever model it's for.
let previousPreviewMode: Awaited<ReturnType<typeof getPreviewMode>>;
beforeAll(async () => {
  previousPreviewMode = await getPreviewMode();
  await setPreviewMode("on-demand");
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: "Thumbs", email: `thumbs-${Date.now()}@example.com`, password: "password123" });
  token = registered.body.token;
  userId = registered.body.user.id;
});
afterAll(async () => {
  await setPreviewMode(previousPreviewMode);
});

describe("preview images", () => {
  it("makes the first added image the thumbnail of a model without one", async () => {
    const print = await uploadStl();
    expect(print.thumb_url).toBeNull();
    const res = await request(app)
      .post(`/api/print/${print.id}/preview-images`)
      .set(auth())
      .attach("files", await png(10), "a.png")
      .attach("files", await png(200), "b.png");
    expect(res.status).toBe(200);
    expect(res.body.print.preview_images).toHaveLength(2);
    expect(res.body.print.thumb_url).not.toBeNull();
  });

  // Two pictures can reach one model at once: an import adds its gallery while our own card render of the first
  // plate finishes and takes the cover. Both read the gallery's next position, and the import used to fail
  // outright on the (printId, position) index rather than just look again.
  it("gives two pictures added at the same moment positions of their own", async () => {
    const print = await uploadStl();
    const [image, render] = await Promise.all([
      addPreviewImage(print.id, await png(20)),
      addPreviewImage(print.id, await png(220), { generated: true }),
    ]);
    expect(image).not.toBeNull();
    expect(render).not.toBeNull();
    expect(image!.position).not.toBe(render!.position);
  });

  it("keeps photo EXIF while orienting gallery images and thumbnails", async () => {
    const print = await uploadStl();
    const photo = await sharp({ create: { width: 80, height: 40, channels: 3, background: "#cc0000" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Artist: "Thingport test" } })
      .toBuffer();
    const res = await request(app)
      .post(`/api/print/${print.id}/preview-images`)
      .set(auth())
      .attach("files", photo, "photo.jpg");
    expect(res.status).toBe(200);

    const image = (await prisma.previewImage.findFirstOrThrow({ where: { printId: print.id } })).id;
    const plate = (await prisma.plate.findFirstOrThrow({ where: { printId: print.id } })).id;
    for (const file of [
      previewImagePath(image, await printAssetHome(print.id)),
      plateThumbPath(plate, await plateAssetHome(plate)),
    ]) {
      const metadata = await sharp(file).metadata();
      expect(metadata).toMatchObject({ width: 40, height: 80, orientation: 1 });
      expect(metadata.exif?.toString("latin1")).toContain("Thingport test");
    }
  });
});

describe("recoverable preview uploads", () => {
  async function uploadStorage() {
    const print = await uploadStl();
    const home = await ensureAssetHome(print.id);
    const gallery = path.dirname(assetTarget(home, galleryImageFile("unused")));
    await fs.mkdir(gallery, { recursive: true });
    const uploadId = randomUUID();
    return { print, gallery, uploadId, where: { printId_uploadId: { printId: print.id, uploadId } } };
  }

  it.each(["webp", "tiff"] as const)("skips a %s whose header reads but whose pixels don't", async (format) => {
    const { print, uploadId, where } = await uploadStorage();
    const image = sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 20, b: 20 } } });
    const valid = await image[format]().toBuffer();
    const damaged = Buffer.from(valid);
    for (let at = Math.floor(valid.length * 0.4); at < valid.length; at++) damaged[at] = (damaged[at] * 7 + 13) & 255;
    // The premise: the header still reads, and the pixels fail in the format's own reader.
    await expect(sharp(damaged).metadata()).resolves.toMatchObject({ format });
    await expect(sharp(damaged).raw().toBuffer()).rejects.toThrow(format === "webp" ? /^webp2vips: / : /^tiff2vips: /);

    expect(await addPreviewImageForUpload(print.id, uploadId, damaged)).toBeNull();
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ imageId: null });
  });

  it("skips a truncated PNG whose error holds a line for each failure that landed at the same moment", async () => {
    const { print, uploadId, where } = await uploadStorage();
    const picture = await png(200);
    // Two failures at once share libvips's error buffer, and one of them reads both lines.
    const failing = vi
      .spyOn(sharp.prototype, "toBuffer")
      .mockRejectedValueOnce(new Error("vipspng: libpng read error\nvipspng: libpng read error"));
    try {
      expect(await addPreviewImageForUpload(print.id, uploadId, picture)).toBeNull();
    } finally {
      failing.mockRestore();
    }
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ imageId: null });
  });

  it("answers an upload ID only for the picture it was first sent with, a skipped one's included", async () => {
    const { print, uploadId } = await uploadStorage();
    const imageId = await addPreviewImageForUpload(print.id, uploadId, await png(205));
    expect(await addPreviewImageForUpload(print.id, uploadId, await png(205))).toBe(imageId);
    await expect(addPreviewImageForUpload(print.id, uploadId, await png(120))).rejects.toMatchObject({ status: 409 });

    const skipped = randomUUID();
    expect(await addPreviewImageForUpload(print.id, skipped, Buffer.from("not a picture"))).toBeNull();
    await expect(addPreviewImageForUpload(print.id, skipped, await png(120))).rejects.toMatchObject({ status: 409 });
    expect(await prisma.previewImage.count({ where: { printId: print.id, generated: false } })).toBe(1);
  });

  it("takes back a first thumbnail whose save rolled back, so a later render can still replace it", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const home = await ensureAssetHome(print.id);
    const thumb = assetTarget(home, plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    const rolledBack = disputeTransactions({ caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" });
    try {
      await expect(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).rejects.toThrow("rolled back");
      expect(rolledBack.unconsumed()).toEqual([]);
    } finally {
      rolledBack.mockRestore();
    }
    expect(fsSync.existsSync(thumb)).toBe(false);
    expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({ thumbGenerated: false });

    expect(await saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).toBe("saved");
  });

  it("takes back a rolled-back first thumbnail before the next render when its own clean-up couldn't", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const thumb = assetTarget(await ensureAssetHome(print.id), plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    const disputed = disputeTransactions(
      { caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" },
      { caller: "takeBackRolledBackThumb", outcome: "fails" },
    );
    try {
      await expect(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).rejects.toThrow("rolled back");
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    // Its clean-up failed too: the file is still there, with no flag to say it's our render.
    expect(fsSync.existsSync(thumb)).toBe(true);

    expect(await saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).toBe("saved");
    expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({ thumbGenerated: true });
  });

  it("takes back a rolled-back first thumbnail that a move of the model's pictures took elsewhere", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const home = await ensureAssetHome(print.id);
    const thumb = assetTarget(home, plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    const disputed = disputeTransactions(
      { caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" },
      { caller: "takeBackRolledBackThumb", outcome: "fails" },
    );
    try {
      await expect(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).rejects.toThrow("rolled back");
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    const moved = `${home} moved`;
    try {
      // The model's pictures go to another folder, the leftover with them: a move keeps its modified time.
      const movedThumb = assetTarget(moved, plateThumbFile(plate.id));
      await fs.mkdir(path.dirname(movedThumb), { recursive: true });
      await fs.rename(thumb, movedThumb);
      await prisma.print.update({ where: { id: print.id }, data: { assetsPath: moved } });

      // Not taken for the owner's: the next render's save takes it back and puts its own in.
      expect(await saveGeneratedPlateThumbnail(print.id, plate.id, await png(200))).toBe("saved");
      expect(await redOf(movedThumb)).toBeGreaterThan(180);
      expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({ thumbGenerated: true });
    } finally {
      await prisma.print.update({ where: { id: print.id }, data: { assetsPath: home } });
      await fs.rm(path.join(STORAGE, moved), { recursive: true, force: true });
    }
  });

  it("takes back a rolled-back first thumbnail from where a move of the model's pictures under way leaves it", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const thumb = assetTarget(await ensureAssetHome(print.id), plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    const disputed = disputeTransactions(
      { caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" },
      { caller: "takeBackRolledBackThumb", outcome: "fails" },
    );
    try {
      await expect(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).rejects.toThrow("rolled back");
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    // A move of the model's pictures has taken the leftover to its new folder, and is held at saving that folder.
    const model = await prisma.print.findUniqueOrThrow({ where: { id: print.id }, include: { plates: true } });
    const update = prisma.print.update;
    let saving = () => {};
    const atSave = new Promise<void>((resolve) => (saving = resolve));
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const holding = vi.spyOn(prisma.print, "update").mockImplementation((async (args: {
      data: { assetsPath?: unknown };
    }) => {
      if (typeof args.data.assetsPath === "string") {
        saving();
        await gate;
      }
      return Reflect.apply(update, prisma.print, [args]);
    }) as never);
    const queued = pauseAt("lock:storage", 1, { path: plate.id });
    const moving = track(relocatePrint(model, model.plates, "{creator}/{model}/{filename}"));
    let saved: Promise<string> | undefined;
    try {
      await Promise.race([
        atSave,
        moving.then(() => {
          throw new Error("The move ended before saving the folder");
        }),
      ]);
      expect(fsSync.existsSync(thumb)).toBe(false);
      // The next render's save waits for the move before it looks where the leftover is.
      saved = track(saveGeneratedPlateThumbnail(print.id, plate.id, await png(200)));
      await queued.reachedBy(saved);
    } finally {
      queued.release();
      go();
      holding.mockRestore();
    }

    await moving;
    expect(await saved).toBe("saved");
    const now = plateThumbPath(plate.id, await plateAssetHome(plate.id));
    expect(now).not.toBe(thumb);
    expect(await redOf(now)).toBeGreaterThan(180);
    expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({ thumbGenerated: true });
  });

  it("puts an uploaded picture in place of a rolled-back render's leftover thumbnail", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const thumb = assetTarget(await ensureAssetHome(print.id), plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    const disputed = disputeTransactions(
      { caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" },
      { caller: "takeBackRolledBackThumb", outcome: "fails" },
    );
    try {
      await expect(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60))).rejects.toThrow("rolled back");
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    expect(fsSync.existsSync(thumb)).toBe(true);

    // An older client's upload, whose first picture takes over from our render.
    await request(app)
      .post(`/api/print/${print.id}/preview-images`)
      .set(auth())
      .attach("files", await png(200), "photo.png")
      .expect(200);
    expect(await redOf(thumb)).toBeGreaterThan(180);
  });

  it("waits for a render's thumbnail to settle before an older client's picture takes its place", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const thumb = assetTarget(await ensureAssetHome(print.id), plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    // The render's save rolls back, and the rejection is held: until it's heard, whose the file is isn't settled.
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let rolledBack = () => {};
    const ended = new Promise<void>((resolve) => (rolledBack = resolve));
    // What the upload's first look at the thumbnail found.
    let sawThumb = (_found: unknown) => {};
    const looked = new Promise<unknown>((resolve) => (sawThumb = resolve));
    const transaction = PrismaClient.prototype.$transaction;
    let held = false;
    const holding = vi.spyOn(PrismaClient.prototype, "$transaction").mockImplementation(function (
      this: PrismaClient,
      ...args: unknown[]
    ) {
      const stack = new Error().stack ?? "";
      if (stack.includes("takeOverPlateThumb")) {
        const looking = Reflect.apply(transaction, this, args) as Promise<unknown>;
        void looking.then(sawThumb, sawThumb);
        return looking;
      }
      if (held || !stack.includes("saveGeneratedPlateThumbnail")) return Reflect.apply(transaction, this, args);
      held = true;
      const [callback, options] = args as [(tx: unknown) => Promise<unknown>, unknown];
      const rolling = Reflect.apply(transaction, this, [
        async (tx: unknown) => {
          await callback(tx);
          throw new Error("rolled back");
        },
        options,
      ]) as Promise<unknown>;
      return rolling.catch(async (error: unknown) => {
        rolledBack();
        await gate;
        throw error;
      });
    } as never);
    try {
      const render = track(
        saveGeneratedPlateThumbnail(print.id, plate.id, await png(60)).catch((error: Error) => error),
      );
      // A render that fails before its transaction says so here, rather than leave the test waiting.
      await Promise.race([
        ended,
        render.then((result) => {
          throw new Error(`The render ended before its rollback was held: ${String(result)}`);
        }),
      ]);
      const upload = track(
        Promise.resolve(
          request(app)
            .post(`/api/print/${print.id}/preview-images`)
            .set(auth())
            .attach("files", await png(200), "a.png"),
        ),
      );
      // The upload looks while the render's outcome is still unheard, and is told to wait for it.
      const found = await Promise.race([
        looked,
        upload.then(() => {
          throw new Error("The upload ended before it looked at the thumbnail");
        }),
      ]);
      expect(found).toEqual({ over: expect.any(Promise) });
      open();
      expect(await render).toMatchObject({ message: "rolled back" });
      expect((await upload).status).toBe(200);
    } finally {
      open();
      holding.mockRestore();
    }
    expect(await redOf(thumb)).toBeGreaterThan(180);
  });

  it("waits for a render's thumbnail to settle before another render decides whose the file is", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const thumb = assetTarget(await ensureAssetHome(print.id), plateThumbFile(plate.id));
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    // The first render's save rolls back, and the rejection is held: until it's heard, its file isn't settled.
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let rolledBack = () => {};
    const ended = new Promise<void>((resolve) => (rolledBack = resolve));
    // What the second render's first look found.
    let sawThumb = (_found: unknown) => {};
    const looked = new Promise<unknown>((resolve) => (sawThumb = resolve));
    let watched = false;
    const transaction = PrismaClient.prototype.$transaction;
    let held = false;
    const holding = vi.spyOn(PrismaClient.prototype, "$transaction").mockImplementation(function (
      this: PrismaClient,
      ...args: unknown[]
    ) {
      if (!(new Error().stack ?? "").includes("saveGeneratedPlateThumbnail"))
        return Reflect.apply(transaction, this, args);
      if (held) {
        const looking = Reflect.apply(transaction, this, args) as Promise<unknown>;
        if (!watched) {
          watched = true;
          void looking.then(sawThumb, sawThumb);
        }
        return looking;
      }
      held = true;
      const [callback, options] = args as [(tx: unknown) => Promise<unknown>, unknown];
      const rolling = Reflect.apply(transaction, this, [
        async (tx: unknown) => {
          await callback(tx);
          throw new Error("rolled back");
        },
        options,
      ]) as Promise<unknown>;
      return rolling.catch(async (error: unknown) => {
        rolledBack();
        await gate;
        throw error;
      });
    } as never);
    try {
      const first = track(
        saveGeneratedPlateThumbnail(print.id, plate.id, await png(60)).catch((error: Error) => error),
      );
      await Promise.race([
        ended,
        first.then((result) => {
          throw new Error(`The render ended before its rollback was held: ${String(result)}`);
        }),
      ]);
      // The second render finds the first's file while that save's outcome is unheard: it waits rather than skip.
      const second = track(saveGeneratedPlateThumbnail(print.id, plate.id, await png(200)));
      const found = await Promise.race([
        looked,
        second.then(() => {
          throw new Error("The second render ended before it looked at the thumbnail");
        }),
      ]);
      expect(found).toEqual({ over: expect.any(Promise) });
      open();
      expect(await first).toMatchObject({ message: "rolled back" });
      expect(await second).toBe("saved");
    } finally {
      open();
      holding.mockRestore();
    }
    expect(await redOf(thumb)).toBeGreaterThan(180);
  });

  it("stores the rest of an older client's pictures when the first one's thumbnail fails", async () => {
    const print = await uploadStl();
    const failing = disputeTransactions({ caller: "takeOverPlateThumb", outcome: "rolled back" });
    let res: request.Response;
    try {
      res = await request(app)
        .post(`/api/print/${print.id}/preview-images`)
        .set(auth())
        .attach("files", await png(200), "a.png")
        .attach("files", await png(100), "b.png");
      // The thumbnail's transaction did fail, so the second picture was stored after it.
      expect(failing.unconsumed()).toEqual([]);
    } finally {
      failing.mockRestore();
    }
    expect(res.status).toBe(200);
    expect(res.body.added_image_ids).toEqual([expect.any(String), expect.any(String)]);
    expect(await prisma.previewImage.count({ where: { printId: print.id, generated: false } })).toBe(2);
  });

  it.each([
    ["rolled back", false],
    ["commit unanswered", true],
  ] as const)("settles a JPEG whose publication %s and whose check failed at the next look", async (outcome, kept) => {
    const { print, gallery, uploadId, where } = await uploadStorage();
    const disputed = disputeTransactions(
      { caller: "addPreviewImageForUpload", outcome },
      { caller: "addPreviewImageForUpload", outcome: "fails" },
    );
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, await png(200))).rejects.toThrow(
        outcome === "rolled back" ? "rolled back" : "Connection lost after COMMIT",
      );
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    // Neither discarded nor confirmed yet.
    expect(await fs.readdir(gallery)).toHaveLength(1);

    await request(app)
      .post(`/api/print/${print.id}/preview-images/upload-results`)
      .set(auth())
      .send({ upload_ids: [uploadId] })
      .expect(200);
    const imageId = (await prisma.previewImageUpload.findUnique({ where }))?.imageId;
    expect(Boolean(imageId)).toBe(kept);
    const home = await printAssetHome(print.id);
    // The pictures only: the cover work may be making a card-sized copy beside them.
    const pictures = (await fs.readdir(gallery)).filter((name) => name.endsWith(".jpg"));
    expect(pictures).toEqual(imageId ? [path.basename(previewImagePath(imageId, home))] : []);
  });

  // A folder that isn't there holds none; any other failure to read it fails the test.
  const jpegs = async (folder: string) => {
    try {
      return (await fs.readdir(folder)).filter((name) => name.endsWith(".jpg"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };
  const lookUp = (printId: string) =>
    request(app)
      .post(`/api/print/${printId}/preview-images/upload-results`)
      .set(auth())
      .send({ upload_ids: [randomUUID()] })
      .expect(200);

  it("removes a staging file a failed write couldn't, at the next look", async () => {
    const { print, gallery, uploadId } = await uploadStorage();
    const rename = fs.rename;
    const rm = fs.rm;
    const full = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (path.dirname(String(to)) === gallery) throw Object.assign(new Error("Disk is full"), { code: "ENOSPC" });
      return rename(from, to);
    });
    let kept = false;
    const stuck = vi.spyOn(fs, "rm").mockImplementation((async (target: unknown, ...rest: unknown[]) => {
      if (!kept && path.dirname(String(target)) === gallery && String(target).endsWith(".tmp")) {
        kept = true;
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return Reflect.apply(rm, fs, [target, ...rest]);
    }) as never);
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, await png(200))).rejects.toThrow("Disk is full");
    } finally {
      full.mockRestore();
      stuck.mockRestore();
    }
    expect(kept).toBe(true);
    expect((await fs.readdir(gallery)).filter((name) => name.endsWith(".tmp"))).toHaveLength(1);

    await lookUp(print.id);
    expect(await fs.readdir(gallery)).toEqual([]);
  });

  it("adds a replacement cover only while the image it replaces is still the only one", async () => {
    const renderOnly = async () => {
      const print = await uploadStl();
      const render = await addPreviewImage(print.id, await png(30), { generated: true });
      if (!render) throw new Error("Expected the render to be stored");
      expect((await prisma.previewImage.findMany({ where: { printId: print.id } })).map((image) => image.id)).toEqual([
        render.id,
      ]);
      return { print, render };
    };
    // The render is the gallery's only image: its replacement goes in.
    const current = await renderOnly();
    expect(
      await addPreviewImage(current.print.id, await png(35), { generated: true, replacing: current.render.id }),
    ).not.toBeNull();

    // A picture uploaded while the replacement was drawn: it goes nowhere.
    const overtaken = await renderOnly();
    expect(await addPreviewImage(overtaken.print.id, await png(200))).not.toBeNull();
    expect(
      await addPreviewImage(overtaken.print.id, await png(40), { generated: true, replacing: overtaken.render.id }),
    ).toBeNull();
    expect(await prisma.previewImage.count({ where: { printId: overtaken.print.id, generated: true } })).toBe(1);
  });

  it("leaves no staging file to clean up when the gallery folder can't be made", async () => {
    const { print, gallery, uploadId } = await uploadStorage();
    // A file where the gallery folder goes.
    await fs.rm(gallery, { recursive: true, force: true });
    await fs.writeFile(gallery, "not a folder");
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, await png(200))).rejects.toMatchObject({
        code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/),
      });
    } finally {
      await fs.rm(gallery, { force: true });
      await fs.mkdir(gallery, { recursive: true });
    }
    const rm = vi.spyOn(fs, "rm");
    try {
      await lookUp(print.id);
      // Only the gallery's: a model preview rendering meanwhile removes its own staging files.
      const staging = rm.mock.calls.filter(
        ([target]) => path.dirname(String(target)) === gallery && String(target).endsWith(".tmp"),
      );
      expect(staging).toEqual([]);
    } finally {
      rm.mockRestore();
    }
  });

  it("leaves a rolled-back JPEG it couldn't remove for the next look", async () => {
    const { print, gallery, uploadId } = await uploadStorage();
    const rm = fs.rm;
    let refused = false;
    const removing = vi.spyOn(fs, "rm").mockImplementation((async (target: unknown, ...rest: unknown[]) => {
      if (!refused && path.dirname(String(target)) === gallery && String(target).endsWith(".jpg")) {
        refused = true;
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return Reflect.apply(rm, fs, [target, ...rest]);
    }) as never);
    const disputed = disputeTransactions({ caller: "addPreviewImageForUpload", outcome: "rolled back" });
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, await png(200))).rejects.toThrow("rolled back");
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
      removing.mockRestore();
    }
    expect(refused).toBe(true);
    expect(await jpegs(gallery)).toHaveLength(1);

    await lookUp(print.id);
    expect(await jpegs(gallery)).toEqual([]);
  });

  it("removes each rolled-back JPEG from the folder it went to when the model's folder changed between them", async () => {
    const { print, gallery } = await uploadStorage();
    const lostPublication = async () => {
      const disputed = disputeTransactions(
        { caller: "addPreviewImageForUpload", outcome: "rolled back" },
        { caller: "addPreviewImageForUpload", outcome: "fails" },
      );
      try {
        await expect(addPreviewImageForUpload(print.id, randomUUID(), await png(200))).rejects.toThrow("rolled back");
        expect(disputed.unconsumed()).toEqual([]);
      } finally {
        disputed.mockRestore();
      }
    };
    const home = await ensureAssetHome(print.id);
    const moved = `${home} moved`;
    const movedGallery = path.dirname(assetTarget(moved, galleryImageFile("unused")));
    try {
      await lostPublication();
      // The model's pictures go to another folder before the next one.
      await prisma.print.update({ where: { id: print.id }, data: { assetsPath: moved } });
      await lostPublication();
      expect([...(await jpegs(gallery)), ...(await jpegs(movedGallery))]).toHaveLength(2);

      await lookUp(print.id);
      expect([...(await jpegs(gallery)), ...(await jpegs(movedGallery))]).toEqual([]);
    } finally {
      await prisma.print.update({ where: { id: print.id }, data: { assetsPath: home } });
      await fs.rm(path.join(STORAGE, moved), { recursive: true, force: true });
    }
  });

  it("keeps an upload key retryable when writing its JPEG fails", async () => {
    const { print, gallery, uploadId, where } = await uploadStorage();
    const bytes = await png(200);
    const rename = fs.rename;
    const stalled = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (path.dirname(String(to)) === gallery) throw Object.assign(new Error("Disk is full"), { code: "ENOSPC" });
      return rename(from, to);
    });
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, bytes)).rejects.toThrow("Disk is full");
    } finally {
      stalled.mockRestore();
    }

    expect(await prisma.previewImageUpload.findUnique({ where })).toBeNull();
    expect(await fs.readdir(gallery)).toEqual([]);
    await expect(addPreviewImageForUpload(print.id, uploadId, bytes)).resolves.toEqual(expect.any(String));
  });

  it("discards a JPEG when its database publication rolls back", async () => {
    const { print, gallery, uploadId, where } = await uploadStorage();
    const bytes = await png(200);
    const rename = fs.rename;
    const removed = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (path.dirname(String(to)) === gallery) await prisma.print.delete({ where: { id: print.id } });
    });
    try {
      await expect(addPreviewImageForUpload(print.id, uploadId, bytes)).rejects.toMatchObject({ code: "P2003" });
    } finally {
      removed.mockRestore();
    }

    expect(await prisma.previewImageUpload.findUnique({ where })).toBeNull();
    expect(await fs.readdir(gallery)).toEqual([]);
  });

  async function interruptedCover() {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    await request(app)
      .post(`/api/plate/${plate.id}/thumbnail-generated`)
      .set(auth())
      .attach("file", await png(10), "render.png")
      .expect(200);
    const generated = await prisma.previewImage.findFirstOrThrow({ where: { printId: print.id, generated: true } });
    const uploadId = randomUUID();
    const imageId = await addPreviewImageForUpload(print.id, uploadId, await png(205));
    if (!imageId) throw new Error("Expected a stored preview image");
    const lookup = () =>
      request(app)
        .post(`/api/print/${print.id}/preview-images/upload-results`)
        .set(auth())
        .send({ upload_ids: [uploadId] })
        .expect(200);
    const where = { printId_uploadId: { printId: print.id, uploadId } };
    const thumb = plateThumbPath(plate.id, await plateAssetHome(plate.id));
    return { print, plate, generated, imageId, uploadId, lookup, where, thumb };
  }

  // The interrupted batch sent again whole, as a client does when its receipt lookup failed too.
  async function retryBatch(printId: string, uploadId: string) {
    const res = await request(app)
      .post(`/api/print/${printId}/preview-images/idempotent`)
      .set(auth())
      .field("upload_ids", [uploadId, randomUUID()])
      .attach("files", await png(205), "a.png")
      .attach("files", await png(120), "b.png")
      .expect(200);
    return { images: res.body.print.preview_images as { id: string }[], added: res.body.added_image_ids as string[] };
  }

  it("resumes the first manual image's cover work from a receipt lookup", async () => {
    const { lookup, where, thumb, imageId } = await interruptedCover();
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: true });
    expect(await redOf(thumb)).toBeLessThan(30);

    const result = await lookup();

    expect(result.body.print.preview_images).toEqual([expect.objectContaining({ id: imageId, position: 0 })]);
    expect(await redOf(thumb)).toBeGreaterThan(180);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("reads the cover from the file it found, past a folder at the model's own path", async () => {
    const { print, imageId, lookup, where, thumb } = await interruptedCover();
    const file = galleryImageFile(imageId);
    const own = previewImagePath(imageId, await printAssetHome(print.id));
    const legacy = legacyAssetPath(file);
    await fs.mkdir(path.dirname(legacy), { recursive: true });
    await fs.rename(own, legacy);
    await fs.mkdir(own);
    try {
      await lookup();
      expect(await redOf(thumb)).toBeGreaterThan(180);
      expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
    } finally {
      await fs.rm(own, { recursive: true, force: true });
      await fs.rm(legacy, { force: true });
    }
  });

  it("keeps the cover work pending when a reorder leaves the same picture first in view", async () => {
    const { print, generated, imageId, where } = await interruptedCover();
    // The uploaded picture's file went away after the editor read the gallery, which still lists it first.
    await fs.rm(previewImagePath(imageId, await printAssetHome(print.id)), { force: true });

    await request(app)
      .post(`/api/print/${print.id}/preview-images/reorder`)
      .set(auth())
      .send({ image_ids: [imageId, generated.id] })
      .expect(200);

    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: true });
  });

  it("removes our renders' files when the cover work's commit answer was lost", async () => {
    const { print, generated, lookup, where } = await interruptedCover();
    const generatedFile = previewImagePath(generated.id, await printAssetHome(print.id));
    expect(fsSync.existsSync(generatedFile)).toBe(true);
    // The cover work commits and its answer is lost, as when the connection drops at COMMIT.
    const lost = disputeTransactions({ caller: "resumeCoverWork", outcome: "commit unanswered" });
    try {
      await lookup();
      expect(lost.unconsumed()).toEqual([]);
    } finally {
      lost.mockRestore();
    }

    expect(await prisma.previewImage.findUnique({ where: { id: generated.id } })).toBeNull();
    expect(fsSync.existsSync(generatedFile)).toBe(false);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("removes a dropped render's file on the next look when it wouldn't go after the commit", async () => {
    const { print, generated, lookup } = await interruptedCover();
    const generatedFile = previewImagePath(generated.id, await printAssetHome(print.id));
    const rm = fs.rm;
    let refused = false;
    const removing = vi.spyOn(fs, "rm").mockImplementation((async (target: unknown, ...rest: unknown[]) => {
      if (!refused && String(target) === generatedFile) {
        refused = true;
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      }
      return Reflect.apply(rm, fs, [target, ...rest]);
    }) as never);
    try {
      await lookup();
    } finally {
      removing.mockRestore();
    }
    expect(refused).toBe(true);
    expect(await prisma.previewImage.findUnique({ where: { id: generated.id } })).toBeNull();
    expect(fsSync.existsSync(generatedFile)).toBe(true);

    await lookup();
    expect(fsSync.existsSync(generatedFile)).toBe(false);
  });

  it("never takes a render's rolled-back thumbnail for the owner's when recovering a cover", async () => {
    const { print, plate, lookup, uploadId, where, thumb } = await interruptedCover();
    // The plate has no thumbnail yet, so a render's save writes its first.
    await fs.rm(thumb, { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    let locked!: (pid: number) => void;
    let release!: () => void;
    const holding = new Promise<number>((resolve) => (locked = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const holder = track(
      prisma.$transaction(
        async (tx) => {
          await lockPreviewGallery(tx, print.id);
          locked(await sessionOf(tx));
          await released;
        },
        { timeout: 15_000 },
      ),
    );
    // The render's transaction writes its thumbnail and then rolls back.
    const rolledBack = disputeTransactions({ caller: "saveGeneratedPlateThumbnail", outcome: "rolled back" });
    try {
      // A holder that ends before it has the lock fails the test with its own error, instead of leaving it waiting.
      let hasLock = false;
      const pid = await Promise.race([
        holding.then((session) => {
          hasLock = true;
          return session;
        }),
        holder.then(
          () => {
            if (!hasLock) throw new Error("The holder ended before it took the gallery lock");
            return -1;
          },
          (error: unknown) => {
            if (!hasLock) throw error;
            return -1;
          },
        ),
      ]);
      const render = track(
        saveGeneratedPlateThumbnail(print.id, plate.id, await png(60)).catch((error: Error) => error),
      );
      await blockedBy(pid);
      // Cover recovery queues next, ahead of the render's clean-up once it has rolled back.
      const recovery = track(
        Promise.resolve(
          request(app)
            .post(`/api/print/${print.id}/preview-images/upload-results`)
            .set(auth())
            .send({ upload_ids: [uploadId] }),
        ),
      );
      await blockedBy(pid, 2);
      release();
      await holder;
      expect(await render).toMatchObject({ message: "rolled back" });
      expect((await recovery).status).toBe(200);
    } finally {
      release();
      rolledBack.mockRestore();
    }

    // Recovery took the leftover back itself, or left its work pending while the render's save was still settling:
    // either way the next lookup finds the uploaded picture as the thumbnail, never the render's left-over file.
    await lookup();
    expect(await redOf(thumb)).toBeGreaterThan(180);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("keeps the cover work pending while the pictures can't be looked at", async () => {
    const { print, generated, imageId, uploadId, lookup, where, thumb } = await interruptedCover();
    const home = await printAssetHome(print.id);
    const unreadable = new Set([previewImagePath(imageId, home), previewImagePath(generated.id, home)]);
    const stat = fs.stat;
    const failing = vi.spyOn(fs, "stat").mockImplementation((async (target: unknown, ...rest: unknown[]) => {
      if (unreadable.has(String(target))) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return Reflect.apply(stat, fs, [target, ...rest]);
    }) as never);
    try {
      const answered = await request(app)
        .post(`/api/print/${print.id}/preview-images/upload-results`)
        .set(auth())
        .send({ upload_ids: [uploadId] })
        .expect(200);
      expect(answered.body.upload_results).toEqual([{ upload_id: uploadId, image_id: imageId }]);
      await request(app)
        .post(`/api/print/${print.id}/preview-images/reorder`)
        .set(auth())
        .send({ image_ids: [generated.id, imageId] })
        .expect(500);
    } finally {
      failing.mockRestore();
    }
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: true });

    await lookup();
    expect(await redOf(thumb)).toBeGreaterThan(180);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("protects the recovered cover from a generated thumbnail waiting to be saved", async () => {
    const { print, plate, lookup, where, thumb, imageId } = await interruptedCover();
    const buffer = await png(60);
    let locked!: (pid: number) => void;
    let release!: () => void;
    const holding = new Promise<number>((resolve) => (locked = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const holder = track(
      prisma.$transaction(
        async (tx) => {
          await lockPreviewGallery(tx, print.id);
          locked(await sessionOf(tx));
          await released;
        },
        { timeout: 15_000 },
      ),
    );
    try {
      // A holder that ends before it has the lock fails the test with its own error, instead of leaving it waiting.
      let hasLock = false;
      const pid = await Promise.race([
        holding.then((session) => {
          hasLock = true;
          return session;
        }),
        holder.then(
          () => {
            if (!hasLock) throw new Error("The holder ended before it took the gallery lock");
            return -1;
          },
          (error: unknown) => {
            if (!hasLock) throw error;
            return -1;
          },
        ),
      ]);
      const recover = track(Promise.resolve(lookup()));
      await blockedBy(pid);
      const render = track(
        Promise.resolve(
          request(app)
            .post(`/api/plate/${plate.id}/thumbnail-generated`)
            .set(auth())
            .attach("file", buffer, "late-render.png")
            .expect(200),
        ),
      );
      await blockedBy(pid, 2);
      release();
      await holder;
      await Promise.all([recover, render]);
    } finally {
      release();
    }

    expect(await redOf(thumb)).toBeGreaterThan(180);
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).toMatchObject({ thumbGenerated: false });
    expect(await prisma.previewImage.findMany({ where: { printId: print.id } })).toMatchObject([
      { id: imageId, position: 0, generated: false },
    ]);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("keeps the gallery and thumbnail chosen after an interrupted upload", async () => {
    const { print, generated, imageId, lookup, where, thumb } = await interruptedCover();
    const later = await addPreviewImage(print.id, await png(120));
    if (!later) throw new Error("Expected a second preview to reorder");
    const order = [later.id, imageId, generated.id];
    await request(app)
      .post(`/api/print/${print.id}/preview-images/reorder`)
      .set(auth())
      .send({ image_ids: order })
      .expect(200);

    const result = await lookup();

    const images: { id: string }[] = result.body.print.preview_images;
    expect(images.map((image) => image.id)).toEqual(order);
    expect(await redOf(thumb)).toBeLessThan(30);
    expect(await prisma.previewImageUpload.findUnique({ where })).toMatchObject({ coverPending: false });
  });

  it("covers the model with the batch's first picture on a retry", async () => {
    const { print, generated, imageId, uploadId, thumb } = await interruptedCover();

    const { images, added } = await retryBatch(print.id, uploadId);

    expect(images.map((image) => image.id)).toEqual([imageId, added[1]]);
    expect(await prisma.previewImage.findUnique({ where: { id: generated.id } })).toBeNull();
    expect(await redOf(thumb)).toBeGreaterThan(180);
  });

  it("covers the model with the retried batch's next picture when the first was removed meanwhile", async () => {
    const { print, generated, imageId, uploadId, thumb } = await interruptedCover();
    await request(app).delete(`/api/print/${print.id}/preview-images/${imageId}`).set(auth()).expect(200);

    const { images, added } = await retryBatch(print.id, uploadId);

    // The removed picture's receipt still names it, but doesn't bring it back.
    expect(added[0]).toBe(imageId);
    expect(images.map((image) => image.id)).toEqual([added[1]]);
    expect(await prisma.previewImage.findUnique({ where: { id: generated.id } })).toBeNull();
    // The second picture's red (120), not the removed one's (205) or our render's.
    expect(Math.abs((await redOf(thumb)) - 120)).toBeLessThan(25);
  });
});

describe("a 3D render saved before uploaded images land", () => {
  it("gives way to the first image, as thumbnail and cover", async () => {
    const print = await uploadStl();
    const plate = (await prisma.plate.findFirst({ where: { printId: print.id } }))!;
    await request(app)
      .post(`/api/plate/${plate.id}/thumbnail-generated`)
      .set(auth())
      .attach("file", await png(10), "render.png");

    const res = await request(app)
      .post(`/api/print/${print.id}/preview-images`)
      .set(auth())
      .attach("files", await png(200), "a.png")
      .attach("files", await png(120), "b.png");
    expect(res.status).toBe(200);
    const previews = await prisma.previewImage.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(previews.map((img) => [img.position, img.generated])).toEqual([
      [0, false],
      [1, false],
    ]);
    expect(await redOf(previewImagePath(previews[0].id, await printAssetHome(print.id)))).toBeGreaterThan(180);
    expect(await redOf(plateThumbPath(plate.id, await plateAssetHome(plate.id)))).toBeGreaterThan(180);
  });
});

// Issue #368: Edit model marks the gallery's first picture as the thumbnail, so putting another first changes the card.
describe("the model's thumbnail", () => {
  type PrintBody = {
    id: string;
    thumb_url: string | null;
    thumb_generated: boolean;
    preview_images: { id: string }[];
    plates: { id: string; thumb_url: string | null }[];
  };

  async function withPictures(...pictures: Buffer[]): Promise<PrintBody> {
    const print = await uploadStl();
    let req = request(app).post(`/api/print/${print.id}/preview-images`).set(auth());
    for (const [index, picture] of pictures.entries()) req = req.attach("files", picture, `${index}.png`);
    const res = await req;
    expect(res.status).toBe(200);
    return res.body.print;
  }
  const reorder = async (printId: string, ids: string[]) => {
    const res = await request(app)
      .post(`/api/print/${printId}/preview-images/reorder`)
      .set(auth())
      .send({ image_ids: ids });
    expect(res.status).toBe(200);
    return res.body.print as PrintBody;
  };
  const remove = async (printId: string, imageId: string) => {
    const res = await request(app).delete(`/api/print/${printId}/preview-images/${imageId}`).set(auth());
    expect(res.status).toBe(200);
    return res.body.print as PrintBody;
  };
  const fetchPicture = async (url: string) => {
    const res = await request(app).get(`/api${url}`).set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    return res;
  };
  const redOfBytes = async (bytes: Buffer) => Math.round((await sharp(bytes).stats()).channels[0].mean);
  const cardOf = (id: string) => new RegExp(`^/preview-image/${id}/thumb\\.jpg\\?v=`);
  const copyOf = async (printId: string, imageId: string) =>
    assetPath(await printAssetHome(printId), galleryThumbFile(imageId));

  it("is the gallery's first picture, and follows it when another is put first", async () => {
    const print = await withPictures(await png(10), await png(200), await png(120));
    const [a, b, c] = print.preview_images.map((image) => image.id);
    expect(print.thumb_url).toMatch(cardOf(a));
    expect(print.thumb_generated).toBe(false);

    const reordered = await reorder(print.id, [b, a, c]);
    expect(reordered.thumb_url).toMatch(cardOf(b));
    expect(await redOfBytes((await fetchPicture(reordered.thumb_url!)).body)).toBeGreaterThan(180);
    // The address apps read a model's thumbnail from follows it too, asked again each time.
    const own = await fetchPicture(`/print/${print.id}/thumb.jpg`);
    expect(own.headers["cache-control"]).toBe("private, no-cache");
    expect(await redOfBytes(own.body)).toBeGreaterThan(180);
  });

  it("is made at card size the first time it's asked for, and goes with its picture", async () => {
    const big = await sharp({ create: { width: 1400, height: 900, channels: 3, background: { r: 200, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    const print = await withPictures(big, await png(10));
    const [first, second] = print.preview_images.map((image) => image.id);
    expect(fsSync.existsSync(await copyOf(print.id, first))).toBe(false);

    const res = await fetchPicture(print.thumb_url!);
    expect(res.headers["cache-control"]).toContain("immutable");
    expect(await sharp(await copyOf(print.id, first)).metadata()).toMatchObject({ width: 512, height: 329 });

    // The next one up takes over.
    const after = await remove(print.id, first);
    expect(fsSync.existsSync(await copyOf(print.id, first))).toBe(false);
    expect(after.thumb_url).toMatch(cardOf(second));
    expect(await redOfBytes((await fetchPicture(after.thumb_url!)).body)).toBeLessThan(30);
  });

  // A full disk, say: the card was handed that address, so it shows the picture itself rather than nothing.
  it("is the picture itself while its card-sized copy can't be written", async () => {
    const print = await withPictures(await png(10), await png(200));
    const [a, b] = print.preview_images.map((image) => image.id);
    const reordered = await reorder(print.id, [b, a]);
    const copy = await copyOf(print.id, b);
    const writeFile = fs.writeFile;
    const full = vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
      if (String(file).startsWith(`${copy}.`)) {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
      return writeFile(file, data, options);
    });
    try {
      const res = await fetchPicture(reordered.thumb_url!);
      // Not kept, so its copy is what's served once there's room.
      expect(res.headers["cache-control"]).toBe("private, no-cache");
      expect(await redOfBytes(res.body)).toBeGreaterThan(180);
      // The model's own address too, rather than the file's thumbnail, which is the picture that was first before.
      expect(await redOfBytes((await fetchPicture(`/print/${print.id}/thumb.jpg`)).body)).toBeGreaterThan(180);
      expect(fsSync.existsSync(copy)).toBe(false);
    } finally {
      full.mockRestore();
    }
    expect((await fetchPicture(reordered.thumb_url!)).headers["cache-control"]).toContain("immutable");
    expect(fsSync.existsSync(copy)).toBe(true);
  });

  // Removing a picture takes the picture, then its copy; one being made from it as that ran is written after both.
  it("doesn't outlive its picture when that's removed while the copy is being made", async () => {
    const print = await withPictures(await png(200), await png(10));
    const [first] = print.preview_images.map((image) => image.id);
    const copy = await copyOf(print.id, first);
    let reached!: () => void;
    const encoded = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const writeFile = fs.writeFile;
    const spy = vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
      if (String(file).startsWith(`${copy}.`)) {
        reached();
        await held;
      }
      return writeFile(file, data, options);
    });
    try {
      const making = galleryThumbPath(first, await printAssetHome(print.id));
      // The picture is read and encoded; the copy is held before it's written.
      await encoded;
      await remove(print.id, first);
      release();
      expect(await making).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect((await fs.readdir(path.dirname(copy))).filter((name) => name.startsWith(first))).toEqual([]);
  });

  it("leaves the files' own thumbnails as they are", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    // As a 3MF's embedded picture or a print profile's: the plate's own, which no gallery picture replaces.
    await saveThumbFromBytes(plate.id, await png(250));
    const res = await request(app)
      .post(`/api/print/${print.id}/preview-images`)
      .set(auth())
      .attach("files", await png(10), "a.png")
      .attach("files", await png(120), "b.png");
    const [a, b] = (res.body.print as PrintBody).preview_images.map((image) => image.id);
    expect(res.body.print.thumb_url).toMatch(cardOf(a));

    const reordered = await reorder(print.id, [b, a]);
    expect(reordered.thumb_url).toMatch(cardOf(b));
    expect(reordered.plates[0].thumb_url).toMatch(new RegExp(`^/plate/${plate.id}/thumb\\.jpg`));
    expect(await redOf(plateThumbPath(plate.id, await plateAssetHome(plate.id)))).toBeGreaterThan(240);
  });

  it("is the first file's thumbnail with no picture, or only our own render", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const rendered = await request(app)
      .post(`/api/plate/${plate.id}/thumbnail-generated`)
      .set(auth())
      .attach("file", await png(10), "render.png");
    expect(rendered.body.print.preview_images).toHaveLength(1);
    expect(rendered.body.print.thumb_url).toMatch(new RegExp(`^/plate/${plate.id}/thumb\\.jpg`));
    expect(rendered.body.print.thumb_generated).toBe(true);

    const pictured = await withPictures(await png(200));
    const emptied = await remove(pictured.id, pictured.preview_images[0].id);
    expect(emptied.thumb_url).toBe(emptied.plates[0].thumb_url);
    expect(emptied.thumb_url).toMatch(/^\/plate\//);
  });

  it("leads the dashboard's rows too", async () => {
    const print = await withPictures(await png(10), await png(200));
    const [a, b] = print.preview_images.map((image) => image.id);
    await reorder(print.id, [b, a]);
    const row = toModelSummary(
      await prisma.print.findUniqueOrThrow({ where: { id: print.id }, select: MODEL_SUMMARY_SELECT }),
    );
    expect(row.thumbUrl).toMatch(cardOf(b));
    expect(row.photoUrl).toMatch(cardOf(b));
  });

  it("goes by the first picture that's there, wherever it's read, when the first one's file is gone", async () => {
    const print = await withPictures(await png(10), await png(200));
    const [a, b] = print.preview_images.map((image) => image.id);
    await fs.rm(previewImagePath(a, await printAssetHome(print.id)));
    const card = (await request(app).get(`/api/print/${print.id}`).set(auth())).body as PrintBody;
    expect(card.thumb_url).toMatch(cardOf(b));
    expect(await redOfBytes((await fetchPicture(`/print/${print.id}/thumb.jpg`)).body)).toBeGreaterThan(180);
    const row = toModelSummary(
      await prisma.print.findUniqueOrThrow({ where: { id: print.id }, select: MODEL_SUMMARY_SELECT }),
    );
    expect(row.thumbUrl).toMatch(cardOf(b));
    expect(row.photoUrl).toMatch(cardOf(b));
  });

  it("is reordered by the pictures that are there, one whose file is gone kept after them", async () => {
    const print = await withPictures(await png(10), await png(200), await png(120));
    const [a, b, c] = print.preview_images.map((image) => image.id);
    await fs.rm(previewImagePath(a, await printAssetHome(print.id)));
    // What Edit model shows, and so can send: b and c.
    expect((await reorder(print.id, [c, b])).thumb_url).toMatch(cardOf(c));
    const order = await prisma.previewImage.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(order.map((image) => image.id)).toEqual([c, b, a]);
    // A picture that's there still has to be listed.
    const short = await request(app)
      .post(`/api/print/${print.id}/preview-images/reorder`)
      .set(auth())
      .send({ image_ids: [c] });
    expect(short.status).toBe(400);
  });
});

describe("our own thumb and cover", () => {
  it("are drawn again from a render drawn anew, and an uploaded thumb stays", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const src = resolvePlateFilePath(plate)!;
    // Looked up each time: the model's own folder is made with its first picture.
    const thumb = async () => plateThumbPath(plate.id, await plateAssetHome(plate.id));
    const forgetRender = async () => fs.rm(modelImagePath(plate.id, await plateAssetHome(plate.id)), { force: true });
    // The model's first render, which gives it its thumb and cover.
    await generateCardRender(plate.id, src, plate.filename);
    expect(modelImageState(plate.id, await plateAssetHome(plate.id))).toBe("ready");
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(true);
    const [firstCover] = await prisma.previewImage.findMany({ where: { printId: print.id } });
    expect(firstCover.generated).toBe(true);

    // As an older renderer left it: our own thumb, but not this picture.
    await saveThumbFromBytes(plate.id, await png(250));
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: true } });
    await forgetRender();
    await generateCardRender(plate.id, src, plate.filename);
    expect(await greenOf(await thumb())).toBeGreaterThan(40);
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(true);
    const covers = await prisma.previewImage.findMany({ where: { printId: print.id } });
    expect(covers).toHaveLength(1);
    expect(covers[0]).toMatchObject({ generated: true });
    expect(covers[0].id).not.toBe(firstCover.id);

    // An uploaded thumb isn't ours to draw again.
    await saveThumbFromBytes(plate.id, await png(250));
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(false);
    await forgetRender();
    await generateCardRender(plate.id, src, plate.filename);
    expect(await greenOf(await thumb())).toBeLessThan(20);
  });

  it("are drawn again when the render is next asked for, where drawing them failed", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const src = resolvePlateFilePath(plate)!;
    const thumb = async () => plateThumbPath(plate.id, await plateAssetHome(plate.id));
    await generateCardRender(plate.id, src, plate.filename);
    // As an older renderer left it, then the render drawn anew while saving the new thumb fails.
    await saveThumbFromBytes(plate.id, await png(250));
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: true } });
    await fs.rm(modelImagePath(plate.id, await plateAssetHome(plate.id)), { force: true });
    const thumbFile = path.basename(await thumb());
    const rename = fs.rename;
    const failing = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (path.basename(String(to)) !== thumbFile) return rename(from, to);
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });
    try {
      await generateCardRender(plate.id, src, plate.filename);
    } finally {
      failing.mockRestore();
    }
    expect(await greenOf(await thumb())).toBeLessThan(20);
    // Asked for again, with the render drawn.
    await generateCardRender(plate.id, src, plate.filename);
    expect(await greenOf(await thumb())).toBeGreaterThan(40);
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(true);
    // Drawn from this render now, so asking again leaves it.
    const drawnAt = (await fs.stat(await thumb())).mtimeMs;
    await generateCardRender(plate.id, src, plate.filename);
    expect((await fs.stat(await thumb())).mtimeMs).toBe(drawnAt);
  });

  it("wait for a first thumbnail another save wrote meanwhile, which that save may yet take back", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const src = resolvePlateFilePath(plate)!;
    const thumb = async () => plateThumbPath(plate.id, await plateAssetHome(plate.id));
    await fs.rm(await thumb(), { force: true });
    await prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });
    // Another save of the plate's first thumbnail, as the thumbnail endpoint's: it writes its file, then is held, then
    // rolls back.
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let wrote = () => {};
    const written = new Promise<void>((resolve) => (wrote = resolve));
    let rendering = () => {};
    const renderSaving = new Promise<void>((resolve) => (rendering = resolve));
    const transaction = PrismaClient.prototype.$transaction;
    let held = false;
    const holding = vi.spyOn(PrismaClient.prototype, "$transaction").mockImplementation(function (
      this: PrismaClient,
      ...args: unknown[]
    ) {
      if (!(new Error().stack ?? "").includes("saveGeneratedPlateThumbnail"))
        return Reflect.apply(transaction, this, args);
      if (held) {
        rendering();
        return Reflect.apply(transaction, this, args);
      }
      held = true;
      const [callback, options] = args as [(tx: unknown) => Promise<unknown>, unknown];
      return Reflect.apply(transaction, this, [
        async (tx: unknown) => {
          await callback(tx);
          wrote();
          await gate;
          throw new Error("rolled back");
        },
        options,
      ]);
    } as never);
    // Started once the render has read the plate, so its file is there when the render looks for a thumbnail.
    let other: Promise<unknown> | undefined;
    const findUnique = prisma.plate.findUnique;
    const reading = vi.spyOn(prisma.plate, "findUnique").mockImplementation((async (args: {
      select?: { thumbGenerated?: boolean; printId?: boolean };
    }) => {
      const row = await Reflect.apply(findUnique, prisma.plate, [args]);
      if (!other && args.select?.thumbGenerated && args.select.printId) {
        other = track(saveGeneratedPlateThumbnail(print.id, plate.id, await png(60)).catch((error: Error) => error));
        await Promise.race([
          written,
          other.then((result) => {
            throw new Error(`The other save ended before writing its file: ${String(result)}`);
          }),
        ]);
      }
      return row;
    }) as never);
    try {
      const render = generateCardRender(plate.id, src, plate.filename);
      // Either the render gives up on the file, or its own save waits behind the other one's.
      await Promise.race([render, renderSaving]);
      open();
      await render;
      expect(await other).toMatchObject({ message: "rolled back" });
    } finally {
      open();
      holding.mockRestore();
      reading.mockRestore();
    }
    expect(fsSync.existsSync(await thumb())).toBe(true);
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(true);
  });

  it("leave a thumb uploaded while they were being drawn", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const src = resolvePlateFilePath(plate)!;
    const thumb = async () => plateThumbPath(plate.id, await plateAssetHome(plate.id));
    await generateCardRender(plate.id, src, plate.filename);
    // The render drawn anew, and a picture uploaded once the redraw has looked at the thumb it would replace.
    const render = modelImagePath(plate.id, await plateAssetHome(plate.id));
    await fs.rm(render, { force: true });
    const stat = fs.stat;
    let uploaded = false;
    const uploading = vi.spyOn(fs, "stat").mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
      const result = await stat(...args);
      if (!uploaded && path.basename(String(args[0])) === path.basename(render)) {
        uploaded = true;
        await saveThumbFromBytes(plate.id, await png(250));
      }
      return result;
    }) as typeof fs.stat);
    try {
      await generateCardRender(plate.id, src, plate.filename);
    } finally {
      uploading.mockRestore();
    }
    expect(uploaded).toBe(true);
    expect(await greenOf(await thumb())).toBeLessThan(20);
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).thumbGenerated).toBe(false);
  });

  it("put the cover drawn anew in place when the render is next asked for, where that failed", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const src = resolvePlateFilePath(plate)!;
    const covers = () => prisma.previewImage.findMany({ where: { printId: print.id } });
    await generateCardRender(plate.id, src, plate.filename);
    const [older] = await covers();
    // The render drawn anew while saving the cover drawn from it fails.
    await fs.rm(modelImagePath(plate.id, await plateAssetHome(plate.id)), { force: true });
    const thumbFile = path.basename(plateThumbPath(plate.id, await plateAssetHome(plate.id)));
    const rename = fs.rename;
    const failing = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      const name = path.basename(String(to));
      if (!name.endsWith(".jpg") || name === thumbFile) return rename(from, to);
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });
    try {
      await generateCardRender(plate.id, src, plate.filename);
    } finally {
      failing.mockRestore();
    }
    expect((await covers()).map((image) => image.id)).toEqual([older.id]);
    // Asked for again, with the render drawn.
    await generateCardRender(plate.id, src, plate.filename);
    const [newer, ...rest] = await covers();
    expect(rest).toHaveLength(0);
    expect(newer.generated).toBe(true);
    expect(newer.id).not.toBe(older.id);
    // Newer than the render now, so asking again leaves it.
    await generateCardRender(plate.id, src, plate.filename);
    expect((await covers()).map((image) => image.id)).toEqual([newer.id]);
  });

  it("lead the model with its first plate, whichever plate drew first", async () => {
    const print = await uploadStl();
    const first = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const second = await prisma.plate.create({
      data: {
        printId: print.id,
        position: 1,
        filename: "second.stl",
        mime: "model/stl",
        storagePath: `${first.storagePath}.second`,
      },
    });
    const src = resolvePlateFilePath(first)!;
    const covers = () => prisma.previewImage.findMany({ where: { printId: print.id } });
    // The second plate draws first, and its render stands in meanwhile.
    await generateCardRender(second.id, src, second.filename);
    const [fromSecond] = await covers();
    expect(fromSecond.generated).toBe(true);
    await generateCardRender(first.id, src, first.filename);
    const afterFirst = await covers();
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].generated).toBe(true);
    expect(afterFirst[0].id).not.toBe(fromSecond.id);
    // The second plate's next render leaves it.
    await fs.rm(modelImagePath(second.id, await plateAssetHome(second.id)), { force: true });
    await generateCardRender(second.id, src, second.filename);
    expect((await covers()).map((image) => image.id)).toEqual([afterFirst[0].id]);
  });
});

describe("a 3D render made while an import runs", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("strips remote photo EXIF while orienting the gallery image and thumbnail", async () => {
    const print = await uploadStl();
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: print.id } });
    const photo = await sharp({ create: { width: 80, height: 40, channels: 3, background: "#cc0000" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Artist: "Remote photographer" } })
      .toBuffer();
    global.fetch = (async () => new Response(photo, { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
    await attachImportedPreviewImages(print.id, plate.id, "https://8.8.8.8/photo.jpg", [], 0);

    const image = await prisma.previewImage.findFirstOrThrow({ where: { printId: print.id } });
    for (const file of [
      previewImagePath(image.id, await printAssetHome(print.id)),
      plateThumbPath(plate.id, await plateAssetHome(plate.id)),
    ]) {
      const metadata = await sharp(file).metadata();
      expect(metadata).toMatchObject({ width: 40, height: 80 });
      expect(metadata.orientation).toBeUndefined();
      expect(metadata.exif).toBeUndefined();
    }
  });

  it("gives way to the imported cover, as thumbnail and first preview image", async () => {
    const print = await uploadStl();
    const plate = (await prisma.plate.findFirst({ where: { printId: print.id } }))!;

    // The model is browsable before its images download, so the app renders and saves one.
    const render = await request(app)
      .post(`/api/plate/${plate.id}/thumbnail-generated`)
      .set(auth())
      .attach("file", await png(10), "render.png");
    expect(render.status).toBe(200);
    expect(render.body.print.preview_images).toHaveLength(1);

    const images: Record<string, Buffer> = {
      "https://8.8.8.8/cover.png": await png(200),
      "https://8.8.8.8/gallery.png": await png(120),
    };
    global.fetch = (async (input: RequestInfo | URL) => {
      const body = images[String(input)];
      return body
        ? new Response(body, { headers: { "content-type": "image/png" } })
        : new Response("not found", { status: 404 });
    }) as typeof fetch;
    await attachImportedPreviewImages(
      print.id,
      plate.id,
      "https://8.8.8.8/cover.png",
      [{ url: "https://8.8.8.8/gallery.png", filename: "gallery.png" }],
      0,
    );

    const previews = await prisma.previewImage.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(previews.map((img) => [img.position, img.generated])).toEqual([
      [0, false],
      [1, false],
    ]);
    expect(await redOf(previewImagePath(previews[0].id, await printAssetHome(print.id)))).toBeGreaterThan(180);
    expect(await redOf(plateThumbPath(plate.id, await plateAssetHome(plate.id)))).toBeGreaterThan(180);
    expect((await prisma.plate.findUnique({ where: { id: plate.id } }))!.thumbGenerated).toBe(false);

    // A render that finishes after the cover landed doesn't replace it.
    const late = await request(app)
      .post(`/api/plate/${plate.id}/thumbnail-generated`)
      .set(auth())
      .attach("file", await png(10), "render.png");
    expect(late.status).toBe(200);
    expect(late.body.print.preview_images).toHaveLength(2);
    expect(await redOf(plateThumbPath(plate.id, await plateAssetHome(plate.id)))).toBeGreaterThan(180);
  });
});

describe("tag tiles", () => {
  it("show one picture built from the tag's newest models, made anew when their pictures change", async () => {
    const tag = `Mosaic-${Date.now()}`;
    const prints: { id: string; plateId: string }[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(app).post("/api/upload").set(auth()).attach("files", Buffer.from(STL), `m${i}.stl`);
      const print = res.body.prints[0] as { id: string; plates: { id: string }[] };
      await request(app)
        .post(`/api/print/${print.id}/tags`)
        .set(auth())
        .send({ tags: [tag] });
      prints.push({ id: print.id, plateId: print.plates[0].id });
    }
    // The newest has no picture at all; the other eleven have a rendered plate.
    for (const { plateId } of prints.slice(0, 11)) {
      await saveThumbFromBytes(
        plateId,
        await sharp(await png(200))
          .jpeg()
          .toBuffer(),
      );
    }
    const tile = async () =>
      (
        (await request(app).get("/api/tags/summary").set(auth())).body.items as {
          name: string;
          mosaic_url: string | null;
        }[]
      ).find((t) => t.name === tag)!;

    const before = (await tile()).mosaic_url!;
    expect(before).toMatch(new RegExp(`^/tags/${tag}/mosaic\\.webp\\?v=[0-9a-f]{16}$`));
    const image = await request(app)
      .get(`/api${before}`)
      .set(auth())
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(image.status).toBe(200);
    expect(image.headers["content-type"]).toBe("image/webp");
    expect(await sharp(image.body as Buffer).metadata()).toMatchObject({ format: "webp", width: 480, height: 480 });
    const files = await fs.readdir(path.join(TAG_MOSAICS, `u-${userId}`));
    expect(files).toHaveLength(1);

    // Taking the tag off one of its pictured models changes what the tile shows, so its URL too.
    await request(app).post(`/api/print/${prints[10].id}/tags`).set(auth()).send({ tags: [] });
    const after = (await tile()).mosaic_url!;
    expect(after).not.toBe(before);
    expect((await request(app).get(`/api${after}`).set(auth())).status).toBe(200);
    // The older version is gone once the new one is made.
    const now = await fs.readdir(path.join(TAG_MOSAICS, `u-${userId}`));
    expect(now).toHaveLength(1);
    expect(now).not.toEqual(files);
  });

  it("have no picture while none of the tag's models has one", async () => {
    const tag = `Bare-${Date.now()}`;
    const res = await request(app).post("/api/upload").set(auth()).attach("files", Buffer.from(STL), "bare.stl");
    await request(app)
      .post(`/api/print/${res.body.prints[0].id}/tags`)
      .set(auth())
      .send({ tags: [tag] });
    const items = (await request(app).get("/api/tags/summary").set(auth())).body.items as {
      name: string;
      mosaic_url: string | null;
    }[];
    expect(items.find((t) => t.name === tag)!.mosaic_url).toBeNull();
    expect((await request(app).get(`/api/tags/${tag}/mosaic.webp`).set(auth())).status).toBe(404);
  });

  it("draw each picture into its own cell, leaving the gaps between them see-through", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mosaic-"));
    const files = await Promise.all(
      [0, 120, 240].map(async (hue, i) => {
        const file = path.join(dir, `${i}.jpg`);
        await sharp(await png(hue))
          .jpeg()
          .toFile(file);
        return { file };
      }),
    );
    const { data, info } = await sharp(await renderTagMosaic(files))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
    // Three pictures: the first fills the left half, the other two the right quarters (see MOSAICS).
    expect(pixel(100, 240)[0]).toBeLessThan(40);
    expect(pixel(360, 100)[0]).toBeGreaterThan(100);
    expect(pixel(360, 380)[0]).toBeGreaterThan(200);
    // The gap down the middle shows whatever is behind the tile.
    expect(pixel(239, 240)[3]).toBe(0);
    await fs.rm(dir, { recursive: true });
  });

  it("split the 4 x 4 grid into exactly n rectangles for n pictures", () => {
    MOSAICS.forEach((rows, index) => {
      expect(rows).toHaveLength(4);
      const letters = [...new Set(rows.join(""))].toSorted();
      expect(letters).toEqual(Array.from({ length: index + 1 }, (_, i) => String.fromCharCode(97 + i)));
      for (const letter of letters) {
        const cells = rows.flatMap((row, y) => [...row].flatMap((cell, x) => (cell === letter ? [[x, y]] : [])));
        const width = Math.max(...cells.map(([x]) => x)) - Math.min(...cells.map(([x]) => x)) + 1;
        const height = Math.max(...cells.map(([, y]) => y)) - Math.min(...cells.map(([, y]) => y)) + 1;
        // One rectangle: every cell of its bounding box is that letter.
        expect(cells).toHaveLength(width * height);
      }
    });
  });

  it("come a page at a time, leaving out tags under the minimum count", async () => {
    const own = (
      await request(app)
        .post("/api/register")
        .send({ displayName: "Pages", email: `tag-pages-${Date.now()}@example.com`, password: "password123" })
    ).body.token as string;
    const tagged: string[][] = [
      ["Alpha", "Beta"],
      ["Alpha", "Beta"],
      ["Alpha", "Gamma"],
    ];
    for (const tags of tagged) {
      const res = await request(app)
        .post("/api/upload")
        .set({ Authorization: `Bearer ${own}` })
        .attach("files", Buffer.from(STL), "p.stl");
      await request(app)
        .post(`/api/print/${res.body.prints[0].id}/tags`)
        .set({ Authorization: `Bearer ${own}` })
        .send({ tags });
    }
    const page = (query: Record<string, string | number>) =>
      request(app)
        .get("/api/tags/summary")
        .set({ Authorization: `Bearer ${own}` })
        .query(query);

    const first = await page({ limit: 1, offset: 0, min_count: 2 });
    expect(first.body.items.map((t: { name: string }) => t.name)).toEqual(["Alpha"]);
    expect(first.body).toMatchObject({ total: 2, total_all: 3, has_more: true });

    const second = await page({ limit: 1, offset: 1, min_count: 2 });
    expect(second.body.items.map((t: { name: string; count: number }) => [t.name, t.count])).toEqual([["Beta", 2]]);
    expect(second.body.has_more).toBe(false);

    const byName = await page({ sort: "name" });
    expect(byName.body.items.map((t: { name: string }) => t.name)).toEqual(["Alpha", "Beta", "Gamma"]);
  });
});

describe("deleting a tag", () => {
  it("takes it off every model that has it, and drops its bookmark", async () => {
    const own = (
      await request(app)
        .post("/api/register")
        .send({ displayName: "Untag", email: `tag-delete-${Date.now()}@example.com`, password: "password123" })
    ).body.token as string;
    const as = { Authorization: `Bearer ${own}` };
    const ids: string[] = [];
    for (const tags of [["Doomed", "Kept"], ["Doomed"], ["Kept"]]) {
      const res = await request(app).post("/api/upload").set(as).attach("files", Buffer.from(STL), "p.stl");
      ids.push(res.body.prints[0].id);
      await request(app).post(`/api/print/${res.body.prints[0].id}/tags`).set(as).send({ tags });
    }
    await request(app).post("/api/tags/Doomed/bookmark").set(as);

    const res = await request(app).delete("/api/tags/doomed").set(as);
    expect(res.status).toBe(200);
    expect(res.body.models).toBe(2);
    const tagsOf = await Promise.all(
      ids.map(async (id) => (await request(app).get(`/api/print/${id}`).set(as)).body.tags),
    );
    expect(tagsOf).toEqual([["Kept"], [], ["Kept"]]);
    expect((await request(app).get("/api/tags/bookmarked").set(as)).body).toEqual([]);
  });
});
