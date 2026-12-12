import fs from "node:fs/promises";
import { gzipSync } from "node:zlib";
import JSZip from "jszip";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { resetArchiveSessionsForTest, sweepArchiveSessionsForTest } from "../src/intake/uploadSessions";
import { bootStaging } from "../src/modelFiles/staging";
import { checkLibraryInvariants, useStorageKit, type KitUser } from "./harness";
import { tar } from "./helpers/tar";
import { zip } from "./providers/support";
import { contentOf, zipOf, type FileTree } from "./intake/files";

// An uploaded zip or tar is read on the server (D4): staged, listed with each mode's dry run, then imported as picked,
// in the background, with its owner asking how it's going.

// A model's save whose outcome goes unread, at the given call.
const saving = vi.hoisted(() => ({ unsettledAt: 0, calls: 0 }));
vi.mock("../src/services/uploadService", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/uploadService")>();
  const { OperationUnsettledError } = await import("../src/modelFiles/journal");
  return {
    ...original,
    createUploadedModel: (...args: Parameters<typeof original.createUploadedModel>) =>
      ++saving.calls === saving.unsettledAt
        ? Promise.reject(new OperationUnsettledError())
        : original.createUploadedModel(...args),
  };
});

const app = createApp();
const kit = useStorageKit(app);

afterEach(async () => {
  await resetArchiveSessionsForTest();
  Object.assign(saving, { unsettledAt: 0, calls: 0 });
});

const auth = (user: KitUser) => ({ Authorization: `Bearer ${user.token}` });
// What an import left in storage: every model's rows and files agree.
const whole = (user: KitUser) => checkLibraryInvariants({ userIds: [user.id] });

async function stage(user: KitUser, name: string, bytes: Buffer) {
  return request(app).post("/api/upload/archive").set(auth(user)).attach("file", bytes, name);
}

async function finished(user: KitUser, id: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const res = await request(app).get(`/api/upload/archive/${id}`).set(auth(user));
    if (res.status !== 200 || res.body.state !== "importing") return res;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The import didn't finish");
}

const KIT: FileTree = {
  "Dragon/dragon-body.stl": null,
  "Dragon/dragon-wings.stl": null,
  "Dragon/assembly.pdf": null,
  "Stand/stand.3mf": null,
  "Stand/stand-photo.jpg": null,
  "readme.txt": null,
};

