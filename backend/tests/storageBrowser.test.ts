import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { checkLibraryInvariants, useStorageKit, type KitModel, type KitUser } from "./harness";

// The storage browser (PR 38, mock set 8): a folder's sizes by group, where a supporting file came from, a search
// across storage, a download by path, and what an admin may do to anyone's supporting file.

// A restore that works asks the model's site, which each provider's contract test stands in for: here, a fake that puts
// the file back, as the site would, when a test sets one.
const restore = vi.hoisted(() => ({ fake: null as null | ((fileIds: readonly string[]) => Promise<unknown>) }));
vi.mock("../src/services/siteFilesRestore", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/siteFilesRestore")>();
  return {
    ...real,
    restoreMissingSiteFiles: (...args: Parameters<typeof real.restoreMissingSiteFiles>) =>
      restore.fake ? restore.fake(args[2] ?? []) : real.restoreMissingSiteFiles(...args),
  };
});

const app = createApp();
const kit = useStorageKit(app);
vi.setConfig({ testTimeout: 60_000 });

let admin: KitUser;

beforeAll(async () => {
  admin = await kit.user();
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
});

type Found = {
  name: string;
  path: string;
  folder: string;
  kind: string;
  file_id: string | null;
  print_id: string;
  owner_id: string;
  owner_name: string;
  origin: "import" | "added" | null;
  site: string | null;
  size: number;
  location: string;
};

const slash = (storagePath: string) => storagePath.split(path.sep).join("/");
const folderOf = (storagePath: string) => path.posix.dirname(slash(storagePath));

async function browse(folder: string) {
  const res = await request(app).get("/api/admin/storage/browse").query({ path: folder }).set(admin.auth);
  expect(res.status).toBe(200);
  return res.body as {
    folders: { name: string; bytes: number; kinds: Record<string, number> }[];
    files: Found[];
    total: { files: number; bytes: number; kinds: Record<string, number> };
  };
}

async function search(body: Record<string, unknown>) {
  const res = await request(app).post("/api/admin/storage/search").set(admin.auth).send(body);
  expect(res.status).toBe(200);
  return res.body as { files: Found[]; total: { files: number; bytes: number } };
}

const act = (model: KitModel, fileId: string, action: string) =>
  request(app)
    .post("/api/admin/storage/file-action")
    .set(admin.auth)
    .send({ print_id: model.print.id, file_id: fileId, action });

const fileOf = (model: KitModel, name: string) => model.files.find((file) => file.filename === name)!;

/** Marks the model's file as an import kept it from the model's site. */
async function fromSite(model: KitModel, name: string) {
  await prisma.print.update({ where: { id: model.print.id }, data: { sourceProvider: "printables" } });
  await prisma.printFile.update({ where: { id: fileOf(model, name).id }, data: { importedFrom: name } });
}

describe("the storage browser's listing", () => {
  it("says where each supporting file came from and sums a folder's bytes by group", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Kept.pdf", "Mine.txt"], prepared: "Plate.gcode" });
    await fromSite(model, "Kept.pdf");

    const listing = await browse(folderOf(fileOf(model, "Kept.pdf").storagePath));
    const byName = new Map(listing.files.map((file) => [file.name, file]));
    expect(byName.get("Kept.pdf")).toMatchObject({ origin: "import", site: "printables", kind: "file" });
    expect(byName.get("Mine.txt")).toMatchObject({
      origin: "added",
      site: null,
      file_id: fileOf(model, "Mine.txt").id,
    });
    expect(byName.get("Plate.gcode")).toMatchObject({ kind: "prepared", origin: null });
    expect(byName.get("Kept.pdf")!.owner_name).not.toBe("");

    // The parent's row for this folder carries the same bytes, by group, as the folder's own total.
    const parentPath = path.posix.dirname(folderOf(fileOf(model, "Kept.pdf").storagePath));
    const parent = await browse(parentPath);
    const row = parent.folders.find((each) => `${parentPath}/${each.name}` === folderOf(model.plates[0].storagePath));
    const sum = (kinds: Record<string, number>) => Object.values(kinds).reduce((a, b) => a + b, 0);
    expect(row && sum(row.kinds)).toBe(row?.bytes);
    expect(listing.total.kinds.supporting).toBeGreaterThanOrEqual(
      fileOf(model, "Kept.pdf").size + fileOf(model, "Mine.txt").size,
    );
    expect(listing.total.kinds.prepared).toBe(fileOf(model, "Plate.gcode").size);
  });
});

