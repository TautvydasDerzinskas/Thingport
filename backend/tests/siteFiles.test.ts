import fs from "node:fs";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchOptional,
  planSiteFiles,
  SITE_FILES_MAX_COUNT,
  SiteFilesBudget,
  SiteFilesSession,
  disposeSiteFiles,
  writeWhole,
  type LinkSigner,
  type OfferedFile,
  placesAsked,
} from "../src/import/siteFiles";
import { HttpError } from "../src/utils/fileUtils";
import { siteFilesLimitBytes } from "../src/services/settingsService";
import { IMPORT_EXTRAS_TOTAL_MS, IMPORT_MAX_BYTES } from "../src/config";
import { binary, installFetch, json, ONE_PIXEL_PNG, type FetchStub } from "./providers/support";

vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

// A site's other files: planned on the listing against one budget, fetched as optional downloads that never fail an
// import, and kept as supporting files with where they came from.

const SITE = "https://files.example.com";
const offer = (name: string, size?: number, folder?: string): OfferedFile => ({
  name,
  url: `${SITE}/${encodeURIComponent(name)}`,
  ...(size === undefined ? {} : { size }),
  ...(folder ? { folder } : {}),
});

let stub: FetchStub | null = null;
afterEach(() => {
  stub?.restore();
  stub = null;
});

describe("the limit on a site's files", () => {
  it("is Off, 25, 100 or 500 MB, or the import cap for Any", () => {
    expect(siteFilesLimitBytes("off")).toBe(0);
    expect(siteFilesLimitBytes(25)).toBe(Math.min(25 * 1024 * 1024, IMPORT_MAX_BYTES));
    expect(siteFilesLimitBytes("any")).toBe(IMPORT_MAX_BYTES);
  });

  it("plans within the limit, each offered file fetched or left out once, in the order listed", () => {
    const names = [
      "guide.pdf",
      "Guide.PDF",
      "photo.jpg",
      "setup.exe",
      "scene.fbx",
      "notes.txt",
      "parts.zip",
      ".DS_Store",
    ];
    fc.assert(
      fc.property(
        fc.array(fc.record({ name: fc.constantFrom(...names), size: fc.option(fc.nat(5000), { nil: undefined }) }), {
          maxLength: 30,
        }),
        fc.nat(20_000),
        (files, limit) => {
          // Each at an address of its own, to tell them apart.
          const offered = files.map((file, at) => ({
            ...offer(file.name, file.size, at % 3 ? "docs" : undefined),
            url: `${SITE}/${at}/${file.name}`,
          }));
          const budget = new SiteFilesBudget(limit);
          const { fetch, skipped } = planSiteFiles(offered, budget);
          // Every file is answered once.
          expect(fetch.length + skipped.length).toBe(offered.length);
          // What's planned by its listed size fits.
          const planned = fetch.reduce((sum, file) => sum + (file.size ?? 0), 0);
          expect(planned).toBeLessThanOrEqual(limit);
          expect(budget.left).toBe(limit - planned);
          // In the order listed.
          const order = fetch.map((file) => offered.findIndex((one) => one.url === file.url));
          expect(order).toEqual(order.toSorted((a, b) => a - b));
          // Never two of one kept name in one folder.
          const keys = fetch.map((file) => `${file.folderKept ?? ""}/${file.filename}`.toLowerCase());
          expect(new Set(keys).size).toBe(keys.length);
          // A kind no site file is kept as never is.
          expect(fetch.some((file) => /\.(exe|fbx)$|^\.DS_Store$/.test(file.filename))).toBe(false);
        },
      ),
    );
  });

  it("keeps none while Off, and says why for each", () => {
    const { fetch, skipped } = planSiteFiles([offer("guide.pdf"), offer("setup.exe")], new SiteFilesBudget(0));
    expect(fetch).toEqual([]);
    expect(skipped.map((file) => [file.name, file.reason])).toEqual([
      ["guide.pdf", "off"],
      ["setup.exe", "kind"],
    ]);
  });

  it("keeps a site's licence as the original, beside the one Thingport writes, and a catalogue site's documents only", () => {
    const { fetch } = planSiteFiles([offer("LICENSE.txt"), offer("model.f3d")], new SiteFilesBudget(1000));
    expect(fetch.map((file) => file.filename)).toEqual(["LICENSE (original).txt", "model.f3d"]);
    // A glTF is the design again, in one more format: a catalogue site's model file is kept no more than its CAD file.
    const catalogue = planSiteFiles(
      [offer("guide.pdf"), offer("model.f3d"), offer("model.gltf"), offer("drawing.png")],
      new SiteFilesBudget(1000),
      {
        catalogue: true,
      },
    );
    expect(catalogue.fetch.map((file) => file.filename)).toEqual(["guide.pdf", "drawing.png"]);
    expect(catalogue.skipped.map((file) => [file.name, file.reason])).toEqual([
      ["model.f3d", "kind"],
      ["model.gltf", "kind"],
    ]);
  });

  it("keeps only the first file offered at a place, even one left out, so a restore asks for the one it was", () => {
    const { fetch, skipped } = planSiteFiles(
      [offer("x.pdf", 900), { name: "x.pdf", url: `${SITE}/small-x.pdf`, size: 10 }],
      new SiteFilesBudget(500),
    );
    expect(fetch).toEqual([]);
    expect(skipped.map((file) => [file.name, file.reason])).toEqual([
      ["x.pdf", "limit"],
      ["x.pdf", "same-name"],
    ]);
  });

  it("never asks for a file named as a model file, or one listed as bigger than what's left", () => {
    const { fetch, skipped } = planSiteFiles(
      [offer("body.png", 10), offer("big.pdf", 900), offer("small.pdf", 50)],
      new SiteFilesBudget(100),
      {
        taken: new Set(["/body.png"]),
      },
    );
    expect(fetch.map((file) => file.filename)).toEqual(["small.pdf"]);
    expect(skipped.map((file) => file.reason)).toEqual(["same-name", "limit"]);
  });
});

