import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { withModel } from "../src/modelFiles/lane";
import { createPrint } from "../src/services/printCreation";
import { deleteSupportingFilesIn } from "../src/services/printFileService";
import { currentStorageCleanup, storageCleanupSettled } from "../src/services/storageCleanup";
import {
  carryOutSupportingCleanup,
  pickFromModel,
  planSupportingCleanup,
  type SupportingFilter,
} from "../src/services/supportingCleanup";
import { checkLibraryInvariants, faults, useStorageKit, type KitUser } from "./harness";

// Free up space's "Supporting files" (PR 37, mock 6A): what's kept beside models, deleted by kind and format. Formats
// no other suite keeps (.odt, .ods, .x_b, .f3z), as a run is instance-wide.

const app = createApp();
const kit = useStorageKit(app);
vi.setConfig({ testTimeout: 60_000 });

let admin: KitUser;
let member: KitUser;

beforeAll(async () => {
  admin = await kit.user();
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
  member = await kit.user();
});

type Body = { kinds: string[]; formats: string[]; imported_only: boolean };

const preview = async (body: Body) => {
  const res = await request(app).post("/api/admin/storage/cleanup/supporting").set(admin.auth).send(body);
  expect(res.status).toBe(200);
  return res.body as {
    kinds: {
      kind: string;
      files: number;
      bytes: number;
      formats: { format: string; files: number; bytes: number }[];
    }[];
    run: {
      files: number;
      bytes: number;
      models: number;
      people: { user_id: string; files: number; bytes: number }[];
      kept: number;
      fingerprint: string;
    };
  };
};

async function waitForCleanup(): Promise<void> {
  await storageCleanupSettled();
  expect(currentStorageCleanup()?.running).toBe(false);
}

/** Starts the clean-up as the dialog does, with the fingerprint of the dry run just shown. */
const start = (body: Body, fingerprint: string) =>
  request(app)
    .post("/api/admin/storage/cleanup")
    .set(admin.auth)
    .send({ tasks: ["supporting"], supporting: { ...body, fingerprint } });

async function run(body: Body) {
  const res = await start(body, (await preview(body)).run.fingerprint);
  expect(res.status).toBe(200);
  await waitForCleanup();
  const task = currentStorageCleanup()!.tasks.find((each) => each.key === "supporting")!;
  expect(task.status).toBe("done");
  return task;
}

/** Marks the model's files of these names as an import kept them. */
async function imported(printId: string, ...names: string[]) {
  for (const filename of names) {
    await prisma.printFile.updateMany({
      where: { printId, filename },
      data: { importedFrom: `Thing Files.zip/${filename}` },
    });
  }
}

/** A model of `names`, none a plate, as an import of a design with no model file makes it. */
async function plateless(by: KitUser, names: string[]) {
  const dir = kit.tempStorage();
  const files = names.map((filename) => {
    const tempFilePath = path.join(dir, `${kit.nonce()}-${filename}`);
    fs.writeFileSync(tempFilePath, `${filename} ${kit.nonce()}`);
    return { tempFilePath, filename };
  });
  const { print } = await createPrint(by.id, { title: `Design ${kit.nonce()}` }, "Design", [], {
    describe: false,
    classify: false,
    files,
  });
  return print;
}

const rowsOf = (printId: string) => prisma.printFile.findMany({ where: { printId }, orderBy: { filename: "asc" } });
const namesOf = async (printId: string) => (await rowsOf(printId)).map((row) => row.filename);
const onDisk = (row: { storagePath: string }) => fs.existsSync(path.join(STORAGE, row.storagePath));
const personOf = (overview: Awaited<ReturnType<typeof preview>>, user: KitUser) =>
  overview.run.people.find((each) => each.user_id === user.id) ?? null;

