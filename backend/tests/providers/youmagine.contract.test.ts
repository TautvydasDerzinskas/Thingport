import fs from "node:fs/promises";
import nodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import { youmagineFeaturedFromPage, youmagineModelFromPage } from "../../src/providers/youmagine/api";
import { youmagineBrowse } from "../../src/providers/youmagine/browse";
import { youmagineConnection } from "../../src/providers/youmagine/connection";
import {
  getYoumagineConnection,
  normalizeYoumagineSession,
  setUserYoumagineSession,
} from "../../src/providers/youmagine/session";
import { fetchListing } from "../../src/services/collectionSyncRunner";
import { currentModelRepairRun, modelRepairRunSettled } from "../../src/services/modelRepairService";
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
  html,
  loadFixtureHtml,
  redirect,
  stl,
  zip,
  type FetchHandler,
  type RecordedCall,
} from "./support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// YouMagine end to end, from its pages: a design's details are anyone's to read, while its files and the user's
// wishlist need their sign-in -- a design's page lists a download link per file to a signed-in user who may have it,
// which redirects to the file on the site's storage. Its pages are the recorded shapes in fixtures/providers/youmagine,
// the signed-in account renamed; the empty wishlist is the recorded one with its two paid designs taken off.

const COOKIE = "youmagine_com_session_01";
const SESSION = `${"QWJjRGVm".repeat(6)}--${"aXZpdml2".repeat(2)}--${"dGFndGFn".repeat(2)}`;
const RENEWED = `${"UmVuZXdl".repeat(6)}--${"aXZpdml2".repeat(2)}--${"dGFndGFn".repeat(2)}`;
const OTHER = `${"T3RoZXJz".repeat(6)}--${"aXZpdml2".repeat(2)}--${"dGFndGFn".repeat(2)}`;
const ACCOUNT = { handle: "maker-one", name: "Maker One" };
const SLUG = "1c823618-3a51-458d-b509-2f42bd1fe6b6";
const FREE_SLUG = "00d69e84-3c8b-40b6-9331-933ee3ba176c";
const PAID_SLUG = "ampro-axial-scx10-ii-ford-f100-super-charger-assembly";
const MODEL_URL = `https://youmagine.com/designs/${SLUG}`;
const WISHLIST_URL = "https://youmagine.com/wishlists";
// The recorded wishlist's designs, both paid.
const WISHED = ["3fb31511-dd22-41ee-baf8-032517d514eb", "c584b174-1bb0-46b2-92ae-1b296bb66c2b"];
const LAST_PAGE_DESIGN = "last-page-design";
const FILES_HOST = "ym-uploads.nyc3.digitaloceanspaces.com";
const DOWNLOADS: Record<string, string> = {
  "11e58877-4943-4cbd-9ced-d0e53dbbeee4": "/k8x2/element enduro rear shock mount.stl",
  "ef676219-c7f8-4afd-8642-7de6c4b7df9e": "/m3q7/element enduro rear shock mount (countersunk).stl",
};
const PLATES = ["element enduro rear shock mount.stl", "element enduro rear shock mount (countersunk).stl"];
// What its "Other files" table lists below them in "files": a document, a readme twice over (the newer first, as the
// site lists them) and a CAD file, each with its size as the table writes it.
const OTHER_FILES = [
  { id: "5b1f0c2e-1d1a-4f4e-9a52-0c1d2e3f4a01", name: "assembly.pdf", size: "1.2 KB" },
  { id: "5b1f0c2e-1d1a-4f4e-9a52-0c1d2e3f4a02", name: "notes.txt", size: "826 Bytes" },
  { id: "5b1f0c2e-1d1a-4f4e-9a52-0c1d2e3f4a03", name: "notes.txt", size: "1.01 KB" },
  { id: "5b1f0c2e-1d1a-4f4e-9a52-0c1d2e3f4a04", name: "mount.f3d", size: "3.97 MB" },
];
const ALL_DOWNLOADS: Record<string, string> = {
  ...DOWNLOADS,
  ...Object.fromEntries(OTHER_FILES.map((file, i) => [file.id, `/o${i}/${file.name}`])),
};

