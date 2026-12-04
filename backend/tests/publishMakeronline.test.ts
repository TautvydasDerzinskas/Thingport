import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { printerSummaries } from "../src/printers/catalogue";
import { printerTarget } from "../src/printers/targets";
import { makeronlineTiming } from "../src/providers/makeronline/publish";
import { normalizeMakeronlineToken, setUserMakeronlineToken } from "../src/providers/makeronline/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import { descriptionHtml, htmlTextLength } from "../src/services/publish/description";
import { moveModelOnFirstFile } from "./helpers/publishMove";

// Publishing to MakerOnline against its recorded answers: what its upload page (/upload) calls on its API. The real
// site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const siteTiming = { ...makeronlineTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** A sign-in in the site's shape, for its user `account`, running out on 2099-01-01. */
function jwt(account: string | null): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { ...(account === null ? {} : { sub: account }), exp: 4070908800 };
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}.c2lnbmF0dXJl`;
}
const ACCOUNT = "34c8dda0-df3c-4377-8ba2-ef46c50cd915";

const MODEL_ID = 858247;
const PAGE = `https://www.makeronline.com/en/model/${MODEL_ID}`;
const EDIT = `https://www.makeronline.com/en/upload?id=${MODEL_ID}`;
const FILES = "https://acop-prod.s3.us-east-2.amazonaws.com";
const PRIVATE_FILES = "https://acop-prod-private.s3-accelerate.amazonaws.com";
const CDN = "https://cdn-acop.makeronline.com";
const KOBRA_S1 = { id: "anycubic-kobras1", nozzle: "0.4" };

type Upload = { scene: number; name: string; plate: string | null; bytes: Buffer; key: string; url: string };
type Model = { id: number; main_image: string; main_thumb_image: string; status: number };
type Profile = { id: number; mold_id: number; title: string };

/** Every API call, by path, with its method, what it sent and its headers; every file uploaded. */
const calls: {
  path: string;
  method: string;
  body: Record<string, unknown>;
  auth: string | null;
  lang: string | null;
}[] = [];
const uploads: Upload[] = [];
/** The user's models there, newest first, and every print profile. */
let models: Model[] = [];
let profiles: Profile[] = [];
let created = 0;
/** The model's state each time its owner's read of it is asked for after it's made: each read takes the next, the
 *  last one staying (1, out, where none is given). */
let reviews: number[] = [];
let reviewMsg = "";
let offline = false;
/** Reads of each 3MF answered as still going before it's read, and how its read ends. */
let parseReads = 0;
let parseFail: Record<string, unknown> | null = null;
/** Whether the site turns the sign-in down. */
let signedOut = false;
/** A request whose answer is lost though the site did it, or one lost before it got there. */
let lose: "create" | "create-unsent" | "profile" | "profile-unsent" | null = null;
let createWithoutId = false;
/** Whether the next 3MF's upload fails once (a 503), and whether uploads answer without an address. */
let failNextThreeMf = false;
let uploadWithoutUrl = false;
/** A path whose next answer is an HTTP failure with a body that reads as done, and that does nothing. */
let httpFailure: { path: string; status: number } | null = null;
let listsUnreadable = false;
/** What the model's list of print profiles answers once a profile's been added to it, where it isn't its list. */
let profilesAfterAdd: unknown = null;
/** Whether a Stop comes as a file is uploaded, or as the model is made. */
let stopOnUpload = false;
let stopOnCreate = false;

async function stopRun() {
  const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
  await cancelPublishJob(userId, run.id);
}

function nextOf(list: number[], fallback: number): number {
  return list.length > 1 ? list.shift()! : (list[0] ?? fallback);
}

