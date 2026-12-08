import { describe, expect, it, vi } from "vitest";
import { readConnection, writeConnection } from "../../src/providers/connections";
import { thingiverseAccountConnection } from "../../src/providers/thingiverse/account";
import { thingiverseConnection } from "../../src/providers/thingiverse/connection";
import { setThingiverseAccessToken } from "../../src/providers/thingiverse/token";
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
      // Pictures fall through to the stub's own PNG; the PDF isn't a model file, so it's never asked for.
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
        return scenario === "missing" ? json({ error: "not found" }, 404) : json(loadFixture("thingiverse", "thing"));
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
    // A plate per model file; the PDF isn't one.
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
});