/** The "Other files" table, each row's action a download link to a signed-in user and a sign-in link to anyone else. */
function otherFilesTable(signedIn: boolean): string {
  const rows = OTHER_FILES.map(
    (file) =>
      `<tr><td><div class="flex flex-col"><div class="font-semibold flex items-center gap-2"><span>${file.name}</span>` +
      `</div></div></td><td> ${file.size} </td><td><div class="flex flex-col gap-4">` +
      (signedIn
        ? `<a class="y-btn-secondary" data-turbo="false" href="/designs/${SLUG}/download/${file.id}">Download</a>`
        : `<a class="y-btn-secondary" href="/users/sign_in">Sign in to download</a>`) +
      "</div></td></tr>",
  ).join("");
  return (
    `<div id="files"><div class="my-4"><h3>Other files (${OTHER_FILES.length})</h3><p>Other non-printable files.</p>` +
    `</div><table class="y-table"><thead><tr><th>File</th><th width="10%">Size</th><th width="10%">Action</th></tr>` +
    `</thead><tbody>${rows}</tbody></table></div>`
  );
}

/** What the site does while a test runs. */
type State = {
  /** Answers each signed-in request with a new session cookie. */
  renews?: boolean;
  /** Run before a request whose path matches is answered, such as another sign-in saved meanwhile. */
  before?: { path: RegExp; run: () => Promise<void> };
  /** The wishlist page, in place of the one with designs on it. */
  wishlist?: string;
  /** The last page the wishlist's pager links; every page answers with the same designs. */
  pages?: number;
};

