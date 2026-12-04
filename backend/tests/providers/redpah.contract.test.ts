import { describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/db";
import { fetchRedpahPopular, redpahMetaFromDetail } from "../../src/providers/redpah/api";
import { getRedpahConnection, normalizeRedpahToken, setUserRedpahSession } from "../../src/providers/redpah/session";
import { describeProviderContract, type ProviderContractSpec } from "./contract";
import { assertThat, binary, expectStatus, json, loadFixture, stl, type FetchHandler } from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Redpah end to end: a model's details and a free model's files need no sign-in; the user's likes, and a paid model's
// files once bought, need their Sanctum token as a Bearer token, which a 401 turns down. Answers are the recorded
// shapes in fixtures/providers/redpah.

const TOKEN = "123|abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN01234567";
const API = "/api/";
const MODEL_URL = "https://redpah.com/product/4259/schuko-eu-mains-plug-relay-2x-nc-no";
const PAID_URL = "https://redpah.com/product/11002/auckland-castle";
const LIKES_URL = "https://redpah.com/account/favorites";

const trending = () => loadFixture("redpah", "trending");
/** The recorded like, and two more models in the shape the site lists them, as a longer list of likes. */
function likes(): Record<string, any> {
  const page = loadFixture("redpah", "likes");
  const more = trending()
    .data.filter((model: { id: number }) => model.id !== 4259)
    .slice(0, 2);
  page.data.push(...more);
  page.meta.total = page.data.length;
  page.meta.to = page.data.length;
  return page;
}
const LIKED = likes().data.map((model: { id: number }) => String(model.id));

type Overrides = { paid?: Record<string, unknown>; free?: Record<string, unknown> };

/** Redpah's API as recorded, the free model's details and the paid one's with `overrides` applied. */
function handlerFor(scenario: string, overrides: Overrides = {}): FetchHandler {
  return async ({ url, headers }) => {
    if (url.hostname === "s3.amazonaws.com" && url.pathname.startsWith("/redpah/products/")) {
      return binary(stl(url.pathname.split("/").pop()!));
    }
    if (url.hostname !== "api.redpah.com" || !url.pathname.startsWith(API)) return undefined;
    const signedIn = headers.authorization === `Bearer ${TOKEN}`;
    if (headers.authorization && !signedIn) throw new Error(`Unexpected Authorization ${headers.authorization}`);
    if (signedIn && scenario === "rejected") return json(loadFixture("redpah", "unauthenticated"), 401);
    const path = url.pathname.slice(API.length);
    if (path === "me/favorites") {
      assertThat(signedIn, "the likes are read with the user's token");
      if (Number(url.searchParams.get("page") ?? 1) > 1) {
        return json({ ...likes(), data: [], meta: { ...likes().meta, current_page: 2, from: null, to: null } });
      }
      return json(likes());
    }
    if (path === "products") {
      // Each page its own models, as the site's are.
      const page = Number(url.searchParams.get("page") ?? 1);
      const listed = trending();
      for (const model of listed.data) model.id += (page - 1) * 100000;
      return json({ ...listed, meta: { ...listed.meta, current_page: page } });
    }
    const product = path.match(/^product\/(\d+)$/)?.[1];
    if (product) {
      if (scenario === "missing" || !["4259", "11002"].includes(product)) {
        return json(loadFixture("redpah", "missing"), 404);
      }
      const detail = loadFixture("redpah", product === "4259" ? "product-free" : "product-paid");
      Object.assign(detail.data, product === "4259" ? overrides.free : overrides.paid);
      return json(detail);
    }
    const file = path.match(/^product\/(\d+)\/files\/(\d+)\/download$/);
    if (file) {
      const bought = overrides.paid?.purchased === true && signedIn;
      if (file[1] === "11002" && !bought) return json(loadFixture("redpah", "download-refused"), 403);
      const answer = loadFixture("redpah", "download");
      answer.download_url = answer.download_url.replace(/products\/[^.?]+\.stl/, `products/file-${file[2]}.stl`);
      return json(answer);
    }
    return undefined;
  };
}

const spec: ProviderContractSpec = {
  id: "redpah",
  name: "Redpah",
  modelUrl: MODEL_URL,
  expected: {
    externalId: "4259",
    title: "EU Schuko/Fr 230V Mains Plug Relay 2x NC/NO",
    notesIncludes: "Mains Plug with 2 Independent Auxiliary Contacts",
    author: "stv-is-it",
    tags: [],
    category: { name: "Tools", parent: null },
    galleryImages: 10,
    plateInstanceIds: [null, null, null],
    plateFilenames: ["EU-OICx2-v2_CILINDRO.stl", "EU-OICx2-v2_PRINCIPALE.stl", "EU-OICx2-v2_SPINA-Eletta.stl"],
  },
  connect: async (userId) => {
    await setUserRedpahSession(userId, TOKEN);
  },
  disconnect: async (userId) => {
    await setUserRedpahSession(userId, null);
  },
  createHandler: (scenario) => handlerFor(scenario),
  reimport: {},
  list: {
    endpoint: "/api/import/redpah/list/entries",
    url: LIKES_URL,
    title: "Redpah likes",
    importedId: LIKED[0],
    freshId: LIKED[1],
  },
  // The likes are the user's own, read with their sign-in, and never gone.
  listing: { sync: { externalId: "likes", sourceUrl: LIKES_URL }, ids: LIKED, needsSignIn: true, neverGone: true },
  skip: {
    missingCredentials:
      "Redpah's free models and their files import without a sign-in; only likes and bought ones need one",
    rejectedCredentials: "Redpah's free models import without a sign-in, so a turned-down one doesn't stop them",
  },
};

const ctx = describeProviderContract(spec);

const s3Calls = (calls: { url: URL }[]) => calls.filter((call) => call.url.hostname === "s3.amazonaws.com");

describe("Redpah specifics", () => {
  it("answers a model Redpah doesn't have with 404", async () => {
    ctx.stub("missing");
    expect((await ctx.importUrl("https://redpah.com/product/99999999")).status).toBe(404);
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("asks for the sign-in for a paid model, naming its price, and downloads nothing", async () => {
    await spec.disconnect(ctx.userId);
    const stub = ctx.stub();
    const res = await ctx.importUrl(PAID_URL);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("redpah_session");
    expect(res.body.detail).toContain("$5.00");
    expect(stub.calls.some((call) => call.url.pathname.includes("/download"))).toBe(false);
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("refuses a paid model the signed-in user hasn't bought", async () => {
    await spec.connect(ctx.userId);
    ctx.stub();
    const res = await ctx.importUrl(PAID_URL);
    expect(res.status).toBe(403);
    expect(res.body.detail).toContain("haven't bought");
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("imports a paid model the user bought, its file asked for with their token", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.install(handlerFor("ok", { paid: { purchased: true } }));
    expectStatus(await ctx.importUrl(PAID_URL), 200);
    const [print] = await ctx.prints();
    expect(print.sourceExternalId).toBe("11002");
    const download = stub.calls.find((call) => call.url.pathname.endsWith("/download"));
    expect(download?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const plates = await prisma.plate.findMany({ where: { printId: print.id } });
    expect(plates.map((plate) => plate.filename)).toEqual(["Auckland Castle.stl"]);
  });

  it("imports a free model when Redpah turns the stored sign-in down, and remembers that it did", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("rejected");
    expectStatus(await ctx.importUrl(), 200);
    expect(await ctx.prints()).toHaveLength(1);
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");
    // Once turned down, the token isn't sent again.
    expect(stub.calls.filter((call) => call.headers.authorization).length).toBe(1);
    expect(s3Calls(stub.calls).length).toBeGreaterThan(0);
  });

  it("leaves out files no plate takes, such as a seller's PDF and notes", async () => {
    const detail = loadFixture("redpah", "product-free").data;
    const files = [
      ...detail.files,
      { id: 9001, original_filename: "Instructions.pdf", ext: "pdf", filesize: 100 },
      { id: 9002, original_filename: "readme.txt", ext: "txt", filesize: 10 },
    ];
    const stub = ctx.install(handlerFor("ok", { free: { files } }));
    expectStatus(await ctx.importUrl(), 200);
    const asked = stub.calls.filter((call) => call.url.pathname.endsWith("/download")).map((call) => call.url.pathname);
    expect(asked.some((path) => path.includes("/9001/") || path.includes("/9002/"))).toBe(false);
    expect(asked).toHaveLength(3);
  });

  it("asks for a sign-in to list the likes, and remembers one Redpah turns down", async () => {
    await spec.disconnect(ctx.userId);
    ctx.stub("list");
    const signedOut = await ctx.post(spec.list!.endpoint, { url: LIKES_URL });
    expect(signedOut.status).toBe(400);
    expect(signedOut.body.code).toBe("redpah_session");

    await spec.connect(ctx.userId);
    ctx.stub("rejected");
    const rejected = await ctx.post(spec.list!.endpoint, { url: LIKES_URL });
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe("redpah_session");
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");
  });
});

describe("Redpah's details", () => {
  it("reads a model's author, licence, category and pictures", () => {
    const resolved = redpahMetaFromDetail(loadFixture("redpah", "product-free").data)!;
    expect(resolved.meta.author).toMatchObject({
      externalId: "12187",
      name: "stv-is-it",
      handle: "stv-is-it",
      links: ["https://redpah.com/profile/12187/stv-is-it", "http://stv.is.it"],
    });
    expect(resolved.meta.author?.bio).toContain("3D maker for passion.");
    expect(resolved.meta.license).toEqual({ id: "CC-BY-NC-ND-4.0", raw: "7" });
    expect(resolved.meta.siteCategoryIds).toEqual([4]);
    expect(resolved.galleryImages).toHaveLength(10);
    expect(resolved.meta.previewImageUrl).toBe(resolved.galleryImages[0].url);
    expect(resolved.price).toBe(0);
  });

  it("decodes a name the site sends HTML-escaped", () => {
    const detail = { ...loadFixture("redpah", "product-free").data, name: "1/4&quot; bolt terminal block" };
    expect(redpahMetaFromDetail(detail)!.meta.title).toBe('1/4" bolt terminal block');
  });

  it("lists its free models most often taken first, reading a second page for more than one holds", async () => {
    const stub = ctx.stub();
    const models = await fetchRedpahPopular(20);
    expect(models).toHaveLength(20);
    expect(models[0]).toMatchObject({
      id: "2366",
      url: expect.stringMatching(/^https:\/\/redpah\.com\/product\/2366\//),
    });
    expect(models.every((model) => model.paid === false)).toBe(true);
    const pages = stub.calls.filter((call) => call.url.pathname === "/api/products");
    expect(pages.map((call) => call.url.searchParams.get("page"))).toEqual(["1", "2"]);
    expect(pages.every((call) => call.url.searchParams.get("price") === "free")).toBe(true);
  });
});

describe("Redpah sign-in", () => {
  it("reads the token however it's pasted", () => {
    expect(normalizeRedpahToken(TOKEN)).toBe(TOKEN);
    expect(normalizeRedpahToken(`"${TOKEN}"`)).toBe(TOKEN);
    expect(normalizeRedpahToken(`redpah_auth_token\t${TOKEN}`)).toBe(TOKEN);
    expect(normalizeRedpahToken(`Authorization: Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(normalizeRedpahToken("not a sign-in")).toBeNull();
    expect(normalizeRedpahToken("")).toBeNull();
  });
});
