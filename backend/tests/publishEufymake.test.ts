import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { eufymakeGtoken } from "../src/providers/eufymake/api";
import { eufymakeTags } from "../src/providers/eufymake/publish";
import { getEufymakeConnection, setUserEufymakeSession } from "../src/providers/eufymake/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import { moveModelOnFirstFile } from "./helpers/publishMove";

// Publishing to eufyMake against its recorded answers: what its upload page (/upload) calls on its API and the storage
// it signs addresses for. The real site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves the calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

const EUFY_TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef";
const EUFY_USER = "0000000000000000000000000000000000abcfff";
const MODEL_ID = "42d34af2ee8011f1b53796cea2409862";
const PAGE = `https://makeitreal.eufymake.com/models/${MODEL_ID}/`;
const STORAGE_HOST = "makeitreal-aiot-fra-prod.s3.dualstack.eu-central-1.amazonaws.com";
const M5C = { id: "ankermake-m5c", nozzle: "0.4" };

type Model = { model_id: string; cover_tiny_key: string; private_flag: number };

/** Every API call, by path, with what it sent; every file put in its storage, by its key. */
const calls: { path: string; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; type: string; bytes: Buffer }[] = [];
/** The user's models there, newest first. */
let models: Model[] = [];
/** Its storage's host for the next addresses it signs. */
let storageHost = STORAGE_HOST;
/** Whether the sign-in is turned down. */
let refused = false;
/** A request whose answer is lost though the site did it. */
let lose: "create" | "lock" | null = null;
/** How many locks the site turns down. */
let refuseLock = 0;
/** Whether a lock finds the sign-in turned down. */
let lockSignedOut = false;
/** Whether the site answers a model it made without its id. */
let noModelId = false;
/** What happens while the model is being made, before its answer. */
let duringCreate: (() => Promise<void>) | null = null;
let storageCount = 0;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const ok = (data: unknown) => json({ code: 0, msg: "success!", data });
    if (url.hostname === storageHost && init?.method === "PUT") {
      const key = decodeURIComponent(url.pathname);
      puts.push({
        host: url.hostname,
        key,
        type: new Headers(init.headers).get("content-type") ?? "",
        bytes: Buffer.from(init.body as Uint8Array),
      });
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== "aiot-wapi-eu.ankermake.com") return new Response("not here", { status: 404 });
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path: url.pathname, body });
    if (refused) return json({ code: 401, msg: "unauthorized", data: null });
    switch (url.pathname) {
      case "/web/modelbase/user/get_user_info":
        return ok({ base_info: { user_id: EUFY_USER, nickname: "tester" } });
      case "/web/muses/get_uptoken_general": {
        // Its storage names a folder of its own for each file, the file under its name.
        const folder = String(body.file_type) === "1016" ? "ugc_pic" : "ugc_model";
        const key = `/makeitreal/makeitreal/${folder}/default/${EUFY_USER}/${String(++storageCount).padStart(16, "0")}/${String(body.file_name)}`;
        return ok({ up_token: `https://${storageHost}${encodeURI(key)}?X-Amz-Signature=x`, key_prefix: key });
      }
      case "/web/modelbase/model/upload_model": {
        // Public whatever it's sent.
        models.unshift({ model_id: MODEL_ID, cover_tiny_key: String(body.cover_tiny_key), private_flag: 2 });
        if (duringCreate) await duringCreate();
        if (noModelId) return ok({});
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ model_id: MODEL_ID });
      }
      case "/web/modelbase/user/lock_model": {
        if (lockSignedOut) return json({ code: 401, msg: "unauthorized", data: null });
        if (refuseLock > 0) {
          refuseLock--;
          return json({ code: 220001, msg: "Failed to request.", data: null });
        }
        const mine = models.find((m) => m.model_id === body.model_id);
        if (mine) mine.private_flag = body.type === 1 ? 1 : 2;
        if (lose === "lock") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok(null);
      }
      case "/web/modelbase/model/get_model_list": {
        const { page, page_size: size } = body.pagination as { page: number; page_size: number };
        return ok({ models: models.slice((page - 1) * size, page * size), total: models.length });
      }
      default:
        return json({ code: 220001, msg: "Failed to request.", data: null });
    }
  }) as unknown as typeof fetch;
}

