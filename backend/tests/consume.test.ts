import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pauseAt, track } from "./harness/lifecycle";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import JSZip from "jszip";
import { createApp } from "../src/app";
import { IMPORT_MAX_BYTES, STORAGE } from "../src/config";
import { createPrint } from "../src/services/printCreation";
import { disputeTransactions } from "./helpers/transactions";
import { prisma } from "../src/db";
import { bootStaging } from "../src/modelFiles/staging";
import { previewImagePath } from "../src/services/previewImageService";
import { plateThumbPath } from "../src/services/printService";
import { plateAssetHome, printAssetHome } from "../src/services/modelAssets";
import {
  NOT_IMPORTED_DIR,
  consumeFolder,
  setConsumeSettings,
  startConsumeWatcher,
} from "../src/services/consumeService";

const app = createApp();
// The backend's own source, which a stack's frames are told by: a checkout's path may hold "/src/" too.
const SRC = `${path.resolve(__dirname, "../src")}/`.replace(/\\/g, "/");
const STL =
  "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
let userId: string;
let token: string;
let dir: string;

function put(rel: string, contents: string | Buffer) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents);
}

async function printsNamed(name: string) {
  return prisma.print.findMany({
    where: { userId, name },
    include: { plates: true, previewImages: true, files: true, category: true },
  });
}

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Consumer", email: `consume-${Date.now()}@example.com`, password: "password123" });
  userId = res.body.user.id;
  token = res.body.token;
  await setConsumeSettings({ userId });
});

afterAll(async () => {
  await prisma.setting.deleteMany({ where: { key: { in: ["consume_mode", "consume_user_id"] } } });
});

