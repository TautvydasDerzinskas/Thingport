import { describe, expect, it, vi } from "vitest";
import { prisma } from "../../src/db";
import {
  getCults3dConnection,
  setUserCults3dBrowser,
  setUserCults3dCredentials,
} from "../../src/providers/cults3d/session";
import {
  describeProviderContract,
  expectSiteFilesRestored,
  keptSiteFiles,
  type ProviderContractSpec,
} from "./contract";
import {
  binary,
  cloudflareChallenge,
  html,
  json,
  loadFixture,
  loadFixtureHtml,
  redirect,
  SITE_EXTRAS,
  SITE_EXTRAS_KEPT,
  stl,
  text,
  zip,
  type FetchHandler,
  expectStatus,
} from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// Cults3D end to end, two doors. Its GraphQL API (the user's nickname and API key, 401 when it turns them down) reads the
// model, the orders and likes; the files come from the site's own pages with the browser's sign-in and Cloudflare
// clearance: a free model not yet in the user's orders is ordered first, a paid one is refused, and the order's download
// page redirects to a signed link to its files. Answers are the recorded shapes in fixtures/providers/cults3d.

const SLUG = "ghostship-benchy";
const MODEL_URL = `https://cults3d.com/en/3d-model/art/${SLUG}`;
const NICK = "Maker";
const CREDENTIALS = { nick: NICK, apiKey: "secret" };
const BROWSER = {
  session: "a823b7a79d7156fe6eef032de8827999",
  clearance: "wmNqDF.jZwItqtSCGKAz749QYyvhuCD0stC6MC-1792449123-1.2.1.1-_Sef40o9",
  userAgent: "Mozilla/5.0 X",
};
const SIGNED_ZIP = `https://download.cults3d.com/uploads/creation_zip/file/263230/${SLUG}.zip?Expires=1&Signature=s&Key-Pair-Id=k`;
// A bought model's download went to the designer's own upload instead, on a host of its own.
const SIGNED_UPLOAD = `https://downloader.cults3d.com/uploaders/15745893/blueprint-file/c1/${SLUG}-paid.zip?Expires=1&Signature=s&Key-Pair-Id=k`;

/** Scenarios beyond the contract's "ok" (a free model, ordered on the way), "rejected" and "list":
 *  - "owned": the model is in the user's orders already, so nothing is ordered;
 *  - "paid", "paid-owned": a paid model, not bought / bought;
 *  - "session-ended": the site sends the order or download pages to its sign-in;
 *  - "challenge": Cloudflare challenges the site's pages;
 *  - "order-missing": the free order is taken, and still not in the orders;
 *  - "no-form": the model's page has no Download form;
 *  - "file-blocked": the signed link answers 429;
 *  - "nested-zip": the archive's only entry is the designer's own zip, which holds the model files;
 *  - "nested-zip-broken": and beside it an entry named like a zip that isn't one;
 *  - "nested-zip-extras": and beside it what the site's zip holds besides the design (SITE_EXTRAS);
 *  - "extras": the model's files with SITE_EXTRAS beside them;
 *  - "other-account": the site shows the sign-in as somebody other than the API key's account;
 *  - "missing": no such model. */
/** Each plate's place in its model, folder and name: "H501/Top.stl". */
const placesOf = (plates: { filename: string; folder: string | null }[]) =>
  plates.map((plate) => (plate.folder ? `${plate.folder}/${plate.filename}` : plate.filename)).toSorted();