/** A picture's address as its lists name the model's cover: its smaller copy on its CDN. */
const listed = (url: string) => `${CDN}${new URL(url).pathname.replace(/\.[^.]+$/, "")}_thumbnail.jpg`;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const ok = (data: unknown) => json({ code: 0, message: "Successful operation", data });
    if (url.hostname !== "www.makeronline.com" || !url.pathname.startsWith("/api/")) {
      return new Response("not here", { status: 404 });
    }
    const path = url.pathname.slice(4);
    const method = String(init?.method ?? "GET");
    const form = init?.body instanceof FormData ? init.body : null;
    const body: Record<string, unknown> =
      method === "GET"
        ? Object.fromEntries(url.searchParams)
        : form
          ? Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"))
          : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    const headers = new Headers(init?.headers);
    calls.push({ path, method, body, auth: headers.get("authorization"), lang: headers.get("lang") });
    if (path === "/category/options") {
      return ok([
        {
          id: 55,
          pid: 0,
          name: "Tools",
          children: [
            { id: 56, pid: 55, name: "Gadgets" },
            { id: 57, pid: 55, name: "Organizers" },
          ],
        },
        { id: 33, pid: 0, name: "3D Printer", children: [{ id: 35, pid: 33, name: "3D Printer Parts & Upgrades" }] },
      ]);
    }
    if (signedOut) return json({ code: -1, message: "Please log in first", data: null });
    if (httpFailure?.path === path) {
      const { status } = httpFailure;
      httpFailure = null;
      return json({ code: 0, message: "Successful operation", data: { id: MODEL_ID, status: 1 } }, status);
    }
    switch (path) {
      case "/file/upload": {
        const file = form!.get("file") as File;
        const scene = Number(form!.get("scene_type"));
        if (stopOnUpload) {
          stopOnUpload = false;
          await stopRun();
        }
        const ext = file.name.slice(file.name.lastIndexOf(".") + 1);
        if (failNextThreeMf && ext === "3mf") {
          failNextThreeMf = false;
          return new Response("busy", { status: 503 });
        }
        const n = uploads.length + 1;
        const key = `57c25be285e94fb94d9108573f6d${String(n).padStart(4, "0")}`;
        const stored = `asop/2026-12/03/${ext}/1796247695657976${String(n).padStart(2, "0")}-6b10908fa0a4.${ext}`;
        // A 3MF is kept private; a picture is shown, a JPEG with a smaller copy.
        const fileUrl = `${ext === "3mf" ? PRIVATE_FILES : FILES}/${stored}`;
        const bytes = Buffer.from(await file.arrayBuffer());
        uploads.push({
          scene,
          name: file.name,
          plate: (form!.get("is_plate") as string) ?? null,
          bytes,
          key,
          url: fileUrl,
        });
        return ok({
          id: 3312327 + n,
          hash: key,
          url: uploadWithoutUrl ? "" : fileUrl,
          thumbnail_url: ext === "jpg" ? fileUrl.replace(/\.jpg$/, "_thumbnail.jpg") : "",
          path: stored,
          file_name: file.name,
          key,
          file_uid: 0,
        });
      }
      case "/file/parse-info": {
        const [key] = body.file_key as string[];
        const reads = calls.filter((c) => c.path === path && (c.body.file_key as string[])[0] === key).length;
        if (reads <= parseReads) return ok({});
        if (parseFail) return ok({ [key]: { result: "parseFail", reason: parseFail } });
        const plate = {
          id: 1,
          name: "Coin & frame",
          thumbnail:
            "https://cloud-slice-prod.s3.us-east-2.amazonaws.com/cloud/2026/12-02/png/c583.png?X-Amz-Signature=x",
          layer: 0.2,
          nozzle: "",
          print_time: "",
          materials: [{ material_type: "PLA", filament_used_g: 0, paint_color: "255,0,0" }],
          gcode_model_size: [],
        };
        return ok({
          [key]: {
            result: "parseSuccess",
            reason: "SUCCESS",
            parse_type: 1,
            plates: [plate],
            nozzle: "0.4",
            printers: "Anycubic Kobra S1",
            materials: [{ material_type: "PLA", paint_color: "255,0,0" }],
          },
        });
      }
      case "/mold/create":
      case "/mold/save-draft": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          await stopRun();
        }
        const id = MODEL_ID + created++;
        // A draft stays one, a public model goes for review, a private one is there at once.
        const status = path === "/mold/save-draft" ? 3 : body.permissions === 1 ? 0 : 1;
        const cover = (body.images as { url: string; thumbnail_url: string; is_main: number }[]).find(
          (p) => p.is_main,
        )!;
        models.unshift({ id, main_image: listed(cover.url), main_thumb_image: cover.thumbnail_url, status });
        profiles.push({ id: 254469 + profiles.length, mold_id: id, title: String(body.print_title) });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (createWithoutId) {
          createWithoutId = false;
          return ok({ status });
        }
        return ok({ id, status, title: body.title, permissions: body.permissions });
      }
      case "/print-profile/create": {
        if (lose === "profile-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        const made = { id: 254469 + profiles.length, mold_id: Number(body.mold_id), title: String(body.print_title) };
        profiles.push(made);
        if (lose === "profile") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ id: made.id, title: made.title, parse_type: 1 });
      }
      case "/mold/print-profiles":
        if (profilesAfterAdd !== null && calls.some((c) => c.path === "/print-profile/create")) {
          return ok(profilesAfterAdd);
        }
        return ok(
          profiles.filter((p) => p.mold_id === Number(body.mold_id)).map((p) => ({ id: p.id, title: p.title })),
        );
      case "/mold/edit-info": {
        const mine = models.find((m) => m.id === Number(body.id));
        if (!mine) return json({ code: 1, message: "The model does not exist", data: null });
        if (mine.status === 0) mine.status = nextOf(reviews, 1);
        return ok({ id: mine.id, status: mine.status, is_offline: offline ? 1 : 0, category_id: 56 });
      }
      case "/user/personal/review":
        return ok({ id: Number(body.id), review_at: null, review_msg: reviewMsg });
      case "/user/personal/index": {
        if (listsUnreadable) return ok({ total: 0 });
        const drafts = Number(body.status) === 3;
        const rows = models.filter((m) => (m.status === 3) === drafts);
        const size = Number(body.page_size);
        const from = (Number(body.page) - 1) * size;
        return ok({
          data: rows.slice(from, from + size).map((m) => ({
            mold_id: m.id,
            main_image: m.main_image,
            main_thumb_image: m.main_thumb_image,
            status: m.status,
            is_offline: 0,
          })),
          page: { current_page: Number(body.page), last_page: Math.ceil(rows.length / size), per_page: size },
        });
      }
      default:
        return json({ code: 1, message: "Not found", data: null });
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S, with its plate and the plate's picture: for no printer the site takes until
 *  an Anycubic one is picked. `settings` changes its print settings. */
