import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import fs from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { reviewTiming } from "../src/providers/makerworld/publish";
import { PROVIDER_IDS } from "../src/providers/index.generated";
import { PROVIDERS } from "../src/providers/registry";
import { cancelPublishJob, kickPublishRunner, publishTiming, resumePublishJobs } from "../src/services/publish";
import { CONVERTED_MAX } from "../src/services/publish/description";
import { moveModelOnFirstFile } from "./helpers/publishMove";

// Publishing to MakerWorld against its recorded answers (what its upload pages call on api.bambulab.com). The real
// site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves the calls.

const app = createApp();
const stamp = Date.now();
// One 10,000-character address used 2,000 times: short as typed, some 20 million characters written out.
const HUGE_LINKS = `${"[x][a] ".repeat(2000)}\n\n[a]: https://e.co/${"p".repeat(10_000)}`;
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...reviewTiming };

let token = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** Every call sent to the site, by method and path, with the body it carried; an upload's, whether it went by the
 *  connection that only reaches public addresses. */
const sent: { method: string; path: string; body: Record<string, unknown> | null; guarded?: boolean }[] = [];
const submitted = new Set<number>();
/** Where each submitted draft's review stands: approved with a design, rejected, or still going. */
let verdict: (draftId: number) => { status: "approved"; designId: number } | { status: "rejected" | "reviewing" };
let messages: unknown[] = [];
let failNext = 0;
let draftNumber = 100;
/** Run once, as the next review is looked at: what happens meanwhile. */
let onReviewCheck: (() => Promise<void>) | null = null;
/** Run once, as the draft is updated before it's submitted. */
let onDraftUpdate: (() => Promise<void>) | null = null;
/** Run once, as the next file is put to its upload address. */
let onUpload: (() => Promise<void>) | null = null;
/** How many of the next printer look-ups fail, and how many of the next design look-ups answer with their body cut. */
let compatFails = 0;
/** How many of the next further profiles' drafts MakerWorld fails to make (503). */
let profileDraftFails = 0;
let designCut = 0;
/** How many of the user's other drafts each status's list holds ahead of the run's, and whether the list ignores the
 *  offset asked for, giving its first page each time. Each look at a list, as `status@offset`. */
let crowd: Record<string, number> = {};
let pagingIgnored = false;
const draftLooks: string[] = [];

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.hostname === "bucket.s3.amazonaws.com") {
      const guarded = Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher);
      sent.push({ method, path: url.pathname, body: null, guarded });
      const hook = onUpload;
      onUpload = null;
      await hook?.();
      return new Response("", { status: 200 });
    }
    if (url.hostname !== "api.bambulab.com") return new Response("not here", { status: 404 });
    const path = url.pathname.replace(/^\/v1/, "");
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ method, path, body });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (failNext > 0) {
      failNext--;
      return json({ message: "busy" }, 503);
    }
    if (path === "/design-user-service/my/upload") {
      const names = (body?.fileNames as string[]) ?? [];
      return json({
        cdnPrefix: "https://public-cdn.bblmw.com",
        urls: names.map((name) => `https://bucket.s3.amazonaws.com/makerworld/model/${name}?X-Amz-Signature=x`),
      });
    }
    if (path === "/iot-service/api/slicer/device/compatibility") {
      if (compatFails > 0) {
        compatFails--;
        return json({ message: "busy" }, 503);
      }
      return json({
        compatibility: { dev_model_name: "C12", dev_product_name: "P1S", nozzle_diameter: 0.4 },
        other_compatibility: [{ dev_model_name: "BL-P001", dev_product_name: "X1 Carbon", nozzle_diameter: 0.4 }],
      });
    }
    if (path === "/design-service/my/draft" && method === "POST") {
      if (profileDraftFails > 0 && body?.mode === "addProfile") {
        profileDraftFails--;
        return json({ message: "busy" }, 503);
      }
      return json({ id: ++draftNumber });
    }
    if (/^\/design-service\/my\/draft\/\d+$/.test(path) && method === "PUT") {
      const hook = onDraftUpdate;
      onDraftUpdate = null;
      await hook?.();
      return json({});
    }
    const submit = /^\/design-service\/my\/draft\/(\d+)\/submit$/.exec(path);
    if (submit) {
      submitted.add(Number(submit[1]));
      return json({});
    }
    if (path === "/design-service/my/drafts") {
      const hook = onReviewCheck;
      onReviewCheck = null;
      await hook?.();
      const status = url.searchParams.get("status") ?? "";
      const offset = pagingIgnored ? 0 : Number(url.searchParams.get("offset"));
      draftLooks.push(`${status}@${url.searchParams.get("offset")}`);
      const others = Array.from({ length: crowd[status] ?? 0 }, (_, i) => ({ id: 900_000 + i, designId: 0 }));
      const hits = [...submitted]
        .map((id) => ({ id, ...verdict(id) }))
        .filter((hit) => hit.status === status)
        .map((hit) => ({ id: hit.id, designId: "designId" in hit ? hit.designId : 0 }));
      return json({ hits: [...others, ...hits].slice(offset, offset + Number(url.searchParams.get("limit"))) });
    }
    const design = /^\/design-service\/design\/(\d+)$/.exec(path);
    if (design && designCut > 0) {
      designCut--;
      return new Response("", { status: 200 });
    }
    if (design) return json({ id: Number(design[1]), modelId: `US${design[1]}` });
    if (path === "/user-service/my/messages") return json({ hits: messages });
    return json({ message: "unknown" }, 404);
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a P1S with one plate and its picture, as a print profile's 3MF is. */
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

