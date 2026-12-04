import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { qidimakerReviewTiming } from "../src/providers/qidimaker/publish";
import { previewImagePath } from "../src/services/previewImageService";
import { STORAGE } from "../src/config";
import { join } from "node:path";
import { setUserQidimakerSession } from "../src/providers/qidimaker/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import { withInlay } from "./helpers/inlay";
import { moveModelOnFirstFile } from "./helpers/publishMove";

/** What the 3MF check does: the real one, unless a test puts something around it. */
const checker = vi.hoisted(() => ({ around: null as null | (() => Promise<void>) }));
vi.mock("../src/services/threeMfCheck", async (original) => {
  const real = await original<typeof import("../src/services/threeMfCheck")>();
  return {
    ...real,
    fixThreeMf: async (...args: Parameters<typeof real.fixThreeMf>) => {
      const result = await real.fixThreeMf(...args);
      await checker.around?.();
      return result;
    },
  };
});

// Publishing to QIDI Maker against its recorded answers: what its upload pages (/upload/create, /upload/edit) call on
// its API, and the Amazon S3 storage it signs addresses for. The real site is never called: docs/PROVIDER_DEVELOPMENT.md's
// live check proves the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...qidimakerReviewTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

const MODEL_ID = "2127722529634185217";
const PROFILE_ID = "2127722529667739650";
const PAGE = `https://www.qidimaker.com/en/models/detail/${MODEL_ID}`;
const EDIT = `https://www.qidimaker.com/en/upload/edit?id=${MODEL_ID}`;
const S3_HOST = "qdtm.s3.us-west-2.amazonaws.com";

/** Every API call, by path, with its method and body; every file put in its storage. */
const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; type: string; disposition: string; guarded: boolean; bytes: Buffer }[] = [];
/** The model's review as it's looked at after it's posted: each look takes the next, the last one staying. */
let reviews: (number | null)[] = [];
/** Each further profile's review as it's looked at, the same way; and why one was turned down. */
let profileReviews: number[] = [];
let profileReason: string | null = null;
let failureReason: string | null = null;
/** Where its storage says to put files, and the CDN it names for them. */
let storageHost = S3_HOST;
let cdnHost = "maker-cdn.qidimaker.com";
/** Whether its storage fails the next 3MF once (a 503). */
let failNextThreeMf = false;
/** A request whose answer is lost though the site did it, or one lost before it got there. */
let lose: "create" | "create-unsent" | "profile" | "profile-unsent" | null = null;
/** Each model's print profiles as its page lists them, by their 3MFs' addresses. */
let profilesOnModel: { id: string; modelConfigurationUrl: string }[] = [];
/** Whether its storage keeps one file for the same bytes, as the real one does, answering it as there. */
let dedupe = false;
/** The user's models, as its my-models page lists them. */
let made: { id: string; modelName: string; status: number; modelPictureWeb: string }[] = [];
/** A model's state once it's posted, before any review look. */
let posted = false;
/** Files its storage has already, by their digests, with their addresses: it answers one as there, at that address. */
const stored = new Map<string, string>();
/** Whether a Stop comes as a file's upload address is asked for, or as the model is made. */
let stopOnUploadAddress = false;
let stopOnCreate = false;
/** Whether the post for review answers that its clock is out, as a Stop comes. */
let staleOnPost = false;
/** A path whose next answer is an HTTP failure with a body that reads as done, and that does nothing. */
let httpFailure: { path: string; status: number } | null = null;

