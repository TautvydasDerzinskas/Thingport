import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { filesInOrder } from "../src/federation/publish";
import { splitFiles } from "../src/federation/remoteCopy";
import { canRemove, nothingStandsAlone, primaryFile, standAloneFiles } from "../src/modelFiles/standAlone";
import { scanMissingFiles } from "../src/services/missingFilesService";
import { createPrint } from "../src/services/printCreation";
import { replaceModelPlates } from "../src/services/modelFilesReplace";
import { withModel } from "../src/modelFiles/lane";
import { checkLibraryInvariants, faults, pauseAt, useStorageKit, type KitUser } from "./harness";

// Models with no model files (D4-A, P0 1 to 4): a model stands on its plates, or with none on a script or CAD file kept
// beside them (modelFiles/standAlone.ts).

const app = createApp();
const kit = useStorageKit(app);

const plate = (id: string, filename: string, position: number) => ({ id, filename, position });
const file = (id: string, filename: string, folder: string | null = null, role = "SUPPORTING") => ({
  id,
  filename,
  folder,
  role,
});

describe("what a model stands on", () => {
  it("is its plates in order; with none, its scripts, then its CAD files, each by folder and name", () => {
    const files = [file("f1", "z.f3d"), file("f2", "b.scad", "parts"), file("f3", "a.scad"), file("f4", "notes.pdf")];
    expect(standAloneFiles({ plates: [], files }).map((each) => each.id)).toEqual(["f3", "f2", "f1"]);
    expect(primaryFile({ plates: [], files })).toMatchObject({ id: "f3", role: "supporting", kind: "script" });
    // A folder's own files come before those of a folder inside it.
    const nested = [file("n1", "a.scad", "parts/inner"), file("n2", "z.scad", "parts")];
    expect(standAloneFiles({ plates: [], files: nested }).map((each) => each.id)).toEqual(["n2", "n1"]);
    const plates = [plate("p2", "Lid.stl", 1), plate("p1", "Base.stl", 0)];
    expect(standAloneFiles({ plates, files }).map((each) => each.id)).toEqual(["p1", "p2"]);
    // A prepared print or a picture stands on nothing; a model of pictures has no primary file.
    expect(primaryFile({ plates: [], files: [file("f5", "job.gcode", null, "PREPARED"), file("f6", "a.png")] })).toBe(
      null,
    );
  });

  it("keeps the last plate unless a script or CAD file stays, and a model with no plates its last of those", () => {
    const plates = [plate("p1", "Base.stl", 0)];
    expect(canRemove({ plates, files: [] }, { id: "p1", role: "plate" })).toBe("last-plate");
    expect(canRemove({ plates, files: [file("f9", "notes.pdf")] }, { id: "p1", role: "plate" })).toBe("last-plate");
    expect(canRemove({ plates, files: [file("f9", "box.scad")] }, { id: "p1", role: "plate" })).toBe(true);
    const files = [file("f1", "box.scad"), file("f2", "notes.pdf")];
    expect(canRemove({ plates: [], files }, { id: "f1", role: "file" })).toBe("last-stand-alone-file");
    expect(canRemove({ plates: [], files }, { id: "f2", role: "file" })).toBe(true);
    expect(canRemove({ plates, files }, { id: "f1", role: "file" })).toBe(true);
    const two = [...files, file("f3", "box.f3d")];
    expect(canRemove({ plates: [], files: two }, { id: "f1", role: "file" })).toBe(true);
  });
});