/** The user's model with two print profiles and three pictures of its own. */
async function model(): Promise<{ id: string; plates: string[]; pictures: string[] }> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth())
    .field("mode", "multiplate")
    .attach("files", await profile3mf(), `coin-${stamp}-a.3mf`)
    .attach("files", await profile3mf(), `coin-${stamp}-b.3mf`);
  expect(res.status).toBe(200);
  const printId: string = res.body.prints[0].id;
  let upload = request(app).post(`/api/print/${printId}/preview-images`).set(auth());
  for (const colour of ["#cc3366", "#33cc66", "#3366cc"]) {
    const picture = await sharp({ create: { width: 8, height: 6, channels: 3, background: colour } })
      .png()
      .toBuffer();
    upload = upload.attach("files", picture, `photo-${colour.slice(1)}.png`);
  }
  expect((await upload).status).toBe(200);
  await prisma.print.update({ where: { id: printId }, data: { title: "Shopping cart coin", notes: "A **coin**." } });
  const plates = await prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
  const pictures = await prisma.previewImage.findMany({
    where: { printId, generated: false },
    orderBy: { position: "asc" },
  });
  return { id: printId, plates: plates.map((p) => p.id), pictures: pictures.map((p) => p.id) };
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/makerworld`).set(auth());

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return { ...prepared.input, category_id: "903", license: "CC-BY-SA-4.0", ...changes };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/makerworld`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const calls = (method: string, path: RegExp) => sent.filter((c) => c.method === method && path.test(c.path));

