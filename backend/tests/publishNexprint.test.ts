import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import JSZip from "jszip";
import sharp from "sharp";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { nexprintReviewTiming } from "../src/providers/nexprint/publish";
import { getNexprintConnection, setUserNexprintSession } from "../src/providers/nexprint/session";
import { cancelPublishJob, kickPublishRunner, publishTiming } from "../src/services/publish";
import { withInlay } from "./helpers/inlay";
import { moveModelOnFirstFile } from "./helpers/publishMove";

// Publishing to NexPrint against its recorded answers: what its upload page (/upload) calls on its API, and the
// storage it signs addresses for. The real site is never called: docs/PROVIDER_DEVELOPMENT.md's live check proves the
// calls.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const review = { ...nexprintReviewTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

const MODEL_ID = "2127498241704558592";
const PAGE_ID = "G1235051";
const PAGE = `https://www.nexprint.com/en/models/${PAGE_ID}`;
const EDIT = `https://www.nexprint.com/en/editUpload/${MODEL_ID}`;

/** Every API call, by path, with its query and body; every file put in its storage; every file it recorded. */
const calls: { path: string; query: URLSearchParams; body: Record<string, unknown> }[] = [];
const puts: { host: string; key: string; type: string; guarded: boolean; bytes: Buffer }[] = [];
const recorded: Record<string, unknown>[] = [];
/** The model's review as it's looked at: each look takes the next, the last one staying. */
let reviews: number[] = [];
let examineMsg: string | null = null;
/** Where its storage says to put files. */
let storageHost = "nexprint.oss-eu-central-1.aliyuncs.com";
/** Whether its storage fails the next 3MF once (a 503). */
let failNextThreeMf = false;
/** A request whose answer is lost though the site did it, or one lost before it got there. */
let lose: "create" | "create-unsent" | null = null;
/** Whether it turns the token down. */
let signedOut = false;
/** The models it has made for the user, as its creator pages list them; `out` once its review let one through. */
let made: { id: string; modelName: string; status: number; coverImgFileId?: string; out?: boolean }[] = [];
/** The user's member id, as its home page's address names it. */
const MEMBER = "U1234567890";
/** A Stop as the model is asked for, or as the user's models are first listed. */
let stopOnCreate = false;
let stopOnList = false;
/** A Stop as a file's upload address is asked for, or as the file goes up. */
let stopOnPresign = false;
let stopOnPut = false;
/** Whether its storage refuses every file (a 403 with an XML body), and whether that body was let go. */
let refuseUploads = false;
let refusalReleased = false;
/** A new sign-in that comes as the token it turns down was on its way. */
let renewedMeanwhile: string | null = null;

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
      if (stopOnPut) {
        stopOnPut = false;
        const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
        await cancelPublishJob(userId, run.id);
      }
      const key = decodeURIComponent(url.pathname.slice(1));
      if (failNextThreeMf && key.endsWith(".3mf")) {
        failNextThreeMf = false;
        return new Response("busy", { status: 503 });
      }
      puts.push({
        host: url.hostname,
        key,
        type: new Headers(init?.headers).get("content-type") ?? "",
        guarded: Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher),
        bytes: Buffer.from(init?.body as Uint8Array),
      });
      return new Response(null, { status: 200 });
    }
    if (url.hostname !== "www.nexprint.com") return new Response("not here", { status: 404 });
    const path = url.pathname.replace(/^\/gateway\/api\/v1/, "");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, query: url.searchParams, body });
    // A turned-down token, on the calls that send one: its categories need none.
    if (signedOut && new Headers(init?.headers).get("authorization")) {
      if (renewedMeanwhile) {
        await setUserNexprintSession(userId, { token: renewedMeanwhile, expiresAt: null });
        renewedMeanwhile = null;
      }
      return json({ code: 401, msg: "账号未登录", data: null });
    }
    const ok = (data: unknown) => json({ code: 0, msg: "", data });
    if (path.startsWith("/model-library-server/model-base-info/selfList/")) {
      if (stopOnList) {
        stopOnList = false;
        const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
        await cancelPublishJob(userId, run.id);
      }
      const tab = Number(path.split("/").pop());
      return ok(
        made
          .filter((m) => !m.out && (tab === 2 ? m.status === 0 : tab === 0 ? m.status !== 0 : false))
          .map((m) => ({ type: 1, isToBeConfirmed: false, modelBaseInfoRespVO: m })),
      );
    }
    switch (path) {
      case "/model-user-server/member/user_data":
        return ok({ userData: { userId: MEMBER, nickname: "Publisher" } });
      case "/model-library-server/model-base-info/list/page": {
        const mine = url.searchParams.get("visitMemberId") === MEMBER && url.searchParams.get("listType") === "0";
        const out = mine
          ? made
              .filter((m) => m.out)
              .map((m) => ({ id: m.id, modelName: m.modelName, coverImgFileId: m.coverImgFileId, status: 1 }))
          : [];
        return ok({ list: out, total: out.length });
      }
      case "/infra-server/file/presigned-url": {
        if (stopOnPresign) {
          stopOnPresign = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const key = url.searchParams.get("path") ?? "";
        return ok({
          configId: 29,
          uploadUrl: `https://${storageHost}/${encodeURIComponent(key)}?Signature=x`,
          url: `https://np.nexprint.com/files/${key}`,
        });
      }
      case "/infra-server/file/create":
        recorded.push(body);
        return ok(String(2127498237945600000n + BigInt(recorded.length)));
      case "/model-library-server/model-classification/tree":
        return ok([
          {
            id: "1422473858908160",
            classificationNameEn: "Toys & Games",
            children: [{ id: "1422473859006464", classificationNameEn: "Miniature Model", children: [] }],
          },
        ]);
      case "/model-library-server/model-base-info/createOrUpdateBatch": {
        if (lose === "create-unsent") {
          lose = null;
          throw new Error("socket hang up");
        }
        if (stopOnCreate) {
          stopOnCreate = false;
          const run = await prisma.publishJob.findFirstOrThrow({ where: { userId, status: "running" } });
          await cancelPublishJob(userId, run.id);
        }
        const info = (body.modelInfoList as Record<string, unknown>[])[0];
        made.unshift({
          id: MODEL_ID,
          modelName: String(info.modelName),
          status: Number(info.status),
          coverImgFileId: String(info.coverImgFileId),
        });
        if (lose === "create") {
          lose = null;
          throw new Error("socket hang up");
        }
        return ok({ modelInfoList: [{ ...info, id: MODEL_ID }] });
      }
      case "/model-library-server/model-base-info/getEditInfo": {
        const status = reviews.length > 1 ? reviews.shift()! : (reviews[0] ?? 1);
        return ok({ id: url.searchParams.get("id"), status, modelId: PAGE_ID, examineMsg });
      }
      default:
        return json({ code: 404, msg: "Not Found", data: null });
    }
  }) as unknown as typeof fetch;
}

