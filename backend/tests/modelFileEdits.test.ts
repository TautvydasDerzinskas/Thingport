import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { STORAGE } from "../src/config";
import { mismatchedFiles } from "../src/modelFiles/journal";
import JSZip from "jszip";
import { outcomeUnknown } from "../src/services/modelFileEdits";
import { HttpError } from "../src/utils/fileUtils";
import { inspectPreparedPrint } from "../src/services/preparedPrint";
import { addPlatesToPrint, createPrint, factsMoved, factsStill } from "../src/services/printCreation";
import {
  getStorageTemplate,
  plateStoragePathFor,
  printFileStoragePathFor,
  setStorageTemplate,
} from "../src/services/printService";
import { deletePreparedFile, saveFile, saveFileFromTemp } from "../src/services/printFileService";
import { checkLibraryInvariants, faults, hits, pauseAt, useStorageKit, type KitUser } from "./harness";
import { rewriteKeepingTime } from "./helpers/rewriteInPlace";
import { disputeTransactions } from "./helpers/transactions";
import { withModel } from "../src/modelFiles/lane";

// A model's files one request at a time: POST /print/:id/files adds many, each where its kind says and answered on its
// own; PATCH renames any of them or changes what it is to the model (D4-J, D4-L, D4-O).

const app = createApp();
const kit = useStorageKit(app);
// The backend's own source, which a stack's frames are told by: a checkout's path may hold "/src/" too.
const SRC = `${path.resolve(__dirname, "../src")}/`.replace(/\\/g, "/");
let owner: KitUser;
let dir: string;

beforeAll(async () => {
  owner = await kit.user();
  dir = kit.tempStorage();
});

// Every scenario leaves the library as the storage rules have it.
afterEach(async () => {
  const broken = await checkLibraryInvariants(kit.scope());
  if (broken.length) throw new Error(`The library breaks its rules: ${JSON.stringify(broken)}`);
});

/** A model of the owner's with one plate, own.stl. */
async function model() {
  const made = await kit.model(owner, { plates: ["own.stl"] });
  return { print: made.print, plate: made.plates[0] };
}

const auth = () => ({ Authorization: `Bearer ${owner.token}` });

function add(printId: string, files: [name: string, contents: string | Buffer][], fields: Record<string, string> = {}) {
  let req = request(app).post(`/api/print/${printId}/files`).set(auth());
  for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
  for (const [name, contents] of files) req = req.attach("files", Buffer.from(contents), name);
  return req;
}

/** Runs `run` with every .glb a scene is packed to failing to be written, as a disk failing would. */
async function withGlbWritesFailing<T>(run: () => Promise<T>): Promise<T> {
  const real = fsPromises.writeFile.bind(fsPromises);
  const writing = vi.spyOn(fsPromises, "writeFile").mockImplementation((async (
    file: Parameters<typeof real>[0],
    ...rest: [Parameters<typeof real>[1]]
  ) => {
    if (String(file).endsWith(".glb")) throw Object.assign(new Error("disk failing"), { code: "EIO" });
    return real(file, ...rest);
  }) as typeof real);
  try {
    return await run();
  } finally {
    writing.mockRestore();
  }
}

/** Holds the model's lane with a turn of its own, so a request queues behind it: `reachedBy` waits until the request
 *  has queued, and `release` ends the held turn. */
function holdLane(printId: string) {
  // Counted from here: the held turn queues first, the request's next.
  const queued = pauseAt("lock:lane", 2, { path: printId });
  let free!: () => void;
  const gate = new Promise<void>((resolve) => (free = resolve));
  const held = withModel(printId, "busy", () => gate);
  return {
    // A request that never queues where it's expected waits on the held turn: let go after a while, so it ends and the
    // harness names the pause it missed, rather than the test hanging.
    reachedBy: async (res: Promise<unknown>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const missed = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The request never queued behind the held turn")), 10_000);
      });
      try {
        await Promise.race([queued.reachedBy(res), missed]);
      } catch (err) {
        free();
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    release: () => {
      queued.release();
      free();
      return held;
    },
  };
}

/** `cp -p` keeps a file's nanosecond modified time, which Node can't set; where there's no such `cp` (Windows), the
 *  tests that need such a copy are skipped. */
const lookalikesPossible = process.platform !== "win32";

/** Puts a copy of `to` in its place with the same bytes, size and nanosecond modified time and another inode, which a
 *  check by size and time alone can't tell apart; checked, so a copy that doesn't keep the time fails here. */
function replaceWithLookalike(to: string): bigint {
  const was = fs.statSync(to, { bigint: true });
  execFileSync("cp", ["-p", to, `${to}.other`]);
  const copy = fs.statSync(`${to}.other`, { bigint: true });
  expect([copy.size, copy.mtimeNs, copy.ino === was.ino]).toEqual([was.size, was.mtimeNs, false]);
  fs.renameSync(`${to}.other`, to);
  return copy.ino;
}

const patch = (printId: string, fileId: string, body: object) =>
  request(app).patch(`/api/print/${printId}/files/${fileId}`).set(auth()).send(body);

const stored = (storagePath: string) => fs.readFileSync(path.join(STORAGE, storagePath), "utf8");

/** A 3MF holding a sliced plate, known as sliced by what it holds. */
async function slicedThreeMf(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("3D/3dmodel.model", "<model/>");
  zip.file("Metadata/plate_1.gcode", "; sliced\nG28\n");
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("adding files", () => {
  it("puts each file where its kind says and answers each on its own", async () => {
    const { print } = await model();
    const res = await add(print.id, [
      ["part.stl", "solid p\nendsolid p\n"],
      ["guide.pdf", "%PDF-1.4"],
      ["first.gcode", "; sliced\nG28\n"],
      ["second.gcode", "; sliced\nG28 X\n"],
    ]);
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: { filename: string; kind: string }) => [r.filename, r.kind])).toEqual([
      ["part.stl", "plate"],
      ["guide.pdf", "supporting"],
      ["first.gcode", "prepared"],
      ["second.gcode", "supporting"],
    ]);
    expect(res.body.print.plates).toHaveLength(2);
  });

  it("keeps a model's only plate named LICENSE.txt apart from Thingport's own, as it's made", async () => {
    const res = await request(app).post("/api/upload").set(auth()).attach("files", Buffer.from("MIT"), "LICENSE.txt");
    expect(res.status).toBe(200);
    expect(res.body.prints[0].plates.map((plate: { filename: string }) => plate.filename)).toEqual([
      "LICENSE (original).txt",
    ]);
    await request(app).delete(`/api/print/${res.body.prints[0].id}`).set(auth()).expect(200);
  });

  it("makes a sliced 3MF the print by what it holds, whatever its name, while the model has none", async () => {
    const { print } = await model();
    const mesh = new JSZip();
    mesh.file("3D/3dmodel.model", "<model/>");
    const second = new JSZip();
    second.file("3D/3dmodel.model", "<model/>");
    second.file("Metadata/plate_1.gcode", "; sliced\nG28 X\n");
    const res = await add(print.id, [
      ["job.3mf", await slicedThreeMf()],
      ["part.3mf", await mesh.generateAsync({ type: "nodebuffer" })],
      ["again.3mf", await second.generateAsync({ type: "nodebuffer" })],
    ]);
    expect(res.body.results.map((r: { filename: string; kind: string }) => [r.filename, r.kind])).toEqual([
      ["job.3mf", "prepared"],
      ["part.3mf", "plate"],
      // The model has a print by then, which one read from what a file holds never replaces.
      ["again.3mf", "supporting"],
    ]);
    // Asked for as a plate, it is one.
    const [plate] = (await add(print.id, [["third.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    expect(plate.kind).toBe("plate");
  });

  it("answers the first error when every file fails, unless one's outcome is unknown, and the rest when only some do", async () => {
    const { print } = await model();
    const none = await add(print.id, [["guide.pdf", "%PDF-1.4"]], { as: "plate" });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe("not_a_plate");
    // The first upload's error, not a later one's: the answers keep the uploads' order.
    const first = await add(
      print.id,
      [
        ["guide.pdf", "%PDF-1.4"],
        [".DS_Store", "junk"],
      ],
      { as: "plate" },
    );
    expect(first.body.code).toBe("not_a_plate");
    // But a file whose outcome is unknown answers for them all: another's refusal doesn't say none was saved. A disk
    // error placing it...
    faults.at("fileState:journal.place", 1, "EIO");
    const unknown = await add(print.id, [
      [".DS_Store", "junk"],
      ["notes.txt", "notes"],
    ]);
    // With that file's own error, not a server's generic one.
    expect([unknown.status, unknown.body.detail]).toEqual([500, "The file couldn't be saved"]);
    // ...or a commit that rolled back while what it placed couldn't be taken back, left for the model's next turn.
    const disputed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    faults.at("remove:journal.undo", 1, "EIO");
    try {
      const unsettled = await add(print.id, [
        [".DS_Store", "junk"],
        ["more.txt", "more"],
      ]);
      expect([unsettled.status, unsettled.body.code]).toEqual([503, "still_settling"]);
    } finally {
      disputed.mockRestore();
    }
    const some = await add(
      print.id,
      [
        ["guide.pdf", "%PDF-1.4"],
        ["part.stl", "solid p\nendsolid p\n"],
      ],
      { as: "plate" },
    );
    expect(some.status).toBe(200);
    expect(some.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([false, true]);
  });

  it("counts a repeat answered while its first try is still under way as an unknown outcome, as that one can still save", () => {
    expect(outcomeUnknown({ status: 409, code: "operation_in_progress" })).toBe(true);
    expect(outcomeUnknown({ status: 409, code: "operation_key_reused" })).toBe(false);
    expect(outcomeUnknown({ status: 400 })).toBe(false);
    expect([408, 500, 503].map((status) => outcomeUnknown({ status }))).toEqual([true, true, true]);
  });

  it("still takes one file sent as `file`, as earlier versions send it", async () => {
    const { print } = await model();
    const res = await request(app)
      .post(`/api/print/${print.id}/files`)
      .set(auth())
      .attach("file", Buffer.from("hello"), "notes.txt");
    expect(res.status).toBe(200);
    expect(res.body.print.supporting_files.map((f: { filename: string }) => f.filename)).toEqual(["notes.txt"]);
  });

  it("answers a request sent again with its op_id with what the first one saved", async () => {
    const { print } = await model();
    const files: [string, string][] = [
      ["extra.stl", "solid e\nendsolid e\n"],
      ["notes.txt", "notes"],
    ];
    const first = await add(print.id, files, { op_id: "replay-1" });
    // The rows it saved, by their ids: the plate and the file beside it.
    const [plate, notes] = first.body.results;
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).toMatchObject({ filename: "extra.stl" });
    expect(await prisma.printFile.findUnique({ where: { id: notes.id } })).toMatchObject({ filename: "notes.txt" });
    const again = await add(print.id, files, { op_id: "replay-1" });
    expect(again.body.results.map((r: { id: string }) => r.id)).toEqual([plate.id, notes.id]);
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(2);
    expect(await prisma.printFile.count({ where: { printId: print.id, role: "SUPPORTING" } })).toBe(1);
    // The same key with other bytes is another file, refused.
    const other = await add(print.id, [files[0], ["notes.txt", "other notes"]], { op_id: "replay-1" });
    expect(other.body.results.map((r: { ok: boolean; code?: string }) => [r.ok, r.code])).toEqual([
      [true, undefined],
      [false, "operation_key_reused"],
    ]);
    // Another key is another request.
    await add(print.id, files, { op_id: "replay-2" });
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(3);
  });

  it("answers a request sent again with the name and role the first one saved its file with", async () => {
    const { print } = await model();
    const first = await add(print.id, [["a.gcode", "; a\nG28\n"]], { op_id: "replay-roles" });
    const [saved] = first.body.results;
    expect([saved.kind, saved.filename]).toEqual(["prepared", "a.gcode"]);
    // Since then, another file became the print and this one was renamed.
    const [other] = (await add(print.id, [["b.gcode", "; b\nG28\n"]])).body.results;
    expect((await patch(print.id, other.id, { role: "prepared" })).status).toBe(200);
    expect((await patch(print.id, saved.id, { name: "spare.gcode" })).status).toBe(200);
    const again = await add(print.id, [["a.gcode", "; a\nG28\n"]], { op_id: "replay-roles" });
    const [replayed] = again.body.results;
    expect([replayed.id, replayed.kind, replayed.filename]).toEqual([saved.id, "prepared", "a.gcode"]);
  });

  it("answers a plate's request sent again with the name the first one saved it as, though it's been renamed", async () => {
    const { print } = await model();
    const body = "solid w\nendsolid w\n";
    const [saved] = (await add(print.id, [["wheel.stl", body]], { op_id: "replay-plate" })).body.results;
    expect([saved.kind, saved.filename]).toEqual(["plate", "wheel.stl"]);
    expect((await patch(print.id, saved.id, { name: "rim.stl" })).status).toBe(200);
    const [replayed] = (await add(print.id, [["wheel.stl", body]], { op_id: "replay-plate" })).body.results;
    expect([replayed.id, replayed.kind, replayed.filename]).toEqual([saved.id, "plate", "wheel.stl"]);
  });

  it.each([
    ["first", 1],
    ["second", 2],
  ])(
    "answers a buffer two scenes share, on a repeat that packs neither, as the one whose outcome isn't known (%s)",
    async (_order, unknownAt) => {
      const { print } = await model();
      const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "shared.bin" }] });
      const files: [string, string | Buffer][] = [
        ["a.gltf", scene],
        ["b.gltf", scene],
        ["shared.bin", Buffer.from([1, 2, 3, 4])],
        // One that goes in each time, so the call answers each file.
        ["notes.txt", "notes"],
      ];
      const first = await add(print.id, files, { op_id: "shared-repeat" });
      expect(first.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true, true, true]);
      // One scene's .glb fails as the disk does (not known), the other's is refused, in either order.
      const write = fsPromises.writeFile;
      let glbs = 0;
      const writing = vi.spyOn(fsPromises, "writeFile").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]).endsWith(".glb")) {
          glbs += 1;
          if (glbs === unknownAt) throw Object.assign(new Error("disk failing"), { code: "EIO" });
          throw new HttpError(400, "The scene can't be packed", "bad_scene");
        }
        return Reflect.apply(write, fsPromises, args);
      }) as never);
      let again: Awaited<ReturnType<typeof add>>;
      try {
        again = await add(print.id, files, { op_id: "shared-repeat" });
      } finally {
        writing.mockRestore();
      }
      const [a, b, shared, notes] = again.body.results;
      expect([a.ok, b.ok, notes.ok]).toEqual([false, false, true]);
      // Each scene with its own failure, in the order the two were written.
      expect([a.status, b.status]).toEqual(unknownAt === 1 ? [500, 400] : [400, 500]);
      // The buffer answers as the scene whose outcome isn't known, with that scene's error.
      const unknown = unknownAt === 1 ? a : b;
      expect([shared.ok, shared.status, shared.error, shared.code]).toEqual([false, 500, unknown.error, unknown.code]);
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it("answers a numbered plate's request sent again with the name it was saved as, though it's been renamed", async () => {
    const { print } = await model();
    const body = "solid n\nendsolid n\n";
    expect((await add(print.id, [["wheel.stl", "solid other\nendsolid other\n"]])).body.results[0].ok).toBe(true);
    const [saved] = (await add(print.id, [["wheel.stl", body]], { op_id: "replay-numbered" })).body.results;
    expect([saved.kind, saved.filename]).toEqual(["plate", "wheel (2).stl"]);
    expect((await patch(print.id, saved.id, { name: "rim.stl" })).status).toBe(200);
    const [replayed] = (await add(print.id, [["wheel.stl", body]], { op_id: "replay-numbered" })).body.results;
    expect([replayed.id, replayed.kind, replayed.filename]).toEqual([saved.id, "plate", "wheel (2).stl"]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("answers a plate's request sent again with a 409 once the plate became a file, adding it no second time", async () => {
    const { print } = await model();
    const body = "solid h\nendsolid h\n";
    const [saved] = (await add(print.id, [["hub.stl", body]], { op_id: "replay-moved" })).body.results;
    expect((await patch(print.id, saved.id, { role: "supporting" })).status).toBe(200);
    const again = await add(print.id, [["hub.stl", body]], { op_id: "replay-moved" });
    expect(again.status).toBe(409);
    expect(await prisma.printFile.count({ where: { printId: print.id, filename: "hub.stl" } })).toBe(1);
    expect(await prisma.plate.count({ where: { printId: print.id, filename: "hub.stl" } })).toBe(0);
  });
});

describe("adding files as plates", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );

  it("makes plates of model files only: a picture goes to the gallery and anything else beside the plates", async () => {
    const { print } = await model();
    const res = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", Buffer.from("solid p\nendsolid p\n"), "part.stl")
      .attach("files", Buffer.from("%PDF-1.4\n"), "guide.pdf")
      .attach("files", png, "photo.png")
      .attach("files", Buffer.from("junk"), ".DS_Store")
      .expect(200);
    expect(res.body.added_plate_ids).toHaveLength(1);
    expect(res.body.added_file_ids).toHaveLength(1);
    expect(res.body.added_image_ids).toHaveLength(1);
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(plates.map((plate) => plate.filename)).toEqual(["own.stl", "part.stl"]);
    const files = await prisma.printFile.findMany({ where: { printId: print.id } });
    expect(files.map((file) => [file.filename, file.role])).toEqual([["guide.pdf", "SUPPORTING"]]);
    expect(await prisma.previewImage.count({ where: { printId: print.id } })).toBe(1);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("answers a scene's files with the one plate they make", async () => {
    const { print } = await model();
    const gltf = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri: "scene.bin", byteLength: 4 }],
      images: [{ uri: "wood.png" }],
    });
    const res = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", Buffer.from(gltf), "scene.gltf")
      .attach("files", Buffer.from([1, 2, 3, 4]), "scene.bin")
      .attach("files", png, "wood.png")
      .expect(200);
    expect(res.body.added_plate_ids).toHaveLength(1);
    expect([res.body.added_file_ids, res.body.added_image_ids]).toEqual([[], []]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("answers a scene that can't go in beside the files that did, and with its error when nothing else did", async () => {
    const { print } = await model();
    const gltf = Buffer.from(
      JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "gone.bin", byteLength: 4 }] }),
    );
    const res = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", Buffer.from("solid g\nendsolid g\n"), "good.stl")
      .attach("files", gltf, "scene.gltf")
      .expect(200);
    expect(res.body.added_plate_ids).toHaveLength(1);
    expect(res.body.failed).toEqual([expect.objectContaining({ name: "scene.gltf", error: expect.any(String) })]);
    // A picture the gallery turns down beside it saves nothing either: the scene's error, not a 200.
    const none = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", gltf, "scene.gltf")
      .attach("files", Buffer.from("not a picture"), "photo.png");
    expect(none.status).toBeGreaterThanOrEqual(400);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("answers the scene whose outcome is unknown when none of them went in, not the first refusal", async () => {
    const { print } = await model();
    const broken = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "gone.bin", byteLength: 4 }] });
    // Its buffer inside it, so nothing of it goes in beside it when it can't be written.
    const whole = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri: "data:application/octet-stream;base64,AAAAAA==", byteLength: 4 }],
    });
    const res = await withGlbWritesFailing(() =>
      request(app)
        .post(`/api/print/${print.id}/plates`)
        .set(auth())
        .attach("files", Buffer.from(broken), "broken.gltf")
        .attach("files", Buffer.from(whole), "whole.gltf"),
    );
    expect(res.status).toBeGreaterThanOrEqual(500);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("answers a supporting file that can't be saved beside the files that were, and still saves the rest", async () => {
    const { print } = await model();
    const red = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    );
    // The upload's own size picks it out: a look at it fails as a failing disk's would.
    const failing = Buffer.alloc(7777, "x");
    const realStat = fsPromises.stat.bind(fsPromises);
    const stat = vi.spyOn(fsPromises, "stat").mockImplementation((async (...args: Parameters<typeof realStat>) => {
      const found = await realStat(...args);
      if (found.size === failing.length) throw Object.assign(new Error("disk failing"), { code: "EIO" });
      return found;
    }) as typeof realStat);
    onTestFinished(() => stat.mockRestore());
    const res = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", failing, "broken.txt")
      .attach("files", Buffer.from("Step 1: print it.\n"), "notes.txt")
      .attach("files", red, "photo.png")
      .expect(200);
    expect(res.body.added_file_ids).toHaveLength(1);
    expect(res.body.added_image_ids).toEqual([expect.any(String)]);
    expect(res.body.failed).toEqual([expect.objectContaining({ name: "broken.txt", status: 500 })]);
    const files = (await request(app).get(`/api/print/${print.id}/files`).set(auth())).body;
    expect(files.map((file: { filename: string }) => file.filename)).toEqual(["notes.txt"]);
    // Alone, its error is the answer, as it may have gone in.
    const alone = await request(app)
      .post(`/api/print/${print.id}/plates`)
      .set(auth())
      .attach("files", failing, "broken.txt");
    expect(alone.status).toBe(500);
    stat.mockRestore();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("reads each picture it's sent once the one before is stored, never all of them at once", async () => {
    const { print } = await model();
    const red = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
      "base64",
    );
    const readFile = fs.promises.readFile;
    const storedAtRead: number[] = [];
    const reading = vi.spyOn(fs.promises, "readFile").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith(".png")) {
        storedAtRead.push(await prisma.previewImage.count({ where: { printId: print.id } }));
      }
      return Reflect.apply(readFile, fs.promises, args);
    }) as never);
    try {
      const res = await request(app)
        .post(`/api/print/${print.id}/plates`)
        .set(auth())
        .attach("files", png, "one.png")
        .attach("files", red, "two.png")
        .expect(200);
      expect(res.body.added_image_ids.filter(Boolean)).toHaveLength(2);
    } finally {
      reading.mockRestore();
    }
    // The second read once the first picture is in.
    expect(storedAtRead).toHaveLength(2);
    expect(storedAtRead[1]).toBe(storedAtRead[0] + 1);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });
});

