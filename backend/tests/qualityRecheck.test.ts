import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { QUALITY_CHECK_VERSION } from "../src/services/meshQuality";
import { printQuality } from "../src/services/modelQualityService";
import { READER_VERSION } from "../src/services/modelPreviewCache";
import { getQualityChecks, setQualityChecks } from "../src/services/settingsService";

const app = createApp();
let token: string;
let printId: string;
let plateId: string;
let checksWereOn: boolean;

const auth = (req: request.Test) => req.set("Authorization", `Bearer ${token}`);

/** A closed tetrahedron where Windows' 3D Builder puts its model, which older readers refused. */
async function builderThreeMf(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3DModel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
  );
  zip.file(
    "3D/3DModel.model",
    `<?xml version="1.0" encoding="UTF-8"?>
<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter">
 <resources><object id="1" type="model"><mesh>
  <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>
  <triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles>
 </mesh></object></resources>
 <build><item objectid="1"/></build>
</model>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function fileQuality(): Promise<{ status: string; triangles: number | null }> {
  const res = await auth(request(app).get(`/api/print/${printId}/quality`));
  expect(res.status).toBe(200);
  return res.body.files[0];
}

beforeAll(async () => {
  const registered = await request(app)
    .post("/api/register")
    .send({
      displayName: "Quality Recheck",
      email: `quality-recheck-${Date.now()}@example.com`,
      password: "password123",
    });
  if (registered.status !== 200) throw new Error(`register failed: ${registered.status}`);
  token = registered.body.token;

  const file = path.join(os.tmpdir(), `quality-recheck-${Date.now()}.3mf`);
  fs.writeFileSync(file, await builderThreeMf());
  const upload = await auth(request(app).post("/api/upload")).attach("files", file);
  fs.rmSync(file, { force: true });
  if (upload.status !== 200) throw new Error(`upload failed: ${upload.status}`);
  printId = upload.body.prints[0].id;
  plateId = upload.body.prints[0].plates[0].id;

  checksWereOn = await getQualityChecks();
  await setQualityChecks(true);
});

afterAll(async () => {
  await setQualityChecks(checksWereOn);
});

describe("print checks of files a reader refused", () => {
  it("checks a file again once an older reader's refusal is out of date", async () => {
    await prisma.plate.update({
      where: { id: plateId },
      data: { qualityCheck: { version: QUALITY_CHECK_VERSION, status: "skipped", reason: "unsupported" } },
    });
    expect((await fileQuality()).status).toBe("unchecked");

    expect((await auth(request(app).post(`/api/print/${printId}/quality`))).status).toBe(200);
    let file = await fileQuality();
    for (let tries = 0; file.status === "checking" && tries < 100; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      file = await fileQuality();
    }
    expect(file).toMatchObject({ status: "good", triangles: 4 });
  });

  it("answers checking, not unchecked, for a check that saves and ends while the model is read", async () => {
    const refused = { version: QUALITY_CHECK_VERSION, status: "skipped", reason: "unsupported" };
    await prisma.plate.update({ where: { id: plateId }, data: { qualityCheck: refused } });
    const { userId } = await prisma.print.findUniqueOrThrow({ where: { id: printId }, select: { userId: true } });
    // The check stops before it saves, until the look below has read the model.
    let reached!: () => void;
    const atSave = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const update = prisma.plate.update;
    const saving = vi.spyOn(prisma.plate, "update").mockImplementation((async (...args: unknown[]) => {
      const [query] = args as [{ where: { id?: string }; data: { qualityCheck?: unknown } }];
      if (query.where.id === plateId && query.data.qualityCheck) {
        reached();
        await gate;
      }
      return Reflect.apply(update, prisma.plate, args);
    }) as never);
    let read: { mockRestore: () => void } | undefined;
    try {
      expect((await auth(request(app).post(`/api/print/${printId}/quality`))).status).toBe(200);
      await atSave;
      // The look reads the model, then the check saves what it found and ends before the look answers.
      const findFirst = prisma.print.findFirst;
      const reading = vi.spyOn(prisma.print, "findFirst").mockImplementation((async (...args: unknown[]) => {
        const print: unknown = await Reflect.apply(findFirst, prisma.print, args);
        reading.mockRestore();
        release();
        for (let tries = 0; tries < 200; tries++) {
          if ((await printQuality(userId, printId))?.files[0].status !== "checking") break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return print;
      }) as never);
      read = reading;
      expect((await fileQuality()).status).toBe("checking");
    } finally {
      release();
      read?.mockRestore();
      saving.mockRestore();
    }
    expect(await fileQuality()).toMatchObject({ status: "good", triangles: 4 });
  });

  it("leaves a refusal by the current reader as it is", async () => {
    await prisma.plate.update({
      where: { id: plateId },
      data: {
        qualityCheck: {
          version: QUALITY_CHECK_VERSION,
          status: "skipped",
          reason: "unsupported",
          reader: READER_VERSION,
        },
      },
    });
    expect((await fileQuality()).status).toBe("skipped");
  });
});