function handlerFor(scenario: string, state: State = {}): FetchHandler {
  const sent = (call: RecordedCall) => call.headers.cookie?.match(new RegExp(`${COOKIE}=([^;]+)`))?.[1];
  // "files-rejected" is "files" with the stored sign-in turned down, as an expired one is.
  const signedIn = (call: RecordedCall) =>
    scenario !== "rejected" && scenario !== "files-rejected" && [SESSION, RENEWED, OTHER].includes(sent(call) ?? "");
  const answer = (res: Response, call: RecordedCall): Response => {
    if (state.renews && signedIn(call)) res.headers.append("set-cookie", `${COOKIE}=${RENEWED}; path=/; HttpOnly`);
    return res;
  };
  const toSignIn = () => redirect("https://youmagine.com/users/sign_in");
  return async (call) => {
    const { url } = call;
    if (state.before?.path.test(url.pathname)) await state.before.run();
    if (url.hostname === FILES_HOST) {
      const name = Object.values(ALL_DOWNLOADS).find((key) => encodeURI(key) === url.pathname);
      assertThat(name, `a file the design's page links: ${url.pathname}`);
      assertThat(!call.headers.cookie, "the file's own address takes no sign-in");
      // The design's second file, which the storage fails to hand over.
      if (scenario === "file-fails" && name === Object.values(DOWNLOADS)[1]) {
        return html("<!doctype html><title>Error</title>", 500);
      }
      if (scenario === "cad-zip" && name === Object.values(DOWNLOADS)[1]) {
        return binary(await zip("youmagine-cad-zip", { "readme.txt": Buffer.from("Read me first.\n") }));
      }
      if (scenario === "zip-name" && name === Object.values(DOWNLOADS)[0]) {
        return binary(await zip("youmagine-zip-name", { "shock mount.stl": stl("shock mount") }));
      }
      // What a Mac leaves beside a file it copies: AppleDouble metadata, not a zip.
      if (scenario === "junk-names" && name === Object.values(DOWNLOADS)[0]) {
        return binary(
          Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, ...Buffer.from("Mac OS X        ")]),
        );
      }
      return binary(name.endsWith(".stl") ? stl(name) : Buffer.from(`bytes of ${name}\n`));
    }
    if (url.hostname !== "youmagine.com") return undefined;
    const path = url.pathname;
    if (path === "/") return html(loadFixtureHtml("youmagine", "home-page"));
    const download = path.match(/^\/designs\/([^/]+)\/download\/([^/]+)$/);
    if (download) {
      if (!signedIn(call)) return toSignIn();
      const key = ALL_DOWNLOADS[download[2]];
      assertThat(download[1] === SLUG && key, "a download link the design's page gives");
      return answer(redirect(`https://${FILES_HOST}${encodeURI(key)}`), call);
    }
    const design = path.match(/^\/designs\/([^/]+)$/)?.[1];
    if (design) {
      if (scenario === "missing") return html("<!doctype html><title>Not found</title>", 404);
      const page =
        design === SLUG
          ? signedIn(call)
            ? "design-page"
            : "design-page-visitor"
          : design === PAID_SLUG
            ? "paid-page"
            : design === FREE_SLUG
              ? "free-page"
              : null;
      if (!page) return html("<!doctype html><title>Not found</title>", 404);
      const body = loadFixtureHtml("youmagine", page);
      // Its "Other files" table below its models.
      if (scenario === "files" || scenario === "files-rejected") {
        return answer(
          html(body.replace(/Files and Archives[\s\S]*?<\/table>/, `$&${otherFilesTable(signedIn(call))}`)),
          call,
        );
      }
      // Its models named as a CAD file and a document: a design with no model file.
      if (scenario === "cad") {
        const named = body
          .replaceAll(">element enduro rear shock mount.stl<", ">mount.f3d<")
          .replaceAll(">element enduro rear shock mount (countersunk).stl<", ">mount guide.pdf<");
        return answer(html(named), call);
      }
      // Its models both named as one CAD file: two downloads at one place.
      if (scenario === "cad-twice") {
        const named = body
          .replaceAll(">element enduro rear shock mount.stl<", ">mount.f3d<")
          .replaceAll(">element enduro rear shock mount (countersunk).stl<", ">mount.f3d<");
        return answer(html(named), call);
      }
      // Its models named as a CAD file and a zip of a readme alone: a design with no model file in its zip either.
      if (scenario === "cad-zip") {
        const named = body
          .replaceAll(">element enduro rear shock mount.stl<", ">mount.f3d<")
          .replaceAll(">element enduro rear shock mount (countersunk).stl<", ">instructions.zip<");
        return answer(html(named), call);
      }
      // Its first file, named as a zip with a trailing dot, which normalises to `….zip`.
      if (scenario === "zip-name") {
        return answer(html(body.replaceAll(">element enduro rear shock mount.stl<", ">shock mounts.zip.<")), call);
      }
      // Its first file named as the sidecar a Mac leaves beside a zip it copies.
      if (scenario === "junk-names") {
        return answer(html(body.replaceAll(">element enduro rear shock mount.stl<", ">._shock mounts.zip<")), call);
      }
      // Its first file's name with an upload number behind a control character, which normalising takes off.
      if (scenario === "control-name") {
        const named = body.replaceAll(">element enduro rear shock mount.stl<", ">\u0007606eab52836de_shock mount.stl<");
        return answer(html(named), call);
      }
      return answer(html(body), call);
    }
    if (path === "/wishlists") {
      if (!signedIn(call)) return toSignIn();
      const page = loadFixtureHtml("youmagine", state.wishlist ?? "wishlist-page");
      const pager = state.pages
        ? `<nav class="pagy"><a href="/wishlists?page=${state.pages}">${state.pages}</a></nav></body>`
        : "</body>";
      // The last page has a design of its own, so only a read that reaches it finds that one.
      const last = state.pages && url.searchParams.get("page") === String(state.pages);
      const body = last ? page.replaceAll(WISHED[0], LAST_PAGE_DESIGN) : page;
      return answer(html(body.replace("</body>", pager)), call);
    }
    if (path === "/profile") {
      if (!signedIn(call)) return toSignIn();
      return answer(html(loadFixtureHtml("youmagine", "profile-page")), call);
    }
    return undefined;
  };
}

const connect = async (userId: string, session = SESSION) => {
  await setUserYoumagineSession(userId, { session }, { ...ACCOUNT });
};

const storedSession = async (userId: string) =>
  (await prisma.providerConnection.findFirstOrThrow({ where: { userId, provider: "youmagine" } })).secret;

