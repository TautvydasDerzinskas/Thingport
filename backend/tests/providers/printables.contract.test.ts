import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { currentModelRepairRun, modelRepairRunSettled } from "../../src/services/modelRepairService";
import { PROVIDERS } from "../../src/providers/registry";
import { downloadSourcedModelFiles } from "../../src/services/importService";
import * as printFileModule from "../../src/services/printFileService";
import { printablesConnectionState, setPrintablesSession } from "../../src/providers/printables/session";
import { setSiteFilesLimit } from "../../src/services/settingsService";
import {
  describeProviderContract,
  expectSiteFilesRestored,
  keptSiteFiles,
  type ProviderContractSpec,
} from "./contract";
import {
  assertThat,
  binary,
  expectStatus,
  json,
  loadFixture,
  text,
  threeMf,
  type FetchHandler,
  type FetchStub,
} from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Printables end to end: its public GraphQL API answers everything without a sign-in but a model's files, which come
// through download links it hands out per request to a signed-in user (the access token as a Bearer one); signed out it
// wants a Turnstile token only a browser makes. Answers are the recorded shapes in fixtures/providers/printables (its
// own suites' printablesImport and printablesCollection).

const GRAPHQL = "https://api.printables.com/graphql/";
const MODEL_ID = "1786545";
const COLLECTION_ID = "2348006";
/** The model file the recorded model lists. */
const FILE_ID = "7449061";
const COLLECTION_URL = `https://www.printables.com/@joshuaargh/collections/${COLLECTION_ID}`;

/** A made-up access token, good for an hour, as Printables' JWTs say when they run out. */
const TOKEN = [
  Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ sub: "1", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
  "c2lnbmF0dXJl",
].join(".");

type ListedFile = { id: string; name: string; folder: string | null; fileSize: number | null };
type Lists = { stls: ListedFile[]; gcodes: ListedFile[]; slas: ListedFile[]; otherFiles: ListedFile[] };

/** A document in a folder, which neither scenario below stands on. */
const GUIDE: ListedFile = { id: "88001", name: "assembly.pdf", folder: "Docs", fileSize: 1024 };

/** The lists the recorded model has in place of its own, by scenario: "files" lists a CAD file beside its 3MF, a
 *  G-code whose id is the 3MF's (ids repeat across lists) and a document; "cad" is a design of only a CAD file, in a
 *  folder, beside the document, and "untidy" the same with its folder typed untidily; "nomesh" a CAD file and a script
 *  in a folder, and a G-code; "sliced" a sliced 3MF among its other files; "slicedonly" a sliced 3MF and a CAD file, and
 *  "slicedbroken" the same, its 3MF's link leading nowhere; "cadtwice" two CAD files of one name in one folder; "apart"
 *  a CAD file and a G-code, each in a folder of its own. "cadbroken" is "cad" with its CAD file's link leading nowhere,
 *  and "throttled" is "files" with every file turned away for coming too often, "guidethrottled" "cad" with only its
 *  document turned away so, and "signedout" "files" with the download links wanting the browser's check again, as an
 *  expired sign-in gets; "guidebroken" is "files" with its document's link leading nowhere. */
const LISTS: Record<string, Lists> = {
  files: {
    stls: [
      { id: FILE_ID, name: "garden-hose-holder.3mf", folder: null, fileSize: null },
      { id: "7449062", name: "hose-holder.f3d", folder: null, fileSize: 2048 },
    ],
    gcodes: [{ id: FILE_ID, name: "hose-holder_PLA.gcode", folder: null, fileSize: 4096 }],
    slas: [],
    otherFiles: [GUIDE],
  },
  cad: {
    stls: [{ id: "7449062", name: "hinge.f3d", folder: "CAD", fileSize: 2048 }],
    gcodes: [],
    slas: [],
    otherFiles: [GUIDE],
  },
  sliced: {
    stls: [{ id: FILE_ID, name: "garden-hose-holder.3mf", folder: null, fileSize: null }],
    gcodes: [],
    slas: [],
    otherFiles: [{ id: "88002", name: "holder_PLA.gcode.3mf", folder: null, fileSize: 4096 }],
  },
  slicedonly: {
    stls: [
      { id: FILE_ID, name: "hinge_PLA.gcode.3mf", folder: null, fileSize: 4096 },
      { id: "7449062", name: "hinge.f3d", folder: "CAD", fileSize: 2048 },
    ],
    gcodes: [],
    slas: [],
    otherFiles: [],
  },
  cadtwice: {
    stls: [
      { id: "7449062", name: "hinge.f3d", folder: "CAD", fileSize: 2048 },
      { id: "7449064", name: "hinge.f3d", folder: "CAD", fileSize: 2048 },
    ],
    gcodes: [],
    slas: [],
    otherFiles: [GUIDE],
  },
  apart: {
    stls: [{ id: "7449062", name: "hinge.f3d", folder: "CAD", fileSize: 2048 }],
    gcodes: [{ id: FILE_ID, name: "hinge_PLA.gcode", folder: "GCODE", fileSize: 4096 }],
    slas: [],
    otherFiles: [],
  },
  untidy: {
    stls: [{ id: "7449062", name: "hinge.f3d", folder: " CAD  / parts/ ", fileSize: 2048 }],
    gcodes: [],
    slas: [],
    otherFiles: [GUIDE],
  },
  nomesh: {
    stls: [
      { id: "7449062", name: "hinge.f3d", folder: "CAD", fileSize: 2048 },
      { id: "7449063", name: "hinge.scad", folder: "CAD", fileSize: 64 },
    ],
    gcodes: [{ id: FILE_ID, name: "hinge_PLA.gcode", folder: null, fileSize: 4096 }],
    slas: [],
    otherFiles: [],
  },
};