const typeOf = (name: string) =>
  name.endsWith(".3mf") ? "application/octet-stream" : name.endsWith(".png") ? "image/png" : "image/jpeg";

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    if (url.hostname.endsWith(".amazonaws.com")) {
      const key = decodeURIComponent(url.pathname.slice(1));
      if (failNextThreeMf && key.endsWith(".3mf")) {
        failNextThreeMf = false;
        return new Response("busy", { status: 503 });
      }
      const headers = new Headers(init?.headers);
      puts.push({
        host: url.hostname,
        key,
        type: headers.get("content-type") ?? "",
        disposition: headers.get("content-disposition") ?? "",
        guarded: Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher),
        bytes: Buffer.from(init?.body as Uint8Array),
      });
      if (dedupe) {
        const cdn = key.startsWith("model/modelConfiguration/") ? "public-cdn.qidimaker.com" : cdnHost;
        stored.set(md5(Buffer.from(init?.body as Uint8Array)), `https://${cdn}${url.pathname}`);
      }
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== "www.qidimaker.com") return new Response("not here", { status: 404 });
    const path = url.pathname.replace(/^\/community\/v1\//, "");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, method: String(init?.method ?? "GET"), body });
    if (httpFailure?.path === path) {
      const { status } = httpFailure;
      httpFailure = null;
      return new Response(
        JSON.stringify({
          code: 200,
          message: "Success",
          data: { modelId: MODEL_ID, modelConfigurationId: PROFILE_ID },
        }),
        { status, headers: { "content-type": "application/json" } },
      );
    }
    const ok = (data: unknown) => json({ code: 200, message: "Success", data, timestamp: Date.now() });
    if (path.startsWith("sliceModelConfiguration/editNewModel/")) {
      if (staleOnPost) {
        staleOnPost = false;
        const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
        await cancelPublishJob(userId, run.id);
        return json({ code: 2012, message: "Request expired", data: null, timestamp: Date.now() });
      }
      posted = true;
      const draft = made.find((m) => m.id === path.split("/").pop());
      if (draft) draft.status = 2;
      return ok(true);
    }
    if (path.startsWith("sliceModelConfiguration/detail/")) {
      const status = profileReviews.length > 1 ? profileReviews.shift()! : (profileReviews[0] ?? 0);
      return ok({ id: path.split("/").pop(), status, failureReason: status === -1 ? profileReason : null });
    }
    switch (path) {
      case "file/upload/cdns": {
        if (stopOnUploadAddress) {
          stopOnUploadAddress = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const file = (body.files as Record<string, unknown>[])[0];
        const name = String(file.fileName);
        const folder = String(file.useType);
        const cdn = folder === "model/modelConfiguration" ? "public-cdn.qidimaker.com" : cdnHost;
        const there = stored.get(String(file.md5));
        if (there) return ok({ urls: [{ url: there, exist: true, cdnPrefix: `https://${cdn}` }] });
        return ok({
          urls: [
            {
              url: `https://${storageHost}/${folder}/20261201/abc/${name}?X-Amz-Signature=x`,
              exist: false,
              contentType: typeOf(name),
              cdnPrefix: `https://${cdn}`,
            },
          ],
        });
      }
      case "printer/3mf/model/validate":
        return ok(body.id === "Q2 0.4 nozzle" ? { id: 6, settingId: "Q2 0.4 nozzle", modelName: "QD_Q2" } : null);
      case "sliceClassify/getList":
        return ok([
          {
            id: "1985613162227736577",
            classifyNameEn: "3D Printer",
            sliceClassifyVOList: [{ id: "1985613162231930881", classifyNameEn: "3D Printer Accessories" }],
          },
        ]);
      case "sliceModelConfiguration/addNewModel": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const sent = body.sliceModel as Record<string, unknown>;
        made.unshift({
          id: MODEL_ID,
          modelName: String(sent.modelName),
          status: 1,
          modelPictureWeb: String(sent.modelPictureWeb),
        });
        profilesOnModel.push({
          id: PROFILE_ID,
          modelConfigurationUrl: String((body.sliceConfiguration as Record<string, unknown>).modelConfigurationUrl),
        });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ modelId: MODEL_ID, modelConfigurationId: PROFILE_ID });
      }
      case "sliceModel/getDraftDetailByModelId": {
        const draft = made.find((m) => m.id === body.id);
        const status = !posted
          ? (draft?.status ?? 1)
          : reviews.length > 1
            ? reviews.shift()!
            : reviews.length
              ? reviews[0]
              : 0;
        return ok({
          sliceModel: { id: body.id, status, failureReason: status === -1 ? failureReason : null },
          sliceConfiguration: status === 1 ? { id: PROFILE_ID } : {},
        });
      }
      case "sliceModel/getModelPageByUserId": {
        const statuses = body.status as number[];
        const listed = made.filter((m) => statuses.includes(m.status));
        const size = Number(body.pageSize);
        const from = (Number(body.pageNum) - 1) * size;
        return ok({ records: listed.slice(from, from + size), total: listed.length });
      }
      case "sliceModelConfiguration/add": {
        if (lose === "profile-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        const id = String(2127722529667739650n + BigInt(calls.length));
        profilesOnModel.push({ id, modelConfigurationUrl: String(body.modelConfigurationUrl) });
        if (lose === "profile") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok(id);
      }
      case "sliceModelConfiguration/getListByModelId":
        return ok([{ userId: "1", sliceModelConfigurationVOS: profilesOnModel }]);
      default:
        return json({ code: 404, message: "Not Found", data: null });
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S: for none of QIDI's printers until one is picked. */
async function profile3mf(plateColour = "#123456"): Promise<Buffer> {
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
    await sharp({ create: { width: 4, height: 4, channels: 3, background: plateColour } })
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
    .attach("files", files?.[1] ?? (await profile3mf("#654321")), `coin-${stamp}-b.3mf`);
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

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/qidimaker`).set(auth());
const Q2 = { id: "qidi-q2", nozzle: "0.4" };

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "1985613162231930881",
    license: "CC-BY-4.0",
    tags: ["coin"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>, i: number) => ({
      ...p,
      title: `Q2 profile ${i + 1}`,
      printer: Q2,
    })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/qidimaker`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const created = () => sentTo("sliceModelConfiguration/addNewModel");
const postedCalls = () => calls.filter((c) => c.path === `sliceModelConfiguration/editNewModel/${MODEL_ID}`);
const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");

describe("publishing a model to QIDI Maker", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "QIDI publisher", email: `qd-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(qidimakerReviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    stored.clear();
    profilesOnModel = [];
    dedupe = false;
    reviews = [];
    failureReason = null;
    storageHost = S3_HOST;
    cdnHost = "maker-cdn.qidimaker.com";
    failNextThreeMf = false;
    lose = null;
    made = [];
    posted = false;
    stopOnUploadAddress = false;
    stopOnCreate = false;
    staleOnPost = false;
    httpFailure = null;
    profileReviews = [];
    profileReason = null;
    checker.around = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserQidimakerSession(userId, "c".repeat(32));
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
    Object.assign(qidimakerReviewTiming, review);
  });

  it("starts the wizard on QIDI's printers, its licences and its categories as its page offers them", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_slicer]).toEqual(["qidi", "qidistudio"]);
    expect(res.body.options.licenses).toEqual(expect.arrayContaining(["CC-BY-4.0", "CC0-1.0", "sdfl"]));
    expect(res.body.options.categories).toContainEqual({
      id: "1985613162231930881",
      name: "3D Printer Accessories",
      parent_id: "1985613162227736577",
    });
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await finish((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft: its first 3MF a QIDI Studio project for the printer picked, put where it signs", async () => {
    const own = await model();
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(postedCalls()).toEqual([]);

    // Every file went to its S3 storage, signed by it, with its name as its page sends it.
    expect(puts.length).toBeGreaterThan(0);
    expect(puts.every((p) => p.host === S3_HOST && p.guarded)).toBe(true);
    const threeMf = puts.find((p) => p.key.endsWith(".3mf"))!;
    expect(threeMf.disposition).toBe(`attachment; filename="coin-${stamp}-a.3mf"`);
    const zip = await JSZip.loadAsync(threeMf.bytes);
    const settings = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
    expect(settings.printer_settings_id).toBe("Q2 0.4 nozzle");
    expect(await zip.file("3D/3dmodel.model")!.async("string")).toContain("QIDIStudio-");
    expect(await zip.file("Metadata/slice_info.config")!.async("string")).toMatch(
      /key="X-QDT-Client-Type" value="slicer"/,
    );

    const [{ body }] = created();
    const sliceModel = body.sliceModel as Record<string, unknown>;
    const sliceConfiguration = body.sliceConfiguration as Record<string, unknown>;
    expect(sliceModel).toMatchObject({
      status: 1,
      uploadType: 1,
      modelName: "Shopping cart coin",
      modelResource: "original",
      visibility: 1,
      classifyId: "1985613162231930881",
      modelTags: ["coin"],
      license: "BY",
      adaptedShared: 0,
      commercialUse: 0,
      redistribute: 0,
      attributionShare: 1,
    });
    expect(sliceModel.modelUrl).toMatch(/^https:\/\/public-cdn\.qidimaker\.com\/model\/modelConfiguration\//);
    expect(sliceModel.modelDescription).toContain("<strong>coin</strong>");
    expect(sliceConfiguration).toMatchObject({
      status: 1,
      modelConfigurationUrl: sliceModel.modelUrl,
      modelConfigurationName: "Q2 profile 1",
      modelPrinter: "QD_Q2",
      exportPrinter: "QD_Q2",
      modelThreadSpecification: "0.4",
      layerHeight: "0.2",
      wallLoops: "2",
      sparseInfillDensity: "15%",
      modelPlateNumber: 1,
    });
    // The cover cut 4:3 for the web and 3:4 for its app.
    for (const [field, ratio] of [
      ["modelPictureWeb", 4 / 3],
      ["modelPictureApp", 3 / 4],
    ] as const) {
      const key = new URL(String(sliceModel[field])).pathname.slice(1);
      const crop = puts.find((p) => p.key === key)!;
      const meta = await sharp(crop.bytes).metadata();
      expect([meta.format, (meta.width ?? 0) / (meta.height ?? 1)]).toEqual(["jpeg", ratio]);
    }
  });

  it("publishes privately once its review lets it out, then adds its other profiles", async () => {
    const own = await model();
    reviews = [2, 0];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // In review at first: the run gives way with its draft as the link, and its page isn't one of the model's yet.
    expect(await finish(id)).toMatchObject({ status: "reviewing", url: EDIT });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    expect(sentTo("sliceModelConfiguration/add")).toEqual([]);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([PAGE]);

    expect(postedCalls()).toHaveLength(1);
    const [{ method, body }] = postedCalls();
    expect(method).toBe("PUT");
    expect(body.sliceModel).toMatchObject({ id: MODEL_ID, status: 2, visibility: 1 });
    expect(body.sliceConfiguration).toMatchObject({ id: PROFILE_ID, status: 2, visibility: 1 });
    const [added] = sentTo("sliceModelConfiguration/add");
    expect(added.body).toMatchObject({ modelId: MODEL_ID, status: 2, modelConfigurationName: "Q2 profile 2" });
    expect(created()).toHaveLength(1);
  });

  it("waits for each further profile's review, and says when one is turned down", async () => {
    const own = await model();
    profileReviews = [2, 0];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // The model is out and its page a link; its second profile is in review, which the run gives way to.
    expect(await finish(id)).toMatchObject({ status: "reviewing", url: PAGE });
    expect(sentTo("sliceModelConfiguration/add")).toHaveLength(1);
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(sentTo("sliceModelConfiguration/add")).toHaveLength(1);

    const other = await model();
    posted = false;
    profileReviews = [-1];
    profileReason = "The profile doesn't slice";
    const turnedDown = await finish(
      (await start(other.id, await answers(other.id, { visibility: "private" }))).body.id,
    );
    // Its page stays the run's link and one of the model's.
    expect(turnedDown).toMatchObject({
      status: "failed",
      url: PAGE,
      error: { code: "rejected", message: "The profile doesn't slice" },
    });
  });

  it("takes no answer without a state for its review as one that let the model out", async () => {
    const own = await model();
    reviews = [null];
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    // Asked again later, its page no link of the model's, and no profile added to it.
    expect(job.status).toBe("queued");
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    expect(sentTo("sliceModelConfiguration/add")).toEqual([]);
  });

  it("says when its review turns the model down, in the site's words", async () => {
    const own = await model();
    reviews = [-1];
    failureReason = "Pictures don't show the model";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "rejected", message: "Pictures don't show the model" },
    });
    expect(postedCalls()[0].body.sliceModel).toMatchObject({ visibility: 0 });
  });

  it("names a remix's original, and takes no reuploads", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/12345-coin";
    const job = await finish(
      (await start(own.id, await answers(own.id, { visibility: "draft", source: "remix", original_url: original })))
        .body.id,
    );
    expect(job.status).toBe("done");
    expect(created()[0].body.sliceModel).toMatchObject({
      modelResource: "derivative",
      secondaryCreationUrl: original,
    });
    const reupload = await start(own.id, await answers(own.id, { source: "reupload", original_url: original }));
    expect(reupload.status).toBe(400);
  });

  it("takes the draft a request with a lost answer made, rather than making another", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(1);
  });

  it("finds the draft a lost answer made past the first page of the user's drafts", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    // Drafts the user changed since sit before it.
    for (let i = 0; i < 25; i++) {
      made.unshift({
        id: `21277225296341859${String(i).padStart(2, "0")}`,
        modelName: `Other ${i}`,
        status: 1,
        modelPictureWeb: `https://maker-cdn.qidimaker.com/model/picture/other-${i}.jpg`,
      });
    }
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(1);
    expect(sentTo("sliceModel/getModelPageByUserId").map((c) => c.body.pageNum)).toEqual([1, 2]);
  });

  it("never makes the draft again when its search can't reach the end of the user's drafts", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    // More drafts the user changed since than its pages go through: it can't tell whether its own is among the rest.
    for (let i = 0; i < 500; i++) {
      made.unshift({
        id: String(2127722529634186000n + BigInt(i)),
        modelName: `Newer ${i}`,
        status: 1,
        modelPictureWeb: `https://maker-cdn.qidimaker.com/model/picture/newer-${i}.jpg`,
      });
    }
    expect(await finish(id)).toMatchObject({
      status: "failed",
      error: { code: "site-refused", message: expect.stringContaining("look through all your drafts") },
    });
    expect(created()).toHaveLength(1);
  });

  it("takes no HTTP failure for a done answer, whatever its body says, and logs a failed request's cause", async () => {
    const own = await model();
    httpFailure = { path: "sliceClassify/getList", status: 503 };
    expect((await form(own.id)).status).not.toBe(200);
    httpFailure = { path: "sliceModelConfiguration/addNewModel", status: 503 };
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    // Tried again, as the site out of reach: no draft taken from the answer, no link.
    const first = await finish(id);
    expect(first.status).toBe("queued");
    expect(first.url).toBeFalsy();
    expect(made).toEqual([]);
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });

    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => void warnings.push(String(line)));
    const other = await model();
    lose = "create-unsent";
    const again = (await start(other.id, await answers(other.id, { visibility: "draft" }))).body.id;
    expect(await finish(again)).toMatchObject({ status: "queued" });
    vi.mocked(console.warn).mockRestore();
    expect(
      warnings.some((line) => line.includes("a QIDI Maker request failed") && line.includes("socket hang up")),
    ).toBe(true);
  });

  it("stops at a print profile whose file is gone, read through the file door", async () => {
    const own = await model();
    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: own.plates[0] } });
    await fs.rm(join(STORAGE, plate.storagePath));
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "profile-gone" } });
    expect(created()).toEqual([]);
  });

  it("never takes an earlier run's draft of the same picture for the one a lost request made", async () => {
    // Its storage keeps one file for the same bytes: the same picture's crops are one file unless each run's is its own.
    dedupe = true;
    const own = await model();
    expect((await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id)).status).toBe(
      "done",
    );
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    expect(await finish(id)).toMatchObject({ status: "done" });
    // The first run's, its own, and this run's lost one, then its own again.
    expect(created()).toHaveLength(3);
    const [first, , again] = created().map((c) => (c.body.sliceModel as { modelPictureWeb: string }).modelPictureWeb);
    expect(again).not.toBe(first);
  });

  it("takes the profile a request with a lost answer added, rather than adding another", async () => {
    for (const lost of ["profile", "profile-unsent"] as const) {
      const own = await model();
      calls.length = 0;
      made = [];
      posted = false;
      profilesOnModel = [];
      lose = lost;
      const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
      await finish(id);
      expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
      // A lost answer's profile is taken; one whose request never got there is asked for again.
      expect(sentTo("sliceModelConfiguration/add")).toHaveLength(lost === "profile" ? 1 : 2);
      expect(profilesOnModel).toHaveLength(2);
    }
  });

  it("never takes a draft of its title made elsewhere meanwhile for one whose request was lost unsent", async () => {
    const own = await model();
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    // Made in another session: of its title and a draft, but with a cover of its own.
    made.unshift({
      id: "2127722529634185999",
      modelName: "Shopping cart coin",
      status: 1,
      modelPictureWeb: "https://maker-cdn.qidimaker.com/model/picture/elsewhere.jpg",
    });
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(2);
  });

  it("goes on with what it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failNextThreeMf = true;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    expect(await finish(id)).toMatchObject({ status: "done" });
    // The picture, its two cover crops and each plate's picture went once; the 3MF that failed went again.
    expect(puts.filter((p) => p.key.endsWith(".jpg"))).toHaveLength(3);
    expect(puts.filter((p) => p.key.endsWith(".png"))).toHaveLength(2);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toHaveLength(2);
  });

  it("sends a file its storage has already only by its address", async () => {
    const own = await model();
    const print = await prisma.print.findUniqueOrThrow({ where: { id: own.id }, include: { previewImages: true } });
    const picture = await fs.readFile(previewImagePath(print.previewImages[0].id, print.assetsPath));
    stored.set(md5(picture), "https://maker-cdn.qidimaker.com/model/picture/old/photo.jpg");
    expect((await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id)).status).toBe(
      "done",
    );
    expect(puts.some((p) => md5(p.bytes) === md5(picture))).toBe(false);
    expect((created()[0].body.sliceModel as { modelPictures: { modelPictureUrl: string }[] }).modelPictures).toEqual([
      expect.objectContaining({ modelPictureUrl: expect.stringContaining("/old/") }),
    ]);
  });

  it("prepares only the first print profile for a draft, which holds only that one", async () => {
    const own = await model();
    // The wizard lets a draft go whatever its other profiles lack: here, a printer.
    const body = await answers(own.id, { visibility: "draft" });
    body.profiles[1] = { ...body.profiles[1], printer: null };
    expect(await finish((await start(own.id, body)).body.id)).toMatchObject({ status: "done", url: EDIT });
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toHaveLength(1);
    expect(sentTo("printer/3mf/model/validate")).toHaveLength(1);
  });

  it("waits for a printer QIDI Maker knows to be picked", async () => {
    const own = await model();
    const unpicked = await answers(own.id, { visibility: "draft" });
    unpicked.profiles = unpicked.profiles.map((p: Record<string, unknown>) => ({ ...p, printer: null }));
    const job = await finish((await start(own.id, unpicked)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "needs-printer" } });
    expect(created()).toEqual([]);
  });

  it("refuses more tags, or longer ones, than it takes, rather than cutting them", async () => {
    const own = await model();
    const many = await start(own.id, await answers(own.id, { tags: Array.from({ length: 51 }, (_, i) => `tag${i}`) }));
    expect([many.status, many.body.code]).toEqual([400, "TAG_COUNT"]);
    for (const length of [31, 101]) {
      const long = await start(own.id, await answers(own.id, { tags: ["x".repeat(length)] }));
      expect([long.status, long.body.code]).toEqual([400, "TAG_LONG"]);
    }
    expect(calls.filter((c) => c.path.startsWith("file/"))).toEqual([]);
  });

  it("merges a logo printed as an object of its own into the coin, as QIDI Studio prints each object from the bed up", async () => {
    const own = await model([await withInlay(await profile3mf()), await profile3mf()]);
    await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    const sent = puts.find((p) => p.key.endsWith(".3mf"))!;
    const root = await (await JSZip.loadAsync(sent.bytes)).file("3D/3dmodel.model")!.async("string");
    expect(root.match(/<item /g)).toHaveLength(1);
  });

  it("sends nothing of a profile with what only QIDI Studio can fix: a logo that merged would stand past the printer", async () => {
    const own = await model([await withInlay(await profile3mf(), { lift: 400 }), await profile3mf()]);
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error?.message).toMatch(/in QIDI Studio first \(overlapping-objects\)$/);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toEqual([]);
  });

  it("sends no file to storage that isn't Amazon S3's, or for a CDN that isn't its own", async () => {
    for (const change of [() => (storageHost = "files.example.com"), () => (cdnHost = "cdn.example.com")]) {
      const own = await model();
      change();
      const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
      expect(job).toMatchObject({ status: "failed", error: { code: "site-refused" } });
      expect(puts).toEqual([]);
      storageHost = S3_HOST;
      cdnHost = "maker-cdn.qidimaker.com";
    }
  });

  it("keeps the draft as a stopped run's link when the Stop came as the model was made", async () => {
    const own = await model();
    stopOnCreate = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "cancelled", url: EDIT });
    expect(postedCalls()).toEqual([]);
  });

  it("asks nothing more once a Stop came as a 3MF's copy was made", async () => {
    const own = await model();
    checker.around = async () => {
      checker.around = null;
      const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
      await cancelPublishJob(userId, run.id);
    };
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("printer/3mf/model/validate")).toEqual([]);
  });

  it("doesn't post it for review again once a Stop came as its clock was turned down", async () => {
    const own = await model();
    staleOnPost = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(postedCalls()).toHaveLength(1);
  });

  it("asks for no upload address once a Stop came as one was asked for", async () => {
    const own = await model();
    stopOnUploadAddress = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("file/upload/cdns")).toHaveLength(1);
    expect(puts).toEqual([]);
  });
});
