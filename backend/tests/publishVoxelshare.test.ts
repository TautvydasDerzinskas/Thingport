import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { voxelshareReviewTiming } from "../src/providers/voxelshare/publish";
import { previewImagePath } from "../src/services/previewImageService";
import { STORAGE } from "../src/config";
import { join } from "node:path";
import { setUserVoxelshareSession } from "../src/providers/voxelshare/session";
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

// Publishing to VoxelShare against its recorded answers: what its upload page (/model-publisher) calls on its API, and
// the storage it signs addresses for. The real site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves
// the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...voxelshareReviewTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** A token in the site's shape, for the account `subject`, running out on 2099-01-01. */
function jwt(subject: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part({ sub: subject, exp: 4070908800 })}.c2lnbmF0dXJl`;
}

const MODEL_ID = "67974013485604866";
const PROFILE_ID = "67974013485604868";
// Past what a JS number holds: its answer gives a further profile's id as a bare number, which reading the JSON rounds.
const ADDED_ID = "67974390033440768";
const PAGE = `https://www.voxelshare.com/en/models/${MODEL_ID}`;
const EDIT = `https://www.voxelshare.com/en/model-publisher?modelId=${MODEL_ID}&src=draft`;
const STORAGE_HOST = "globalressource.voxelshare.com";
const BUCKET = "iecrawl-1349496149";
// Its search finds a name within others: the one named so isn't always first.
const TAGS = [
  { id: 2208, name: "coins" },
  { id: 2207, name: "coin" },
  { id: 216, name: "dragon" },
];

type Model = { modelId: string; mainImage: { url: string }; userOpStatus: number; status: number; reason?: string };
type Profile = { id: string; modelId: string; md5: string; userOpStatus: number; status: number; reason?: string };

/** Every API call, by path, with its method and what it sent; every file put in its storage. */
const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; type: string; guarded: boolean; bytes: Buffer }[] = [];
/** The user's models and print profiles there, newest first. */
let models: Model[] = [];
let profiles: Profile[] = [];
/** The model's review as it's looked at after it's submitted: each look takes the next, the last one staying; and why
 *  one was turned down, which puts it among the failed ones. */
let reviews: number[] = [];
let modelReason: string | null = null;
/** Each further profile's review as it's looked at, the same way; and why one was turned down. */
let profileReviews: number[] = [];
let profileReason: string | null = null;
/** Where its storage says to put files. */
let storageHost = STORAGE_HOST;
/** Whether its storage fails the next 3MF once (a 503). */
let failNextThreeMf = false;
/** A request whose answer is lost though the site did it, or one lost before it got there. */
let lose: "create" | "create-unsent" | "profile" | "profile-unsent" | null = null;
/** What its server reads a 3MF as: a Flashforge slicer's project, by its header's id, unless told otherwise. */
let readAsProject: boolean | null = null;
/** Whether its server finds each 3MF one of the user's profiles there already. */
let alreadyOwn = false;
/** A path whose next answer is an HTTP failure with a body that reads as done, and that does nothing. */
let httpFailure: { path: string; status: number } | null = null;
/** Whether its lists give ids as bare numbers, past what a JS number holds, rather than as text. */
let numericIds = false;
/** Whether a Stop comes as a file's upload address is asked for, or as the model is made. */
let stopOnUploadAddress = false;
let stopOnCreate = false;

const stored = new Map<string, Buffer>();
let storageCount = 0;