describe("an optional download", () => {
  it("comes to nothing, and changes nothing, when it's refused, challenged, sent to a sign-in page or not in time", async () => {
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/refused.pdf") return json({ error: "sign in" }, 401);
      if (url.pathname === "/busy.pdf") return json({ error: "slow down" }, 429);
      if (url.pathname === "/edge.pdf")
        return new Response("<html>Sorry, you have been blocked</html>", {
          status: 403,
          headers: { "content-type": "text/html", server: "cloudflare" },
        });
      if (url.pathname === "/forbidden.pdf")
        return new Response("no", { status: 403, headers: { "content-type": "text/plain", server: "cloudflare" } });
      if (url.pathname === "/signin.pdf" || url.pathname === "/page.html")
        return new Response("<html>hi</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      if (url.pathname === "/challenged.pdf")
        return new Response("<html>Just a moment...</html>", { status: 403, headers: { "cf-mitigated": "challenge" } });
      if (url.pathname === "/slow.pdf") return new Promise<Response>(() => undefined);
      return undefined;
    });
    expect(await fetchOptional(`${SITE}/refused.pdf`, "refused.pdf", 1000, 2000)).toBeNull();
    // Sent on to a sign-in page, answered 200.
    expect(await fetchOptional(`${SITE}/signin.pdf`, "signin.pdf", 1000, 2000)).toBeNull();
    // A web page that is the file is kept.
    const page = await fetchOptional(`${SITE}/page.html`, "page.html", 1000, 2000);
    expect(page).toMatchObject({ bytes: 15 });
    if (page && page !== "limit") fs.rmSync(page.path, { force: true });
    // Turned away for coming too often, or challenged: the import asks the site for nothing more.
    expect(await fetchOptional(`${SITE}/challenged.pdf`, "challenged.pdf", 1000, 2000)).toBe("blocked");
    expect(await fetchOptional(`${SITE}/busy.pdf`, "busy.pdf", 1000, 2000)).toBe("blocked");
    expect(await fetchOptional(`${SITE}/edge.pdf`, "edge.pdf", 1000, 2000)).toBe("blocked");
    // The site's own 403 for one file refuses that file only.
    expect(await fetchOptional(`${SITE}/forbidden.pdf`, "forbidden.pdf", 1000, 2000)).toBeNull();
    const started = Date.now();
    expect(await fetchOptional(`${SITE}/slow.pdf`, "slow.pdf", 1000, 150)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("stops at the limit, keeping nothing of a file bigger than what's left", async () => {
    stub = installFetch(async () => binary(Buffer.alloc(5000, 1)));
    expect(await fetchOptional(`${SITE}/big.pdf`, "big.pdf", 1000, 2000)).toBe("limit");
    const small = await fetchOptional(`${SITE}/big.pdf`, "big.pdf", 10_000, 2000);
    expect(small).toMatchObject({ bytes: 5000 });
    if (small && small !== "limit") fs.rmSync(small.path, { force: true });
  });
});

describe("one import's site files", () => {
  it("leaves out a picture that copies a gallery photo byte for byte, and keeps one that differs", async () => {
    const other = Buffer.concat([ONE_PIXEL_PNG, Buffer.from("other")]);
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/same.png" || url.pathname === "/gallery.png") return binary(ONE_PIXEL_PNG, "image/png");
      if (url.pathname === "/other.png") return binary(other, "image/png");
      if (url.pathname === "/guide.pdf") return binary(Buffer.from("%PDF-1.4 guide"));
      return undefined;
    });
    const session = new SiteFilesSession(siteFilesLimitBytes(100));
    session.offer([offer("same.png"), offer("other.png"), offer("guide.pdf", undefined, "docs"), offer("tool.exe")]);
    const { files, skipped } = await session.collect({
      gallery: [{ url: `${SITE}/gallery.png`, filename: "gallery.png" }],
    });
    try {
      expect(files.map((file) => [file.filename, file.folder, file.importedFrom, file.role])).toEqual([
        ["other.png", null, "other.png", "SUPPORTING"],
        ["guide.pdf", "docs", "docs/guide.pdf", "SUPPORTING"],
      ]);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual([
        ["tool.exe", "kind"],
        ["same.png", "gallery"],
      ]);
    } finally {
      await disposeSiteFiles(files);
    }
  });

  it("keeps what fits by the size each came at, and lists a file that didn't come", async () => {
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/a.pdf") return binary(Buffer.alloc(600, 1));
      if (url.pathname === "/b.pdf") return binary(Buffer.alloc(600, 2));
      if (url.pathname === "/gone.pdf") return json({ error: "gone" }, 404);
      return undefined;
    });
    const session = new SiteFilesSession(1000);
    session.offer([offer("gone.pdf"), offer("a.pdf"), offer("b.pdf")]);
    const { files, skipped } = await session.collect();
    try {
      expect(files.map((file) => [file.filename, file.size])).toEqual([["a.pdf", 600]]);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual([
        ["gone.pdf", "fetch"],
        ["b.pdf", "limit"],
      ]);
    } finally {
      await disposeSiteFiles(files);
    }
  });

  it("asks for nothing more once the limit is used up, or once the site turns one away", async () => {
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/a.pdf") return binary(Buffer.alloc(600, 1));
      if (url.pathname === "/busy.pdf") return json({ error: "slow down" }, 429);
      return binary(Buffer.from("%PDF-1.4 page"));
    });
    const full = new SiteFilesSession(600);
    full.offer([offer("a.pdf"), offer("b.pdf")]);
    const kept = await full.collect();
    const blockedSession = new SiteFilesSession(siteFilesLimitBytes(100));
    blockedSession.offer([offer("busy.pdf"), offer("after.pdf")]);
    const blocked = await blockedSession.collect();
    try {
      expect(kept.files.map((file) => file.filename)).toEqual(["a.pdf"]);
      expect(kept.skipped.map((file) => [file.name, file.reason])).toEqual([["b.pdf", "limit"]]);
      expect(blocked.files).toEqual([]);
      expect(blocked.skipped.map((file) => [file.name, file.reason])).toEqual([
        ["busy.pdf", "fetch"],
        ["after.pdf", "fetch"],
      ]);
      expect(stub.calls.map((call) => call.url.pathname)).toEqual(["/a.pdf", "/busy.pdf"]);
    } finally {
      await disposeSiteFiles([...kept.files, ...blocked.files]);
    }
  });

  it("asks a site for its links a few at a time as the files come up, and none once it turns one away", async () => {
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/busy.pdf") return json({ error: "slow down" }, 429);
      return binary(Buffer.from(`%PDF-1.4 ${url.pathname}`));
    });
    const signer = (asked: string[][], refuse = false): LinkSigner => {
      return async (planned) => {
        asked.push(planned.map((file) => file.name));
        if (refuse) throw new HttpError(429, "slow down");
        return new Map(planned.map((file) => [file, `${SITE}/${encodeURIComponent(file.name)}`]));
      };
    };
    const collect = async (names: string[], sign: LinkSigner) => {
      const session = new SiteFilesSession(siteFilesLimitBytes(100));
      session.offer(names.map((name) => ({ name: `${name}.pdf`, url: sign })));
      return session.collect();
    };
    const asked: string[][] = [];
    const all = await collect(["1", "2", "3", "4", "5", "6", "7"], signer(asked));
    const busyAsked: string[][] = [];
    const busy = await collect(["busy", "a", "b", "c", "d", "e", "f"], signer(busyAsked));
    const refusedAsked: string[][] = [];
    const refused = await collect(["a", "b", "c", "d", "e", "f"], signer(refusedAsked, true));
    try {
      expect(asked).toEqual([
        ["1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf"],
        ["6.pdf", "7.pdf"],
      ]);
      expect(all.files).toHaveLength(7);
      // Turned away on the first file: none past the links already in hand is asked for.
      expect(busyAsked).toEqual([["busy.pdf", "a.pdf", "b.pdf", "c.pdf", "d.pdf"]]);
      expect(busy.files).toEqual([]);
      expect(new Set(busy.skipped.map((file) => file.reason))).toEqual(new Set(["fetch"]));
      // The signer itself turned away: it isn't asked again.
      expect(refusedAsked).toEqual([["a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf"]]);
      expect(refused.skipped).toHaveLength(6);
      expect(new Set(refused.skipped.map((file) => file.reason))).toEqual(new Set(["fetch"]));
    } finally {
      await disposeSiteFiles([...all.files, ...busy.files, ...refused.files]);
    }
  });

  it("keeps a sign-in its signer turned down over ordinary errors around it, for a run of restores to stop on", async () => {
    const turnedDown = new HttpError(401, "Printables turned the sign-in down", "printables_session");
    let calls = 0;
    const sign: LinkSigner = async () => {
      calls++;
      throw calls === 2 ? turnedDown : new Error("socket hang up");
    };
    const session = new SiteFilesSession(siteFilesLimitBytes(100));
    session.offer(Array.from({ length: 11 }, (_, at) => ({ name: `${at}.pdf`, url: sign })));
    const { files, refused } = await session.collect();
    // An ordinary error before it and after it: three batches asked, the sign-in the one kept.
    expect(calls).toBe(3);
    expect(files).toEqual([]);
    expect(refused).toBe(turnedDown);
  });

  it("leaves a site's files out when their links don't come in the import's time, telling the signer so", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const signals: AbortSignal[] = [];
      const sign: LinkSigner = (_files, { signal }) => {
        signals.push(signal);
        return new Promise(() => undefined);
      };
      const session = new SiteFilesSession(siteFilesLimitBytes(100));
      session.offer([
        { name: "a.pdf", url: sign },
        { name: "b.pdf", url: sign },
      ]);
      const collecting = session.collect();
      await vi.advanceTimersByTimeAsync(IMPORT_EXTRAS_TOTAL_MS + 1000);
      const { files, skipped } = await collecting;
      expect(files).toEqual([]);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual([
        ["a.pdf", "fetch"],
        ["b.pdf", "fetch"],
      ]);
      // Asked once, for both, and told when the time ran out, so one asking file by file stops.
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for nothing more once fetching the gallery to compare with is turned away", async () => {
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/gallery.png") return json({ error: "slow down" }, 429);
      if (url.pathname === "/photo.png") return binary(Buffer.concat([ONE_PIXEL_PNG, Buffer.from("x")]), "image/png");
      return binary(Buffer.from("%PDF-1.4 page"));
    });
    const session = new SiteFilesSession(siteFilesLimitBytes(100));
    session.offer([offer("photo.png"), offer("after.pdf")]);
    const { files, skipped } = await session.collect({
      gallery: [{ url: `${SITE}/gallery.png`, filename: "gallery.png" }],
    });
    try {
      // The picture in hand is kept; the PDF after it isn't asked for.
      expect(files.map((file) => file.filename)).toEqual(["photo.png"]);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual([["after.pdf", "fetch"]]);
      expect(stub.calls.some((call) => call.url.pathname === "/after.pdf")).toBe(false);
    } finally {
      await disposeSiteFiles(files);
    }
  });

  it("keeps at most 100 files for a model", async () => {
    stub = installFetch(async () => binary(Buffer.from("%PDF-1.4 page")));
    const session = new SiteFilesSession(siteFilesLimitBytes(100));
    session.offer(Array.from({ length: SITE_FILES_MAX_COUNT + 3 }, (_, at) => offer(`page-${at}.pdf`)));
    const { files, skipped } = await session.collect();
    try {
      expect(files).toHaveLength(SITE_FILES_MAX_COUNT);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual(
        [100, 101, 102].map((at) => [`page-${at}.pdf`, "limit"]),
      );
    } finally {
      await disposeSiteFiles(files);
    }
  });

  it("counts a file kept some other way among the 100, and never the model's own", async () => {
    stub = installFetch(async () => binary(Buffer.from("%PDF-1.4 page")));
    const pages = () => Array.from({ length: SITE_FILES_MAX_COUNT }, (_, at) => offer(`page-${at}.pdf`));
    // The model's own beside 100 of the site's: all of them kept.
    const owning = new SiteFilesSession(siteFilesLimitBytes(100), { own: new Set(["own.f3d"]) });
    owning.offer([offer("own.f3d"), ...pages()]);
    const all = await owning.collect();
    // A restore's CAD file the zip brought as a model file, reserved, before 100 of the site's: one of them left out.
    const reserving = new SiteFilesSession(siteFilesLimitBytes(100));
    expect(reserving.reserve(10)).toBe(true);
    reserving.offer(pages());
    const some = await reserving.collect();
    try {
      expect([all.files.length, all.skipped]).toEqual([SITE_FILES_MAX_COUNT + 1, []]);
      expect(some.files).toHaveLength(SITE_FILES_MAX_COUNT - 1);
      expect(some.skipped.map((file) => [file.name, file.reason])).toEqual([["page-99.pdf", "limit"]]);
    } finally {
      await disposeSiteFiles([...all.files, ...some.files]);
    }
  });

  it("reserves no more than 100 files, and says one left out by what was reserved is over the limit, not Off", async () => {
    const many = new SiteFilesSession(siteFilesLimitBytes(100));
    const taken = Array.from({ length: SITE_FILES_MAX_COUNT + 1 }, () => many.reserve(1));
    expect(taken.filter(Boolean)).toHaveLength(SITE_FILES_MAX_COUNT);
    stub = installFetch(async () => binary(Buffer.from("%PDF-1.4 guide")));
    const full = new SiteFilesSession(1000);
    expect(full.reserve(1000)).toBe(true);
    full.offer([offer("guide.pdf")]);
    const { files, skipped } = await full.collect();
    expect(files).toEqual([]);
    expect(skipped.map((file) => [file.name, file.reason])).toEqual([["guide.pdf", "limit"]]);
    expect(stub.calls).toEqual([]);
  });

  it("stops asking once it has downloaded 2.5 times the limit, counting what it read and left out and the gallery's photos", async () => {
    const photo = Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(1000 - ONE_PIXEL_PNG.length)]);
    stub = installFetch(async ({ url }) => {
      if (url.pathname === "/guide.pdf") return binary(Buffer.from("%PDF-1.4 guide"));
      return binary(photo, "image/png");
    });
    const session = new SiteFilesSession(1000);
    // Each picture copies the gallery's photo: read in full, then left out.
    session.offer([offer("a.png"), offer("b.png"), offer("c.png"), offer("guide.pdf")]);
    const { files, skipped } = await session.collect({
      gallery: [{ url: `${SITE}/gallery.png`, filename: "gallery.png" }],
    });
    try {
      expect(files).toEqual([]);
      expect(skipped.map((file) => [file.name, file.reason])).toEqual([
        ["a.png", "gallery"],
        // 1,000 read for a.png and 1,000 for the gallery's photo leave 500: b.png doesn't fit it.
        ["b.png", "limit"],
        ["c.png", "limit"],
        ["guide.pdf", "limit"],
      ]);
      expect(stub.calls.some((call) => call.url.pathname === "/guide.pdf")).toBe(false);
    } finally {
      await disposeSiteFiles(files);
    }
  });
});