describe("consume folder", () => {
  it("imports each file as a model by default, recreating folders, and empties the folder", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Loose.stl", STL);
    put("Shelf/Gadgets/Clip.stl", STL);
    put("Shelf/notes.txt", "not a model");

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 2, files: 2, failed: ["Shelf/notes.txt"] });

    const [clip] = await printsNamed("Clip");
    expect(clip.category?.name).toBe("Gadgets");
    expect(clip.category?.kind).toBe("folder");
    expect((await printsNamed("Loose"))[0].categoryId).toBeNull();

    expect(fs.readdirSync(dir)).toEqual([NOT_IMPORTED_DIR]);
    expect(fs.existsSync(path.join(dir, NOT_IMPORTED_DIR, "Shelf/notes.txt"))).toBe(true);

    const notes = await request(app)
      .get("/api/notifications")
      .set({ Authorization: `Bearer ${token}` });
    expect(JSON.stringify(notes.body)).toContain("Imported 2 models from the consume folder");
  });

  it("makes a folder of model files one model, with its images as previews", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Robots/Walker/leg.stl", STL);
    put("Robots/Walker/body.stl", STL);
    put(
      "Robots/Walker/photo.jpg",
      await sharp({ create: { width: 80, height: 40, channels: 3, background: "#cc0000" } })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .withExifMerge({ IFD0: { Artist: "Consume photographer" } })
        .toBuffer(),
    );
    put("Robots/Walker/readme.pdf", "pdf");

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1, files: 4, failed: [] });
    const [walker] = await printsNamed("Walker");
    expect(walker.plates.map((p) => p.filename).toSorted()).toEqual(["body.stl", "leg.stl"]);
    expect(walker.previewImages).toHaveLength(1);
    const firstPlate = walker.plates.find((plate) => plate.filename === "body.stl")!;
    for (const file of [
      previewImagePath(walker.previewImages[0].id, await printAssetHome(walker.id)),
      plateThumbPath(firstPlate.id, await plateAssetHome(firstPlate.id)),
    ]) {
      const metadata = await sharp(file).metadata();
      expect(metadata).toMatchObject({ width: 40, height: 80, orientation: 1 });
      expect(metadata.exif?.toString("latin1")).toContain("Consume photographer");
    }
    expect(walker.files.map((f) => f.filename)).toEqual(["readme.pdf"]);
    expect(walker.category?.name).toBe("Robots");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("makes a script or CAD file a model with no plates, and sets aside a document on its own", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Hook.scad", "cube(10);");
    put("Guide.pdf", "pdf");
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: ["Guide.pdf"] });
    const [hook] = await printsNamed("Hook");
    expect([hook.plates, hook.files.map((f) => [f.filename, f.role])]).toEqual([[], [["Hook.scad", "SUPPORTING"]]]);

    await setConsumeSettings({ mode: "folder" });
    put("Bracket/Bracket.f3d", "f3d");
    put("Bracket/readme.pdf", "pdf");
    put("Notes/todo.txt", "todo");
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: ["Notes/todo.txt"] });
    const [bracket] = await printsNamed("Bracket");
    expect(bracket.plates).toEqual([]);
    expect(bracket.files.map((f) => f.filename).toSorted()).toEqual(["Bracket.f3d", "readme.pdf"]);
  });

  it("unpacks a zip as a folder named after it", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const zip = new JSZip();
    zip.file("a.stl", STL);
    zip.file("b.stl", STL);
    put("Zipped Model.zip", await zip.generateAsync({ type: "nodebuffer" }));

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect((await printsNamed("Zipped Model"))[0].plates).toHaveLength(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("keeps a picture it can't show in its folder within the model, in folder mode", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Frog/frog.stl", STL);
    put("Frog/photos/broken.png", "not a picture");

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, files: 2, failed: [] });
    const [frog] = await printsNamed("Frog");
    expect(frog.files.map((f) => [f.folder, f.filename])).toEqual([["photos", "broken.png"]]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("imports both files two zips bring to one path, in folder mode", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    for (const name of ["First.zip", "Second.zip"]) {
      const zip = new JSZip();
      // Each holds one folder, which it unpacks into rather than into a folder of its own name.
      zip.file("Rover/body.stl", `solid ${name} endsolid`);
      put(name, await zip.generateAsync({ type: "nodebuffer" }));
    }

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, files: 2, failed: [] });
    expect((await printsNamed("Rover"))[0].plates).toHaveLength(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("unpacks a zip's files and passes over a link stored beside them, never reading it", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const zip = new JSZip();
    zip.file("a.stl", STL);
    // A Unix symbolic link: its mode in the attributes' top half, its "contents" the path it points at.
    zip.file("b.stl", "/etc/passwd", { unixPermissions: 0o120777 });
    put("Zip With Link.zip", await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }));

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect((await printsNamed("Zip With Link"))[0].plates.map((plate) => plate.filename)).toEqual(["a.stl"]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("saves nothing twice when a run is cut off after its models were saved, a zip feeding several included", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("Cut A.stl", STL);
    zip.file("Cut B.stl", STL);
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    // Whole milliseconds, so the copy put back below is found as the same source.
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = () => {
      put("Cut.zip", bytes);
      fs.utimesSync(path.join(dir, "Cut.zip"), when, when);
    };
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 2, failed: [] });
    // As a stop after the models' commits but before the zip went leaves it: the next run finds both saved.
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Cut " } } })).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("saves nothing twice when a run stops part-way through removing a folder's files, but saves a file changed since", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = (rel: string, body: string) => {
      put(rel, body);
      fs.utimesSync(path.join(dir, rel), when, when);
    };
    drop("Halfway/one.stl", STL);
    drop("Halfway/two.stl", STL.replace("solid t", "solid u"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    // As a stop after the commit leaves it, with one of the folder's files not yet removed.
    drop("Halfway/two.stl", STL.replace("solid t", "solid u"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Halfway" } } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
    // The same name, size and time, but other bytes: a new file, saved.
    drop("Halfway/two.stl", STL.replace("solid t", "solid v"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
  });

  it("adds a folder's pictures to its saved model when a run stopped before it added them", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3366aa" } })
      .png()
      .toBuffer();
    const drop = (rel: string, body: string | Buffer) => {
      put(rel, body);
      fs.utimesSync(path.join(dir, rel), when, when);
    };
    drop("Pictured/part.stl", STL.replace("solid t", "solid p"));
    drop("Pictured/photo.png", photo);
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const [model] = await printsNamed("Pictured");
    await prisma.previewImage.deleteMany({ where: { printId: model.id } });
    // As a stop after the model's commit, before its picture went in, leaves it.
    drop("Pictured/photo.png", photo);
    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Pictured" } } })).toBe(1);
    expect(await prisma.previewImage.count({ where: { printId: model.id } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("imports again a file whose model was deleted after a run that saved it stopped before removing it", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const drop = () => {
      put("Deleted Since.stl", STL.replace("solid t", "solid w"));
      fs.utimesSync(path.join(dir, "Deleted Since.stl"), when, when);
    };
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 1 });
    const [first] = await printsNamed("Deleted Since");
    await request(app).delete(`/api/print/${first.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    drop();
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(await printsNamed("Deleted Since")).toHaveLength(1);
  });

  it("keeps a folder's second sliced file beside its first, which becomes the prepared print", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Sliced Two/part.stl", STL);
    put("Sliced Two/a.gcode", "; first\n");
    put("Sliced Two/b.gcode", "; second\n");

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const [model] = await printsNamed("Sliced Two");
    expect(model.files.map((file) => [file.filename, file.role]).toSorted()).toEqual([
      ["a.gcode", "PREPARED"],
      ["b.gcode", "SUPPORTING"],
    ]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("unpacks a zip whose paths start with ./, as macOS tar -a writes them", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("./Dotted/hull.stl", STL);
    zip.file("./Dotted/Parts/mast.stl", STL);
    put("dotted.zip", await zip.generateAsync({ type: "nodebuffer" }));

    expect(await consumeFolder(dir)).toMatchObject({ models: 2, files: 2, failed: [] });
    expect((await printsNamed("hull"))[0].category?.name).toBe("Dotted");
    expect((await printsNamed("mast"))[0].category?.name).toBe("Parts");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("packs each zip's scene with that zip's files, though another zip holds the same paths", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "mesh.bin" }] });
    const zips = [
      { zipName: "One.zip", sceneName: "kit/one.gltf", model: "one", bin: Buffer.from([1, 1, 1, 1]) },
      { zipName: "Two.zip", sceneName: "kit/two.gltf", model: "two", bin: Buffer.from([2, 2, 2, 2]) },
    ];
    for (const { zipName, sceneName, bin } of zips) {
      const zip = new JSZip();
      zip.file(sceneName, scene);
      zip.file("kit/mesh.bin", bin);
      put(zipName, await zip.generateAsync({ type: "nodebuffer" }));
    }
    expect(await consumeFolder(dir)).toMatchObject({ models: 2, failed: [] });
    expect(fs.readdirSync(dir)).toEqual([]);
    // Each .glb's binary chunk (after the header and the JSON chunk) is its own zip's buffer.
    for (const { model, bin } of zips) {
      const [print] = await printsNamed(model);
      const glb = fs.readFileSync(path.join(STORAGE, print.plates[0].storagePath));
      const binAt = 20 + glb.readUInt32LE(12);
      expect(glb.subarray(binAt + 8, binAt + 8 + bin.length)).toEqual(bin);
    }
  });

  it("sets each zip's scene that couldn't be packed aside with its own files, though another's has the same paths", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    // Each names a buffer neither zip holds, so neither packs.
    const scene = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [
        { byteLength: 4, uri: "mesh.bin" },
        { byteLength: 4, uri: "missing.bin" },
      ],
    });
    const bins = [Buffer.from([1, 1, 1, 1]), Buffer.from([2, 2, 2, 2])];
    for (const [at, bin] of bins.entries()) {
      const zip = new JSZip();
      zip.file("kit/part.gltf", scene);
      zip.file("kit/mesh.bin", bin);
      put(`Scene${at}.zip`, await zip.generateAsync({ type: "nodebuffer" }));
    }
    const result = await consumeFolder(dir);
    expect(result.failed).toHaveLength(4);
    // One where it was, the other in a folder of its own, each scene beside its own buffer under the name it gives.
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    expect(fs.readdirSync(aside).toSorted()).toEqual(["kit", "part"]);
    expect(fs.readdirSync(path.join(aside, "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
    expect(fs.readdirSync(path.join(aside, "part", "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
    const kept = [path.join(aside, "kit", "mesh.bin"), path.join(aside, "part", "kit", "mesh.bin")].map((file) =>
      fs.readFileSync(file),
    );
    expect(kept.toSorted(Buffer.compare)).toEqual(bins);
  });

  /** A zip holding kit/part.gltf, which names kit/mesh.bin and a buffer it lacks, so it isn't packed. */
  const unpackableScene = async (zipName: string, bin: Buffer) => {
    const scene = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [
        { byteLength: 4, uri: "mesh.bin" },
        { byteLength: 4, uri: "missing.bin" },
      ],
    });
    const zip = new JSZip();
    zip.file("kit/part.gltf", scene);
    zip.file("kit/mesh.bin", bin);
    put(zipName, await zip.generateAsync({ type: "nodebuffer" }));
  };

  /** Runs `hook` with each place a file is set aside at, before or after it's put there: by a link, or a copy where
   *  the link is refused (one placement, so a `before` hook runs once for it). */
  const whileSettingAside = (when: "before" | "after", hook: (to: string) => void) => {
    const aside = path.join(dir, NOT_IMPORTED_DIR) + path.sep;
    const link = fsp.link;
    const copyFile = fsp.copyFile;
    const linkRefused = new Set<string>();
    const linking = vi.spyOn(fsp, "link").mockImplementation((async (...args: unknown[]) => {
      const to = String(args[1]);
      if (!to.startsWith(aside)) return Reflect.apply(link, fsp, args);
      if (when === "before") hook(to);
      try {
        await Reflect.apply(link, fsp, args);
      } catch (err) {
        if (!["EEXIST", "ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) linkRefused.add(to);
        throw err;
      }
      if (when === "after") hook(to);
    }) as never);
    const copying = vi.spyOn(fsp, "copyFile").mockImplementation((async (...args: unknown[]) => {
      const to = String(args[1]);
      if (!to.startsWith(aside)) return Reflect.apply(copyFile, fsp, args);
      if (when === "before" && !linkRefused.delete(to)) hook(to);
      await Reflect.apply(copyFile, fsp, args);
      if (when === "after") hook(to);
    }) as never);
    return {
      mockRestore: () => {
        linking.mockRestore();
        copying.mockRestore();
      },
    };
  };

  it("sets a scene aside in a folder of its own when a file stands where its folder goes", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    fs.mkdirSync(aside);
    fs.writeFileSync(path.join(aside, "kit"), "a file where the folder goes");
    await unpackableScene("Blocked.zip", Buffer.from([4, 4, 4, 4]));
    expect((await consumeFolder(dir)).failed).toHaveLength(2);
    expect(fs.readFileSync(path.join(aside, "kit"), "utf8")).toBe("a file where the folder goes");
    expect(fs.readdirSync(path.join(aside, "part", "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
    expect(fs.existsSync(path.join(dir, "Blocked.zip"))).toBe(false);
  });

  it("keeps a zip whose scene can't be set aside anywhere, for the next run", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    fs.writeFileSync(path.join(dir, NOT_IMPORTED_DIR), "a file where the folder goes");
    await unpackableScene("Kept.zip", Buffer.from([5, 5, 5, 5]));
    const result = await consumeFolder(dir);
    // Nothing of the scene counted as set aside (the file in the way is itself an item the run can't place).
    expect(result.failed.filter((rel) => rel.startsWith("kit/"))).toEqual([]);
    expect(result.kept).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dir, "Kept.zip"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, NOT_IMPORTED_DIR), "utf8")).toBe("a file where the folder goes");
  });

  it("never sets a scene's file aside over one put in its place as the scene goes aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    await unpackableScene("Raced.zip", Buffer.from([6, 6, 6, 6]));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // Once the scene is set aside, a buffer is put back by hand where its own is about to go.
    const racing = whileSettingAside("after", (to) => {
      if (to === path.join(aside, "kit", "part.gltf")) {
        fs.writeFileSync(path.join(aside, "kit", "mesh.bin"), "put back by hand");
      }
    });
    try {
      expect((await consumeFolder(dir)).failed).toHaveLength(2);
    } finally {
      racing.mockRestore();
    }
    // Left as it was, and the scene, taken back from beside it, in a folder of its own with its own buffer.
    expect(fs.readdirSync(path.join(aside, "kit"))).toEqual(["mesh.bin"]);
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"), "utf8")).toBe("put back by hand");
    expect(fs.readFileSync(path.join(aside, "part", "kit", "mesh.bin"))).toEqual(Buffer.from([6, 6, 6, 6]));
  });

  it("sets a packed scene that isn't saved aside beside its buffer, though a scene that wasn't packed took it elsewhere", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file(
      "kit/bad.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { byteLength: 4, uri: "mesh.bin" },
          { byteLength: 4, uri: "missing.bin" },
        ],
      }),
    );
    zip.file(
      "kit/good.gltf",
      JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "mesh.bin" }] }),
    );
    zip.file("kit/mesh.bin", Buffer.from([7, 7, 7, 7]));
    put("Shared.zip", await zip.generateAsync({ type: "nodebuffer" }));
    // The scene that isn't packed can't go where it was, so it and its copy of the buffer go in a folder of their own.
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    fs.mkdirSync(path.join(aside, "kit"), { recursive: true });
    fs.writeFileSync(path.join(aside, "kit", "bad.gltf"), "an earlier one");
    // The packed scene's save fails on a full disk.
    const callerOf = () =>
      (new Error().stack ?? "").split("\n").find((line) => line.replace(/\\/g, "/").includes(SRC)) ?? "";
    const copyFile = fsp.copyFile;
    const full = vi.spyOn(fsp, "copyFile").mockImplementation(((...args: unknown[]) => {
      if (!callerOf().includes("checkedCopy")) return Reflect.apply(copyFile, fsp, args);
      return Promise.reject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
    }) as never);
    try {
      await consumeFolder(dir);
    } finally {
      full.mockRestore();
    }
    expect(fs.readdirSync(path.join(aside, "bad", "kit")).toSorted()).toEqual(["bad.gltf", "mesh.bin"]);
    expect(fs.readdirSync(path.join(aside, "kit")).toSorted()).toEqual(["bad.gltf", "good.gltf", "mesh.bin"]);
    expect(fs.readFileSync(path.join(aside, "kit", "bad.gltf"), "utf8")).toBe("an earlier one");
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"))).toEqual(Buffer.from([7, 7, 7, 7]));
  });

  it("never takes back a scene's file that was replaced as it went aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    await unpackableScene("Replaced.zip", Buffer.from([9, 9, 9, 9]));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // Once the scene is copied aside and known as its copy, it's replaced by hand, and a buffer is put where its own
    // is about to go.
    const lstat = fsp.lstat;
    const scene = path.join(aside, "kit", "part.gltf");
    let replaced = false;
    const racing = vi.spyOn(fsp, "lstat").mockImplementation((async (...args: unknown[]) => {
      const found = await Reflect.apply(lstat, fsp, args);
      if (String(args[0]) === scene && !replaced) {
        replaced = true;
        fs.writeFileSync(`${scene}.new`, "replaced by hand");
        fs.renameSync(`${scene}.new`, scene);
        fs.writeFileSync(path.join(aside, "kit", "mesh.bin"), "put back by hand");
      }
      return found;
    }) as never);
    try {
      expect((await consumeFolder(dir)).failed).toHaveLength(2);
    } finally {
      racing.mockRestore();
    }
    // Both left as they were put, and the scene in a folder of its own.
    expect(fs.readFileSync(path.join(aside, "kit", "part.gltf"), "utf8")).toBe("replaced by hand");
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"), "utf8")).toBe("put back by hand");
    expect(fs.readdirSync(path.join(aside, "part", "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
  });

  it("never takes back a file put in a scene's file's place before it was looked at", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    await unpackableScene("Swapped.zip", Buffer.from([3, 3, 3, 3]));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // Once the scene is put aside, before it's looked at: replaced by hand, and a buffer put where its own goes.
    const lstat = fsp.lstat;
    const scene = path.join(aside, "kit", "part.gltf");
    let replaced = false;
    const racing = vi.spyOn(fsp, "lstat").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === scene && !replaced) {
        replaced = true;
        fs.writeFileSync(`${scene}.new`, "replaced by hand");
        fs.renameSync(`${scene}.new`, scene);
        fs.writeFileSync(path.join(aside, "kit", "mesh.bin"), "put back by hand");
      }
      return Reflect.apply(lstat, fsp, args);
    }) as never);
    try {
      expect((await consumeFolder(dir))?.failed).toHaveLength(2);
    } finally {
      racing.mockRestore();
    }
    expect(replaced).toBe(true);
    expect(fs.readFileSync(scene, "utf8")).toBe("replaced by hand");
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"), "utf8")).toBe("put back by hand");
    expect(fs.readdirSync(path.join(aside, "part", "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
  });

  it("sets a scene aside once, though an earlier run set the same files aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    await unpackableScene("Again.zip", Buffer.from([4, 4, 4, 4]));
    expect((await consumeFolder(dir))?.failed).toHaveLength(2);
    // The same zip again, as a run that kept it (another of its scenes couldn't go aside) finds it: its files already
    // there, with their bytes.
    await unpackableScene("Again.zip", Buffer.from([4, 4, 4, 4]));
    expect((await consumeFolder(dir))?.failed).toHaveLength(2);
    expect(fs.readdirSync(aside)).toEqual(["kit"]);
    expect(fs.readdirSync(path.join(aside, "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
    expect(fs.existsSync(path.join(dir, "Again.zip"))).toBe(false);
  });

  it("sets a scene aside anew when a file already there is replaced as its bytes are read", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    await unpackableScene("Again.zip", Buffer.from([5, 5, 5, 5]));
    expect((await consumeFolder(dir))?.failed).toHaveLength(2);
    await unpackableScene("Again.zip", Buffer.from([5, 5, 5, 5]));
    // The buffer already there, once it's opened to tell whether it serves: replaced by hand.
    const open = fsp.open;
    const there = path.join(aside, "kit", "mesh.bin");
    let replaced = false;
    const racing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle: unknown = await Reflect.apply(open, fsp, args);
      if (String(args[0]) === there && !replaced) {
        replaced = true;
        fs.writeFileSync(`${there}.new`, "replaced by hand");
        fs.renameSync(`${there}.new`, there);
      }
      return handle;
    }) as never);
    try {
      expect((await consumeFolder(dir))?.failed).toHaveLength(2);
    } finally {
      racing.mockRestore();
    }
    expect(replaced).toBe(true);
    expect(fs.readFileSync(there, "utf8")).toBe("replaced by hand");
    expect(fs.readdirSync(path.join(aside, "part", "kit")).toSorted()).toEqual(["mesh.bin", "part.gltf"]);
  });

  it("never reuses a file this run set aside for another zip's scene, which a rollback may take back", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const scene = (bin: string) =>
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { byteLength: 4, uri: bin },
          { byteLength: 4, uri: "missing.bin" },
        ],
      });
    // A.zip holds two scenes, one of which can't go aside, so the other waits with it; B.zip holds the first again,
    // file for file.
    const first = new JSZip();
    first.file("kit/a.gltf", scene("a.bin"));
    first.file("kit/a.bin", Buffer.from([1, 1, 1, 1]));
    first.file("kit/b.gltf", scene("b.bin"));
    first.file("kit/b.bin", Buffer.from([2, 2, 2, 2]));
    put("A.zip", await first.generateAsync({ type: "nodebuffer" }));
    const second = new JSZip();
    second.file("kit/a.gltf", scene("a.bin"));
    second.file("kit/a.bin", Buffer.from([1, 1, 1, 1]));
    put("B.zip", await second.generateAsync({ type: "nodebuffer" }));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    const lstat = fsp.lstat;
    const vanishing = path.join(aside, "kit", "b.gltf");
    let vanished = false;
    const racing = vi.spyOn(fsp, "lstat").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === vanishing && !vanished) {
        vanished = true;
        fs.rmSync(vanishing);
      }
      return Reflect.apply(lstat, fsp, args);
    }) as never);
    try {
      await consumeFolder(dir);
    } finally {
      racing.mockRestore();
    }
    expect(vanished).toBe(true);
    expect([fs.existsSync(path.join(dir, "A.zip")), fs.existsSync(path.join(dir, "B.zip"))]).toEqual([true, false]);
    // B's scene, whole, somewhere under Not imported.
    const scenes = fs
      .readdirSync(aside, { recursive: true })
      .map(String)
      .filter((rel) => path.basename(rel) === "a.gltf");
    expect(scenes).toHaveLength(1);
    expect(fs.readFileSync(path.join(aside, path.dirname(scenes[0]), "a.bin"))).toEqual(Buffer.from([1, 1, 1, 1]));
  });

  it("copies a buffer two scenes share aside again for the second when the first one's copy was moved away", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const scene = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [
        { byteLength: 4, uri: "mesh.bin" },
        { byteLength: 4, uri: "missing.bin" },
      ],
    });
    const zip = new JSZip();
    zip.file("kit/a.gltf", scene);
    zip.file("kit/b.gltf", scene);
    zip.file("kit/mesh.bin", Buffer.from([8, 8, 8, 8]));
    put("Twice.zip", await zip.generateAsync({ type: "nodebuffer" }));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // As the second scene goes aside, the first one's buffer is moved away by hand.
    let scenes = 0;
    const moving = whileSettingAside("before", (to) => {
      if (to.endsWith(".gltf") && ++scenes === 2) {
        fs.renameSync(path.join(aside, "kit", "mesh.bin"), path.join(aside, "moved.bin"));
      }
    });
    try {
      await consumeFolder(dir);
    } finally {
      moving.mockRestore();
    }
    expect(fs.readdirSync(path.join(aside, "kit")).toSorted()).toEqual(["a.gltf", "b.gltf", "mesh.bin"]);
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"))).toEqual(Buffer.from([8, 8, 8, 8]));
    expect(fs.existsSync(path.join(dir, "Twice.zip"))).toBe(false);
  });

  it("sets none of a zip's scenes aside while one can't be, and each once when the next run can", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const scene = (bin: string) =>
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { byteLength: 4, uri: bin },
          { byteLength: 4, uri: "missing.bin" },
        ],
      });
    const zip = new JSZip();
    zip.file("kit/a.gltf", scene("a.bin"));
    zip.file("kit/a.bin", Buffer.from([1, 1, 1, 1]));
    zip.file("kit/b.gltf", scene("b.bin"));
    zip.file("kit/b.bin", Buffer.from([2, 2, 2, 2]));
    put("Both.zip", await zip.generateAsync({ type: "nodebuffer" }));
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // One scene's file, once placed, is gone before it's looked at: that scene isn't aside, so neither is the other.
    const lstat = fsp.lstat;
    const vanishing = path.join(aside, "kit", "b.gltf");
    let vanished = false;
    const racing = vi.spyOn(fsp, "lstat").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === vanishing && !vanished) {
        vanished = true;
        fs.rmSync(vanishing);
      }
      return Reflect.apply(lstat, fsp, args);
    }) as never);
    let first: Awaited<ReturnType<typeof consumeFolder>>;
    try {
      first = await consumeFolder(dir);
    } finally {
      racing.mockRestore();
    }
    expect(vanished).toBe(true);
    expect(first?.failed).toEqual([]);
    expect(fs.existsSync(path.join(dir, "Both.zip"))).toBe(true);
    expect(fs.readdirSync(aside, { recursive: true }).filter((rel) => String(rel).includes("."))).toEqual([]);
    // The next run sets both aside, each once and where it was in the zip.
    expect((await consumeFolder(dir))?.failed.toSorted()).toEqual([
      "kit/a.bin",
      "kit/a.gltf",
      "kit/b.bin",
      "kit/b.gltf",
    ]);
    expect(fs.readdirSync(aside)).toEqual(["kit"]);
    expect(fs.readdirSync(path.join(aside, "kit")).toSorted()).toEqual(["a.bin", "a.gltf", "b.bin", "b.gltf"]);
    expect(fs.existsSync(path.join(dir, "Both.zip"))).toBe(false);
  });

  it("keeps what's written to a scene's file before its original goes, set aside as the same file", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put(
      "kit/part.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { byteLength: 4, uri: "mesh.bin" },
          { byteLength: 4, uri: "missing.bin" },
        ],
      }),
    );
    const source = path.join(dir, "kit", "mesh.bin");
    put("kit/mesh.bin", Buffer.from([1, 1, 1, 1]));
    // Whether this disk makes links: a copy, where it doesn't, keeps the bytes it was set aside with.
    let links = true;
    try {
      fs.linkSync(source, `${source}.probe`);
      fs.rmSync(`${source}.probe`);
    } catch {
      links = false;
    }
    fs.utimesSync(source, 1_700_000_000, 1_700_000_000);
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    // Once it's aside, its original is written to in place, same size, its modified time put back.
    const writing = whileSettingAside("after", (to) => {
      if (to !== path.join(aside, "kit", "mesh.bin")) return;
      fs.writeFileSync(source, Buffer.from([2, 2, 2, 2]), { flag: "r+" });
      fs.utimesSync(source, 1_700_000_000, 1_700_000_000);
    });
    try {
      expect((await consumeFolder(dir))?.failed.toSorted()).toEqual(["kit/mesh.bin", "kit/part.gltf"]);
    } finally {
      writing.mockRestore();
    }
    expect(fs.existsSync(source)).toBe(false);
    expect(fs.readFileSync(path.join(aside, "kit", "mesh.bin"))).toEqual(
      Buffer.from(links ? [2, 2, 2, 2] : [1, 1, 1, 1]),
    );
  });

  it("packs a scene in a folder with a file beside it that it names in a folder of its own", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const scene = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: 4, uri: "resources/mesh.bin" }],
    });
    const zip = new JSZip();
    zip.file("kit/beside.gltf", scene);
    zip.file("kit/mesh.bin", Buffer.from([3, 3, 3, 3]));
    put("Kit.zip", await zip.generateAsync({ type: "nodebuffer" }));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const [print] = await printsNamed("beside");
    const glb = fs.readFileSync(path.join(STORAGE, print.plates[0].storagePath));
    const binAt = 20 + glb.readUInt32LE(12);
    expect(glb.subarray(binAt + 8, binAt + 12)).toEqual(Buffer.from([3, 3, 3, 3]));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("picks up files dropped into a watched folder once they stop changing", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    startConsumeWatcher(dir);
    put("Dropped.stl", STL);
    for (let i = 0; i < 40 && fs.existsSync(path.join(dir, "Dropped.stl")); i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(fs.existsSync(path.join(dir, "Dropped.stl"))).toBe(false);
    expect(await printsNamed("Dropped")).toHaveLength(1);
  }, 20000);

  it("leaves a file written over while it was imported for the next run, rather than remove the new bytes", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Rewritten!.stl", STL);
    // A slicer's export over the same name once its first bytes are copied for the save. A "!" in the name, as a zip's
    // entries have in their sources, doesn't make it one of the run's own copies. Matched by caller, not by a pause at
    // the commit: another test's model, rendered meanwhile, commits too.
    const callerOf = () =>
      (new Error().stack ?? "").split("\n").find((line) => line.replace(/\\/g, "/").includes(SRC)) ?? "";
    const copyFile = fsp.copyFile;
    const rewrite = vi.spyOn(fsp, "copyFile").mockImplementation((async (...args: unknown[]) => {
      const fromSave = callerOf().includes("checkedCopy");
      await Reflect.apply(copyFile, fsp, args);
      if (fromSave && String(args[0]).endsWith("Rewritten!.stl")) {
        rewrite.mockRestore();
        put("Rewritten!.stl", `${STL}\n`);
      }
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 1 });
    } finally {
      rewrite.mockRestore();
    }
    expect(fs.readFileSync(path.join(dir, "Rewritten!.stl"), "utf8")).toBe(`${STL}\n`);

    // The next run imports it as what it is now.
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Rewritten" } } })).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("removes only the file it looked at, so one written to its path while it's removed stays", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Raced.stl", STL);
    const stat = fsp.stat;
    // The look before the removal: a slicer's export lands on the same name just then.
    const spy = vi.spyOn(fsp, "stat").mockImplementation(async (...args: Parameters<typeof fsp.stat>) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      const result = await stat(...args);
      if (caller.includes("removeAsFound")) {
        spy.mockRestore();
        put("Raced.stl", `${STL}\n`);
      }
      return result;
    });
    try {
      // Kept for the next run, which the watcher comes back for.
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(path.join(dir, "Raced.stl"), "utf8")).toBe(`${STL}\n`);
    expect(fs.readdirSync(dir)).toEqual(["Raced.stl"]);
  });

  it("puts a changed file back beside a newer one, and back where it was when a stop left it aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Twice/part.stl", STL);
    put("Twice/job.gcode.3mf", "sliced");
    const stat = fsp.stat;
    // Written to in place as it's taken aside, and a new one at its name.
    const spy = vi.spyOn(fsp, "stat").mockImplementation(async (...args: Parameters<typeof fsp.stat>) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      if (caller.includes("removeAsFound") && String(args[0]).endsWith("job.gcode.3mf")) {
        spy.mockRestore();
        fs.appendFileSync(String(args[0]), "\n");
        put("Twice/job.gcode.3mf", "sliced again");
      }
      return stat(...args);
    });
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 1 });
    } finally {
      spy.mockRestore();
    }
    // Numbered as a second file of a name is, its compound extension whole.
    expect(fs.readdirSync(path.join(dir, "Twice")).toSorted()).toEqual(["job (2).gcode.3mf", "job.gcode.3mf"]);
    expect(fs.readFileSync(path.join(dir, "Twice/job.gcode.3mf"), "utf8")).toBe("sliced again");

    // What a stop left aside goes back to its path, and in.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    dir = other;
    put(".thingport-removing/0123456789abcdef/Left/Behind.stl", STL);
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("finishes a put-back a stop cut off, and removes a saved file a stop left aside, newer file at its name or not", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    // Linked back to its name, the file aside not yet removed: the same file under two names.
    put(".thingport-removing/0123456789abcdef/Linked.stl", STL);
    fs.linkSync(path.join(dir, ".thingport-removing/0123456789abcdef/Linked.stl"), path.join(dir, "Linked.stl"));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Linked" } } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);

    // Saved, then a stop before the file aside went; a newer one has its name since.
    put("Saved.stl", STL);
    const rm = fsp.rm;
    const spy = vi.spyOn(fsp, "rm").mockImplementation(async (...args: Parameters<typeof fsp.rm>) => {
      if (String(args[0]).includes(".thingport-removing")) return;
      return rm(...args);
    });
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    } finally {
      spy.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual([".thingport-removing"]);
    put("Saved.stl", `${STL}\n`);
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    // The first and the newer one: the one left aside wasn't saved again under another name.
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Saved" } } })).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);

    // A zip whose entries were saved, left aside by a stop, a newer zip at its name: it waits in Not imported.
    const bundle = async (stl: string) => {
      const zip = new JSZip();
      zip.file("Recovered clip.stl", stl);
      return zip.generateAsync({ type: "nodebuffer" });
    };
    put("Bundle.zip", await bundle(STL));
    const rmZip = vi.spyOn(fsp, "rm").mockImplementation(async (...args: Parameters<typeof fsp.rm>) => {
      if (String(args[0]).includes(".thingport-removing")) return;
      return rm(...args);
    });
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    } finally {
      rmZip.mockRestore();
    }
    put("Bundle.zip", await bundle(`${STL}\n`));
    expect(await consumeFolder(dir)).toMatchObject({ models: 1 });
    expect(await prisma.print.count({ where: { userId, name: { startsWith: "Recovered clip" } } })).toBe(2);
    expect(fs.readdirSync(path.join(dir, NOT_IMPORTED_DIR))).toEqual(["Bundle.zip"]);
  });

  it("counts a model saved before its create answered with an error, rather than set its file aside", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Answered.stl", STL);
    // The create's last read, after its commit, fails: the model and its plates, read in one snapshot.
    const failing = disputeTransactions({ caller: "createPrint", outcome: "fails" });
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
      expect(failing.unconsumed()).toEqual([]);
    } finally {
      failing.mockRestore();
    }
    expect(await printsNamed("Answered")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("keeps a zip written over while its entries were imported, and imports what it holds now next time", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zipOf = async (name: string) => {
      const zip = new JSZip();
      zip.file(name, STL);
      return zip.generateAsync({ type: "nodebuffer" });
    };
    put("Swapped.zip", await zipOf("Before.stl"));
    const committing = pauseAt("commit:journal");
    const run = track(consumeFolder(dir));
    try {
      await committing.reachedBy(run);
      put("Swapped.zip", await zipOf("Replacement.stl"));
    } finally {
      committing.release();
    }
    expect(await run).toMatchObject({ models: 1, failed: [], kept: 1 });
    expect(fs.readdirSync(dir)).toEqual(["Swapped.zip"]);

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 0 });
    expect(await printsNamed("Replacement")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("keeps a zip whose entry's save hasn't settled, without its own copy of the entry, and imports it next time", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    const zip = new JSZip();
    zip.file("Pending.stl", STL);
    put("Pending.zip", await zip.generateAsync({ type: "nodebuffer" }));
    const staged = async () => fs.readdirSync(await bootStaging()).filter((name) => name.startsWith("consume-"));
    const before = await staged();
    // Its copy for the create fails on a full disk, and its operation reads as still running: its outcome isn't known
    // yet. Matched by caller, as another test's model, rendered meanwhile, places files and commits too.
    const callerOf = () =>
      (new Error().stack ?? "").split("\n").find((line) => line.replace(/\\/g, "/").includes(SRC)) ?? "";
    const copyFile = fsp.copyFile;
    const full = vi.spyOn(fsp, "copyFile").mockImplementation(((...args: unknown[]) => {
      if (!callerOf().includes("checkedCopy")) return Reflect.apply(copyFile, fsp, args);
      return Promise.reject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
    }) as never);
    const findUnique = prisma.modelOperation.findUnique;
    const running = vi.spyOn(prisma.modelOperation, "findUnique").mockImplementation(((...args: unknown[]) => {
      if (callerOf().includes("createOutcome")) return Promise.resolve({ status: "RUNNING", printId: null });
      return Reflect.apply(findUnique, prisma.modelOperation, args);
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: [], kept: 1 });
    } finally {
      full.mockRestore();
      running.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(["Pending.zip"]);
    expect(await staged()).toEqual(before);

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 0 });
    expect(await printsNamed("Pending")).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("sets aside a folder whose model couldn't be created, leaving no half-made model", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "folder" });
    put("Broken/a.stl", STL);
    put("Broken/b.stl", STL);
    fs.chmodSync(path.join(dir, "Broken/b.stl"), 0o000);

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 0, failed: ["Broken/a.stl", "Broken/b.stl"] });
    expect(await printsNamed("Broken")).toHaveLength(0);
    expect(fs.readdirSync(path.join(dir, NOT_IMPORTED_DIR, "Broken")).toSorted()).toEqual(["a.stl", "b.stl"]);
  });

  it("sets aside files over the import size limit", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "consume-"));
    await setConsumeSettings({ mode: "separate" });
    put("Huge.stl", "");
    // Sparse, so it takes no real disk space.
    fs.truncateSync(path.join(dir, "Huge.stl"), IMPORT_MAX_BYTES + 1);

    expect(await consumeFolder(dir)).toMatchObject({ models: 0, failed: ["Huge.stl"] });
    expect(await printsNamed("Huge")).toHaveLength(0);
  });
});

describe("createPrint", () => {
  it("removes a half-created print when a later plate fails", async () => {
    const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "plates-")), "first.stl");
    fs.writeFileSync(src, STL);
    await expect(
      createPrint(userId, { title: "Half made" }, "Half made", [
        { filename: "first.stl", copyFromPath: src },
        { filename: "second.stl", copyFromPath: `${src}.missing` },
      ]),
    ).rejects.toThrow(/ENOENT/);
    expect(await printsNamed("Half made")).toHaveLength(0);
    expect(await prisma.plate.count({ where: { print: { userId, name: "Half made" } } })).toBe(0);
    expect(fs.existsSync(src)).toBe(true);
  });
});

describe("consume settings routes", () => {
  let adminToken: string;

  beforeAll(async () => {
    const email = `consume-admin-${Date.now()}@example.com`;
    const res = await request(app).post("/api/register").send({ displayName: "Admin", email, password: "password123" });
    await prisma.user.update({ where: { id: res.body.user.id }, data: { role: "ADMIN" } });
    // Tokens carry the role from when they were issued.
    adminToken = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;
  });

  it("is admin-only", async () => {
    const res = await request(app)
      .get("/api/settings/consume")
      .set({ Authorization: `Bearer ${token}` });
    expect(res.status).toBe(403);
  });

  it("reports and saves the mode and owner", async () => {
    const admin = { Authorization: `Bearer ${adminToken}` };
    const res = await request(app).patch("/api/settings/consume").set(admin).send({ mode: "folder", user_id: userId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mode: "folder", user_id: userId, not_imported_dir: NOT_IMPORTED_DIR });
    expect(typeof res.body.available).toBe("boolean");
    expect((await request(app).get("/api/settings/consume").set(admin)).body.mode).toBe("folder");
  });

  it("rejects an unknown mode or user", async () => {
    const admin = { Authorization: `Bearer ${adminToken}` };
    expect((await request(app).patch("/api/settings/consume").set(admin).send({ mode: "zip" })).status).toBe(400);
    expect((await request(app).patch("/api/settings/consume").set(admin).send({ user_id: "nope" })).status).toBe(400);
  });
});
