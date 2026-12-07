import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import fs from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { snapmakerReviewTiming } from "../src/providers/snapmaker/publish";
import { normalizeSnapmakerToken, setUserSnapmakerToken } from "../src/providers/snapmaker/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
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

// Publishing to Snapmaker Space against its recorded answers: what its upload page (/creator/upload) calls on its API,
// the storage it signs addresses for and the list of brands it turns profiles down for. The real site is never called:
// docs/PROVIDER_DEVELOPMENT.md's live check proves the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...snapmakerReviewTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** A token in the site's shape, for its user `account`, running out on 2099-01-01. */
function jwt(account: number | null): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: "someone", ...(account === null ? {} : { userId: account }), exp: 4070908800 };
  return `${part({ alg: "RS256" })}.${part(claims)}.c2lnbmF0dXJl`;
}

const MODEL_ID = "56659";
const FIRST_PROFILE = 61576;
const PAGE = `https://space.snapmaker.com/en/model/${MODEL_ID}`;
const EDIT = `https://space.snapmaker.com/en/creator/upload?editId=${MODEL_ID}`;
const STORAGE_HOST = "snapmaker-model.175878a0bf783736479d4efc09559960.r2.cloudflarestorage.com";
const CDN = "https://cdn-model.snapmaker.com";
const DOWNLOADS = "https://models.snapmaker.com/models/download";

type Model = { id: string; cover_url: string; status: number; review_note: string | null };
type Profile = { id: string; model_id: string; file_url: string; status: number; offline_note: string | null };

/** Every API call, by path, with its method and what it sent; every file put in its storage. */
const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; type: string; guarded: boolean; bytes: Buffer }[] = [];
/** The user's models and print profiles there, newest first. */
let models: Model[] = [];
let profiles: Profile[] = [];
/** The model's state each time its owner's detail is read after it's submitted: each read takes the next, the last one
 *  staying; and each profile's the same way (following the model's where none is given). */
let reviews: number[] = [];
let profileReviews: number[] = [];
let modelReason: string | null = null;
let profileReason: string | null = null;
/** Where its storage says to put files, and its CDN to show them from. */
let storageHost = STORAGE_HOST;
let cdn = CDN;
/** Whether its storage fails the next 3MF once (a 503). */
let failNextThreeMf = false;
/** A request whose answer is lost though the site did it, or one lost before it got there. */
let lose: "create" | "create-unsent" | null = null;
/** Whether the model's making answer leaves out its profiles' ids. */
let noProfileIds = false;
/** Whether a submitted model stays a draft (its profiles too) until it's submitted on its own. */
let staysDraft = false;
/** Whether the model's own submit shows only from the read after next; and how many reads of its state come without
 *  it. */
let submitLags = false;
let lagging: Model | null = null;
let unreadableDetails = 0;
/** A path whose next answer is an HTTP failure with a body that reads as done, and that does nothing. */
let httpFailure: { path: string; status: number } | null = null;
/** The brands it turns profiles down for; null where its list can't be read. */
let blocked: { vendor: string; nameKeywords: string[]; vendorKeywords: string[] }[] | null = [];
/** Whether a Stop comes as a file's upload address is asked for, or as the model is made. */
let stopOnUploadAddress = false;
let stopOnCreate = false;
/** Whether the lists of the user's models and print profiles are out of reach (an HTTP 503), or answer without a list. */
let listsDown = false;
let listsUnreadable = false;
/** Whether the next save makes the model but answers without its id; and whether the user's list then names it
 *  without one too. */
let saveWithoutId = false;
let listedWithoutId = false;
/** Whether the lists' rows come as something other than rows. */
let listsMalformed = false;
/** Its list of brands' last failed answer, to see it was let go. */
let blocklistFailure: Response | null = null;

const stored = new Map<string, Buffer>();
let storageCount = 0;

async function stopRun() {
  const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
  await cancelPublishJob(userId, run.id);
}