function handlerFor(scenario: string): FetchHandler {
  let ordered = scenario === "owned" || scenario === "paid-owned";
  const siteCalls: string[] = [];
  return async ({ url, method, body, headers }) => {
    if (url.hostname === "download.cults3d.com") {
      if (scenario === "file-blocked") return new Response("slow down", { status: 429 });
      // What the site builds around an archive the designer uploaded: a zip whose only entry is their own zip.
      if (scenario === "nested-zip" || scenario === "nested-zip-broken" || scenario === "nested-zip-extras") {
        const inner = await zip("cults3d-inner", {
          "H501/Top.stl": stl("h501-top"),
          "H501/base.stl": stl("h501-base"),
          "H502/Top.stl": stl("h502-top"),
        });
        if (scenario === "nested-zip-broken") {
          return binary(
            await zip("cults3d-nested-broken", {
              [`3rdesignworks/${SLUG}/${SLUG}-v1.1.zip`]: inner,
              [`3rdesignworks/${SLUG}/${SLUG}-cut-short.zip`]: Buffer.from("PK\u0003\u0004 and nothing else"),
            }),
          );
        }
        if (scenario === "nested-zip-extras") {
          const beside = Object.entries(SITE_EXTRAS).map(([name, bytes]) => [`3rdesignworks/${SLUG}/${name}`, bytes]);
          return binary(
            await zip("cults3d-nested-extras", {
              [`3rdesignworks/${SLUG}/${SLUG}-v1.1.zip`]: inner,
              ...Object.fromEntries(beside),
            }),
          );
        }
        return binary(await zip("cults3d-nested", { [`3rdesignworks/${SLUG}/${SLUG}-v1.1.zip`]: inner }));
      }
      const model = { [`${SLUG}.stl`]: stl("benchy"), [`${SLUG}-base.stl`]: stl("benchy-base") };
      if (scenario === "extras") return binary(await zip("cults3d-extras", { ...model, ...SITE_EXTRAS }));
      return binary(await zip("cults3d-model", model));
    }
    if (url.hostname === "downloader.cults3d.com") {
      return binary(await zip("cults3d-upload", { [`${SLUG}-paid.stl`]: stl("benchy-paid") }));
    }
    if (url.hostname !== "cults3d.com") return undefined;
    if (url.pathname === "/graphql") {
      if (scenario === "rejected") return new Response("HTTP Basic: Access denied.", { status: 401 });
      expect(headers.authorization).toBe(`Basic ${Buffer.from(`${NICK}:secret`).toString("base64")}`);
      const query: string = JSON.parse(body ?? "{}").query;
      if (query.includes("creation(slug")) {
        return json(
          loadFixture(
            "cults3d",
            scenario === "missing"
              ? "creation-missing"
              : scenario === "paid" || scenario === "paid-owned"
                ? "creation-paid"
                : "creation",
          ),
        );
      }
      if (query.includes("ordersBatch")) return json(loadFixture("cults3d", ordered ? "orders-owned" : "orders-empty"));
      if (query.includes("likedCreations")) {
        return json(scenario === "gone" ? { data: { user: null } } : loadFixture("cults3d", "likes"));
      }
      return undefined;
    }
    // The site: every call is the browser's, cookies and User-Agent included.
    siteCalls.push(`${method} ${url.pathname}`);
    expect(headers.cookie).toContain(`_session_id=${BROWSER.session}`);
    expect(headers["user-agent"]).toBe(BROWSER.userAgent);
    if (scenario === "challenge") return cloudflareChallenge();
    // The header's own menu, the one place a signed-in page names the user; read off the orders page.
    if (url.pathname === "/en/orders") {
      return html(`<img alt="${scenario === "other-account" ? "SomeoneElse" : NICK}" class="drop-toggle-avatar">`);
    }
    if (url.pathname === `/en/creations/${SLUG}`) return redirect(`https://cults3d.com/en/3d-model/art/${SLUG}`, 301);
    if (url.pathname === `/en/3d-model/art/${SLUG}`) {
      if (scenario === "session-ended") return redirect("https://cults3d.com/en/log-in-choice");
      return html(loadFixtureHtml("cults3d", scenario === "no-form" ? "model-page-no-form" : "model-page"));
    }
    if (url.pathname === "/en/free_orders" && method === "POST") {
      expect(new URLSearchParams(body ?? "").get("authenticity_token")).toBe("tok+en/==");
      ordered = scenario !== "order-missing";
      return redirect("https://cults3d.com/en/orders/169364417");
    }
    if (url.pathname === "/en/downloads/1") {
      if (scenario === "session-ended") return redirect("/en/users/sign-in");
      return redirect(scenario === "paid-owned" ? SIGNED_UPLOAD : SIGNED_ZIP);
    }
    return text("not found", 404);
  };
}