/** A Bambu Studio project for a Bambu P1S: for none of Elegoo's printers until one is picked. */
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
      filament_colour: ["#ff0000ff", "#00ff00"],
      filament_type: ["PLA", "PETG"],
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

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/nexprint`).set(auth());
const CENTAURI = { id: "elegoo-centauricarbon", nozzle: "0.4" };

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return {
    ...prepared.input,
    category_id: "1422473859006464",
    license: "CC-BY-4.0",
    tags: ["coin"],
    profiles: prepared.input.profiles.map((p: Record<string, unknown>, i: number) => ({
      ...p,
      title: `Centauri Carbon ${i + 1}`,
      printer: CENTAURI,
    })),
    ...changes,
  };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/nexprint`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const created = () => sentTo("/model-library-server/model-base-info/createOrUpdateBatch");
const info = (i = 0) => (created()[i].body.modelInfoList as Record<string, unknown>[])[0];

describe("publishing a model to NexPrint", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "NexPrint publisher", email: `nx-publish-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(nexprintReviewTiming, { waitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    puts.length = 0;
    recorded.length = 0;
    reviews = [];
    examineMsg = null;
    storageHost = "nexprint.oss-eu-central-1.aliyuncs.com";
    failNextThreeMf = false;
    lose = null;
    signedOut = false;
    stopOnCreate = false;
    stopOnList = false;
    stopOnPresign = false;
    stopOnPut = false;
    refuseUploads = false;
    refusalReleased = false;
    renewedMeanwhile = null;
    made = [];
    mockSite();
    await prisma.publishJob.updateMany({
      where: { userId, status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    await setUserNexprintSession(userId, { token: "b".repeat(32), expiresAt: null });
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
    Object.assign(nexprintReviewTiming, review);
  });

  it("starts the wizard on Elegoo's printers, its licences and its categories as its page offers them", async () => {
    const own = await model();
    const res = await form(own.id);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect([res.body.printer_brand, res.body.printer_slicer]).toEqual(["elegoo", "elegooslicer"]);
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
      { id: "1422473858908160", name: "Toys & Games", parent_id: null },
      { id: "1422473859006464", name: "Miniature Model", parent_id: "1422473858908160" },
    ]);
    expect(res.body.profiles).toHaveLength(2);
  });

  it("reads the model's files where they are now, though they moved as the run went", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    const moving = moveModelOnFirstFile(own.id);
    const job = await finish((await start(own.id, body)).body.id);
    expect(moving.moved()).toBe(true);
    expect(job).toMatchObject({ status: "done" });
  });

  it("leaves a draft: each 3MF an Elegoo project for the printer picked, put where it signs and recorded", async () => {
    const own = await model();
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    // A draft holds only its first profile, as the wizard sends it.
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(job.site_links ?? []).toEqual([]);

    expect(info()).toMatchObject({
      modelName: "Shopping cart coin",
      status: 0,
      open: true,
      originalityType: 1,
      adaptContent: "",
      classificationId: "1422473859006464",
      licenseType: 0,
      modelDetail: "<p>A <strong>coin</strong>.</p>",
      modelTagList: ["coin"],
    });
    const sent = info();
    expect(sent.modelPicList).toHaveLength(1);
    expect(sent.coverImgFileId).toBe((sent.modelPicList as { fileId: string }[])[0].fileId);

    // Every file put through the connection that only reaches public addresses, at the address it signed, then recorded.
    expect(puts.length).toBe(recorded.length);
    expect(puts.every((p) => p.guarded && p.host === "nexprint.oss-eu-central-1.aliyuncs.com")).toBe(true);
    for (const [i, put] of puts.entries()) {
      expect(put.key).toMatch(/^[0-9a-f]{64}-\d+-[0-9a-f]{64}\.(jpg|png|3mf)$/);
      expect(recorded[i]).toMatchObject({ configId: 29, path: put.key, size: put.bytes.length });
    }
    // What went up is a project for the Centauri Carbon, not the P1S one.
    const threeMf = puts.find((p) => p.key.endsWith(".3mf"))!;
    expect(threeMf.type).toBe("model/3mf");
    const zip = await JSZip.loadAsync(threeMf.bytes);
    const settings = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
    expect(settings.printer_model).toBe("Elegoo Centauri Carbon");

    // What its page reads off the copy, as it sends it.
    const [file] = sent.modelFileList as Record<string, unknown>[];
    const [setting] = sent.settingList as Record<string, unknown>[];
    expect(file).toMatchObject({
      fileName: `coin-${stamp}-a.3mf`,
      fileSize: threeMf.bytes.length,
      msgDigest: createHash("md5").update(threeMf.bytes).digest("hex"),
      fileExt: "3mf",
      fileExtension: {
        is3MF: true,
        settingName: "Centauri Carbon 1",
        printConfig: {
          disc: 1,
          printerVariant: "0.4",
          wallLoops: "2",
          infill: "15%",
          layerHeight: "0.2",
          filament: [
            { color: "#FF0000", type: "PLA" },
            { color: "#00FF00", type: "PETG" },
          ],
        },
      },
    });
    const plate = (file.fileExtension as { printConfig: { group: { plateImage: { fileId: string } }[] } }).printConfig
      .group[0].plateImage;
    expect(setting).toMatchObject({
      settingName: "Centauri Carbon 1",
      settingCoverImgFileId: plate.fileId,
      type: 1,
      needMoreColor: true,
      settingFile: { fileId: file.fileId, msgDigest: file.msgDigest },
      plateInfo: [{ type: 1, squeezHeadSize: 0.4, thickness: 2, coverImgFileId: plate.fileId }],
    });
  });

  it("publishes privately, once its review is through, with every profile", async () => {
    const own = await model();
    reviews = [3, 1];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    // Checked first: the run gives way with its draft as the link, and its page isn't one of the model's yet.
    expect(await finish(id)).toMatchObject({ status: "reviewing", step: "reviewing", url: EDIT });
    expect(await prisma.printSiteLink.count({ where: { printId: own.id } })).toBe(0);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(job.site_links.map((l: { url: string }) => l.url)).toEqual([PAGE]);
    expect(info()).toMatchObject({ status: 1, open: false });
    expect(info().settingList).toHaveLength(2);
    expect(sentTo("/model-library-server/model-base-info/getEditInfo")).toHaveLength(2);
  });

  it("gives way while its review goes on, keeping its draft as the link, and goes on from there", async () => {
    const own = await model();
    reviews = [7];
    const started = (await start(own.id, await answers(own.id, { visibility: "public" }))).body.id;
    const waiting = await finish(started);
    expect(waiting).toMatchObject({ status: "reviewing", url: EDIT });
    expect(info()).toMatchObject({ status: 1, open: true });

    reviews = [1];
    const job = await finish(started);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    // The model was made once, its files sent once.
    expect(created()).toHaveLength(1);
    expect(recorded).toHaveLength(puts.length);
  });

  it("says when its review turns the model down, in the site's words", async () => {
    const own = await model();
    reviews = [5];
    examineMsg = "Pictures don't show the model";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "rejected", message: examineMsg } });
  });

  it("names a remix's original and what it changed, and a reupload's original", async () => {
    const own = await model();
    const original = "https://www.printables.com/model/12345";
    await finish(
      (
        await start(
          own.id,
          await answers(own.id, { visibility: "draft", source: "remix", original_url: original, remix_note: "Bigger" }),
        )
      ).body.id,
    );
    expect(info()).toMatchObject({ originalityType: 2, originUrl: original, adaptContent: "Bigger" });

    await finish(
      (await start(own.id, await answers(own.id, { visibility: "draft", source: "reupload", original_url: original })))
        .body.id,
    );
    expect(info(1)).toMatchObject({ originalityType: 3, originUrl: original, adaptContent: "" });
  });

  it("takes the model a request with a lost answer made, rather than making another", async () => {
    const own = await model();
    lose = "create";
    // The try that lost it is tried again.
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(1);
  });

  it("takes the model a lost answer made though its review let it out before the next try", async () => {
    const own = await model();
    lose = "create";
    reviews = [1];
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    // Out by the next try: no longer among those in review, but on the user's page.
    made[0].out = true;
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    expect(created()).toHaveLength(1);
  });

  it("never takes a model of its title made elsewhere meanwhile for one whose request was lost unsent", async () => {
    const own = await model();
    lose = "create-unsent";
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    // Made in another session as this run's answer was lost: of its title and new since, but with a cover of its own.
    made.unshift({ id: "2127498241704558999", modelName: "Shopping cart coin", status: 0, coverImgFileId: "999" });
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(2);
  });

  it("never takes a model of its title that was there before for one whose request was lost unsent", async () => {
    const own = await model();
    made = [{ id: "2127498241704550000", modelName: "Shopping cart coin", status: 0 }];
    lose = "create-unsent";
    // The try that lost it is tried again.
    const id = (await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id;
    await finish(id);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: EDIT });
    expect(created()).toHaveLength(2);
  });

  it("goes on with what it hadn't sent when a try is cut short part way", async () => {
    const own = await model();
    failNextThreeMf = true;
    // The try that lost it is tried again.
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    const job = await finish(id);
    expect(job).toMatchObject({ status: "done", url: PAGE });
    // The picture and each profile's plate picture went once, the first one's before its 3MF failed; that 3MF went again.
    expect(puts.filter((p) => p.key.endsWith(".jpg"))).toHaveLength(1);
    expect(puts.filter((p) => p.key.endsWith(".png"))).toHaveLength(2);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toHaveLength(2);
    expect(created()).toHaveLength(1);
  });

  it("puts a plate's picture up again when its file changed since an earlier try", async () => {
    const own = await model();
    failNextThreeMf = true;
    const id = (await start(own.id, await answers(own.id, { visibility: "private" }))).body.id;
    await finish(id);
    // Another file in the first plate's place before the next try: its picture is another too.
    const [first] = await prisma.plate.findMany({ where: { printId: own.id }, orderBy: { position: "asc" } });
    await fs.writeFile(join(STORAGE, first.storagePath), await profile3mf("#abcdef"));
    expect(await finish(id)).toMatchObject({ status: "done" });
    expect(puts.filter((p) => p.key.endsWith(".png"))).toHaveLength(3);
  });

  it("asks nothing more of the user's models once a Stop came as they were listed", async () => {
    const own = await model();
    stopOnList = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(calls.filter((c) => c.path.includes("/selfList/"))).toHaveLength(1);
    expect(sentTo("/model-user-server/member/user_data")).toEqual([]);
    expect(sentTo("/model-library-server/model-base-info/list/page")).toEqual([]);
    expect(created()).toEqual([]);
  });

  it("makes no model once a Stop came as it was asked for, and asks nothing more", async () => {
    const own = await model();
    stopOnCreate = true;
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "private" }))).body.id);
    expect(job.status).toBe("cancelled");
    expect(sentTo("/model-library-server/model-base-info/getEditInfo")).toEqual([]);
  });

  it("merges a logo printed as an object of its own into the coin, as ElegooSlicer prints each object from the bed up", async () => {
    const own = await model([await withInlay(await profile3mf()), await profile3mf()]);
    await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    const sent = puts.find((p) => p.key.endsWith(".3mf"))!;
    const root = await (await JSZip.loadAsync(sent.bytes)).file("3D/3dmodel.model")!.async("string");
    expect(root.match(/<item /g)).toHaveLength(1);
  });

  it("sends nothing of a profile with what only ElegooSlicer can fix: a logo that merged would stand past the printer", async () => {
    const own = await model([await withInlay(await profile3mf(), { lift: 400 }), await profile3mf()]);
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect([job.status, job.error?.code]).toEqual(["failed", "site-refused"]);
    expect(job.error?.message).toMatch(/in ElegooSlicer first \(overlapping-objects\)$/);
    expect(puts.filter((p) => p.key.endsWith(".3mf"))).toEqual([]);
  });

  it("sends no file to storage that isn't Aliyun's", async () => {
    const own = await model();
    storageHost = "storage.example.com";
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "site-refused" } });
    expect(puts).toEqual([]);
    expect(created()).toEqual([]);
  });

  it("says the sign-in needs renewing when NexPrint turns it down, and marks it so", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    signedOut = true;
    const job = await finish((await start(own.id, body)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "not-signed-in" } });
    expect(await getNexprintConnection(userId)).not.toBe("connected");
  });

  it("leaves a sign-in that came since alone when NexPrint turns the run's token down", async () => {
    const own = await model();
    const body = await answers(own.id, { visibility: "draft" });
    signedOut = true;
    renewedMeanwhile = "c".repeat(32);
    const job = await finish((await start(own.id, body)).body.id);
    expect(job).toMatchObject({ status: "failed", error: { code: "not-signed-in" } });
    expect(await getNexprintConnection(userId)).toBe("connected");
  });

  it("sends no file once a Stop came as its upload address was asked for, and records none sent as it went up", async () => {
    const own = await model();
    stopOnPresign = true;
    const early = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(early.status).toBe("cancelled");
    expect(puts).toEqual([]);
    expect(recorded).toEqual([]);

    const again = await model();
    stopOnPut = true;
    const late = await finish((await start(again.id, await answers(again.id, { visibility: "draft" }))).body.id);
    expect(late.status).toBe("cancelled");
    expect(puts).toHaveLength(1);
    expect(recorded).toEqual([]);
  });

  it("lets a refused upload's answer go unread", async () => {
    const own = await model();
    refuseUploads = true;
    // Tried again later, as an upload that fails is.
    const job = await finish((await start(own.id, await answers(own.id, { visibility: "draft" }))).body.id);
    expect(job).toMatchObject({ status: "queued" });
    expect(refusalReleased).toBe(true);
  });

  it("refuses more tags than it takes, rather than dropping some", async () => {
    const own = await model();
    const tags = Array.from({ length: 21 }, (_, i) => `tag${i}`);
    const refused = await start(own.id, await answers(own.id, { visibility: "draft", tags }));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("TAG_COUNT");
  });
});