const spec: ProviderContractSpec = {
  id: "youmagine",
  name: "YouMagine",
  modelUrl: MODEL_URL,
  expected: {
    externalId: SLUG,
    title: "Element Enduro rear shock mounts for custom builds",
    notesIncludes: "Has 3 shock mounting positions to adjust ride height",
    author: "Ahead_RC",
    // Its designers rarely tag a design, and this one has none.
    tags: [],
    // Its subcategory chips first, then its RC category, which the starter categories map.
    category: { name: "RC", parent: "Hobby & DIY" },
    galleryImages: 1,
    plateInstanceIds: [null, null],
    plateFilenames: PLATES,
  },
  connect,
  disconnect: async (userId) => {
    await setUserYoumagineSession(userId, null);
  },
  createHandler: (scenario) => handlerFor(scenario),
  credentials: {
    sessionCode: "youmagine_session",
    connection: async (userId) => (await getYoumagineConnection(userId)).state,
  },
  reimport: {},
  list: {
    endpoint: "/api/import/youmagine/list/entries",
    url: WISHLIST_URL,
    title: "YouMagine wishlist",
    importedId: WISHED[0],
    freshId: WISHED[1],
  },
  // The wishlist is the user's own, read with their sign-in, and never gone.
  listing: {
    sync: { externalId: "wishlist", sourceUrl: WISHLIST_URL },
    ids: WISHED,
    needsSignIn: true,
    neverGone: true,
  },
};

const ctx = describeProviderContract(spec);

describe("its other files", () => {
  afterEach(async () => {
    await prisma.setting.deleteMany({ where: { key: "import_supporting_files" } });
  });

  const downloadsAsked = (stub: { callsTo(host: string): { url: URL }[] }) =>
    stub
      .callsTo("youmagine.com")
      .map((call) => call.url.pathname.match(/\/download\/([^/]+)$/)?.[1])
      .flatMap((id) => (id ? [ALL_DOWNLOADS[id].split("/").pop()!] : []));

  it("keeps the files it lists beside its models, each one's link asked for once it's planned", async () => {
    await connect(ctx.userId);
    const stub = ctx.stub("files");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(2);
    expect(await keptSiteFiles(print.id)).toEqual([
      { filename: "assembly.pdf", folder: null, role: "SUPPORTING", importedFrom: "assembly.pdf" },
      { filename: "mount.f3d", folder: null, role: "SUPPORTING", importedFrom: "mount.f3d" },
      { filename: "notes.txt", folder: null, role: "SUPPORTING", importedFrom: "notes.txt" },
    ]);
    // Of the two readmes, the newer, which the site lists first.
    const notes = await prisma.printFile.findFirstOrThrow({ where: { printId: print.id, filename: "notes.txt" } });
    expect(notes.size).toBe(Buffer.byteLength("bytes of /o1/notes.txt\n"));
    expect(res.body.skipped_files.map((file: { name: string; reason: string }) => [file.name, file.reason])).toEqual([
      ["notes.txt", "same-name"],
    ]);
    expect(downloadsAsked(stub)).toEqual([...PLATES, "assembly.pdf", "notes.txt", "mount.f3d"]);
  });

  it("keeps none with the limit Off, never asking their links", async () => {
    await setSiteFilesLimit("off");
    await connect(ctx.userId);
    const stub = ctx.stub("files");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    expect(res.body.skipped_files.map((file: { name: string; reason: string }) => [file.name, file.reason])).toEqual([
      ["assembly.pdf", "off"],
      ["notes.txt", "off"],
      ["notes.txt", "off"],
      ["mount.f3d", "off"],
    ]);
    expect(downloadsAsked(stub)).toEqual(PLATES);
  });

  it("stands a design on its CAD file when its zip brings no model file, whatever the limit", async () => {
    await setSiteFilesLimit("off");
    await connect(ctx.userId);
    ctx.stub("cad-zip");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(0);
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["mount.f3d", "mount.f3d"],
    ]);
  });

  it("makes a design of only a CAD file a model with no plates, standing on it", async () => {
    await connect(ctx.userId);
    ctx.stub("cad");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    expect(await prisma.plate.count({ where: { printId: print.id } })).toBe(0);
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["mount guide.pdf", "mount guide.pdf"],
      ["mount.f3d", "mount.f3d"],
    ]);
  });

  it("stands on the first of two CAD files of one name, which a restore asks for, leaving the other out", async () => {
    await connect(ctx.userId);
    const stub = ctx.stub("cad-twice");
    const res = await ctx.importUrl();
    expectStatus(res, 200);
    const [print] = await ctx.prints();
    expect((await keptSiteFiles(print.id)).map((file) => [file.filename, file.importedFrom])).toEqual([
      ["mount.f3d", "mount.f3d"],
    ]);
    expect(res.body.skipped_files).toMatchObject([{ name: "mount.f3d", reason: "same-name" }]);
    expect(stub.callsTo(FILES_HOST).map((call) => decodeURI(call.url.pathname))).toEqual([Object.values(DOWNLOADS)[0]]);
  });

  it("gives lost ones back, reading the user's own page for their links", async () => {
    await connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const stub = ctx.stub("files");
    await expectSiteFilesRestored(ctx, print.id);
    expect(downloadsAsked(stub)).toEqual(["assembly.pdf", "notes.txt", "mount.f3d"]);
  });
});

