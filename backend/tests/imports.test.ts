import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { checkImportStatus, importPrintFromUrl } from "../src/services/importService";
import { identifySourceModel } from "../src/sources/sourceUrls";
import { createJob, getActiveJob, updateJob } from "../src/services/importJobService";
import { createNotification, listNotifications, markAllRead } from "../src/services/notificationService";
import { extractZipEntriesToPrints, listZipEntries } from "../src/services/zipService";

const app = createApp();
let token: string;
let userId: string;

function tmpFile(name: string, contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-test-"));
  const p = path.join(dir, name);
  fs.writeFileSync(p, contents);
  return p;
}

beforeAll(async () => {
  const email = `imports-test-${Date.now()}@example.com`;
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Imports Test", email, password: "password123" });
  if (res.status !== 200) {
    throw new Error(`Failed to register during test setup: ${res.status} ${JSON.stringify(res.body)}`);
  }
  token = res.body.token;
  userId = res.body.user.id;
});

function auth() {
  return { Authorization: `Bearer ${token}` };
}

describe("identifySourceModel", () => {
  it("extracts a provider + design id from a MakerWorld model URL", () => {
    expect(identifySourceModel("https://makerworld.com/en/models/681234-some-slug")).toEqual({
      provider: "makerworld",
      externalId: "681234",
    });
  });

  it("returns null for a non-MakerWorld URL", () => {
    expect(identifySourceModel("https://example.com/models/681234")).toBeNull();
  });

  it("returns null for a MakerWorld URL that isn't a model page", () => {
    expect(identifySourceModel("https://makerworld.com/en/collections/12345-name")).toBeNull();
  });

  it("extracts a provider + model id from a Printables model URL", () => {
    expect(identifySourceModel("https://www.printables.com/model/1786545-strong-garden-hose-holder")).toEqual({
      provider: "printables",
      externalId: "1786545",
    });
  });

  it("returns null for a Printables URL that isn't a model page", () => {
    expect(identifySourceModel("https://www.printables.com/@s0ren")).toBeNull();
  });
});

describe("import dedup", () => {
  it("reuses an existing print instead of re-downloading when it was already imported from this source", async () => {
    const uploadRes = await request(app)
      .post("/api/upload")
      .set(auth())
      .attach("files", tmpFile("dedup-me.stl", "solid dedup endsolid"));
    expect(uploadRes.status).toBe(200);
    const printId = uploadRes.body.prints[0].id;

    // Uploads skip importPrintFromUrl, so set the source identity directly.
    await prisma.print.update({
      where: { id: printId },
      data: { sourceProvider: "makerworld", sourceExternalId: "999111" },
    });

    const countBefore = await prisma.print.count({ where: { userId } });

    const result = await importPrintFromUrl(userId, "https://makerworld.com/en/models/999111-dedup-slug", {
      url: "https://makerworld.com/en/models/999111-dedup-slug",
      tags: [],
    });

    expect(result.alreadyImported).toBe(true);
    expect(result.print.id).toBe(printId);

    const countAfter = await prisma.print.count({ where: { userId } });
    expect(countAfter).toBe(countBefore);

    await request(app).delete(`/api/print/${printId}`).set(auth());
  });
});

// Distinct bytes per profile, which the SHA-256 match keys on.
function profileFileContents(instanceId: string) {
  return `solid profile-${instanceId} endsolid`;
}

