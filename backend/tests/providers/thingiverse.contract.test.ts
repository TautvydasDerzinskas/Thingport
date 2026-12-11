import fs from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { currentModelRepairRun, modelRepairRunSettled } from "../../src/services/modelRepairService";
import { readConnection, writeConnection } from "../../src/providers/connections";
import { buildAuthorId } from "../../src/services/authorService";
import { createNotification } from "../../src/services/notificationService";
import { thingiverseAccountConnection } from "../../src/providers/thingiverse/account";
import { thingiverseConnection } from "../../src/providers/thingiverse/connection";
import { setThingiverseAccessToken } from "../../src/providers/thingiverse/token";
import { setSiteFilesLimit } from "../../src/services/settingsService";
import { checkLibraryInvariants } from "../harness";
import { tar } from "../helpers/tar";
import { describeProviderContract, expectSiteFilesRestored, type ProviderContractSpec } from "./contract";
import { assertThat, binary, expectStatus, json, loadFixture, stl, type FetchHandler } from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Thingiverse end to end: its official API reads everything with the instance's App Token (an admin's, passed as
// `access_token`, never a user's), and the files are on its CDN, open to anyone with the link. Answers are the recorded
// shapes in fixtures/providers/thingiverse (its own suites' thingiverseImport and thingiverseCollection).

const TOKEN = "test-access-token";
/** A user's own sign-in, which sees an NSFW Thing in "nsfw" and has NSFW content turned off in "nsfw-hidden". */
const OWN_TOKEN = "own-oauth-token";
const THING_ID = "9990001";
// Thingiverse's answers for an NSFW Thing, as recorded live on 2026-12-08.
const NOT_LOGGED_IN = { error: "Thing has been marked as NSFW and user is not logged in" };
const HIDDEN = { error: "Thing has been marked as NSFW and user has selected that they don't want to see that" };
const COLLECTION_ID = "40781574";
const COLLECTION_URL = `https://www.thingiverse.com/Derzinskas/collections/${COLLECTION_ID}/things`;

/** "rejected": Thingiverse turns the App Token down, 401 to every call. "nsfw": the Thing is marked NSFW, which the
 *  App Token (nobody) isn't shown and the user's own sign-in is; "nsfw-hidden": that sign-in has NSFW turned off. */