const BED_STRIDE = 256 * 1.2;
const tetra = (size: number) =>
  `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${size}" y="0" z="0"/><vertex x="0" y="${size}" z="0"/><vertex x="0" y="0" z="${size}"/></vertices>` +
  `<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles></mesh>`;

/** A Bambu Studio project for a Bambu P1S: a red coin on its first plate and, with `plates` 2, a green token on its
 *  second, each plate with its picture. For no printer eufyMake takes until one is picked. */
async function project3mf({ plates = 1 }: { plates?: 1 | 2 } = {}): Promise<Buffer> {
  const zip = new JSZip();
  const items = [{ id: 2, mesh: 1, name: "Coin", extruder: 1, plate: 1, size: 10 }];
  if (plates === 2) items.push({ id: 4, mesh: 3, name: "Token", extruder: 2, plate: 2, size: 20 });
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">BambuStudio-02.03.00.70</metadata>
 <resources>
${items.map((o) => `  <object id="${o.id}" type="model"><components><component p:path="/3D/Objects/object_${o.mesh}.model" objectid="${o.mesh}"/></components></object>`).join("\n")}
 </resources>
 <build>${items.map((o) => `<item objectid="${o.id}" transform="1 0 0 0 1 0 0 0 1 ${120 + (o.plate - 1) * BED_STRIDE} 120 0" printable="1"/>`).join("")}</build>
</model>`,
  );
  for (const o of items) {
    zip.file(
      `3D/Objects/object_${o.mesh}.model`,
      `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="${o.mesh}" type="model">${tetra(o.size)}</object></resources><build/></model>`,
    );
  }
  zip.file(
    "Metadata/model_settings.config",
    `<?xml version="1.0" encoding="UTF-8"?>
<config>
${items.map((o) => `  <object id="${o.id}"><metadata key="name" value="${o.name}"/><metadata key="extruder" value="${o.extruder}"/></object>`).join("\n")}
${Array.from({ length: plates }, (_, p) => {
  const on = items.filter((o) => o.plate === p + 1);
  return `  <plate>
    <metadata key="plater_id" value="${p + 1}"/>
    <metadata key="thumbnail_file" value="Metadata/plate_${p + 1}.png"/>
${on.map((o) => `    <model_instance><metadata key="object_id" value="${o.id}"/><metadata key="instance_id" value="0"/></model_instance>`).join("\n")}
  </plate>`;
}).join("\n")}
</config>`,
  );
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({
      printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
      printer_model: "Bambu Lab P1S",
      printer_variant: "0.4",
      nozzle_diameter: ["0.4"],
      print_settings_id: "0.20mm Standard @BBL X1C",
      filament_settings_id: ["Bambu PLA Basic @BBL X1C", "Bambu PLA Basic @BBL X1C"],
      filament_colour: ["#FF0000", "#00FF00"],
      filament_type: ["PLA", "PLA"],
      printable_area: ["0x0", "256x0", "256x256", "0x256"],
      printable_height: "250",
      layer_height: "0.2",
    }),
  );
  for (let p = 1; p <= plates; p++) {
    const colour = p === 1 ? "#ff0000" : "#00ff00";
    zip.file(
      `Metadata/plate_${p}.png`,
      await sharp({ create: { width: 4, height: 4, channels: 3, background: colour } })
        .png()
        .toBuffer(),
    );
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** The user's model with the 3MF given (else a project of two plates) and a picture of its own. */
async function model(file?: Buffer): Promise<{ id: string; plates: string[]; picture: string }> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .field("mode", "multiplate")
    .attach("files", file ?? (await project3mf({ plates: 2 })), `coin-${stamp}.3mf`);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  const picture = await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#cc3366" } })
    .png()
    .toBuffer();
  await request(app).post(`/api/print/${printId}/preview-images`).set(auth()).attach("files", picture, "photo.png");
  await prisma.print.update({
    where: { id: printId },
    data: { title: "Shopping cart coin", notes: "A **coin** for [carts](https://example.com/carts)." },
  });
  const plates = await prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
  const print = await prisma.print.findUniqueOrThrow({ where: { id: printId }, include: { previewImages: true } });
  return { id: printId, plates: plates.map((p) => p.id), picture: print.previewImages[0].id };
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/eufymake`).set(auth());

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "7003",
    license: "CC-BY-4.0",
    tags: ["Coin", "shopping cart", "3d-print", "coin"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>) =>
      Object.assign(p, { title: "Coin", printer: M5C }),
    ),
    visibility: "public",
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/eufymake`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

/** The run taken to its end: a try the site's trouble cut short goes again on each pass of the runner. */
async function settle(jobId: string) {
  let job = await finish(jobId);
  for (let pass = 0; pass < 10 && !["done", "failed", "cancelled"].includes(job.status); pass++)
    job = await finish(jobId);
  return job;
}

const sentTo = (path: string) => calls.filter((c) => c.path === `/web/modelbase/${path}`);
const made = () => sentTo("model/upload_model");
const threeMfs = () => puts.filter((p) => p.key.endsWith(".3mf"));
async function prusaConfigOf(bytes: Buffer): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(bytes);
  const text = (await zip.file("Metadata/Slic3r_PE.config")?.async("string")) ?? "";
  return Object.fromEntries([...text.matchAll(/^; (\w+) = (.*)$/gm)].map((m) => [m[1], m[2]]));
}

describe("publishing a model to eufyMake", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "eufyMake publisher", email: `eufy-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    models = [];
    storageHost = STORAGE_HOST;
    refused = false;
    lose = null;
    refuseLock = 0;
    lockSignedOut = false;
    noModelId = false;
    duringCreate = null;
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserEufymakeSession(userId, { token: EUFY_TOKEN, gtoken: eufymakeGtoken(EUFY_USER), userId: EUFY_USER });
  });

  afterAll(async () => {
    const open = await prisma.publishJob.findMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
    });
    for (const job of open) await cancelPublishJob(job.userId, job.id);
    await kickPublishRunner();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
  });

  it("starts the wizard on the AnkerMake printers and their nozzles, its licences and its form's categories", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_ids, res.body.printer_slicer, res.body.printer_nozzles]).toEqual([
      "ankermake",
      ["ankermake-m5", "ankermake-m5c"],
      "eufystudio3d",
      ["0.2", "0.4", "0.6", "0.8"],
    ]);
    expect(res.body.options.licenses).toEqual([
      "CC0-1.0",
      "CC-BY-4.0",
      "CC-BY-SA-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-NC-ND-4.0",
      "eufymake-private",
    ]);
    const categories = res.body.options.categories as { id: string; name: string; parent_id: string | null }[];
    expect(categories.slice(0, 3)).toEqual([
      { id: "3001", name: "Anime & Manga", parent_id: null },
      { id: "4000", name: "Toys", parent_id: null },
      { id: "4001", name: "Fidget Toys", parent_id: "4000" },
    ]);
    expect(categories).toContainEqual({ id: "7003", name: "Coin & Badges", parent_id: "7000" });
    // Named without the typos its form has.
    expect(categories).toContainEqual({ id: "15001", name: "House & Buildings", parent_id: "15000" });
    expect(categories).toContainEqual({ id: "15003", name: "Famous Monuments", parent_id: "15000" });
  });

  it("publishes a project of two plates as eufyMake Studio's own, a profile for each, in one filament", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id));
    expect(res.status).toBe(202);
    const job = await settle(res.body.id);
    expect([job.status, job.url, job.error]).toEqual(["done", PAGE, null]);

    expect(made()).toHaveLength(1);
    const sent = made()[0].body;
    const pictures = puts.filter((p) => p.key.includes("/ugc_pic/"));
    const [cover, tiny, ...thumbnails] = pictures;
    expect(sent).toMatchObject({
      private_flag: 2,
      model_name: "Shopping cart coin",
      // Plain text, its links' addresses kept.
      description: "A coin for carts (https://example.com/carts).",
      type: 7000,
      sub_type: 7003,
      source: 1,
      // Split as its form splits them, where it takes no character; the same one once.
      tags: ["Coin", "shopping", "cart", "3d", "print"],
      license: 2,
      adult_flag: 2,
      user_id: EUFY_USER,
      model_file_keys: [],
      cover_keys: [cover.key],
      cover_tiny_key: tiny.key,
      origin_model_url: "",
      print_time: 1,
      with_print: 1,
    });
    // Its small cover the first picture, 600 high at most, as a JPEG.
    expect(await sharp(tiny.bytes).metadata()).toMatchObject({ format: "jpeg", height: 600, width: 800 });

    // A profile for each plate, its picture the plate's, with what its page reads off the copy.
    const infos = sent.print_infos as Record<string, unknown>[];
    const files = threeMfs();
    expect(files.map((f) => f.key.split("/").pop())).toEqual(["Coin (plate 1).3mf", "Coin (plate 2).3mf"]);
    expect(infos).toEqual(
      files.map((file, i) => ({
        model_id: "",
        multi_colors: 2,
        print_name: `Coin (plate ${i + 1}).3mf`,
        print_size: file.bytes.length,
        update_time: expect.any(Number),
        // As eufyMake Studio's print preset for the printer has them.
        printer: "M5C",
        material: "PLA+",
        nozzle: "0.4",
        print_layer_height: 0.2,
        print_infill: 10,
        walls_num: 3,
        print_time: 0,
        print_weight: 0,
        file_3mf_key: file.key,
        cover_key: thumbnails[i].key,
      })),
    );
    const [one, two] = await Promise.all(files.map((f) => prusaConfigOf(f.bytes)));
    expect(one).toMatchObject({
      printer_settings_id: "AnkerMake M5C 0.4 mm Nozzle",
      filament_settings_id: '"AnkerMake PLA+ Basic (Red)"',
    });
    expect(two.filament_settings_id).toBe('"AnkerMake PLA+ Basic (Green)"');
    // Each plate's own picture.
    const colours = await Promise.all(
      thumbnails.map(async (t) =>
        (await sharp(t.bytes).raw().toBuffer({ resolveWithObject: true })).data.subarray(0, 3),
      ),
    );
    expect(colours.map((c) => Array.from(c))).toEqual([
      [255, 0, 0],
      [0, 255, 0],
    ]);
    // Only to its own storage, nothing left locked.
    expect(new Set(puts.map((p) => p.host))).toEqual(new Set([STORAGE_HOST]));
    expect(sentTo("user/lock_model")).toEqual([]);
  }, 30_000);

  it("locks a private model as soon as it's made, as the site makes every model public", async () => {
    const own = await model(await project3mf());
    const job = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(made()[0].body.private_flag).toBe(1);
    expect(sentTo("user/lock_model").map((c) => c.body)).toEqual([{ model_id: MODEL_ID, type: 1 }]);
    expect(models[0].private_flag).toBe(1);
    // One plate: a profile named by its title alone.
    expect(threeMfs().map((f) => f.key.split("/").pop())).toEqual(["Coin.3mf"]);
  });

  it("takes the model a request with a lost answer made, by its small cover, and locks it, rather than making another", async () => {
    const own = await model(await project3mf());
    lose = "create";
    const job = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect([job.status, job.url]).toEqual(["done", PAGE]);
    expect(made()).toHaveLength(1);
    expect(sentTo("model/get_model_list")[0].body).toMatchObject({
      sort: ["create_time:desc"],
      filters: { user_id: { $eq: EUFY_USER } },
    });
    expect(models).toHaveLength(1);
    expect(models[0].private_flag).toBe(1);
  });

  it("locks a private model again where the answer to its lock was lost", async () => {
    const own = await model(await project3mf());
    lose = "lock";
    const job = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("done");
    expect(made()).toHaveLength(1);
    expect(sentTo("user/lock_model")).toHaveLength(2);
    expect(models[0].private_flag).toBe(1);
  });

  it("locks the private model a lost answer made in the same try, though the run was stopped meanwhile", async () => {
    const own = await model(await project3mf());
    lose = "create";
    duringCreate = async () => {
      const running = await prisma.publishJob.findFirst({ where: { userId, status: "running" } });
      if (running) await cancelPublishJob(userId, running.id);
    };
    const job = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(made()).toHaveLength(1);
    expect(sentTo("user/lock_model").map((c) => c.body)).toEqual([{ model_id: MODEL_ID, type: 1 }]);
    expect(models[0].private_flag).toBe(1);
  });

  it("locks the private model an answer without its id made in the same try, though the run was stopped meanwhile", async () => {
    const own = await model(await project3mf());
    noModelId = true;
    duringCreate = async () => {
      const running = await prisma.publishJob.findFirst({ where: { userId, status: "running" } });
      if (running) await cancelPublishJob(userId, running.id);
    };
    const job = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(made()).toHaveLength(1);
    expect(sentTo("user/lock_model").map((c) => c.body)).toEqual([{ model_id: MODEL_ID, type: 1 }]);
    expect(models[0].private_flag).toBe(1);
  });

  it("keeps the page of a public model a lost answer made as the run was stopped", async () => {
    const own = await model(await project3mf());
    lose = "create";
    duringCreate = async () => {
      const running = await prisma.publishJob.findFirst({ where: { userId, status: "running" } });
      if (running) await cancelPublishJob(userId, running.id);
    };
    const job = await settle((await start(own.id, await answers(own.id))).body.id);
    expect([job.status, job.url]).toEqual(["cancelled", PAGE]);
    expect(made()).toHaveLength(1);
    expect(sentTo("user/lock_model")).toEqual([]);
  });

  it("counts a description as the plain text it takes, each link's address written out, before sending anything", async () => {
    const own = await model(await project3mf());
    const address = `https://example.com/${"a".repeat(100)}`;
    // Under 3,000 characters as written, a reference link used 100 times; far over once each is its address.
    const description = `${"[x][a] ".repeat(100)}\n\n[a]: ${address}`;
    expect(description.length).toBeLessThan(3000);
    const res = await start(own.id, await answers(own.id, { description }));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION_LONG"]);
    expect([puts, made()]).toEqual([[], []]);
    // Over it as written, but not without Markdown's marks.
    const marked = "**ab** ".repeat(500);
    expect(marked.length).toBeGreaterThan(3000);
    const job = await settle((await start(own.id, await answers(own.id, { description: marked }))).body.id);
    expect(job.status).toBe("done");
  });

  it("keeps the page of a public model made as the run was stopped", async () => {
    const own = await model(await project3mf());
    duringCreate = async () => {
      const running = await prisma.publishJob.findFirst({ where: { userId, status: "running" } });
      if (running) await cancelPublishJob(userId, running.id);
    };
    const job = await settle((await start(own.id, await answers(own.id))).body.id);
    expect([job.status, job.url]).toEqual(["cancelled", PAGE]);
    expect(made()).toHaveLength(1);
  });

  it("makes no model again where its list has a row it can't read by its small cover", async () => {
    const own = await model(await project3mf());
    lose = "create";
    // The model the lost answer made isn't listed yet; another row has no small cover to tell it by.
    duringCreate = async () => {
      models = [{ model_id: "0".repeat(32) } as (typeof models)[number]];
    };
    const job = await settle((await start(own.id, await answers(own.id))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(made()).toHaveLength(1);
  });

  it("says a private model the site wouldn't lock is public, links to it, and tries the lock again", async () => {
    const own = await model(await project3mf());
    refuseLock = 1;
    const once = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect([once.status, once.url]).toEqual(["done", PAGE]);
    expect(sentTo("user/lock_model")).toHaveLength(2);
    expect(models[0].private_flag).toBe(1);
    // One it never locks: the run ends saying so, its page the run's link, the model made once.
    calls.length = 0;
    models = [];
    refuseLock = 99;
    const never = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(never).toMatchObject({
      status: "failed",
      url: PAGE,
      error: { code: "left-public", message: "Failed to request." },
    });
    expect(made()).toHaveLength(1);
    expect(sentTo("user/lock_model").length).toBeGreaterThan(1);
    expect(models[0].private_flag).toBe(2);
    // Nor one whose lock found the sign-in turned down, which a try again can't get past: said at once.
    calls.length = 0;
    models = [];
    refuseLock = 0;
    lockSignedOut = true;
    const signedOut = await settle((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(signedOut).toMatchObject({ status: "failed", url: PAGE, error: { code: "left-public" } });
    expect(sentTo("user/lock_model")).toHaveLength(1);
    expect(models[0].private_flag).toBe(2);
  });

  it("sends a project of eufyMake Studio's for the printer as it is", async () => {
    const first = await model(await project3mf());
    expect((await settle((await start(first.id, await answers(first.id))).body.id)).status).toBe("done");
    const copy = threeMfs()[0].bytes;

    calls.length = 0;
    puts.length = 0;
    models = [];
    const own = await model(copy);
    const job = await settle((await start(own.id, await answers(own.id))).body.id);
    expect(job.status).toBe("done");
    expect(threeMfs()[0].bytes.equals(copy)).toBe(true);
  });

  it("names the printer a project is for, whatever its print preset is called", async () => {
    const first = await model(await project3mf());
    expect((await settle((await start(first.id, await answers(first.id))).body.id)).status).toBe("done");
    const zip = await JSZip.loadAsync(threeMfs()[0].bytes);
    const config = (await zip.file("Metadata/Slic3r_PE.config")?.async("string")) ?? "";
    expect(config).toMatch(/^; print_settings_id = .*M5C/m);
    zip.file(
      "Metadata/Slic3r_PE.config",
      config.replace(/^; print_settings_id = .*$/m, "; print_settings_id = 0.20mm Quality"),
    );
    const renamed = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

    calls.length = 0;
    puts.length = 0;
    models = [];
    const own = await model(renamed);
    expect((await settle((await start(own.id, await answers(own.id))).body.id)).status).toBe("done");
    expect((await prusaConfigOf(threeMfs()[0].bytes)).print_settings_id).toBe("0.20mm Quality");
    expect(made()[0].body.print_infos).toEqual([expect.objectContaining({ printer: "M5C" })]);
  });

  it("names a remix's original", async () => {
    const own = await model(await project3mf());
    const original = "https://www.printables.com/model/1-coin";
    const body = await answers(own.id, { source: "remix", original_url: original });
    expect((await settle((await start(own.id, body)).body.id)).status).toBe("done");
    expect(made()[0].body).toMatchObject({ source: 2, origin_model_url: original });
  });

  it("waits for an AnkerMake printer to be picked", async () => {
    const own = await model(await project3mf());
    const body = await answers(own.id);
    for (const profile of body.profiles) profile.printer = null;
    const res = await start(own.id, body);
    const job = res.status === 202 ? await settle(res.body.id) : res.body;
    expect(job.error?.code ?? job.code).toMatch(/needs-printer|PUBLISH_NEEDS_PRINTER/i);
    expect(made()).toEqual([]);
  });

  it("sends no file to storage that isn't its own", async () => {
    const own = await model(await project3mf());
    storageHost = "makeitreal.attacker.example";
    const job = await settle((await start(own.id, await answers(own.id))).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(puts).toEqual([]);
    expect(made()).toEqual([]);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id);
    const moving = moveModelOnFirstFile(own.id);
    const job = await settle((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
    expect(threeMfs()).toHaveLength(2);
  });

  it("won't take a description that shows nothing there", async () => {
    const own = await model(await project3mf());
    // Of only pictures from this instance, which don't go there.
    const pictures = await start(own.id, await answers(own.id, { description: "![render](/api/print/x/images/y)\n" }));
    expect([pictures.status, pictures.body.code]).toEqual([400, "DESCRIPTION_PICTURES_ONLY"]);
    // Nor of a picture off the web with no words for it, of which its plain text keeps nothing: before sending anything.
    const res = await start(own.id, await answers(own.id, { description: "![](https://example.com/p.png)" }));
    const job = await settle(res.body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "no-description"]);
    expect([made(), puts]).toEqual([[], []]);
  });

  it("stops on a sign-in the site turns down, and marks it so", async () => {
    const own = await model(await project3mf());
    const body = await answers(own.id);
    refused = true;
    const job = await settle((await start(own.id, body)).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "not-signed-in"]);
    expect(await getEufymakeConnection(userId)).toBe("expired");
  });

  it("makes tags as its form does: split where it takes no character, none longer than it takes, at most 20", () => {
    expect(eufymakeTags(["phone stand", "Bambu_Lab", "PLA+", "3D-print", "coin", "Coin", "a".repeat(31)])).toEqual([
      "phone",
      "stand",
      "Bambu",
      "Lab",
      "PLA",
      "3D",
      "print",
      "coin",
    ]);
    expect(eufymakeTags(Array.from({ length: 25 }, (_, i) => `tag${i}`))).toHaveLength(20);
  });
});
