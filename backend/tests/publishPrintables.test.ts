import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { printablesTiming } from "../src/providers/printables/publish";
import { setPrintablesSession } from "../src/providers/printables/session";
import { syncLicenseFile } from "../src/services/licenseFile";
import { licenseData } from "../src/services/licenseService";
import { kickPublishRunner, publishTiming } from "../src/services/publish";
import { crc32c } from "../src/utils/crc32c";

// Publishing to Printables against its recorded answers: what its upload page calls on its GraphQL API, and the
// storage its files go to, with the sign-in Thingport Grab sends. The real site is never called.

const app = createApp();
const stamp = Date.now();
const originalFetch = global.fetch;
const timing = { ...publishTiming, retryMs: [...publishTiming.retryMs] };
const pace = { ...printablesTiming };

let token = "";
let userId = "";
const auth = () => ({ Authorization: `Bearer ${token}` });

/** An access token as Printables' are: a JWT that runs out at `exp`. */
const jwt = (expSeconds: number) =>
  `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url")}.sig`;

type Call = { op: string; variables: Record<string, unknown>; auth: string | null };
const calls: Call[] = [];
/** Each file posted to storage: its form's fields, and whether it went by the connection that only reaches public
 *  addresses. */
const posted: { fields: string[]; file: string | null; guarded: boolean }[] = [];
let refused: "file" | null = null;
let published: "now" | "held" | "rejected" = "now";
let uploadNumber = 0;

function mockSite() {
  global.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.hostname === "storage.example-cdn.com") {
      const form = init?.body as FormData;
      posted.push({
        fields: [...form.keys()],
        file: (form.get("file") as File | null)?.name ?? null,
        guarded: Boolean((init as { dispatcher?: unknown } | undefined)?.dispatcher),
      });
      return new Response(null, { status: 204 });
    }
    if (url.hostname !== "api.printables.com") return new Response("not here", { status: 404 });
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    const op = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? "?";
    const headers = new Headers(init?.headers);
    calls.push({ op, variables: body.variables ?? {}, auth: headers.get("authorization") });
    switch (op) {
      case "Licenses":
        return json({
          data: {
            licenses: [
              { id: "1", isSelectable: true, allowedLicensesAfterRemixing: [{ id: "1" }, { id: "2" }] },
              { id: "2", isSelectable: true, allowedLicensesAfterRemixing: [{ id: "2" }] },
              { id: "8", isSelectable: true, allowedLicensesAfterRemixing: [{ id: "8" }] },
              { id: "16", isSelectable: false, allowedLicensesAfterRemixing: [] },
            ],
          },
        });
      case "Categories":
        return json({
          data: {
            categories: [
              { id: "1", name: "3D Printer", level: 0, path: [{ id: "1" }] },
              { id: "12", name: "Test Models", level: 1, path: [{ id: "1" }, { id: "12" }] },
            ],
          },
        });
      case "UploadModel": {
        const id = `u${++uploadNumber}`;
        uploadsBy.set(id, calls.at(-1)!);
        return json({
          data: {
            upload: {
              ok: true,
              errors: [],
              uploadData: { url: "https://storage.example-cdn.com/bucket", fields: { key: "k", policy: "p" } },
              fileUpload: { id },
            },
          },
        });
      }
      case "UploadModelFinished":
        return json({ data: { uploadFinished: { ok: true, errors: [], output: { id: "x" } } } });
      case "PollFileUploads": {
        const ids = body.variables.ids as string[];
        return json({
          data: {
            fileUploads: ids.map((id) => {
              const file = uploadsBy.get(id)?.variables ?? {};
              const name = String(file.fileName ?? "");
              const image = name.endsWith(".jpg");
              return {
                id,
                isProcessed: true,
                notInspectedFiles: refused === "file" ? [{ filename: name, error: "Can't read this file" }] : [],
                images: image ? [{ id: `img-${id}` }] : [],
                stls: name.endsWith(".stl") ? [{ id: `stl-${id}`, name, folder: file.folder }] : [],
                otherFiles: !image && !name.endsWith(".stl") ? [{ id: `other-${id}`, name, folder: file.folder }] : [],
                gcodes: [],
                slas: [],
              };
            }),
          },
        });
      }
      case "ModelUpdate":
        return json({ data: { modelUpdate: { ok: true, errors: [], output: { id: "777", slug: "777-coin" } } } });
      case "PrintPublishRequest":
        return json({
          data: { printPublishRequest: { ok: true, errors: [], output: { id: "pr1", status: "pending" } } },
        });
      case "ModelState":
        return json({
          data: {
            model: {
              id: "777",
              datePublished: published === "now" ? "2026-11-29T20:00:00Z" : null,
              draftReason: published === "rejected" ? "Pictures must show the printed model" : null,
              publishApprovalRequired: published !== "now",
              publishRequests: [{ id: "pr1", status: published === "rejected" ? "rejected" : "pending" }],
            },
          },
        });
      default:
        return json({ errors: [{ message: `unknown ${op}` }] });
    }
  }) as unknown as typeof fetch;
}
/** Each upload's UploadModel call, by the upload id it was answered with. */
const uploadsBy = new Map<string, Call>();