function handlerFor(scenario: string): FetchHandler {
  // Only the files the Thing lists download, so a request for any other one fails the test.
  const listed = new Set(
    (loadFixture("thingiverse", "thing").zip_data.files as { url: string }[]).map((file) => file.url),
  );
  return async ({ url }) => {
    if (url.hostname === "cdn.thingiverse.com") {
      const name = url.pathname.split("/").pop()!;
      // The PDF is one of the Thing's other files, kept within the limit: "pdf-refused" turns it down.
      if (name === "instructions.pdf" && listed.has(url.href)) {
        return scenario === "pdf-refused" ? json({ error: "Unauthorized" }, 401) : binary(Buffer.from(PDF));
      }
      // "script-cad": a Thing of a script and a CAD file, its PDF beside them; "script-cad-broken" the same, its CAD
      // file's link leading nowhere.
      if (scenario === "script-cad-broken" && name === "design.f3d") return json({ error: "Not found" }, 404);
      // "sliced-cad-broken": a Thing of a sliced 3MF and a CAD file, the 3MF's link leading nowhere; "cad-twice" one of a
      // script and two CAD files of one name.
      if (scenario === "sliced-cad-broken" && name === "job.gcode.3mf") return json({ error: "Not found" }, 404);
      if (["sliced-cad-broken", "cad-twice"].includes(scenario) && ["box.scad", "design.f3d"].includes(name)) {
        return binary(Buffer.from(`content of ${url.pathname}\n`));
      }
      if (scenario.startsWith("script-cad") && ["box.scad", "design.f3d"].includes(name)) {
        return binary(Buffer.from(`content of ${name}\n`));
      }
      if (name === "parts.tgz" && ["archive-only", "archive-blocked", "archive-spaced"].includes(scenario))
        return binary(gzipSync(tar([{ name: "parts/arm.stl", body: stl("arm") }])));
      if (name === "more.tgz" && scenario === "archive-blocked") return json({ error: "slow down" }, 429);
      // Gzipped, but not a tar.
      if (name === "parts.tgz" && scenario === "archive-damaged") return binary(gzipSync(Buffer.alloc(2048, 7)));
      // Pictures fall through to the stub's own PNG.
      return name.endsWith(".stl") && listed.has(url.href) ? binary(stl(name)) : undefined;
    }
    if (url.hostname !== "api.thingiverse.com") return undefined;
    const token = url.searchParams.get("access_token");
    const nsfw = scenario.startsWith("nsfw");
    assertThat(token === TOKEN || (nsfw && token === OWN_TOKEN), "every API call carries the instance's App Token");
    if (scenario === "rejected") return json({ error: "invalid" }, 401);
    switch (url.pathname) {
      case `/things/${THING_ID}`:
        if (nsfw && token === TOKEN) return json(NOT_LOGGED_IN, 403);
        if (scenario === "nsfw-hidden") return json(HIDDEN, 403);
        if (scenario === "missing") return json({ error: "not found" }, 404);
        return json(
          scenario.startsWith("archive-")
            ? archiveOnlyThing(
                scenario === "archive-blocked"
                  ? ["parts.tgz", "more.tgz"]
                  : scenario === "archive-spaced"
                    ? ["parts.tgz "]
                    : ["parts.tgz"],
              )
            : scenario.startsWith("script-cad")
              ? archiveOnlyThing(["box.scad", "design.f3d", "instructions.pdf"])
              : scenario === "sliced-cad-broken"
                ? archiveOnlyThing(["job.gcode.3mf", "design.f3d"])
                : scenario === "cad-twice"
                  ? archiveOnlyThing(["box.scad", "design.f3d", "again/design.f3d"])
                  : loadFixture("thingiverse", "thing"),
        );
      case `/things/${THING_ID}/categories`:
        return json(loadFixture("thingiverse", "thing-categories"));
      case `/collections/${COLLECTION_ID}`:
        return scenario === "gone" ? json({ error: "not found" }, 404) : json(loadFixture("thingiverse", "collection"));
      case `/collections/${COLLECTION_ID}/things`:
        return json(loadFixture("thingiverse", "collection-things"));
      default:
        return undefined;
    }
  };
}

const PDF = "%PDF-1.4 Print both parts.";

/** The Thing with archives for its Thing Files, the first holding its model file. A name's path is only its link's. */
function archiveOnlyThing(names: string[]) {
  const thing = loadFixture("thingiverse", "thing");
  thing.zip_data.files = names.map((name) => ({
    name: name.split("/").pop()!,
    url: `https://cdn.thingiverse.com/assets/test/${name.trim()}`,
  }));
  return thing;
}