async function stopRun() {
  const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
  await cancelPublishJob(userId, run.id);
}

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const raw = (text: string) => new Response(text, { status: 200, headers: { "content-type": "application/json" } });
    const ok = (data: unknown) => raw(JSON.stringify({ code: 0, msg: "OK", data, timestamp: Date.now() }));
    if (url.hostname === storageHost && init?.method === "PUT") {
      const key = url.pathname;
      if (failNextThreeMf && key.endsWith(".3mf")) {
        failNextThreeMf = false;
        return new Response("busy", { status: 503 });
      }
      const bytes = Buffer.from(init.body as Uint8Array);
      stored.set(key, bytes);
      puts.push({
        host: url.hostname,
        key,
        type: new Headers(init.headers).get("content-type") ?? "",
        guarded: Boolean((init as { dispatcher?: unknown }).dispatcher),
        bytes,
      });
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== "api.voxelshare.com") return new Response("not here", { status: 404 });
    const path = url.pathname.replace(/^\/api\//, "");
    const method = String(init?.method ?? "GET");
    const body =
      method === "GET"
        ? Object.fromEntries(url.searchParams)
        : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    calls.push({ path, method, body });
    if (httpFailure?.path === path) {
      const { status } = httpFailure;
      httpFailure = null;
      return new Response(
        JSON.stringify({ code: 0, msg: "OK", data: { modelId: MODEL_ID, configId: PROFILE_ID, items: [] } }),
        {
          status,
          headers: { "content-type": "application/json" },
        },
      );
    }
    switch (path) {
      case "v3/model/category/recommend-list":
        return ok({ items: [{ id: 6, name: "Art", children: [{ id: 9, name: "Coins & Badges" }] }] });
      case "v3/model/tags": {
        const name = String(body.name ?? "").toLowerCase();
        return ok({ items: name ? TAGS.filter((t) => t.name.includes(name)) : [] });
      }
      case "v3/model/upload/config": {
        if (stopOnUploadAddress) {
          stopOnUploadAddress = false;
          await stopRun();
        }
        // Its storage names each file itself, whatever key it's sent.
        const sent = String((body.keys as string[])[0]);
        const folder = body.opType === "model_file_upload" ? "files" : "images";
        const key = `/voxelshare/model/${folder}/20261201/${String(++storageCount).padStart(32, "0")}${sent.slice(sent.lastIndexOf("."))}`;
        return ok({
          source: "tencent",
          bucket: BUCKET,
          items: [{ url: `https://${storageHost}${key}?sign=x`, key, source: "tencent", bucket: BUCKET }],
        });
      }
      case "v3/model/3mf_extract": {
        const bytes = stored.get(String(body.key));
        const zip = bytes ? await JSZip.loadAsync(bytes) : null;
        const header = (await zip?.file("Metadata/slice_info.config")?.async("string")) ?? "";
        const settings = JSON.parse((await zip?.file("Metadata/project_settings.config")?.async("string")) ?? "{}");
        const project = readAsProject ?? /<header>[\s\S]*<uuid value="[0-9a-f]{32}"\/>[\s\S]*<\/header>/.test(header);
        if (!project) return ok({ orcaFlag: 2 });
        return ok({
          orcaFlag: 1,
          md5Flag: alreadyOwn ? 1 : 0,
          plateImages: [],
          layerHeight: 0.2,
          wallLoops: 2,
          sparseInfillDensity: 15,
          deviceModels: String(settings.printer_model ?? "").replace(/^Flashforge /, ""),
        });
      }
      case "v3/model/publish": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          await stopRun();
        }
        const config = body.printConfig as Record<string, unknown>;
        if (body.id) {
          const draft = models.find((m) => m.modelId === body.id)!;
          draft.userOpStatus = Number(body.userOpStatus);
          const profile = profiles.find((p) => p.id === config.configId)!;
          profile.userOpStatus = Number(config.userOpStatus);
          return ok({ modelId: draft.modelId, configId: profile.id, userOpStatus: draft.userOpStatus });
        }
        const cover = (body.mainImage as { key: string }).key;
        models.unshift({
          modelId: MODEL_ID,
          mainImage: { url: `https://webimage.voxelshare.com${cover}?t=1&sign=2` },
          userOpStatus: Number(body.userOpStatus),
          status: 0,
        });
        profiles.unshift({
          id: PROFILE_ID,
          modelId: MODEL_ID,
          md5: String(config.md5),
          userOpStatus: Number(config.userOpStatus),
          status: 0,
        });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ modelId: MODEL_ID, configId: PROFILE_ID, userOpStatus: body.userOpStatus });
      }
      case "v3/model/print_config/add": {
        if (lose === "profile-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        const id = String(BigInt(ADDED_ID) + BigInt(profiles.filter((p) => p.id !== PROFILE_ID).length));
        profiles.unshift({ id, modelId: String(body.modelId), md5: String(body.md5), userOpStatus: 1, status: 0 });
        if (lose === "profile") {
          lose = null;
          throw new Error("socket hang up");
        }
        // As it answers: the id a bare number, past what a JS number holds.
        return raw(`{"code":0,"msg":"OK","data":{"configId":${id},"userOpStatus":1},"timestamp":${Date.now()}}`);
      }
      case "v3/model/detail/info": {
        const mine = models.find((m) => m.modelId === body.modelId);
        if (mine && mine.userOpStatus === 1 && !mine.reason) {
          mine.status = reviews.length > 1 ? reviews.shift()! : (reviews[0] ?? 0);
          if (mine.status === 0 && modelReason) mine.reason = modelReason;
        }
        return ok({ modelId: body.modelId, status: mine?.status ?? 0, userOpStatus: mine?.userOpStatus });
      }
      case "v3/model/detail/print_config_detail": {
        const profile = profiles.find((p) => p.id === body.id);
        if (profile && !profile.reason) {
          profile.status = profileReviews.length > 1 ? profileReviews.shift()! : (profileReviews[0] ?? 1);
          if (profile.status === 0 && profileReason) profile.reason = profileReason;
        }
        return ok({ id: body.id, status: profile?.status ?? 0 });
      }
      case "v3/model/self/creator/model_list":
      case "v3/model/self/creator/print_configs": {
        const list: (Model | Profile)[] = path.endsWith("model_list") ? models : profiles;
        const listed = list.filter((item) =>
          body.status === "draft"
            ? item.userOpStatus === 3
            : body.status === "failed"
              ? Boolean(item.reason)
              : body.status === "published"
                ? item.status === 1
                : item.userOpStatus === 1 && item.status === 0 && !item.reason,
        );
        const size = Number(body.pageSize);
        const from = (Number(body.pageNumber) - 1) * size;
        const items = listed
          .slice(from, from + size)
          .map((item) => ("reason" in item && item.reason ? { ...item, rejectReason: item.reason } : item));
        const text = JSON.stringify({
          code: 0,
          msg: "OK",
          data: { pageNumber: Number(body.pageNumber), pageSize: size, total: listed.length, items },
        });
        return raw(numericIds ? text.replace(/"(modelId|id)":"(\d+)"/g, '"$1":$2') : text);
      }
      default:
        return raw(JSON.stringify({ code: 110003, msg: "Not Found", data: null }));
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S: for none of Flashforge's printers until one is picked. */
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

/** A Flash Studio project for an Adventurer 5M with an id in its header already: sent as it is. */
async function flashStudio3mf(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await profile3mf());
  const root = await zip.file("3D/3dmodel.model")!.async("string");
  zip.file("3D/3dmodel.model", root.replace("BambuStudio-02.07.01.57", "BambuStudio-01.10.01.50"));
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({
      printer_settings_id: "Flashforge Adventurer 5M 0.4 Nozzle",
      printer_model: "Flashforge Adventurer 5M",
      printer_variant: "0.4",
      nozzle_diameter: ["0.4"],
      layer_height: "0.2",
      wall_loops: "2",
      sparse_infill_density: "15%",
      filament_colour: ["#FF0000"],
    }),
  );
  zip.file(
    "Metadata/slice_info.config",
    `<?xml version="1.0" encoding="UTF-8"?>\n<config><header><header_item key="X-BBL-Client-Type" value="slicer"/><uuid value="${"a".repeat(32)}"/></header></config>\n`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

/** The user's model with two print profiles (the files given, else two Bambu projects) and a picture of its own. */
async function model(files?: [Buffer, Buffer]): Promise<{ id: string; plates: string[]; picture: string }> {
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
  const print = await prisma.print.findUniqueOrThrow({ where: { id: printId }, include: { previewImages: true } });
  return { id: printId, plates: plates.map((p) => p.id), picture: print.previewImages[0].id };
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/voxelshare`).set(auth());
const AD5M = { id: "flashforge-adventurer5m", nozzle: "0.4" };

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "9",
    license: "CC-BY-4.0",
    tags: ["Coin", "not on the site"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>, i: number) => ({
      ...p,
      title: `AD5M profile ${i + 1}`,
      printer: AD5M,
    })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/voxelshare`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const publishes = () => sentTo("v3/model/publish");
const created = () => publishes().filter((c) => !c.body.id);
const submitted = () => publishes().filter((c) => c.body.id);
const added = () => sentTo("v3/model/print_config/add");
const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");

describe("publishing a model to VoxelShare", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "VoxelShare publisher", email: `vs-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(voxelshareReviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    stored.clear();
    alreadyOwn = false;
    models = [];
    profiles = [];
    reviews = [];
    modelReason = null;
    profileReviews = [];
    profileReason = null;
    storageHost = STORAGE_HOST;
    failNextThreeMf = false;
    lose = null;
    readAsProject = null;
    numericIds = false;
    httpFailure = null;
    stopOnUploadAddress = false;
    stopOnCreate = false;
    checker.around = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserVoxelshareSession(userId, jwt("1"));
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
    Object.assign(voxelshareReviewTiming, review);
  });

  it("starts the wizard on Flashforge's printers, its licences and its categories as its form offers them", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_slicer]).toEqual(["flashforge", "orca-flashforge"]);
    expect(res.body.options.licenses).toEqual([
      "CC0-1.0",
      "CC-BY-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-ND-4.0",
      "sdfl",
    ]);
    expect(res.body.options.categories).toContainEqual({ id: "9", name: "Coins & Badges", parent_id: "6" });
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await finish((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft: its first 3MF a Flash Studio project its server reads, put where it signs", async () => {
    const own = await model();
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(submitted()).toEqual([]);
    expect(added()).toEqual([]);

    // Every file went to its storage, at the address it signed, through the guarded connection.
    expect(puts.length).toBeGreaterThan(0);
    expect(puts.every((p) => p.host === STORAGE_HOST && p.guarded)).toBe(true);
    // Under a name as its page makes one, which its storage replaces with its own.
    const configs = sentTo("v3/model/upload/config").map((c) => c.body);
    expect(configs.map((c) => (c.keys as string[])[0])).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\/model\/3mf\/\d{8}\/[0-9a-f-]{36}\.3mf$/),
        expect.stringMatching(/^\/model\/cover\/\d{8}\/[0-9a-f-]{36}\.jpg$/),
        expect.stringMatching(/^\/model_image\/\d{8}\/[0-9a-f-]{36}_0\.(jpg|png)$/),
      ]),
    );

    // The 3MF: a project for the Flashforge printer picked, with the id in its header its server asks for.
    const threeMf = puts.find((p) => p.key.endsWith(".3mf"))!;
    expect(threeMf.type).toBe("application/octet-stream");
    const zip = await JSZip.loadAsync(threeMf.bytes);
    const settings = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
    expect(settings.printer_settings_id).toBe("Flashforge Adventurer 5M 0.4 Nozzle");
    expect(await zip.file("Metadata/slice_info.config")!.async("string")).toMatch(
      /<header><header_item key="X-BBL-Client-Type" value="slicer"\/>.*<uuid value="[0-9a-f]{32}"\/><\/header>/,
    );
    // Read by its server where it was put, by its digest, before the model was made.
    const [extract] = sentTo("v3/model/3mf_extract");
    expect(extract.body).toEqual({ key: threeMf.key, bucket: BUCKET, source: "tencent", md5: md5(threeMf.bytes) });
    expect(calls.indexOf(extract)).toBeLessThan(calls.indexOf(created()[0]));

    const [{ body }] = created();
    expect(body).toMatchObject({
      modelName: "Shopping cart coin",
      content: "<p>A <strong>coin</strong>.</p>",
      lang: "en",
      l1Cate: 6,
      l2Cate: 9,
      license: "CC BY",
      privateFlag: true,
      aigc: false,
      nsfw: false,
      // Only its own tag of the two, by its id.
      tags: [{ id: 2207 }],
      sourceFiles: [],
      userOpStatus: 3,
    });
    expect(body).not.toHaveProperty("sourceInfo");
    // The cover cut 4:3, the first of its pictures, then the model's picture.
    const images = body.images as { key: string; aspectRatio: number }[];
    expect(body.mainImage).toEqual(images[0]);
    expect(images.map((i) => i.aspectRatio)).toEqual([4 / 3, 1]);
    const cover = await sharp(puts.find((p) => p.key === images[0].key)!.bytes).metadata();
    expect([cover.format, (cover.width ?? 0) / (cover.height ?? 1)]).toEqual(["jpeg", 4 / 3]);

    // Its first profile with it: its description the profile's title, then the model's.
    expect(body.printConfig).toMatchObject({
      configId: "",
      name: "AD5M profile 1",
      content: "<p>AD5M profile 1</p><p>A <strong>coin</strong>.</p>",
      tmfFile: { key: threeMf.key, bucket: BUCKET, source: "tencent", size: threeMf.bytes.length },
      md5: md5(threeMf.bytes),
      deviceModels: "Adventurer 5M",
      privateFlag: true,
      userOpStatus: 3,
    });
    // None picked for it: its first plate's picture.
    const config = body.printConfig as { mainImage: { key: string }; images: { key: string }[] };
    expect(config.images).toEqual([config.mainImage]);
    expect(puts.find((p) => p.key === config.mainImage.key)!.type).toBe("image/png");
  });

  it("publishes privately: submits the draft, adds its other profiles in review, and waits for each review", async () => {
    const own = await model();
    reviews = [0, 1];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // In review at first: the run gives way with its draft as the link, and its page isn't one of the model's yet.
    expect(await finish(id)).toMatchObject({ status: "reviewing", url: EDIT });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    // Its other profile is on it already: a model in review takes them.
    expect(added()).toHaveLength(1);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([PAGE]);

    expect(created()).toHaveLength(1);
    expect(submitted()).toHaveLength(1);
    const [{ body }] = submitted();
    expect(body).toMatchObject({ id: MODEL_ID, userOpStatus: 1, privateFlag: true });
    expect(body).not.toHaveProperty("publishTime");
    expect(body.printConfig).toMatchObject({ configId: PROFILE_ID, userOpStatus: 1 });
    expect(added()[0].body).toMatchObject({
      modelId: MODEL_ID,
      configId: "",
      name: "AD5M profile 2",
      userOpStatus: 1,
      privateFlag: true,
    });
    // Its review looked at by the id it gave, read off its answer's text whole.
    expect(sentTo("v3/model/detail/print_config_detail").map((c) => c.body.id)).toContain(ADDED_ID);
    expect(added()).toHaveLength(1);
  });

  it("waits for each further profile's review, and says when one is turned down", async () => {
    const own = await model();
    reviews = [1];
    profileReviews = [0, 1];
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    // The model is out and its page a link; its second profile is in review, which the run gives way to.
    expect(await finish(id)).toMatchObject({ status: "reviewing", url: PAGE });
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(added()).toHaveLength(1);

    const other = await model();
    models = [];
    profiles = [];
    profileReviews = [0];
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

  it("says when its review turns the model down, in the site's words", async () => {
    const own = await model();
    reviews = [0];
    modelReason = "Pictures don't show the model";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "rejected", message: "Pictures don't show the model" },
    });
    expect(submitted()[0].body).toMatchObject({ privateFlag: false });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
  });

  it("names a remix's original, and takes no reuploads", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/12345-coin";
    const job = await finish(
      (await start(own.id, await answers(own.id, { visibility: "draft", source: "remix", original_url: original })))
        .body.id,
    );
    expect(job.status).toBe("done");
    expect(created()[0].body.sourceInfo).toEqual({ url: original });
    const reupload = await start(own.id, await answers(own.id, { source: "reupload", original_url: original }));
    expect(reupload.status).toBe(400);
  });

  it("merges a logo printed as an object of its own into the coin, as Flash Studio prints each object from the bed up", async () => {
    const own = await model([await withInlay(await profile3mf()), await profile3mf()]);
    await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    const sent = puts.find((p) => p.key.endsWith(".3mf"))!;
    const root = await (await JSZip.loadAsync(sent.bytes)).file("3D/3dmodel.model")!.async("string");
    expect(root.match(/<item /g)).toHaveLength(1);
  });

  it("sends nothing of a profile with what only Flash Studio can fix: a logo that merged would stand past the printer", async () => {
    const own = await model([await withInlay(await profile3mf(), { lift: 400 }), await profile3mf()]);
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error?.message).toMatch(/in Flash Studio first \(overlapping-objects\)$/);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toEqual([]);
  });

  it("won't take a model without a description, as the site won't publish one", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { description: "  " }));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION"]);
    // Nor one of only pictures from this instance, which don't go there.
    const pictures = await start(own.id, await answers(own.id, { description: "![render](/api/print/x/images/y)\n" }));
    expect([pictures.status, pictures.body.code]).toEqual([400, "DESCRIPTION_PICTURES_ONLY"]);
    expect(calls.filter((c) => c.path.startsWith("v3/model/upload"))).toEqual([]);
  });

  it("sends a picture its pages don't take as a JPEG", async () => {
    const own = await model();
    const print = await prisma.print.findUniqueOrThrow({ where: { id: own.id } });
    const webp = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#3366cc" } })
      .webp()
      .toBuffer();
    await fs.writeFile(previewImagePath(own.picture, print.assetsPath), webp);
    const job = await finish(
      (
        await start(
          own.id,
          await answers(own.id, {
            visibility: "draft",
            profiles: (await answers(own.id)).profiles.map((p: Record<string, unknown>) => ({
              ...p,
              pictures: [own.picture],
            })),
          }),
        )
      ).body.id,
    );
    expect(job.status).toBe("done");
    const pictures = puts.filter((p) => !p.key.endsWith(".3mf"));
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) {
      expect(["jpeg", "png", "gif"]).toContain((await sharp(picture.bytes).metadata()).format);
    }
    // Its profile's picture is the one picked for it, put up for the profile.
    const config = created()[0].body.printConfig as { images: { key: string }[] };
    expect(config.images).toHaveLength(1);
    expect(puts.find((p) => p.key === config.images[0].key)!.type).toBe("image/jpeg");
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
      models.unshift({
        modelId: `679740134856048${String(i).padStart(2, "0")}`,
        mainImage: { url: `https://webimage.voxelshare.com/voxelshare/model/images/20261201/other-${i}.jpg` },
        userOpStatus: 3,
        status: 0,
      });
    }
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(1);
    expect(sentTo("v3/model/self/creator/model_list").map((c) => c.body.pageNumber)).toEqual(["1", "2"]);
  });

  it("never makes the draft, or adds the profile, again when its search can't reach the end of the user's lists", async () => {
    const own = await model();
    lose = "create";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    // More drafts the user changed since than its pages go through: it can't tell whether its own is among the rest.
    for (let i = 0; i < 500; i++) {
      models.unshift({
        modelId: String(68000000000000000n + BigInt(i)),
        mainImage: { url: `https://webimage.voxelshare.com/voxelshare/model/images/20261201/newer-${i}.jpg` },
        userOpStatus: 3,
        status: 0,
      });
    }
    expect(await finish(id)).toMatchObject({
      status: "failed",
      error: { code: "site-refused", message: expect.stringContaining("look through all your drafts") },
    });
    expect(created()).toHaveLength(1);

    const other = await model();
    models = [];
    profiles = [];
    calls.length = 0;
    lose = "profile";
    const again = (await start(other.id, await answers(other.id, { visibility: "private" }))).body.id;
    await finish(again);
    for (let i = 0; i < 500; i++) {
      profiles.unshift({
        id: String(68100000000000000n + BigInt(i)),
        modelId: "68000000000000999",
        md5: "0".repeat(32),
        userOpStatus: 1,
        status: 0,
      });
    }
    expect(await finish(again)).toMatchObject({
      status: "failed",
      error: { code: "site-refused", message: expect.stringContaining("look through all your print profiles") },
    });
    expect(added()).toHaveLength(1);
  });

  it("never takes a draft made elsewhere meanwhile for one whose request was lost unsent", async () => {
    const own = await model();
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    // Made in another session: of its title and a draft, but with a cover of its own.
    models.unshift({
      modelId: "67974013485604999",
      mainImage: { url: "https://webimage.voxelshare.com/voxelshare/model/images/20261201/elsewhere.jpg" },
      userOpStatus: 3,
      status: 0,
    });
    reviews = [1];
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    expect(created()).toHaveLength(2);
    // Submitted as the draft it made, with that draft's profile.
    expect(submitted()[0].body).toMatchObject({ id: MODEL_ID, printConfig: { configId: PROFILE_ID } });
  });

  it("finds its draft, its profiles and a turned-down one in lists that give their ids as bare numbers", async () => {
    numericIds = true;
    const own = await model();
    lose = "create";
    reviews = [1];
    profileReviews = [0];
    profileReason = "The profile doesn't slice";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    const job = await finish(id);
    // The draft its lost answer made, and that draft's profile, found by their ids past what a JS number holds.
    expect(created()).toHaveLength(1);
    expect(submitted()[0].body).toMatchObject({ id: MODEL_ID, printConfig: { configId: PROFILE_ID } });
    // The further profile turned down, found among the failed ones, with why.
    expect(job).toMatchObject({ status: "failed", error: { code: "rejected", message: "The profile doesn't slice" } });

    // A profile's lost answer: the one it added is found on the model the same way.
    const other = await model();
    models = [];
    profiles = [];
    calls.length = 0;
    profileReviews = [1];
    profileReason = null;
    lose = "profile";
    const again = (await start(other.id, await answers(other.id, { visibility: "private" }))).body.id;
    await finish(again);
    expect(await finish(again)).toMatchObject({ status: "done", url: PAGE });
    expect(added()).toHaveLength(1);
  });

  it("keeps a failed request's cause in the log as it tries again", async () => {
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => void warnings.push(String(line)));
    const own = await model();
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "queued" });
    vi.mocked(console.warn).mockRestore();
    expect(
      warnings.some((line) => line.includes("a VoxelShare request failed") && line.includes("socket hang up")),
    ).toBe(true);
  });

  it("takes the profile a request with a lost answer added, rather than adding another", async () => {
    for (const lost of ["profile", "profile-unsent"] as const) {
      const own = await model();
      calls.length = 0;
      models = [];
      profiles = [];
      reviews = [1];
      lose = lost;
      const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
      await finish(id);
      expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
      // A lost answer's profile is taken; one whose request never got there is asked for again.
      expect(added()).toHaveLength(lost === "profile" ? 1 : 2);
      expect(profiles.filter((p) => p.modelId === MODEL_ID)).toHaveLength(2);
    }
  });

  it("never takes another plate's profile of the same bytes for the one a lost request was to add", async () => {
    const same = await flashStudio3mf();
    const own = await model([same, same]);
    reviews = [1];
    lose = "profile-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    expect(await finish(id)).toMatchObject({ status: "done", url: PAGE });
    // Both plates' 3MFs went as the same bytes, so their digests are one.
    const sent = puts.filter((p) => p.key.endsWith(".3mf"));
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((p) => md5(p.bytes))).size).toBe(1);
    // The first profile, of the same digest, isn't taken for the one whose request never got there: it's asked again.
    expect(added()).toHaveLength(2);
    expect(profiles.filter((p) => p.modelId === MODEL_ID)).toHaveLength(2);
    expect(sentTo("v3/model/detail/print_config_detail").map((c) => c.body.id)).toContain(ADDED_ID);
  });

  it("goes on with what it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failNextThreeMf = true;
    reviews = [1];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    expect(await finish(id)).toMatchObject({ status: "done" });
    // The picture, the cover and each profile's plate picture went once; the 3MF that failed went again.
    expect(puts.filter((p) => !p.key.endsWith(".3mf"))).toHaveLength(4);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toHaveLength(2);
    expect(sentTo("v3/model/tags")).toHaveLength(2);
  });

  it("says why a 3MF its server won't read, or one the user has there already, can't go", async () => {
    for (const [change, message] of [
      [() => (readAsProject = false), /Flash Studio project/],
      [() => ((readAsProject = null), (alreadyOwn = true)), /already/],
    ] as const) {
      const own = await model();
      calls.length = 0;
      change();
      const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
      expect(job).toMatchObject({ status: "failed", error: { code: "site-refused", message } });
      expect(created()).toEqual([]);
    }
  });

  it("takes no HTTP failure for a done answer, whatever its body says", async () => {
    const own = await model();
    httpFailure = { path: "v3/model/category/recommend-list", status: 503 };
    expect((await form(own.id)).status).not.toBe(200);
    httpFailure = { path: "v3/model/publish", status: 503 };
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    // Tried again, as the site out of reach: no draft taken from the answer, no link.
    const first = await finish(id);
    expect(first.status).toBe("queued");
    expect(first.url).toBeFalsy();
    expect(models).toEqual([]);
    expect(await finish(id)).toMatchObject({ status: "done", url: EDIT });
    expect(models).toHaveLength(1);
  });

  it("stops at a print profile whose file is gone, read through the file door", async () => {
    const own = await model();
    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: own.plates[0] } });
    await fs.rm(join(STORAGE, plate.storagePath));
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "profile-gone" } });
    expect(created()).toEqual([]);
  });

  it("prepares only the first print profile for a draft, which holds only that one", async () => {
    const own = await model();
    // The wizard lets a draft go whatever its other profiles lack: here, a printer.
    const body = await answers(own.id, { visibility: "draft" });
    body.profiles[1] = { ...body.profiles[1], printer: null };
    expect(await finish((await start(own.id, body)).body.id)).toMatchObject({ status: "done", url: EDIT });
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toHaveLength(1);
    expect(sentTo("v3/model/3mf_extract")).toHaveLength(1);
  });

  it("waits for a Flashforge printer to be picked", async () => {
    const own = await model();
    const unpicked = await answers(own.id, { visibility: "draft" });
    unpicked.profiles = unpicked.profiles.map((p: Record<string, unknown>) => ({ ...p, printer: null }));
    const job = await finish((await start(own.id, unpicked)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "needs-printer" } });
    expect(created()).toEqual([]);
  });

  it("sends no file to storage that isn't its own", async () => {
    const own = await model();
    storageHost = "files.example.com";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(puts).toEqual([]);
  });

  it("goes no further with a run once another account's sign-in is there", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await setUserVoxelshareSession(userId, jwt("2"));
    reviews = [1];
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "other-account" } });
    expect(added()).toHaveLength(1);
  });

  it("keeps the draft as a stopped run's link when the Stop came as the model was made", async () => {
    const own = await model();
    stopOnCreate = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "cancelled", url: EDIT });
    expect(submitted()).toEqual([]);
  });

  it("asks nothing more once a Stop came as a 3MF's copy was made", async () => {
    const own = await model();
    checker.around = async () => {
      checker.around = null;
      await stopRun();
    };
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("v3/model/3mf_extract")).toEqual([]);
  });

  it("asks for no upload address once a Stop came as one was asked for", async () => {
    const own = await model();
    stopOnUploadAddress = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("v3/model/upload/config")).toHaveLength(1);
    expect(puts).toEqual([]);
  });
});
