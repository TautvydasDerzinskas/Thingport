import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { REDPAH_LIKES_MAX_PAGES, fetchRedpahPopular, redpahMetaFromDetail } from "../../src/providers/redpah/api";
import {
  getRedpahAccountName,
  getRedpahConnection,
  getUserRedpahAuth,
  markRedpahSessionRejected,
  normalizeRedpahToken,
  setUserRedpahSession,
} from "../../src/providers/redpah/session";
import { redpahSync } from "../../src/providers/redpah/sync";
import type { SyncedList } from "../../src/providers/types";
import { lookupProviderCollection } from "../../src/services/providerCollectionsService";
import { setSiteFilesLimit } from "../../src/services/settingsService";
import {
  describeProviderContract,
  expectSiteFilesRestored,
  keptSiteFiles,
  type ProviderContractSpec,
} from "./contract";
import { assertThat, binary, expectStatus, json, loadFixture, stl, zip, type FetchHandler } from "./support";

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
// Another, as Grab sends after the user signs in again; made up too.
const OTHER_TOKEN = "456|ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrq98765";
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

/** `refuseFiles`: every file download is refused, as for a model Redpah won't hand over even to its buyer. */
type Overrides = { paid?: Record<string, unknown>; free?: Record<string, unknown>; refuseFiles?: boolean };

/** Redpah's API as recorded, the free model's details and the paid one's with `overrides` applied. Scenario
 *  "rejected-files" turns the token down at the file downloads only; "endless-likes" lists a new like on every page;
 *  "repeating-likes" gives the first page again for the second of three. */