function nextOf(list: number[], fallback: number): number {
  return list.length > 1 ? list.shift()! : (list[0] ?? fallback);
}

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const ok = (data: unknown) => json({ code: 200, msg: "success", data });
    if (url.hostname === storageHost && init?.method === "PUT") {
      const key = url.pathname.slice(1);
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
    if (url.href === `${CDN}/config/blacklist.json`) {
      if (blocked) return json({ version: 2, entries: blocked });
      blocklistFailure = new Response("gone", { status: 404 });
      return blocklistFailure;
    }
    if (url.hostname !== "api-models.snapmaker.com") return new Response("not here", { status: 404 });
    const path = url.pathname.replace(/^\/api/, "");
    const method = String(init?.method ?? "GET");
    const body =
      method === "GET"
        ? Object.fromEntries(url.searchParams)
        : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    calls.push({ path, method, body });
    if (httpFailure?.path === path) {
      const { status } = httpFailure;
      httpFailure = null;
      return json({ code: 200, msg: "success", data: { id: MODEL_ID, status: 30, insertedProfiles: [] } }, status);
    }
    if (method === "PATCH" && /^\/model\/\d+\/status$/.test(path)) {
      const mine = models.find((m) => path === `/model/${m.id}/status`);
      if (mine && body.action === "submit") {
        if (submitLags) lagging = mine;
        else mine.status = 20;
      }
      return ok(null);
    }
    if (method === "PATCH" && /^\/model\/profiles\/\d+\/status$/.test(path)) {
      const profile = profiles.find((p) => path === `/model/profiles/${p.id}/status`);
      if (profile && body.action === "submit") profile.status = 20;
      return ok({ success: true });
    }
    switch (path) {
      case "/model/category/tree":
        return ok([
          {
            id: 1,
            parentId: null,
            nameKey: "Categories",
            children: [
              { id: 108, parentId: 1, nameKey: "Household", children: [{ id: 139, parentId: 108, nameKey: "Decor" }] },
              { id: 112, parentId: 1, nameKey: "Toys & Games", children: [] },
            ],
          },
        ]);
      case "/model/upload": {
        if (stopOnUploadAddress) {
          stopOnUploadAddress = false;
          await stopRun();
        }
        // Its storage names each file itself, whatever name it's sent.
        const name = String((body.fileNames as string[])[0]);
        const key = `${String(body.useType)}/20261201/183998/${String(++storageCount).padStart(16, "0")}${name.slice(name.lastIndexOf("."))}`;
        // A picture is shown from its CDN; a model file, kept private, is had from its downloads' address.
        const file = body.useType === "snapmaker/model-file";
        return ok({
          cdnPrefix: file ? null : cdn,
          workerDomain: file ? DOWNLOADS : null,
          urls: [`https://${storageHost}/${key}?X-Amz-Signature=x`],
          keys: [key],
        });
      }
      case "/model/save": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          await stopRun();
        }
        const status = body.action === "draft" || staysDraft ? 10 : 20;
        models.unshift({
          id: listedWithoutId ? "" : MODEL_ID,
          cover_url: String(body.cover_url),
          status,
          review_note: null,
        });
        const inserted = (body.profiles as { model: string }[]).map((profile, i) => {
          const made = {
            id: String(FIRST_PROFILE + i),
            model_id: MODEL_ID,
            file_url: profile.model,
            status,
            offline_note: null,
          };
          profiles.unshift(made);
          return { id: made.id, sourceFileUrl: made.file_url };
        });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (saveWithoutId) {
          saveWithoutId = false;
          return ok({ status });
        }
        return ok({ id: MODEL_ID, status, insertedProfiles: noProfileIds ? [] : inserted });
      }
      case "/model/edit-detail": {
        if (unreadableDetails > 0) {
          unreadableDetails -= 1;
          return ok({ id: body.id });
        }
        const mine = models.find((m) => m.id === body.id);
        const own = profiles.filter((p) => p.model_id === body.id);
        if (mine && mine.status !== 10 && mine.status !== 40) {
          mine.status = nextOf(reviews, 20);
          if (mine.status === 40) mine.review_note = modelReason;
          for (const profile of own.filter((p) => p.status !== 10 && p.status !== 40)) {
            profile.status = nextOf([...profileReviews], mine.status);
            if (profile.status === 40) profile.offline_note = profileReason;
          }
          if (profileReviews.length > 1) profileReviews.shift();
        }
        const answer = ok({
          id: body.id,
          status: mine?.status ?? 50,
          printProfiles: own.map((p) => ({ id: p.id, status: p.status })),
        });
        // A lagging submit: still a draft in this answer, in review from the next.
        if (mine && mine === lagging) {
          mine.status = 20;
          lagging = null;
        }
        return answer;
      }
      case "/model/my":
      case "/model/my/print-profiles": {
        if (listsDown) return json({ code: 500, msg: "busy", data: null }, 503);
        if (listsUnreadable) return ok({ total: 0 });
        if (listsMalformed) return ok({ list: [null], total: 1 });
        const list: (Model | Profile)[] = path === "/model/my" ? models : profiles;
        const size = Number(body.pageSize);
        const from = (Number(body.page) - 1) * size;
        return ok({ list: list.slice(from, from + size), total: list.length, page: Number(body.page), pageSize: size });
      }
      default:
        return json({ code: 712001, msg: "Model not found", data: null });
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S, with its plate and the plate's picture: for no printer the site takes until
 *  the U1 is picked. `settings` changes its print settings. */