const LISTS_LIKE: Record<string, string> = {
  slicedbroken: "slicedonly",
  cadbroken: "cad",
  throttled: "files",
  guidethrottled: "cad",
  signedout: "files",
  guidebroken: "files",
};
const listsOf = (scenario: string): Lists | undefined => LISTS[LISTS_LIKE[scenario] ?? scenario];

/** Download links for what `asked` names, from `lists`, each with the list it's in, as Printables answers. */
function linksFor(lists: Lists, asked: { fileType: string; ids: string[] }[]) {
  const byType: Record<string, ListedFile[]> = {
    stl: lists.stls,
    gcode: lists.gcodes,
    sla: lists.slas,
    other: lists.otherFiles,
  };
  const files = asked.flatMap(({ fileType, ids }) =>
    ids.map((id) => {
      const file = byType[fileType]?.find((one) => one.id === id);
      assertThat(file !== undefined, `a link is asked for a file the model lists (${fileType} ${id})`);
      return { id, fileType, link: `https://files.printables.com/media/${fileType}/${file!.name}` };
    }),
  );
  return { data: { getDownloadLink: { ok: true, errors: null, output: { files } } } };
}

function handlerFor(scenario: string): FetchHandler {
  return async ({ url, json: body, headers }) => {
    if (url.hostname === "files.printables.com") {
      if (scenario === "slicedbroken" && url.pathname.endsWith(".gcode.3mf")) return text("Not found", 404);
      if (scenario === "cadbroken" && url.pathname.endsWith(".f3d")) return text("Not found", 404);
      if (scenario === "guidebroken" && url.pathname.endsWith(".pdf")) return text("Not found", 404);
      if (scenario === "throttled") return text("Too many requests", 429);
      if (scenario === "guidethrottled" && url.pathname.endsWith(".pdf")) return text("Too many requests", 429);
      return url.pathname.endsWith(".3mf")
        ? binary(await threeMf(url.pathname))
        : binary(Buffer.from(`bytes of ${url.pathname}\n`));
    }
    // Its pictures, on media.printables.com, fall through to the stub's own PNG.
    if (url.href !== GRAPHQL) return undefined;
    const query = String(body?.query ?? "");
    // Each answer only for what it's an answer to, so a request for the wrong thing can't pass on it.
    const asked = (body?.variables ?? {}) as Record<string, unknown>;
    if (query.includes("getDownloadLink")) {
      // As Printables answers: a token it doesn't take is a 401; signed out, it wants the browser's Turnstile token.
      if (headers.authorization && scenario === "rejected") return text("Token is invalid", 401);
      if (!headers.authorization || scenario === "signedout") {
        return json(loadFixture("printables", "download-link-turnstile"));
      }
      assertThat(headers.authorization === `Bearer ${TOKEN}`, "the user's sign-in is sent as a bearer token");
      assertThat(asked.printId === MODEL_ID, "a download link is asked for the model's own files");
      const lists = listsOf(scenario);
      if (lists) return json(linksFor(lists, asked.files as { fileType: string; ids: string[] }[]));
      assertThat(
        JSON.stringify(asked.files) === JSON.stringify([{ fileType: "stl", ids: [FILE_ID] }]),
        "the download link is asked for the model's listed file",
      );
      return json(loadFixture("printables", "download-link"));
    }
    // Everything else is public, and asked without the sign-in.
    assertThat(!headers.authorization, "only the download link is asked with the sign-in");
    if (query.includes("moreCollectionModels")) {
      assertThat(asked.collectionId === COLLECTION_ID, "the collection's models are asked by its id");
      return json(loadFixture("printables", "collection-models"));
    }
    if (query.includes("collection(id:")) {
      assertThat(asked.id === COLLECTION_ID, "the collection is asked by its id");
      return json(scenario === "gone" ? { data: { collection: null } } : loadFixture("printables", "collection"));
    }
    if (query.includes("print(id:")) {
      assertThat(asked.id === MODEL_ID, "the model is asked by its id");
      if (scenario === "missing") return json({ data: { print: null } });
      const recorded = loadFixture("printables", "model");
      const lists = listsOf(scenario);
      return json(lists ? { data: { print: { ...recorded.data.print, ...lists } } } : recorded);
    }
    return undefined;
  };
}

