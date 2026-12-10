import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { importPrintFromUrl } from "../src/services/importService";
import { printablesWanted, setPrintablesSession } from "../src/providers/printables/session";
import { prisma } from "../src/db";

// Printables import end to end against the public GraphQL API's shapes, with fetch mocked.

const MODEL_ID = "1786545";
const MODEL_URL = `https://www.printables.com/model/${MODEL_ID}-strong-garden-hose-holder`;
const CATEGORY_ID = 42;
const FILE_ID = "7449061";

const ONE_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const MODEL_RESPONSE = {
  data: {
    print: {
      id: MODEL_ID,
      name: "Strong garden hose holder",
      description: "<h4>Mounting</h4><p>4 x M5 or M6 screws</p>",
      user: { id: "4584310", handle: "s0ren", publicUsername: "s0ren", avatarFilePath: "media/auth/avatars/a.png" },
      image: { filePath: "media/prints/cover.jpg" },
      images: [{ filePath: "media/prints/cover.jpg" }, { filePath: "media/prints/gallery-1.jpg" }],
      tags: [{ name: "garden" }, { name: "hose" }],
      category: { id: CATEGORY_ID, name: "Outdoor & Garden" },
      stls: [{ id: FILE_ID, name: "garden-hose-holder.3mf" }],
    },
  },
};