const spec: ProviderContractSpec = {
  id: "cults3d",
  name: "Cults3D",
  modelUrl: MODEL_URL,
  expected: {
    externalId: SLUG,
    title: "Ghostship Benchy",
    notesIncludes: "A benchy.\nBoooo\n\n### 3D printing settings",
    author: "3rdesignworks",
    tags: ["Benchy", "Ghost"],
    category: { name: "Sculptures", parent: "Art" },
    // The two pictures; the turntable video is left out.
    galleryImages: 2,
    plateInstanceIds: [null, null],
    plateFilenames: [`${SLUG}.stl`, `${SLUG}-base.stl`],
  },
  connect: async (userId) => {
    await setUserCults3dCredentials(userId, CREDENTIALS);
    // Saving a sign-in reads whose account it is, as cults3dBrowserConnection does.
    await setUserCults3dBrowser(userId, BROWSER, NICK);
  },
  disconnect: async (userId) => {
    await setUserCults3dCredentials(userId, null);
    await setUserCults3dBrowser(userId, null);
  },
  createHandler: handlerFor,
  // Two slots; the API key is the one a plain import needs first.
  credentials: {
    sessionCode: "cults3d_session",
    connection: async (userId) => (await getCults3dConnection(userId)).api,
  },
  reimport: {},
  list: {
    endpoint: "/api/import/cults3d-list/entries",
    url: `https://cults3d.com/en/users/${NICK}/likes`,
    title: `Cults3D likes (@${NICK})`,
    importedId: SLUG,
    freshId: "free-model",
  },
  // Read with the user's API key; paid models they own stay in the listing, the rest of the paid ones are left out.
  listing: {
    sync: { externalId: `likes:${NICK.toLowerCase()}`, sourceUrl: `https://cults3d.com/en/users/${NICK}/likes` },
    ids: [SLUG, "free-model"],
    needsSignIn: true,
  },
};

const ctx = describeProviderContract(spec);

const siteCalls = (calls: { url: URL; method: string }[]) =>
  calls.filter((call) => call.url.hostname === "cults3d.com" && call.url.pathname !== "/graphql");
const graphqlQueries = (calls: { url: URL; json: any }[]) =>
  calls.filter((call) => call.url.pathname === "/graphql").map((call) => String(call.json.query));