describe("MakerWorld print profiles", () => {
  // One design with several profiles, each its own 3MF, imported via the extension's pre-resolved
  // path.
  const designId = "888777";
  const pageUrl = `https://makerworld.com/en/models/${designId}-profile-slug`;
  const originalFetch = global.fetch;

  function mockMakerworldFetch() {
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://makerworld.com/en/models/")) {
        return new Response("<html><head><title>Profile Test</title></head><body></body></html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      const file = url.match(/^https:\/\/makerworld\.com\/files\/profile-(\w+)\.stl$/);
      if (file) {
        return new Response(profileFileContents(file[1]), { headers: { "content-type": "application/octet-stream" } });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function importProfile(url: string, instanceId: string | null) {
    return importPrintFromUrl(userId, url, {
      url,
      tags: [],
      resolved_download_url: `https://makerworld.com/files/profile-${instanceId ?? "unknown"}.stl`,
      resolved_instance_id: instanceId,
    });
  }

  async function createLegacyPrint(contents: string) {
    const uploadRes = await request(app)
      .post("/api/upload")
      .set(auth())
      .attach("files", tmpFile("legacy-profile.stl", contents));
    expect(uploadRes.status).toBe(200);
    const printId = uploadRes.body.prints[0].id as string;
    await prisma.print.update({
      where: { id: printId },
      data: { sourceProvider: "makerworld", sourceExternalId: designId },
    });
    return printId;
  }

  afterEach(async () => {
    global.fetch = originalFetch;
    const prints = await prisma.print.findMany({
      where: { userId, sourceProvider: "makerworld", sourceExternalId: designId },
    });
    for (const print of prints) await request(app).delete(`/api/print/${print.id}`).set(auth());
  });

  it("adds a second profile as another plate on the same print, and skips a profile it already has", async () => {
    mockMakerworldFetch();
    const first = await importProfile(pageUrl, "100");
    expect(first.alreadyImported).toBe(false);
    expect(first.plates.map((plate) => plate.sourceInstanceId)).toEqual(["100"]);

    const second = await importProfile(`${pageUrl}#profileId-200`, "200");
    expect(second.alreadyImported).toBe(false);
    expect(second.print.id).toBe(first.print.id);
    expect(second.plates.map((plate) => plate.sourceInstanceId)).toEqual(["100", "200"]);

    const fetchMock = mockMakerworldFetch();
    const again = await importProfile(`${pageUrl}#profileId-200`, "200");
    expect(again.alreadyImported).toBe(true);
    expect(again.plates).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports what POST /import did via import_outcome", async () => {
    mockMakerworldFetch();
    const post = (url: string, instanceId: string) =>
      request(app)
        .post("/api/import")
        .set(auth())
        .send({
          url,
          resolved_download_url: `https://makerworld.com/files/profile-${instanceId}.stl`,
          resolved_instance_id: instanceId,
        });

    expect((await post(pageUrl, "100")).body.import_outcome).toBe("created");
    expect((await post(`${pageUrl}#profileId-200`, "200")).body.import_outcome).toBe("profile_added");
    expect((await post(`${pageUrl}#profileId-200`, "200")).body.import_outcome).toBe("already_imported");
  });

  it("reports MakerWorld's CAPTCHA instead of 'no downloadable file', and stops asking", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://makerworld.com/en/models/")) {
        return new Response("<html><head><title>Captcha Test</title></head><body></body></html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === `https://makerworld.com/api/v1/models/${designId}/download`) {
        return new Response(JSON.stringify({ captchaId: "abc", message: "we need to confirm you are not a robot" }), {
          status: 418,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await request(app).post("/api/import").set(auth()).send({ url: pageUrl });
    expect(res.status).toBe(429);
    expect(res.body.detail).toMatch(/CAPTCHA/);
    // None of the generic API fallbacks ran after the CAPTCHA.
    expect(fetchMock.mock.calls.map(([input]) => String(input)).filter((u) => u.includes("/api/v1/"))).toEqual([
      `https://makerworld.com/api/v1/models/${designId}/download`,
    ]);
  });

  it("runs POST /import?async=1 in the background and serves the result at /import/tasks/:id", async () => {
    mockMakerworldFetch();
    const start = await request(app)
      .post("/api/import?async=1")
      .set(auth())
      .send({ url: pageUrl, resolved_download_url: "https://makerworld.com/files/profile-100.stl" });
    expect(start.status).toBe(202);
    const taskId = start.body.task_id as string;

    let task = (await request(app).get(`/api/import/tasks/${taskId}`).set(auth())).body;
    for (let i = 0; task.status === "running" && i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      task = (await request(app).get(`/api/import/tasks/${taskId}`).set(auth())).body;
    }
    expect(task.status).toBe("done");
    expect(task.result.import_outcome).toBe("created");
    expect(task.result.id).toEqual(expect.any(String));
  });

  it("hides an import task from other users", async () => {
    mockMakerworldFetch();
    const start = await request(app)
      .post("/api/import?async=1")
      .set(auth())
      .send({ url: pageUrl, resolved_download_url: "https://makerworld.com/files/profile-100.stl" });
    const other = await request(app)
      .post("/api/register")
      .send({ displayName: "Other", email: `imports-other-${Date.now()}@example.com`, password: "password123" });
    const res = await request(app)
      .get(`/api/import/tasks/${start.body.task_id}`)
      .set({ Authorization: `Bearer ${other.body.token}` });
    expect(res.status).toBe(404);
    // Let the import finish before afterEach restores fetch and cleans up.
    for (let i = 0; i < 100; i++) {
      const task = await request(app).get(`/api/import/tasks/${start.body.task_id}`).set(auth());
      if (task.body.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  it("treats a bare model URL as already imported without asking MakerWorld", async () => {
    mockMakerworldFetch();
    await importProfile(pageUrl, "100");

    const fetchMock = mockMakerworldFetch();
    const result = await importPrintFromUrl(userId, pageUrl, { url: pageUrl, tags: [] });
    expect(result.alreadyImported).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports import status per profile when the URL names one", async () => {
    expect(await checkImportStatus(userId, `${pageUrl}#profileId-200`)).toMatchObject({
      state: "not_imported",
      imported_profile_ids: [],
    });

    mockMakerworldFetch();
    await importProfile(`${pageUrl}#profileId-200`, "200");

    const imported = await checkImportStatus(userId, `${pageUrl}#profileId-200`);
    expect(imported).toMatchObject({ already_imported: true, state: "imported" });
    const missing = await checkImportStatus(userId, `${pageUrl}#profileId-300`);
    expect(missing).toMatchObject({ already_imported: false, state: "profile_missing", print_id: imported.print_id });
    expect((await checkImportStatus(userId, pageUrl)).state).toBe("imported");
  });

  it("says which profiles the model has, whichever the URL names, so Grab can offer the rest", async () => {
    mockMakerworldFetch();
    await importProfile(`${pageUrl}#profileId-100`, "100");
    await importProfile(`${pageUrl}#profileId-200`, "200");

    for (const url of [pageUrl, `${pageUrl}#profileId-100`, `${pageUrl}#profileId-300`]) {
      expect((await checkImportStatus(userId, url)).imported_profile_ids.toSorted()).toEqual(["100", "200"]);
    }
  });

  it("reports a profile as unknown while the print has plates from before profiles were tracked", async () => {
    await createLegacyPrint("solid anything endsolid");
    const status = await checkImportStatus(userId, `${pageUrl}#profileId-300`);
    expect(status).toMatchObject({ already_imported: false, state: "profile_unknown", imported_profile_ids: [] });
    expect((await checkImportStatus(userId, pageUrl)).state).toBe("imported");
  });

  it("tags an untagged plate whose file matches the downloaded profile instead of adding a copy", async () => {
    // A non-default profile: older imports could come from any.
    const printId = await createLegacyPrint(profileFileContents("200"));

    mockMakerworldFetch();
    const other = await importProfile(`${pageUrl}#profileId-100`, "100");
    expect(other.alreadyImported).toBe(false);
    expect(other.profileAdded).toBe(true);
    expect(other.plates.map((plate) => plate.sourceInstanceId)).toEqual([null, "100"]);

    const matched = await importProfile(`${pageUrl}#profileId-200`, "200");
    expect(matched.alreadyImported).toBe(true);
    expect(matched.print.id).toBe(printId);
    expect(matched.plates.map((plate) => plate.sourceInstanceId)).toEqual(["200", "100"]);
    expect(matched.plates[0].contentSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("doesn't read an untagged plate whose file is another size than the downloaded profile", async () => {
    const printId = await createLegacyPrint(`${profileFileContents("200")} and more`);

    mockMakerworldFetch();
    const added = await importProfile(`${pageUrl}#profileId-200`, "200");
    expect(added.print.id).toBe(printId);
    expect(added.profileAdded).toBe(true);
    expect(added.plates.map((plate) => plate.sourceInstanceId)).toEqual([null, "200"]);
    // Hashing it would have recorded its hash.
    expect(added.plates[0].contentSha256).toBeNull();
  });
});

describe("import job lock", () => {
  it("blocks a new batch import while one is already running, and reports it via the active/job endpoints", async () => {
    const job = await createJob(userId, "COLLECTION", {
      sourceUrl: "https://makerworld.com/en/collections/1-test",
      provider: "makerworld",
      total: 5,
    });

    const collectionRes = await request(app)
      .post("/api/import/collection")
      .set(auth())
      .send({ url: "https://makerworld.com/en/collections/1-test", design_ids: ["1"] });
    expect(collectionRes.status).toBe(409);

    const zipRes = await request(app)
      .post("/api/import/zip")
      .set(auth())
      .send({ url: "https://example.com/some.zip", entries: ["a.stl"] });
    expect(zipRes.status).toBe(409);

    const activeRes = await request(app).get("/api/import/jobs/active").set(auth());
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.id).toBe(job.id);
    expect(activeRes.body.status).toBe("RUNNING");

    const jobRes = await request(app).get(`/api/import/jobs/${job.id}`).set(auth());
    expect(jobRes.status).toBe(200);
    expect(jobRes.body.total).toBe(5);

    await updateJob(job.id, { status: "DONE" });
    expect(await getActiveJob(userId)).toBeNull();
  });
});

describe("zip import", () => {
  it("imports the entries it lists from a zip whose paths start with ./, as macOS tar -a writes them", async () => {
    const zip = new JSZip();
    zip.file("./Dotted/hull.stl", "solid hull endsolid");
    zip.file("./Dotted/Parts/mast.stl", "solid mast endsolid");
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-test-")), "dotted.zip");
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));

    const listed = await listZipEntries(zipPath);
    expect(listed.map((entry) => [entry.path, entry.kind])).toEqual([
      ["Dotted/Parts/mast.stl", "mesh"],
      ["Dotted/hull.stl", "mesh"],
    ]);
    const entries = listed.map((entry) => entry.path);

    const { prints, failed } = await extractZipEntriesToPrints(userId, zipPath, entries, {});
    expect(failed).toEqual([]);
    const categories = await prisma.category.findMany({ where: { id: { in: prints.map((p) => p.categoryId!) } } });
    const categoryName = (id: string | null) => categories.find((c) => c.id === id)?.name;
    expect(prints.map((p) => [p.name, categoryName(p.categoryId)])).toEqual([
      ["mast", "Parts"],
      ["hull", "Dotted"],
    ]);
  });

  const zipOf = async (paths: string[]) => {
    const zip = new JSZip();
    for (const entry of paths) zip.file(entry, entry.endsWith(".stl") ? "solid x endsolid" : "text");
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-test-")), "pack.zip");
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));
    return zipPath;
  };
  const filesOf = async (printId: string) => {
    const [plates, files, photos] = await Promise.all([
      prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } }),
      prisma.printFile.findMany({ where: { printId }, orderBy: { filename: "asc" } }),
      prisma.previewImage.count({ where: { printId } }),
    ]);
    return {
      plates: plates.map((plate) => plate.filename),
      files: files.map((file) => [file.folder, file.filename]),
      photos,
    };
  };

  it("makes a model of each folder that holds a model file, the folders inside it with none joining it", async () => {
    const entries = ["Frog/frog.stl", "Frog/docs/guide.pdf", "Vase/vase.stl", "Loose/notes.txt"];
    const { prints, failed } = await extractZipEntriesToPrints(userId, await zipOf(entries), entries, {
      mode: "folder",
    });
    expect(prints.map((p) => p.name)).toEqual(["Frog", "Vase"]);
    expect(failed).toEqual(["Loose/notes.txt"]);
    expect(await filesOf(prints[0].id)).toMatchObject({ plates: ["frog.stl"], files: [["docs", "guide.pdf"]] });
  });

  it("makes a model of each file that stands alone per file, and names the rest", async () => {
    const entries = ["Toad.stl", "Assembly.pdf", "box.scad"];
    const { prints, failed } = await extractZipEntriesToPrints(userId, await zipOf(entries), entries, {
      mode: "files",
    });
    expect(prints.map((p) => p.name)).toEqual(["Toad", "box"]);
    expect(failed).toEqual(["Assembly.pdf"]);
    expect(await filesOf(prints[1].id)).toMatchObject({ plates: [], files: [[null, "box.scad"]] });
  });

  it("packs each scene of one model with its own folder's buffer, though another folder has one of that name", async () => {
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "scene.bin" }] });
    const zip = new JSZip();
    for (const folder of ["left", "right"]) {
      zip.file(`${folder}/scene.gltf`, scene);
      zip.file(`${folder}/scene.bin`, Buffer.from([1, 2, 3, 4]));
    }
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-test-")), "scenes.zip");
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));
    const entries = ["left/scene.gltf", "left/scene.bin", "right/scene.gltf", "right/scene.bin"];
    const { prints, failed } = await extractZipEntriesToPrints(userId, zipPath, entries, { mode: "one" });
    expect(failed).toEqual([]);
    const plates = await prisma.plate.findMany({ where: { printId: prints[0].id }, orderBy: { position: "asc" } });
    expect(plates.map((plate) => [plate.folder, plate.filename])).toEqual([
      ["left", "scene.glb"],
      ["right", "scene.glb"],
    ]);
  });

  it("packs a scene whose entry name ends in a space with its buffer, as it would be kept", async () => {
    const scene = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4, uri: "scene.bin" }] });
    const zip = new JSZip();
    zip.file("scene.gltf ", scene);
    zip.file("scene.bin", Buffer.from([1, 2, 3, 4]));
    const zipPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-test-")), "spaced.zip");
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));
    const { prints, failed } = await extractZipEntriesToPrints(userId, zipPath, ["scene.gltf ", "scene.bin"], {
      mode: "files",
    });
    expect(failed).toEqual([]);
    expect(await filesOf(prints[0].id)).toMatchObject({ plates: ["scene.glb"], files: [] });
  });

  it("makes one model, named after the zip, of entries a request sent without a mode", async () => {
    const entries = ["Frog.stl", "docs/Assembly.pdf"];
    const { prints } = await extractZipEntriesToPrints(userId, await zipOf(entries), entries, {
      mode: "one",
      zipName: "pack",
    });
    expect(prints.map((p) => p.name)).toEqual(["pack"]);
    expect(await filesOf(prints[0].id)).toMatchObject({ plates: ["Frog.stl"], files: [["docs", "Assembly.pdf"]] });
  });
});

