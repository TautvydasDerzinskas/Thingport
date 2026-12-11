import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { SITE_FILES_COVERAGE, SITE_FILES_RESTORE } from "../src/import/siteFilesCoverage";
import { PROVIDER_IDS } from "../src/providers/index.generated";
import { PROVIDERS } from "../src/providers/registry";
import { setSiteFilesLimit } from "../src/services/settingsService";
import { checkLibraryInvariants, faults, useStorageKit, type KitModel, type KitUser } from "./harness";
import { expectStatus, installFetch } from "./providers/support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// A model's supporting files whose files are gone, while the model still stands: marked on the model, fetched again from
// the site that gave them, or their entries removed (services/siteFilesRestore.ts). Each provider's own restore is in
// its contract test (expectSiteFilesRestored).

const app = createApp();
const kit = useStorageKit(app);
const at = (row: { storagePath: string }) => path.join(STORAGE, row.storagePath);
const lose = (...rows: { storagePath: string }[]) => rows.forEach((row) => fs.rmSync(at(row), { force: true }));

/** The model as one Thingiverse gave, with `fromSite` of its files kept from the Thing's other files. */
async function fromThingiverse(model: KitModel, fromSite: string[]) {
  await prisma.print.update({
    where: { id: model.print.id },
    data: { sourceProvider: "thingiverse", sourceExternalId: "9300002" },
  });
  for (const file of model.files.filter((one) => fromSite.includes(one.filename))) {
    await prisma.printFile.update({ where: { id: file.id }, data: { importedFrom: file.filename } });
  }
}

const supportingOf = async (owner: KitUser, printId: string) =>
  (await request(app).get(`/api/print/${printId}`).set(owner.auth)).body.supporting_files as {
    filename: string;
    missing?: boolean;
    restore?: string;
  }[];

const fileOf = (model: KitModel, name: string) => model.files.find((file) => file.filename === name)!;

/** The owner's library is whole but for the files `stillGone` names, each one's file still missing. */
async function expectLibrary(owner: KitUser, ...stillGone: { storagePath: string }[]) {
  const found = await checkLibraryInvariants({ userIds: [owner.id] });
  expect(found.map(({ rule, path: where }) => `${rule} ${where}`).toSorted()).toEqual(
    stillGone.map((row) => `file-missing ${at(row)}`).toSorted(),
  );
}