describe("publishing a model to MakerWorld", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Publisher", email: `publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    // Quick, for the tests: the waits on a review and before a retry.
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(reviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    sent.length = 0;
    submitted.clear();
    messages = [];
    failNext = 0;
    onReviewCheck = null;
    onDraftUpdate = null;
    onUpload = null;
    compatFails = 0;
    profileDraftFails = 0;
    designCut = 0;
    crowd = {};
    pagingIgnored = false;
    draftLooks.length = 0;
    verdict = (id) => ({ status: "approved", designId: id * 10 });
    mockSite();
    // Each test's runs alone: one left open by another would be run, and counted, with them.
    await prisma.publishJob.updateMany({
      where: { status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await request(app).patch("/api/settings/makerworld").set(auth()).send({ cookie: "token=test-bearer" });
  });

  afterAll(async () => {
    // Every run left going stopped, and the runner done with it, before the real fetch is back: none reaches the site.
    const open = await prisma.publishJob.findMany({
      where: { user: { email: `publish-${stamp}@example.com` }, status: { in: ["queued", "running", "reviewing"] } },
    });
    for (const job of open) await cancelPublishJob(job.userId, job.id);
    await kickPublishRunner();
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
    Object.assign(reviewTiming, review);
  });

  it("starts the wizard from the model: its details, its pictures, and its 3MFs as print profiles", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.input).toMatchObject({
      title: "Shopping cart coin",
      description: "A **coin**.",
      source: "original",
      original_url: null,
      visibility: "draft",
      pictures: own.pictures,
    });
    expect(res.body.input.profiles.map((p: { plate_id: string }) => p.plate_id)).toEqual(own.plates);
    // Each picture with where it's shown, from the same read as the list.
    expect(res.body.pictures[0]).toMatchObject({
      id: own.pictures[0],
      url: expect.stringMatching(/^\/preview-image\//),
    });
    expect(res.body.options.licenses).toContain("CC-BY-SA-4.0");
    expect(res.body.options.categories).toContainEqual({ id: "903", name: "Test Models", parent_id: "900" });

    await prisma.providerConnection.deleteMany({ where: { user: { email: `publish-${stamp}@example.com` } } });
    expect((await form(own.id)).body.problems).toEqual(["not-signed-in"]);
  });

  it("turns away answers past the site's rules before anything is sent", async () => {
    const own = await model();
    const cases: [Record<string, unknown>, string][] = [
      [{ title: "x".repeat(51) }, "TITLE_LONG"],
      [{ pictures: own.pictures.slice(0, 2) }, "PICTURE_COUNT"],
      [{ category_id: "999999" }, "CATEGORY"],
      [{ license: "all-rights-reserved" }, "LICENSE"],
      [{ source: "remix", original_url: "not a link" }, "ORIGINAL_URL"],
    ];
    for (const [change, code] of cases) {
      const res = await start(own.id, await answers(own.id, change));
      expect([res.status, res.body.code]).toEqual([400, code]);
    }
    expect(sent.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id);
    const moving = moveModelOnFirstFile(own.id);
    const job = await finish((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft with the first profile on MakerWorld, and adds no link for it", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id));
    expect(res.status).toBe(202);
    const job = await finish(res.body.id);

    expect(job).toMatchObject({ status: "done", url: expect.stringMatching(/\/my\/models\/drafts\/\d+\/edit$/) });
    const [draft] = calls("POST", /^\/design-service\/my\/draft$/);
    expect(draft.body).toMatchObject({
      title: "Shopping cart coin",
      summary: "<p>A <strong>coin</strong>.</p>",
      categoryId: 903,
      license: "BY-SA",
      modelSource: "original",
      mode: "uploadFile",
      printer: { model: "Bambu Lab P1S", variant: 0.4, settingsId: "Bambu Lab P1S 0.4 nozzle" },
      projectSettings: { layerHeight: "0.2", wallLoops: "2", sparseInfillDensity: "15%" },
    });
    expect((draft.body!.realPictures as unknown[]).length).toBe(3);
    expect(calls("POST", /submit$/)).toEqual([]);
    // The pictures, then the one profile a draft holds: the second isn't prepared.
    expect(calls("POST", /my\/upload$/)).toHaveLength(2);
    const puts = calls("PUT", /^\/makerworld\//);
    expect(puts.length > 0 && puts.every((put) => put.guarded)).toBe(true);
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
  });

  it("publishes privately: submits, waits on the review, adds the next profile and keeps the page as a link", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { visibility: "private" }));
    const job = await finish(res.body.id);

    expect(job.status).toBe("done");
    const [design, profile] = calls("POST", /^\/design-service\/my\/draft$/);
    expect(design.body).toMatchObject({ designSetting: { submitAsPrivate: true } });
    const designId = Number(job.url.match(/\/models\/(\d+)/)[1]);
    expect(profile.body).toMatchObject({ mode: "addProfile", parentId: designId, modelId: `US${designId}` });
    expect(calls("POST", /submit$/)).toHaveLength(2);
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => [l.provider, l.externalId, l.addedBy])).toEqual([
      ["makerworld", String(designId), "publish"],
    ]);
    // The finished run hands the model's links back, for its page to show the new one, with the revision they were read
    // at: the link's addition raised it.
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([job.url]);
    const { revision } = await prisma.print.findUniqueOrThrow({ where: { id: own.id }, select: { revision: true } });
    expect(job.site_links_revision).toBe(revision);
  });

  it("says why MakerWorld turned it down", async () => {
    const own = await model();
    verdict = () => ({ status: "rejected" });
    messages = [
      {
        draftSliceFailed: {
          draftInfo: { id: draftNumber + 1, resultDesc: "G-code conflicts detected", resultPlate: "1" },
        },
      },
    ];
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "rejected", message: "Plate 1: G-code conflicts detected" },
    });
    // The draft it made there is the failed run's link, and not among the model's links.
    expect(job.url).toMatch(/\/my\/models\/drafts\/\d+\/edit$/);
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
  });

  it("goes on with a long review after a restart, sending nothing twice", async () => {
    const own = await model();
    verdict = () => ({ status: "reviewing" });
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    const uploads = calls("POST", /my\/upload$/).length;

    verdict = (draft) => ({ status: "approved", designId: draft * 10 });
    // As a restart finds it.
    await prisma.publishJob.update({ where: { id }, data: { status: "running" } });
    await resumePublishJobs();
    expect(await finish(id)).toMatchObject({ status: "done" });
    expect(calls("POST", /my\/upload$/).length).toBe(uploads);
    expect(calls("POST", /submit$/)).toHaveLength(2);
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toHaveLength(2);
  });

  it("finds a draft's review past the first page of a long list, and stops at a list that doesn't page", async () => {
    const own = await model();
    // More of the user's approved drafts ahead of the run's than a page holds, and a full page in review.
    crowd = { approved: 120, reviewing: 50 };
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("done");
    // Every first page, then the approved list on to the run's draft; once for each profile.
    const firstPages = ["approved@0", "rejected@0", "reviewing@0", "editing@0"];
    const looks = [...firstPages, "approved@50", "approved@100"];
    expect(draftLooks).toEqual([...looks, ...looks]);

    const other = await model();
    crowd = { approved: 50 };
    pagingIgnored = true;
    draftLooks.length = 0;
    const waiting = await finish((await start(other.id, await answers(other.id, { visibility: "private" }))).body.id);
    // A next page with nothing new is the list's end: the review reads as going on.
    expect(waiting.status).toBe("reviewing");
    expect(draftLooks).toEqual([...firstPages, "approved@50"]);
  });

  it("keeps the design's page as the run's link when a try after it fails, not its draft's", async () => {
    const own = await model();
    const design = draftNumber + 1;
    verdict = (id) => (id === design ? { status: "approved", designId: id * 10 } : { status: "rejected" });
    // The design is out, then its next profile's draft can't be made: the run goes again, from its saved design.
    profileDraftFails = 1;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    const job = await finish(id);
    expect(job).toMatchObject({ status: "failed", error: { code: "rejected" } });
    expect(job.url).toMatch(new RegExp(`/models/${design * 10}$`));
  });

  it("keeps the design's page as the run's link when a later profile is turned down", async () => {
    const own = await model();
    const design = draftNumber + 1;
    verdict = (id) => (id === design ? { status: "approved", designId: id * 10 } : { status: "rejected" });
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "rejected" } });
    expect(job.url).toMatch(new RegExp(`/models/${design * 10}`));
    // The failed run hands the model's links back too, the page it added among them.
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([job.url]);
    const links = await prisma.printSiteLink.findMany({ where: { printId: own.id } });
    expect(links.map((l) => [l.externalId, l.addedBy])).toEqual([[String(design * 10), "publish"]]);
  });

  it("stops a run in flight before its next call once it's cancelled, though it last stored reviewing", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // Cancelled while the run, stored as reviewing, looks at the design's review.
    onReviewCheck = async () => {
      expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).status).toBe("reviewing");
      await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
    };
    const job = await finish(id);
    expect(job.status).toBe("cancelled");
    // What MakerWorld handed back after the cancel is kept, the row still cancelled: the design and its page.
    const row = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect([row.status, (row.state as { designId?: number }).designId]).toEqual(["cancelled", draftNumber * 10]);
    expect(job.url).toMatch(new RegExp(`/models/${draftNumber * 10}`));
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([job.url]);
    // The design was approved and is there, but the second profile is never sent.
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toHaveLength(1);
    expect(calls("POST", /submit$/)).toHaveLength(1);
    const published = await prisma.notification.count({
      where: { title: "Published on MakerWorld", internalPath: `/models/${own.id}` },
    });
    expect(published).toBe(0);
  });

  it("doesn't submit a draft a Stop reached while it was updated", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    onDraftUpdate = async () => {
      await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
    };
    expect(await finish(id)).toMatchObject({ status: "cancelled" });
    expect(calls("PUT", /^\/design-service\/my\/draft\/\d+$/)).toHaveLength(1);
    expect(calls("POST", /submit$/)).toEqual([]);
  });

  it("sends no more files once a Stop reaches it part way through the pictures", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    onUpload = async () => {
      await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
    };
    expect(await finish(id)).toMatchObject({ status: "cancelled" });
    // The first of its three pictures went; the rest, and everything after, didn't.
    expect(sent.filter((c) => c.path.startsWith("/makerworld/"))).toHaveLength(1);
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toEqual([]);
  });

  it("looks a profile's printers up again after a failure without sending its files again", async () => {
    const own = await model();
    compatFails = 1;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // The first try failed and was put back; the next one goes through.
    await kickPublishRunner();
    const job = await finish(id);
    expect(job.status).toBe("done");
    // The pictures', then each profile's files once; the look-up that failed, then one for each profile.
    expect(calls("POST", /my\/upload$/)).toHaveLength(3);
    expect(calls("GET", /device\/compatibility$/)).toHaveLength(3);
    const [first] = calls("POST", /^\/design-service\/my\/draft$/);
    expect(first.body).toMatchObject({ compatibility: { devProductName: "P1S" } });
  });

  it("checks for a Stop before making the draft", async () => {
    const own = await model();
    const realRm = fs.rm.bind(fs);
    let id = "";
    // Stopped as the run clears away its files, after its last save there.
    const clearing = vi.spyOn(fs, "rm").mockImplementation((async (target, options) => {
      // The run's own folder, not the 3MF check's file in it.
      if (String(target).includes("thingport-publish-") && options?.recursive && id) {
        await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
      }
      return realRm(target, options);
    }) as typeof fs.rm);
    try {
      id = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
      expect(await finish(id)).toMatchObject({ status: "cancelled" });
    } finally {
      clearing.mockRestore();
    }
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toEqual([]);
  });

  it("looks the design up again when its answer comes without its model id", async () => {
    const own = await model();
    designCut = 1;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await kickPublishRunner();
    const job = await finish(id);
    expect(job.status).toBe("done");
    const designId = Number(job.url.match(/\/models\/(\d+)/)[1]);
    const [, profile] = calls("POST", /^\/design-service\/my\/draft$/);
    expect(profile.body).toMatchObject({ modelId: `US${designId}` });
    expect(calls("GET", /^\/design-service\/design\/\d+$/)).toHaveLength(2);
  });

  it("sends nothing of a print profile that's sliced, though the wizard was passed by", async () => {
    const own = await model();
    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: own.plates[0] } });
    const zip = await JSZip.loadAsync(await profile3mf());
    zip.file("Metadata/plate_1.gcode", "G28\n");
    await fs.writeFile(join(STORAGE, plate.storagePath), await zip.generateAsync({ type: "nodebuffer" }));
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "not-publishable" } });
    // The pictures went first; nothing of the profile, and no draft.
    expect(calls("POST", /my\/upload$/)).toHaveLength(1);
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toEqual([]);
  });

  it("keeps a draft's page on a run a cancel reached as it finished", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    // The cancel's write lands just before the run's own as done.
    const raced = vi.spyOn(prisma.publishJob, "updateMany").mockImplementation((async (
      args: Prisma.PublishJobUpdateManyArgs,
    ) => {
      if (args.where?.id === id && args.data.status === "done") {
        await real({ where: { id }, data: { status: "cancelled", finishedAt: new Date() } });
      }
      return real(args);
    }) as unknown as typeof prisma.publishJob.updateMany);
    try {
      await kickPublishRunner();
    } finally {
      raced.mockRestore();
    }
    const row = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect([row.status, row.resultUrl]).toEqual([
      "cancelled",
      expect.stringMatching(/\/my\/models\/drafts\/\d+\/edit$/),
    ]);
    // A draft is never among the model's links.
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
  });

  it("keeps the draft a run made on its row when it fails before the run could save it", async () => {
    const own = await model();
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    // The save of the new draft fails; the failure written after it doesn't.
    let failed = false;
    const down = vi.spyOn(prisma.publishJob, "updateMany").mockImplementation(((
      args: Prisma.PublishJobUpdateManyArgs,
    ) => {
      if (!failed && (args.data.state as { draftId?: number } | undefined)?.draftId) {
        failed = true;
        return Promise.reject(new Error("database out of reach"));
      }
      return real(args);
    }) as unknown as typeof prisma.publishJob.updateMany);
    let id = "";
    try {
      id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
      await kickPublishRunner();
    } finally {
      down.mockRestore();
    }
    const row = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect([row.status, (row.state as { draftId?: number }).draftId]).toEqual(["failed", draftNumber]);
  });

  it("keeps what the site handed a cancelled run though the save that tried to keep it failed", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    onReviewCheck = async () => {
      await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
    };
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    let failed = false;
    // The cancelled run's save of the approved design fails once; the run's end keeps it again.
    const down = vi.spyOn(prisma.publishJob, "updateMany").mockImplementation(((
      args: Prisma.PublishJobUpdateManyArgs,
    ) => {
      const statuses = (args.where?.status as { in?: string[] } | undefined)?.in ?? [];
      if (!failed && statuses.includes("cancelled") && (args.data.state as { designId?: number })?.designId) {
        failed = true;
        return Promise.reject(new Error("database out of reach"));
      }
      return real(args);
    }) as unknown as typeof prisma.publishJob.updateMany);
    try {
      await kickPublishRunner();
    } finally {
      down.mockRestore();
    }
    const row = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect(failed).toBe(true);
    expect([row.status, (row.state as { designId?: number }).designId]).toEqual(["cancelled", draftNumber * 10]);
  });

  it("keeps a cancelled run's page though the write of it failed as the site made it", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    onReviewCheck = async () => {
      await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);
    };
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    let failed = false;
    // The page's write fails once, as the design is approved after the cancel; the run's end keeps it again.
    const down = vi.spyOn(prisma.publishJob, "updateMany").mockImplementation(((
      args: Prisma.PublishJobUpdateManyArgs,
    ) => {
      // The design's page, not the draft's address kept before it.
      if (!failed && /\/models\/\d+/.test(String(args.data.resultUrl ?? "")) && !args.data.status) {
        failed = true;
        return Promise.reject(new Error("database out of reach"));
      }
      return real(args);
    }) as unknown as typeof prisma.publishJob.updateMany);
    try {
      await kickPublishRunner();
    } finally {
      down.mockRestore();
    }
    const row = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect(failed).toBe(true);
    expect([row.status, row.resultUrl]).toEqual(["cancelled", expect.stringMatching(`/models/${draftNumber * 10}`)]);
  });

  it("stops a run a cancel reaches as the runner takes it, and one cancelled before it does", async () => {
    const own = await model();
    const done = await prisma.publishJob.findUniqueOrThrow({
      where: { id: (await finish((await start(own.id, await answers(own.id))).body.id)).id },
    });
    /** A run waiting its turn, which no drain has taken yet. */
    const waiting = () =>
      prisma.publishJob.create({
        data: { userId: done.userId, printId: done.printId, provider: "makerworld", input: done.input ?? {} },
      });
    const cancel = (id: string) => request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth()).expect(200);

    // Before: the runner's claim finds it cancelled.
    sent.length = 0;
    const early = await waiting();
    await cancel(early.id);
    await kickPublishRunner();
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: early.id } })).status).toBe("cancelled");
    expect(sent.filter((c) => c.method !== "GET")).toEqual([]);

    // Between the cancel's look at what's in flight and its write, the runner takes it; the run's first save comes
    // after the write.
    sent.length = 0;
    const raced = await waiting();
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    let drain: Promise<void> | null = null;
    let claimed = () => {};
    const taken = new Promise<void>((resolve) => (claimed = resolve));
    let written = () => {};
    const cancelWritten = new Promise<void>((resolve) => (written = resolve));
    const between = vi.spyOn(prisma.publishJob, "updateMany").mockImplementation((async (
      args: Prisma.PublishJobUpdateManyArgs,
    ) => {
      if (args.where?.id !== raced.id) return real(args);
      if (args.data.status === "cancelled" && !drain) {
        drain = kickPublishRunner();
        await taken;
        const out = await real(args);
        written();
        return out;
      }
      if (args.data.status === "running" && args.where.status === "queued") {
        const out = await real(args);
        claimed();
        return out;
      }
      if ("step" in args.data) await cancelWritten;
      return real(args);
    }) as unknown as typeof prisma.publishJob.updateMany);
    try {
      await cancel(raced.id);
      await drain;
    } finally {
      between.mockRestore();
    }
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: raced.id } })).status).toBe("cancelled");
    expect(sent.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("stops a run before its next call once its model is deleted", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // Deleted, its run with it, while the run looks at the design's review.
    let deleted: number | null = null;
    onReviewCheck = async () => {
      deleted = (await request(app).delete(`/api/print/${own.id}`).set(auth())).status;
    };
    await kickPublishRunner();
    expect(deleted).toBe(200);
    expect(await prisma.publishJob.count({ where: { id } })).toBe(0);
    // The design was approved there, but nothing more is sent for a model that's gone.
    expect(calls("POST", /^\/design-service\/my\/draft$/)).toHaveLength(1);
    expect(calls("POST", /submit$/)).toHaveLength(1);
  });

  it("puts back a run a restart cut short once the database answers again, and its runner never throws", async () => {
    const own = await model();
    const id = (await start(own.id, await answers(own.id))).body.id;
    // Its first drain over, so the restart's is the one the database fails.
    await kickPublishRunner();
    await prisma.publishJob.update({ where: { id }, data: { status: "running" } });
    const down = vi.spyOn(prisma.publishJob, "updateMany").mockRejectedValueOnce(new Error("database out of reach"));
    try {
      await expect(resumePublishJobs()).resolves.toBeUndefined();
    } finally {
      down.mockRestore();
    }
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).status).toBe("running");
    // The next drain, a tick's or a start's, puts it back first.
    expect(await finish(id)).toMatchObject({ status: "done" });
  });

  it("puts back a run a drain the database cut short left running", async () => {
    const own = await model();
    // A drain with nothing to do first, so the database's failures below land on the run's own writes.
    await kickPublishRunner();
    const real = prisma.publishJob.updateMany.bind(prisma.publishJob);
    let writes = 0;
    // The run's claim goes through; its first save and the failure written after it don't.
    const down = vi
      .spyOn(prisma.publishJob, "updateMany")
      .mockImplementation(((args: Prisma.PublishJobUpdateManyArgs) =>
        ++writes === 2 || writes === 3
          ? Promise.reject(new Error("database out of reach"))
          : real(args)) as unknown as typeof prisma.publishJob.updateMany);
    let id = "";
    try {
      id = (await start(own.id, await answers(own.id))).body.id;
      await kickPublishRunner();
    } finally {
      down.mockRestore();
    }
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).status).toBe("running");
    expect(await finish(id)).toMatchObject({ status: "done" });
  });

  it("won't publish a model whose links are full, and says so when they fill up while it runs", async () => {
    const own = await model();
    const fill = (count: number) =>
      prisma.printSiteLink.createMany({
        data: Array.from({ length: count }, (_, i) => ({
          printId: own.id,
          provider: "thingiverse",
          externalId: `${stamp}${i}`,
          url: `https://www.thingiverse.com/thing:${stamp}${i}`,
        })),
      });
    await fill(30);
    expect((await start(own.id, await answers(own.id, { visibility: "private" }))).body.code).toBe("SITE_LINK_LIMIT");
    // A draft adds no link, so it can go.
    expect((await start(own.id, await answers(own.id))).status).toBe(202);
    await kickPublishRunner();

    await prisma.printSiteLink.deleteMany({ where: { printId: own.id } });
    verdict = () => ({ status: "reviewing" });
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    await fill(30);
    verdict = (draft) => ({ status: "approved", designId: draft * 10 });
    const job = await finish(id);
    // Published, its page kept as the run's, and the missing link named.
    expect(job).toMatchObject({ status: "done", error: { code: "link-failed", message: null } });
    expect(job.url).toMatch(/\/models\/\d+/);
  });

  it("takes a description as long as the wizard allows, past the usual size of a request", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { description: "€".repeat(40_000) }));
    expect(res.status).toBe(202);
    await finish(res.body.id);
  });

  it("measures a description for the wizard as each kind of site counts it, as long as the wizard allows", async () => {
    const measure = (body: unknown) => request(app).post("/api/publish/description-length").set(auth()).send(body);
    const res = await measure({ description: "**ab** [x](https://e.co) <b>c</b>" });
    expect([res.status, res.body]).toEqual([200, { html: 6, markdown: 26, text: 21, linksTooLong: false }]);
    expect((await measure({ description: "€".repeat(100_000) })).status).toBe(200);
    expect((await measure({ description: "x".repeat(100_001) })).status).toBe(400);
    // Links written out are measured only up to what any site takes.
    const huge = await measure({ description: HUGE_LINKS });
    expect([huge.status, huge.body]).toMatchObject([
      200,
      { html: CONVERTED_MAX + 1, text: CONVERTED_MAX + 1, linksTooLong: true },
    ]);
    const signedOut = await request(app).post("/api/publish/description-length").send({ description: "a" });
    expect(signedOut.status).toBe(401);
  });

  it("refuses a description whose links come to more than any site takes once they're written out", async () => {
    const own = await model();
    const res = await start(own.id, await answers(own.id, { description: HUGE_LINKS }));
    expect([res.status, res.body.code]).toEqual([400, "DESCRIPTION_LINKS_LONG"]);
    expect(res.body.detail).toContain("once its links are written out");
  });

  it("tries again while MakerWorld is out of reach", async () => {
    const own = await model();
    failNext = 1;
    const id = (await start(own.id, await answers(own.id))).body.id;
    // The first try failed and was put back; the next one goes through.
    await kickPublishRunner();
    expect(await finish(id)).toMatchObject({ status: "done" });
  });

  it("publishes a model from another site as a remix of it, under its own licence, and only where that allows one", async () => {
    const own = await model();
    await prisma.print.update({
      where: { id: own.id },
      data: {
        sourceProvider: "printables",
        sourceExternalId: `${stamp}`,
        license: { id: "CC-BY-SA-4.0", source: "provider", provider: "printables", v: 1 },
      },
    });
    const prepared = (await form(own.id)).body;
    expect(prepared).toMatchObject({ source_licenses: { remix: ["CC-BY-SA-4.0"] }, problems: [] });
    expect(prepared.input).toMatchObject({ source: "remix", license: "CC-BY-SA-4.0" });
    expect(prepared.input.original_url).toContain(`printables.com/model/${stamp}`);
    expect((await start(own.id, await answers(own.id, { license: "CC-BY-4.0" }))).body.code).toBe("LICENSE_LOCKED");
    expect((await start(own.id, await answers(own.id, { source: "original" }))).body.code).toBe("SOURCE");

    // Its original is its source's page, whatever page is sent.
    const elsewhere = await answers(own.id, { original_url: "https://example.com/another-model" });
    const job = await finish((await start(own.id, elsewhere)).body.id);
    expect(job.status).toBe("done");
    expect(calls("POST", /^\/design-service\/my\/draft$/)[0].body).toMatchObject({
      modelSource: "remix",
      original: [{ link: prepared.input.original_url }],
    });

    await prisma.print.update({
      where: { id: own.id },
      data: { license: { id: "CC-BY-ND-4.0", source: "provider", provider: "printables", v: 1 } },
    });
    expect((await form(own.id)).body.problems).toEqual(["license-forbids"]);
  });

  it("runs one at a time per model, and stops a run when it's cancelled", async () => {
    const own = await model();
    verdict = () => ({ status: "reviewing" });
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    expect((await start(own.id, await answers(own.id))).body.code).toBe("PUBLISH_RUNNING");
    await finish(id);
    const cancelled = await request(app).post(`/api/publish-jobs/${id}/cancel`).set(auth());
    expect(cancelled.body.status).toBe("cancelled");
    expect((await start(own.id, await answers(own.id))).status).toBe(202);
  });
});

describe("what every site taking print profiles needs of a 3MF", () => {
  it("merges objects that print into each other, as every site's slicer prints each object from the bed up", () => {
    const sites = PROVIDER_IDS.filter((id) => PROVIDERS[id].publishThreeMf);
    expect(sites.length).toBeGreaterThanOrEqual(5);
    for (const id of sites) {
      expect([id, PROVIDERS[id].publishThreeMf!.checks]).toEqual([id, expect.arrayContaining(["overlapping-objects"])]);
    }
  });
});