describe("the places a restore asks for", () => {
  const asked = (wanted: string[], places: string[]) => Object.fromEntries(placesAsked(new Set(wanted), places));

  it("finds each where it was kept, else the one place that differs by top folders alone", () => {
    expect(asked(["guide.pdf", "Box/README.md"], ["guide.pdf", "Box/README.md", "other.txt"])).toEqual({
      "guide.pdf": "guide.pdf",
      "Box/README.md": "Box/README.md",
    });
    // The zip's own files share fewer top folders now, or more.
    expect(asked(["hinge.f3d", "Box/README.md"], ["CAD/hinge.f3d", "README.md"])).toEqual({
      "CAD/hinge.f3d": "hinge.f3d",
      "README.md": "Box/README.md",
    });
  });

  it("takes the place itself over one a folder apart, and none where two are", () => {
    expect(asked(["notes.txt"], ["Old/notes.txt", "notes.txt"])).toEqual({ "notes.txt": "notes.txt" });
    expect(asked(["notes.txt"], ["A/notes.txt", "B/notes.txt"])).toEqual({});
    // One place two of them could be: whose file it is can't be told.
    expect(asked(["A/README.md", "B/README.md"], ["README.md"])).toEqual({});
    // Only at a folder's edge: "Xnotes.txt" isn't it.
    expect(asked(["notes.txt"], ["Xnotes.txt"])).toEqual({});
  });
});

describe("writing a downloaded chunk", () => {
  // A disk can take part of a chunk without failing: what's left is written until none is, never dropped.
  const handleTaking = (most: number) => {
    const written: number[] = [];
    return {
      written,
      handle: {
        write: async (chunk: Uint8Array, offset = 0, length = chunk.length - offset) => {
          const taken = Math.min(most, length);
          written.push(...chunk.subarray(offset, offset + taken));
          return { bytesWritten: taken, buffer: chunk };
        },
      },
    };
  };

  it("writes all of it, however little each write takes", async () => {
    const { handle, written } = handleTaking(3);
    const chunk = Uint8Array.from({ length: 10 }, (_, i) => i);
    await writeWhole(handle as never, chunk);
    expect(written).toEqual([...chunk]);
  });

  it("fails rather than turning round for ever when a write takes nothing", async () => {
    const { handle } = handleTaking(0);
    await expect(writeWhole(handle as never, Uint8Array.of(1, 2))).rejects.toThrow(/Nothing more/);
  });
});