describe("a model's missing supporting files", () => {
  afterEach(async () => {
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  it("marks each one gone, and says how its site would give it back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["guide.pdf", "notes.txt", "kept.txt"] });
    await fromThingiverse(model, ["guide.pdf"]);
    lose(fileOf(model, "guide.pdf"), fileOf(model, "notes.txt"));

    const marked = (await supportingOf(owner, model.print.id)).map(({ filename, missing, restore }) => ({
      filename,
      missing,
      restore,
    }));
    expect(marked).toEqual([
      { filename: "guide.pdf", missing: true, restore: "listed" },
      // Added by someone: no site to ask.
      { filename: "kept.txt", missing: undefined, restore: undefined },
      { filename: "notes.txt", missing: true, restore: undefined },
    ]);
    const listed = await request(app).get(`/api/print/${model.print.id}/files`).set(owner.auth);
    expect(
      listed.body
        .filter((file: { missing?: boolean }) => file.missing)
        .map((file: { filename: string }) => file.filename),
    ).toEqual(["guide.pdf", "notes.txt"]);
    await expectLibrary(owner, fileOf(model, "guide.pdf"), fileOf(model, "notes.txt"));
  });

  it("offers no restore the admin's limit wouldn't let back, as the restore and the library's scan say", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["guide.pdf"] });
    await fromThingiverse(model, ["guide.pdf"]);
    lose(fileOf(model, "guide.pdf"));
    await setSiteFilesLimit("off");
    const marked = (await supportingOf(owner, model.print.id)).map(({ missing, restore }) => ({ missing, restore }));
    expect(marked).toEqual([{ missing: true, restore: undefined }]);
    const listed = await request(app).get(`/api/print/${model.print.id}/files`).set(owner.auth);
    expect(listed.body.map((file: { restore?: string }) => file.restore)).toEqual([undefined]);
  });

  it("doesn't mark one the disk can't answer for", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["guide.pdf"] });
    faults.at("fileState:missing.look", 1, "EIO", { path: at(model.files[0]) });
    expect((await supportingOf(owner, model.print.id)).map((file) => file.missing)).toEqual([undefined]);
    await expectLibrary(owner);
  });

  it("removes the entries of the missing ones only, the prepared print's and LICENSE.txt's left be", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, {
      supporting: ["gone.txt", "here.txt"],
      prepared: "plate.gcode",
      license: "CC-BY-4.0",
    });
    lose(fileOf(model, "gone.txt"), fileOf(model, "plate.gcode"), fileOf(model, "LICENSE.txt"));

    const res = await request(app).post(`/api/print/${model.print.id}/files/missing/remove`).set(owner.auth).send({});
    expect(res.status).toBe(200);
    expect(res.body.removed).toEqual([fileOf(model, "gone.txt").id]);
    const rows = await prisma.printFile.findMany({ where: { printId: model.print.id }, orderBy: { filename: "asc" } });
    expect(rows.map((row) => row.filename)).toEqual(["LICENSE.txt", "here.txt", "plate.gcode"]);
    expect(res.body.print.supporting_files.map((file: { filename: string }) => file.filename)).toEqual(["here.txt"]);
    await expectLibrary(owner, fileOf(model, "plate.gcode"), fileOf(model, "LICENSE.txt"));
  });

  it("answers the entries removed when the model can't be read after them", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["gone.txt", "here.txt"] });
    lose(fileOf(model, "gone.txt"));
    // The model's read once the removal is saved: its categories, read only there.
    const reading = vi.spyOn(prisma.category, "findMany").mockRejectedValueOnce(new Error("database gone"));
    try {
      const res = await request(app).post(`/api/print/${model.print.id}/files/missing/remove`).set(owner.auth).send({});
      expect(res.status).toBe(200);
      expect(res.body.removed).toEqual([fileOf(model, "gone.txt").id]);
      expect(res.body.print).toBeUndefined();
      expect(res.body.print_error).toMatch(/read it again/);
      expect(await prisma.printFile.count({ where: { id: fileOf(model, "gone.txt").id } })).toBe(0);
    } finally {
      reading.mockRestore();
    }
    await expectLibrary(owner);
  });

  it("removes nothing when the disk can't answer for one of them", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["gone.txt", "unread.txt"] });
    lose(fileOf(model, "gone.txt"));
    faults.at("fileState:missing.look", 1, "EIO", { path: at(fileOf(model, "unread.txt")) });

    const res = await request(app).post(`/api/print/${model.print.id}/files/missing/remove`).set(owner.auth).send({});
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(
      (await prisma.printFile.findMany({ where: { printId: model.print.id }, orderBy: { filename: "asc" } })).map(
        (row) => row.filename,
      ),
    ).toEqual(["gone.txt", "unread.txt"]);
    await expectLibrary(owner, fileOf(model, "gone.txt"));
  });

  it("removes only the entries named, when it's given some", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["one.txt", "two.txt"] });
    lose(...model.files);

    const res = await request(app)
      .post(`/api/print/${model.print.id}/files/missing/remove`)
      .set(owner.auth)
      .send({ file_ids: [fileOf(model, "two.txt").id] });
    expect(res.body.removed).toEqual([fileOf(model, "two.txt").id]);
    expect(
      (await prisma.printFile.findMany({ where: { printId: model.print.id } })).map((row) => row.filename),
    ).toEqual(["one.txt"]);
    await expectLibrary(owner, fileOf(model, "one.txt"));
  });

  it("keeps what a model with no plates stands on when all of it is gone, for the library repair", async () => {
    const owner = await kit.user();
    // A script is never a plate: the model stands on it alone.
    const model = await kit.model(owner, { plates: ["box.scad"], supporting: ["readme.md"] });
    const rows = await prisma.printFile.findMany({ where: { printId: model.print.id } });
    expect(await prisma.plate.count({ where: { printId: model.print.id } })).toBe(0);
    lose(...rows);

    const res = await request(app).post(`/api/print/${model.print.id}/files/missing/remove`).set(owner.auth).send({});
    expect(res.body.removed).toEqual([fileOf(model, "readme.md").id]);
    expect(
      (await prisma.printFile.findMany({ where: { printId: model.print.id } })).map((row) => row.filename),
    ).toEqual(["box.scad"]);
    await expectLibrary(
      owner,
      rows.find((row) => row.filename === "box.scad")!,
    );
  });

  it("refuses to restore an upload's files, which no site gave", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["notes.txt"] });
    lose(...model.files);
    const res = await request(app).post(`/api/print/${model.print.id}/files/missing/restore`).set(owner.auth).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no_site_files_restore");
    await expectLibrary(owner, fileOf(model, "notes.txt"));
  });

  it("forgets where a model's files were on its site once the model is reset to the owner's own", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["README.md"] });
    await fromThingiverse(model, ["README.md"]);
    expectStatus(await request(app).post(`/api/print/${model.print.id}/author-reset`).set(owner.auth).send({}), 200);
    // A source linked later is another model's: none of these rows is one to fill from it.
    expect(
      (await prisma.printFile.findMany({ where: { printId: model.print.id } })).map((row) => row.importedFrom),
    ).toEqual(model.files.map(() => null));
    await expectLibrary(owner);
  });

  it("with the limit Off, leaves them all out without asking the site", async () => {
    await setSiteFilesLimit("off");
    const owner = await kit.user();
    const model = await kit.model(owner, { supporting: ["guide.pdf"] });
    await fromThingiverse(model, ["guide.pdf"]);
    lose(...model.files);
    const site = installFetch(() => undefined);
    try {
      const res = await request(app)
        .post(`/api/print/${model.print.id}/files/missing/restore`)
        .set(owner.auth)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ restored: [], left: [{ name: "guide.pdf", reason: "off" }] });
    } finally {
      site.restore();
    }
    expect(site.calls).toEqual([]);
    await expectLibrary(owner, fileOf(model, "guide.pdf"));
  });

  it("holds a CAD file a listing site offered beside a model's 3D files to the limit", async () => {
    await setSiteFilesLimit("off");
    const owner = await kit.user();
    // The CAD file was one of the Thing's other files, beside its STL.
    const model = await kit.model(owner, { plates: ["part.stl"], supporting: ["design.f3d"] });
    await fromThingiverse(model, ["design.f3d"]);
    lose(fileOf(model, "design.f3d"));
    const site = installFetch(() => undefined);
    try {
      const res = await request(app)
        .post(`/api/print/${model.print.id}/files/missing/restore`)
        .set(owner.auth)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ restored: [], left: [{ name: "design.f3d", reason: "off" }] });
    } finally {
      site.restore();
    }
    expect(site.calls).toEqual([]);
    await expectLibrary(owner, fileOf(model, "design.f3d"));
  });

  it("answers another user's model as not found, and touches nothing of it", async () => {
    const owner = await kit.user();
    const stranger = await kit.user();
    const model = await kit.model(owner, { supporting: ["notes.txt"] });
    lose(...model.files);
    for (const action of ["restore", "remove"]) {
      const res = await request(app)
        .post(`/api/print/${model.print.id}/files/missing/${action}`)
        .set(stranger.auth)
        .send({});
      expect(res.status).toBe(404);
    }
    expect(await prisma.printFile.count({ where: { printId: model.print.id } })).toBe(1);
    await expectLibrary(owner, fileOf(model, "notes.txt"));
  });
});

describe("how a site's files come back", () => {
  it("says it for every provider that keeps them, listing ones by asking for those files alone", () => {
    const offering = PROVIDER_IDS.filter((id) => SITE_FILES_COVERAGE[id] === "offers");
    expect(Object.keys(SITE_FILES_RESTORE).toSorted()).toEqual(offering.toSorted());
    const listed = PROVIDER_IDS.filter((id) => PROVIDERS[id].sourcedImport?.listSiteFiles);
    expect(listed).toEqual(PROVIDER_IDS.filter((id) => SITE_FILES_RESTORE[id] === "listed"));
  });
});
