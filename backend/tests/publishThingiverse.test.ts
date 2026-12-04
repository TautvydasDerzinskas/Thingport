import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { thingiverseTiming } from "../src/providers/thingiverse/publish";
import { withModel } from "../src/modelFiles/lane";
import { resolvePlateFilePath } from "../src/services/printCreation";
import { previewImagePath } from "../src/services/previewImageService";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";

/** What opening a file to send throws instead, when set: as another Node release says it, say. */
const opening = vi.hoisted(() => ({ fails: null as ((file: string) => Error | null) | null }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    openAsBlob: (file: string, options?: { type?: string }) => {
      const failure = opening.fails?.(file);
      if (failure) throw failure;
      return real.openAsBlob(file, options);
    },
  };
});

// Publishing to Thingiverse against its recorded answers: its official API as the user's own app's sign-in has it,
// and the storage form its files go up to. The real site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const pace = { ...thingiverseTiming };
const TOKEN = "0123456789abcdef0123456789abcdef";
const THING = 7445168;

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

type Call = { method: string; path: string; body: unknown; auth: string | null };
const calls: Call[] = [];
/** Each file posted to the storage form: its fields in order, its name, and whether a sign-in went with it. */
const posted: { fields: string[]; file: string | null; auth: string | null }[] = [];
let account = "maker";
let fileNumber = 0;
/** What its publish call answers, and whether the Thing then reads as published. */
let publishAnswer: "ok" | "errors" = "ok";
let isPublished = 1;
/** How many of the next signed-in calls it turns down, or answers out of reach. */
let turnDown = 0;
let outOfReach = 0;
/** Where it says a file goes up to, and is finalized at. */
let storage = "https://www.thingiverse.com/upload_file_storage";
let finalizeHost = "https://api.thingiverse.com";
/** Run once, as the next upload is handed its form. */
let onFileForm: (() => Promise<void>) | null = null;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    const headers = new Headers(init?.headers);
    if (url.pathname === "/upload_file_storage") {
      const form = init?.body as FormData;
      posted.push({
        fields: [...form.keys()],
        file: (form.get("file") as File | null)?.name ?? null,
        auth: headers.get("authorization"),
      });
      return json({ ok: "ok" });
    }
    if (url.hostname !== "api.thingiverse.com") return new Response("not here", { status: 404 });
    const method = init?.method ?? "GET";
    const raw = typeof init?.body === "string" ? init.body : null;
    const body = raw && headers.get("content-type")?.includes("json") ? JSON.parse(raw) : raw;
    // Reads for the sign-in come with the token in the address.
    const signIn = headers.get("authorization") ?? (url.searchParams.get("access_token") ? "query" : null);
    calls.push({ method, path: url.pathname, body, auth: signIn });
    if (url.pathname === "/users/me") return json({ id: 1, name: account });
    if (turnDown > 0) {
      turnDown--;
      return json({ error: "Unauthorized", code: 401 }, 401);
    }
    if (outOfReach > 0) {
      outOfReach--;
      return json({ error: "Bad gateway" }, 502);
    }
    if (url.pathname === "/categories") {
      return json([
        { id: 73, name: "3D Printing", slug: "3d-printing" },
        { id: 62, name: "Household", slug: "household" },
      ]);
    }
    if (url.pathname === "/categories/3d-printing") {
      return json({ name: "3D Printing", children: [{ id: 128, name: "3D Printer Parts", slug: "3d-printer-parts" }] });
    }
    if (url.pathname === "/categories/household") return json({ name: "Household", children: [] });
    if (url.pathname === "/things" && method === "POST") {
      const { name } = body as { name: string };
      if (!name.trim()) return json({ error: "Name can't be blank" }, 400);
      return json({ id: THING, name, is_wip: 1, is_published: 0 });
    }
    if (url.pathname === `/things/${THING}/files` && method === "POST") {
      const hook = onFileForm;
      onFileForm = null;
      await hook?.();
      const n = ++fileNumber;
      return json({
        action: storage,
        fields: {
          AWSAccessKeyId: "key",
          key: `uploads/${n}/${(body as { filename: string }).filename}`,
          policy: "p",
          signature: "s",
          success_action_redirect: `${finalizeHost}/files/${n}/finalize`,
        },
      });
    }
    const finalized = /^\/files\/(\d+)\/finalize$/.exec(url.pathname);
    if (finalized) return json({ id: 9000 + Number(finalized[1]), name: "file" });
    if (url.pathname.startsWith(`/things/${THING}/images/`) && method === "PATCH") return json({ ok: "ok" });
    if (url.pathname === `/things/${THING}/publish`) {
      return publishAnswer === "errors"
        ? json({ errors: ["You need to add at least one file"] }, 400)
        : json({ id: THING, is_published: 1 });
    }
    if (url.pathname === `/things/${THING}`) return json({ id: THING, is_published: isPublished, is_wip: 0 });
    return json({ error: "not here" }, 404);
  }) as unknown as typeof fetch;
}