describe("renaming a file", () => {
  it("renames a file sent with the role it has, though it couldn't be given that role now", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    // The print by an older version's say, though not sliced.
    await prisma.printFile.update({ where: { id: notes.id }, data: { role: "PREPARED" } });
    await prisma.print.update({ where: { id: made.print.id }, data: { preparedFileId: notes.id } });
    const res = await patch(made.print.id, notes.id, { name: "readme.txt", role: "prepared" });
    expect(res.status).toBe(200);
    expect(res.body.file).toMatchObject({ id: notes.id, filename: "readme.txt", kind: "prepared" });
  });

  it("answers a role change's new id when the model can't be read after it", async () => {
    const made = await kit.model(owner, { plates: ["own.stl", "spare.stl"] });
    // The model's read once the change is saved: its categories, read only there.
    const reading = vi.spyOn(prisma.category, "findMany").mockRejectedValueOnce(new Error("database gone"));
    try {
      const res = await patch(made.print.id, made.plates[1].id, { role: "supporting" });
      expect(res.status).toBe(200);
      expect(res.body.print).toBeUndefined();
      expect(res.body.print_error).toMatch(/read it again/);
      expect(res.body.file).toMatchObject({ filename: "spare.stl", kind: "supporting" });
      expect(await prisma.printFile.count({ where: { id: res.body.file.id } })).toBe(1);
    } finally {
      reading.mockRestore();
    }
  });

  it("answers an addition's results when the model can't be read after the files went in", async () => {
    const { print } = await model();
    const reading = vi.spyOn(prisma.category, "findMany").mockRejectedValueOnce(new Error("database gone"));
    try {
      const res = await add(print.id, [["notes.txt", "notes"]]);
      expect(res.status).toBe(200);
      expect(res.body.print).toBeUndefined();
      expect(res.body.print_error).toMatch(/read it again/);
      expect(res.body.results).toEqual([expect.objectContaining({ name: "notes.txt", ok: true, kind: "supporting" })]);
      expect(await prisma.printFile.count({ where: { id: res.body.results[0].id } })).toBe(1);
    } finally {
      reading.mockRestore();
    }
  });

  it("keeps a plate renamed LICENSE.txt at the top level apart from Thingport's own, and not in a folder", async () => {
    const made = await kit.model(owner, { plates: ["notes.txt", { name: "readme.txt", folder: "Docs" }] });
    const [top, inFolder] = made.plates;
    const res = await patch(made.print.id, top.id, { name: "LICENSE.txt" });
    expect(res.status).toBe(200);
    expect(res.body.file.filename).toBe("LICENSE (original).txt");
    const kept = await patch(made.print.id, inFolder.id, { name: "LICENSE.txt" });
    expect(kept.body.file.filename).toBe("LICENSE.txt");
  });

  it("renames a supporting file and moves it, keeping its extension, numbered apart from the plates", async () => {
    const { print, plate } = await model();
    const [notes] = (await add(print.id, [["notes.txt", "keep me"]])).body.results;
    const [spare] = (await add(print.id, [["spare.stl", "solid s\nendsolid s\n"]], { as: "supporting" })).body.results;

    const renamed = await patch(print.id, notes.id, { name: "Print notes.txt" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.file).toEqual({ id: notes.id, filename: "Print notes.txt", kind: "supporting" });
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } });
    expect(path.basename(row.storagePath)).toBe("Print notes.txt");
    expect(stored(row.storagePath)).toBe("keep me");

    // The plate is called own.stl.
    expect((await patch(print.id, spare.id, { name: "own.stl" })).body.file.filename).toBe("own (2).stl");
    // And the other way round: a plate named as a supporting file is, and a second file of a name.
    expect((await patch(print.id, plate.id, { name: "own (2).stl" })).body.file.filename).toBe("own (2) (2).stl");
    const [again] = (await add(print.id, [["Print notes.txt", "another"]])).body.results;
    expect(again.filename).toBe("Print notes (2).txt");
    expect((await patch(print.id, notes.id, { name: "notes.md" })).status).toBe(400);
    expect((await patch(print.id, notes.id, { name: "  " })).status).toBe(400);
    expect((await patch(print.id, notes.id, {})).status).toBe(400);
  });

  it("keeps a model's own LICENSE.txt apart from the one Thingport writes", async () => {
    const { print } = await model();
    const [notes] = (await add(print.id, [["terms.txt", "CC0"]])).body.results;
    expect((await patch(print.id, notes.id, { name: "license.txt" })).body.file.filename).toBe(
      "LICENSE (original).txt",
    );
  });
});

