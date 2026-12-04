import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import fs from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { crealitycloudReviewTiming } from "../src/providers/crealitycloud/publish";
import { crealitycloudThreeMfRules } from "../src/providers/crealitycloud/threeMfRules";
import { fixThreeMf } from "../src/services/threeMfCheck";
import { setUserCrealitycloudSession } from "../src/providers/crealitycloud/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import { withInlay } from "./helpers/inlay";
import { moveModelOnFirstFile } from "./helpers/publishMove";

/** What the 3MF check does: the real one, unless a test puts something around it. */
const checker = vi.hoisted(() => ({ around: null as null | ((src: string) => Promise<void>) }));
vi.mock("../src/services/threeMfCheck", async (original) => {
  const real = await original<typeof import("../src/services/threeMfCheck")>();
  return {
    ...real,
    fixThreeMf: async (...args: Parameters<typeof real.fixThreeMf>) => {
      const result = await real.fixThreeMf(...args);
      await checker.around?.(args[0]);
      return result;
    },
  };
});

// Publishing to Creality Cloud against its recorded answers: what its upload page (/create-model) calls on its API,
// and its Aliyun storage. The real site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...crealitycloudReviewTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** Every API call, by path, with its body; every file put in storage, with how it was sent. */
const calls: { path: string; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; signed: boolean; guarded: boolean; token: string; bytes: Buffer }[] = [];
/** The model's review as it's looked at: each look takes the next, the last one staying. */
let reviews: number[] = [];
/** Where its storage says to put files. */
let endpoint = "oss-accelerate.aliyuncs.com";
/** Whether it turns down a further print profile. */
let refuseProfile = false;
/** Whether its storage fails the next run's second 3MF once (a 503). */
let failSecondThreeMf = false;
/** A request whose answer is lost though the site did it: the model's making, or a further profile's adding. */
let lose: "create" | "profile" | "create-unsent" | "profile-unsent" | null = null;
/** What it has made for the user, as its lists give them. */
const made: { models: Record<string, unknown>[]; profiles: Record<string, unknown>[] } = { models: [], profiles: [] };
const seconds = () => Math.floor(Date.now() / 1000);
/** Whether a Stop comes as its storage is looked up, or as the model is made. */
let stopOnStorage = false;
let stopOnCreate = false;
/** Whether a Stop comes as the model's profiles or the user's models are listed. */
let stopOnProfiles = false;
let stopOnModels = false;
/** Whether its storage refuses every file (a 403 with an XML body), and whether that body was let go. */
let refuseUploads = false;
let refusalReleased = false;
/** Every host asked that's neither the site nor its storage. */
const strays: string[] = [];
/** How long its upload keys last, in seconds, and how many it has handed out. */
let keyLife = 2400;
let keysGiven = 0;
/** Whether a Stop comes as fresh upload keys are asked for. */
let stopOnRenewal = false;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    if (url.hostname.endsWith(".aliyuncs.com")) {
      if (refuseUploads) {
        const body = new ReadableStream({
          start: (controller) =>
            controller.enqueue(new TextEncoder().encode("<Error><Code>AccessDenied</Code></Error>")),
          cancel: () => {
            refusalReleased = true;
          },
        });
        return new Response(body, { status: 403, headers: { "content-type": "application/xml" } });
      }
      const headers = new Headers(init?.headers);
      if (
        failSecondThreeMf &&
        url.pathname.startsWith("/3mf/") &&
        puts.filter((p) => p.key.startsWith("3mf/")).length === 1
      ) {
        failSecondThreeMf = false;
        return new Response("busy", { status: 503 });
      }
      puts.push({
        host: url.hostname,
        key: url.pathname.slice(1),
        signed:
          /^OSS [^:]+:.+/.test(headers.get("authorization") ?? "") && Boolean(headers.get("x-oss-security-token")),
        guarded: Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher),
        token: headers.get("x-oss-security-token") ?? "",
        bytes: Buffer.from(init?.body as Uint8Array),
      });
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== "www.crealitycloud.com") {
      strays.push(url.hostname);
      return new Response("not here", { status: 404 });
    }
    const path = url.pathname.replace(/^\/api\/cxy/, "");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, body });
    const ok = (result: unknown) => json({ code: 0, msg: "ok", result });
    switch (path) {
      case "/v2/common/getOssInfo":
        if (stopOnStorage) {
          stopOnStorage = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        return ok({
          info: {
            endpoint,
            image: { bucket: "pic2-creality", cdnHost: "https://pic2-cdn.creality.com/", prefixPath: "model" },
            internal: { bucket: "internal-creality-usa", cdnHost: "", prefixPath: "model" },
          },
        });
      case "/account/v2/getAliyunInfo":
        if (stopOnRenewal && keysGiven === 1) {
          stopOnRenewal = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        return ok({
          aliyunInfo: {
            accessKeyId: "key",
            secretAccessKey: "secret",
            sessionToken: `sts-${++keysGiven}`,
            lifeTime: keyLife,
          },
        });
      case "/v2/printer3mf/list":
        return ok({
          list: [
            { name: "K1C", internalName: "K1C" },
            { name: "K1", internalName: "CR-K1" },
          ],
        });
      case "/v3/model/modelGroupCreate": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const groupName = (body.groupItem as { groupName?: string }).groupName;
        made.models.unshift({ id: "6b0d82bd534ac027508d20f2", groupName, createTime: seconds() });
        // Its first profile, which the model's profiles list too.
        const first = body.model3mf as { size?: number; secondName?: string };
        made.profiles.push({ id: "first", size: first.size, secondName: first.secondName, createTime: seconds() });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ groupItem: { id: "6b0d82bd534ac027508d20f2" } });
      }
      case "/v3/model/listUploadPage":
        if (stopOnModels) {
          stopOnModels = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        return ok({ list: made.models, count: made.models.length });
      case "/v3/model/3mfList": {
        if (stopOnProfiles) {
          stopOnProfiles = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const size = Number(body.pageSize);
        const from = (Number(body.page) - 1) * size;
        return ok({ list: made.profiles.slice(from, from + size), count: made.profiles.length });
      }
      case "/v3/model/upload3mf": {
        if (refuseProfile) return json({ code: 20008, msg: "Some model files failed to upload", result: null });
        if (lose === "profile-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        const id = `p${calls.length}`;
        made.profiles.push({ id, size: body.size, secondName: body.secondName, createTime: seconds() });
        if (lose === "profile") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ id });
      }
      case "/v3/model/modelGroupDetail": {
        const status = reviews.length > 1 ? reviews.shift()! : (reviews[0] ?? 2);
        return ok({ groupItem: { id: body.id, status } });
      }
      default:
        return json({ code: 1, msg: "Invalid Parameter", result: null });
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S: for none of Creality's printers until one is picked. */
async function profile3mf(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">BambuStudio-02.07.01.57</metadata>
 <resources>
  <object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1"/></components></object>
 </resources>
 <build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/></build>
</model>`,
  );
  zip.file(
    "3D/Objects/object_1.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model"><mesh>
   <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>
   <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>
  </mesh></object>
 </resources>
 <build/>
</model>`,
  );
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({
      printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
      printer_model: "Bambu Lab P1S",
      printer_variant: "0.4",
      nozzle_diameter: ["0.4"],
      layer_height: "0.2",
      wall_loops: "2",
      sparse_infill_density: "15%",
      filament_colour: ["#FF0000"],
    }),
  );
  zip.file(
    "Metadata/plate_1.png",
    await sharp({ create: { width: 4, height: 4, channels: 3, background: "#123456" } })
      .png()
      .toBuffer(),
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

/** The user's model with two print profiles and a picture of its own. */
async function model(files?: [Buffer, Buffer]): Promise<{ id: string; plates: string[] }> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .field("mode", "multiplate")
    .attach("files", files?.[0] ?? (await profile3mf()), `coin-${stamp}-a.3mf`)
    .attach("files", files?.[1] ?? (await profile3mf()), `coin-${stamp}-b.3mf`);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  const picture = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#cc3366" } })
    .png()
    .toBuffer();
  await request(app).post(`/api/print/${printId}/preview-images`).set(auth()).attach("files", picture, "photo.png");
  await prisma.print.update({ where: { id: printId }, data: { title: "Shopping cart coin", notes: "A **coin**." } });
  const plates = await prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
  return { id: printId, plates: plates.map((p) => p.id) };
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/crealitycloud`).set(auth());
const K1C = { id: "creality-k1c", nozzle: "0.4" };

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "1316",
    license: "CC-BY-4.0",
    tags: ["coin"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>) => ({ ...p, printer: K1C })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/crealitycloud`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const PAGE = "https://www.crealitycloud.com/model-detail/6b0d82bd534ac027508d20f2";

describe("publishing a model to Creality Cloud", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Creality publisher", email: `cc-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(crealitycloudReviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    reviews = [];
    endpoint = "oss-accelerate.aliyuncs.com";
    refuseProfile = false;
    failSecondThreeMf = false;
    lose = null;
    stopOnStorage = false;
    stopOnCreate = false;
    stopOnProfiles = false;
    stopOnModels = false;
    refuseUploads = false;
    refusalReleased = false;
    strays.length = 0;
    keyLife = 2400;
    keysGiven = 0;
    stopOnRenewal = false;
    checker.around = null;
    made.models = [];
    made.profiles = [];
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserCrealitycloudSession(userId, { token: "a".repeat(64), userId: "2859484974", expiresAt: null });
  });

  afterAll(async () => {
    // Every run left going stopped, and the runner done with it, before the real fetch is back.
    const open = await prisma.publishJob.findMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    });
    for (const job of open) await cancelPublishJob(job.userId, job.id);
    await kickPublishRunner();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
    Object.assign(crealitycloudReviewTiming, review);
  });

  it("starts the wizard on Creality's printers, its licences and its categories", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_slicer]).toEqual(["creality", "crealityprintlink"]);
    expect(res.body.options.licenses).toEqual(expect.arrayContaining(["CC-BY-4.0", "crealitycloud-standard"]));
    expect(res.body.options.categories).toContainEqual({ id: "1316", name: "3D Printer Parts", parent_id: "1731" });
    expect(res.body.profiles).toHaveLength(2);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "private" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await finish((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("publishes privately: each 3MF a Creality Print project for the printer picked, sent signed to its storage", async () => {
    const own = await model();
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([PAGE]);

    const [created] = sentTo("/v3/model/modelGroupCreate");
    expect(created.body.groupItem).toMatchObject({
      groupName: "Shopping cart coin",
      isShared: false,
      license: "CC BY",
      categoryId: "1316",
      tags: ["coin"],
      modelSource: 1,
      include3mf: true,
    });
    expect(created.body.model3mf).toMatchObject({
      printerName: "K1C",
      relationPrinters: ["K1C"],
      nozzleDiameter: ["0.4"],
      plateList: [expect.objectContaining({ name: "plate_1", index: 1, hasGcode: false })],
    });
    const added = sentTo("/v3/model/upload3mf");
    expect(added).toHaveLength(1);
    expect(added[0].body).toMatchObject({ modelGroupId: "6b0d82bd534ac027508d20f2", printerName: "K1C" });

    // Every file signed with its keys, by the connection that only reaches public addresses, to its own buckets.
    expect(puts.length).toBeGreaterThan(0);
    // Keys asked for once: they last the run.
    expect(sentTo("/account/v2/getAliyunInfo")).toHaveLength(1);
    expect(puts.every((p) => p.signed && p.guarded)).toBe(true);
    const threeMfs = puts.filter((p) => p.key.startsWith("3mf/"));
    expect(threeMfs.map((p) => p.host)).toEqual(Array(2).fill("internal-creality-usa.oss-accelerate.aliyuncs.com"));
    // What went up is Creality Print's own project for the K1C, not the Bambu one.
    const zip = await JSZip.loadAsync(threeMfs[0].bytes);
    const settings = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
    expect(settings.printer_model).toBe("Creality K1C");
    expect(await zip.file("3D/3dmodel.model")!.async("string")).toContain("Creality_Print");
    // Creality Print's own project for that printer is sent as it is: nothing in it to change.
    const dir = await fs.mkdtemp(join(os.tmpdir(), "cc-own-"));
    try {
      await fs.writeFile(join(dir, "own.3mf"), threeMfs[0].bytes);
      const again = await fixThreeMf(join(dir, "own.3mf"), join(dir, "copy.3mf"), crealitycloudThreeMfRules, {
        printer: K1C,
      });
      expect([again.written, again.issues]).toEqual([false, []]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("publishes publicly once its review is through, and says when it's turned down", async () => {
    const own = await model();
    reviews = [1, 2];
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    // In review at first: the run gives way, and its page isn't a link yet.
    expect(await finish(id)).toMatchObject({ status: "reviewing", step: "reviewing" });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(sentTo("/v3/model/modelGroupCreate")[0].body.groupItem).toMatchObject({ isShared: true });

    const other = await model();
    reviews = [3];
    const turnedDown = await finish((await start(other.id, await answers(other.id, { visibility: "public" }))).body.id);
    expect(turnedDown).toMatchObject({ status: "failed", error: { code: "rejected" } });
  });

  it("names the original of a remix and a reupload by its page", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/3161-3d-benchy";
    for (const [source, code] of [
      ["remix", 3],
      ["reupload", 2],
    ] as const) {
      calls.length = 0;
      const body = await answers(own.id, { visibility: "private", source, original_url: original });
      const job = await finish((await start(own.id, body)).body.id);
      expect(job.status).toBe("done");
      expect(sentTo("/v3/model/modelGroupCreate")[0].body.groupItem).toMatchObject({
        modelSource: code,
        modelOrigin: [expect.objectContaining({ url: original, title: "Shopping cart coin" })],
      });
    }
  });

  it("keeps a private model's page as the run's link when a later profile is turned down", async () => {
    const own = await model();
    refuseProfile = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      url: PAGE,
      error: { code: "site-refused", message: "Some model files failed to upload" },
    });
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => [l.url, l.addedBy])).toEqual([[PAGE, "publish"]]);
  });

  it("takes the model or profile a request with a lost answer made, rather than making another", async () => {
    for (const lost of ["create", "profile"] as const) {
      const own = await model();
      calls.length = 0;
      made.models = [];
      made.profiles = [];
      lose = lost;
      const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
      // The first try's answer never came; the next one finds what it made there.
      await kickPublishRunner();
      expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
      expect(sentTo("/v3/model/modelGroupCreate")).toHaveLength(1);
      expect(sentTo("/v3/model/upload3mf")).toHaveLength(1);
    }
  });

  it("finds a profile a lost answer added past the first page of the model's profiles", async () => {
    const own = await model();
    // A model already holding more profiles than a page lists: the one added falls on the second page.
    made.profiles = Array.from({ length: 55 }, (_, i) => ({
      id: `old${i}`,
      size: 1,
      secondName: "Old",
      createTime: 0,
    }));
    lose = "profile";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(sentTo("/v3/model/upload3mf")).toHaveLength(1);
    expect(sentTo("/v3/model/3mfList").some((c) => c.body.page === 2)).toBe(true);
  });

  it("never takes a model or profile that was there before for one whose request was lost unsent", async () => {
    // A model of the same title the user made minutes ago; the run's own request never reaches the site.
    const own = await model();
    made.models = [{ id: "a".repeat(24), groupName: "Shopping cart coin", createTime: seconds() - 300 }];
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(sentTo("/v3/model/modelGroupCreate")).toHaveLength(2);

    // Two profiles of the same file and title: the second's request never reaches the site, and the first, which
    // matches it, isn't taken for it.
    const twin = await model();
    calls.length = 0;
    made.models = [];
    made.profiles = [];
    lose = "profile-unsent";
    const body = await answers(twin.id, { visibility: "private" });
    body.profiles = body.profiles.map((p: Record<string, unknown>) => ({ ...p, title: "Coin" }));
    const second = (await start(twin.id, body)).body.id;
    await kickPublishRunner();
    expect(await finish(second)).toMatchObject({ status: "done" });
    expect(made.profiles.map((p) => p.id)).toEqual(["first", expect.stringMatching(/^p\d+$/)]);
  });

  it("goes on with the profiles it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failSecondThreeMf = true;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // The first try sent the first profile, then failed on the second's 3MF; the next one sends the second only.
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(puts.filter((p) => p.key.startsWith("3mf/"))).toHaveLength(2);
    const [added] = sentTo("/v3/model/upload3mf");
    expect(added.body).toMatchObject({ filekey: expect.stringMatching(/^3mf\//), plateList: [expect.anything()] });
  });

  it("reads a Creality Print project's settings whatever case its entries are in", async () => {
    const own = await model();
    // Creality Print's own project for the K1C, its Metadata/ entries named in lower case.
    const dir = await fs.mkdtemp(join(os.tmpdir(), "cc-case-"));
    try {
      await fs.writeFile(join(dir, "bambu.3mf"), await profile3mf());
      await fixThreeMf(join(dir, "bambu.3mf"), join(dir, "own.3mf"), crealitycloudThreeMfRules, { printer: K1C });
      const zip = await JSZip.loadAsync(await fs.readFile(join(dir, "own.3mf")));
      const lower = new JSZip();
      for (const file of Object.values(zip.files).filter((f) => !f.dir)) {
        lower.file(file.name.replace(/^Metadata\//, "metadata/"), await file.async("nodebuffer"));
      }
      const bytes = await lower.generateAsync({ type: "nodebuffer" });
      for (const plate of await prisma.plate.findMany({ where: { printId: own.id } })) {
        await fs.writeFile(join(STORAGE, plate.storagePath), bytes);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "done" });
    expect(sentTo("/v3/model/modelGroupCreate")[0].body.model3mf).toMatchObject({
      printerName: "K1C",
      nozzleDiameter: ["0.4"],
      plateList: [expect.objectContaining({ name: "plate_1" })],
    });
  });

  it("names a Creality Print project's printer by its preset, whatever its printer_model says or if it has none", async () => {
    for (const printerModel of [undefined, "Creality K1"]) {
      const own = await model();
      calls.length = 0;
      // Creality Print's own project for the K1C, sent as it is, with no printer_model beside its preset's name or
      // one naming another printer.
      const dir = await fs.mkdtemp(join(os.tmpdir(), "cc-preset-"));
      try {
        await fs.writeFile(join(dir, "bambu.3mf"), await profile3mf());
        await fixThreeMf(join(dir, "bambu.3mf"), join(dir, "own.3mf"), crealitycloudThreeMfRules, { printer: K1C });
        const zip = await JSZip.loadAsync(await fs.readFile(join(dir, "own.3mf")));
        const settings = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
        expect(settings.printer_settings_id).toBe("Creality K1C 0.4 nozzle");
        if (printerModel) settings.printer_model = printerModel;
        else delete settings.printer_model;
        zip.file("Metadata/project_settings.config", JSON.stringify(settings));
        const bytes = await zip.generateAsync({ type: "nodebuffer" });
        for (const plate of await prisma.plate.findMany({ where: { printId: own.id } })) {
          await fs.writeFile(join(STORAGE, plate.storagePath), bytes);
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
      const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
      expect(job).toMatchObject({ status: "done" });
      expect(sentTo("/v3/model/modelGroupCreate")[0].body.model3mf).toMatchObject({
        printerName: "K1C",
        relationPrinters: ["K1C"],
      });
    }
  });

  it("shows a copy converted from a PrusaSlicer project by its one picture, as plate 1's", async () => {
    const own = await model();
    // Creality Print's own project for the K1C with the one picture a converted PrusaSlicer project carries.
    const dir = await fs.mkdtemp(join(os.tmpdir(), "cc-thumb-"));
    const thumbnail = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#654321" } })
      .png()
      .toBuffer();
    try {
      await fs.writeFile(join(dir, "bambu.3mf"), await profile3mf());
      await fixThreeMf(join(dir, "bambu.3mf"), join(dir, "own.3mf"), crealitycloudThreeMfRules, { printer: K1C });
      const zip = await JSZip.loadAsync(await fs.readFile(join(dir, "own.3mf")));
      for (const name of Object.keys(zip.files).filter((f) => /^Metadata\/plate_\d+\.png$/.test(f))) zip.remove(name);
      zip.file("Metadata/thumbnail.png", thumbnail);
      const bytes = await zip.generateAsync({ type: "nodebuffer" });
      for (const plate of await prisma.plate.findMany({ where: { printId: own.id } })) {
        await fs.writeFile(join(STORAGE, plate.storagePath), bytes);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "done" });
    const sent = puts.find((p) => Buffer.from(p.bytes).equals(thumbnail));
    expect(sent?.key).toMatch(/^model\/[0-9a-f]{32}\.png$/);
    const { model3mf } = sentTo("/v3/model/modelGroupCreate")[0].body;
    expect(model3mf.plateList).toEqual([
      expect.objectContaining({ name: "plate_1", index: 1, thumbnail: expect.stringContaining(sent!.key) }),
    ]);
    expect(model3mf.thumbnail).toBe(model3mf.plateList[0].thumbnail);
  });

  it("asks for fresh upload keys once those it has are near their end", async () => {
    const own = await model();
    // Keys that run out within the minute it keeps in hand: every file goes with fresh ones.
    keyLife = 60;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "done" });
    expect(puts.length).toBeGreaterThan(1);
    expect(sentTo("/account/v2/getAliyunInfo")).toHaveLength(puts.length + 1);
    expect(new Set(puts.map((p) => p.token)).size).toBe(puts.length);
    expect(puts.map((p) => p.token)).not.toContain("sts-1");
  });

  it("sends the 3MF it checked, whatever happens to the plate's file after", async () => {
    const own = await model();
    // Creality Print's own project for the K1C: sent as it is, with no copy made.
    const dir = await fs.mkdtemp(join(os.tmpdir(), "cc-snap-"));
    let ownBytes: Buffer;
    try {
      await fs.writeFile(join(dir, "bambu.3mf"), await profile3mf());
      await fixThreeMf(join(dir, "bambu.3mf"), join(dir, "own.3mf"), crealitycloudThreeMfRules, { printer: K1C });
      ownBytes = await fs.readFile(join(dir, "own.3mf"));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    const plates = await prisma.plate.findMany({ where: { printId: own.id } });
    for (const plate of plates) await fs.writeFile(join(STORAGE, plate.storagePath), ownBytes);
    // Just after its check, the checked plate's file is another (a rename swapping two plates' files, say); the next
    // plate's is still its own when it's read. The check reads the run's copy, named for its plate, or (as it did) the
    // plate's file itself.
    const other = await profile3mf();
    let swapped = 0;
    checker.around = async (src) => {
      const plate = plates.find((p) => src.endsWith(`${p.id}.source.3mf`) || src === join(STORAGE, p.storagePath));
      if (!plate) return;
      await fs.writeFile(join(STORAGE, plate.storagePath), other);
      swapped++;
    };
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "done" });
    const threeMfs = puts.filter((p) => p.key.startsWith("3mf/"));
    expect(threeMfs).toHaveLength(2);
    expect(threeMfs.every((p) => p.bytes.equals(ownBytes))).toBe(true);
    // The swap ran for each plate: with no file swapped, both would be its own whatever the run read.
    expect(swapped).toBe(plates.length);
  });

  it("waits for a printer to be picked for a 3MF made for none of Creality's", async () => {
    const own = await model();
    const unpicked = await answers(own.id, { visibility: "private" });
    unpicked.profiles = unpicked.profiles.map((p: Record<string, unknown>) => ({ ...p, printer: null }));
    const job = await finish((await start(own.id, unpicked)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "needs-printer" } });
    expect(sentTo("/v3/model/modelGroupCreate")).toEqual([]);
  });

  it("sends nothing with fresh upload keys that came after a Stop", async () => {
    const own = await model();
    keyLife = 60;
    stopOnRenewal = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/account/v2/getAliyunInfo")).toHaveLength(2);
    expect(puts).toEqual([]);
  });

  it("refuses more tags than it takes, rather than dropping some", async () => {
    const own = await model();
    const tags = Array.from({ length: 21 }, (_, i) => `tag${i}`);
    const refused = await start(own.id, await answers(own.id, { visibility: "private", tags }));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("TAG_COUNT");
    const job = await finish(
      (await start(own.id, await answers(own.id, { visibility: "private", tags: tags.slice(1) }))).body.id,
    );
    expect(job).toMatchObject({ status: "done" });
    expect(sentTo("/v3/model/modelGroupCreate")[0].body.groupItem).toMatchObject({ tags: tags.slice(1) });
  });

  it("asks for no upload keys once a Stop came as its storage was looked up", async () => {
    const own = await model();
    stopOnStorage = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/account/v2/getAliyunInfo")).toEqual([]);
    expect(puts).toEqual([]);
  });

  it("keeps the model's page as a stopped run's link when the Stop came as the model was made", async () => {
    for (const visibility of ["private", "public"] as const) {
      const own = await model();
      stopOnCreate = true;
      const job = await finish((await start(own.id, await answers(own.id, { visibility }))).body.id);
      expect(job).toMatchObject({ status: "cancelled", url: PAGE });
      expect(sentTo("/v3/model/upload3mf")).toEqual([]);
      // Among the model's links once it's there for its publisher: a public one only once its review is through.
      const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
      expect(links.map((l) => l.url)).toEqual(visibility === "private" ? [PAGE] : []);
    }
  });

  it("lets a refused upload's answer go unread", async () => {
    const own = await model();
    refuseUploads = true;
    // Tried again later, as an upload that fails is.
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "queued" });
    expect(refusalReleased).toBe(true);
  });

  it("asks for no more of a model's profiles once a Stop came as they were listed", async () => {
    const own = await model();
    // More than a page: a Stop that came as the first was listed asks for no second.
    made.profiles = Array.from({ length: 55 }, (_, i) => ({
      id: `old${i}`,
      size: 1,
      secondName: "Old",
      createTime: 0,
    }));
    stopOnProfiles = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/v3/model/3mfList").map((c) => c.body.page)).toEqual([1]);
    expect(sentTo("/v3/model/upload3mf")).toEqual([]);
  });

  it("keeps a found model's page as a stopped run's link when the Stop came as it was looked for", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    // The next try finds the model the lost answer made, as the Stop comes.
    stopOnModels = true;
    expect(await finish(id)).toMatchObject({ status: "cancelled", url: PAGE });
    expect(sentTo("/v3/model/modelGroupCreate")).toHaveLength(1);
  });

  it("goes no further with what it kept once another Creality account is signed in", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    await setUserCrealitycloudSession(userId, { token: "b".repeat(64), userId: "1111111111", expiresAt: null });
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "other-account" } });
    expect(sentTo("/v3/model/modelGroupCreate")).toHaveLength(1);
    expect(sentTo("/v3/model/upload3mf")).toEqual([]);
    // The same account signed in anew goes on with it.
    await setUserCrealitycloudSession(userId, { token: "a".repeat(64), userId: "2859484974", expiresAt: null });
    const again = await model();
    lose = "create";
    const next = (await start(again.id, await answers(again.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    await setUserCrealitycloudSession(userId, { token: "c".repeat(64), userId: "2859484974", expiresAt: null });
    expect(await finish(next)).toMatchObject({ status: "done", url: PAGE });
  });

  it("merges a logo printed as an object of its own into the coin, as Creality Print prints each object from the bed up", async () => {
    const own = await model([await withInlay(await profile3mf()), await profile3mf()]);
    await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    const sent = puts.find((p) => p.key.endsWith(".3mf"))!;
    const root = await (await JSZip.loadAsync(sent.bytes)).file("3D/3dmodel.model")!.async("string");
    expect(root.match(/<item /g)).toHaveLength(1);
  });

  it("sends nothing of a profile with what only Creality Print can fix: a logo that merged would stand past the printer", async () => {
    const own = await model([await withInlay(await profile3mf(), { lift: 400 }), await profile3mf()]);
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error?.message).toMatch(/in Creality Print first \(overlapping-objects\)$/);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toEqual([]);
  });

  it("sends no file to storage that isn't Aliyun's", async () => {
    const own = await model();
    endpoint = "files.example.com";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(puts).toEqual([]);
    expect(strays).toEqual([]);
  });
});