const spec: ProviderContractSpec = {
  id: "thingiverse",
  name: "Thingiverse",
  modelUrl: `https://www.thingiverse.com/thing:${THING_ID}`,
  expected: {
    externalId: THING_ID,
    title: "Test Articulated Widget",
    // The separate instructions section comes after the description, under its own heading.
    notesIncludes: "A **test** widget for import verification.\n\n## Instructions\n\n1. Print both parts.",
    author: "TestCreator",
    tags: ["Test fixture", "Widget"],
    category: { name: "Test Models", parent: "3D Printer" },
    // The default image and the render.
    galleryImages: 2,
    // A plate per model file; the PDF is kept beside them (pinned below).
    plateInstanceIds: [null, null],
    plateFilenames: ["body.stl", "wheels.stl"],
  },
  // The App Token is the instance's: what an admin saves in Administration > Providers.
  connect: async () => {
    await setThingiverseAccessToken(TOKEN);
  },
  disconnect: async () => {
    await setThingiverseAccessToken(null);
  },
  createHandler: handlerFor,
  reimport: {},
  list: {
    endpoint: "/api/import/thingiverse-collection/entries",
    url: COLLECTION_URL,
    title: "Things to Make",
    importedId: THING_ID,
    freshId: "9990002",
  },
  // Every read takes the App Token, so a sync can't list anything without it.
  listing: {
    sync: {
      externalId: COLLECTION_ID,
      sourceUrl: `https://www.thingiverse.com/Derzinskas/collections/${COLLECTION_ID}`,
    },
    ids: [THING_ID, "9990002"],
    needsSignIn: true,
  },
  skip: {
    missingCredentials:
      "its App Token is the instance's, not the user's: without one an import is a 503 that asks for an admin, with no session code (pinned below)",
    rejectedCredentials:
      "a token Thingiverse turns down is a 400 with no session code, and nothing remembers it: the instance's connection is only connected or disconnected (pinned below)",
  },
};

const ctx = describeProviderContract(spec);

describe("Thingiverse specifics", () => {
  it("answers an import without the instance's App Token with 503 for an admin, asking Thingiverse nothing", async () => {
    const stub = ctx.stub("ok");
    const res = await ctx.importUrl();
    expectStatus(res, 503);
    expect(res.body.code).toBeUndefined();
    expect(res.body.detail).toMatch(/ask an admin to add an App Token/);
    expect(stub.calls).toHaveLength(0);
  });

  it("answers a token Thingiverse turns down with 400 and no session code, importing nothing", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("rejected");
    const res = await ctx.importUrl();
    expectStatus(res, 400);
    expect(res.body.code).toBeUndefined();
    expect(res.body.detail).toMatch(/App Token configured for this instance was rejected/);
    expect(await ctx.prints()).toHaveLength(0);
    // An instance's token has no expired state: the admin's health check is what tells a rejected one.
    expect((await thingiverseConnection.status(ctx.userId)).status).toBe("connected");
  });
});