describe("changing what a file is", () => {
  it("makes a plate a supporting file, moving its file, and never the model's only plate", async () => {
    const { print, plate } = await model();
    const [extra] = (await add(print.id, [["extra.stl", "solid x\nendsolid x\n"]])).body.results;
    const made = await patch(print.id, extra.id, { role: "supporting" });
    expect(made.status).toBe(200);
    expect(made.body.file).toMatchObject({ filename: "extra.stl", kind: "supporting" });
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: made.body.file.id } });
    expect(stored(row.storagePath)).toBe("solid x\nendsolid x\n");
    expect(await prisma.plate.count({ where: { id: extra.id } })).toBe(0);

    const only = await patch(print.id, plate.id, { role: "supporting" });
    expect(only.status).toBe(409);
    expect(only.body.code).toBe("last_plate");

    // A print profile's plate keeps what's known of its profile, which a file can't.
    const [profile] = (await add(print.id, [["profile.stl", "solid p\nendsolid p\n"]])).body.results;
    await prisma.plate.update({ where: { id: profile.id }, data: { sourceInstanceId: "instance-1" } });
    expect((await patch(print.id, profile.id, { role: "supporting" })).body.code).toBe("profile_plate");
  });

  it("keeps a new model's LICENSE.txt in a folder as it's named", async () => {
    const source = path.join(dir, `licence-${Date.now()}.txt`);
    fs.writeFileSync(source, "CC0");
    const plate = path.join(dir, `plate-${Date.now()}.stl`);
    fs.writeFileSync(plate, "solid n\nendsolid n\n");
    const { print } = await createPrint(
      owner.id,
      { title: `Nested ${Date.now()}` },
      "Nested",
      [{ filename: "own.stl", tempFilePath: plate }],
      { files: [{ tempFilePath: source, filename: "LICENSE.txt", folder: "docs" }] },
    );
    const files = await prisma.printFile.findMany({ where: { printId: print.id, role: "SUPPORTING" } });
    expect(files.map((f) => [f.folder, f.filename])).toEqual([["docs", "LICENSE.txt"]]);
  });

  it("refuses a file at once whose folder is taken by a file, rather than try every numbered name", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    // A file where the folder the new one goes in would be.
    const blocker = path.join(STORAGE, path.dirname(made.files[0].storagePath), "docs");
    fs.writeFileSync(blocker, "in the way");
    const source = path.join(dir, `guide-${Date.now()}.txt`);
    fs.writeFileSync(source, "a guide");
    try {
      const looks = hits("fileState:path.taken");
      await expect(
        saveFileFromTemp(owner.id, made.print.id, source, "guide.txt", null, { folder: "docs" }),
      ).rejects.toMatchObject({ status: 409 });
      expect(hits("fileState:path.taken") - looks).toBeLessThan(5);
    } finally {
      fs.rmSync(blocker);
    }
  });

  it("refuses at once a file whose folder is taken by a file, though a row reserves its first name", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const folder = path.dirname(notes.storagePath);
    const blocker = path.join(STORAGE, folder, "docs");
    try {
      // A row whose place was docs/guide.txt before a file took the folder's place.
      await prisma.printFile.update({
        where: { id: notes.id },
        data: { storagePath: path.join(folder, "docs", "guide.txt") },
      });
      fs.writeFileSync(blocker, "in the way");
      const source = path.join(dir, `guide-${Date.now()}.txt`);
      fs.writeFileSync(source, "a guide");
      // The reserved place is looked at on disk too, where its folder is found blocked.
      const looked = pauseAt("fileState:path.taken", 1, { path: path.join(blocker, "guide.txt") });
      const saving = kit.start(() =>
        saveFileFromTemp(owner.id, made.print.id, source, "guide.txt", null, { folder: "docs" }),
      );
      await looked.reachedBy(saving);
      looked.release();
      await expect(saving).rejects.toMatchObject({ status: 409, message: expect.stringContaining("in the way") });
    } finally {
      try {
        fs.rmSync(blocker, { force: true });
      } finally {
        await prisma.printFile.update({ where: { id: notes.id }, data: { storagePath: notes.storagePath } });
      }
    }
  });

  it("makes a supporting file the print only when it's sliced, and a plate only when it makes one", async () => {
    const { print } = await model();
    const [guide, sliced] = (
      await add(print.id, [
        ["guide.pdf", "%PDF-1.4"],
        ["job.gcode", "; sliced\nG28\n"],
      ])
    ).body.results;
    expect((await patch(print.id, guide.id, { role: "prepared" })).body.code).toBe("not_sliced");
    expect((await patch(print.id, guide.id, { role: "plate" })).body.code).toBe("not_a_plate");
    // Kept beside the plates, the slot empties; asked for again, it fills.
    expect((await patch(print.id, sliced.id, { role: "supporting" })).body.file.kind).toBe("supporting");
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBeNull();
    expect((await patch(print.id, sliced.id, { role: "prepared" })).body.file.kind).toBe("prepared");
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(sliced.id);
  });

  it("answers the print with its own file, by whose id it's renamed and kept beside the plates again", async () => {
    const { print } = await model();
    const [job] = (await add(print.id, [["job.gcode", "; sliced\nG28\n"]])).body.results;
    const read = async () => (await request(app).get(`/api/print/${print.id}`).set(auth()).expect(200)).body;
    expect((await read()).prepared_print).toMatchObject({ id: job.id, filename: "job.gcode", folder: null, size: 13 });
    await patch(print.id, job.id, { name: "Base_PLA.gcode" }).expect(200);
    expect((await read()).prepared_print.filename).toBe("Base_PLA.gcode");
    await patch(print.id, job.id, { role: "supporting" }).expect(200);
    const after = await read();
    expect(after.prepared_print).toBeNull();
    expect(after.supporting_files.map((file: { id: string }) => file.id)).toEqual([job.id]);
  });

  it("serves and removes the print by its own file's id, which stays that file's whatever takes the slot", async () => {
    const { print } = await model();
    const [job, next] = (
      await add(print.id, [
        ["job.gcode", "; sliced\nG28\n"],
        ["next.gcode", "; sliced\nG28 X\n"],
      ])
    ).body.results;
    expect([job.kind, next.kind]).toEqual(["prepared", "supporting"]);
    const get = async (id: string) => {
      const res = await request(app)
        .get(`/api/print/${print.id}/files/${id}`)
        .set(auth())
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on("data", (c: Buffer) => chunks.push(c));
          r.on("end", () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      return (res.body as Buffer).toString("utf8");
    };
    expect(await get(job.id)).toBe("; sliced\nG28\n");
    // Another file takes the slot: the first one's link is still the first one's.
    await patch(print.id, next.id, { role: "prepared" }).expect(200);
    expect(await get(job.id)).toBe("; sliced\nG28\n");
    // Removed by its id, the print goes, and only it.
    await request(app).delete(`/api/print/${print.id}/files/${next.id}`).set(auth()).expect(200);
    const after = await prisma.print.findUniqueOrThrow({ where: { id: print.id } });
    expect(after.preparedFileId).toBeNull();
    expect(await prisma.printFile.count({ where: { id: { in: [job.id, next.id] } } })).toBe(1);
  });

  it("renames nothing when the role change in the same request is refused", async () => {
    const { print, plate } = await model();
    const res = await patch(print.id, plate.id, { name: "Renamed.stl", role: "supporting" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("last_plate");
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).filename).toBe("own.stl");
  });

  it("renames nothing when the new name is one the role can't take, though the old one could", async () => {
    const { print } = await model();
    const [job] = (await add(print.id, [["job.gcode", "; sliced\nG28\n"]], { as: "supporting" })).body.results;
    const before = await prisma.print.findUniqueOrThrow({ where: { id: print.id } });
    const was = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
    const res = await patch(print.id, job.id, { name: "._job.gcode", role: "plate" });
    expect([res.status, res.body.code]).toEqual([400, "not_a_plate"]);
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
    expect([row.filename, row.storagePath]).toEqual(["job.gcode", was.storagePath]);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).revision).toBe(before.revision);
    // Nor one whose extension alone could make a plate: a junk name never is one.
    const [part] = (await add(print.id, [["part.stl", "solid p\nendsolid p\n"]], { as: "supporting" })).body.results;
    const junk = await patch(print.id, part.id, { name: "._part.stl", role: "plate" });
    expect([junk.status, junk.body.code]).toEqual([400, "not_a_plate"]);
    expect((await prisma.printFile.findUniqueOrThrow({ where: { id: part.id } })).filename).toBe("part.stl");
  });

  it("makes a sliced 3MF plate the print by what it holds, whatever its name", async () => {
    const { print } = await model();
    const zip = new JSZip();
    zip.file("3D/3dmodel.model", "<model/>");
    zip.file("Metadata/plate_1.gcode", "; sliced\nG28\n");
    const job = await zip.generateAsync({ type: "nodebuffer" });
    const [plate] = (await add(print.id, [["job.3mf", job]], { as: "plate" })).body.results;
    expect(plate.kind).toBe("plate");
    const made = await patch(print.id, plate.id, { role: "prepared" });
    expect(made.status).toBe(200);
    expect(made.body.file.kind).toBe("prepared");
  });

  it("takes facts read before the turn only while the file is still the one read", async () => {
    const { print } = await model();
    const [extra] = (await add(print.id, [["facts.stl", "solid f\nendsolid f\n"]])).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: extra.id } });
    const abs = path.join(STORAGE, row.storagePath);
    const stat = fs.statSync(abs, { bigint: true });
    const facts = {
      ino: String(stat.ino),
      size: Number(stat.size),
      mtimeNs: String(stat.mtimeNs),
      metadata: { sliced: 1 },
    };
    expect(await factsStill(facts, row.storagePath)).toEqual({ sliced: 1 });
    // Written over meanwhile: the facts are of another file.
    fs.appendFileSync(abs, "more");
    expect(await factsStill(facts, row.storagePath)).toBeNull();
    // A file changed behind its row is a repair's to look at; the model goes, so the library is whole again.
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps no facts of a file written to as it moved, though it came back to the size and time they were read at", () => {
    const facts = { ino: "7", size: 10, mtimeNs: "100", metadata: { sliced: 1 } };
    const found = { ino: "7", size: 10, mtimeNs: "100" };
    expect(factsMoved(facts, { was: found, now: found, rewritten: false })).toEqual(facts);
    // Found as read, then written to in place before the rename: what landed may stamp the same, but isn't those bytes.
    expect(factsMoved(facts, { was: found, now: { ...found, mtimeNs: "200" }, rewritten: true })).toBeNull();
    expect(factsMoved(facts, { was: found, now: found, rewritten: true })).toBeNull();
  });

  it("refuses a role change for a plate whose file is gone, writing nothing", async () => {
    const { print } = await model();
    const [extra] = (await add(print.id, [["extra.stl", "solid x\nendsolid x\n"]])).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: extra.id } });
    fs.rmSync(path.join(STORAGE, row.storagePath));
    const res = await patch(print.id, extra.id, { role: "supporting" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("file_missing");
    expect(await prisma.plate.count({ where: { id: extra.id } })).toBe(1);
    // A row whose file is gone is what a repair is for; the model goes, so the library is whole again.
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses a reused key with other bytes whatever the file is asked to be, and replays the same bytes", async () => {
    const { print } = await model();
    const first = await add(print.id, [["spare.stl", "solid a\nendsolid a\n"]], { op_id: "roles-1", as: "supporting" });
    expect(first.body.results[0].kind).toBe("supporting");
    const other = await add(print.id, [["spare.stl", "solid b\nendsolid b\n"]], { op_id: "roles-1", as: "plate" });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe("operation_key_reused");
    const same = await add(print.id, [["spare.stl", "solid a\nendsolid a\n"]], { op_id: "roles-1", as: "plate" });
    expect(same.body.results[0]).toMatchObject({ id: first.body.results[0].id, kind: "supporting" });
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(1);
  });

  it("reads junk by its name as it would be kept, and answers it by the name it was sent as", async () => {
    const { print } = await model();
    const res = await add(print.id, [
      [" .DS_Store ", "junk"],
      ["guide.pdf", "%PDF-1.4"],
    ]);
    expect(res.body.results.map((r: { name: string; ok: boolean; code?: string }) => [r.name, r.ok, r.code])).toEqual([
      [" .DS_Store ", false, "junk"],
      ["guide.pdf", true, undefined],
    ]);
  });

  it("refuses to make a file the print when it isn't there, keeping the print it has", async () => {
    const { print } = await model();
    const [kept, spare] = (
      await add(print.id, [
        ["kept.gcode", "; kept\nG28\n"],
        ["spare.gcode", "; spare\nG28\n"],
      ])
    ).body.results;
    expect(kept.kind).toBe("prepared");
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    fs.rmSync(path.join(STORAGE, row.storagePath));
    const res = await patch(print.id, spare.id, { role: "prepared" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("file_missing");
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(kept.id);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("reads a file again before making it the print, so one written over with an unsliced 3MF is refused", async () => {
    const { print } = await model();
    const sliced = new JSZip();
    sliced.file("3D/3dmodel.model", "<model/>");
    sliced.file("Metadata/plate_1.gcode", "; sliced\nG28\n");
    const [spare] = (
      await add(print.id, [["spare.3mf", await sliced.generateAsync({ type: "nodebuffer" })]], { as: "supporting" })
    ).body.results;
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    expect(row.metadata).not.toBeNull();
    // Written over in place, its row still holding the sliced file's facts.
    const plain = new JSZip();
    plain.file("3D/3dmodel.model", "<model/>");
    fs.writeFileSync(path.join(STORAGE, row.storagePath), await plain.generateAsync({ type: "nodebuffer" }));
    const res = await patch(print.id, spare.id, { role: "prepared" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("not_sliced");
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("numbers a case-only rename apart from another file of that name, as a model from before can hold", async () => {
    const made = await kit.model(owner, { plates: ["Part.stl", "Other.stl"], supporting: ["Spare.stl"] });
    const [plate] = made.plates;
    const [spare] = made.files;
    // Named alike before names were numbered apart across plates and files.
    await prisma.printFile.update({ where: { id: spare.id }, data: { filename: "Part.stl" } });
    expect((await patch(made.print.id, spare.id, { name: "PART.stl" })).body.file.filename).toBe("PART (2).stl");
    await prisma.printFile.update({ where: { id: spare.id }, data: { filename: "Part.stl" } });
    expect((await patch(made.print.id, plate.id, { name: "PART.stl" })).body.file.filename).toBe("PART (2).stl");
  });

  it("keeps a case-only rename's name when the other plate of that name leaves it in the same request", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "Spare.stl"] });
    const [first, second] = made.plates;
    // Named alike before names were numbered apart.
    await prisma.plate.update({ where: { id: second.id }, data: { filename: "part.stl" } });
    const res = await request(app)
      .post(`/api/print/${made.print.id}/plates/rename`)
      .set(auth())
      .send({
        renames: [
          { plate_id: first.id, filename: "PART.stl" },
          { plate_id: second.id, filename: "other.stl" },
        ],
      });
    expect(res.status).toBe(200);
    const named = await prisma.plate.findMany({ where: { printId: made.print.id }, orderBy: { position: "asc" } });
    expect(named.map((plate) => plate.filename)).toEqual(["PART.stl", "other.stl"]);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("numbers the second of two plates asking for one name, and keeps both names when the request comes again", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "Spare.stl"] });
    const [first, second] = made.plates;
    // Named alike before names were numbered apart.
    await prisma.plate.update({ where: { id: second.id }, data: { filename: "part.stl" } });
    const renames = () =>
      request(app)
        .post(`/api/print/${made.print.id}/plates/rename`)
        .set(auth())
        .send({
          renames: [
            { plate_id: first.id, filename: "PART.stl" },
            { plate_id: second.id, filename: "PART.stl" },
          ],
        });
    const names = async () =>
      (await prisma.plate.findMany({ where: { printId: made.print.id }, orderBy: { position: "asc" } })).map(
        (plate) => plate.filename,
      );
    expect((await renames()).status).toBe(200);
    expect(await names()).toEqual(["PART.stl", "PART (2).stl"]);
    expect((await renames()).status).toBe(200);
    expect(await names()).toEqual(["PART.stl", "PART (2).stl"]);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("says a plate's rename is unfinished when a disk error stops its move after the name is saved", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const [plate] = made.plates;
    const bytes = fs.readFileSync(path.join(STORAGE, plate.storagePath));
    faults.at("rename:journal.move", 1, "EIO");
    const res = await patch(made.print.id, plate.id, { name: "arm.stl" });
    expect([res.status, res.body.code]).toEqual([500, "rename_unfinished"]);
    expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({
      filename: "arm.stl",
      storagePath: plate.storagePath,
    });
    // The same rename again finishes the move.
    expect((await patch(made.print.id, plate.id, { name: "arm.stl" })).status).toBe(200);
    const moved = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    expect(path.basename(moved.storagePath)).toBe("arm.stl");
    // The file itself where the row says, not only the name.
    expect(fs.readFileSync(path.join(STORAGE, moved.storagePath))).toEqual(bytes);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("says a plate's rename is unfinished when its file goes after the name is saved, and finishes it once back", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const [plate] = made.plates;
    const from = path.join(STORAGE, plate.storagePath);
    const bytes = fs.readFileSync(from);
    // The move's first look at the file, after the names' commit.
    const moving = pauseAt("fileState:journal.move", 1);
    const res = kit.start(() => patch(made.print.id, plate.id, { name: "arm.stl" }));
    await moving.reachedBy(res);
    try {
      fs.rmSync(from);
    } finally {
      moving.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "rename_unfinished"]);
    expect(await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).toMatchObject({
      filename: "arm.stl",
      storagePath: plate.storagePath,
    });
    fs.writeFileSync(from, bytes);
    expect((await patch(made.print.id, plate.id, { name: "arm.stl" })).status).toBe(200);
    const moved = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    expect(path.basename(moved.storagePath)).toBe("arm.stl");
    // The file itself where the row says, not only the name.
    expect(fs.readFileSync(path.join(STORAGE, moved.storagePath))).toEqual(bytes);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("finishes a plate's rename when its file, gone at the first pass, is back for the second", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const [plate] = made.plates;
    const from = path.join(STORAGE, plate.storagePath);
    const bytes = fs.readFileSync(from);
    // Each pass's look at the file it moves.
    const firstPass = pauseAt("fileState:journal.move", 1);
    const secondPass = pauseAt("fileState:journal.move", 2);
    const res = kit.start(() => patch(made.print.id, plate.id, { name: "arm.stl" }));
    await firstPass.reachedBy(res);
    try {
      fs.rmSync(from);
    } finally {
      firstPass.release();
    }
    await secondPass.reachedBy(res);
    try {
      fs.writeFileSync(from, bytes);
    } finally {
      secondPass.release();
    }
    expect((await res).status).toBe(200);
    const moved = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    expect(path.basename(moved.storagePath)).toBe("arm.stl");
    // The file itself where the row says, not only the name.
    expect(fs.readFileSync(path.join(STORAGE, moved.storagePath))).toEqual(bytes);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("refuses to rename a plate whose file is gone, keeping its name", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const [plate] = made.plates;
    fs.rmSync(path.join(STORAGE, plate.storagePath));
    const res = await patch(made.print.id, plate.id, { name: "arm.stl" });
    expect([res.status, res.body.code]).toEqual([409, "file_missing"]);
    expect((await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).filename).toBe("part.stl");
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("refuses other bytes under the key of a file whose save failed, and saves the same bytes again", async () => {
    const { print } = await model();
    const fields = { op_id: "failed-key-1" };
    faults.at("fileState:journal.place", 1, "EIO");
    expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBe(500);
    const other = await add(print.id, [["notes.txt", "other"]], fields);
    expect([other.status, other.body.code]).toEqual([409, "operation_key_reused"]);
    const same = await add(print.id, [["notes.txt", "first"]], fields);
    expect(same.status).toBe(200);
    expect(same.body.results[0]).toMatchObject({ ok: true, filename: "notes.txt" });
  });

  it("keeps a failed file's key for its bytes when the try again can't start", async () => {
    const { print } = await model();
    const fields = { op_id: "failed-key-2" };
    faults.at("fileState:journal.place", 1, "EIO");
    expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBe(500);
    // The same bytes again, whose operation can't be recorded.
    const starting = vi.spyOn(prisma.modelOperation, "create").mockRejectedValueOnce(new Error("database gone"));
    try {
      expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBeGreaterThanOrEqual(500);
    } finally {
      starting.mockRestore();
    }
    const other = await add(print.id, [["notes.txt", "other"]], fields);
    expect([other.status, other.body.code]).toEqual([409, "operation_key_reused"]);
    expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBe(200);
  });

  it("keeps a failed file's key with the try again whose handover's answer was lost", async () => {
    const { print } = await model();
    const fields = { op_id: "failed-key-3" };
    faults.at("fileState:journal.place", 1, "EIO");
    expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBe(500);
    // The same bytes again: the key passes to its row, but the answer to that is lost.
    const disputed = disputeTransactions({ caller: "beginOp", outcome: "commit unanswered" });
    try {
      expect((await add(print.id, [["notes.txt", "first"]], fields)).status).toBeGreaterThanOrEqual(500);
      expect(disputed.unconsumed()).toEqual([]);
    } finally {
      disputed.mockRestore();
    }
    const other = await add(print.id, [["notes.txt", "other"]], fields);
    expect([other.status, other.body.code]).toEqual([409, "operation_key_reused"]);
    // Its own bytes still go in under it.
    const same = await add(print.id, [["notes.txt", "first"]], fields);
    expect([same.status, same.body.results?.[0]?.ok, same.body.code]).toEqual([200, true, undefined]);
  });

  it("refuses a keyed repeat whose bytes differ only in line endings, as the bytes sent differ", async () => {
    const { print } = await model();
    await add(print.id, [["box.scad", "cube(1);\r\n"]], { op_id: "endings-1" });
    const again = await add(print.id, [["box.scad", "cube(1);\n"]], { op_id: "endings-1" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("operation_key_reused");
  });

  it("packs a scene with a file it names as sent, whose kept name differs", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin%20" }] });
    const res = await add(print.id, [
      ["scene.gltf", scene],
      ["buffer.bin ", Buffer.from([0, 0, 0, 0])],
    ]);
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: { ok: boolean; filename?: string }) => [r.ok, r.filename])).toEqual([
      [true, "scene.glb"],
      [true, "scene.glb"],
    ]);
  });

  it("answers a scene's buffer an earlier try saved on its own as it was saved, when the try again packs the scene", async () => {
    const { print } = await model();
    const buffer = Buffer.from([0, 0, 0, 0]);
    const fields = { op_id: "scene-retry-1" };
    // The scene couldn't be packed the first time, so its buffer went in on its own.
    const first = await add(
      print.id,
      [
        ["scene.gltf", "{ not a scene"],
        ["buffer.bin", buffer],
      ],
      fields,
    );
    const [, saved] = first.body.results;
    expect([first.body.results[0].ok, saved.ok, saved.filename]).toEqual([false, true, "buffer.bin"]);
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    const again = await add(
      print.id,
      [
        ["scene.gltf", scene],
        ["buffer.bin", buffer],
      ],
      fields,
    );
    expect(again.status).toBe(200);
    const [packed, buffered] = again.body.results;
    expect([packed.ok, packed.filename]).toEqual([true, "scene.glb"]);
    expect(buffered).toMatchObject({ ok: true, id: saved.id, filename: "buffer.bin", kind: saved.kind });
  });

  it("answers a scene's buffer from its own receipt on a repeat, an error too, whatever the scene does", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    const files: [string, Buffer | string][] = [
      ["buffer.bin", Buffer.from([0, 0, 0, 0])],
      ["scene.gltf", scene],
    ];
    const fields = { op_id: "scene-gone-1" };
    // The scene couldn't be written the first time, so its buffer went in on its own...
    const first = await withGlbWritesFailing(() => add(print.id, files, fields));
    const [saved, unpacked] = first.body.results;
    expect([saved.ok, saved.filename, unpacked.ok]).toEqual([true, "buffer.bin", false]);
    // ...and has been deleted since.
    await request(app).delete(`/api/print/${print.id}/files/${saved.id}`).set(auth()).expect(200);
    const again = await add(print.id, files, fields);
    const [buffered, packed] = again.body.results;
    expect([packed.ok, packed.filename]).toEqual([true, "scene.glb"]);
    expect(buffered).toMatchObject({ ok: false, code: "operation_result_gone" });
  });

  it("keeps the files a scene an earlier try saved in it, not beside it, when the try again can't pack it", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    const files: [string, Buffer | string][] = [
      ["scene.gltf", scene],
      ["buffer.bin", Buffer.from([0, 0, 0, 0])],
      ["notes.txt", "notes"],
    ];
    const fields = { op_id: "scene-unpacked-1" };
    const first = await add(print.id, files, fields);
    expect(first.body.results.map((r: { ok: boolean; filename: string }) => [r.ok, r.filename])).toEqual([
      [true, "scene.glb"],
      [true, "scene.glb"],
      [true, "notes.txt"],
    ]);
    const again = await withGlbWritesFailing(() => add(print.id, files, fields));
    // Answered as the scene is this time, the buffer too: not saved again as a file of its own.
    expect(again.body.results.map((r: { ok: boolean; status?: number }) => [r.ok, r.status])).toEqual([
      [false, 500],
      [false, 500],
      [true, undefined],
    ]);
    expect(await prisma.printFile.count({ where: { printId: print.id, filename: "buffer.bin" } })).toBe(0);
  });

  it("saves the files a scene names on their own when the try that claimed it failed, and the next can't pack it", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    const files: [string, Buffer | string][] = [
      ["scene.gltf", scene],
      ["buffer.bin", Buffer.from([0, 0, 0, 0])],
      ["notes.txt", "notes"],
    ];
    const fields = { op_id: "scene-failed-1" };
    // Packed, but its .glb couldn't be placed: the scene's receipt says its try failed.
    faults.at("fileState:journal.place", 1, "EIO");
    const first = await add(print.id, files, fields);
    expect(first.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([false, false, true]);
    expect(await prisma.plateUploadAttempt.count({ where: { printId: print.id, status: "failed" } })).toBe(1);
    const again = await withGlbWritesFailing(() => add(print.id, files, fields));
    // The scene answered as it is this time; the buffer, in no saved scene, saved on its own.
    expect(again.body.results.map((r: { ok: boolean; filename?: string }) => [r.ok, r.filename])).toEqual([
      [false, undefined],
      [true, "buffer.bin"],
      [true, "notes.txt"],
    ]);
    expect(await prisma.printFile.count({ where: { printId: print.id, filename: "buffer.bin" } })).toBe(1);
  });

  it("answers a part two scenes share as not known whether it's saved, though the second scene is refused", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    // The first scene's .glb can't be placed, so whether it went in isn't known; the second's is refused as too big.
    faults.at("fileState:journal.place", 1, "EIO");
    const callerOf = () =>
      (new Error().stack ?? "").split("\n").find((line) => line.replace(/\\/g, "/").includes(SRC)) ?? "";
    const stat = fsPromises.stat;
    const staged: string[] = [];
    const sizing = vi.spyOn(fsPromises, "stat").mockImplementation((async (...args: unknown[]) => {
      const fromStage = callerOf().includes("stageSupportingFile");
      const real = (await Reflect.apply(stat, fsPromises, args)) as Awaited<ReturnType<typeof stat>>;
      if (fromStage && !staged.includes(String(args[0]))) staged.push(String(args[0]));
      if (!fromStage || staged.indexOf(String(args[0])) !== 1) return real;
      return Object.assign(Object.create(Object.getPrototypeOf(real)), real, { size: Number.MAX_SAFE_INTEGER });
    }) as never);
    let res: Awaited<ReturnType<typeof add>>;
    try {
      res = await add(
        print.id,
        [
          ["a.gltf", scene],
          ["b.gltf", scene],
          ["buffer.bin", Buffer.from([0, 0, 0, 0])],
          // One that goes in, so the call answers each file.
          ["notes.txt", "notes"],
        ],
        { as: "supporting" },
      );
    } finally {
      sizing.mockRestore();
    }
    expect(res.body.results.map((r: { ok: boolean; status?: number }) => [r.ok, r.status])).toEqual([
      [false, 500],
      [false, 413],
      [false, 500],
      [true, undefined],
    ]);
  });

  it("leaves nothing of a scene's .glb behind when writing it fails part-way", async () => {
    const { print } = await model();
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "buffer.bin" }] });
    const real = fsPromises.writeFile.bind(fsPromises);
    const tried: string[] = [];
    const writing = vi.spyOn(fsPromises, "writeFile").mockImplementation((async (
      file: Parameters<typeof real>[0],
      data: Parameters<typeof real>[1],
      ...rest: [Parameters<typeof real>[2]]
    ) => {
      if (!String(file).endsWith(".glb")) return real(file, data, ...rest);
      // Its first bytes written, then the disk fills.
      tried.push(String(file));
      await real(file, Buffer.from(data as Uint8Array).subarray(0, 8));
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    }) as typeof real);
    try {
      const res = await add(print.id, [
        ["scene.gltf", scene],
        ["buffer.bin", Buffer.from([0, 0, 0, 0])],
      ]);
      // The scene answered as not packed, and the buffer it named saved on its own all the same.
      expect(res.status).toBe(200);
      expect(res.body.results.map((r: { name: string; ok: boolean }) => [r.name, r.ok])).toEqual([
        ["scene.gltf", false],
        ["buffer.bin", true],
      ]);
    } finally {
      writing.mockRestore();
    }
    expect(tried).toHaveLength(1);
    expect(fs.existsSync(tried[0])).toBe(false);
  });

  it("answers a .gltf that can't be packed on its own, and adds the rest", async () => {
    const { print } = await model();
    const res = await add(print.id, [
      ["broken.gltf", "{ not a scene"],
      ["guide.pdf", "%PDF-1.4"],
    ]);
    expect(res.status).toBe(200);
    expect(res.body.results.map((r: { name: string; ok: boolean }) => [r.name, r.ok])).toEqual([
      ["broken.gltf", false],
      ["guide.pdf", true],
    ]);
  });

  it("refuses a keyed repeat of a .gltf that differs only in its formatting, as the bytes sent differ", async () => {
    const { print } = await model();
    const scene = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: 4, uri: "data:application/octet-stream;base64,AAAAAA==" }],
    });
    for (const as of ["plate", "supporting"]) {
      const fields = { op_id: `scene-${as}`, as };
      expect((await add(print.id, [["scene.gltf", scene]], fields)).body.results[0].ok).toBe(true);
      expect((await add(print.id, [["scene.gltf", scene]], fields)).status).toBe(200);
      // Packed to the same GLB, but not the bytes the key saved.
      const reformatted = await add(print.id, [["scene.gltf", `${scene}\n`]], fields);
      expect([as, reformatted.status, reformatted.body.code]).toEqual([as, 409, "operation_key_reused"]);
    }
  });

  it("removes the prepared print by its id only while it's still the print, as remove_model_file asks", async () => {
    const { print } = await model();
    const [first, second] = (
      await add(print.id, [
        ["first.gcode", "; first\nG28\n"],
        ["second.gcode", "; second\nG28\n"],
      ])
    ).body.results;
    expect((await patch(print.id, second.id, { role: "prepared" })).body.file.kind).toBe("prepared");
    // Read as the print before the role change landed: nothing goes.
    await expect(deletePreparedFile(owner.id, print.id, first.id)).rejects.toMatchObject({ code: "not_prepared" });
    expect(await prisma.printFile.count({ where: { id: { in: [first.id, second.id] } } })).toBe(2);
    // Nor once a role change has emptied the slot.
    await prisma.$transaction([
      prisma.print.update({ where: { id: print.id }, data: { preparedFileId: null } }),
      prisma.printFile.update({ where: { id: second.id }, data: { role: "SUPPORTING" } }),
    ]);
    await expect(deletePreparedFile(owner.id, print.id, second.id)).rejects.toMatchObject({ code: "not_prepared" });
    expect((await patch(print.id, second.id, { role: "prepared" })).body.file.kind).toBe("prepared");
    await deletePreparedFile(owner.id, print.id, second.id);
    expect(await prisma.printFile.findMany({ where: { printId: print.id }, select: { id: true } })).toEqual([
      { id: first.id },
    ]);
  });

  it("refuses a key in one store once the other has saved it, whichever saved it first", async () => {
    const { print } = await model();
    const write = (name: string, body: string) => {
      const at = path.join(dir, `${name}-${Date.now()}`);
      fs.writeFileSync(at, body);
      return at;
    };
    // Called one after the other, as two requests that picked their stores before either took the model's lane reach
    // the writers: the second finds the key taken.
    const keyed = () => {
      const hash = crypto.randomBytes(32).toString("hex");
      return { uploadId: hash.slice(0, 32), clientKey: `files:${hash}` };
    };
    const keys = keyed();
    await saveFile(owner.id, print.id, write("notes", "notes"), "notes.txt", null, {
      clientKey: keys.clientKey,
      plateKey: keys.uploadId,
    });
    await expect(
      addPlatesToPrint(owner.id, print.id, [
        {
          filename: "part.stl",
          tempFilePath: write("part", "solid p\nendsolid p\n"),
          clientUploadId: keys.uploadId,
          fileKey: keys.clientKey,
        },
      ]),
    ).rejects.toMatchObject({ code: "operation_key_reused" });
    // And the other way round.
    const other = keyed();
    await addPlatesToPrint(owner.id, print.id, [
      {
        filename: "part.stl",
        tempFilePath: write("part", "solid p\nendsolid p\n"),
        clientUploadId: other.uploadId,
        fileKey: other.clientKey,
      },
    ]);
    await expect(
      saveFile(owner.id, print.id, write("notes", "other"), "other.txt", null, {
        clientKey: other.clientKey,
        plateKey: other.uploadId,
      }),
    ).rejects.toMatchObject({ code: "operation_key_reused" });
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(2);
    expect(await prisma.printFile.count({ where: { printId: print.id } })).toBe(1);
  });

  it("keeps the print before when a file is given the prepared role, as a supporting file", async () => {
    const { print } = await model();
    const write = (name: string, body: string) => {
      const at = path.join(dir, `${name}-${Date.now()}`);
      fs.writeFileSync(at, body);
      return at;
    };
    await saveFileFromTemp(owner.id, print.id, write("a", "; a\nG28\n"), "a.gcode", null, { role: "PREPARED" });
    await saveFileFromTemp(owner.id, print.id, write("b", "; b\nG28\n"), "b.gcode", null, { role: "PREPARED" });
    const files = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { filename: "asc" } });
    expect(files.map((f) => [f.filename, f.role])).toEqual([
      ["a.gcode", "SUPPORTING"],
      ["b.gcode", "PREPARED"],
    ]);
    // And the slot names the new one.
    const { preparedFileId } = await prisma.print.findUniqueOrThrow({ where: { id: print.id } });
    expect(preparedFileId).toBe(files[1].id);
  });

  it("names a new model's files apart, two of a name kept as LICENSE (original).txt among them", async () => {
    const write = (body: string) => {
      const at = path.join(dir, `licence-${Math.random()}`);
      fs.writeFileSync(at, body);
      return at;
    };
    const plate = path.join(dir, `plate-two-${Date.now()}.stl`);
    fs.writeFileSync(plate, "solid t\nendsolid t\n");
    const { print } = await createPrint(
      owner.id,
      { title: `Two licences ${Date.now()}` },
      "Two",
      [{ filename: "own.stl", tempFilePath: plate }],
      {
        files: [
          { tempFilePath: write("CC0"), filename: "LICENSE.txt" },
          { tempFilePath: write("MIT"), filename: "LICENSE (original).txt" },
        ],
      },
    );
    const files = await prisma.printFile.findMany({ where: { printId: print.id, role: "SUPPORTING" } });
    expect(files.map((f) => f.filename).toSorted()).toEqual(["LICENSE (original) (2).txt", "LICENSE (original).txt"]);
  });

  it("keeps a sliced plate's facts when making it the print copies it across disks", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const original = path.join(
      STORAGE,
      (await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).storagePath,
    );
    faults.at("rename:journal.move", 1, "EXDEV");
    const made = await patch(print.id, plate.id, { name: "print.3mf", role: "prepared" });
    expect(made.status).toBe(200);
    // Its original goes once the copy is the row's.
    expect(fs.existsSync(original)).toBe(false);
    expect(made.body.file).toMatchObject({ filename: "print.3mf", kind: "prepared" });
    // What was read of it before the copy is its row's.
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: made.body.file.id } });
    expect(row.metadata).toMatchObject({ format: "gcode_3mf" });
  });

  it("finishes a cross-disk move's clean-up when its copy can't be looked at but the original is gone already", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const original = path.join(
      STORAGE,
      (await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).storagePath,
    );
    const copy = path.join(path.dirname(original), "print.3mf");
    faults.at("rename:journal.move", 1, "EXDEV");
    faults.at("fileState:journal.remove", 1, "EIO", { path: copy });
    // Once the copy is in place, before the commit: the original taken away behind Thingport's back.
    const committing = pauseAt("commit:journal");
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await committing.reachedBy(res);
    try {
      fs.rmSync(original);
    } finally {
      committing.release();
    }
    expect((await res).status).toBe(200);
    // Nothing left for a later start to finish.
    expect(await prisma.modelOperation.count({ where: { printId: print.id, status: "COMMITTED" } })).toBe(0);
    expect(fs.existsSync(copy)).toBe(true);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps a plate's original copied across disks when the copy goes before the original is removed", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const original = path.join(
      STORAGE,
      (await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } })).storagePath,
    );
    faults.at("rename:journal.move", 1, "EXDEV");
    // The clean-up's look at the copy, before its look at the original.
    const cleaning = pauseAt("fileState:journal.remove", 1);
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await cleaning.reachedBy(res);
    try {
      const copy = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, role: "PREPARED" } });
      fs.rmSync(path.join(STORAGE, copy.storagePath));
    } finally {
      cleaning.release();
    }
    expect((await res).status).toBe(200);
    expect(fs.existsSync(original)).toBe(true);
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(original);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("puts a file's own name back, not a numbered one, when its role change fails after the rename", async () => {
    const made = await kit.model(owner, { plates: ["part.stl", "other.stl"], supporting: ["spare.stl"] });
    const [spare] = made.files;
    // Named alike before names were numbered apart across plates and files.
    await prisma.printFile.update({ where: { id: spare.id }, data: { filename: "part.stl" } });
    const before = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    // The disk fails the plate's look at the renamed file.
    faults.at("fileState:rename.look", 1, "EIO", {
      path: path.join(STORAGE, path.dirname(before.storagePath), "arm.stl"),
    });
    const res = await patch(made.print.id, spare.id, { name: "arm.stl", role: "plate" });
    expect(res.status).toBe(500);
    const after = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    expect([after.filename, after.storagePath]).toEqual([before.filename, before.storagePath]);
  });

  it("refuses a sliced plate's facts for a copy across disks whose original changed while it was copied", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    faults.at("rename:journal.move", 1, "EXDEV");
    // The move's look at the original once it's copied.
    const copied = pauseAt("fileState:journal.move", 2);
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await copied.reachedBy(res);
    try {
      fs.appendFileSync(path.join(STORAGE, row.storagePath), "more");
    } finally {
      copied.release();
    }
    const done = await res;
    expect(done.status).toBe(409);
    expect(done.body.code).toBe("file_changed");
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).not.toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses a copy across disks of a file put in the original's place as it was opened, the original back since", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const original = path.join(STORAGE, row.storagePath);
    const bytes = fs.readFileSync(original);
    faults.at("rename:journal.move", 1, "EXDEV");
    const opening = pauseAt("open:journal.move", 1, { path: original });
    const opened = pauseAt("opened:journal.move", 1, { path: original });
    const open = fsPromises.open;
    const copies: string[] = [];
    const watching = vi.spyOn(fsPromises, "open").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith(".part")) copies.push(String(args[0]));
      return Reflect.apply(open, fsPromises, args);
    }) as never);
    let done: Awaited<ReturnType<typeof patch>>;
    try {
      const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
      // Another file in its place as the copy opens it, then the original back before anything looks at it again.
      await opening.reachedBy(res);
      try {
        fs.renameSync(original, `${original}.away`);
        fs.writeFileSync(original, "another file");
      } finally {
        opening.release();
      }
      await opened.reachedBy(res);
      try {
        fs.renameSync(`${original}.away`, original);
      } finally {
        opened.release();
      }
      done = await res;
    } finally {
      watching.mockRestore();
    }
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    // Refused as it was opened: nothing of the file in its place was copied.
    expect(copies).toEqual([]);
    expect(fs.readFileSync(original)).toEqual(bytes);
    expect(fs.existsSync(path.join(path.dirname(original), "print.3mf"))).toBe(false);
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).not.toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses a copy across disks that another file took the place of at its journalled name", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const original = path.join(STORAGE, row.storagePath);
    const bytes = fs.readFileSync(original);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The copy's look at its journalled name once written.
    const looking = pauseAt("fileState:journal.place", 1);
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await looking.reachedBy(res);
    let temp = "";
    try {
      const folder = path.dirname(original);
      temp = path.join(
        folder,
        fs.readdirSync(folder).find((name) => name.endsWith(".part"))!,
      );
      fs.writeFileSync(`${temp}.other`, "another file");
      fs.renameSync(`${temp}.other`, temp);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.readFileSync(original)).toEqual(bytes);
    expect(fs.existsSync(path.join(path.dirname(original), "print.3mf"))).toBe(false);
    // Not the copy's own file, so its undo leaves it.
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    fs.rmSync(temp);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses a copy across disks that another file took the place of just before it's installed", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const original = path.join(STORAGE, row.storagePath);
    const bytes = fs.readFileSync(original);
    const folder = path.dirname(original);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The claim's look at the copy's place, after the copy was looked at once written.
    const claiming = pauseAt("fileState:journal.place", 2);
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await claiming.reachedBy(res);
    let temp = "";
    try {
      temp = path.join(
        folder,
        fs.readdirSync(folder).find((name) => name.endsWith(".part"))!,
      );
      fs.writeFileSync(`${temp}.other`, "another file");
      fs.renameSync(`${temp}.other`, temp);
    } finally {
      claiming.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.readFileSync(original)).toEqual(bytes);
    // Never installed: it stays at the copy's name, which the undo leaves as not the copy's own.
    expect(fs.existsSync(path.join(folder, "print.3mf"))).toBe(false);
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    fs.rmSync(temp);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses a file added across disks that another took the place of once it landed, and leaves that one", async () => {
    const { print } = await model();
    const [first] = (await add(print.id, [["a.txt", "a"]])).body.results;
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: first.id } });
    const landedAt = path.join(STORAGE, path.dirname(row.storagePath), "notes.txt");
    faults.at("rename:journal.place", 1, "EXDEV");
    const landing = pauseAt("fileState:journal.landed", 1);
    const res = kit.start(() => add(print.id, [["notes.txt", "notes"]]));
    await landing.reachedBy(res);
    try {
      fs.writeFileSync(`${landedAt}.other`, "another file");
      fs.renameSync(`${landedAt}.other`, landedAt);
    } finally {
      landing.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.readFileSync(landedAt, "utf8")).toBe("another file");
    expect(await prisma.printFile.count({ where: { printId: print.id, filename: "notes.txt" } })).toBe(0);
    fs.rmSync(landedAt);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it.skipIf(process.platform === "win32")(
    "takes no sliced facts for the prepared print from a file written to in place since they were read, its time put back",
    async () => {
      const { print } = await model();
      const [job] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "supporting" })).body.results;
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
      const abs = path.join(STORAGE, row.storagePath);
      // The turn's look, after the two that read its facts: written to in place just then.
      const looking = pauseAt("fileState:rename.look", 3, { path: abs });
      const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
      await looking.reachedBy(res);
      try {
        await rewriteKeepingTime(abs);
      } finally {
        looking.release();
      }
      const done = await res;
      expect([done.status, done.body.code]).toEqual([400, "not_sliced"]);
      expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).not.toBe(job.id);
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it("answers a saved file with the row its commit wrote, reading the model no more after it", async () => {
    const { print } = await model();
    const temp = path.join(fs.mkdtempSync(path.join(STORAGE, "..", "save-")), "notes.txt");
    fs.writeFileSync(temp, "notes");
    const reads = vi.spyOn(prisma.print, "findUniqueOrThrow").mockRejectedValue(new Error("database gone"));
    let saved: Awaited<ReturnType<typeof saveFileFromTemp>>;
    try {
      saved = await saveFileFromTemp(owner.id, print.id, temp, "notes.txt", "text/plain");
    } finally {
      reads.mockRestore();
    }
    expect(saved).toMatchObject({ printId: print.id, filename: "notes.txt", role: "SUPPORTING" });
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put in a renamed file's place where it is when its role change fails after the rename", async () => {
    const { print } = await model();
    const [job] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "supporting" })).body.results;
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
    const renamed = path.join(STORAGE, path.dirname(row.storagePath), "final.3mf");
    // The role change's look at the renamed file, after the rename's own last look: another file, not sliced, put in its
    // place first.
    const looking = pauseAt("fileState:rename.look", 2, { path: renamed });
    const res = kit.start(() => patch(print.id, job.id, { name: "final.3mf", role: "prepared" }));
    await looking.reachedBy(res);
    try {
      fs.writeFileSync(`${renamed}.other`, "not sliced");
      fs.renameSync(`${renamed}.other`, renamed);
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(400);
    // Not moved to the old name for the file renamed: the put-back fails, and it stays where it was put.
    expect(fs.readFileSync(renamed, "utf8")).toBe("not sliced");
    expect(fs.existsSync(path.join(STORAGE, row.storagePath))).toBe(false);
    expect((await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } })).filename).toBe("final.3mf");
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("removes a model's first plate though its next one's file can't be looked at for its print facts", async () => {
    const made = await kit.model(owner, { plates: ["first.stl", "next.stl"] });
    const [first] = made.plates;
    faults.at("fileState:scan.plate", 1, "EIO");
    const res = await request(app).delete(`/api/print/${made.print.id}/plates/${first.id}`).set(auth());
    expect(res.status).toBe(200);
    expect(await prisma.plate.findUnique({ where: { id: first.id } })).toBeNull();
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("takes no facts to a copy across disks of a file other than the one read, though it shares the inode number", () => {
    const facts = { ino: "7", size: 3, mtimeNs: "5", metadata: null };
    const moved = {
      was: { ino: "8", size: 3, mtimeNs: "5" },
      now: { ino: "7", size: 3, mtimeNs: "5" },
      rewritten: false,
    };
    const after = factsMoved(facts, moved);
    expect(after && after.ino === moved.now.ino && after.size === moved.now.size).toBe(false);
  });

  it.skipIf(process.platform === "win32")("keeps a file's permissions when it's copied across disks", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    fs.chmodSync(path.join(STORAGE, row.storagePath), 0o600);
    faults.at("rename:journal.move", 1, "EXDEV");
    const done = await patch(print.id, plate.id, { name: "print.3mf", role: "prepared" });
    expect(done.status).toBe(200);
    const file = await prisma.printFile.findUniqueOrThrow({ where: { id: done.body.file.id } });
    expect(fs.statSync(path.join(STORAGE, file.storagePath)).mode & 0o777).toBe(0o600);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps no print facts read of the next first plate when it changes as they're read", async () => {
    const { print, plate: first } = await model();
    const [job] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const abs = path.join(STORAGE, (await prisma.plate.findUniqueOrThrow({ where: { id: job.id } })).storagePath);
    // The look after its facts are read, once the first plate has left the plates: written over between the two.
    const reading = pauseAt("fileState:scan.plate", 2, { path: abs });
    const res = kit.start(() => patch(print.id, first.id, { role: "supporting" }));
    await reading.reachedBy(res);
    try {
      fs.writeFileSync(abs, "not a zip any more");
    } finally {
      reading.release();
    }
    expect((await res).status).toBe(200);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedMetadata).toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("puts back a file written over between the move's look and its rename", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await renaming.reachedBy(res);
    try {
      // Written over in place right before the rename: the rename takes it, the same inode.
      fs.writeFileSync(from, "replaced");
    } finally {
      renaming.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    // The file the rename took is back where its plate says, and nothing is left at the new place.
    expect(fs.readFileSync(from, "utf8")).toBe("replaced");
    expect(fs.existsSync(path.join(path.dirname(from), "print.3mf"))).toBe(false);
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).not.toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("puts back a file written over before its rename when its journal can't record it", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await renaming.reachedBy(res);
    // The next write to the journal is the one recording the file as the rename took it.
    const failing = vi.spyOn(prisma.modelOperation, "update").mockRejectedValueOnce(new Error("database gone"));
    const before = mismatchedFiles();
    let done: Awaited<typeof res>;
    try {
      try {
        fs.writeFileSync(from, "replaced");
      } finally {
        renaming.release();
      }
      done = await res;
    } finally {
      failing.mockRestore();
    }
    expect(done.status).toBe(500);
    expect(fs.readFileSync(from, "utf8")).toBe("replaced");
    expect(fs.existsSync(path.join(path.dirname(from), "print.3mf"))).toBe(false);
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).not.toBeNull();
    // Put back at once, by its inode: its undo has nothing left to put back, so nothing is counted.
    expect(mismatchedFiles()).toBe(before);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("still knows a file it put back at once when its finished operation's row couldn't go the first time", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await renaming.reachedBy(res);
    faults.at("fileState:journal.landed", 1, "EIO");
    // The undone operation's row, kept by a failed delete: the model's next turn undoes it again.
    const clearing = vi.spyOn(prisma.modelOperation, "deleteMany").mockRejectedValueOnce(new Error("database gone"));
    const before = mismatchedFiles();
    try {
      try {
        fs.writeFileSync(from, "replaced");
      } finally {
        renaming.release();
      }
      expect((await res).status).toBe(500);
    } finally {
      clearing.mockRestore();
    }
    expect(fs.readFileSync(from, "utf8")).toBe("replaced");
    // The failed delete kept the undone operation's row.
    expect(await prisma.modelOperation.count({ where: { printId: print.id, kind: "file-role" } })).toBe(1);
    // The model's next turn undoes it again and clears it, knowing the file put back as its own: nothing is counted.
    expect((await add(print.id, [["more.txt", "more"]])).status).toBe(200);
    expect(await prisma.modelOperation.count({ where: { printId: print.id, kind: "file-role" } })).toBe(0);
    expect(mismatchedFiles()).toBe(before);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("puts back a file written over before its rename when its new place can't be looked at", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await renaming.reachedBy(res);
    faults.at("fileState:journal.landed", 1, "EIO");
    try {
      fs.writeFileSync(from, "replaced");
    } finally {
      renaming.release();
    }
    const done = await res;
    expect(done.status).toBe(500);
    expect(fs.readFileSync(from, "utf8")).toBe("replaced");
    expect(fs.existsSync(path.join(path.dirname(from), "print.3mf"))).toBe(false);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("counts once a moved file another took the place of before it could be put back at once", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const to = path.join(path.dirname(from), "print.3mf");
    faults.at("fileState:journal.landed", 1, "EIO");
    // The put-back's look at the new place, once the look after the rename failed.
    const puttingBack = pauseAt("fileState:journal.undo", 1, { path: to });
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await puttingBack.reachedBy(res);
    try {
      fs.writeFileSync(`${to}.other`, "another file");
      fs.renameSync(`${to}.other`, to);
    } finally {
      puttingBack.release();
    }
    expect((await res).status).toBe(500);
    expect(fs.readFileSync(to, "utf8")).toBe("another file");
    // Left, and counted by the undo alone.
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(to);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it.skipIf(process.platform === "win32")(
    "leaves a link put in place of a moved file before it could be put back at once",
    async () => {
      const { print } = await model();
      const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
      const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
      const from = path.join(STORAGE, row.storagePath);
      const to = path.join(path.dirname(from), "print.3mf");
      faults.at("fileState:journal.landed", 1, "EIO");
      // The put-back's look at the new place: the moved file put aside there, a link to it in its place.
      const puttingBack = pauseAt("fileState:journal.undo", 1, { path: to });
      const before = mismatchedFiles();
      const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
      await puttingBack.reachedBy(res);
      try {
        fs.renameSync(to, `${to}.real`);
        fs.symlinkSync(`${to}.real`, to);
      } finally {
        puttingBack.release();
      }
      expect((await res).status).toBe(500);
      // The link isn't moved back for the file: left, and counted.
      expect(fs.lstatSync(to).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(from)).toBe(false);
      expect(mismatchedFiles()).toBe(before + 1);
      fs.rmSync(to);
      fs.renameSync(`${to}.real`, from);
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it("leaves a file put at a move's new place while its old place was looked at, before it could be put back at once", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const to = path.join(path.dirname(from), "print.3mf");
    faults.at("fileState:journal.landed", 1, "EIO");
    // The put-back's look at the old place, once the look after the rename failed.
    const puttingBack = pauseAt("fileState:journal.undo", 1, { path: from });
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await puttingBack.reachedBy(res);
    try {
      fs.writeFileSync(`${to}.other`, "another file");
      fs.renameSync(`${to}.other`, to);
    } finally {
      puttingBack.release();
    }
    expect((await res).status).toBe(500);
    // Not taken to the old place, where the row would serve it: left, and counted by the undo alone.
    expect(fs.readFileSync(to, "utf8")).toBe("another file");
    expect(fs.existsSync(from)).toBe(false);
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(to);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("counts a file at a move's old place with its inode but not its stamp, when the move didn't put it back", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const to = path.join(path.dirname(from), "print.3mf");
    faults.at("fileState:journal.landed", 1, "EIO");
    const puttingBack = pauseAt("fileState:journal.undo", 1, { path: to });
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await puttingBack.reachedBy(res);
    try {
      // Taken back by something else and written to: its inode, at its old place, but not the file the move journalled.
      fs.renameSync(to, from);
      fs.appendFileSync(from, "more");
    } finally {
      puttingBack.release();
    }
    expect((await res).status).toBe(500);
    expect(fs.readFileSync(from).subarray(-4).toString()).toBe("more");
    // Left, and counted: the move never said it put it back.
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(from);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("puts a case-only rename's file back in its old spelling when its second step fails", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    // Only a disk that folds case renames through a name between the two.
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    faults.at("rename:journal.move", 2, "EIO");
    // Written to once the second step failed, before the undo looks at it (the move's second look at its file), so
    // the undo can't tell it by its stamp: only by its inode, at once.
    const undoing = pauseAt("fileState:journal.move", 2);
    const before = mismatchedFiles();
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await undoing.reachedBy(res);
    try {
      const between = fs.readdirSync(path.dirname(from)).find((name) => name.endsWith(".move"));
      fs.appendFileSync(path.join(path.dirname(from), between!), " and more");
    } finally {
      undoing.release();
    }
    const done = await res;
    expect(done.status).toBe(500);
    const names = fs.readdirSync(path.dirname(from));
    expect(names).toContain("notes.txt");
    expect(fs.readFileSync(from, "utf8").endsWith(" and more")).toBe(true);
    // The move put it back itself, so its undo knows it, written to as it is, and counts nothing.
    expect(mismatchedFiles()).toBe(before);
    expect(names.filter((name) => name.endsWith(".move"))).toEqual([]);
    expect((await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } })).filename).toBe("notes.txt");
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a case-only rename's journalled name while its old spelling was looked at", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    faults.at("rename:journal.move", 2, "EIO");
    // The halfway put-back's look at the old spelling, once the second step failed.
    const looking = pauseAt("fileState:journal.move", 2, { path: from });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let between: string | undefined;
    try {
      between = path.join(
        path.dirname(from),
        fs.readdirSync(path.dirname(from)).find((name) => name.endsWith(".move"))!,
      );
      fs.writeFileSync(`${between}.other`, "another file");
      fs.renameSync(`${between}.other`, between);
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(500);
    // Not taken to the old spelling, where the row would serve it: left at the journalled name, as it was put there.
    const back = fs.existsSync(from) ? fs.readFileSync(from, "utf8") : null;
    expect(back).not.toBe("another file");
    expect(fs.readFileSync(between!, "utf8")).toBe("another file");
    fs.rmSync(between!);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a case-only rename's journalled name between its two steps where it was put", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // The look at the journalled name right before the second step (the first is the old spelling's).
    const looking = pauseAt("fileState:journal.source", 2);
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let between: string | undefined;
    try {
      between = path.join(
        path.dirname(from),
        fs.readdirSync(path.dirname(from)).find((name) => name.endsWith(".move"))!,
      );
      fs.writeFileSync(`${between}.other`, "another file");
      fs.renameSync(`${between}.other`, between);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    // Not taken to the new spelling, which the row's old one names on this disk: left where it was put.
    const served = fs.existsSync(from) ? fs.readFileSync(from, "utf8") : null;
    expect(served).not.toBe("another file");
    expect(fs.readFileSync(between!, "utf8")).toBe("another file");
    fs.rmSync(between!);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("puts a case-only rename's file, written to as it went, back in its old spelling when the look between fails", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // Written to right before its first step, so its undo can't tell it by the stamp it was found with.
    const stepping = pauseAt("rename:journal.move", 1);
    faults.at("fileState:journal.source", 2, "EIO");
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await stepping.reachedBy(res);
    try {
      fs.appendFileSync(from, " and more");
    } finally {
      stepping.release();
    }
    expect((await res).status).toBe(500);
    const names = fs.readdirSync(path.dirname(from));
    expect(names).toContain("notes.txt");
    expect(fs.readFileSync(from, "utf8").endsWith(" and more")).toBe(true);
    expect(names.filter((name) => name.endsWith(".move"))).toEqual([]);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  // The journalled name a running case-only rename of the model's goes through.
  const viaOf = async (printId: string) => {
    const op = await prisma.modelOperation.findFirstOrThrow({ where: { printId, status: "RUNNING" } });
    return (op.entries as { t: string; via?: string }[]).find((entry) => entry.t === "move" && entry.via)!.via!;
  };

  it("leaves a file at a case-only rename's journalled name before its first step, refusing the rename", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // The look at the new spelling, before the journalled name is: another file at the journalled name just then.
    const looking = pauseAt("fileState:journal.target", 1, { path: path.join(path.dirname(from), "Notes.txt") });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let via = "";
    try {
      via = await viaOf(made.print.id);
      fs.writeFileSync(via, "another file");
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(409);
    expect(fs.readFileSync(via, "utf8")).toBe("another file");
    expect(fs.readdirSync(path.dirname(from))).toContain("notes.txt");
    fs.rmSync(via);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a case-only rename's new spelling between its two steps, refusing the rename", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    const bytes = fs.readFileSync(from, "utf8");
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    const to = path.join(path.dirname(from), "Notes.txt");
    // Its third look at the new spelling, once the first step freed it: another file put there just then.
    const looking = pauseAt("fileState:journal.target", 3, { path: to });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let via = "";
    try {
      via = await viaOf(made.print.id);
      fs.writeFileSync(to, "another file");
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(409);
    // Not renamed over: it stays, and the file moved waits at the journalled name.
    expect(fs.readFileSync(to, "utf8")).toBe("another file");
    expect(fs.readFileSync(via, "utf8")).toBe(bytes);
    fs.rmSync(via);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file at a case-only rename's journalled name when its file is put back at once", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    const bytes = fs.readFileSync(from, "utf8");
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // The landed file can't be looked at, so it's put back at once: another file at the journalled name, free since
    // the rename's second step, as the put-back starts.
    faults.at("fileState:journal.landed", 1, "EIO");
    const looking = pauseAt("fileState:journal.undo", 1, { path: from });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let via = "";
    try {
      via = await viaOf(made.print.id);
      fs.writeFileSync(via, "another file");
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(500);
    // Never renamed over: the put-back, and the undo after it, leave it.
    expect(fs.readFileSync(via, "utf8")).toBe("another file");
    expect(fs.readFileSync(from, "utf8")).toBe(bytes);
    fs.rmSync(via);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a case-only rename's journalled name while its put-back looked at the old spelling", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // The landed file can't be looked at, so it's put back at once: paused at the put-back's look at the old spelling
    // between its two steps.
    faults.at("fileState:journal.landed", 1, "EIO");
    const looking = pauseAt("fileState:journal.undo", 3, { path: from });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
    await looking.reachedBy(res);
    let between: string | undefined;
    try {
      between = path.join(
        path.dirname(from),
        fs.readdirSync(path.dirname(from)).find((name) => name.endsWith(".move"))!,
      );
      fs.writeFileSync(`${between}.other`, "another file");
      fs.renameSync(`${between}.other`, between);
    } finally {
      looking.release();
    }
    expect((await res).status).toBe(500);
    // Not taken to the old spelling, where the row would serve it: left at the journalled name, as it was put there.
    const back = fs.existsSync(from) ? fs.readFileSync(from, "utf8") : null;
    expect(back).not.toBe("another file");
    expect(fs.readFileSync(between!, "utf8")).toBe("another file");
    fs.rmSync(between!);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a rename's new name while its rollback looked at the old one", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    const to = path.join(path.dirname(from), "guide.txt");
    // The rename's commit rolls back, so its move is undone: paused at the undo's look at the old name, under its claim.
    const disputed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    const looking = pauseAt("fileState:journal.undo", 2, { path: from });
    let status: number;
    try {
      const res = kit.start(() => patch(made.print.id, notes.id, { name: "guide.txt" }));
      await looking.reachedBy(res);
      try {
        fs.writeFileSync(`${to}.other`, "another file");
        fs.renameSync(`${to}.other`, to);
      } finally {
        looking.release();
      }
      status = (await res).status;
    } finally {
      disputed.mockRestore();
    }
    expect(status).toBeGreaterThanOrEqual(500);
    // Not taken to the old name, where the row serves it: left where it was put.
    const back = fs.existsSync(from) ? fs.readFileSync(from, "utf8") : null;
    expect(back).not.toBe("another file");
    expect(fs.readFileSync(to, "utf8")).toBe("another file");
    fs.rmSync(to);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file put at a case-only rename's journalled name while its rollback looked at the old spelling", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    // The rename's commit rolls back, so its move is undone through the journalled name: paused at the undo's look at
    // the old spelling between its two steps.
    const disputed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    const looking = pauseAt("fileState:journal.undo", 3, { path: from });
    let between: string | undefined;
    let status: number;
    try {
      const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
      await looking.reachedBy(res);
      try {
        between = path.join(
          path.dirname(from),
          fs.readdirSync(path.dirname(from)).find((name) => name.endsWith(".move"))!,
        );
        fs.writeFileSync(`${between}.other`, "another file");
        fs.renameSync(`${between}.other`, between);
      } finally {
        looking.release();
      }
      status = (await res).status;
    } finally {
      disputed.mockRestore();
    }
    expect(status).toBeGreaterThanOrEqual(500);
    const back = fs.existsSync(from) ? fs.readFileSync(from, "utf8") : null;
    expect(back).not.toBe("another file");
    expect(fs.readFileSync(between!, "utf8")).toBe("another file");
    fs.rmSync(between!);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("puts a case-only rename's file back in its old spelling when its journal can't record a write", async (ctx) => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    if (!fs.existsSync(path.join(path.dirname(from), "NOTES.TXT"))) ctx.skip();
    const real = fsPromises.rename.bind(fsPromises);
    const renamed: string[] = [];
    const watching = vi.spyOn(fsPromises, "rename").mockImplementation(async (a, b) => {
      renamed.push(String(b));
      return real(a, b);
    });
    let before: number;
    let done: Awaited<ReturnType<typeof patch>>;
    try {
      const renaming = pauseAt("rename:journal.move");
      const res = kit.start(() => patch(made.print.id, notes.id, { name: "Notes.txt" }));
      await renaming.reachedBy(res);
      const failing = vi.spyOn(prisma.modelOperation, "update").mockRejectedValueOnce(new Error("database gone"));
      before = mismatchedFiles();
      try {
        try {
          fs.writeFileSync(from, "replaced");
        } finally {
          renaming.release();
        }
        done = await res;
      } finally {
        failing.mockRestore();
      }
    } finally {
      watching.mockRestore();
    }
    expect(done.status).toBe(500);
    // Back through the journalled name, then to its old spelling.
    const [through, back] = renamed.slice(-2);
    expect(through.endsWith(".move")).toBe(true);
    expect(back).toBe(from);
    const names = fs.readdirSync(path.dirname(from));
    expect(names).toContain("notes.txt");
    expect(names).not.toContain("Notes.txt");
    expect(fs.readFileSync(from, "utf8")).toBe("replaced");
    // Back in its old spelling at once, by its inode: its undo has nothing left to put back, so nothing is counted.
    expect(mismatchedFiles()).toBe(before);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("leaves a file that looks like a copy across disks, put in its place, when the copy is refused", async (ctx) => {
    if (!lookalikesPossible) ctx.skip();
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const to = path.join(STORAGE, path.dirname(notes.storagePath), "readme.txt");
    faults.at("rename:journal.move", 1, "EXDEV");
    const landing = pauseAt("fileState:journal.landed");
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "readme.txt" }));
    await landing.reachedBy(res);
    let other: bigint;
    try {
      // Another file in the copy's place: the same bytes, size and modified time, another inode.
      other = replaceWithLookalike(to);
    } finally {
      landing.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.statSync(to, { bigint: true }).ino).toBe(other!);
    expect(fs.existsSync(path.join(STORAGE, notes.storagePath))).toBe(true);
    fs.rmSync(to);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("moves nothing when another file took the original's place before the rename", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const looking = pauseAt("fileState:journal.source");
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await looking.reachedBy(res);
    try {
      // Another file, another inode, put where the original was.
      fs.writeFileSync(`${from}.other`, "another");
      fs.renameSync(`${from}.other`, from);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.readFileSync(from, "utf8")).toBe("another");
    expect(fs.existsSync(path.join(path.dirname(from), "print.3mf"))).toBe(false);
    // Nothing was moved, so its undo had nothing to put back: no file it couldn't is counted.
    expect(mismatchedFiles()).toBe(before);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("moves nothing when another file took the original's place while its new place was looked at", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["job.3mf", await slicedThreeMf()]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    const from = path.join(STORAGE, row.storagePath);
    const looking = pauseAt("fileState:journal.target");
    const before = mismatchedFiles();
    const res = kit.start(() => patch(print.id, plate.id, { name: "print.3mf", role: "prepared" }));
    await looking.reachedBy(res);
    try {
      fs.writeFileSync(`${from}.other`, "another");
      fs.renameSync(`${from}.other`, from);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.readFileSync(from, "utf8")).toBe("another");
    expect(fs.existsSync(path.join(path.dirname(from), "print.3mf"))).toBe(false);
    expect(mismatchedFiles()).toBe(before);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps no hash or size of bytes a converted file no longer has, after a write during its move", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["extra.stl", "solid e\nendsolid e\n"]], { as: "plate" })).body.results;
    // As the backfill records it, read of the bytes before the move.
    const row = await prisma.plate.update({ where: { id: plate.id }, data: { contentSha256: "f".repeat(64) } });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const toFile = kit.start(() => patch(print.id, plate.id, { name: "spare.stl", role: "supporting" }));
    await renaming.reachedBy(toFile);
    try {
      // Appended to in place right before the rename: the same inode, so the file moved.
      fs.appendFileSync(from, "solid more\nendsolid more\n");
    } finally {
      renaming.release();
    }
    const asFile = await toFile;
    expect(asFile.status).toBe(200);
    const file = await prisma.printFile.findUniqueOrThrow({ where: { id: asFile.body.file.id } });
    expect([file.size, file.contentSha256]).toEqual([fs.statSync(path.join(STORAGE, file.storagePath)).size, null]);

    // And back to a plate, the same: only its role changing, from a place of its own, so the move is the conversion's.
    const elsewhere = path.join(path.dirname(file.storagePath), "elsewhere.stl");
    fs.renameSync(path.join(STORAGE, file.storagePath), path.join(STORAGE, elsewhere));
    await prisma.printFile.update({
      where: { id: file.id },
      data: { storagePath: elsewhere, contentSha256: "f".repeat(64) },
    });
    const again = pauseAt("rename:journal.move");
    const toPlate = kit.start(() => patch(print.id, file.id, { role: "plate" }));
    await again.reachedBy(toPlate);
    try {
      fs.appendFileSync(path.join(STORAGE, elsewhere), "solid last\nendsolid last\n");
    } finally {
      again.release();
    }
    const asPlate = await toPlate;
    expect(asPlate.status).toBe(200);
    const back = await prisma.plate.findUniqueOrThrow({ where: { id: asPlate.body.file.id } });
    expect(back.storagePath).not.toBe(elsewhere);
    expect([back.size, back.contentSha256]).toEqual([fs.statSync(path.join(STORAGE, back.storagePath)).size, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps no hash or size of bytes a plate no longer has, after a write as it's renamed", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["wing.stl", "solid w\nendsolid w\n"]], { as: "plate" })).body.results;
    // What was read of it before: its hash, and a check and format as a 3MF's opening records them.
    const row = await prisma.plate.update({
      where: { id: plate.id },
      data: { contentSha256: "f".repeat(64), qualityCheck: { version: 1, status: "skipped" }, format: {} },
    });
    const from = path.join(STORAGE, row.storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(print.id, plate.id, { name: "flap.stl" }));
    await renaming.reachedBy(res);
    try {
      fs.appendFileSync(from, "solid more\nendsolid more\n");
    } finally {
      renaming.release();
    }
    expect((await res).status).toBe(200);
    const after = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    expect(path.basename(after.storagePath)).toBe("flap.stl");
    expect([after.size, after.contentSha256]).toEqual([fs.statSync(path.join(STORAGE, after.storagePath)).size, null]);
    expect([after.qualityCheck, after.format]).toEqual([null, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("keeps nothing read of a prepared print written to as it's renamed", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], prepared: "job.gcode" });
    const [job] = made.files;
    // What was read of it before, as reading its facts and the backfill record them.
    await prisma.printFile.update({
      where: { id: job.id },
      data: { metadata: { print_time: 60 }, contentSha256: "f".repeat(64) },
    });
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() => patch(made.print.id, job.id, { name: "print.gcode" }));
    await renaming.reachedBy(res);
    try {
      fs.appendFileSync(path.join(STORAGE, job.storagePath), "G1 X1\n");
    } finally {
      renaming.release();
    }
    expect((await res).status).toBe(200);
    const row = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
    expect([row.filename, row.role, row.metadata, row.contentSha256]).toEqual(["print.gcode", "PREPARED", null, null]);
    const print = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
    expect(print.preparedFileId).toBe(job.id);
  });

  it("leaves a file that looks like the moved one, put in its place, when the move is refused", async (ctx) => {
    if (!lookalikesPossible) ctx.skip();
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    const to = path.join(path.dirname(from), "readme.txt");
    const landing = pauseAt("fileState:journal.landed");
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "readme.txt" }));
    await landing.reachedBy(res);
    let other: bigint;
    try {
      // Another file in the moved one's place: the same bytes, size and modified time, another inode.
      other = replaceWithLookalike(to);
    } finally {
      landing.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    // Left where it was put, not taken back as the moved file.
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.statSync(to, { bigint: true }).ino).toBe(other!);
    fs.renameSync(to, from);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("refuses a move whose file is gone from its new place before the change commits", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const landing = pauseAt("fileState:journal.landed");
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "readme.txt" }));
    await landing.reachedBy(res);
    try {
      fs.rmSync(path.join(STORAGE, path.dirname(notes.storagePath), "readme.txt"));
    } finally {
      landing.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect((await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } })).storagePath).toBe(notes.storagePath);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("refuses a copy across disks that's gone from where it landed before the change commits", async () => {
    const { print } = await model();
    const [plate] = (await add(print.id, [["extra.stl", "solid e\nendsolid e\n"]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: plate.id } });
    faults.at("rename:journal.move", 1, "EXDEV");
    const landing = pauseAt("fileState:journal.landed");
    // A supporting file, which reads no facts of its own to catch it.
    const res = kit.start(() => patch(print.id, plate.id, { name: "spare.stl", role: "supporting" }));
    await landing.reachedBy(res);
    try {
      fs.rmSync(path.join(STORAGE, path.dirname(row.storagePath), "spare.stl"));
    } finally {
      landing.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(fs.existsSync(path.join(STORAGE, row.storagePath))).toBe(true);
    expect(await prisma.plate.findUnique({ where: { id: plate.id } })).not.toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "takes a link that leads nowhere for a taken place, and renames to a free one",
    async () => {
      const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
      const [notes] = made.files;
      const link = path.join(STORAGE, path.dirname(notes.storagePath), "manual.txt");
      fs.symlinkSync(path.join(dir, "nowhere.txt"), link);
      try {
        const res = await patch(made.print.id, notes.id, { name: "manual.txt" });
        expect(res.status).toBe(200);
        const after = await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } });
        expect(path.join(STORAGE, after.storagePath)).not.toBe(link);
        expect(fs.existsSync(path.join(STORAGE, after.storagePath))).toBe(true);
      } finally {
        fs.unlinkSync(link);
      }
    },
  );

  it("puts a renamed file back, or never moves it, when the disk fails a move's looks", async () => {
    const made = await kit.model(owner, { plates: ["own.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    for (const site of ["fileState:journal.landed", "fileState:journal.source"] as const) {
      faults.at(site, 1, "EIO");
      expect([site, (await patch(made.print.id, notes.id, { name: "readme.txt" })).status]).toEqual([site, 500]);
      const after = await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } });
      expect(after.storagePath).toBe(notes.storagePath);
      expect(fs.existsSync(path.join(STORAGE, notes.storagePath))).toBe(true);
    }
  });

  it("clears what was read of a sliced file written over while it waited to be made the print", async () => {
    const { print } = await model();
    const [, spare] = (
      await add(print.id, [
        ["kept.gcode", "; kept\nG28\n"],
        ["spare.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"],
      ])
    ).body.results;
    // With a hash, as the backfill records one.
    const row = await prisma.printFile.update({ where: { id: spare.id }, data: { contentSha256: "f".repeat(64) } });
    expect(row.metadata).not.toBeNull();
    const queued = holdLane(print.id);
    const res = kit.start(() => patch(print.id, spare.id, { role: "prepared" }));
    try {
      await queued.reachedBy(res);
      // Read before its turn, then written over: what was read is of other bytes.
      fs.writeFileSync(
        path.join(STORAGE, row.storagePath),
        "; estimated printing time (normal mode) = 1h 30m\nG28\nG1\n",
      );
    } finally {
      await queued.release();
    }
    expect((await res).status).toBe(200);
    const after = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    expect(after.role).toBe("PREPARED");
    expect(after.metadata).toBeNull();
    // Nor the hash of those bytes; the size it was saved with stays.
    expect(after.contentSha256).toBeNull();
    expect(after.size).toBe(row.size);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a file that wasn't there when its facts were read, made the print with bytes back since", async () => {
    const { print } = await model();
    const [, spare] = (
      await add(print.id, [
        ["kept.gcode", "; kept\nG28\n"],
        ["spare.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"],
      ])
    ).body.results;
    const row = await prisma.printFile.update({ where: { id: spare.id }, data: { contentSha256: "f".repeat(64) } });
    const abs = path.join(STORAGE, row.storagePath);
    // Gone as its facts are read, before its turn.
    fs.renameSync(abs, `${abs}.away`);
    const queued = holdLane(print.id);
    const res = kit.start(() => patch(print.id, spare.id, { role: "prepared" }));
    try {
      await queued.reachedBy(res);
      // Other bytes at its place: nothing tells they're the ones hashed.
      fs.unlinkSync(`${abs}.away`);
      fs.writeFileSync(abs, "; estimated printing time (normal mode) = 2h\nG28\nG1\n");
    } finally {
      await queued.release();
    }
    expect((await res).status).toBe(200);
    const after = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    expect([after.role, after.metadata, after.contentSha256]).toEqual(["PREPARED", null, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a file written over while it waited to be renamed and made the print in one request", async () => {
    const { print } = await model();
    const [, spare] = (
      await add(print.id, [
        ["kept.gcode", "; kept\nG28\n"],
        ["spare.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"],
      ])
    ).body.results;
    const row = await prisma.printFile.update({ where: { id: spare.id }, data: { contentSha256: "f".repeat(64) } });
    const queued = holdLane(print.id);
    const res = kit.start(() => patch(print.id, spare.id, { name: "final.gcode", role: "prepared" }));
    try {
      await queued.reachedBy(res);
      // Read before its turn, then written over: the move finds the new bytes, but the facts and hash are the old ones'.
      fs.writeFileSync(path.join(STORAGE, row.storagePath), "; estimated printing time (normal mode) = 2h\nG28\nG1\n");
    } finally {
      await queued.release();
    }
    expect((await res).status).toBe(200);
    const after = await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } });
    expect([after.filename, after.role]).toEqual(["final.gcode", "PREPARED"]);
    expect(after.metadata).toBeNull();
    expect(after.contentSha256).toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a plate written over while it waited to be made the print", async () => {
    const { print } = await model();
    const [job] = (
      await add(print.id, [["job.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"]], { as: "plate" })
    ).body.results;
    const row = await prisma.plate.update({ where: { id: job.id }, data: { contentSha256: "f".repeat(64) } });
    const queued = holdLane(print.id);
    const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
    try {
      await queued.reachedBy(res);
      fs.writeFileSync(path.join(STORAGE, row.storagePath), "; estimated printing time (normal mode) = 2h\nG28\nG1\n");
    } finally {
      await queued.release();
    }
    const done = await res;
    expect(done.status).toBe(200);
    const made = await prisma.printFile.findUniqueOrThrow({ where: { id: done.body.file.id } });
    expect(made.role).toBe("PREPARED");
    expect(made.contentSha256).toBeNull();
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a plate that wasn't there when its facts were read, made the print with bytes back since", async () => {
    const { print } = await model();
    const [job] = (
      await add(print.id, [["job.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"]], { as: "plate" })
    ).body.results;
    const row = await prisma.plate.update({ where: { id: job.id }, data: { contentSha256: "f".repeat(64) } });
    const abs = path.join(STORAGE, row.storagePath);
    fs.renameSync(abs, `${abs}.away`);
    const queued = holdLane(print.id);
    const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
    try {
      await queued.reachedBy(res);
      fs.unlinkSync(`${abs}.away`);
      fs.writeFileSync(abs, "; estimated printing time (normal mode) = 2h\nG28\nG1\n");
    } finally {
      await queued.release();
    }
    const done = await res;
    expect(done.status).toBe(200);
    const made = await prisma.printFile.findUniqueOrThrow({ where: { id: done.body.file.id } });
    expect([made.role, made.contentSha256, made.metadata]).toEqual(["PREPARED", null, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a plate written over while its facts were read, before it's made the print", async () => {
    const { print } = await model();
    const [job] = (
      await add(print.id, [["job.gcode", "; estimated printing time (normal mode) = 30m\nG28\n"]], { as: "plate" })
    ).body.results;
    const row = await prisma.plate.update({ where: { id: job.id }, data: { contentSha256: "f".repeat(64) } });
    const abs = path.join(STORAGE, row.storagePath);
    // The facts' second look, after they're read: the file is written over between the two.
    const reading = pauseAt("fileState:rename.look", 2, { path: abs });
    const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
    await reading.reachedBy(res);
    try {
      fs.writeFileSync(abs, "; estimated printing time (normal mode) = 2h\nG28\nG1\n");
    } finally {
      reading.release();
    }
    const done = await res;
    expect(done.status).toBe(200);
    const made = await prisma.printFile.findUniqueOrThrow({ where: { id: done.body.file.id } });
    expect([made.role, made.contentSha256, made.metadata]).toEqual(["PREPARED", null, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("clears the hash of a plate with no print facts written over after they were looked at, as it's made the print", async () => {
    const { print } = await model();
    // Named as a sliced file, though nothing can be read of it.
    const [job] = (await add(print.id, [["job.gcode.3mf", "not a zip"]], { as: "plate" })).body.results;
    const row = await prisma.plate.update({ where: { id: job.id }, data: { contentSha256: "f".repeat(64) } });
    const abs = path.join(STORAGE, row.storagePath);
    // Its look in place, after the facts were found to hold in the turn: the file is written over between the two.
    const moving = pauseAt("fileState:rename.look", 4, { path: abs });
    const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
    await moving.reachedBy(res);
    try {
      fs.writeFileSync(abs, "still not a zip");
    } finally {
      moving.release();
    }
    const done = await res;
    expect(done.status).toBe(200);
    const made = await prisma.printFile.findUniqueOrThrow({ where: { id: done.body.file.id } });
    expect([made.role, made.contentSha256, made.metadata]).toEqual(["PREPARED", null, null]);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("refuses to make a plate a supporting file when its file is gone at the last look before the commit", async () => {
    const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
    const [, second] = made.plates;
    const abs = path.join(STORAGE, second.storagePath);
    const to = path.join(path.dirname(abs), "kept.stl");
    // One request changes the name and the role: the look before the commit, at the new name the move put it at,
    // finds it gone.
    const looking = pauseAt("fileState:rename.look", 1, { path: to });
    const res = kit.start(() => patch(made.print.id, second.id, { name: "kept.stl", role: "supporting" }));
    await looking.reachedBy(res);
    try {
      fs.renameSync(to, `${to}.gone`);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
    expect(await prisma.printFile.count({ where: { printId: made.print.id } })).toBe(0);
    // Still the plate it was, its name and place unchanged.
    const kept = await prisma.plate.findUniqueOrThrow({ where: { id: second.id } });
    expect([kept.filename, kept.storagePath]).toEqual([second.filename, second.storagePath]);
    fs.renameSync(`${to}.gone`, abs);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  // A layout where plates and files have places of their own, so a change between them moves the file.
  async function withPlatesApart<T>(run: () => Promise<T>): Promise<T> {
    const previous = await getStorageTemplate();
    await setStorageTemplate("{category-or-folder}/{model}/plate-{plate}/{filename}");
    try {
      return await run();
    } finally {
      await setStorageTemplate(previous);
    }
  }

  it("refuses to make a plate a supporting file when another file took its place once moved", () =>
    withPlatesApart(async () => {
      const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
      const [, second] = made.plates;
      const print = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
      const to = path.join(
        STORAGE,
        await printFileStoragePathFor(
          print,
          { storagePath: second.storagePath, folder: null, plateId: second.id },
          "second.stl",
        ),
      );
      expect(to).not.toBe(path.join(STORAGE, second.storagePath));
      // The last look, at the place the move put it: another file put there just then.
      const looking = pauseAt("fileState:rename.look", 1, { path: to });
      const res = kit.start(() => patch(made.print.id, second.id, { role: "supporting" }));
      await looking.reachedBy(res);
      try {
        fs.writeFileSync(`${to}.other`, "another file");
        fs.renameSync(`${to}.other`, to);
      } finally {
        looking.release();
      }
      const done = await res;
      expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
      expect(await prisma.printFile.count({ where: { printId: made.print.id } })).toBe(0);
      // Not the file moved: left where it was put.
      expect(fs.readFileSync(to, "utf8")).toBe("another file");
      fs.rmSync(to);
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    }));

  it.skipIf(process.platform === "win32")(
    "refuses to make a plate a supporting file when its copy across disks is written to in place before the commit",
    () =>
      withPlatesApart(async () => {
        const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
        const [, second] = made.plates;
        const from = path.join(STORAGE, second.storagePath);
        const bytes = fs.readFileSync(from);
        const print = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
        const to = path.join(
          STORAGE,
          await printFileStoragePathFor(
            print,
            { storagePath: second.storagePath, folder: null, plateId: second.id },
            "second.stl",
          ),
        );
        faults.at("rename:journal.move", 1, "EXDEV");
        // The last look before the commit, at the copy: written to in place just then, its time put back.
        const looking = pauseAt("fileState:rename.look", 1, { path: to });
        const res = kit.start(() => patch(made.print.id, second.id, { role: "supporting" }));
        await looking.reachedBy(res);
        try {
          await rewriteKeepingTime(to);
        } finally {
          looking.release();
        }
        const done = await res;
        expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
        expect(await prisma.printFile.count({ where: { printId: made.print.id } })).toBe(0);
        const kept = await prisma.plate.findUniqueOrThrow({ where: { id: second.id } });
        expect(kept.storagePath).toBe(second.storagePath);
        expect(fs.readFileSync(from)).toEqual(bytes);
        // Not the copy as it landed, so its undo leaves it where it is.
        expect(fs.existsSync(to)).toBe(true);
        fs.rmSync(to, { force: true });
        await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
      }),
  );

  it.skipIf(process.platform === "win32")(
    "refuses a rename across disks when its copy is written to in place before the commit",
    async () => {
      const { print } = await model();
      const [first] = (await add(print.id, [["notes.txt", "some notes"]])).body.results;
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: first.id } });
      const from = path.join(STORAGE, row.storagePath);
      const renamed = path.join(path.dirname(from), "renamed.txt");
      faults.at("rename:journal.move", 1, "EXDEV");
      // The rename's last look before its commit, at the copy: written to in place just then, its time put back.
      const looking = pauseAt("fileState:rename.look", 1, { path: renamed });
      const res = kit.start(() => patch(print.id, first.id, { name: "renamed.txt" }));
      await looking.reachedBy(res);
      try {
        await rewriteKeepingTime(renamed);
      } finally {
        looking.release();
      }
      const done = await res;
      expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
      expect((await prisma.printFile.findUniqueOrThrow({ where: { id: first.id } })).filename).toBe("notes.txt");
      expect(fs.readFileSync(from, "utf8")).toBe("some notes");
      fs.rmSync(renamed, { force: true });
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses to make a supporting file a plate when it's written to in place after its move, its time put back",
    () =>
      withPlatesApart(async () => {
        const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
        const [part] = made.files;
        const print = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
        const to = path.join(STORAGE, await plateStoragePathFor(print, part, "part.stl", 1));
        expect(to).not.toBe(path.join(STORAGE, part.storagePath));
        // The last look before the commit, at the place the rename put it: written to in place just then.
        const looking = pauseAt("fileState:rename.look", 1, { path: to });
        const res = kit.start(() => patch(made.print.id, part.id, { role: "plate" }));
        await looking.reachedBy(res);
        let rewritten = Buffer.alloc(0);
        try {
          await rewriteKeepingTime(to);
          rewritten = fs.readFileSync(to);
        } finally {
          looking.release();
        }
        const done = await res;
        expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
        expect(await prisma.plate.count({ where: { printId: made.print.id } })).toBe(1);
        // Put back by the rollback, as it is now, where its row still has it.
        const row = await prisma.printFile.findUniqueOrThrow({ where: { id: part.id } });
        expect(row.storagePath).toBe(part.storagePath);
        expect(fs.readFileSync(path.join(STORAGE, part.storagePath))).toEqual(rewritten);
        expect(fs.existsSync(to)).toBe(false);
        expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
        await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
      }),
  );

  it.skipIf(process.platform === "win32")(
    "refuses to make a supporting file a plate in place when it's written to before the commit, its time put back",
    async () => {
      const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
      const [part] = made.files;
      const abs = path.join(STORAGE, part.storagePath);
      // Staying where it is: the last look before the commit, after the one that found it staying.
      const looking = pauseAt("fileState:rename.look", 2, { path: abs });
      const res = kit.start(() => patch(made.print.id, part.id, { role: "plate" }));
      await looking.reachedBy(res);
      try {
        await rewriteKeepingTime(abs);
      } finally {
        looking.release();
      }
      const done = await res;
      expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
      expect(await prisma.printFile.findUnique({ where: { id: part.id } })).not.toBeNull();
      expect(await prisma.plate.count({ where: { printId: made.print.id } })).toBe(1);
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    },
  );

  it("puts a renamed file's name back when its role change fails once it's moved, though that moved it again", () =>
    withPlatesApart(async () => {
      const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
      const [part] = made.files;
      const abs = path.join(STORAGE, part.storagePath);
      // The role change's move, after the rename's: its look where it landed fails, so it's put back at once, which
      // renames the file again.
      faults.at("fileState:journal.landed", 2, "EIO");
      const done = await patch(made.print.id, part.id, { name: "renamed.stl", role: "plate" });
      expect(done.status).toBeGreaterThanOrEqual(500);
      expect((await prisma.printFile.findUniqueOrThrow({ where: { id: part.id } })).filename).toBe("part.stl");
      expect(fs.existsSync(abs)).toBe(true);
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    }));

  it("refuses to make a supporting file a plate when its file is gone at the last look before the commit", () =>
    withPlatesApart(async () => {
      const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
      const [part] = made.files;
      const print = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
      const to = path.join(STORAGE, await plateStoragePathFor(print, part, "part.stl", 1));
      expect(to).not.toBe(path.join(STORAGE, part.storagePath));
      const looking = pauseAt("fileState:rename.look", 1, { path: to });
      const res = kit.start(() => patch(made.print.id, part.id, { role: "plate" }));
      await looking.reachedBy(res);
      try {
        fs.renameSync(to, `${to}.gone`);
      } finally {
        looking.release();
      }
      const done = await res;
      expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
      expect(await prisma.printFile.findUnique({ where: { id: part.id } })).not.toBeNull();
      expect(await prisma.plate.count({ where: { printId: made.print.id } })).toBe(1);
      fs.renameSync(`${to}.gone`, path.join(STORAGE, part.storagePath));
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    }));

  it.skipIf(process.platform === "win32")(
    "refuses to make a supporting file a plate when a link is at its place",
    async () => {
      const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
      const [part] = made.files;
      const abs = path.join(STORAGE, part.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      try {
        const done = await patch(made.print.id, part.id, { role: "plate" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect(await prisma.printFile.findUnique({ where: { id: part.id } })).not.toBeNull();
        expect(await prisma.plate.count({ where: { printId: made.print.id } })).toBe(1);
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses to make a supporting file a plate when a link takes its place at the last look",
    async () => {
      const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["part.stl"] });
      const [part] = made.files;
      const abs = path.join(STORAGE, part.storagePath);
      // The look before the commit, after the one that found it staying where it is.
      const looking = pauseAt("fileState:rename.look", 2, { path: abs });
      const res = kit.start(() => patch(made.print.id, part.id, { role: "plate" }));
      await looking.reachedBy(res);
      try {
        fs.renameSync(abs, `${abs}.real`);
        fs.symlinkSync(`${abs}.real`, abs);
      } finally {
        looking.release();
      }
      try {
        const done = await res;
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect(await prisma.printFile.findUnique({ where: { id: part.id } })).not.toBeNull();
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    },
  );

  it("refuses to make a plate a supporting file when it's written to between the looks at its place", async () => {
    const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
    const [, second] = made.plates;
    const abs = path.join(STORAGE, second.storagePath);
    // What was read of it, which a row made of another version of it mustn't keep.
    await prisma.plate.update({ where: { id: second.id }, data: { contentSha256: "f".repeat(64) } });
    // The look before the commit, after the one that found it staying where it is.
    const looking = pauseAt("fileState:rename.look", 2, { path: abs });
    const res = kit.start(() => patch(made.print.id, second.id, { role: "supporting" }));
    await looking.reachedBy(res);
    try {
      fs.appendFileSync(abs, "more");
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_changed"]);
    expect(await prisma.printFile.count({ where: { printId: made.print.id } })).toBe(0);
    expect(await prisma.plate.findUnique({ where: { id: second.id } })).not.toBeNull();
    fs.writeFileSync(abs, second.bytes);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a plate's new name, saving none, when a link is at its place",
    async () => {
      const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
      const [, second] = made.plates;
      const abs = path.join(STORAGE, second.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      try {
        const done = await patch(made.print.id, second.id, { name: "renamed.stl" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        const kept = await prisma.plate.findUniqueOrThrow({ where: { id: second.id } });
        expect([kept.filename, kept.storagePath]).toEqual([second.filename, second.storagePath]);
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "never reads a sliced file that's a link before its role change",
    async () => {
      const { print } = await model();
      const [part] = (await add(print.id, [["job.gcode", "; job\nG28\n"]], { as: "supporting" })).body.results;
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: part.id } });
      const abs = path.join(STORAGE, row.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      // Its facts, read before the turn: through the link, the inspector would open it.
      const open = fsPromises.open;
      const opened: string[] = [];
      const watching = vi.spyOn(fsPromises, "open").mockImplementation((async (...args: unknown[]) => {
        opened.push(String(args[0]));
        return Reflect.apply(open, fsPromises, args);
      }) as never);
      try {
        const done = await patch(print.id, part.id, { role: "prepared" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect(opened.filter((at) => at === abs || at === `${abs}.real`)).toEqual([]);
      } finally {
        watching.mockRestore();
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the model's prepared print when a link is at its place as it's made a supporting file",
    async () => {
      const { print } = await model();
      const [job] = (await add(print.id, [["job.gcode", "; job\nG28\n"]])).body.results;
      expect(job.kind).toBe("prepared");
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } });
      const abs = path.join(STORAGE, row.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      try {
        const done = await patch(print.id, job.id, { role: "supporting" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect((await prisma.printFile.findUniqueOrThrow({ where: { id: job.id } })).role).toBe("PREPARED");
        expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(job.id);
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the model's prepared print when a link is at its place as another takes it",
    async () => {
      const { print } = await model();
      const [own] = (await add(print.id, [["own.gcode", "; own\nG28\n"]])).body.results;
      const [other] = (await add(print.id, [["other.gcode", "; other\nG28\n"]], { as: "supporting" })).body.results;
      expect([own.kind, other.kind]).toEqual(["prepared", "supporting"]);
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: own.id } });
      const abs = path.join(STORAGE, row.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      try {
        const done = await patch(print.id, other.id, { role: "prepared" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(own.id);
        expect((await prisma.printFile.findUniqueOrThrow({ where: { id: other.id } })).role).toBe("SUPPORTING");
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it.skipIf(process.platform === "win32")(
    "renames nothing when the prepared print a renamed file would replace is a link",
    async () => {
      const { print } = await model();
      const [own] = (await add(print.id, [["own.gcode", "; own\nG28\n"]])).body.results;
      const [spare] = (await add(print.id, [["spare.gcode", "; spare\nG28\n"]], { as: "supporting" })).body.results;
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: own.id } });
      const abs = path.join(STORAGE, row.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      const renames = hits("rename:journal.move");
      try {
        const done = await patch(print.id, spare.id, { name: "final.gcode", role: "prepared" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        // Never renamed, not even for a moment.
        expect(hits("rename:journal.move")).toBe(renames);
        expect((await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } })).filename).toBe("spare.gcode");
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it("reads a file made the prepared print as it is after the print it replaces is looked at", async () => {
    const { print } = await model();
    const sliced = new JSZip();
    sliced.file("3D/3dmodel.model", "<model/>");
    sliced.file("Metadata/plate_1.gcode", "; estimated printing time (normal mode) = 1h 2m 3s\nG28\n");
    const [own] = (await add(print.id, [["own.gcode", "; own\nG28\n"]])).body.results;
    const [spare] = (
      await add(print.id, [["spare.3mf", await sliced.generateAsync({ type: "nodebuffer" })]], { as: "supporting" })
    ).body.results;
    const ownAbs = path.join(
      STORAGE,
      (await prisma.printFile.findUniqueOrThrow({ where: { id: own.id } })).storagePath,
    );
    const spareAbs = path.join(
      STORAGE,
      (await prisma.printFile.findUniqueOrThrow({ where: { id: spare.id } })).storagePath,
    );
    // As the print it would replace is looked at, the sliced file is replaced by a 3MF that isn't sliced.
    const plain = new JSZip();
    plain.file("3D/3dmodel.model", "<model/>");
    const looking = pauseAt("fileState:rename.look", 1, { path: ownAbs });
    const res = kit.start(() => patch(print.id, spare.id, { role: "prepared" }));
    await looking.reachedBy(res);
    try {
      fs.writeFileSync(`${spareAbs}.new`, await plain.generateAsync({ type: "nodebuffer" }));
      fs.renameSync(`${spareAbs}.new`, spareAbs);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([400, "not_sliced"]);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(own.id);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it.skipIf(process.platform === "win32")(
    "keeps the prepared print's place from a sliced file that's a link",
    async () => {
      const { print } = await model();
      const [own] = (await add(print.id, [["own.gcode", "; own\nG28\n"]])).body.results;
      const [other] = (await add(print.id, [["other.gcode", "; other\nG28\n"]], { as: "supporting" })).body.results;
      const row = await prisma.printFile.findUniqueOrThrow({ where: { id: other.id } });
      const abs = path.join(STORAGE, row.storagePath);
      fs.renameSync(abs, `${abs}.real`);
      fs.symlinkSync(`${abs}.real`, abs);
      try {
        const done = await patch(print.id, other.id, { role: "prepared" });
        expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
        expect((await prisma.print.findUniqueOrThrow({ where: { id: print.id } })).preparedFileId).toBe(own.id);
      } finally {
        fs.rmSync(abs, { force: true });
        fs.renameSync(`${abs}.real`, abs);
      }
      await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
    },
  );

  it("refuses a file's new name when its file is gone at the last look before the commit", async () => {
    const made = await kit.model(owner, { plates: ["first.stl"], supporting: ["notes.txt"] });
    const [notes] = made.files;
    const from = path.join(STORAGE, notes.storagePath);
    const to = path.join(path.dirname(from), "readme.txt");
    const looking = pauseAt("fileState:rename.look", 1, { path: to });
    const res = kit.start(() => patch(made.print.id, notes.id, { name: "readme.txt" }));
    await looking.reachedBy(res);
    try {
      fs.renameSync(to, `${to}.gone`);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
    const kept = await prisma.printFile.findUniqueOrThrow({ where: { id: notes.id } });
    expect([kept.filename, kept.storagePath]).toEqual([notes.filename, notes.storagePath]);
    fs.renameSync(`${to}.gone`, from);
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("refuses to make a plate the print when its file is gone at the last look before the commit", async () => {
    const { print } = await model();
    // Named as a sliced file, though nothing can be read of it.
    const [job] = (await add(print.id, [["job.gcode.3mf", "not a zip"]], { as: "plate" })).body.results;
    const row = await prisma.plate.findUniqueOrThrow({ where: { id: job.id } });
    const abs = path.join(STORAGE, row.storagePath);
    // The look after its look in place: the file goes between the two.
    const looking = pauseAt("fileState:rename.look", 5, { path: abs });
    const res = kit.start(() => patch(print.id, job.id, { role: "prepared" }));
    await looking.reachedBy(res);
    try {
      fs.renameSync(abs, `${abs}.gone`);
    } finally {
      looking.release();
    }
    const done = await res;
    expect([done.status, done.body.code]).toEqual([409, "file_missing"]);
    expect(await prisma.printFile.count({ where: { printId: print.id } })).toBe(0);
    expect(await prisma.plate.findUnique({ where: { id: job.id } })).not.toBeNull();
    fs.renameSync(`${abs}.gone`, abs);
    await request(app).delete(`/api/print/${print.id}`).set(auth()).expect(200);
  });

  it("drops a model's print facts read of its first plate when that plate is written to as a title edit moves it", async () => {
    const made = await kit.model(owner, { plates: ["job.gcode"] });
    // With a prepared print of its own too, whose facts are its row's: the first plate's go all the same.
    const [prepared] = (await add(made.print.id, [["print.gcode", "; sliced\nG28\n"]], { as: "supporting" })).body
      .results;
    expect((await patch(made.print.id, prepared.id, { role: "prepared" })).status).toBe(200);
    await prisma.print.update({ where: { id: made.print.id }, data: { preparedMetadata: { print_time: 60 } } });
    const from = path.join(STORAGE, made.plates[0].storagePath);
    const renaming = pauseAt("rename:journal.move");
    const res = kit.start(() =>
      request(app)
        .post(`/api/print/${made.print.id}/meta`)
        .set(auth())
        .send({ name: `Moved ${made.print.id}` }),
    );
    await renaming.reachedBy(res);
    try {
      fs.appendFileSync(from, "; more\n");
    } finally {
      renaming.release();
    }
    expect((await res).status).toBe(200);
    const after = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id }, include: { plates: true } });
    expect(after.plates[0].storagePath).not.toBe(made.plates[0].storagePath);
    expect(after.preparedMetadata).toBeNull();
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("drops a model's print facts read of its first plate when that plate becomes a file, though the next can't be read", async () => {
    const made = await kit.model(owner, { plates: ["first.stl", "second.stl"] });
    const [first, second] = made.plates;
    await prisma.print.update({ where: { id: made.print.id }, data: { preparedMetadata: { print_time: 60 } } });
    // The read of the new first plate's file, in the turn once the role change commits, fails.
    faults.at("fileState:scan.plate", 1, "EIO", { path: path.join(STORAGE, second.storagePath) });
    const res = await patch(made.print.id, first.id, { role: "supporting" });
    expect(res.status).toBe(200);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } })).preparedMetadata).toBeNull();
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("takes a model's print facts from its next plate when its first becomes a file", async () => {
    const sliced = new JSZip();
    sliced.file("3D/3dmodel.model", "<model/>");
    sliced.file("Metadata/plate_1.gcode", "; estimated printing time (normal mode) = 1h 2m 3s\nG28\n");
    const made = await kit.model(owner, {
      plates: ["first.stl", { name: "second.3mf", bytes: await sliced.generateAsync({ type: "nodebuffer" }) }],
    });
    const [first, second] = made.plates;
    await prisma.print.update({ where: { id: made.print.id }, data: { preparedMetadata: { print_time: 60 } } });
    const expected = await inspectPreparedPrint(path.join(STORAGE, second.storagePath), "second.3mf");
    expect(expected).not.toBeNull();
    const res = await patch(made.print.id, first.id, { role: "supporting" });
    expect(res.status).toBe(200);
    // The new first plate's facts, read in the role change's turn, not the old one's.
    const after = await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } });
    expect(after.preparedMetadata).toEqual(JSON.parse(JSON.stringify(expected)));
    await request(app).delete(`/api/print/${made.print.id}`).set(auth()).expect(200);
  });

  it("renames and changes the role in one request, the name first", async () => {
    const { print } = await model();
    const [spare] = (await add(print.id, [["spare.stl", "solid s\nendsolid s\n"]], { as: "supporting" })).body.results;
    const res = await patch(print.id, spare.id, { name: "arm.stl", role: "plate" });
    expect(res.body.file).toMatchObject({ filename: "arm.stl", kind: "plate" });
    expect(res.body.print.plates.map((p: { filename: string }) => p.filename)).toEqual(["own.stl", "arm.stl"]);
  });
});