/** The user's model: an STL in a folder, a supporting file, and a picture of its own. */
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
  await prisma.plate.updateMany({ where: { printId }, data: { folder: "Parts" } });
  await prisma.print.update({
    where: { id: printId },
    data: { title: "Shopping cart coin", notes: "A **coin** for carts. It fits most of them." },
  });
  return printId;
}

const form = (printId: string) => request(app).get(`/api/print/${printId}/publish/printables`).set(auth());

async function answers(printId: string, changes: Record<string, unknown> = {}) {
  const prepared = (await form(printId)).body;
  return { ...prepared.input, category_id: "12", license: "CC-BY-4.0", ai_generated: false, ...changes };
}

const start = (printId: string, body: unknown) =>
  request(app).post(`/api/print/${printId}/publish/printables`).set(auth()).send(body);

async function finish(jobId: string) {
  await kickPublishRunner();
  return (await request(app).get(`/api/publish-jobs/${jobId}`).set(auth())).body;
}

const ops = (op: string) => calls.filter((c) => c.op === op);

describe("publishing a model to Printables", () => {
  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Printables publisher", email: `pp-${stamp}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
    Object.assign(publishTiming, { recheckMs: 0, retryMs: [0, 0, 0], tickMs: 60_000 });
    Object.assign(printablesTiming, { paceMs: 0, processedWaitMs: 0, approvalWaitMs: 0, pollMs: 1 });
  });

  beforeEach(async () => {
    calls.length = 0;
    posted.length = 0;
    uploadsBy.clear();
    refused = null;
    published = "now";
    mockSite();
    await prisma.publishJob.updateMany({
      where: { status: { in: ["queued", "running", "reviewing"] } },
      data: { status: "cancelled" },
    });
    // The sign-in Grab sent, good for two hours.
    await setPrintablesSession(userId, jwt(Math.floor(Date.now() / 1000) + 7200));
  });

  afterAll(() => {
    global.fetch = originalFetch;
    Object.assign(publishTiming, timing);
    Object.assign(printablesTiming, pace);
  });

  it("starts the wizard from the model's files, with a summary, Printables' own licences and categories", async () => {
    const printId = await model();
    // A licence of its own, so Thingport writes its LICENSE.txt.
    await prisma.print.update({
      where: { id: printId },
      data: licenseData({ id: "CC-BY-4.0", raw: "CC-BY-4.0" }, "user", null),
    });
    await syncLicenseFile(printId);
    const res = await form(printId);
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.input).toMatchObject({
      title: "Shopping cart coin",
      summary: "A coin for carts.",
      source: "original",
      ai_generated: null,
      profiles: [],
    });
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId } });
    expect(res.body.input.files).toContainEqual({ id: plate.id, kind: "plate" });
    // The LICENSE.txt Thingport writes is listed, not picked: the site's own licence stands in for it.
    const license = res.body.files.find((f: { role: string }) => f.role === "LICENSE");
    expect(license).toBeDefined();
    expect(res.body.input.files).not.toContainEqual({ id: license.id, kind: "file" });
    expect(res.body.options.licenses).toEqual(["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-ND-4.0"]);
    expect(res.body.options.categories).toContainEqual({ id: "12", name: "Test Models", parent_id: "1" });

    await setPrintablesSession(userId, null);
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
  });

  it("turns away answers Printables would, before anything is sent", async () => {
    const printId = await model();
    const cases: [Record<string, unknown>, string][] = [
      [{ summary: "" }, "SUMMARY"],
      [{ summary: "x".repeat(121) }, "SUMMARY_LONG"],
      [{ ai_generated: null }, "AI_GENERATED"],
      [{ source: "remix", original_url: "https://www.printables.com/model/1", remix_note: "" }, "REMIX_NOTE"],
      [{ files: [] }, "NO_MODEL_FILE"],
    ];
    for (const [change, code] of cases) {
      const res = await start(printId, await answers(printId, change));
      expect([res.status, res.body.code]).toEqual([400, code]);
    }
    expect(calls.filter((c) => c.op !== "Licenses" && c.op !== "Categories")).toEqual([]);
  });

  it("saves a draft with the files in their folders and the pictures, as the user", async () => {
    const printId = await model();
    const res = await start(printId, await answers(printId));
    expect(res.status).toBe(202);
    const job = await finish(res.body.id);

    expect(job).toMatchObject({ status: "done", url: "https://www.printables.com/model/777/edit" });
    expect(ops("UploadModel").every((c) => c.auth?.startsWith("Bearer eyJ"))).toBe(true);

    const [draft, saved] = ops("ModelUpdate");
    expect(draft.variables).toMatchObject({ name: "Shopping cart coin", draft: true, authorship: "author" });
    expect(draft.variables.id).toBeUndefined();
    const stl = ops("UploadModel").find((c) => String(c.variables.fileName).endsWith(".stl"))!;
    expect(stl.variables).toMatchObject({ folder: "Parts", unzip: false });
    expect(ops("UploadModel").find((c) => c.variables.fileName === "picture-1.jpg")?.variables).toMatchObject({
      imageWidth: expect.any(Number),
      imageHeight: expect.any(Number),
    });
    expect(saved.variables).toMatchObject({
      id: "777",
      draft: true,
      summary: "A coin for carts.",
      description: "<p>A <strong>coin</strong> for carts. It fits most of them.</p>",
      category: "12",
      license: "1",
      aiGenerated: false,
      stls: [{ id: expect.stringMatching(/^stl-/), folder: "Parts", name: `coin-${stamp}.stl`, note: "" }],
    });
    expect(saved.variables.images).toEqual([{ id: expect.stringMatching(/^img-/) }]);
    expect(saved.variables.mainImage).toBe((saved.variables.images as { id: string }[])[0].id);
    // Each file posted to the form Printables handed out, its fields first, then its checksum sent.
    expect(posted.every((p) => p.fields.at(-1) === "file" && p.fields.includes("policy"))).toBe(true);
    expect(posted.length > 0 && posted.every((p) => p.guarded)).toBe(true);
    expect(ops("UploadModelFinished").every((c) => typeof c.variables.crc32c === "string")).toBe(true);
    expect(ops("PrintPublishRequest")).toEqual([]);
    expect(await prisma.printSiteLink.count({ where: { printId } })).toBe(0);
  });

  it("publishes it, waits while Printables holds it, and keeps its page as a link once it's out", async () => {
    const printId = await model();
    published = "held";
    const id = (await start(printId, await answers(printId, { visibility: "public" }))).body.id;
    expect(await finish(id)).toMatchObject({ status: "reviewing" });
    published = "now";
    expect(await finish(id)).toMatchObject({ status: "done", url: "https://www.printables.com/model/777" });
    expect(ops("PrintPublishRequest")).toHaveLength(1);
    expect(ops("UploadModel").length).toBe(2);
    const links = await prisma.printSiteLink.findMany({ where: { printId } });
    expect(links.map((l) => [l.provider, l.externalId, l.addedBy])).toEqual([["printables", "777", "publish"]]);
  });

  it("says why Printables turned it down, and what it couldn't read", async () => {
    const printId = await model();
    published = "rejected";
    const job = await finish((await start(printId, await answers(printId, { visibility: "public" }))).body.id);
    expect(job).toMatchObject({
      status: "failed",
      error: { code: "rejected", message: "Pictures must show the printed model" },
    });

    refused = "file";
    const other = await model();
    const read = await finish((await start(other, await answers(other))).body.id);
    expect(read).toMatchObject({
      status: "failed",
      error: { code: "site-refused", message: expect.stringContaining("Can't read this file") },
    });
  });

  it("posts a model from another site as a reupload or a remix of it, under what its licence allows", async () => {
    const printId = await model();
    await prisma.print.update({
      where: { id: printId },
      data: {
        sourceProvider: "thingiverse",
        sourceExternalId: `${stamp}`,
        license: { id: "CC-BY-4.0", source: "provider", provider: "thingiverse", v: 1 },
      },
    });
    const prepared = (await form(printId)).body;
    expect(prepared.source_licenses).toEqual({ remix: ["CC-BY-4.0", "CC-BY-SA-4.0"], reupload: ["CC-BY-4.0"] });
    expect(prepared.input).toMatchObject({ source: "reupload", license: "CC-BY-4.0" });
    expect((await start(printId, await answers(printId, { license: "CC-BY-SA-4.0" }))).body.code).toBe(
      "LICENSE_LOCKED",
    );

    const job = await finish((await start(printId, await answers(printId))).body.id);
    expect(job.status).toBe("done");
    expect(ops("ModelUpdate")[0].variables).toMatchObject({
      authorship: "reupload",
      remixParents: [prepared.input.original_url],
      license: "1",
    });

    // A remix may take what Printables allows a remix of its licence.
    calls.length = 0;
    const remix = await start(
      printId,
      await answers(printId, { source: "remix", license: "CC-BY-SA-4.0", remix_note: "Thicker rim" }),
    );
    expect((await finish(remix.body.id)).status).toBe("done");
    expect(ops("ModelUpdate")[0].variables).toMatchObject({
      authorship: "remix",
      remixDescription: "Thicker rim",
      license: "2",
    });

    await prisma.print.update({
      where: { id: printId },
      data: { license: { id: "CC-BY-ND-4.0", source: "provider", provider: "thingiverse", v: 1 } },
    });
    // NoDerivatives: no remix, and a reupload under it.
    expect((await form(printId)).body.source_licenses).toEqual({ remix: [], reupload: ["CC-BY-ND-4.0"] });
  });

  it("waits for a fresh sign-in, asks Grab for one, and goes on as soon as it comes", async () => {
    const printId = await model();
    // Ten minutes left: as good as gone, a run could outlast it.
    await setPrintablesSession(userId, jwt(Math.floor(Date.now() / 1000) + 300));
    expect((await form(printId)).body.problems).toEqual(["not-signed-in"]);
    await setPrintablesSession(userId, jwt(Math.floor(Date.now() / 1000) + 7200));
    const id = (await start(printId, await answers(printId))).body.id;
    await setPrintablesSession(userId, jwt(Math.floor(Date.now() / 1000) + 300));
    // Not due again for a minute: only the new sign-in can wake it sooner.
    publishTiming.recheckMs = 60_000;
    expect(await finish(id)).toMatchObject({ status: "reviewing", step: "sign-in" });
    const asked = await request(app).get("/api/providers/printables/connection/publish").set(auth());
    expect(asked.body).toMatchObject({ status: "expired", wanted: true });

    // Grab renews it in the browser and sends it: the run goes on at once.
    const sent = await request(app)
      .patch("/api/providers/printables/connection/publish")
      .set(auth())
      .send({ token: jwt(Math.floor(Date.now() / 1000) + 7200) });
    expect(sent.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await finish(id)).toMatchObject({ status: "done" });
    publishTiming.recheckMs = 0;
    expect((await request(app).get("/api/providers/printables/connection/publish").set(auth())).body).toMatchObject({
      status: "connected",
      wanted: false,
    });
  });

  it("checks uploads as Cloud Storage does", () => {
    expect(crc32c(Buffer.from("123456789"))).toBe(0xe3069283);
  });
});