describe("which of a model's supporting files a filter takes", () => {
  const row = (id: string, filename: string, importedFrom: string | null = "site") => ({
    id,
    printId: "m",
    filename,
    folder: null,
    role: "SUPPORTING",
    size: 10,
    importedFrom,
  });
  const filter = (kinds: SupportingFilter["kinds"], formats: string[], importedOnly = true): SupportingFilter => ({
    kinds,
    formats,
    importedOnly,
  });

  it("is each file whose kind and format are both picked, of a model with plates", () => {
    const files = [row("a", "Guide.pdf"), row("b", "Notes.txt"), row("c", "Lid.f3d"), row("d", "Box.scad")];
    const { going, kept } = pickFromModel(
      files,
      true,
      filter(["document", "cad", "script"], [".pdf", ".f3d", ".scad"]),
    );
    expect(going.map((each) => each.id)).toEqual(["a", "c", "d"]);
    expect(kept).toEqual([]);
  });

  it("spares a file someone added while only what imports kept goes", () => {
    const files = [row("a", "Guide.pdf"), row("b", "Mine.pdf", null)];
    expect(pickFromModel(files, true, filter(["document"], [".pdf"])).going.map((each) => each.id)).toEqual(["a"]);
    expect(pickFromModel(files, true, filter(["document"], [".pdf"], false)).going.map((each) => each.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("keeps the first script or CAD file of a model with no plates when it would take them all", () => {
    const files = [row("a", "z.f3d"), row("b", "a.f3d"), row("c", "Guide.pdf")];
    const all = pickFromModel(files, false, filter(["cad", "document"], [".f3d", ".pdf"]));
    expect(all.going.map((each) => each.id)).toEqual(["a", "c"]);
    expect(all.kept.map((each) => each.id)).toEqual(["b"]);
    // A script stays, so the CAD files may go.
    const withScript = [...files, row("d", "Box.scad", null)];
    expect(pickFromModel(withScript, false, filter(["cad"], [".f3d"])).kept).toEqual([]);
    // A script leads: the one kept is it, though a CAD file was picked too.
    const both = [row("a", "z.f3d"), row("d", "Box.scad")];
    expect(
      pickFromModel(both, false, filter(["cad", "script"], [".f3d", ".scad"])).kept.map((each) => each.id),
    ).toEqual(["d"]);
  });
});

describe("Free up space's supporting files", () => {
  it("deletes only the picked kinds and formats an import kept, never a plate or the prepared print", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, {
      supporting: ["Guide.odt", "Sheet.ods", "Part.x_b", "Added.odt", "photo.png"],
      prepared: "Plate.gcode",
    });
    const printId = model.print.id;
    await imported(printId, "Guide.odt", "Sheet.ods", "Part.x_b", "photo.png");
    const body = { kinds: ["document", "cad"], formats: [".odt", ".x_b"], imported_only: true };

    const before = await preview(body);
    const document = before.kinds.find((each) => each.kind === "document")!;
    // The kinds and formats the origin allows, whatever's picked: Added.odt isn't one an import kept.
    expect(document.formats.map((each) => each.format)).toEqual(expect.arrayContaining([".odt", ".ods"]));
    const size = (name: string) => model.files.find((file) => file.filename === name)!.size;
    expect(personOf(before, owner)).toMatchObject({ files: 2, bytes: size("Guide.odt") + size("Part.x_b") });

    const going = (await rowsOf(printId)).filter((row) => ["Guide.odt", "Part.x_b"].includes(row.filename));
    const task = await run(body);
    // The dry run is the run.
    expect({ files: task.done, bytes: task.freed, failed: task.failed }).toEqual({
      files: before.run.files,
      bytes: before.run.bytes,
      failed: 0,
    });
    expect(await namesOf(printId)).toEqual(["Added.odt", "Plate.gcode", "Sheet.ods", "photo.png"]);
    for (const row of going) expect(onDisk(row)).toBe(false);
    expect(await prisma.plate.count({ where: { printId } })).toBe(1);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("takes a file someone added too once 'only from imports' is off", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Mine.odt"] });
    const body = { kinds: ["document"], formats: [".odt"], imported_only: true };
    expect(personOf(await preview(body), owner)).toBeNull();
    await run(body);
    expect(await namesOf(model.print.id)).toEqual(["Mine.odt"]);
    expect(personOf(await preview({ ...body, imported_only: false }), owner)).toMatchObject({ files: 1 });
    await run({ ...body, imported_only: false });
    expect(await namesOf(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("keeps the last CAD file of a model with no plates, and counts it as kept", async () => {
    const owner = await kit.user();
    const lone = await plateless(owner, ["Only.x_b", "Guide.odt"]);
    const paired = await plateless(owner, ["Box.scad", "Lid.x_b"]);
    await imported(lone.id, "Only.x_b", "Guide.odt");
    await imported(paired.id, "Lid.x_b");
    const body = { kinds: ["cad", "document"], formats: [".x_b", ".odt"], imported_only: true };
    const before = await preview(body);
    expect(before.run.kept).toBeGreaterThanOrEqual(1);
    expect(personOf(before, owner)).toMatchObject({ files: 2 });
    await run(body);
    expect(await namesOf(lone.id)).toEqual(["Only.x_b"]);
    expect(await namesOf(paired.id)).toEqual(["Box.scad"]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("tells each owner what went, but not the admin who ran it, and logs what it was asked", async () => {
    const owner = await kit.user();
    const theirs = await kit.model(owner, { supporting: ["Told.f3z"] });
    const mine = await kit.model(admin, { supporting: ["Mine.f3z"] });
    await imported(theirs.print.id, "Told.f3z");
    await imported(mine.print.id, "Mine.f3z");
    const since = new Date();
    const body = { kinds: ["cad"], formats: [".f3z"], imported_only: true };
    await run(body);
    const told = await prisma.notification.findMany({ where: { userId: owner.id, createdAt: { gte: since } } });
    expect(told.map((each) => each.message)).toEqual([
      { key: "supportingFilesRemoved", values: { count: 1, size: expect.any(String) } },
    ]);
    const adminTold = await prisma.notification.findMany({ where: { userId: admin.id, createdAt: { gte: since } } });
    expect(adminTold.map((each) => (each.message as { key: string } | null)?.key)).toEqual(["storageFreed"]);
    // Written before the start answered.
    const logged = await prisma.log.findFirst({
      where: { userId: admin.id, action: "storage_cleanup_started", createdAt: { gte: since } },
    });
    expect(logged?.details).toMatchObject({
      tasks: ["supporting"],
      supporting: { kinds: ["cad"], formats: [".f3z"], imported_only: true, files: expect.any(Number) },
    });
    expect(await namesOf(theirs.print.id)).toEqual([]);
    expect(await namesOf(mine.print.id)).toEqual([]);
    expect(await checkLibraryInvariants({ userIds: [owner.id, admin.id] })).toEqual([]);
  });

  it("leaves all of a model's files as they were when their removal fails, each counted as failed", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Stays.ods", "Too.ods"] });
    const printId = model.print.id;
    await imported(printId, "Stays.ods", "Too.ods");
    faults.at("commit:journal", 1, "EIO", { path: printId });
    const task = await run({ kinds: ["document"], formats: [".ods"], imported_only: true });
    expect(task.failed).toBeGreaterThanOrEqual(2);
    const rows = await rowsOf(printId);
    expect(rows.map((row) => row.filename)).toEqual(["Stays.ods", "Too.ods"]);
    for (const row of rows) expect(onDisk(row)).toBe(true);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("deletes nothing the dry run didn't show: a file imported since makes the start refused", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Shown.ods"] });
    const printId = model.print.id;
    await imported(printId, "Shown.ods");
    const body = { kinds: ["document"], formats: [".ods"], imported_only: true };
    const shown = await preview(body);
    // An import keeps another matching file while the admin reads the dry run.
    const later = await kit.model(owner, { supporting: ["Later.ods"] });
    await imported(later.print.id, "Later.ods");
    const refused = await start(body, shown.run.fingerprint);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("supporting_changed");
    expect(await namesOf(printId)).toEqual(["Shown.ods"]);
    expect(await namesOf(later.print.id)).toEqual(["Later.ods"]);
    // A fresh dry run shows it, and then it goes.
    const again = await preview(body);
    expect(again.run.fingerprint).not.toBe(shown.run.fingerprint);
    expect(personOf(again, owner)).toMatchObject({ files: 2 });
    await run(body);
    expect(await namesOf(later.print.id)).toEqual([]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("reads each model again in its turn, so a file its owner deleted meanwhile is neither done nor failed", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["Gone.odt", "Goes.odt"] });
    const printId = model.print.id;
    await imported(printId, "Gone.odt", "Goes.odt");
    const gone = (await rowsOf(printId)).find((row) => row.filename === "Gone.odt")!;
    const filter: SupportingFilter = { kinds: ["document"], formats: [".odt"], importedOnly: true };
    const plan = await planSupportingCleanup(filter);
    const planned = plan.models.find((each) => each.printId === printId)!;
    expect(planned.going.map((row) => row.filename).toSorted()).toEqual(["Goes.odt", "Gone.odt"]);
    // Its owner deletes one of the planned files before the run reaches the model.
    await withModel(printId, "owner-delete", (lane) => deleteSupportingFilesIn(lane, printId, [gone.id]));
    const task = { key: "supporting" as const, status: "running" as const, done: 0, total: 0, failed: 0, freed: 0 };
    await carryOutSupportingCleanup(task, { models: [planned], kept: 0 }, filter, admin.id);
    expect(task).toMatchObject({ total: 1, done: 1, failed: 0 });
    expect(await namesOf(printId)).toEqual([]);
    expect(await checkLibraryInvariants({ userIds: [owner.id] })).toEqual([]);
  });

  it("is for admins, and runs only with the kinds and formats to delete", async () => {
    const body = { kinds: ["document"], formats: [".odt"], imported_only: true };
    const asked = await request(app).post("/api/admin/storage/cleanup/supporting").set(member.auth).send(body);
    expect(asked.status).toBe(403);
    const memberRun = await request(app)
      .post("/api/admin/storage/cleanup")
      .set(member.auth)
      .send({ tasks: ["supporting"], supporting: body });
    expect(memberRun.status).toBe(403);
    const fingerprint = "0".repeat(64);
    for (const supporting of [
      undefined,
      null,
      { ...body, kinds: [], fingerprint },
      { ...body, formats: [], fingerprint },
    ]) {
      const res = await request(app)
        .post("/api/admin/storage/cleanup")
        .set(admin.auth)
        .send({ tasks: ["supporting"], supporting });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("supporting_required");
    }
    const unknown = await request(app)
      .post("/api/admin/storage/cleanup/supporting")
      .set(admin.auth)
      .send({ ...body, kinds: ["plates"] });
    expect(unknown.status).toBe(400);
  });
});