/** The user's model: an STL, and a picture of its own. */
async function model(): Promise<string> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .attach("files", Buffer.from("solid coin\nendsolid coin"), `coin-${stamp}.stl`);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  const picture = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#cc3366" } })
    .png()
    .toBuffer();
  expect(
    (await request(app).post(`/api/print/${printId}/preview-images`).set(auth()).attach("files", picture, "photo.png"))
      .status,
  ).toBe(200);
  await prisma.print.update({
    where: { id: printId },
    data: {
      title: "Shopping cart coin",
      notes: "A **coin** for carts.\n\n![render](/api/print/x/images/y)",
      tags: ["coin", "cart"],
    },
  });
  return printId;
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/thingiverse`).set(auth());
const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/thingiverse`).set(auth()).send(body);

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return { ...prepared.input, category_id: "128", license: "CC-BY-NC-4.0", ...changes };
}

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const connect = () =>
  request(app).patch("/api/providers/thingiverse/connection/publish").set(auth()).send({ token: TOKEN });
const made = () => calls.filter((c) => c.method === "POST" && c.path === "/things");
/** Stops the model's run that's going: a hook set before the run starts finds it so, as its start sets it going. */
const stopRunOf = async (printId: string) =>
  cancelPublishJob(
    userId,
    (await prisma.publishJob.findFirstOrThrow({ where: { printId, status: { in: ["running", "reviewing"] } } })).id,
  );
const at = (method: string, path: string | RegExp) =>
  calls.filter((c) => c.method === method && (typeof path === "string" ? c.path === path : path.test(c.path)));