const spec: ProviderContractSpec = {
  id: "printables",
  name: "Printables",
  modelUrl: `https://www.printables.com/model/${MODEL_ID}-strong-garden-hose-holder`,
  expected: {
    externalId: MODEL_ID,
    title: "Strong garden hose holder",
    // Its HTML description as Markdown.
    notesIncludes: "#### Mounting\n\n4 x M5 or M6 screws",
    author: "s0ren",
    tags: ["Garden", "Hose"],
    // By its category id, 42, which the starter categories file under Fashion whatever the site calls it.
    category: { name: "Other Fashion Models", parent: "Fashion" },
    // The cover, which the gallery lists too, and the one other picture.
    galleryImages: 2,
    plateInstanceIds: [null],
    plateFilenames: ["garden-hose-holder.3mf"],
  },
  // Its one sign-in, for files and publishing alike, kept in the slot named for publishing.
  connect: async (userId) => {
    await setPrintablesSession(userId, TOKEN);
  },
  disconnect: async (userId) => {
    await setPrintablesSession(userId, null);
  },
  createHandler: handlerFor,
  credentials: { sessionCode: "printables_session", connection: printablesConnectionState },
  reimport: {},
  list: {
    endpoint: "/api/import/printables-collection/entries",
    url: COLLECTION_URL,
    title: "Printing for printing's sake",
    importedId: MODEL_ID,
    freshId: "1482294",
  },
  // A public collection, which anyone reads; the model Printables took down is left out.
  listing: {
    sync: { externalId: COLLECTION_ID, sourceUrl: COLLECTION_URL },
    ids: [MODEL_ID, "1482294"],
    needsSignIn: false,
  },
};

const ctx = describeProviderContract(spec);