describe("an NSFW Thing (#470)", () => {
  /** The user's own Thingiverse sign-in, for the test, then forgotten so no other test reads with it. */
  async function withOwnSignIn(run: () => Promise<void>): Promise<void> {
    await writeConnection(ctx.userId, "thingiverse", { secret: { token: OWN_TOKEN }, accountName: "maker" }, "publish");
    try {
      await run();
    } finally {
      await writeConnection(ctx.userId, "thingiverse", { secret: null, rejectedAt: null }, "publish");
    }
  }

  it("answers one the App Token isn't shown with 403 and the Grab code, never as a rejected token", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("nsfw");
    const res = await ctx.importUrl();
    expectStatus(res, 403);
    expect(res.body.code).toBe("thingiverse_nsfw");
    expect(res.body.detail).toMatch(/marked NSFW on Thingiverse.*Thingport Grab/);
    expect(res.body.detail).not.toMatch(/App Token/);
    expect(await ctx.prints()).toHaveLength(0);
    expect(stub.callsTo("cdn.thingiverse.com")).toHaveLength(0);
  });

  it("reads it as the user's own sign-in where the App Token isn't shown it", async () => {
    await spec.connect(ctx.userId);
    await withOwnSignIn(async () => {
      const stub = ctx.stub("nsfw");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(print.title).toBe("Test Articulated Widget");
      const thingReads = stub.callsTo("api.thingiverse.com").filter((c) => c.url.pathname === `/things/${THING_ID}`);
      expect(thingReads.map((c) => c.url.searchParams.get("access_token"))).toEqual([TOKEN, OWN_TOKEN]);
    });
  });

  it("asks a user whose own sign-in hides NSFW to turn it on, and keeps that sign-in", async () => {
    await withOwnSignIn(async () => {
      ctx.stub("nsfw-hidden");
      const res = await ctx.importUrl();
      expectStatus(res, 403);
      expect(res.body.code).toBe("thingiverse_nsfw");
      expect(res.body.detail).toMatch(/NSFW content turned off/);
      expect((await thingiverseAccountConnection.status(ctx.userId)).status).toBe("connected");
      expect((await readConnection(ctx.userId, "thingiverse", "publish"))?.rejectedAt).toBeNull();
    });
  });

  it("imports it from the Thing Grab read in the user's tab, downloading only from Thingiverse's CDN", async () => {
    await spec.connect(ctx.userId);
    const thing = loadFixture("thingiverse", "thing");
    thing.zip_data.files.push({ name: "elsewhere.stl", url: "https://files.example.com/elsewhere.stl" });
    const stub = ctx.stub("nsfw");
    const res = await ctx.importUrl(undefined, { thingiverse_thing: thing });
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect(print.title).toBe("Test Articulated Widget");
    expect(stub.callsTo("files.example.com")).toHaveLength(0);
    expect(stub.callsTo("cdn.thingiverse.com").map((c) => c.url.pathname.split("/").pop())).toEqual(
      expect.arrayContaining(["body.stl", "wheels.stl"]),
    );
  });

  it("never lets the Thing Grab sent rewrite its author's record", async () => {
    await spec.connect(ctx.userId);
    const id = buildAuthorId("thingiverse", "424242");
    const kept = { name: "TestCreator", sourceName: "TestCreator", links: ["https://www.thingiverse.com/TestCreator"] };
    await prisma.author.upsert({
      where: { id },
      create: { id, provider: "thingiverse", externalId: "424242", ...kept },
      update: kept,
    });
    try {
      const thing = loadFixture("thingiverse", "thing");
      thing.creator = { ...thing.creator, name: "Someone Else", public_url: "https://evil.example/me" };
      ctx.stub("nsfw");
      expectStatus(await ctx.importUrl(undefined, { thingiverse_thing: thing }), 200);
      const [print] = await ctx.prints();
      expect(print.authorId).toBe(id);
      expect(
        await prisma.author.findUnique({ where: { id }, select: { name: true, sourceName: true, links: true } }),
      ).toEqual(kept);
    } finally {
      await prisma.author.deleteMany({ where: { id } });
    }
  });

  it("takes back the first try's failure once Grab's second try imports it", async () => {
    await spec.connect(ctx.userId);
    await prisma.notification.deleteMany({ where: { userId: ctx.userId } });
    const otherLink = "https://www.thingiverse.com/thing:1";
    await createNotification(ctx.userId, {
      type: "import",
      title: "Couldn't import a model",
      message: { key: "importFailed" },
      externalUrl: otherLink,
    });
    ctx.stub("nsfw");
    expectStatus(await ctx.importUrl(), 403);
    expectStatus(await ctx.importUrl(undefined, { thingiverse_thing: loadFixture("thingiverse", "thing") }), 200);
    const [print] = await ctx.prints();
    const notes = await prisma.notification.findMany({ where: { userId: ctx.userId } });
    expect(notes.filter((note) => note.title === "Couldn't import a model").map((note) => note.externalUrl)).toEqual([
      otherLink,
    ]);
    expect(notes.filter((note) => note.internalPath === `/models/${print.id}`)).toHaveLength(1);
  });

  it("doesn't take a Thing from Grab that isn't the one linked", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("nsfw");
    const res = await ctx.importUrl(undefined, {
      thingiverse_thing: { ...loadFixture("thingiverse", "thing"), id: 1 },
    });
    expectStatus(res, 403);
    expect(res.body.code).toBe("thingiverse_nsfw");
    expect(await ctx.prints()).toHaveLength(0);
  });
  describe("its other files", () => {
    afterEach(async () => {
      await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
    });

    const filesOf = async (printId: string) =>
      prisma.printFile.findMany({ where: { printId }, select: { filename: true, role: true, importedFrom: true } });

    it("keeps the PDF the Thing lists beside its model files, with where it came from", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("ok");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await filesOf(print.id)).toEqual([
        { filename: "instructions.pdf", role: "SUPPORTING", importedFrom: "instructions.pdf" },
      ]);
      expect(res.body.skipped_files).toEqual([]);
    });

    it("gives a lost one back by asking for that file alone, never the model's files again", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("ok");
      expectStatus(await ctx.importUrl(), 200);
      const [print] = await ctx.prints();
      const stub = ctx.stub("ok");
      await expectSiteFilesRestored(ctx, print.id);
      expect(stub.callsTo("cdn.thingiverse.com").map((call) => call.url.pathname.split("/").pop())).toEqual([
        "instructions.pdf",
      ]);
    });

    it("keeps a CAD file beside a script as the model's own, whatever the limit (K3)", async () => {
      await setSiteFilesLimit("off");
      await spec.connect(ctx.userId);
      ctx.stub("script-cad");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(0);
      expect((await filesOf(print.id)).toSorted((a, b) => a.filename.localeCompare(b.filename))).toEqual([
        { filename: "box.scad", role: "SUPPORTING", importedFrom: null },
        { filename: "design.f3d", role: "SUPPORTING", importedFrom: "design.f3d" },
      ]);
      expect(res.body.skipped_files).toMatchObject([{ name: "instructions.pdf", reason: "off" }]);
      // And comes back as the model's own, the limit still Off.
      ctx.stub("script-cad");
      await expectSiteFilesRestored(ctx, print.id);
    });

    it("repairs a model of a script and a CAD file, the script by a download and the CAD file by a restore", async () => {
      // What earlier tests left on the disk, so the library checked after is this model's alone.
      await fs.rm(path.join(STORAGE, `u-${ctx.userId}`), { recursive: true, force: true });
      await spec.connect(ctx.userId);
      ctx.stub("script-cad");
      expectStatus(await ctx.importUrl(), 200);
      const [print] = await ctx.prints();
      const own = await prisma.printFile.findMany({
        where: { printId: print.id, filename: { in: ["box.scad", "design.f3d"] } },
      });
      for (const row of own) await fs.rm(path.join(STORAGE, row.storagePath));
      ctx.stub("script-cad");
      expectStatus(await ctx.post("/api/prints/repair", { action: "reimport" }), 200);
      await modelRepairRunSettled(ctx.userId);
      const run = currentModelRepairRun(ctx.userId)!;
      expect([run.total, run.repaired, run.failed]).toEqual([1, 1, 0]);
      // The script may come back as a row of its own.
      for (const row of own) {
        const now = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: row.filename } });
        expect((await fs.readFile(path.join(STORAGE, now.storagePath), "utf8")).startsWith("content of")).toBe(true);
      }
      expect(await checkLibraryInvariants({ userIds: [ctx.userId] })).toEqual([]);
    });

    it("fails the import when a CAD file the model stands on doesn't come, rather than keep it without", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("script-cad-broken");
      expectStatus(await ctx.importUrl(), 502);
      expect(await ctx.prints()).toHaveLength(0);
    });

    it("fails the import when a sliced 3MF the model stands on doesn't come, rather than keep its CAD file alone", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("sliced-cad-broken");
      expectStatus(await ctx.importUrl(), 502);
      expect(await ctx.prints()).toHaveLength(0);
    });

    it("stands on the first of two CAD files of one name, which a restore asks for, leaving the other out", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("cad-twice");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect((await filesOf(print.id)).toSorted((a, b) => a.filename.localeCompare(b.filename))).toEqual([
        { filename: "box.scad", role: "SUPPORTING", importedFrom: null },
        { filename: "design.f3d", role: "SUPPORTING", importedFrom: "design.f3d" },
      ]);
      expect(res.body.skipped_files).toMatchObject([{ name: "design.f3d", reason: "same-name" }]);
      expect(stub.callsTo("cdn.thingiverse.com").map((call) => call.url.pathname)).not.toContain(
        "/assets/test/again/design.f3d",
      );
    });

    it("keeps none with the limit Off, never asking for them", async () => {
      await setSiteFilesLimit("off");
      await spec.connect(ctx.userId);
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await filesOf(print.id)).toEqual([]);
      expect(res.body.skipped_files).toMatchObject([{ name: "instructions.pdf", reason: "off" }]);
      expect(stub.callsTo("cdn.thingiverse.com").some((call) => call.url.pathname.endsWith(".pdf"))).toBe(false);
    });

    it("imports the model when one is turned down, leaving it out and remembering nothing", async () => {
      await spec.connect(ctx.userId);
      await prisma.notification.deleteMany({ where: { userId: ctx.userId } });
      ctx.stub("pdf-refused");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await filesOf(print.id)).toEqual([]);
      expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(2);
      // The answer says what was left out and why.
      expect(res.body.skipped_files).toMatchObject([{ name: "instructions.pdf", reason: "fetch" }]);
      // Only the import's own: nothing about Thingiverse turning the sign-in down.
      const notes = await prisma.notification.findMany({
        where: { userId: ctx.userId },
        select: { type: true, title: true },
      });
      expect(notes).toEqual([{ type: "import", title: 'Imported "Test Articulated Widget"' }]);
    });

    it("lists what a queued import left out on its job, under the model it was offered with", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("pdf-refused");
      const queued = await ctx.post("/api/import?queue=1", { url: spec.modelUrl, tags: [] });
      expectStatus(queued, 202);
      const jobId = queued.body.job_id as string;
      for (let round = 0; round < 200; round++) {
        const job = await prisma.importJob.findUnique({ where: { id: jobId }, select: { status: true } });
        if (job?.status === "DONE" || job?.status === "ERROR") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const [print] = await ctx.prints();
      const listed = await prisma.importSkippedFile.findMany({
        where: { jobId },
        select: { printId: true, model: true, name: true, reason: true },
      });
      expect(listed).toEqual([
        { printId: print.id, model: "Test Articulated Widget", name: "instructions.pdf", reason: "fetch" },
      ]);
    });

    it("keeps a damaged archive Thing File as a file rather than failing the import on it", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("archive-damaged");
      const res = await ctx.importUrl();
      // Nothing holds the design, so the import says so, as for any thing without model files: not a zip error.
      expect(res.status).not.toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/tar archive|Not an archive|damaged/i);
    });

    it("keeps what one archive brought when Thingiverse turns the next one away for coming too often", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("archive-blocked");
      expectStatus(await ctx.importUrl(), 200);
      const [print] = await ctx.prints();
      const plates = await prisma.plate.findMany({ where: { printId: print.id } });
      expect(plates.map((plate) => plate.filename)).toEqual(["arm.stl"]);
      // Asked twice by the download's own retry, then not again as one of the Thing's other files.
      expect(
        stub.callsTo("cdn.thingiverse.com").filter((call) => call.url.pathname.endsWith("/more.tgz")),
      ).toHaveLength(2);
    });

    it("reads an archive Thing File's name as Thingport reads names, a trailing space and all", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("archive-spaced");
      expectStatus(await ctx.importUrl(), 200);
      const [print] = await ctx.prints();
      const plates = await prisma.plate.findMany({ where: { printId: print.id } });
      expect(plates.map((plate) => plate.filename)).toEqual(["arm.stl"]);
    });

    it("opens a .tgz Thing File for its model files when nothing beside it holds the design", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("archive-only");
      expectStatus(await ctx.importUrl(), 200);
      const [print] = await ctx.prints();
      const plates = await prisma.plate.findMany({ where: { printId: print.id } });
      expect(plates.map((plate) => plate.filename)).toEqual(["arm.stl"]);
      expect(await filesOf(print.id)).toEqual([]);
    });
  });
});