describe("an uploaded archive", () => {
  it("is listed with each mode's dry run, proposing a model per folder for two folders of models", async () => {
    const owner = await kit.user();
    const res = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "dragon-kit.zip", default_mode: "folder", asks: true });
    expect(res.body.entries.map((entry: { path: string; kind: string }) => [entry.path, entry.kind])).toEqual([
      ["Dragon/assembly.pdf", "document"],
      ["Dragon/dragon-body.stl", "mesh"],
      ["Dragon/dragon-wings.stl", "mesh"],
      ["Stand/stand-photo.jpg", "picture"],
      ["Stand/stand.3mf", "mesh"],
      ["readme.txt", "document"],
    ]);
    expect(res.body.plans.one.counts).toEqual({ models: 1, plates: 3, supporting: 2, pictures: 1, skipped: 0 });
    expect(res.body.plans.folder.counts).toEqual({ models: 2, plates: 3, supporting: 1, pictures: 1, skipped: 1 });
    expect(res.body.plans.files.counts).toEqual({ models: 3, plates: 3, supporting: 0, pictures: 0, skipped: 3 });
  });

  it("imports as picked, in the background, and says what it made and what it left", async () => {
    const owner = await kit.user();
    const staged = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    const entries = staged.body.entries.map((entry: { path: string }) => entry.path);
    const started = await request(app)
      .post(`/api/upload/archive/${staged.body.id}/import`)
      .set(auth(owner))
      .send({ entries, mode: "folder" });
    expect(started.status).toBe(202);
    const done = await finished(owner, staged.body.id);
    expect(done.body).toMatchObject({ state: "done", failed: ["readme.txt"], error: null });
    expect(done.body.prints.map((print: { name: string }) => print.name).toSorted()).toEqual(["Dragon", "Stand"]);
    const notice = await prisma.notification.findFirst({ where: { userId: owner.id }, orderBy: { createdAt: "desc" } });
    expect(notice).not.toBeNull();
    expect(await whole(owner)).toEqual([]);
    const again = await request(app)
      .post(`/api/upload/archive/${staged.body.id}/import`)
      .set(auth(owner))
      .send({ entries, mode: "folder" });
    expect(again.status).toBe(409);
  });

  it("keeps the models made when another's save goes unread, naming that one's files", async () => {
    const owner = await kit.user();
    const staged = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    saving.unsettledAt = saving.calls + 1;
    const started = await request(app)
      .post(`/api/upload/archive/${staged.body.id}/import`)
      .set(auth(owner))
      .send({ entries: ["Dragon/dragon-body.stl", "Stand/stand.3mf"], mode: "files" });
    expect(started.status).toBe(202);
    const done = await finished(owner, staged.body.id);
    expect(done.body).toMatchObject({ state: "done", failed: ["Dragon/dragon-body.stl"] });
    expect(done.body.prints.map((print: { name: string }) => print.name)).toEqual(["stand"]);
  });

  it("reads a gzipped tar, and opens one archive that holds nothing but another", async () => {
    const owner = await kit.user();
    const seed = kit.nonce();
    const inner = tar([{ name: "Frog/frog.stl", body: await contentOf("frog.stl", seed) }]);
    const res = await stage(owner, "frog.tgz", gzipSync(tar([{ name: "frog.tar", body: inner }])));
    expect(res.status).toBe(200);
    expect(res.body.entries.map((entry: { path: string }) => entry.path)).toEqual(["Frog/frog.stl"]);
    expect(res.body.asks).toBe(false);
  });

  it("lists an inner archive that isn't one as the file it is", async () => {
    const owner = await kit.user();
    const res = await stage(
      owner,
      "wrap.zip",
      await zip(`wrap:${kit.nonce()}`, { "inner.zip": Buffer.from("not a zip at all") }),
    );
    expect(res.status).toBe(200);
    expect(res.body.entries.map((entry: { path: string }) => entry.path)).toEqual(["inner.zip"]);
    expect(res.body.plans.one.counts.models).toBe(0);
  });

  it("lists an inner tar that can't be read past its signature as the file it is", async () => {
    const owner = await kit.user();
    const damaged = tar([{ name: "frog.stl", body: await contentOf("frog.stl", kit.nonce()) }]);
    damaged.write("0000000\0", 148, "latin1"); // a checksum that doesn't add up
    const res = await stage(owner, "wrap.zip", await zip(`damaged:${kit.nonce()}`, { "inner.tar": damaged }));
    expect(res.status).toBe(200);
    expect(res.body.entries.map((entry: { path: string }) => entry.path)).toEqual(["inner.tar"]);
  });

  it("lists an inner archive that can't be taken out whole as the file it is", async () => {
    const owner = await kit.user();
    // Compressible, so it's deflated; then its compressed bytes are broken, past the zip's own headers.
    const inner = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(64 * 1024)]);
    const wrapped = Buffer.from(await zip(`broken:${kit.nonce()}`, { "inner.zip": inner }));
    const dataAt = 30 + wrapped.readUInt16LE(26) + wrapped.readUInt16LE(28);
    wrapped.fill(0xff, dataAt, dataAt + 8);
    const res = await stage(owner, "wrap.zip", wrapped);
    expect(res.status).toBe(200);
    expect(res.body.entries.map((entry: { path: string }) => entry.path)).toEqual(["inner.zip"]);
  });

  it("refuses an inner archive past the unpack limit, as it would be on its own", async () => {
    const owner = await kit.user();
    // Its directory says its one file unpacks to 3.75 GB.
    const inner = Buffer.from(await zip(`bomb:${kit.nonce()}`, { "part.stl": Buffer.alloc(4096) }));
    const central = inner.indexOf(Buffer.from("PK\x01\x02", "latin1"));
    inner.writeUInt32LE(0xf0000000, central + 24);
    const res = await stage(owner, "wrap.zip", await zip(`wrap:${kit.nonce()}`, { "inner.zip": inner }));
    expect([res.status, res.body.code]).toEqual([413, "archive_too_large"]);
  });

  it("refuses a file that isn't an archive, and one with no files in it", async () => {
    const owner = await kit.user();
    const notOne = await stage(owner, "fake.zip", Buffer.from("not a zip at all"));
    expect([notOne.status, notOne.body.code]).toEqual([415, "not_an_archive"]);
    const empty = await stage(owner, "empty.zip", await zipOf({ ".DS_Store": null }, kit.nonce()));
    expect(empty.status).toBe(400);
  });

  it("says it can't read a damaged zip, staged or uploaded alone, rather than failing on the server", async () => {
    const owner = await kit.user();
    // A zip by its first bytes, with no directory at its end.
    const damaged = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(64, 7)]);
    const staged = await stage(owner, "broken.zip", damaged);
    expect([staged.status, staged.body.code]).toEqual([400, "archive_unreadable"]);
    const uploaded = await request(app)
      .post("/api/upload")
      .set(auth(owner))
      .field("mode", "multiplate")
      .attach("files", damaged, "broken.zip");
    expect([uploaded.status, uploaded.body.code]).toEqual([400, "archive_unreadable"]);
    expect(await whole(owner)).toEqual([]);
  });

  it("says it can't read a zip whose directory is whole but whose data is damaged", async () => {
    const owner = await kit.user();
    const zipped = new JSZip();
    zipped.file("part.stl", `solid part\n${"facet normal 0 0 1\n".repeat(200)}endsolid part\n`);
    const bytes = await zipped.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    // The compressed data starts after the local header (30 bytes) and its name.
    const data = 30 + "part.stl".length;
    bytes.fill(0xff, data, data + 24);
    const uploaded = await request(app)
      .post("/api/upload")
      .set(auth(owner))
      .field("mode", "multiplate")
      .attach("files", bytes, "damaged.zip");
    expect([uploaded.status, uploaded.body.code]).toEqual([400, "archive_unreadable"]);
    expect(await whole(owner)).toEqual([]);
  });

  it("says it can't read an encrypted zip, before any of its files is offered", async () => {
    const owner = await kit.user();
    const zipped = new JSZip();
    zipped.file("part.stl", `solid part\n${kit.nonce()}\nendsolid part\n`);
    const bytes = await zipped.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    // Marked encrypted (general purpose flag bit 0) in its local header and its directory entry.
    bytes.writeUInt16LE(bytes.readUInt16LE(6) | 1, 6);
    const central = bytes.indexOf(Buffer.from("PK\x01\x02", "latin1"));
    bytes.writeUInt16LE(bytes.readUInt16LE(central + 8) | 1, central + 8);
    const staged = await stage(owner, "locked.zip", bytes);
    expect([staged.status, staged.body.code]).toEqual([400, "archive_unreadable"]);
    expect(await whole(owner)).toEqual([]);
  });

  it("is its owner's alone, takes only its own entries, and goes once dropped or left too long", async () => {
    const owner = await kit.user();
    const other = await kit.user();
    const staged = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    const id = staged.body.id as string;
    expect((await request(app).get(`/api/upload/archive/${id}`).set(auth(other))).status).toBe(404);
    const stranger = await request(app)
      .post(`/api/upload/archive/${id}/import`)
      .set(auth(owner))
      .send({ entries: ["../secret.stl"], mode: "one" });
    expect(stranger.status).toBe(400);
    expect((await request(app).delete(`/api/upload/archive/${id}`).set(auth(owner))).status).toBe(204);
    expect((await request(app).get(`/api/upload/archive/${id}`).set(auth(owner))).status).toBe(404);

    const left = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    await sweepArchiveSessionsForTest(2 * 60 * 60_000);
    expect((await request(app).get(`/api/upload/archive/${left.body.id}`).set(auth(owner))).status).toBe(404);

    // Past its time, it's gone when next asked for, before any sweep.
    const late = await stage(owner, "dragon-kit.zip", await zipOf(KIT, kit.nonce()));
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 2 * 60 * 60_000);
    try {
      const res = await request(app)
        .post(`/api/upload/archive/${late.body.id}/import`)
        .set(auth(owner))
        .send({ entries: ["readme.txt"], mode: "one" });
      expect(res.status).toBe(404);
    } finally {
      clock.mockRestore();
    }
    expect((await request(app).get(`/api/upload/archive/${late.body.id}`).set(auth(owner))).status).toBe(404);
  });
});