describe("the upload plan", () => {
  it("counts what each mode makes, proposes one by the files' shape, and says whether to ask", async () => {
    const paths = ["Frog/frog.stl", "Frog/docs/guide.pdf", "Vase/vase.stl", "Loose/notes.txt", "__MACOSX/._x"];
    const res = await request(app).post("/api/upload/plan").set(auth()).send({ paths });
    expect(res.status).toBe(200);
    expect(res.body.default_mode).toBe("folder");
    expect(res.body.asks).toBe(true);
    expect(res.body.plans.one.counts).toEqual({ models: 1, plates: 2, supporting: 2, pictures: 0, skipped: 0 });
    expect(res.body.plans.folder.counts).toEqual({ models: 2, plates: 2, supporting: 1, pictures: 0, skipped: 1 });
    expect(res.body.plans.files.counts).toEqual({ models: 2, plates: 2, supporting: 0, pictures: 0, skipped: 2 });
    expect(res.body.plans.folder.models[0]).toEqual({
      name: "Frog",
      category: [],
      root: "Frog",
      files: ["Frog/frog.stl", "Frog/docs/guide.pdf"],
    });
  });

  it("never asks for one model file beside documents, and refuses nothing to plan", async () => {
    const one = await request(app)
      .post("/api/upload/plan")
      .set(auth())
      .send({ paths: ["Benchy.stl", "a.pdf"] });
    expect([one.body.default_mode, one.body.asks]).toEqual(["one", false]);
    const none = await request(app)
      .post("/api/upload/plan")
      .set(auth())
      .send({ paths: ["../", "/"] });
    expect(none.status).toBe(400);
  });

  it("counts a CAD file beside a mesh as supporting, and none in a model that stands on CAD alone", async () => {
    const plan = async (paths: string[]) =>
      (await request(app).post("/api/upload/plan").set(auth()).send({ paths })).body.plans.one.counts;
    expect(await plan(["body.stl", "source.f3d"])).toMatchObject({ plates: 1, supporting: 1 });
    expect(await plan(["source.f3d", "notes.pdf"])).toMatchObject({ plates: 0, supporting: 1 });
    // A scene's buffer packs into its .glb; a picture beside the plates goes to the gallery.
    expect(await plan(["scene.gltf", "scene.bin", "photo.jpg"])).toMatchObject({
      plates: 1,
      supporting: 0,
      pictures: 1,
    });
  });

  it("names the files that make a model on their own, and the archives it would open", async () => {
    const res = await request(app)
      .post("/api/upload/plan")
      .set(auth())
      .send({ paths: ["Kit/a.stl", "Kit/notes.pdf", "parts.ZIP", "old.7z", "box.scad", "Kit/.DS_Store", "b.tar.gz"] });
    expect(res.body.stand_alone).toEqual(["Kit/a.stl", "box.scad"]);
    // A 7z is kept as a file, never opened.
    expect(res.body.archives).toEqual(["parts.ZIP", "b.tar.gz"]);
  });

  it("counts a picture over the gallery's limit as supporting when the sizes come along", async () => {
    const plan = (sizes?: number[]) =>
      request(app)
        .post("/api/upload/plan")
        .set(auth())
        .send({ paths: ["Benchy.stl", "big.jpg"], sizes });
    expect((await plan()).body.plans.one.counts).toMatchObject({ supporting: 0, pictures: 1 });
    expect((await plan([10, 9 * 1024 * 1024])).body.plans.one.counts).toMatchObject({ supporting: 1, pictures: 0 });
    expect((await plan([10])).status).toBe(400);
  });
});

describe("notifications", () => {
  it("lists notifications with an accurate unread count, clearable via mark-all-read", async () => {
    await createNotification(userId, {
      type: "import",
      title: "Test notification A",
      externalUrl: "https://example.com/a",
    });
    await createNotification(userId, {
      type: "sync",
      title: "Test notification B",
      internalPath: "/models/collections/xyz",
    });

    const before = await listNotifications(userId);
    expect(before.unreadCount).toBeGreaterThanOrEqual(2);
    expect(before.items.some((n) => n.title === "Test notification A")).toBe(true);

    const listRes = await request(app).get("/api/notifications").set(auth());
    expect(listRes.status).toBe(200);
    expect(listRes.body.unread_count).toBeGreaterThanOrEqual(2);

    const readRes = await request(app).post("/api/notifications/read-all").set(auth());
    expect(readRes.status).toBe(200);

    const after = await listNotifications(userId);
    expect(after.unreadCount).toBe(0);
    await markAllRead(userId);
  });
});