describe("a search across storage", () => {
  it("finds files by name or model, by group, biggest first, with each one's folder and owner", async () => {
    const owner = await kit.user();
    const tag = kit.nonce();
    const model = await kit.model(owner, {
      plates: [`${tag}-part.stl`],
      supporting: [{ name: `${tag}-big.pdf`, bytes: kit.distinctBytes(900) }, `${tag}-small.txt`],
    });

    const all = await search({ text: tag.toUpperCase() });
    expect(all.files.map((file) => file.name)).toEqual(
      [...model.plates, ...model.files].toSorted((a, b) => b.size - a.size).map((file) => file.filename),
    );
    expect(all.total.files).toBe(3);
    const big = all.files.find((file) => file.name === `${tag}-big.pdf`)!;
    expect(big).toMatchObject({ folder: folderOf(fileOf(model, `${tag}-big.pdf`).storagePath), owner_id: owner.id });

    const supporting = await search({ text: tag, groups: ["supporting"] });
    expect(supporting.files.map((file) => file.name).toSorted()).toEqual([`${tag}-big.pdf`, `${tag}-small.txt`]);
    // By the model's name too.
    expect((await search({ text: model.print.name, groups: ["model"] })).files.map((file) => file.name)).toEqual([
      `${tag}-part.stl`,
    ]);
  });

  it("lists only what isn't there when asked for missing files", async () => {
    const owner = await kit.user();
    const tag = kit.nonce();
    const model = await kit.model(owner, { supporting: [`${tag}-gone.pdf`, `${tag}-here.pdf`] });
    fs.rmSync(path.join(STORAGE, fileOf(model, `${tag}-gone.pdf`).storagePath));

    const found = await search({ text: tag, missing: true });
    expect(found.files.map((file) => [file.name, file.location])).toEqual([[`${tag}-gone.pdf`, "missing"]]);
  });

  it("shows what a clean-up of supporting files would delete, as its dry run counts it", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Shown.x_t", "Spared.x_t"] });
    await fromSite(model, "Shown.x_t");
    const filter = { kinds: ["cad"], formats: [".x_t"], imported_only: true };

    const found = await search({ supporting: filter });
    const dry = await request(app).post("/api/admin/storage/cleanup/supporting").set(admin.auth).send(filter);
    expect(found.total).toEqual({ files: dry.body.run.files, bytes: dry.body.run.bytes });
    expect(found.files.map((file) => file.file_id)).toContain(fileOf(model, "Shown.x_t").id);
    expect(found.files.map((file) => file.file_id)).not.toContain(fileOf(model, "Spared.x_t").id);
  });

  it("is an admin's", async () => {
    const member = await kit.user();
    expect((await request(app).post("/api/admin/storage/search").set(member.auth).send({})).status).toBe(403);
    expect(
      (
        await request(app)
          .post("/api/admin/storage/search")
          .set(admin.auth)
          .send({ groups: ["x"] })
      ).status,
    ).toBe(400);
  });
});

describe("a download from the storage browser", () => {
  const download = (at: string, by: KitUser = admin) =>
    request(app)
      .get("/api/admin/storage/file")
      .query({ path: at })
      .set(by.auth)
      .buffer(true)
      .parse((stream, done) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => done(null, Buffer.concat(chunks)));
      });

  it("sends anyone's model file, supporting file or picture by its path, and nothing else", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Guide.pdf"], gallery: 1 });

    const plate = await download(slash(model.plates[0].storagePath));
    expect(plate.status).toBe(200);
    expect(plate.body).toEqual(model.plates[0].bytes);
    const guide = await download(slash(fileOf(model, "Guide.pdf").storagePath));
    expect(guide.body).toEqual(fileOf(model, "Guide.pdf").bytes);
    expect(guide.headers["content-disposition"]).toContain("Guide.pdf");

    const [picture] = (await search({ text: model.print.name, groups: ["pictures"] })).files;
    const photo = await download(picture.path);
    expect(photo.status).toBe(200);
    expect(photo.body.length).toBe(picture.size);

    expect((await download(`${folderOf(model.plates[0].storagePath)}/nothing.stl`)).status).toBe(404);
    expect((await download("../etc/passwd")).status).toBe(400);
    expect((await download(slash(model.plates[0].storagePath), owner)).status).toBe(403);
  });
});