const DOWNLOAD_LINK_RESPONSE = {
  data: {
    getDownloadLink: {
      ok: true,
      errors: null,
      output: { files: [{ id: FILE_ID, link: "https://files.printables.com/media/prints/garden-hose-holder.3mf" }] },
    },
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function pngResponse(): Response {
  return new Response(Buffer.from(ONE_PIXEL_PNG_BASE64, "base64"), {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

function threeMfResponse(): Response {
  return new Response("fake-3mf-bytes", { status: 200, headers: { "content-type": "application/octet-stream" } });
}

function mockPrintablesFetch(overrides?: { modelStatus?: number; modelBody?: unknown }) {
  return vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input, init) => {
    const url = String(input);
    if (url === "https://api.printables.com/graphql/") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (typeof body.query === "string" && body.query.includes("getDownloadLink")) {
        return jsonResponse(200, DOWNLOAD_LINK_RESPONSE);
      }
      return jsonResponse(overrides?.modelStatus ?? 200, overrides?.modelBody ?? MODEL_RESPONSE);
    }
    if (url === "https://files.printables.com/media/prints/garden-hose-holder.3mf") return threeMfResponse();
    if (url === "https://media.printables.com/media/prints/cover.jpg") return pngResponse();
    if (url === "https://media.printables.com/media/prints/gallery-1.jpg") return pngResponse();
    throw new Error(`Unexpected fetch to ${url}`);
  }) as unknown as typeof fetch;
}

describe("importPrintFromUrl -- Printables", () => {
  const app = createApp();
  let userId: string;
  const originalFetch = global.fetch;

  beforeAll(async () => {
    const email = `printables-import-test-${Date.now()}@example.com`;
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Printables Import Test", email, password: "password123" });
    if (res.status !== 200) {
      throw new Error(`Failed to register during test setup: ${res.status} ${JSON.stringify(res.body)}`);
    }
    userId = res.body.user.id;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("returns a clear error when the model doesn't exist / isn't public", async () => {
    global.fetch = mockPrintablesFetch({ modelBody: { data: { print: null } } });
    await expect(importPrintFromUrl(userId, MODEL_URL, { url: MODEL_URL, tags: [] })).rejects.toThrow(
      /could not be found/i,
    );
  });

  it("imports a model's files as plates, matches category, and attaches metadata + images", async () => {
    const category = await prisma.category.create({
      data: {
        userId,
        name: "Printables Tests",
        kind: "category",
        tags: [],
        siteIds: {
          create: [1, CATEGORY_ID, 2].map((id, position) => ({ provider: "printables", siteId: String(id), position })),
        },
      },
    });

    global.fetch = mockPrintablesFetch();

    const result = await importPrintFromUrl(userId, MODEL_URL, { url: MODEL_URL, tags: [] });

    expect(result.alreadyImported).toBe(false);
    expect(result.print.title).toBe("Strong garden hose holder");
    expect(result.print.creator).toBe("s0ren");
    expect(result.print.sourceProvider).toBe("printables");
    expect(result.print.sourceExternalId).toBe(MODEL_ID);
    expect(result.print.notes).toContain("Mounting");
    expect(result.print.tags.toSorted()).toEqual(["Garden", "Hose"]);
    expect(result.print.categoryId).toBe(category.id);

    expect(result.plates.map((p) => p.filename)).toEqual(["garden-hose-holder.3mf"]);

    expect(result.author).toBeTruthy();
    expect(result.author?.name).toBe("s0ren");
    expect(result.author?.provider).toBe("printables");
    expect(result.author?.externalId).toBe("4584310");

    expect(result.previewImages.length).toBeGreaterThanOrEqual(2);
  });

  // A designer can put a model's files in folders on its Files tab, often its variants: each file keeps its own.
  it("keeps the folder each file is in on Printables", async () => {
    const folderModel = "1482294";
    const url = `https://www.printables.com/model/${folderModel}-charger-cable-organizer`;
    const stls = [
      { id: "11", name: "Lid.stl", folder: "USB C version  20mm" },
      { id: "12", name: "Lid.stl", folder: "USB A+B version 30mm" },
      { id: "13", name: "Box.stl", folder: null },
    ];
    global.fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input, init) => {
      const target = String(input);
      if (target === "https://api.printables.com/graphql/") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.query.includes("getDownloadLink")) {
          const files = stls.map((file) => ({
            id: file.id,
            link: `https://files.printables.com/media/${file.id}.stl`,
          }));
          return jsonResponse(200, { data: { getDownloadLink: { ok: true, errors: null, output: { files } } } });
        }
        return jsonResponse(200, {
          data: { print: { ...MODEL_RESPONSE.data.print, id: folderModel, name: "Charger Cable Organizer", stls } },
        });
      }
      if (target.startsWith("https://files.printables.com/media/")) return new Response("solid x endsolid");
      if (target.startsWith("https://media.printables.com/")) return pngResponse();
      throw new Error(`Unexpected fetch to ${target}`);
    }) as unknown as typeof fetch;

    const result = await importPrintFromUrl(userId, url, { url, tags: [] });
    expect(result.plates.map((plate) => [plate.folder, plate.filename])).toEqual([
      ["USB C version 20mm", "Lid.stl"],
      ["USB A+B version 30mm", "Lid.stl"],
      [null, "Box.stl"],
    ]);
  });

  it("dedupes a re-import of the same model instead of hitting the API again", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => {
      throw new Error("No network call should happen for an already-imported model");
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await importPrintFromUrl(userId, MODEL_URL, { url: MODEL_URL, tags: [] });

    expect(result.alreadyImported).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Printables gives a model's files only to a signed-in user, or a browser that passed its Turnstile check.
  it("asks for a sign-in without one, has Grab renew the browser's, and imports with it", async () => {
    const modelId = "1786599";
    const url = `https://www.printables.com/model/${modelId}`;
    const token = [
      Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
      "c2ln",
    ].join(".");
    const sentWith: (string | null)[] = [];
    global.fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input, init) => {
      const target = String(input);
      if (target === "https://api.printables.com/graphql/") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (!body.query.includes("getDownloadLink")) {
          return jsonResponse(200, { data: { print: { ...MODEL_RESPONSE.data.print, id: modelId } } });
        }
        const auth = new Headers(init?.headers).get("authorization");
        sentWith.push(auth);
        if (!auth) {
          return jsonResponse(200, {
            data: {
              getDownloadLink: {
                ok: false,
                errors: [{ field: "non_field_error", messages: ["turnstile_verification_failed"], code: "general" }],
                output: null,
              },
            },
          });
        }
        return jsonResponse(200, DOWNLOAD_LINK_RESPONSE);
      }
      if (target === "https://files.printables.com/media/prints/garden-hose-holder.3mf") return threeMfResponse();
      if (target.startsWith("https://media.printables.com/")) return pngResponse();
      throw new Error(`Unexpected fetch to ${target}`);
    }) as unknown as typeof fetch;

    try {
      expect(await printablesWanted(userId)).toBe(false);
      await expect(importPrintFromUrl(userId, url, { url, tags: [] })).rejects.toMatchObject({
        status: 400,
        code: "printables_session",
        message: expect.stringContaining("signed-in users"),
      });
      expect(await printablesWanted(userId)).toBe(true);

      // Grab sends the renewed one: nothing more is wanted, and the retry goes as the user.
      await setPrintablesSession(userId, token);
      expect(await printablesWanted(userId)).toBe(false);
      const result = await importPrintFromUrl(userId, url, { url, tags: [] });
      expect(result.plates.map((plate) => plate.filename)).toEqual(["garden-hose-holder.3mf"]);
      expect(sentWith).toEqual([null, `Bearer ${token}`]);
    } finally {
      await setPrintablesSession(userId, null);
    }
  });
});