describe("files that make no model on their own", () => {
  it("are refused, named, a few at most", () => {
    expect(nothingStandsAlone(["photo.png"]).message).toBe(
      "photo.png can't make a model on its own: add a model, script or CAD file with it",
    );
    expect(nothingStandsAlone(["a.pdf", "b.txt"]).message).toMatch(
      /^a\.pdf and b\.txt can't make a model on their own/,
    );
    expect(nothingStandsAlone(["a", "b", "c", "d", "e"]).message).toMatch(/^a, b, c and 2 more can't/);
    expect(nothingStandsAlone(["a"]).code).toBe("nothing_stands_alone");
  });

  it("are skipped, each with why, when other files of an upload make models one each", async () => {
    const owner = await kit.user();
    const res = await request(app)
      .post("/api/upload")
      .set({ Authorization: `Bearer ${owner.token}` })
      .field("mode", "separate")
      .attach("files", Buffer.from(`solid ${kit.nonce()}\nendsolid\n`), "Frog.stl")
      .attach("files", Buffer.from("%PDF-1.4"), "Guide.pdf")
      .expect(200);
    expect(res.body.prints.map((print: { name: string }) => print.name)).toEqual(["Frog"]);
    expect(res.body.skipped).toEqual([
      { name: "Guide.pdf", reason: "Guide.pdf can't make a model on its own: add a model, script or CAD file with it" },
    ]);
  });
});

/** A model made of `names`, none a plate, as an import of a design with no model file makes it. */
async function plateless(owner: KitUser, names: string[]) {
  const dir = kit.tempStorage();
  const files = names.map((filename) => {
    const tempFilePath = path.join(dir, `${kit.nonce()}-${filename}`);
    fs.writeFileSync(tempFilePath, `${filename} ${kit.nonce()}`);
    return { tempFilePath, filename };
  });
  const { print } = await createPrint(owner.id, { title: `Design ${kit.nonce()}` }, "Design", [], {
    describe: false,
    classify: false,
    files,
  });
  return print;
}

/** What's wrong in the owner's library: rows, files and journal operations that don't agree. */
const libraryOf = (owner: KitUser) => checkLibraryInvariants({ userIds: [owner.id] });

describe("a model with no plates", () => {
  it("is answered with the script it stands on as its primary file, in a list too", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "bracket.f3d", "notes.pdf"]);
    const auth = { Authorization: `Bearer ${owner.token}` };
    const detail = (await request(app).get(`/api/print/${print.id}`).set(auth).expect(200)).body;
    expect(detail.plates).toEqual([]);
    expect(detail.primary_file).toMatchObject({
      role: "supporting",
      filename: "box.scad",
      content_kind: "script",
      caps: { customize: true },
    });
    expect(detail.storage_path).toBeTruthy();
    const listed = (await request(app).get("/api/prints").set(auth).expect(200)).body;
    const card = (listed.prints ?? listed).find((each: { id: string }) => each.id === print.id);
    expect(card.primary_file.filename).toBe("box.scad");
  });

  it("isn't made from files none of which stands on its own", async () => {
    const owner = await kit.user();
    await expect(plateless(owner, ["notes.pdf", "photo.png"])).rejects.toMatchObject({
      status: 400,
      code: "nothing_stands_alone",
    });
  });

  it("isn't made from a script sent as its prepared print, which stands on nothing", async () => {
    const owner = await kit.user();
    const tempFilePath = path.join(kit.tempStorage(), `${kit.nonce()}-box.scad`);
    fs.writeFileSync(tempFilePath, "cube(1);\n");
    await expect(
      createPrint(owner.id, { title: `Design ${kit.nonce()}` }, "Design", [], {
        describe: false,
        classify: false,
        files: [{ tempFilePath, filename: "box.scad", role: "PREPARED" }],
      }),
    ).rejects.toMatchObject({ status: 400, code: "nothing_stands_alone" });
  });

  it("keeps its last script through a rename into something else, while an ordinary rename goes", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "notes.pdf"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const rename = (name: string) =>
      request(app).patch(`/api/print/${print.id}/files/${script.id}`).set(owner.auth).send({ name });
    // A leading dot makes it junk, which a model can't stand on.
    const junk = await rename(".box.scad");
    expect([junk.status, junk.body.code]).toEqual([409, "last_stand_alone_file"]);
    expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({ filename: "box.scad" });
    await rename("cube.scad").expect(200);
    expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({ filename: "cube.scad" });
  });

  it("keeps its last script or CAD file, while the others can go", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "bracket.f3d", "notes.pdf"]);
    const auth = { Authorization: `Bearer ${owner.token}` };
    const rows = await prisma.printFile.findMany({ where: { printId: print.id } });
    const id = (name: string) => rows.find((row) => row.filename === name)!.id;
    await request(app)
      .delete(`/api/print/${print.id}/files/${id("box.scad")}`)
      .set(auth)
      .expect(200);
    const last = await request(app)
      .delete(`/api/print/${print.id}/files/${id("bracket.f3d")}`)
      .set(auth);
    expect([last.status, last.body.code]).toEqual([409, "last_stand_alone_file"]);
    await request(app)
      .delete(`/api/print/${print.id}/files/${id("notes.pdf")}`)
      .set(auth)
      .expect(200);
    const left = await prisma.printFile.findMany({ where: { printId: print.id } });
    expect(left.map((row) => row.filename)).toEqual(["bracket.f3d"]);
  });

  it("is offered a repair when the files it stands on are gone, and not while one is there", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "notes.pdf"]);
    expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).not.toContain(print.id);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    try {
      // Its notes are still there, but a model doesn't stand on notes.
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      fs.writeFileSync(at, kept);
    }
  });

  it("fails a repair that stored nothing because its look at the missing script failed", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, kept);
    // The sweep can't look at the script, so its row stays and the source's copy is skipped by its name.
    faults.at("fileState:repair.sweep", 1, "EIO");
    try {
      await expect(
        withModel(print.id, "repair", (lane) =>
          replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
        ),
      ).rejects.toMatchObject({ status: 500, code: "script_not_kept" });
      expect(await prisma.printFile.findUnique({ where: { id: script.id } })).not.toBeNull();
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, kept);
    }
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("is repaired into its script's own row, and only then lets go of the rest it stood on", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "lid.scad"]);
    const rows = await prisma.printFile.findMany({ where: { printId: print.id } });
    const box = rows.find((row) => row.filename === "box.scad")!;
    for (const row of rows) fs.rmSync(path.join(STORAGE, row.storagePath));
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, "size = 12;\n");

    // The source gives back only box.scad: it goes into box.scad's row, and lid.scad, still gone, goes after.
    await withModel(print.id, "repair", (lane) =>
      replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
    );
    const after = await prisma.printFile.findMany({ where: { printId: print.id } });
    expect(after.map((row) => [row.id, row.filename])).toEqual([[box.id, "box.scad"]]);
    expect(fs.readFileSync(path.join(STORAGE, after[0].storagePath), "utf8")).toBe("size = 12;\n");
    expect(after[0].size).toBe(11);
    expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).not.toContain(print.id);
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("keeps the row it stands on while the script is stored, so a failure at any point leaves it something to repair", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad", "notes.txt"]);
    const rows = await prisma.printFile.findMany({ where: { printId: print.id } });
    const script = rows.find((row) => row.filename === "box.scad")!;
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    for (const row of rows) fs.rmSync(path.join(STORAGE, row.storagePath));
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, kept);
    // The sweep has dropped notes.txt; storing the script is about to commit. A database lost here, or a crash, leaves
    // the rows as they are now, and the journal takes the placed file back.
    const committing = pauseAt("commit:journal", 1, { path: print.id });
    const repair = kit.start(() =>
      withModel(print.id, "repair", (lane) =>
        replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
      ),
    );
    await committing.reachedBy(repair);
    try {
      const now = await prisma.printFile.findMany({ where: { printId: print.id } });
      expect(now.map((row) => [row.id, row.storagePath])).toEqual([[script.id, script.storagePath]]);
    } finally {
      committing.release();
    }
    await repair;
    expect(fs.readFileSync(at)).toEqual(kept);
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("stays offered a repair when storing into its script's row fails, the placed file taken back", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, kept);
    faults.at("commit:journal", 1, "EIO", { path: print.id });
    try {
      await expect(
        withModel(print.id, "repair", (lane) =>
          replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
        ),
      ).rejects.toMatchObject({ status: 500, code: "script_not_kept" });
      expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({
        storagePath: script.storagePath,
        size: script.size,
      });
      expect(fs.existsSync(at)).toBe(false);
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, kept);
    }
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("answers a repair whose script's commit went unread as still settling, not repaired by the file it placed", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, kept);
    // The commit fails, and so does taking back the file it placed at the row's place: the outcome waits for the model's
    // next turn, and the file there until then is no repair.
    faults.at("commit:journal", 1, "EIO", { path: print.id });
    faults.at("remove:journal.undo", 1, "EIO");
    try {
      await expect(
        withModel(print.id, "repair", (lane) =>
          replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
        ),
      ).rejects.toMatchObject({ status: 503, code: "still_settling" });
      // The next turn settles it: the placed file goes, and the model is offered a repair again.
      await withModel(print.id, "look", async () => undefined);
      expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({
        storagePath: script.storagePath,
      });
      expect(fs.existsSync(at)).toBe(false);
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, kept);
    }
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("answers a repair whose placed script couldn't be taken back as still settling, not repaired by it", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    const temp = path.join(kit.tempStorage(), "box.scad");
    fs.writeFileSync(temp, kept);
    // The script is renamed into the row's place, then journalling where it went fails (the operation's second write),
    // and so does taking it back: it sits there until the model's next turn settles the operation.
    const write = prisma.modelOperation.update.bind(prisma.modelOperation);
    let writes = 0;
    const spy = vi.spyOn(prisma.modelOperation, "update").mockImplementation(((args: never) => {
      writes += 1;
      return writes === 2 ? Promise.reject(new Error("the database went away")) : write(args);
    }) as never);
    faults.at("remove:journal.undo", 1, "EIO");
    try {
      await expect(
        withModel(print.id, "repair", (lane) =>
          replaceModelPlates(lane, owner.id, print.id, [{ filename: "box.scad", tempFilePath: temp }]),
        ),
      ).rejects.toMatchObject({ status: 503, code: "still_settling" });
      spy.mockRestore();
      await withModel(print.id, "look", async () => undefined);
      expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({
        storagePath: script.storagePath,
      });
      expect(fs.existsSync(at)).toBe(false);
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      spy.mockRestore();
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, kept);
    }
    expect(await libraryOf(owner)).toEqual([]);
  });

  it("stays offered a repair when the source's script can't be stored, rather than standing on nothing", async () => {
    const owner = await kit.user();
    const print = await plateless(owner, ["box.scad"]);
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "box.scad" } });
    const at = path.join(STORAGE, script.storagePath);
    const kept = fs.readFileSync(at);
    fs.rmSync(at);
    try {
      await expect(
        withModel(print.id, "repair", (lane) =>
          replaceModelPlates(lane, owner.id, print.id, [
            // Nothing at this path, so storing the script fails.
            { filename: "box.scad", tempFilePath: path.join(kit.tempStorage(), "not-here.scad") },
          ]),
        ),
      ).rejects.toMatchObject({ status: 500, code: "script_not_kept" });
      expect(await prisma.printFile.findUnique({ where: { id: script.id } })).toMatchObject({
        storagePath: script.storagePath,
      });
      expect((await scanMissingFiles(owner.id)).broken.map((model) => model.id)).toContain(print.id);
    } finally {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, kept);
    }
    expect(await libraryOf(owner)).toEqual([]);
  });
});