async function profile3mf(
  plateColour = "#123456",
  settings: Record<string, unknown> = {},
  { application = "BambuStudio-02.01.00.00", marked = false }: { application?: string; marked?: boolean } = {},
): Promise<Buffer> {
  const zip = new JSZip();
  // A mark naming Anycubic Slicer Next (ACNEXT), all its page looks for in a file's slice info.
  if (marked)
    zip.file(
      "Metadata/slice_info.config",
      `<config><header><header_item key="X-ACNEXT-Client-Version" value="1.3.7"/></header></config>`,
    );
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">${application}</metadata>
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
    "Metadata/model_settings.config",
    `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2"><metadata key="name" value="Coin"/></object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="Coin &amp; frame"/>
    <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
    <model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance>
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
      filament_colour: ["#FF0000"],
      ...settings,
    }),
  );
  zip.file(
    "Metadata/plate_1.png",
    await sharp({ create: { width: 4, height: 4, channels: 3, background: plateColour } })
      .png()
      .toBuffer(),
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** An Anycubic Slicer Next project for the Kobra S1 already, on its own presets: sent as it is. */
const kobraSettings = {
  printer_settings_id: "Anycubic Kobra S1 0.4 nozzle",
  printer_model: "Anycubic Kobra S1",
  print_settings_id: "0.20mm Standard @Anycubic Kobra S1 0.4 nozzle",
  filament_settings_id: ["Generic PLA @System"],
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

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/makeronline`).set(auth());

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "56",
    license: "CC-BY-4.0",
    tags: ["coin", " keychain "],
    ai_generated: false,
    profiles: prepared.input.profiles.map((p: Record<string, unknown>, i: number) => ({
      ...p,
      title: `Kobra profile ${i + 1}`,
      printer: KOBRA_S1,
    })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/makeronline`).set(auth()).send(body);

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

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const made = () => [...sentTo("/mold/create"), ...sentTo("/mold/save-draft")];
const added = () => sentTo("/print-profile/create");
const scene = (n: number) => uploads.filter((u) => u.scene === n);
/** The smaller copy the site keeps of a JPEG. */
const thumbnailOf = (url: string) => url.replace(/\.jpg$/, "_thumbnail.jpg");
async function settingsOf(bytes: Buffer): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(bytes);
  return JSON.parse((await zip.file("Metadata/project_settings.config")!.async("string")) ?? "{}");
}

describe("publishing a model to MakerOnline", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({
        displayName: "MakerOnline publisher",
        email: `mo-publish-${stamp}@example.com`,
        password: "password123",
      });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(makeronlineTiming, { readWaitMs: 200, readPollMs: 1, reviewWaitMs: 0, reviewPollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    uploads.length = 0;
    models = [];
    profiles = [];
    created = 0;
    reviews = [];
    reviewMsg = "";
    offline = false;
    parseReads = 0;
    parseFail = null;
    signedOut = false;
    lose = null;
    createWithoutId = false;
    failNextThreeMf = false;
    uploadWithoutUrl = false;
    httpFailure = null;
    listsUnreadable = false;
    profilesAfterAdd = null;
    stopOnUpload = false;
    stopOnCreate = false;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserMakeronlineToken(userId, normalizeMakeronlineToken(jwt(ACCOUNT)));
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
    Object.assign(makeronlineTiming, siteTiming);
  });

  it("starts the wizard on the Anycubic printers Anycubic Slicer Next has presets for, its licences and categories", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_slicer]).toEqual(["anycubic", "anycubicslicernext"]);
    // Every one the catalogue has a preset for, and no other: a copy for another couldn't be made.
    const withPresets = printerSummaries()
      .filter((p) => p.brand === "anycubic")
      .filter((p) => p.nozzles.some((nozzle) => printerTarget("anycubicslicernext", p.id, nozzle)))
      .map((p) => p.id);
    expect(res.body.printer_ids.toSorted()).toEqual(withPresets.toSorted());
    expect(res.body.options.licenses).toEqual([
      "CC-BY-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-ND-4.0",
      "CC0-1.0",
      "sdfl",
    ]);
    expect(res.body.options.categories).toEqual([
      { id: "55", name: "Tools", parent_id: null },
      { id: "56", name: "Gadgets", parent_id: "55" },
      { id: "57", name: "Organizers", parent_id: "55" },
      { id: "33", name: "3D Printer", parent_id: null },
      { id: "35", name: "3D Printer Parts & Upgrades", parent_id: "33" },
    ]);
    // Its categories are public: read as no one.
    expect(sentTo("/category/options").every((c) => c.auth === null)).toBe(true);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await settle((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft: its first 3MF made a project for the Kobra S1, read by its servers, with its plate's picture", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect(res.status).toBe(202);
    const job = await settle(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", EDIT, null]);

    // The model's picture, then the profile's plate picture and its 3MF, as its page sends them.
    expect(uploads.map((u) => [u.scene, u.name, u.plate])).toEqual([
      [2, "picture-1.jpg", null],
      [6, "plate_1.png", null],
      [5, `coin-${stamp}-a.3mf`, "1"],
    ]);
    const [cover, plate, threeMf] = uploads;
    const settings = await settingsOf(threeMf.bytes);
    expect(settings.printer_model).toBe("Anycubic Kobra S1");
    expect(String(settings.print_settings_id)).toMatch(/@Anycubic Kobra S1/);
    expect(sentTo("/file/parse-info").map((c) => c.body)).toEqual([{ file_type: 1, file_key: [threeMf.key] }]);

    expect(made().map((c) => c.path)).toEqual(["/mold/save-draft"]);
    const sent = made()[0].body;
    expect(sent).toMatchObject({
      source: 1,
      ai_help: 0,
      license: 1,
      original_link: "",
      title: "Shopping cart coin",
      category_id: 56,
      tags: ["coin", "keychain"],
      // A draft is its owner's alone until it's finished there.
      permissions: 2,
      print_types: [1],
      desc: "<p>A <strong>coin</strong>.</p>",
      print_file_type: 1,
      parse_type: 1,
      files: [],
      is_free: 1,
      print_title: "Kobra profile 1",
      // Its title, then the model's description.
      print_desc: "<p>Kobra profile 1</p><p>A <strong>coin</strong>.</p>",
    });
    expect(sent.images).toEqual([{ url: cover.url, thumbnail_url: thumbnailOf(cover.url), is_main: 1 }]);
    expect(sent.print_images).toEqual([{ url: plate.url, thumbnail_url: "", is_main: 1 }]);
    // Its print file as its page puts it together: the upload's, its servers' read, and the project's own.
    const [file] = sent.print_files as Record<string, unknown>[];
    expect(Object.keys(file).toSorted()).toEqual(
      ["file_name", "file_size", "layer", "nozzle", "parse_type", "plates", "printers", "self_model", "url"].toSorted(),
    );
    expect(file).toMatchObject({
      file_name: `coin-${stamp}-a.3mf`,
      file_size: threeMf.bytes.length,
      url: threeMf.url,
      self_model: 1,
      printers: "Anycubic Kobra S1",
      nozzle: "0.4",
      layer: 0.2,
      parse_type: 1,
    });
    // A draft holds only the first print profile, and none is added to it.
    expect(scene(5)).toHaveLength(1);
    expect(added()).toEqual([]);
    // Every call as the user, in English.
    const asUser = calls.filter((c) => c.path !== "/category/options");
    expect(asUser.every((c) => c.auth === normalizeMakeronlineToken(jwt(ACCOUNT))!.token && c.lang === "en")).toBe(
      true,
    );
    // A draft gets no link among the model's.
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
  });

  it("publishes privately: made with the first profile and out at once, the second added with the picture picked", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "private" });
    body.profiles[1].pictures = [own.picture];
    const res = await start(own.id, body);
    const job = await finish(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", PAGE, null]);
    expect(made().map((c) => [c.path, c.body.permissions])).toEqual([["/mold/create", 2]]);
    expect(scene(5)).toHaveLength(2);
    expect(added()).toHaveLength(1);
    const second = added()[0].body;
    const picked = uploads.find((u) => u.name === "profile-picture.jpg")!;
    expect(picked.scene).toBe(6);
    expect(second).toMatchObject({
      mold_id: MODEL_ID,
      print_title: "Kobra profile 2",
      print_desc: "<p>Kobra profile 2</p><p>A <strong>coin</strong>.</p>",
      print_images: [{ url: picked.url, thumbnail_url: thumbnailOf(picked.url), is_main: 1 }],
    });
    expect((second.print_files as Record<string, unknown>[])[0]).toMatchObject({
      file_name: `coin-${stamp}-b.3mf`,
      url: scene(5)[1].url,
    });
    // Out at once: no review waited on.
    expect(sentTo("/mold/edit-info")).toEqual([]);
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => [l.url, l.addedBy])).toEqual([[PAGE, "publish"]]);
  });

  it("waits on its review of a public model, its page the run's link but not the model's until it's out", async () => {
    const own = await model();
    reviews = [0, 1];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    expect(await finish(res.body.id)).toMatchObject({ status: "reviewing", url: PAGE });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    // Its profiles were all added before the review was waited on.
    expect(added()).toHaveLength(1);
    const job = await finish(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", PAGE, null]);
    expect(made().map((c) => [c.path, c.body.permissions])).toEqual([["/mold/create", 1]]);
    expect(sentTo("/mold/edit-info")).toHaveLength(2);
    expect(added()).toHaveLength(1);
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(1);
  });

  it("says when its review turns the model down, in the site's words", async () => {
    const own = await model();
    reviews = [0, 2];
    reviewMsg = "Pictures must show the printed model";
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "rejected", message: "Pictures must show the printed model" },
    ]);
  });

  it("says its review turned the model down though it gives no reason", async () => {
    const own = await model();
    reviews = [2];
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code, job.error?.message ?? null]).toEqual(["failed", "rejected", null]);
  });

  it("says when the site takes the model offline, rather than waiting on it", async () => {
    const own = await model();
    reviews = [0];
    offline = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      { code: "site-refused", message: "MakerOnline has taken the model offline" },
    ]);
  });

  it("says why its servers couldn't read a 3MF, as its page does, and makes nothing", async () => {
    const own = await model();
    parseFail = {
      error_string: "Slicing failed",
      sliced_plates: [{ plate_index: 1, warning_message: "An object floats in the air" }],
    };
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error]).toEqual([
      "failed",
      {
        code: "site-refused",
        message: `MakerOnline couldn't read coin-${stamp}-a.3mf. Slicing failed. plate 1: An object floats in the air`,
      },
    ]);
    expect(made()).toEqual([]);
  });

  it("waits while its servers read a 3MF, and gives way to be tried again when they take too long", async () => {
    const own = await model();
    parseReads = 2;
    const first = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(first.body.id)).status).toBe("done");
    expect(sentTo("/file/parse-info")).toHaveLength(3);

    calls.length = 0;
    parseReads = Infinity;
    const second = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(second.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toBe(`MakerOnline didn't finish reading coin-${stamp}-a.3mf`);
    // Tried again from what it sent: no file went again.
    expect(calls.filter((c) => c.path === "/file/upload")).toHaveLength(3);
    expect(made()).toEqual([]);
  });

  it("asks for a new sign-in when the site turns the one it has down", async () => {
    const own = await model();
    signedOut = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "not-signed-in"]);
    expect(calls.filter((c) => c.path !== "/category/options")).toHaveLength(1);
    expect((await form(own.id)).body.problems).toContain("not-signed-in");
  });

  it("takes the model a request with a lost answer made, found by its cover, rather than making another", async () => {
    const own = await model();
    models = [
      { id: 777, main_image: `${CDN}/asop/2026-11/01/jpg/other_thumbnail.jpg`, main_thumb_image: "", status: 1 },
    ];
    lose = "create";
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(made()).toHaveLength(1);
    expect(sentTo("/user/personal/index").map((c) => c.body.status)).toEqual(["-1"]);
    expect(added()).toHaveLength(1);
  });

  it("looks for a draft a lost request made among the user's drafts", async () => {
    const own = await model();
    lose = "create";
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", EDIT]);
    expect(made()).toHaveLength(1);
    expect(sentTo("/user/personal/index").map((c) => c.body.status)).toEqual(["3"]);
  });

  it("looks for the model a create answered without its id made, rather than failing or making another", async () => {
    const own = await model();
    createWithoutId = true;
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(made()).toHaveLength(1);
  });

  it("never takes a model made elsewhere for one whose request was lost unsent", async () => {
    const own = await model();
    models = [
      { id: 777, main_image: `${CDN}/asop/2026-11/01/jpg/other_thumbnail.jpg`, main_thumb_image: "", status: 1 },
    ];
    lose = "create-unsent";
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    // The request that never got there, and the one that made it.
    expect(made()).toHaveLength(2);
  });

  it("never makes the model again when the user's list of models can't be read", async () => {
    const own = await model();
    lose = "create";
    listsUnreadable = true;
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toMatch(/look through all your models/);
    expect(made()).toHaveLength(1);
  });

  it("never makes the model again when its search can't reach the end of the user's models", async () => {
    const own = await model();
    models = Array.from({ length: 500 }, (_, i) => ({
      id: 1000 + i,
      main_image: `${CDN}/asop/2026-11/01/jpg/${i}_thumbnail.jpg`,
      main_thumb_image: "",
      status: 1,
    }));
    lose = "create-unsent";
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toMatch(/look through all your models/);
    // Only the request that never got there.
    expect(made()).toHaveLength(1);
  });

  it("takes the profile a request with a lost answer added, rather than adding another", async () => {
    const own = await model();
    lose = "profile";
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(added()).toHaveLength(1);
    expect(profiles.filter((p) => p.mold_id === MODEL_ID)).toHaveLength(2);
  });

  it.each([
    ["answers without a list", { total: 0 }],
    ["has a row it can't read", [null]],
  ])("never adds a profile again when the model's list of them %s", async (_, answer) => {
    const own = await model();
    lose = "profile";
    profilesAfterAdd = answer;
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error.message).toMatch(/read the model's print profiles/);
    expect(added()).toHaveLength(1);
  });

  it("adds a profile lost unsent again, though one there before has its title", async () => {
    const own = await model();
    lose = "profile-unsent";
    const body = await answers(own.id, { visibility: "private" });
    for (const profile of body.profiles) profile.title = "Kobra S1";
    const res = await start(own.id, body);
    const job = await settle(res.body.id);
    expect(job.status).toBe("done");
    expect(added()).toHaveLength(2);
    expect(profiles.filter((p) => p.mold_id === MODEL_ID).map((p) => p.title)).toEqual(["Kobra S1", "Kobra S1"]);
  });

  it("goes on with what it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failNextThreeMf = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("done");
    // The picture went once; the 3MF went again, and with it only its plate's small picture, which goes before it.
    expect(calls.filter((c) => c.path === "/file/upload").map((c) => c.body.scene_type)).toEqual([
      "2",
      "6",
      "5",
      "6",
      "5",
    ]);
    expect(made()).toHaveLength(1);
  });

  it("names a remix's original, and takes no reuploads", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/1234-coin";
    const res = await start(
      own.id,
      await answers(own.id, { visibility: "draft", source: "remix", original_url: original }),
    );
    await settle(res.body.id);
    expect(made()[0].body).toMatchObject({ source: 2, original_link: original });
    const reupload = await start(
      own.id,
      await answers(own.id, { visibility: "draft", source: "reupload", original_url: original }),
    );
    expect([reupload.status, reupload.body.code]).toEqual([400, "SOURCE"]);
  });

  it("says whether AI helped make it, as its form asks", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { visibility: "draft", ai_generated: true }));
    await settle(res.body.id);
    expect(made()[0].body.ai_help).toBe(1);
  });

  it("gives each profile its title and as much of the model's description as its form takes", async () => {
    const own = await model();
    const words = "A coin that fits a shopping cart's slot, with a keyring loop. ".repeat(4).trim();
    const description = Array.from({ length: 8 }, (_, i) => `**Part ${i + 1}.** ${words}`).join("\n\n");
    const res = await start(own.id, await answers(own.id, { visibility: "private", description }));
    expect((await finish(res.body.id)).status).toBe("done");
    const asMade = made()[0].body;
    // The model's own description goes whole.
    expect(asMade.desc).toBe(descriptionHtml(description));
    for (const [i, sent] of [asMade, added()[0].body].entries()) {
      const desc = String(sent.print_desc);
      expect(desc.startsWith(`<p>Kobra profile ${i + 1}</p><p><strong>Part 1.</strong> A coin`)).toBe(true);
      expect(desc.endsWith("…</p>")).toBe(true);
      expect(htmlTextLength(desc)).toBeLessThanOrEqual(1000);
      expect(htmlTextLength(desc)).toBeGreaterThan(900);
    }
  });

  it("holds a profile's title to its 100 characters, which leaves its description the rest of the 1,000", async () => {
    const own = await model();
    const long = await answers(own.id, { visibility: "private" });
    long.profiles[0].title = "x".repeat(101);
    const refused = await start(own.id, long);
    expect([refused.status, refused.body.code]).toEqual([400, "TITLE_LONG"]);
    expect([made(), uploads]).toEqual([[], []]);

    const body = await answers(own.id, { visibility: "private", description: "Words and more words. ".repeat(100) });
    body.profiles[0].title = "x".repeat(100);
    const res = await start(own.id, body);
    expect((await finish(res.body.id)).status).toBe("done");
    const desc = String(made()[0].body.print_desc);
    expect(desc.startsWith(`<p>${"x".repeat(100)}</p><p>Words and more words.`)).toBe(true);
    expect(htmlTextLength(desc)).toBeLessThanOrEqual(1000);
    expect(htmlTextLength(desc)).toBeGreaterThan(950);
  });

  it("won't take a model without a description, as the site won't publish one", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { description: "  " }));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION"]);
    // Nor one of only pictures from this instance, which don't go there.
    const pictures = await start(own.id, await answers(own.id, { description: "![render](/api/print/x/images/y)\n" }));
    expect([pictures.status, pictures.body.code]).toEqual([400, "DESCRIPTION_PICTURES_ONLY"]);
  });

  it("sends a picture its pages don't keep as a JPEG", async () => {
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
    const second = uploads.find((u) => u.name === "picture-2.jpg")!;
    expect((await sharp(second.bytes).metadata()).format).toBe("jpeg");
    expect(made()[0].body.images).toEqual([
      { url: scene(2)[0].url, thumbnail_url: thumbnailOf(scene(2)[0].url), is_main: 1 },
      { url: second.url, thumbnail_url: thumbnailOf(second.url), is_main: 0 },
    ]);
  });

  it("waits for an Anycubic printer it has presets for to be picked", async () => {
    const own = await model();
    for (const printer of [null, { id: "anycubic-kobras1max", nozzle: "0.4" }]) {
      const body = await answers(own.id, { visibility: "draft" });
      body.profiles[0].printer = printer;
      const res = await start(own.id, body);
      const job = await settle(res.body.id);
      expect([job.status, job.error?.code]).toEqual(["failed", "needs-printer"]);
    }
    expect(scene(5)).toEqual([]);
  });

  it("sends a project for the Kobra S1 as it is", async () => {
    const native = await profile3mf("#123456", kobraSettings);
    const own = await model([native, await profile3mf("#654321")]);
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(res.body.id)).status).toBe("done");
    expect(scene(5)[0].bytes.equals(native)).toBe(true);
  });

  it("turns down a project whose printer isn't named Anycubic's, unless Anycubic Slicer Next marks it, as its page does", async () => {
    const unnamed = { ...kobraSettings, printer_model: "Kobra S1" };
    const own = await model([
      await profile3mf("#123456", unnamed),
      await profile3mf("#654321", unnamed, { marked: true }),
    ]);
    const first = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect((await settle(first.body.id)).error).toEqual({
      code: "site-refused",
      message: "MakerOnline takes print profiles for Anycubic printers only",
    });
    expect(scene(5)).toEqual([]);
    const body = await answers(own.id, { visibility: "draft" });
    body.profiles = [body.profiles[1]];
    const second = await start(own.id, body);
    expect((await settle(second.body.id)).status).toBe("done");
    expect(scene(5)).toHaveLength(1);
  });

  it("takes no HTTP failure for a done answer, whatever its body says", async () => {
    const own = await model();
    httpFailure = { path: "/mold/save-draft", status: 400 };
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
  });

  it("fails an upload the site kept no address for", async () => {
    const own = await model();
    uploadWithoutUrl = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "upload-failed"]);
    expect(made()).toEqual([]);
  });

  it("goes no further with a run once another account's sign-in is there", async () => {
    const own = await model();
    reviews = [0];
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await setUserMakeronlineToken(userId, normalizeMakeronlineToken(jwt("someone-else")));
    reviews = [1];
    expect(await finish(id)).toMatchObject({ status: "failed", error: { code: "other-account" } });
    expect(sentTo("/mold/edit-info")).toHaveLength(1);
  });

  it("publishes nothing on a sign-in that names no account", async () => {
    const own = await model();
    await setUserMakeronlineToken(userId, normalizeMakeronlineToken(jwt(null)));
    expect((await form(own.id)).body.problems).toContain("not-signed-in");
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    expect(res.status).toBe(409);
    expect(calls.filter((c) => c.path !== "/category/options")).toEqual([]);
  });

  it("keeps the model's page as a stopped run's link when the Stop came as the model was made", async () => {
    const own = await model();
    stopOnCreate = true;
    const res = await start(own.id, await answers(own.id, { visibility: "public" }));
    const job = await settle(res.body.id);
    expect([job.status, job.url]).toEqual(["cancelled", PAGE]);
    expect(added()).toEqual([]);
  });

  it("sends nothing more once a Stop came as a file was uploaded", async () => {
    const own = await model();
    stopOnUpload = true;
    const res = await start(own.id, await answers(own.id, { visibility: "draft" }));
    const job = await settle(res.body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/file/upload")).toHaveLength(1);
    expect(made()).toEqual([]);
  });
});