describe("an upload request", () => {
  it("keeps each file's folder in its model, under the name sent", async () => {
    const owner = await kit.user();
    const seed = kit.nonce();
    const res = await request(app)
      .post("/api/upload")
      .set(auth(owner))
      .field("mode", "multiplate")
      .field("name", "Dragon")
      .field("folders", JSON.stringify([null, "docs"]))
      .attach("files", await contentOf("body.stl", seed), "body.stl")
      .attach("files", await contentOf("guide.pdf", seed), "guide.pdf");
    expect(res.status).toBe(200);
    const [print] = res.body.prints;
    expect(print.name).toBe("Dragon");
    const files = await prisma.printFile.findMany({ where: { printId: print.id } });
    expect(files.map((file) => [file.folder, file.filename])).toEqual([["docs", "guide.pdf"]]);
    expect(await whole(owner)).toEqual([]);
  });

  it("refuses folders that don't match the files, or climb out of the model", async () => {
    const owner = await kit.user();
    const seed = kit.nonce();
    const send = (folders: unknown) =>
      request(app)
        .post("/api/upload")
        .set(auth(owner))
        .field("folders", JSON.stringify(folders))
        .attach("files", Buffer.from(String(seed)), "body.stl");
    const uploads = async () =>
      (await fs.readdir(await bootStaging())).filter((name) => name.startsWith("thingport-upload-"));
    const before = await uploads();
    expect((await send([])).status).toBe(400);
    expect((await send(["../up"])).status).toBe(400);
    // The files sent are removed all the same.
    expect(await uploads()).toEqual(before);
  });

  it("leaves out junk by its folder as well as its name", async () => {
    const owner = await kit.user();
    const seed = kit.nonce();
    const res = await request(app)
      .post("/api/upload")
      .set(auth(owner))
      .field("mode", "multiplate")
      .field("folders", JSON.stringify([null, "__MACOSX"]))
      .attach("files", await contentOf("body.stl", seed), "body.stl")
      .attach("files", await contentOf("lid.stl", seed), "lid.stl");
    expect(res.status).toBe(200);
    const plates = await prisma.plate.findMany({ where: { printId: res.body.prints[0].id } });
    expect(plates.map((plate) => plate.filename)).toEqual(["body.stl"]);
    expect(await whole(owner)).toEqual([]);
  });

  it("plans a library's worth of paths, past the default size of a request's body", async () => {
    const owner = await kit.user();
    // Some 3,000 files: about 200 kB of paths and sizes.
    const paths = Array.from(
      { length: 3000 },
      (_, at) => `Library/Creator ${at % 30}/Model ${at % 600}/part ${at}.stl`,
    );
    const res = await request(app)
      .post("/api/upload/plan")
      .set(auth(owner))
      .send({ paths, sizes: paths.map(() => 1000) });
    expect(res.status).toBe(200);
    expect(res.body.plans.folder.counts.models).toBe(600);
    expect(await whole(owner)).toEqual([]);
  });
});