function handlerFor(scenario: string, overrides: Overrides = {}): FetchHandler {
  return async ({ url, headers }) => {
    if (url.hostname === "s3.amazonaws.com" && url.pathname.startsWith("/redpah/products/")) {
      // File 9003, where a test lists one, is a zip.
      if (url.pathname.endsWith("/file-9003.stl")) {
        return binary(await zip("redpah-parts", { "inner part.stl": stl("inner part") }));
      }
      return binary(stl(url.pathname.split("/").pop()!));
    }
    if (url.hostname !== "api.redpah.com" || !url.pathname.startsWith(API)) return undefined;
    const signedIn = headers.authorization === `Bearer ${TOKEN}`;
    if (headers.authorization && !signedIn) throw new Error(`Unexpected Authorization ${headers.authorization}`);
    if (signedIn && scenario === "rejected") return json(loadFixture("redpah", "unauthenticated"), 401);
    const path = url.pathname.slice(API.length);
    if (signedIn && scenario === "rejected-files" && path.endsWith("/download")) {
      return json(loadFixture("redpah", "unauthenticated"), 401);
    }
    if (path === "me/favorites") {
      assertThat(signedIn, "the likes are read with the user's token");
      if (scenario === "endless-likes") {
        const page = Number(url.searchParams.get("page") ?? 1);
        const listed = likes();
        const [like] = listed.data;
        like.id = 500000 + page;
        return json({ ...listed, data: [like], meta: { ...listed.meta, current_page: page, last_page: 9999 } });
      }
      if (scenario === "repeating-likes") {
        const listed = likes();
        return json({ ...listed, meta: { ...listed.meta, last_page: 3 } });
      }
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
      if (overrides.refuseFiles || (file[1] === "11002" && !bought))
        return json(loadFixture("redpah", "download-refused"), 403);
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

describe("its other files", () => {
  afterEach(async () => {
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  const OTHERS = [
    { id: 9001, original_filename: "Instructions.pdf", ext: "pdf", filesize: 100 },
    { id: 9002, original_filename: "readme.txt", ext: "txt", filesize: 10 },
  ];
  const withOthers = () => [...loadFixture("redpah", "product-free").data.files, ...OTHERS];
  // The files whose links were asked for, by id.
  const linksAsked = (stub: { calls: { url: URL }[] }) =>
    stub.calls.flatMap((call) => call.url.pathname.match(/\/files\/(\d+)\/download$/)?.[1] ?? []);

  it("keeps a seller's PDF and notes beside its models, each one's link asked for once it's planned", async () => {
    const stub = ctx.install(handlerFor("ok", { free: { files: withOthers() } }));
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(3);
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "Instructions.pdf", folder: null, role: "SUPPORTING", importedFrom: "Instructions.pdf" },
      { filename: "readme.txt", folder: null, role: "SUPPORTING", importedFrom: "readme.txt" },
    ]);
    expect(linksAsked(stub)).toEqual(["8668", "8669", "8670", "9001", "9002"]);
  });

  it("keeps none with the limit Off, never asking their links", async () => {
    await setSiteFilesLimit("off");
    const stub = ctx.install(handlerFor("ok", { free: { files: withOthers() } }));
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    expect(res.body.skipped_files.map((file: { name: string; reason: string }) => [file.name, file.reason])).toEqual([
      ["Instructions.pdf", "off"],
      ["readme.txt", "off"],
    ]);
    expect(linksAsked(stub)).toEqual(["8668", "8669", "8670"]);
  });

  it("makes a model of only a CAD file a model with no plates, standing on it", async () => {
    const files = [{ id: 9006, original_filename: "plug.f3d", ext: "f3d", filesize: 200 }, OTHERS[0]];
    ctx.install(handlerFor("ok", { free: { files } }));
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(0);
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["Instructions.pdf", "Instructions.pdf"],
      ["plug.f3d", "plug.f3d"],
    ]);
  });

  it("stands on the first of two CAD files of one name, which a restore asks for, leaving the other out", async () => {
    const files = [
      { id: 9006, original_filename: "plug.f3d", ext: "f3d", filesize: 200 },
      { id: 9007, original_filename: "plug.f3d", ext: "f3d", filesize: 300 },
    ];
    const stub = ctx.install(handlerFor("ok", { free: { files } }));
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["plug.f3d", "plug.f3d"],
    ]);
    expect(res.body.skipped_files).toMatchObject([{ name: "plug.f3d", reason: "same-name" }]);
    expect(stub.callsTo("api.redpah.com").filter((call) => call.url.pathname.endsWith("/download"))).toHaveLength(1);
  });

  it("gives lost ones back by asking for those files alone", async () => {
    ctx.install(handlerFor("ok", { free: { files: withOthers() } }));
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const stub = ctx.install(handlerFor("ok", { free: { files: withOthers() } }));
    await expectSiteFilesRestored(ctx, print.id);
    expect(linksAsked(stub)).toEqual(["9001", "9002"]);
  });
});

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

  it("doesn't tell a buyer to buy a model whose files Redpah won't hand over", async () => {
    await spec.connect(ctx.userId);
    ctx.install(handlerFor("ok", { paid: { purchased: true }, refuseFiles: true }));
    const res = await ctx.importUrl(PAID_URL);
    expect(res.status).toBe(403);
    expect(res.body.detail).not.toContain("haven't bought");
    expect(res.body.detail).toContain("won't hand over");
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("goes on without the sign-in when Redpah turns it down at a file's download", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("rejected-files");
    expectStatus(await ctx.importUrl(), 200);
    expect(await ctx.prints()).toHaveLength(1);
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");
    const downloads = stub.calls.filter((call) => call.url.pathname.endsWith("/download"));
    // The first asked with the token, which was turned down; it and the rest again without it.
    expect(downloads.map((call) => Boolean(call.headers.authorization))).toEqual([true, false, false, false]);
  });

  it("unpacks a zip whose name ends in a dot, as Thingport would keep it", async () => {
    const detail = loadFixture("redpah", "product-free").data;
    const files = [...detail.files, { id: 9003, original_filename: "parts.zip.", ext: "zip", filesize: 100 }];
    ctx.install(handlerFor("ok", { free: { files } }));
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const plates = await prisma.plate.findMany({ where: { printId: print.id } });
    expect(plates.map((plate) => plate.filename)).toContain("inner part.stl");
  });

  it("never asks for what a computer left beside the files", async () => {
    const detail = loadFixture("redpah", "product-free").data;
    const files = [
      ...detail.files,
      // What a Mac leaves beside the files it zips or copies.
      { id: 9004, original_filename: "._parts.zip", ext: "zip", filesize: 4 },
      { id: 9005, original_filename: "._EU-OICx2-v2_CILINDRO.stl", ext: "stl", filesize: 4 },
    ];
    const stub = ctx.install(handlerFor("ok", { free: { files } }));
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const asked = stub.calls.filter((call) => call.url.pathname.endsWith("/download")).map((call) => call.url.pathname);
    expect(asked.some((path) => /\/900[45]\//.test(path))).toBe(false);
    expect(asked).toHaveLength(3);
    expect(res.body.skipped_files ?? []).toEqual([]);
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

  it("remembers a sign-in Redpah turns down when the Browse tab or a likes link reads the likes", async () => {
    const { listProviderCollections } = await import("../../src/services/providerCollectionsService");
    await spec.connect(ctx.userId);
    ctx.stub("rejected");
    await expect(listProviderCollections(ctx.userId, "redpah")).rejects.toMatchObject({ status: 400 });
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");

    // Connected again: a new token clears that, where the same one sent again wouldn't.
    await setUserRedpahSession(ctx.userId, OTHER_TOKEN);
    await setUserRedpahSession(ctx.userId, TOKEN);
    expect(await getRedpahConnection(ctx.userId)).toBe("connected");
    await expect(lookupProviderCollection(ctx.userId, LIKES_URL)).rejects.toMatchObject({ status: 400 });
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");
  });

  it("asks for a sign-in to look the likes link up, rather than call the likes gone", async () => {
    await spec.disconnect(ctx.userId);
    ctx.stub();
    await expect(lookupProviderCollection(ctx.userId, LIKES_URL)).rejects.toMatchObject({ status: 409 });
  });

  it("reports likes past the pages it reads as an error, rather than as the whole list", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("endless-likes");
    const sync: SyncedList = { userId: ctx.userId, externalId: "likes", sourceUrl: LIKES_URL };
    await expect(redpahSync.fetchListing(sync)).rejects.toThrow(/Couldn't read all of your Redpah likes/);
    expect(stub.calls.filter((call) => call.url.pathname === "/api/me/favorites")).toHaveLength(REDPAH_LIKES_MAX_PAGES);
  });

  it("holds the likes' sync once their sign-in is turned down, but keeps one saved while they were read", async () => {
    const { syncCollection } = await import("../../src/services/collectionSyncRunner");
    const { findOrCreateCollectionByName } = await import("../../src/services/collectionService");
    await spec.connect(ctx.userId);
    const rejecting = handlerFor("rejected");
    ctx.install(async (call) => {
      // Grab sends a new sign-in while the likes are being read with the old one.
      if (call.url.pathname === "/api/me/favorites") await setUserRedpahSession(ctx.userId, OTHER_TOKEN);
      return rejecting(call);
    });
    const collection = await findOrCreateCollectionByName(ctx.userId, "Redpah likes, held");
    const sync = await prisma.collectionSync.create({
      data: {
        userId: ctx.userId,
        collectionId: collection.id,
        provider: "redpah",
        externalId: "likes",
        sourceUrl: LIKES_URL,
      },
    });
    try {
      expect(await syncCollection(sync.id)).toBe("disconnected");
      const held = await prisma.collectionSync.findUniqueOrThrow({ where: { id: sync.id } });
      expect(held.lastError).toBe("Redpah sign-in ran out");
      expect(await getRedpahConnection(ctx.userId)).toBe("connected");
      expect(await getUserRedpahAuth(ctx.userId)).toEqual({ token: OTHER_TOKEN });

      // With no newer one, the token the read used is the one marked.
      await spec.connect(ctx.userId);
      ctx.stub("rejected");
      const listed: SyncedList = { userId: ctx.userId, externalId: "likes", sourceUrl: LIKES_URL };
      await expect(redpahSync.fetchListing(listed)).rejects.toThrow("Redpah sign-in ran out");
      expect(await getRedpahConnection(ctx.userId)).toBe("expired");
    } finally {
      await prisma.collectionSync.delete({ where: { id: sync.id } }).catch(() => undefined);
      await prisma.collection.delete({ where: { id: collection.id } }).catch(() => undefined);
    }
  });

  it("reports a page that adds nothing before the last as an error too, rather than as the end of the list", async () => {
    await spec.connect(ctx.userId);
    const stub = ctx.stub("repeating-likes");
    const sync: SyncedList = { userId: ctx.userId, externalId: "likes", sourceUrl: LIKES_URL };
    await expect(redpahSync.fetchListing(sync)).rejects.toThrow(/Couldn't read all of your Redpah likes/);
    expect(stub.calls.filter((call) => call.url.pathname === "/api/me/favorites")).toHaveLength(2);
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
  const OTHER = OTHER_TOKEN;

  it("keeps a turned-down token turned down when it's sent again, and not a new one or a checked one", async () => {
    await setUserRedpahSession(ctx.userId, TOKEN);
    await markRedpahSessionRejected(ctx.userId, { token: TOKEN });
    await setUserRedpahSession(ctx.userId, TOKEN);
    expect(await getRedpahConnection(ctx.userId)).toBe("expired");
    await setUserRedpahSession(ctx.userId, TOKEN, { id: "7", name: "maker" });
    expect(await getRedpahConnection(ctx.userId)).toBe("connected");
    await markRedpahSessionRejected(ctx.userId, { token: TOKEN });
    await setUserRedpahSession(ctx.userId, OTHER);
    expect(await getRedpahConnection(ctx.userId)).toBe("connected");
  });

  it("forgets the sign-in Grab saw signed out, but not one pasted in Thingport since", async () => {
    const app = createApp();
    const res = await request(app)
      .post("/api/register")
      .send({
        displayName: "Grab sign-out",
        email: `redpah-signout-${Date.now()}@example.com`,
        password: "password123",
      });
    const userId: string = res.body.user.id;
    const patch = (body: Record<string, unknown>) =>
      request(app)
        .patch("/api/providers/redpah/connection")
        .set({ Authorization: `Bearer ${res.body.token}` })
        .send(body);
    try {
      await setUserRedpahSession(userId, TOKEN);
      expect((await patch({ token: null, signed_out_of: TOKEN })).body).toEqual({ configured: false });
      expect(await getRedpahConnection(userId)).toBe("disconnected");

      await setUserRedpahSession(userId, OTHER);
      expect((await patch({ token: null, signed_out_of: TOKEN })).body).toEqual({ configured: true });
      expect(await getUserRedpahAuth(userId)).toEqual({ token: OTHER });

      // Disconnecting in Thingport clears whatever is there.
      expect((await patch({ token: null })).body).toEqual({ configured: false });
    } finally {
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    }
  });

  it("works a save out again when another lands between its read and its write", async () => {
    await setUserRedpahSession(ctx.userId, TOKEN, { id: "7", name: "maker" });
    // Apart from the next write's timestamp, which is what tells them apart.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const findUnique = prisma.providerConnection.findUnique.bind(prisma.providerConnection);
    let landed = false;
    // Grab saves another account's sign-in just after a stale resend of the old token has read the connection.
    const spy = vi.spyOn(prisma.providerConnection, "findUnique").mockImplementation((async (args: never) => {
      const row = await findUnique(args);
      if (!landed) {
        landed = true;
        await setUserRedpahSession(ctx.userId, OTHER, { id: "8", name: "other" });
      }
      return row;
    }) as never);
    try {
      await setUserRedpahSession(ctx.userId, TOKEN);
    } finally {
      spy.mockRestore();
    }
    // Worked out against the newer sign-in, the resend is a new token: whose it is isn't known, and isn't "other".
    expect(await getUserRedpahAuth(ctx.userId)).toEqual({ token: TOKEN });
    expect(await getRedpahAccountName(ctx.userId)).toBeNull();
  });

  it("forgets whose sign-in it was for a new unchecked token, and names no one once disconnected", async () => {
    await setUserRedpahSession(ctx.userId, TOKEN, { id: "7", name: "maker" });
    await setUserRedpahSession(ctx.userId, TOKEN);
    expect(await getRedpahAccountName(ctx.userId)).toBe("maker");
    await setUserRedpahSession(ctx.userId, OTHER);
    expect(await getRedpahAccountName(ctx.userId)).toBeNull();
    await setUserRedpahSession(ctx.userId, TOKEN, { id: "7", name: "maker" });
    await setUserRedpahSession(ctx.userId, null);
    expect(await getRedpahAccountName(ctx.userId)).toBeNull();
  });

  it("reads the token however it's pasted", () => {
    expect(normalizeRedpahToken(TOKEN)).toBe(TOKEN);
    expect(normalizeRedpahToken(`"${TOKEN}"`)).toBe(TOKEN);
    expect(normalizeRedpahToken(`redpah_auth_token\t${TOKEN}`)).toBe(TOKEN);
    expect(normalizeRedpahToken(`Authorization: Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(normalizeRedpahToken("not a sign-in")).toBeNull();
    expect(normalizeRedpahToken("")).toBeNull();
  });
});