async function profile3mf(
  plateColour = "#123456",
  settings: Record<string, unknown> = {},
  {
    application = "BambuStudio-02.07.01.57",
    picture,
    inlay = false,
    at = [128, 128],
  }: { application?: string; picture?: Buffer; inlay?: boolean; at?: [number, number] } = {},
): Promise<Buffer> {
  const zip = new JSZip();
  // A logo inside the coin, as an object of its own in its second colour: placed where the coin is.
  const place = `transform="1 0 0 0 1 0 0 0 1 ${at[0]} ${at[1]} 0" printable="1"`;
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">${application}</metadata>
 <resources>
  <object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1"/></components></object>
  ${inlay ? `<object id="4" type="model"><components><component p:path="/3D/Objects/object_3.model" objectid="3"/></components></object>` : ""}
 </resources>
 <build><item objectid="2" ${place}/>${inlay ? `<item objectid="4" ${place}/>` : ""}</build>
</model>`,
  );
  if (inlay)
    zip.file(
      "3D/Objects/object_3.model",
      `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="3" type="model"><mesh>
   <vertices><vertex x="1" y="1" z="0"/><vertex x="4" y="1" z="0"/><vertex x="1" y="4" z="0"/><vertex x="1" y="1" z="3"/></vertices>
   <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>
  </mesh></object>
 </resources>
 <build/>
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
    "Metadata/model_settings.config",
    `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2"><metadata key="name" value="Coin"/></object>
  ${inlay ? `<object id="4"><metadata key="name" value="Logo"/><metadata key="extruder" value="2"/></object>` : ""}
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="Coin &amp; frame"/>
    <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
    <model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance>
    ${inlay ? `<model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="0"/></model_instance>` : ""}
  </plate>
</config>`,
  );
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({
      printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
      printer_model: "Bambu Lab P1S",
      printer_variant: "0.4",
      nozzle_diameter: ["0.4"],
      layer_height: "0.2",
      filament_colour: inlay ? ["#FF0000", "#00FF00"] : ["#FF0000"],
      ...settings,
    }),
  );
  zip.file(
    "Metadata/plate_1.png",
    picture ??
      (await sharp({ create: { width: 4, height: 4, channels: 3, background: plateColour } })
        .png()
        .toBuffer()),
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** A Snapmaker Orca project for the U1 already, on its own presets: sent as it is. */
const u1Settings = {
  printer_settings_id: "Snapmaker U1 (0.4 nozzle)",
  printer_model: "Snapmaker U1",
  print_settings_id: "0.20mm Standard @Snapmaker U1 (0.4 nozzle)",
  filament_settings_id: ["Snapmaker PLA Matte @U1"],
  nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"],
};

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

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/snapmaker`).set(auth());
const U1 = { id: "snapmaker-u1", nozzle: "0.4" };

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "139",
    license: "CC-BY-4.0",
    tags: ["Coin", "x", "coin"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>, i: number) => ({
      ...p,
      title: `U1 profile ${i + 1}`,
      printer: U1,
    })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/snapmaker`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

/** The run taken to its end: a try the site's trouble cut short goes again, and a review is looked at again, on each
 *  pass of the runner. */
async function settle(jobId: string) {
  let job = await finish(jobId);
  for (let pass = 0; pass < 10 && !["done", "failed", "cancelled"].includes(job.status); pass++)
    job = await finish(jobId);
  return job;
}

const sentTo = (path: string, method?: string) =>
  calls.filter((c) => c.path === path && (!method || c.method === method));
const saves = () => sentTo("/model/save");
const savedProfiles = () => (saves()[0]?.body.profiles ?? []) as Record<string, unknown>[];
const threeMfs = () => puts.filter((p) => p.key.endsWith(".3mf"));
async function settingsOf(bytes: Buffer): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(bytes);
  return JSON.parse((await zip.file("Metadata/project_settings.config")!.async("string")) ?? "{}");
}