describe("what an admin does to a supporting file", () => {
  it("deletes one of anyone's, tells its owner and logs it; never a model file", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Old.pdf"] });
    const file = fileOf(model, "Old.pdf");
    const since = new Date();

    const res = await act(model, file.id, "delete");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ done: true, waiting: false, reason: null });
    expect(await prisma.printFile.count({ where: { id: file.id } })).toBe(0);
    expect(fs.existsSync(path.join(STORAGE, file.storagePath))).toBe(false);
    const told = await prisma.notification.findMany({ where: { userId: owner.id, createdAt: { gte: since } } });
    expect(told.map((each) => each.message)).toEqual([
      { key: "storedFileDeleted", values: { name: "Old.pdf", model: model.print.name } },
    ]);
    const logged = await prisma.log.findFirst({
      where: { userId: admin.id, action: "storage_file_changed", createdAt: { gte: since } },
    });
    expect(logged?.details).toMatchObject({ action: "delete", file: "Old.pdf", owner: owner.id, done: true });

    expect((await act(model, model.plates[0].id, "delete")).status).toBe(404);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("removes a missing file's entry, but not one that's there", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Gone.pdf", "Here.pdf"] });
    fs.rmSync(path.join(STORAGE, fileOf(model, "Gone.pdf").storagePath));

    const here = await act(model, fileOf(model, "Here.pdf").id, "forget");
    expect(here.status).toBe(409);
    expect(here.body.code).toBe("not_missing");
    expect((await act(model, fileOf(model, "Gone.pdf").id, "forget")).body.done).toBe(true);
    expect(
      (await prisma.printFile.findMany({ where: { printId: model.print.id } })).map((row) => row.filename),
    ).toEqual(["Here.pdf"]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("keeps the entry of the last file a model with no plates stands on, as its owner's removal does", async () => {
    const owner = await kit.user();
    // A script is never a plate: the model stands on it alone.
    const model = await kit.model(owner, { plates: ["box.scad"] });
    const script = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id } });
    const at = path.join(STORAGE, script.storagePath);
    const bytes = fs.readFileSync(at);
    fs.rmSync(at);

    const res = await act(model, script.id, "forget");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("last_stand_alone_file");
    expect(await prisma.printFile.count({ where: { id: script.id } })).toBe(1);
    fs.writeFileSync(at, bytes);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("tells the owner of a file their model's site gave back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Back.pdf"] });
    const file = fileOf(model, "Back.pdf");
    fs.rmSync(path.join(STORAGE, file.storagePath));
    restore.fake = async (fileIds) => {
      fs.writeFileSync(path.join(STORAGE, file.storagePath), file.bytes);
      return { restored: [...fileIds], left: [] };
    };
    const since = new Date();
    try {
      const res = await act(model, file.id, "restore");
      expect(res.body).toEqual({ done: true, waiting: false, reason: null });
    } finally {
      restore.fake = null;
    }
    const told = await prisma.notification.findMany({ where: { userId: owner.id, createdAt: { gte: since } } });
    expect(told.map((each) => each.message)).toEqual([
      { key: "storedFileRestored", values: { name: "Back.pdf", model: model.print.name } },
    ]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("refuses a restore where the model's site can't give files back, as its owner's is", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Lost.pdf"] });
    const res = await act(model, fileOf(model, "Lost.pdf").id, "restore");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no_site_files_restore");
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("is an admin's", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Kept.pdf"] });
    const res = await request(app)
      .post("/api/admin/storage/file-action")
      .set(owner.auth)
      .send({ print_id: model.print.id, file_id: fileOf(model, "Kept.pdf").id, action: "delete" });
    expect(res.status).toBe(403);
    expect(await prisma.printFile.count({ where: { id: fileOf(model, "Kept.pdf").id } })).toBe(1);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });
});