describe("YouMagine's other files, turned down", () => {
  it("stops a restore of the library's site files once YouMagine turns the sign-in down", async () => {
    await connect(ctx.userId);
    ctx.stub("files");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const kept = await prisma.printFile.findMany({ where: { printId: print.id, importedFrom: { not: null } } });
    for (const row of kept) await fs.rm(nodePath.join(STORAGE, row.storagePath));
    ctx.stub("files-rejected");
    expectStatus(await ctx.post("/api/prints/repair", { action: "restore" }), 200);
    await modelRepairRunSettled(ctx.userId);
    const run = currentModelRepairRun(ctx.userId)!;
    expect([run.total, run.files, run.stopReason]).toEqual([1, 0, "auth"]);
  });
});

describe("YouMagine specifics", () => {
  it("answers a design YouMagine doesn't have with 404", async () => {
    await connect(ctx.userId);
    ctx.stub("ok");
    expect((await ctx.importUrl("https://youmagine.com/designs/no-such-design")).status).toBe(404);
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("downloads each file the signed-in page links, from the site's storage", async () => {
    await connect(ctx.userId);
    const stub = ctx.stub("ok");
    expectStatus(await ctx.importUrl(), 200);
    const downloads = stub.callsTo("youmagine.com").filter((call) => call.url.pathname.includes("/download/"));
    expect(downloads.map((call) => call.url.pathname.split("/").pop())).toEqual(Object.keys(DOWNLOADS));
    expect(stub.callsTo(FILES_HOST)).toHaveLength(2);
  });

  it("fails the import when one of the design's files doesn't download, rather than import it without", async () => {
    await connect(ctx.userId);
    ctx.stub("file-fails");
    const res = await ctx.importUrl();
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).toContain("didn't hand over one of this design's files");
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("takes a zip whose name the page gives with a trailing dot, as the name normalises", async () => {
    await connect(ctx.userId);
    ctx.stub("zip-name");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(plates.map((plate) => plate.filename)).toEqual([
      "shock mount.stl",
      "element enduro rear shock mount (countersunk).stl",
    ]);
  });

  it("leaves out what a computer left beside the files, rather than fail unpacking it as a zip", async () => {
    await connect(ctx.userId);
    const stub = ctx.stub("junk-names");
    expectStatus(await ctx.importUrl(), 200);
    const downloads = stub.callsTo("youmagine.com").filter((call) => call.url.pathname.includes("/download/"));
    expect(downloads.map((call) => call.url.pathname.split("/").pop())).toEqual([Object.keys(DOWNLOADS)[1]]);
    const [print] = await ctx.prints();
    const plates = await prisma.plate.findMany({ where: { printId: print.id } });
    expect(plates.map((plate) => plate.filename)).toEqual(["element enduro rear shock mount (countersunk).stl"]);
  });

  it("takes the upload number off a file's name once the name is normalised", async () => {
    await connect(ctx.userId);
    ctx.stub("control-name");
    expectStatus(await ctx.importUrl(), 200);
    const [print] = await ctx.prints();
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    expect(plates.map((plate) => plate.filename)).toEqual([
      "shock mount.stl",
      "element enduro rear shock mount (countersunk).stl",
    ]);
  });

  it("refuses a paid design the user hasn't bought, saying its price", async () => {
    await connect(ctx.userId);
    const stub = ctx.stub("ok");
    const res = await ctx.importUrl(`https://youmagine.com/designs/${PAID_SLUG}`);
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain("paid YouMagine design ($20.00)");
    expect(stub.callsTo(FILES_HOST)).toHaveLength(0);
    expect(await ctx.prints()).toHaveLength(0);
  });

  it("keeps the newer session YouMagine answers with, unless another was stored meanwhile", async () => {
    await connect(ctx.userId);
    ctx.install(handlerFor("ok", { renews: true }));
    expectStatus(await ctx.importUrl(), 200);
    expect(await storedSession(ctx.userId)).toEqual({ session: RENEWED });
    expect((await getYoumagineConnection(ctx.userId)).state).toBe("connected");

    // Grab saves a new sign-in while the import is out: the one YouMagine renewed for the import doesn't replace it.
    await prisma.print.deleteMany({ where: { userId: ctx.userId, sourceProvider: "youmagine" } });
    await connect(ctx.userId);
    const replace = { path: /\/download\//, run: () => connect(ctx.userId, OTHER) };
    ctx.install(handlerFor("ok", { renews: true, before: replace }));
    expectStatus(await ctx.importUrl(), 200);
    expect(await storedSession(ctx.userId)).toEqual({ session: OTHER });
  });

  it("lists the user's wishlist, paid designs among them, and says when it's empty", async () => {
    await connect(ctx.userId);
    ctx.stub("ok");
    const res = await ctx.post(spec.list!.endpoint, { url: WISHLIST_URL });
    expectStatus(res, 200);
    expect(res.body.title).toBe("YouMagine wishlist");
    expect(res.body.entries.map((entry: { design_id: string }) => entry.design_id)).toEqual(WISHED);

    ctx.install(handlerFor("ok", { wishlist: "wishlist-page-empty" }));
    const none = await ctx.post(spec.list!.endpoint, { url: WISHLIST_URL });
    expect(none.status).toBe(400);
    expect(none.body.detail).toContain("wishlist is empty");
  });

  it("tells a wishlist that runs past the pages it reads from a whole one, and won't sync it", async () => {
    await connect(ctx.userId);
    const sync = {
      userId: ctx.userId,
      provider: "youmagine" as const,
      externalId: "wishlist",
      sourceUrl: WISHLIST_URL,
    };
    // Its pager links page 51, one past the last it reads.
    ctx.install(handlerFor("ok", { pages: 51 }));
    const res = await ctx.post(spec.list!.endpoint, { url: WISHLIST_URL });
    expectStatus(res, 200);
    expect(res.body.truncated).toBe(true);
    await expect(fetchListing(sync)).rejects.toThrow(/runs past the 50 pages/);

    // Up to the last page it reads, it's read whole: the last page's own design is found.
    ctx.install(handlerFor("ok", { pages: 50 }));
    expect(await fetchListing(sync)).toEqual([...WISHED, LAST_PAGE_DESIGN]);
  });

  it("shows the user's wishlist in the Browse tab, and asks for a sign-in without one", async () => {
    await connect(ctx.userId);
    ctx.stub("ok");
    const cards = await youmagineBrowse.cards(ctx.userId);
    expect(cards.map((card) => [card.id, card.name, card.modelCount, card.private])).toEqual([
      ["wishlist", "YouMagine wishlist", 2, true],
    ]);
    expect(cards[0].url).toBe(WISHLIST_URL);
    expect(cards[0].thumbnails).toHaveLength(2);

    await setUserYoumagineSession(ctx.userId, null);
    await expect(youmagineBrowse.cards(ctx.userId)).rejects.toMatchObject({ status: 409 });
    // A pasted wishlist link asks for the sign-in too, rather than say the wishlist can't be found.
    const pasted = { provider: "youmagine" as const, externalId: "wishlist", url: WISHLIST_URL };
    await expect(youmagineBrowse.card(ctx.userId, pasted)).rejects.toMatchObject({ status: 409 });
  });

  it("keeps a pasted Cookie header with who it is, and turns one YouMagine doesn't take down when asked to check", async () => {
    ctx.install(handlerFor("ok", { renews: true }));
    const pasted = `cookie\n_session_id=abc; ${COOKIE}=${SESSION}; user.expires_at=1`;
    expect(await youmagineConnection.save(ctx.userId, { session: pasted, verify: true })).toEqual({
      configured: true,
    });
    expect(await getYoumagineConnection(ctx.userId)).toEqual({ state: "connected", account: ACCOUNT });
    // What the check was answered with, as a browser would keep it.
    expect(await storedSession(ctx.userId)).toEqual({ session: RENEWED });

    ctx.stub("rejected");
    await expect(youmagineConnection.save(ctx.userId, { session: SESSION, verify: true })).rejects.toMatchObject({
      status: 422,
    });
    await expect(youmagineConnection.save(ctx.userId, { session: "not a cookie", verify: true })).rejects.toMatchObject(
      { status: 422 },
    );
  });

  it("leaves a disconnect or another sign-in saved while a sign-in is checked as it is, and says it wasn't stored", async () => {
    const meanwhile = (run: () => Promise<unknown>) => ({ path: /^\/profile$/, run: async () => void (await run()) });
    // Disconnected while YouMagine is asked whose the sign-in is: the disconnect stays.
    await connect(ctx.userId, OTHER);
    ctx.install(handlerFor("ok", { before: meanwhile(() => setUserYoumagineSession(ctx.userId, null)) }));
    await expect(youmagineConnection.save(ctx.userId, { session: SESSION })).rejects.toMatchObject({ status: 409 });
    expect(await storedSession(ctx.userId)).toBeNull();

    // Another sign-in saved meanwhile, as Grab sends one from each page it opens: that one stays.
    ctx.install(handlerFor("ok", { before: meanwhile(() => connect(ctx.userId, OTHER)) }));
    await expect(youmagineConnection.save(ctx.userId, { session: SESSION })).rejects.toMatchObject({ status: 409 });
    expect(await storedSession(ctx.userId)).toEqual({ session: OTHER });
  });
});

describe("YouMagine pages", () => {
  it("reads a sold design's price and its zip, which the page offers for sale rather than to download", () => {
    const page = youmagineModelFromPage(loadFixtureHtml("youmagine", "paid-page"), PAID_SLUG);
    expect(page?.price).toBe("$20.00");
    expect(page?.files).toEqual([
      {
        name: "606eab52836de_ampro-axial-scx10-ii-ford-f100-super-charger-assembly.zip",
        download: null,
        size: Math.round(1.89 * 1024 ** 2),
      },
    ]);
    expect(page?.meta.license).toEqual({ id: "youmagine-premium", raw: "commercial" });
  });

  it("tells a free design from a giveaway by its licence, both without a price", () => {
    const free = youmagineModelFromPage(loadFixtureHtml("youmagine", "free-page"), FREE_SLUG);
    expect(free?.price).toBeNull();
    expect(free?.meta.license).toEqual({ id: "CC-BY-SA-4.0", raw: "ccbysa" });
    const giveaway = youmagineModelFromPage(loadFixtureHtml("youmagine", "design-page"), SLUG);
    expect(giveaway?.price).toBeNull();
    expect(giveaway?.meta.license).toEqual({ id: "youmagine-premium", raw: "commercial" });
  });

  it("lists no downloads to a visitor, who's asked to sign in for them", () => {
    const page = youmagineModelFromPage(loadFixtureHtml("youmagine", "design-page-visitor"), SLUG);
    expect(page?.signedIn).toBe(false);
    expect(page?.files.map((file) => file.download)).toEqual([null, null]);
  });

  it("reads its featured designs, a sale's new price rather than the old", () => {
    const featured = youmagineFeaturedFromPage(loadFixtureHtml("youmagine", "home-page"));
    expect(featured).toHaveLength(8);
    expect(featured.find((model) => model.slug === "54acc7cc-60a7-469b-a57a-088d3afc94a2")?.price).toBe("$20.00");
    expect(featured.find((model) => model.title === "GOZ")?.price).toBeNull();
  });
});

describe("YouMagine sign-in", () => {
  it("picks its session cookie out of a Cookie header, copied request headers, or its bare value", () => {
    expect(normalizeYoumagineSession(`_session_id=abc; ${COOKIE}=${SESSION}; user.id=x`)).toEqual({
      session: SESSION,
    });
    const lines = `:authority\nyoumagine.com\ncookie\n${COOKIE}=${SESSION}\nuser-agent\nMozilla/5.0`;
    expect(normalizeYoumagineSession(lines)).toEqual({ session: SESSION });
    expect(normalizeYoumagineSession(SESSION)).toEqual({ session: SESSION });
  });

  it("takes nothing that isn't one", () => {
    expect(normalizeYoumagineSession("_session_id=abc; user.expires_at=1")).toBeNull();
    expect(normalizeYoumagineSession(`${COOKIE}=short`)).toBeNull();
    expect(normalizeYoumagineSession("")).toBeNull();
    expect(normalizeYoumagineSession(null)).toBeNull();
  });
});