describe("publishing a model to Thingiverse", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Thingiverse publisher", email: `tvp-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(thingiverseTiming, { paceMs: 0, publishedWaitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    posted.length = 0;
    fileNumber = 0;
    account = "maker";
    publishAnswer = "ok";
    isPublished = 1;
    turnDown = 0;
    outOfReach = 0;
    storage = "https://www.thingiverse.com/upload_file_storage";
    finalizeHost = "https://api.thingiverse.com";
    onFileForm = null;
    opening.fails = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    // The user's own app's sign-in.
    const connected = await connect();
    if (connected.status !== 200) throw new Error(`Couldn't connect: ${connected.status}`);
    calls.length = 0;
  });

  afterAll(async () => {
    const open = await prisma.publishJob.findMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    });
    for (const job of open) await cancelPublishJob(job.userId, job.id);
    await kickPublishRunner();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
    Object.assign(thingiverseTiming, pace);
  });

  it("starts the wizard from the model's files, with Thingiverse's licences and categories", async () => {
    const printId = await model();
    const res = await form(printId);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.input).toMatchObject({ title: "Shopping cart coin", source: "original", visibility: "draft" });
    expect(res.body.options.licenses).toEqual([
      "CC-BY-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-NC-ND-4.0",
      "CC0-1.0",
      "GPL-3.0",
      "LGPL-3.0",
      "BSD-2-Clause",
    ]);
    expect(res.body.options.categories).toEqual([
      { id: "73", name: "3D Printing", parent_id: null },
      { id: "128", name: "3D Printer Parts", parent_id: "73" },
      { id: "62", name: "Household", parent_id: null },
    ]);
    // Read with the user's own sign-in, and kept for a day after.
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
    calls.length = 0;
    await form(printId);
    expect(calls).toEqual([]);

    // Imports may go with an admin's App Token; publishing needs the user's own account.
    await request(app).patch("/api/providers/thingiverse/connection/publish").set(auth()).send({ token: null });
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("leaves it unpublished on Thingiverse with its files and pictures, and adds no link for it", async () => {
    const printId = await model();
    const res = await start(printId, await answers(printId));
    expect(res.status).toBe(202);
    const job = await finish(res.body.id);
    expect(job).toMatchObject({ status: "done", url: `https://www.thingiverse.com/thing:${THING}/edit` });

    expect(made()).toHaveLength(1);
    expect(made()[0].body).toEqual({
      name: "Shopping cart coin",
      license: "cc-nc",
      // Made with its category's name.
      category: "3D Printer Parts",
      // As Markdown, without the picture Thingiverse can't reach.
      description: "A **coin** for carts.",
      tags: ["coin", "cart"],
    });
    // The picture, then the model file, each through the storage form, its fields first and no sign-in with it.
    expect(at("POST", `/things/${THING}/files`).map((c) => c.body)).toEqual([
      { filename: "picture-1.jpg" },
      { filename: `coin-${stamp}.stl` },
    ]);
    expect(posted).toHaveLength(2);
    expect(posted.every((p) => p.fields.at(-1) === "file" && p.fields.includes("policy") && !p.auth)).toBe(true);
    // Each finalized on its API with that form's fields, as the user.
    const finalized = at("POST", /^\/files\/\d+\/finalize$/);
    expect(finalized).toHaveLength(2);
    expect(finalized.every((c) => c.auth === `Bearer ${TOKEN}` && String(c.body).includes("policy=p"))).toBe(true);
    // The picture is its cover.
    expect(at("PATCH", /\/images\//)).toEqual([
      expect.objectContaining({ path: `/things/${THING}/images/9001`, body: { rank: 0, featured: true } }),
    ]);
    expect(at("POST", `/things/${THING}/publish`)).toEqual([]);
    expect(await prisma.printSiteLink.count({ where: { printId } })).toBe(0);
  });

  it("publishes it and keeps its page as a link, waiting while it doesn't read as published yet", async () => {
    const printId = await model();
    isPublished = 0;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing", step: "reviewing" });
    isPublished = 1;
    expect(await finish(id)).toMatchObject({ status: "done", url: `https://www.thingiverse.com/thing:${THING}` });
    // Nothing sent twice.
    expect(made()).toHaveLength(1);
    expect(at("POST", `/things/${THING}/files`)).toHaveLength(2);
    expect(at("POST", `/things/${THING}/publish`)).toHaveLength(1);
    const links = await prisma.printSiteLink.findMany({ where: { printId } });
    expect(links.map((l) => [l.provider, l.externalId, l.addedBy])).toEqual([["thingiverse", `${THING}`, "publish"]]);
  });

  it("says why Thingiverse turned it down, its unpublished Thing the run's link", async () => {
    const printId = await model();
    publishAnswer = "errors";
    const job = await finish((await start(printId, await answers(printId, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "site-refused", message: "You need to add at least one file" },
      url: `https://www.thingiverse.com/thing:${THING}/edit`,
    });
    expect(await prisma.printSiteLink.count({ where: { printId } })).toBe(0);
  });

  it("names a Thing it remixes as its ancestor, and credits any other original in its description", async () => {
    const printId = await model();
    const remix = await start(
      printId,
      await answers(printId, { source: "remix", original_url: "https://www.thingiverse.com/thing:763622" }),
    );
    expect((await finish(remix.body.id)).status).toBe("done");
    expect(made()[0].body).toMatchObject({ is_remix: true, ancestors: [763622], description: "A **coin** for carts." });

    // A model from another site: a remix of its page there, under what its licence allows.
    calls.length = 0;
    await prisma.print.update({
      where: { id: printId },
      data: {
        sourceProvider: "printables",
        sourceExternalId: `${stamp}`,
        license: { id: "CC-BY-4.0", source: "provider", provider: "printables", v: 1 },
      },
    });
    const prepared = (await form(printId)).body;
    expect(prepared.source_licenses).toEqual({ remix: ["CC-BY-4.0"] });
    expect(prepared.input).toMatchObject({ source: "remix", license: "CC-BY-4.0" });
    const other = await finish((await start(printId, await answers(printId, { license: "CC-BY-4.0" }))).body.id);
    expect(other.status).toBe("done");
    const body = made()[0].body as Record<string, unknown>;
    expect(body.description).toBe(`A **coin** for carts.\n\nRemix of ${prepared.input.original_url}`);
    expect(body).not.toHaveProperty("ancestors");
  });

  it("ends a run Thingiverse turned the sign-in down on, and says so on its tile", async () => {
    const printId = await model();
    const body = await answers(printId);
    turnDown = 1;
    const job = await finish((await start(printId, body)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "not-signed-in" } });
    const status = await request(app).get("/api/providers/thingiverse/connection/publish").set(auth());
    expect(status.body).toMatchObject({ status: "expired", account: "maker" });
  });

  it("tries again while Thingiverse is out of reach, sending nothing twice", async () => {
    const printId = await model();
    // Out of reach as the model file is finalized: the picture, sent already, isn't sent again.
    let finalizes = 0;
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/finalize") && ++finalizes === 2) outOfReach = 1;
      return site(input, init);
    }) as unknown as typeof fetch;
    const id = (await start(printId, await answers(printId))).body.id;
    // The first try fails and is put back; the next one goes on.
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done" });
    expect(at("POST", `/things/${THING}/files`).map((c) => c.body)).toEqual([
      { filename: "picture-1.jpg" },
      { filename: `coin-${stamp}.stl` },
      { filename: `coin-${stamp}.stl` },
    ]);
    expect(made()).toHaveLength(1);
  });

  it("sends no file to an address off its site, nor its sign-in off its API", async () => {
    const printId = await model();
    storage = "https://storage.example.com/upload";
    const offSite = await finish((await start(printId, await answers(printId))).body.id);
    expect(offSite).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(posted).toEqual([]);

    storage = "https://www.thingiverse.com/upload_file_storage";
    finalizeHost = "https://www.thingiverse.com";
    const other = await model();
    const offApi = await finish((await start(other, await answers(other))).body.id);
    expect(offApi).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(posted).toEqual([]);
  });

  it("sends no file once a Stop came as Thingiverse handed out its form", async () => {
    const printId = await model();
    onFileForm = async () => {
      const run = await prisma.publishJob.findFirstOrThrow({ where: { printId, status: "running" } });
      await cancelPublishJob(userId, run.id);
    };
    const id = (await start(printId, await answers(printId))).body.id;
    expect(await finish(id)).toMatchObject({ status: "cancelled" });
    expect(posted).toEqual([]);
  });

  it("sends a file from where it is now, though it moved as the run went", async () => {
    const printId = await model();
    // As Thingiverse hands out the model file's own form, the file moves in a turn of its lane (a relocation, say), its
    // row with it.
    onFileForm = async () => {
      onFileForm = () =>
        withModel(printId, "move", async () => {
          const plate = await prisma.plate.findFirstOrThrow({ where: { printId } });
          const from = resolvePlateFilePath(plate);
          if (!from) throw new Error("No plate file to move");
          const storagePath = join(dirname(plate.storagePath), `moved-${basename(plate.storagePath)}`);
          await fs.promises.rename(from, join(dirname(from), basename(storagePath)));
          await prisma.plate.update({ where: { id: plate.id }, data: { storagePath } });
        });
    };
    const id = (await start(printId, await answers(printId))).body.id;
    expect(await finish(id)).toMatchObject({ status: "done" });
    // Sent from there at once, with no try lost.
    expect(posted.map((p) => p.file)).toEqual(["picture-1.jpg", `coin-${stamp}.stl`]);
    expect(at("POST", `/things/${THING}/files`)).toHaveLength(2);
  });

  /** The model's picture's file. */
  const pictureFile = async (printId: string) => {
    const picture = await prisma.previewImage.findFirstOrThrow({ where: { printId } });
    const print = await prisma.print.findUniqueOrThrow({ where: { id: printId } });
    return previewImagePath(picture.id, print.assetsPath);
  };

  it("tries again with a file it couldn't open as it went up, however Node says it's gone", async () => {
    // As this Node says it (ENOENT), and as Node 24.0 did, an argument it couldn't open.
    const node24 = () => Object.assign(new TypeError("Unable to open file as blob"), { code: "ERR_INVALID_ARG_VALUE" });
    for (const says of [null, node24]) {
      calls.length = 0;
      posted.length = 0;
      const printId = await model();
      const file = await pictureFile(printId);
      opening.fails = says && ((opened) => (fs.existsSync(opened) ? null : says()));
      // Gone as its form is handed out, and back by the next try's.
      onFileForm = async () => {
        await fs.promises.rename(file, `${file}.away`);
        onFileForm = () => fs.promises.rename(`${file}.away`, file);
      };
      const id = (await start(printId, await answers(printId))).body.id;
      await kickPublishRunner();
      expect(await finish(id)).toMatchObject({ status: "done" });
      expect(posted.map((p) => p.file)).toEqual(["picture-1.jpg", `coin-${stamp}.stl`]);
      expect(made()).toHaveLength(1);
    }
  });

  it("doesn't try again with a file that's there but it can't read", async () => {
    const printId = await model();
    const file = await pictureFile(printId);
    opening.fails = (opened) =>
      opened === file ? Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }) : null;
    const id = (await start(printId, await answers(printId))).body.id;
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "failed" });
    expect(at("POST", `/things/${THING}/files`)).toHaveLength(1);
    expect(posted).toEqual([]);
  });

  it("asks for no more of its categories once a Stop came", async () => {
    const printId = await model();
    const body = await answers(printId);
    // Read again by the run, and stopped as it reads the first page.
    thingiverseTiming.categoriesMs = 0;
    let stoppedAt = -1;
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const run = await prisma.publishJob.findFirst({ where: { printId, status: "running" } });
      if (run && new URL(String(input)).pathname === "/categories") {
        await cancelPublishJob(userId, run.id);
        stoppedAt = calls.length;
      }
      return site(input, init);
    }) as unknown as typeof fetch;
    try {
      const id = (await start(printId, body)).body.id;
      expect(await finish(id)).toMatchObject({ status: "cancelled" });
      expect(stoppedAt).toBeGreaterThanOrEqual(0);
      expect(calls.slice(stoppedAt).filter((c) => /^\/categories\/./.test(c.path))).toEqual([]);
      expect(made()).toEqual([]);
    } finally {
      thingiverseTiming.categoriesMs = pace.categoriesMs;
    }
  });

  it("sends nothing more once the user signed in to another account part way through", async () => {
    const printId = await model();
    isPublished = 0;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    account = "SomeoneElse";
    expect((await connect()).status).toBe(200);
    calls.length = 0;
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "other-account" } });
    expect(calls).toEqual([]);
  });

  it("tries again when the connection drops as an answer comes in", async () => {
    const printId = await model();
    let dropped = 0;
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH" && String(input).includes("/images/") && !dropped++) {
        const cut = new ReadableStream({ start: (controller) => controller.error(new Error("connection reset")) });
        return new Response(cut, { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return site(input, init);
    }) as unknown as typeof fetch;
    const id = (await start(printId, await answers(printId))).body.id;
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done" });
    expect(dropped).toBe(2);
    expect(made()).toHaveLength(1);
  });

  it("keeps its page as the run's link once Thingiverse took the publish call, though the run then stops", async () => {
    const printId = await model();
    isPublished = 0;
    const page = `https://www.thingiverse.com/thing:${THING}`;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing", url: page });
    await cancelPublishJob(userId, id);
    expect((await request(app).get(`/api/publish-jobs/${id}`).set(auth())).body).toMatchObject({
      status: "cancelled",
      url: page,
    });
    const links = await prisma.printSiteLink.findMany({ where: { printId } });
    expect(links.map((l) => [l.provider, l.externalId])).toEqual([["thingiverse", `${THING}`]]);
  });

  it("doesn't make its Thing again when the answer to making it was lost, but asks the user to look", async () => {
    const printId = await model();
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const res = await site(input, init);
      // Made there, but its answer lost on the way.
      if (init?.method === "POST" && new URL(String(input)).pathname === "/things")
        return new Response("", { status: 502 });
      return res;
    }) as unknown as typeof fetch;
    const id = (await start(printId, await answers(printId))).body.id;
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "made-unknown" } });
    expect(made()).toHaveLength(1);

    // Nor when a run was cut short as it went, and comes back to it.
    global.fetch = site;
    const first = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    const resumed = await prisma.publishJob.create({
      data: {
        userId,
        printId,
        provider: "thingiverse",
        input: JSON.parse(JSON.stringify(first.input)),
        state: { making: true },
      },
    });
    calls.length = 0;
    expect(await finish(resumed.id)).toMatchObject({ status: "failed", error: { code: "made-unknown" } });
    expect(made()).toEqual([]);
  });

  it("keeps its draft as the run's link when a Stop came as Thingiverse made it", async () => {
    const printId = await model();
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "POST" && new URL(String(input)).pathname === "/things") await stopRunOf(printId);
      return site(input, init);
    }) as unknown as typeof fetch;
    const id = (await start(printId, await answers(printId))).body.id;
    expect(await finish(id)).toMatchObject({
      status: "cancelled",
      url: `https://www.thingiverse.com/thing:${THING}/edit`,
    });
    expect(made()).toHaveLength(1);
  });

  it("doesn't look at the Thing again once a Stop came", async () => {
    const printId = await model();
    isPublished = 0;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    calls.length = 0;
    // Its look waits its turn: a Stop as it waits sends nothing.
    thingiverseTiming.paceMs = 400;
    try {
      const pass = kickPublishRunner();
      for (let i = 0; i < 100; i++) {
        const job = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
        if (job.status === "running") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await cancelPublishJob(userId, id);
      await pass;
    } finally {
      thingiverseTiming.paceMs = 0;
    }
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).status).toBe("cancelled");
    expect(at("GET", `/things/${THING}`)).toEqual([]);
  });

  it("keeps its page when a Stop came as Thingiverse took the publish call", async () => {
    const printId = await model();
    const page = `https://www.thingiverse.com/thing:${THING}`;
    const site = global.fetch;
    global.fetch = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith(`/things/${THING}/publish`)) await stopRunOf(printId);
      return site(input, init);
    }) as unknown as typeof fetch;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "cancelled", url: page });
    const links = await prisma.printSiteLink.findMany({ where: { printId } });
    expect(links.map((l) => [l.provider, l.externalId])).toEqual([["thingiverse", `${THING}`]]);
  });

  it("makes no Thing for a description that's only pictures Thingiverse can't reach", async () => {
    const printId = await model();
    const pictures = { description: "![render](/api/print/x/images/y)" };
    const res = await start(printId, await answers(printId, pictures));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION_PICTURES_ONLY"]);
    // Nor a run that comes with one all the same (queued before the wizard held it back).
    const queued = await prisma.publishJob.create({
      data: { userId, printId, provider: "thingiverse", input: await answers(printId, pictures) },
    });
    expect(await finish(queued.id)).toMatchObject({ status: "failed", error: { code: "no-description" } });
    expect(made()).toEqual([]);
  });

  it("goes on past a file that went up before it was removed here", async () => {
    const printId = await model();
    isPublished = 0;
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await prisma.plate.deleteMany({ where: { printId } });
    isPublished = 1;
    expect(await finish(id)).toMatchObject({ status: "done", url: `https://www.thingiverse.com/thing:${THING}` });
    expect(at("POST", `/things/${THING}/files`)).toHaveLength(2);
  });
});