describe("publishing a model to Snapmaker Space", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Snapmaker publisher", email: `sm-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(snapmakerReviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    stored.clear();
    models = [];
    profiles = [];
    reviews = [];
    profileReviews = [];
    modelReason = null;
    profileReason = null;
    storageHost = STORAGE_HOST;
    cdn = CDN;
    failNextThreeMf = false;
    lose = null;
    noProfileIds = false;
    staysDraft = false;
    submitLags = false;
    lagging = null;
    unreadableDetails = 0;
    httpFailure = null;
    blocked = [{ vendor: "Bambu Lab", nameKeywords: ["@BBL", "Bambu"], vendorKeywords: ["Bambu"] }];
    stopOnUploadAddress = false;
    stopOnCreate = false;
    listsDown = false;
    listsUnreadable = false;
    saveWithoutId = false;
    listedWithoutId = false;
    listsMalformed = false;
    blocklistFailure = null;
    checker.around = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserSnapmakerToken(userId, normalizeSnapmakerToken(jwt(183998)));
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
    Object.assign(snapmakerReviewTiming, review);
  });

  it("starts the wizard on the Snapmaker U1 alone, its licences and its categories as its form offers them", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_ids, res.body.printer_slicer]).toEqual([
      "snapmaker",
      ["snapmaker-u1"],
      "snapmaker-orca",
    ]);
    expect(res.body.options.licenses).toEqual([
      "CC-BY-4.0",
      "CC-BY-NC-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-ND-4.0",
      "CC0-1.0",
      "sdfl",
      "snapmaker-only",
    ]);
    expect(res.body.options.categories).toEqual([
      { id: "108", name: "Household", parent_id: null },
      { id: "139", name: "Decor", parent_id: "108" },
      { id: "112", name: "Toys & Games", parent_id: null },
    ]);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await settle((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft: its first 3MF made a project for the U1, put where it signs, with its plate and its picture", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect(res.status).toBe(202);
    const job = await settle(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", EDIT, null]);

    expect(saves()).toHaveLength(1);
    const sent = saves()[0].body;
    expect(sent).toMatchObject({
      action: "draft",
      title: "Shopping cart coin",
      description: "<p>A <strong>coin</strong>.</p>",
      categoryId: 139,
      licenseId: 1,
      // Its form takes no tag shorter than two characters.
      tags: ["Coin", "coin"],
      isPublic: false,
      remixType: 0,
      derivationSources: [],
    });
    // Its cover the first picture, shown from its CDN, as are the rest.
    expect(sent.cover_url).toMatch(new RegExp(`^${CDN}/snapmaker/model/20261201/183998/\\d+\\.(jpg|png)$`));
    expect(sent.pics).toEqual([sent.cover_url]);
    // A draft holds only the first print profile.
    expect(savedProfiles()).toHaveLength(1);
    const [profile] = savedProfiles();
    expect(profile).toMatchObject({
      name: "U1 profile 1",
      desc: "<p>U1 profile 1</p><p>A <strong>coin</strong>.</p>",
      nozzle: [0.4, 0.4, 0.4, 0.4],
      isPublic: false,
      partitions: [{ id: 1, name: "Coin & frame", weight: 0, secs: 0, filaments: [] }],
    });
    expect(profile.model).toBe(profile.gcode);
    expect(profile.model).toMatch(new RegExp(`^${DOWNLOADS}/snapmaker/model-file/20261201/183998/\\d+\\.3mf$`));
    expect(profile.fileName).toBe(`coin-${stamp}-a.3mf`);
    // The plate's own picture shows it, and the profile, which has none picked.
    const plate = (profile.partitions as { pics: string[] }[])[0].pics[0];
    expect(plate).toMatch(new RegExp(`^${CDN}/snapmaker/model/.+\\.png$`));
    expect(profile.pics).toEqual([plate]);

    // Every file went where its storage signed, connected only to an address checked as public.
    expect(puts.every((p) => p.host === STORAGE_HOST && p.guarded)).toBe(true);
    expect(threeMfs()).toHaveLength(1);
    expect(threeMfs()[0].type).toBe("application/octet-stream");
    const settings = await settingsOf(threeMfs()[0].bytes);
    expect(settings.printer_model).toBe("Snapmaker U1");
    expect(String(settings.print_settings_id)).toMatch(/@Snapmaker U1/);
    expect(profile.fileSize).toBe(threeMfs()[0].bytes.length);
    // A draft gets no link among the model's.
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links).toEqual([]);
  });

  it("publishes privately: one call makes it with every profile, and the run waits for its review and theirs", async () => {
    const own = await model();
    reviews = [20, 30];
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    // In review at first: the run gives way with its draft as the link, and its page isn't one of the model's yet.
    expect(await finish(res.body.id)).toMatchObject({ status: "reviewing", url: EDIT });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    const job = await finish(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", PAGE, null]);
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ action: "submit", isPublic: false });
    expect(savedProfiles().map((p) => [p.name, p.isPublic])).toEqual([
      ["U1 profile 1", false],
      ["U1 profile 2", false],
    ]);
    expect(threeMfs()).toHaveLength(2);
    expect(sentTo("/model/edit-detail").length).toBeGreaterThanOrEqual(2);
    // Nothing more was sent once it was made: its review took the model and its profiles together.
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => [l.url, l.addedBy])).toEqual([[PAGE, "publish"]]);
  });

  it("names the model's page once it's out, and waits on a profile still in review", async () => {
    const own = await model();
    reviews = [30];
    profileReviews = [20, 30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    // Its page is the model's from when it's out, though a profile is still in review.
    expect(await finish(res.body.id)).toMatchObject({ status: "reviewing", url: PAGE });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(1);
    const job = await finish(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()[0].body).toMatchObject({ action: "submit", isPublic: true });
    expect(savedProfiles().every((p) => p.isPublic === true)).toBe(true);
    expect(sentTo("/model/edit-detail")).toHaveLength(2);
  });

  it("says when its review turns the model down, in the site's words", async () => {
    const own = await model();
    reviews = [20, 40];
    modelReason = "Pictures must show the printed model";
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "rejected", message: "Pictures must show the printed model" },
    ]);
  });

  it("says its review turned the model down though it can't read why", async () => {
    const own = await model();
    reviews = [20, 40];
    listsDown = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code, job.error?.message ?? null]).toEqual(["failed", "rejected", null]);
  });

  it("says when its review turns a print profile down", async () => {
    const own = await model();
    reviews = [30];
    profileReviews = [40];
    profileReason = "The 3MF doesn't slice";
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual(["failed", { code: "rejected", message: "The 3MF doesn't slice" }]);
    // Its page was there before the profile was turned down.
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => l.url)).toEqual([PAGE]);
  });

  it("says when the site takes a print profile offline, rather than waiting on it", async () => {
    const own = await model();
    reviews = [30];
    profileReviews = [60];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "site-refused", message: "Snapmaker Space has taken one of the model's print profiles offline" },
    ]);
  });

  it("sends the model, and a profile, the site left a draft though they were submitted", async () => {
    const own = await model();
    staysDraft = true;
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(calls.filter((c) => c.method === "PATCH").map((c) => [c.path, c.body.action])).toEqual([
      [`/model/${MODEL_ID}/status`, "submit"],
      [`/model/profiles/${FIRST_PROFILE}/status`, "submit"],
      [`/model/profiles/${FIRST_PROFILE + 1}/status`, "submit"],
    ]);
  });

  it("keeps waiting on a model whose state it can't read, or that its submit hasn't moved out of draft yet", async () => {
    const own = await model();
    staysDraft = true;
    submitLags = true;
    unreadableDetails = 1;
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", PAGE, null]);
    // Submitted once, though it read as a draft after that too.
    expect(sentTo(`/model/${MODEL_ID}/status`, "PATCH")).toHaveLength(1);
    expect(sentTo("/model/edit-detail").length).toBeGreaterThanOrEqual(4);
  });

  it("names a remix's original, and takes no reuploads", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/1234-coin";
    const res = await start(
      own.id,
      await answers(own.id, { visibility: "draft", source: "remix", original_url: original }),
    );
    await settle(res.body.id);
    expect(saves()[0].body).toMatchObject({ remixType: 1, derivationSources: [original] });
    const reupload = await start(
      own.id,
      await answers(own.id, { visibility: "draft", source: "reupload", original_url: original }),
    );
    expect([reupload.status, reupload.body.code]).toEqual([400, "SOURCE"]);
  });

  it("won't take a model without a description, as the site won't publish one", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { description: "  " }));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION"]);
    // Nor one of only pictures from this instance, which don't go there.
    const pictures = await start(own.id, await answers(own.id, { description: "![render](/api/print/x/images/y)\n" }));
    expect([pictures.status, pictures.body.code]).toEqual([400, "DESCRIPTION_PICTURES_ONLY"]);
  });

  it("sends a picture its pages don't take as a JPEG", async () => {
    const own = await model();
    const webp = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#22aa66" } })
      .webp()
      .toBuffer();
    await request(app).post(`/api/print/${own.id}/preview-images`).set(auth()).attach("files", webp, "photo.webp");
    const print = await prisma.print.findUniqueOrThrow({
      where: { id: own.id },
      include: { previewImages: { orderBy: { position: "asc" } } },
    });
    const pictures = print.previewImages.map((p) => p.id);
    const res = await start(own.id, await answers(own.id, { visibility: "draft", pictures }));
    await settle(res.body.id);
    const sent = saves()[0].body.pics as string[];
    expect(sent).toHaveLength(2);
    const second = puts.find((p) => sent[1].endsWith(p.key))!;
    expect([second.type, (await sharp(second.bytes).metadata()).format]).toEqual(["image/jpeg", "jpeg"]);
  });

  it("takes the model a request with a lost answer made, rather than making another", async () => {
    const own = await model();
    lose = "create";
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()).toHaveLength(1);
    expect(sentTo("/model/my/print-profiles").length).toBeGreaterThan(0);
  });

  it("takes the model a lost draft's request made without looking for its print profiles, which a draft needs none of", async () => {
    const own = await model();
    lose = "create";
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", EDIT]);
    expect(saves()).toHaveLength(1);
    expect(sentTo("/model/my/print-profiles")).toEqual([]);
  });

  it("takes the model it finds by its cover at once, however long the user's list of models", async () => {
    const own = await model();
    models = Array.from({ length: 600 }, (_, i) => ({
      id: String(1000 + i),
      cover_url: `${CDN}/snapmaker/model/${i}.png`,
      status: 30,
      review_note: null,
    }));
    lose = "create";
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()).toHaveLength(1);
    expect(sentTo("/model/my")).toHaveLength(1);
  });

  it("looks for the model a save answered without its id made, rather than failing or making another", async () => {
    const own = await model();
    saveWithoutId = true;
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()).toHaveLength(1);
  });

  it("never makes the model again when a page of the user's models can't be read", async () => {
    const own = await model();
    lose = "create";
    listsUnreadable = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toMatch(/look through all your models/);
    expect(saves()).toHaveLength(1);
  });

  it("never makes the model again when the user's list names it without an id it can read", async () => {
    const own = await model();
    lose = "create";
    listedWithoutId = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(saves()).toHaveLength(1);
  });

  it("never makes the model again when the user's list has a row it can't read", async () => {
    const own = await model();
    lose = "create";
    listsMalformed = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toMatch(/look through all your models/);
    expect(saves()).toHaveLength(1);
  });

  it("finds its profiles where the answer that made the model didn't name them", async () => {
    const own = await model();
    noProfileIds = true;
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()).toHaveLength(1);
  });

  it("never takes a model made elsewhere meanwhile for one whose request was lost unsent", async () => {
    const own = await model();
    models = [{ id: "777", cover_url: `${CDN}/snapmaker/model/other.png`, status: 30, review_note: null }];
    lose = "create-unsent";
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(saves()).toHaveLength(2);
  });

  it("never makes the model again when its search can't reach the end of the user's models", async () => {
    const own = await model();
    models = Array.from({ length: 600 }, (_, i) => ({
      id: String(1000 + i),
      cover_url: `${CDN}/snapmaker/model/${i}.png`,
      status: 30,
      review_note: null,
    }));
    lose = "create-unsent";
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("failed");
    expect(job.error.code).toBe("site-refused");
    expect(job.error.message).toMatch(/look through all your models/);
    expect(saves()).toHaveLength(1);
  });

  it("takes no HTTP failure for a done answer, whatever its body says", async () => {
    const own = await model();
    httpFailure = { path: "/model/save", status: 400 };
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
  });

  it("goes on with what it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failNextThreeMf = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("done");
    // The picture went once; the 3MF its storage failed went again, and with it only its plate's small picture, which
    // goes before it.
    const asked = (prefix: string) =>
      sentTo("/model/upload").filter((c) => (c.body.fileNames as string[])[0].startsWith(prefix));
    expect(asked("picture-")).toHaveLength(1);
    expect([
      asked("plate_").length,
      sentTo("/model/upload", "POST").filter((c) => c.body.useType === "snapmaker/model-file").length,
    ]).toEqual([2, 2]);
    expect(threeMfs()).toHaveLength(1);
    expect(saves()).toHaveLength(1);
  });

  it("stops at a print profile whose file is gone, read through the file door", async () => {
    const own = await model();
    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: own.plates[0] } });
    await fs.rm(join(STORAGE, plate.storagePath));
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "profile-gone"]);
    expect(saves()).toEqual([]);
  });

  it("prepares only the first print profile for a draft, which holds only that one", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    body.profiles[1].printer = null;
    const res = await start(own.id, body);
    const job = await settle(res.body.id);
    expect(job.status).toBe("done");
    expect(threeMfs()).toHaveLength(1);
  });

  it("waits for the U1 to be picked, and takes no other Snapmaker printer for it", async () => {
    const own = await model();
    for (const printer of [null, { id: "snapmaker-j1", nozzle: "0.4" }]) {
      const body = await answers(own.id, { visibility: "draft" });
      body.profiles[0].printer = printer;
      const res = await start(own.id, body);
      const job = await settle(res.body.id);
      expect([job.status, job.error?.code]).toEqual(["failed", "needs-printer"]);
    }
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toEqual([]);
  });

  it("sends a project for the U1 as it is, and turns one down whose presets name another brand, as its page does", async () => {
    const native = await profile3mf("#123456", u1Settings, { application: "Snapmaker_Orca-2.1.0" });
    const own = await model([
      native,
      await profile3mf("#654321", { ...u1Settings, filament_settings_id: ["Bambu PLA Basic @BBL X1C"] }),
    ]);
    const first = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(first.body.id)).status).toBe("done");
    // Byte for byte the file it was.
    expect(threeMfs()[0].bytes.equals(native)).toBe(true);
    const second = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await finish(second.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "site-refused", message: "Snapmaker Space turns down a print profile whose presets name Bambu Lab" },
    ]);
    expect(saves()).toHaveLength(1);
  });

  it("turns down a project for the U1 that names no process preset, as its page does", async () => {
    const own = await model([
      await profile3mf("#123456", { ...u1Settings, print_settings_id: "" }),
      await profile3mf(),
    ]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "site-refused", message: "Snapmaker Space turns down a print profile that names no process preset" },
    ]);
    expect(saves()).toEqual([]);
  });

  it("goes on without its list of brands where it can't be read, as its page does", async () => {
    blocked = null;
    const own = await model([
      await profile3mf("#123456", { ...u1Settings, filament_settings_id: ["Bambu PLA Basic @BBL X1C"] }),
      await profile3mf("#654321"),
    ]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(res.body.id)).status).toBe("done");
    // Its failed answer let go unread.
    expect(blocklistFailure?.bodyUsed).toBe(true);
  });

  it("leaves out a plate's picture that unpacks past its cap, unread", async () => {
    const huge = await profile3mf("#123456", {}, { picture: Buffer.alloc(9 * 1024 * 1024) });
    const own = await model([huge, await profile3mf("#654321")]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(res.body.id)).status).toBe("done");
    expect(sentTo("/model/upload").some((c) => (c.body.fileNames as string[])[0].startsWith("plate_"))).toBe(false);
    const [profile] = savedProfiles();
    expect((profile.partitions as { pics: string[] }[])[0].pics).toEqual([]);
  });

  it("leaves out a plate's picture that isn't one, empty or not an image, and publishes the rest", async () => {
    const own = await model([
      await profile3mf("#123456", {}, { picture: Buffer.alloc(0) }),
      await profile3mf("#654321", {}, { picture: Buffer.from("not a picture") }),
    ]);
    reviews = [30];
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    expect((await settle(res.body.id)).status).toBe("done");
    expect(sentTo("/model/upload").some((c) => (c.body.fileNames as string[])[0].startsWith("plate_"))).toBe(false);
    expect(savedProfiles().map((p) => (p.partitions as { pics: string[] }[])[0].pics)).toEqual([[], []]);
  });

  it("merges a logo printed as an object of its own into the coin, and places the wipe tower, as its review slices it", async () => {
    const own = await model([await profile3mf("#123456", {}, { inlay: true }), await profile3mf("#654321")]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(res.body.id)).status).toBe("done");
    const zip = await JSZip.loadAsync(threeMfs()[0].bytes);
    const root = await zip.file("3D/3dmodel.model")!.async("string");
    expect(root.match(/<item /g)).toHaveLength(1);
    const settings = await settingsOf(threeMfs()[0].bytes);
    expect(settings.printer_model).toBe("Snapmaker U1");
    expect((settings.wipe_tower_x as string[]).every((x) => Number.isFinite(Number(x)))).toBe(true);
  });

  it("sends nothing of a profile with what only Snapmaker Orca can fix, such as a coin off the bed", async () => {
    const own = await model([await profile3mf("#123456", {}, { at: [300, 128] }), await profile3mf("#654321")]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error?.message).toMatch(/in Snapmaker Orca first \(off-bed\)$/);
    expect(threeMfs()).toEqual([]);
    expect(saves()).toEqual([]);
  });

  it("sends no file to storage, and names no picture by a host, that isn't its own", async () => {
    const own = await model();
    for (const change of [() => (storageHost = "files.example.com"), () => (cdn = "https://cdn.example.com")]) {
      storageHost = STORAGE_HOST;
      cdn = CDN;
      change();
      const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
      const job = await settle(res.body.id);
      expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    }
    expect(puts).toEqual([]);
    expect(saves()).toEqual([]);
  });

  it("goes no further with a run once another account's sign-in is there", async () => {
    const own = await model();
    reviews = [20];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await setUserSnapmakerToken(userId, normalizeSnapmakerToken(jwt(5)));
    reviews = [30];
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "other-account" } });
    expect(sentTo("/model/edit-detail")).toHaveLength(1);
  });

  it("publishes nothing on a sign-in that names no account: a new run asks for one, a run going stops", async () => {
    const own = await model();
    reviews = [20];
    const body = await answers(own.id, { visibility: "private" });
    const id = (await start(own.id, body)).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await setUserSnapmakerToken(userId, normalizeSnapmakerToken(jwt(null)));
    reviews = [30];
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "not-signed-in" } });
    expect(sentTo("/model/edit-detail")).toHaveLength(1);
    // A new one doesn't start, and sends nothing: only the public list of categories is read.
    expect((await form(own.id)).body.problems).toContain("not-signed-in");
    calls.length = 0;
    const uploaded = puts.length;
    expect((await start(own.id, body)).status).toBe(409);
    expect([calls.filter((c) => c.path !== "/model/category/tree"), puts.length]).toEqual([[], uploaded]);
  });

  it("keeps the draft as a stopped run's link when the Stop came as the model was made", async () => {
    const own = await model();
    stopOnCreate = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["cancelled", EDIT]);
  });

  it("asks nothing more once a Stop came as a 3MF's copy was made", async () => {
    const own = await model();
    checker.around = async () => {
      checker.around = null;
      await stopRun();
    };
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("cancelled");
    expect(threeMfs()).toEqual([]);
    expect(saves()).toEqual([]);
  });

  it("asks for no upload address once a Stop came as one was asked for", async () => {
    const own = await model();
    stopOnUploadAddress = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/model/upload")).toHaveLength(1);
    expect(puts).toEqual([]);
  });
});