describe("a model's last plate", () => {
  it("goes while a script stays for the model to stand on, and not otherwise", async () => {
    const owner = await kit.user();
    const auth = { Authorization: `Bearer ${owner.token}` };
    const made = await kit.model(owner, { plates: ["Box.stl"], supporting: ["box.scad"] });
    // What plate 0 said of its print goes with it.
    await prisma.print.update({
      where: { id: made.print.id },
      data: { preparedMetadata: { printer: "Bambu Lab X1C" } },
    });
    await request(app).delete(`/api/print/${made.print.id}/plates/${made.plates[0].id}`).set(auth).expect(200);
    const detail = (await request(app).get(`/api/print/${made.print.id}`).set(auth).expect(200)).body;
    expect([detail.plates, detail.primary_file.filename]).toEqual([[], "box.scad"]);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: made.print.id } })).preparedMetadata).toBeNull();

    const alone = await kit.model(owner, { plates: ["Lid.stl"], supporting: ["notes.txt"] });
    const refused = await request(app).delete(`/api/print/${alone.print.id}/plates/${alone.plates[0].id}`).set(auth);
    expect(refused.status).toBe(409);
  });
});

describe("a shared model with no plates", () => {
  it("lists what it stands on first, before the rest by folder and name", () => {
    const files = [
      { ...file("f1", "zeta.pdf"), mime: "application/pdf", size: 1 },
      { ...file("f2", "bracket.f3d"), mime: "application/octet-stream", size: 1 },
      { ...file("f3", "alpha.txt", "docs"), mime: "text/plain", size: 1 },
      { ...file("f4", "box.scad"), mime: "text/plain", size: 1 },
    ];
    const print = { plates: [], files } as unknown as Parameters<typeof filesInOrder>[0];
    expect(filesInOrder(print).map((each) => each.id)).toEqual(["f4", "f2", "f1", "f3"]);
  });

  it("is copied with its files beside it when the partner says none is a plate", () => {
    const fetched = [
      { file: { name: "box.scad", kind: "file", size: 1, mediaType: null, url: null }, path: "/tmp/a" },
      { file: { name: "notes.pdf", kind: "file", size: 1, mediaType: null, url: null }, path: "/tmp/b" },
    ] as unknown as Parameters<typeof splitFiles>[0];
    const { plates, supporting } = splitFiles(fetched);
    expect([plates.length, supporting.length]).toEqual([0, 2]);
  });
});