describe("Cults3D specifics", () => {
  describe("free orders", () => {
    it("orders a free model not yet in the library as the browser, then downloads it", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(siteCalls(stub.calls).map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
        `GET /en/creations/${SLUG}`,
        `GET /en/3d-model/art/${SLUG}`,
        "POST /en/free_orders",
        "GET /en/downloads/1",
      ]);
      // The orders were read twice: before the order (to see it isn't there) and after it (for the download page).
      expect(graphqlQueries(stub.calls).filter((query) => query.includes("ordersBatch"))).toHaveLength(2);
    });

    // Cults3D wraps whatever the designer uploaded, so an archive of theirs arrives as a zip inside the zip; a plate
    // can't be made of a zip, and stopping at the outer one left the model with nothing to import.
    it("imports the model files out of a zip the archive only wraps", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("nested-zip");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      // In the folders the inner zip has them in, less the ones it's wrapped in: "3rdesignworks/<slug>/<slug>-v1.1".
      expect(placesOf(res.body.plates)).toEqual(["H501/Top.stl", "H501/base.stl", "H502/Top.stl"]);
      // The zip it opened is the design, never kept again beside it.
      const [print] = await ctx.prints();
      expect(await keptSiteFiles(print.id)).toEqual([]);
      expect(res.body.skipped_files).toEqual([]);
    });

    it("keeps what its zip holds beside the design, as supporting files", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("extras");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await keptSiteFiles(print.id)).toEqual(SITE_EXTRAS_KEPT);
      expect(res.body.skipped_files).toEqual([]);
      // Lost later, they come back from the zip, into their own entries.
      await expectSiteFilesRestored(ctx, print.id);
    });

    it("keeps none of what its zip holds beside the design with the import's switch off, listing each", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("extras");
      const res = await ctx.importUrl(undefined, { include_supporting_files: false });
      expectStatus(res, 200);
      const [print] = await ctx.prints();
      expect(await keptSiteFiles(print.id)).toEqual([]);
      expect(res.body.skipped_files.map((file: { reason: string }) => file.reason)).toEqual(["off", "off", "off"]);
    });

    it("keeps what sits beside a zip the archive only wraps, in the folders the design's files lost", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("nested-zip-extras");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(placesOf(res.body.plates)).toEqual(["H501/Top.stl", "H501/base.stl", "H502/Top.stl"]);
      const [print] = await ctx.prints();
      expect(await keptSiteFiles(print.id)).toEqual(SITE_EXTRAS_KEPT);
      await expectSiteFilesRestored(ctx, print.id);
    });

    // A sibling entry named like a zip that isn't one: it's skipped, and the files already out of the good one stay.
    it("imports the files out of the archives it can read, past one it can't", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("nested-zip-broken");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(placesOf(res.body.plates)).toEqual(["H501/Top.stl", "H501/base.stl", "H502/Top.stl"]);
      // It held none of the design, so it's kept as the file it is, as any archive beside the design would be.
      const [print] = await ctx.prints();
      expect(await keptSiteFiles(print.id)).toEqual([
        {
          filename: `${SLUG}-cut-short.zip`,
          folder: null,
          role: "SUPPORTING",
          importedFrom: `${SLUG}-cut-short.zip`,
        },
      ]);
    });

    it("downloads a model already in the user's orders without ordering it", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("owned");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(siteCalls(stub.calls).map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
        "GET /en/downloads/1",
      ]);
    });

    it("says so when the order was taken and still isn't among the downloads", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("order-missing");
      const res = await ctx.importUrl();
      expect(res.status).toBe(502);
      expect(res.body.detail).toMatch(/isn't in your downloads yet/);
    });

    it("answers a model page without a Download form with 403 and a message", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("no-form");
      const res = await ctx.importUrl();
      expectStatus(res, 403);
      expect(res.body.detail).toMatch(/no free Download button/);
    });
  });

  describe("paid models", () => {
    it("refuses a paid model that isn't in the orders, naming its price, before touching the site", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("paid");
      const res = await ctx.importUrl();
      expectStatus(res, 403);
      expect(res.body.detail).toMatch(/paid Cults3D model \(€ 2\.99\)/);
      expect(siteCalls(stub.calls)).toHaveLength(0);
      expect(await ctx.prints()).toHaveLength(0);
    });

    it("downloads a paid model once it's in the orders", async () => {
      await spec.connect(ctx.userId);
      const stub = ctx.stub("paid-owned");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(siteCalls(stub.calls).map((call) => call.url.pathname)).toEqual(["/en/downloads/1"]);
      // Issue #232: from the designer's upload, which Thingport turned away as somewhere unexpected.
      expect(res.body.plates.map((plate: { filename: string }) => plate.filename)).toEqual([`${SLUG}-paid.stl`]);
    });
  });

  describe("the two sign-ins", () => {
    it("needs the browser's session for the files, with its own message, after the API has answered", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("cults3d_session");
      expect(res.body.detail).toMatch(/only gives its files to a signed-in user/);
      expect(siteCalls(stub.calls)).toHaveLength(0);
      expect((await getCults3dConnection(ctx.userId)).site).toBe("disconnected");
    });

    it("needs Cloudflare's clearance with it", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      await setUserCults3dBrowser(ctx.userId, { ...BROWSER, clearance: null });
      ctx.stub("ok");
      const res = await ctx.importUrl();
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("cults3d_session");
      expect(res.body.detail).toMatch(/not Cloudflare's clearance/);
    });

    // A download link comes from the API key's own orders, and the site opens one only for the account that placed it,
    // so two accounts can't be made to work: it's said up front, before anything is asked of either door.
    it("refuses when the sign-in is another account than the API key, naming both and asking nothing", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      await setUserCults3dBrowser(ctx.userId, BROWSER, "SomeoneElse");
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expectStatus(res, 400);
      expect(res.body.code).toBe("cults3d_session");
      expect(res.body.detail).toMatch(new RegExp(`${NICK}.*SomeoneElse`, "s"));
      // Nothing is ordered or downloaded, and the orders aren't even read: only the metadata was already in hand.
      expect(siteCalls(stub.calls)).toHaveLength(0);
      expect(graphqlQueries(stub.calls).join()).not.toMatch(/ordersBatch/);
      // Neither credential is wrong on its own: it's the pair to put right, so neither is marked rejected.
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({ api: "connected", site: "connected" });
    });

    it("imports when the sign-in is the API key's own account, whatever its capitals", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      await setUserCults3dBrowser(ctx.userId, BROWSER, NICK.toLowerCase());
      ctx.stub("owned");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(res.body.source_provider).toBe("cults3d");
    });

    // A sign-in stored before Thingport read whose it is. The free order below goes on that account while only the API
    // key's orders are read after it, and an order can't be taken back, so the site is asked who it is first.
    it("asks the site whose a sign-in it hasn't read is before ordering, and keeps the answer", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      await setUserCults3dBrowser(ctx.userId, BROWSER);
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expectStatus(res, 200);
      expect(siteCalls(stub.calls).map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
        "GET /en/orders",
        `GET /en/creations/${SLUG}`,
        `GET /en/3d-model/art/${SLUG}`,
        "POST /en/free_orders",
        "GET /en/downloads/1",
      ]);
      expect((await getCults3dConnection(ctx.userId)).siteNick).toBe(NICK);
    });

    it("refuses once that sign-in turns out to be another account, ordering nothing", async () => {
      await setUserCults3dCredentials(ctx.userId, CREDENTIALS);
      await setUserCults3dBrowser(ctx.userId, BROWSER);
      const stub = ctx.stub("other-account");
      const res = await ctx.importUrl();
      expectStatus(res, 400);
      expect(res.body.code).toBe("cults3d_session");
      expect(res.body.detail).toMatch(new RegExp(`${NICK}.*SomeoneElse`, "s"));
      expect(siteCalls(stub.calls).map((call) => `${call.method} ${call.url.pathname}`)).toEqual(["GET /en/orders"]);
      // Kept, so the next import says so without asking the site again; neither credential is rejected for it.
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({
        api: "connected",
        site: "connected",
        siteNick: "SomeoneElse",
      });
    });

    it("needs the API key first, and asks nothing without it", async () => {
      await setUserCults3dBrowser(ctx.userId, BROWSER);
      const stub = ctx.stub("ok");
      const res = await ctx.importUrl();
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("cults3d_session");
      expect(res.body.detail).toMatch(/your own API key/);
      expect(stub.calls).toHaveLength(0);
    });

    it("marks the browser's sign-in, not the API key, rejected when the site sends the pages to its sign-in", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("session-ended");
      const res = await ctx.importUrl();
      expectStatus(res, 400);
      expect(res.body.code).toBe("cults3d_session");
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({ api: "connected", site: "expired" });
      expect(await prisma.print.count({ where: { userId: ctx.userId, sourceProvider: "cults3d" } })).toBe(0);
    });

    it("marks the API key, not the browser's sign-in, rejected when the API turns it down", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("rejected");
      const res = await ctx.importUrl();
      expect(res.status).toBe(400);
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({ api: "expired", site: "connected" });
    });
  });

  describe("Cloudflare", () => {
    it("reports a challenged site page as 403 CLOUDFLARE_BLOCKED, without rejecting the sign-in", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("challenge");
      const res = await ctx.importUrl();
      expectStatus(res, 403);
      expect(res.body.code).toBe("CLOUDFLARE_BLOCKED");
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({ api: "connected", site: "connected" });
    });

    it("reports a rate-limited signed link as 429", async () => {
      await spec.connect(ctx.userId);
      ctx.stub("file-blocked");
      const res = await ctx.importUrl();
      expect(res.status).toBe(429);
      expect(res.body.detail).toMatch(/Cults3D blocked the file download/);
    });
  });

  it("answers a model that isn't there with 404", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("missing");
    expect((await ctx.importUrl()).status).toBe(404);
  });

  it("leaves out paid models not in the orders when it lists likes", async () => {
    await spec.connect(ctx.userId);
    ctx.stub("list");
    const res = await ctx.post(spec.list!.endpoint, { url: spec.list!.url });
    expectStatus(res, 200);
    expect(res.body.entries.map((entry: { design_id: string }) => entry.design_id)).toEqual([SLUG, "free-model"]);
  });

  it("lists nothing without the API key", async () => {
    await spec.disconnect(ctx.userId);
    ctx.stub("list");
    const res = await ctx.post(spec.list!.endpoint, { url: spec.list!.url });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("cults3d_session");
  });

  describe("filling a model's details", () => {
    const barePrint = () =>
      prisma.print.create({
        data: {
          userId: ctx.userId,
          name: "Bare",
          nameNormalized: "bare",
          sourceProvider: "cults3d",
          sourceExternalId: SLUG,
        },
      });

    it("answers 400 with the session code without the API key, as an import does", async () => {
      await spec.disconnect(ctx.userId);
      const print = await barePrint();
      ctx.stub("ok");
      const res = await ctx.post(`/api/print/${print.id}/fill-gaps`, {});
      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/your own API key/);
      expect(res.body.code).toBe("cults3d_session");
    });

    it("marks the API key rejected when the API turns it down, answering 400", async () => {
      await spec.connect(ctx.userId);
      const print = await barePrint();
      ctx.stub("rejected");
      const res = await ctx.post(`/api/print/${print.id}/fill-gaps`, {});
      expect(res.status).toBe(400);
      expect(await getCults3dConnection(ctx.userId)).toMatchObject({ api: "expired" });
    });
  });
});