describe("its other files", () => {
  afterEach(async () => {
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  /** What each download link request asked for, in turn. */
  const linksAsked = (stub: FetchStub) =>
    stub
      .callsTo("api.printables.com")
      .filter((call) => String(call.json?.query ?? "").includes("getDownloadLink"))
      .map((call) => call.json.variables.files);

  const platesOf = (printId: string) =>
    prisma.plate.findMany({ where: { printId }, select: { filename: true }, orderBy: { position: "asc" } });

  it("keeps the CAD, sliced and other files it lists beside its 3MF, their links asked once they're planned", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("files");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect(await platesOf(print.id)).toEqual([{ filename: "garden-hose-holder.3mf" }]);
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "assembly.pdf", folder: "Docs", role: "SUPPORTING", importedFrom: "Docs/assembly.pdf" },
      { filename: "hose-holder.f3d", folder: null, role: "SUPPORTING", importedFrom: "hose-holder.f3d" },
      { filename: "hose-holder_PLA.gcode", folder: null, role: "SUPPORTING", importedFrom: "hose-holder_PLA.gcode" },
    ]);
    expect(res.body.skipped_files).toEqual([]);
    expect(linksAsked(stub)).toEqual([
      [{ fileType: "stl", ids: [FILE_ID] }],
      [
        { fileType: "stl", ids: ["7449062"] },
        { fileType: "gcode", ids: [FILE_ID] },
        { fileType: "other", ids: [GUIDE.id] },
      ],
    ]);
  });

  it("imports a design of only a CAD file as a model with no plates, standing on it", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await platesOf(print.id)).toEqual([]);
    // The model's own file, which remembers its folder on the site though the model keeps it at the top.
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "assembly.pdf", folder: "Docs", role: "SUPPORTING", importedFrom: "Docs/assembly.pdf" },
      { filename: "hinge.f3d", folder: null, role: "SUPPORTING", importedFrom: "CAD/hinge.f3d" },
    ]);
  });

  it("makes a design with no mesh of what it lists, which a repair gives back but for its CAD file", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("nomesh");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    // Its G-code is a plate; its CAD file and script are its own, kept beside the model.
    expect(await platesOf(print.id)).toEqual([{ filename: "hinge_PLA.gcode" }]);
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "hinge.f3d", folder: "CAD", role: "SUPPORTING", importedFrom: "CAD/hinge.f3d" },
      { filename: "hinge.scad", folder: "CAD", role: "SUPPORTING", importedFrom: null },
    ]);
    // A CAD file is never a plate: a repair leaves it to the model page's restore.
    const repair = await downloadSourcedModelFiles(ctx.userId, MODEL_ID, PROVIDERS.printables.sourcedImport!);
    try {
      expect(repair.inputs.map((input) => input.filename).toSorted()).toEqual(["hinge.scad", "hinge_PLA.gcode"]);
    } finally {
      for (const input of repair.inputs) await fs.rm(input.tempFilePath!, { force: true });
    }
  });

  it("gives lost ones back, a design's own CAD file among them, asking links for those alone", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const stub = ctx.stub("cad");
    await expectSiteFilesRestored(ctx, print.id);
    expect(linksAsked(stub)).toEqual([
      [
        { fileType: "stl", ids: ["7449062"] },
        { fileType: "other", ids: [GUIDE.id] },
      ],
    ]);
  });

  it("remembers a design's own CAD file by its folder as kept, so a restore finds it in one typed untidily", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("untidy");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "assembly.pdf", folder: "Docs", role: "SUPPORTING", importedFrom: "Docs/assembly.pdf" },
      { filename: "hinge.f3d", folder: null, role: "SUPPORTING", importedFrom: "CAD/parts/hinge.f3d" },
    ]);
    ctx.stub("untidy");
    await expectSiteFilesRestored(ctx, print.id);
  });

  it("gives back a sliced 3MF it kept from the model's other files", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("sliced");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["holder_PLA.gcode.3mf", "holder_PLA.gcode.3mf"],
    ]);
    ctx.stub("sliced");
    await expectSiteFilesRestored(ctx, print.id);
  });

  it("counts a sliced 3MF as no mesh, so the CAD file beside it is the model's own whatever the limit", async () => {
    await setSiteFilesLimit("off");
    await spec.connect(ctx.userId);
    ctx.stub("slicedonly");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await platesOf(print.id)).toEqual([{ filename: "hinge_PLA.gcode.3mf" }]);
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["hinge.f3d", "CAD/hinge.f3d"],
    ]);
  });

  it("fails the import when a sliced 3MF the model stands on doesn't come, rather than keep its CAD file alone", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("slicedbroken");
    expectStatus(await ctx.importUrl(), 502);
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("stands on the first of two CAD files at one place, which a restore asks for, leaving the other out", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("cadtwice");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["assembly.pdf", "Docs/assembly.pdf"],
      ["hinge.f3d", "CAD/hinge.f3d"],
    ]);
    expect(res.body.skipped_files).toMatchObject([{ name: "CAD/hinge.f3d", reason: "same-name" }]);
    expect(linksAsked(stub)).toEqual([
      [{ fileType: "stl", ids: ["7449062"] }],
      [{ fileType: "other", ids: [GUIDE.id] }],
    ]);
  });

  it("repairs a plate into the folder the import kept it in, a CAD file's beside it", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("apart");
    expectStatus(await ctx.importUrl(), 200);
    const repair = await downloadSourcedModelFiles(ctx.userId, MODEL_ID, PROVIDERS.printables.sourcedImport!);
    try {
      expect(repair.inputs.map((input) => [input.filename, input.folder])).toEqual([["hinge_PLA.gcode", "GCODE"]]);
    } finally {
      for (const input of repair.inputs) await fs.rm(input.tempFilePath!, { force: true });
    }
  });

  /** Starts the library's `action` run, and answers how it went once it's done. */
  async function runRepair(action: string) {
    expectStatus(await ctx.post("/api/prints/repair", { action }), 200);
    await modelRepairRunSettled(ctx.userId);
    return currentModelRepairRun(ctx.userId)!;
  }

  const stored = (row: { storagePath: string }) =>
    fs.access(path.join(STORAGE, row.storagePath)).then(
      () => true,
      () => false,
    );

  it("restores the library's missing site files in one run, asking for those alone", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const kept = await prisma.printFile.findMany({ where: { printId: print.id, importedFrom: { not: null } } });
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    const stub = ctx.stub("files");
    const run = await runRepair("restore");
    expect([run.total, run.repaired, run.files, run.left, run.failed]).toEqual([1, 1, 3, 0, 0]);
    for (const row of kept) expect(await stored(row)).toBe(true);
    expect(linksAsked(stub)).toEqual([
      [
        { fileType: "stl", ids: ["7449062"] },
        { fileType: "gcode", ids: [FILE_ID] },
        { fileType: "other", ids: [GUIDE.id] },
      ],
    ]);
  });

  it("counts what a restore left out, and what it stored, when storing a later file fails", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const kept = await prisma.printFile.findMany({ where: { printId: print.id, importedFrom: { not: null } } });
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    ctx.stub("guidebroken");
    // The first file is stored; storing the second fails.
    const refill = printFileModule.refillFileRowIn;
    let stores = 0;
    const spy = vi.spyOn(printFileModule, "refillFileRowIn").mockImplementation(async (...args) => {
      if (++stores === 2) throw new Error("The disk is full");
      return refill(...args);
    });
    try {
      const run = await runRepair("restore");
      expect([run.total, run.files, run.left, run.failed]).toEqual([1, 1, 1, 1]);
    } finally {
      spy.mockRestore();
    }
  });

  it("repairs a model of only a CAD file by restoring it from the site, whatever the limit", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const cad = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "hinge.f3d" } });
    await fs.rm(path.join(STORAGE, cad.storagePath));
    await setSiteFilesLimit("off");
    ctx.stub("cad");
    const run = await runRepair("reimport");
    expect([run.total, run.repaired, run.failed]).toEqual([1, 1, 0]);
    expect(await stored(await prisma.printFile.findUniqueOrThrow({ where: { id: cad.id } }))).toBe(true);
  });

  it("stops a restore of the library's site files once the site turns one away for coming too often", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const kept = await prisma.printFile.findMany({ where: { printId: print.id, importedFrom: { not: null } } });
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    ctx.stub("throttled");
    const run = await runRepair("restore");
    expect([run.total, run.done, run.files, run.stopReason]).toEqual([1, 1, 0, "rateLimited"]);
  });

  it("stops a restore of the library's site files once the site turns the sign-in down", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const kept = await prisma.printFile.findMany({ where: { printId: print.id, importedFrom: { not: null } } });
    for (const row of kept) await fs.rm(path.join(STORAGE, row.storagePath));
    ctx.stub("signedout");
    const run = await runRepair("restore");
    expect([run.total, run.done, run.files, run.stopReason]).toEqual([1, 1, 0, "auth"]);
  });

  it("repairs a model of only a CAD file, and stops after it when the site turns its other files away", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const rows = await prisma.printFile.findMany({ where: { printId: print.id } });
    for (const row of rows) await fs.rm(path.join(STORAGE, row.storagePath));
    ctx.stub("guidethrottled");
    const run = await runRepair("reimport");
    expect([run.total, run.repaired, run.failed, run.stopReason]).toEqual([1, 1, 0, "rateLimited"]);
  });

  it("fails the repair of a model of only a CAD file the site doesn't give back, never downloading it again", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const rows = await prisma.printFile.findMany({ where: { printId: print.id } });
    for (const row of rows) await fs.rm(path.join(STORAGE, row.storagePath));
    const stub = ctx.stub("cadbroken");
    const run = await runRepair("reimport");
    // The guide came back, but not what the model stands on.
    expect([run.total, run.repaired, run.failed]).toEqual([1, 0, 1]);
    const guide = rows.find((row) => row.filename === "assembly.pdf")!;
    expect(await stored(guide)).toBe(true);
    expect(linksAsked(stub)).toHaveLength(1);
  });

  it("keeps none with the limit Off, never asking their links", async () => {
    await setSiteFilesLimit("off");
    await spec.connect(ctx.userId);
    const stub = ctx.stub("files");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect(await keptSiteFiles(print.id)).toEqual([]);
    expect(
      res.body.skipped_files.map((file: { name: string; reason: string }) => [file.name, file.reason]).toSorted(),
    ).toEqual([
      ["Docs/assembly.pdf", "off"],
      ["hose-holder.f3d", "off"],
      ["hose-holder_PLA.gcode", "off"],
    ]);
    expect(linksAsked(stub)).toEqual([[{ fileType: "stl", ids: [FILE_ID] }]]);
  });
});
