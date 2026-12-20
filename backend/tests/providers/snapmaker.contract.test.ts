import { describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/db";
import { getSnapmakerConnection, setUserSnapmakerToken } from "../../src/providers/snapmaker/session";
import {
  describeProfileExtras,
  describeProviderContract,
  expectSiteFilesRestored,
  keptSiteFiles,
  type ProviderContractSpec,
} from "./contract";
import {
  binary,
  expectStatus,
  json,
  loadFixture,
  SITE_EXTRAS,
  SITE_EXTRAS_KEPT,
  threeMf,
  stl,
  zip,
  type FetchHandler,
} from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Snapmaker Space on the contract harness (its own end-to-end tests stay in snapmakerImport.test.ts, which also pins
// profile naming and covers). The API answers `{code, msg, data}` with its own codes: 200 ok, 712001 not found,
// 110002 a sign-in it turns down. Answers are the recorded shapes in fixtures/providers/snapmaker.

const API = "https://api-models.snapmaker.com/api";
const MODEL_ID = "9990033";
const MODEL_URL = `https://space.snapmaker.com/en/model/${MODEL_ID}-test-princess`;
const LIKES_URL = "https://space.snapmaker.com/en/creator/183998?tab=interactions&list=likes";

function token() {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    token: `${part({ alg: "RS256" })}.${part({ exp, userId: 183998 })}.sig`,
    expiresAt: new Date(exp * 1000),
    userId: "183998",
  };
}

const DOCS = "https://cdn-model.snapmaker.com/snapmaker/model-doc/20261130/183998";

/** The model's details: "documents" adds two its designer added, "bare-extras" takes its profiles away. */
function detailFor(scenario: string): Record<string, unknown> {
  const detail = loadFixture("snapmaker", "model-detail");
  if (scenario === "documents") {
    detail.data.documents = [
      { name: "Assembly guide.pdf", url: `${DOCS}/e237c60c3dabd1eb.pdf` },
      { name: "step 2.png", url: `${DOCS}/a2f122bcd921f5ac.png` },
    ];
  }
  if (scenario === "bare-extras") detail.data.printProfiles = [];
  return detail;
}

/** Its downloads: "profile-extras" signs profile 502's as a zip of its 3MF and SITE_EXTRAS, "bare-extras" the model's
 *  own file as a zip of it and them. */
function downloadsFor(scenario: string): Record<string, unknown> {
  const downloads = loadFixture("snapmaker", "model-download");
  if (scenario === "profile-extras") {
    const [, remix] = downloads.data.printProfiles;
    remix.fileName = "502.zip";
    remix.downloadUrl = remix.downloadUrl.replace("remix.3mf", "remix.zip");
  }
  if (scenario === "bare-extras") {
    const [own] = downloads.data.modelFiles;
    own.fileName = "princess.zip";
    own.downloadUrl = own.downloadUrl.replace("princess.stl", "princess.zip");
  }
  return downloads;
}

function handlerFor(scenario: string): FetchHandler {
  return async ({ url }) => {
    const full = `${url.origin}${url.pathname}`;
    if (full === `${API}/model/detail/${MODEL_ID}`) {
      return json(scenario === "missing" ? loadFixture("snapmaker", "model-missing") : detailFor(scenario));
    }
    if (full === `${API}/model/download/${MODEL_ID}`) {
      return json(scenario === "rejected" ? loadFixture("snapmaker", "unauthorized") : downloadsFor(scenario));
    }
    if (url.hostname === "cdn-model.snapmaker.com" && url.pathname.includes("/model-doc/")) {
      return url.pathname.endsWith(".pdf")
        ? binary(Buffer.from("%PDF-1.4\n% assembly guide\n"), "application/pdf")
        : binary(Buffer.from("not quite a png, step 2"), "image/png");
    }
    if (url.hostname === "models.snapmaker.com" && url.pathname.endsWith(".zip")) {
      const own = url.pathname.endsWith("princess.zip")
        ? { "princess.stl": stl("princess") }
        : { "502.3mf": await threeMf(url.pathname) };
      return binary(await zip(`snapmaker:${url.pathname}`, { ...own, ...SITE_EXTRAS }));
    }
    if (full === `${API}/model/like/my`) return json(loadFixture("snapmaker", "likes"));
    if (url.hostname === "models.snapmaker.com") {
      // Snapmaker serves files as text/html whatever they are.
      return url.pathname.endsWith(".stl")
        ? binary(stl("princess"), "text/html")
        : binary(await threeMf(url.pathname), "text/html");
    }
    return undefined;
  };
}

const spec: ProviderContractSpec = {
  id: "snapmaker",
  name: "Snapmaker Space",
  modelUrl: MODEL_URL,
  expected: {
    externalId: MODEL_ID,
    title: "Test Princess",
    notesIncludes: "A **princess**.",
    author: "Test Designer",
    tags: ["Princess"],
    category: { name: "Creatures", parent: "Miniatures" },
    galleryImages: 2,
    // The designer's profile, the one a plain link brings.
    plateInstanceIds: ["501"],
    plateFilenames: ["501.3mf"],
  },
  connect: async (userId) => {
    await setUserSnapmakerToken(userId, token());
  },
  disconnect: async (userId) => {
    await setUserSnapmakerToken(userId, null);
  },
  createHandler: handlerFor,
  credentials: {
    sessionCode: "snapmaker_session",
    connection: getSnapmakerConnection,
  },
  reimport: {
    profile: {
      url: `${MODEL_URL}#profileId-502`,
      plateInstanceIds: ["501", "502"],
    },
  },
  list: {
    endpoint: "/api/import/snapmaker-list/entries",
    url: LIKES_URL,
    title: "Snapmaker Space likes",
    importedId: MODEL_ID,
    freshId: "9990034",
  },
  // The user's own lists are never gone: a missing one is an empty one.
  listing: {
    sync: { externalId: "likes-183998", sourceUrl: LIKES_URL },
    ids: [MODEL_ID, "9990034"],
    needsSignIn: true,
    neverGone: true,
  },
};

const ctx = describeProviderContract(spec);

describeProfileExtras(ctx);

describe("Snapmaker Space specifics", () => {
  it("keeps the documents its designer added, whichever way it's imported, and gives them back", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("documents");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "Assembly guide.pdf", folder: null, role: "SUPPORTING", importedFrom: "Assembly guide.pdf" },
      { filename: "step 2.png", folder: null, role: "SUPPORTING", importedFrom: "step 2.png" },
    ]);
    expect(res.body.skipped_files).toEqual([]);
    await expectSiteFilesRestored(ctx, print.id);
  });

  it("keeps what a model without profiles zips beside its files, and gives it back", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("bare-extras");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    const plates = await prisma.plate.findMany({ where: { printId: print.id } });
    expect(plates.map((plate) => [plate.filename, plate.sourceInstanceId])).toEqual([["princess.stl", null]]);
    expect(await keptSiteFiles(print.id)).toEqual(SITE_EXTRAS_KEPT);
    await expectSiteFilesRestored(ctx, print.id);
  });
});
