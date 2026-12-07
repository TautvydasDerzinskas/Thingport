import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import sharp from "sharp";
import JSZip from "jszip";
import { readBambuPackage, readBambuModels } from "../src/adapter/readers/bambuProject";

import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { DEFAULT_MCP_TOOL_NAMES, MCP_TOOLS } from "../src/mcp/tools";
import { addMesh, STUDIO_COMMAND_LIST } from "../src/studio/commands.generated";
import { emptyDocument, LIMITS } from "../src/studio/document.generated";
import { decodeMesh, encodeMesh } from "../src/studio/meshAsset.generated";
import { resolvePlateFilePath } from "../src/services/printCreation";
import { studioAssetDir } from "../src/services/studioService";
import { exportStudioGeometry } from "../src/services/studioInspect";
import { HttpError } from "../src/utils/fileUtils";

// Studio end to end: designs are their owner's, every change is a command kept as a revision, and every command is
// an MCP tool an assistant can run the same way.

const app = createApp();
const STUDIO_TOOLS = MCP_TOOLS.filter((tool) => tool.group === "studio").map((tool) => tool.name);

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function register(label: string): Promise<string> {
  const email = `studio-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: `Studio ${label}`, email, password: "password123" });
  if (res.status !== 200) throw new Error(`register ${label}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token;
}

function readBinary(res: NodeJS.ReadableStream, done: (error: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => done(null, Buffer.concat(chunks)));
}

async function command(session: string, id: string, name: string, args: Record<string, unknown> = {}) {
  return request(app).post(`/api/studio/designs/${id}/commands`).set(auth(session)).send({ command: name, args });
}

/** An API token that may use Studio's MCP tools. */
async function mcpToken(session: string): Promise<string> {
  const res = await request(app)
    .post("/api/profile/api-token")
    .set(auth(session))
    .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, ...STUDIO_TOOLS] });
  return res.body.token as string;
}

let nextRpc = 1;
async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app)
    .post("/api/mcp")
    .set("Accept", "application/json, text/event-stream")
    .set(auth(token))
    .send({ jsonrpc: "2.0", id: nextRpc++, method: "tools/call", params: { name, arguments: args } });
  expect(res.status).toBe(200);
  const result = res.body.result as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
  const text = result.content[0]?.text ?? "";
  return {
    isError: Boolean(result.isError),
    text,
    data: result.isError ? null : JSON.parse(text),
    content: result.content,
  };
}

describe("Studio", () => {
  let alice: string;
  let bob: string;
  beforeAll(async () => {
    // One after the other: on a new instance the first account is its admin, and a second at the same time is turned away.
    alice = await register("alice");
    bob = await register("bob");
  });

  it("uses the same printer setup for MCP print checks and arrangement and writes selected filament slots", async () => {
    const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Print workflow" }))
      .body;
    const token = await mcpToken(alice);
    const tool = (name: string, args: Record<string, unknown> = {}) =>
      callTool(token, `studio_${name}`, { design_id: design.id, ...args });
    const setup = { printer: "bambulab-p1s", nozzle: "0.4", bed: [24, 24, 256], minWall: 0.8 };
    expect((await command(alice, design.id, "set_print_setup", { setup })).status).toBe(200);
    const savedPrinter = await request(app)
      .put("/api/me/printers/bambulab-p1s")
      .set(auth(alice))
      .send({ nozzle: "0.6" });
    expect(savedPrinter.body.nozzle).toBe("0.6");
    expect(savedPrinter.body.exact_nozzles.orcaslicer).toContain("0.4");
    const shape = { width: 14, depth: 14, height: 4 };
    const red = (await tool("add_box", { ...shape, color: "#ff0000" })).data.created[0];
    const blue = (await tool("add_box", { ...shape, color: "#0000ff", position: [30, 0, 0] })).data.created[0];
    const check = (await tool("check_print")).data;
    expect(check.printer).toBe(setup.printer);
    expect(check.bodies).toMatchObject([
      { id: red, fitsBed: true },
      { id: blue, fitsBed: false },
    ]);
    expect((await tool("lock_plate_positions", { feature_ids: [red], locked: true })).isError).toBe(false);
    expect((await tool("arrange_plate", { plate_id: "plate-1" })).isError).toBe(true);
    expect((await tool("arrange_plate", { plate_id: "plate-1", overflow: true })).data.created).toEqual(["plate-2"]);
    expect((await tool("check_print")).data.ready).toBe(true);

    expect(
      (
        await tool("set_filament_slots", {
          slots: [
            { color: "#ff0000", slot: 3, material: "PETG" },
            { color: "#0000ff", slot: 1, material: "PLA" },
          ],
        })
      ).isError,
    ).toBe(false);
    const file = await request(app)
      .get(`/api/studio/designs/${design.id}/export/3mf/orcaslicer/bambulab-p1s/0.4/-/Workflow.3mf`)
      .set(auth(alice))
      .buffer(true)
      .parse(readBinary);
    expect(file.status).toBe(200);
    const pkg = await readBambuPackage(file.body);
    expect(pkg.config.filament_colour).toEqual(["#0000FF", "#B0B0B0", "#FF0000"]);
    expect(pkg.config.filament_type).toEqual(["PLA", "PLA", "PETG"]);
    expect(pkg.config.printer_settings_id).toBe("Bambu Lab P1S 0.4 nozzle");
    expect(Object.values(pkg.modelSettings).map(({ extruder }) => extruder)).toEqual([3, 1]);
    const missingNozzle = await request(app)
      .get(`/api/studio/designs/${design.id}/export/3mf/orcaslicer/bambulab-p1s/0.7/-/Workflow.3mf`)
      .set(auth(alice));
    expect(missingNozzle.status).toBe(400);
  });

  it("measures fit samples against the saved bed before writing a revision", async () => {
    const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Fit samples" })).body;
    const { id } = design;
    await command(alice, id, "add_box", { width: 40, depth: 30, height: 20 });
    const split = await command(alice, id, "split", {
      feature_id: "box-1",
      plane: { point: [0, 0, 10], normal: [0, 0, 1] },
      connector: { diameter: 3, depth: 3, clearance: 0.2, offset: [0, 0], count: 1, spacing: 10 },
    });
    expect(split.status).toBe(200);
    const setup = { printer: "small-bed", nozzle: "0.4", bed: [12, 12, 20], minWall: 0.8 };
    const chosen = await command(alice, id, "set_print_setup", { setup });
    const args = { feature_id: split.body.created[0], clearances: [0.2] };
    const refused = await command(alice, id, "make_fit_test", args);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("studio_fit_outside");
    const persisted = await request(app).get(`/api/studio/designs/${id}`).set(auth(alice));
    expect(persisted.body.version).toBe(chosen.body.design.version);
    expect(persisted.body.document.plates).toBeUndefined();
    await command(alice, id, "set_print_setup", { setup: { ...setup, bed: [50, 50, 20] } });
    const created = await command(alice, id, "make_fit_test", args);
    expect(created.status).toBe(200);
    expect(created.body.created).toHaveLength(2);
    expect(created.body.design.document.plates.at(-1).name).toBe("Fit test");
  });

  it("keeps saved circular beds and catalogue outlines in exported 3MF settings", async () => {
    const { body: design } = await request(app)
      .post("/api/studio/designs")
      .set(auth(alice))
      .send({ name: "Printer outlines" });
    await command(alice, design.id, "add_box", { width: 12, depth: 12, height: 4 });
    const setup = {
      printer: "flsun-q5",
      nozzle: "0.4",
      bed: [200, 200, 200],
      minWall: 0.8,
      outline: { shape: "circle" },
    };
    expect((await command(alice, design.id, "set_print_setup", { setup })).status).toBe(200);
    async function exportArea(target: string) {
      const response = await request(app)
        .get(`/api/studio/designs/${design.id}/export/3mf/${target}/-/Outline.3mf`)
        .set(auth(alice))
        .buffer(true)
        .parse(readBinary);
      expect(response.status).toBe(200);
      const project = await readBambuPackage(response.body);
      return (project.config.printable_area as string[]).map((point) => point.split("x").map(Number));
    }
    const saved = await exportArea("-/-/-");
    expect(saved.length).toBeGreaterThan(4);
    for (const [x, y] of saved) expect(Math.hypot(x - 100, y - 100)).toBeCloseTo(100, 5);
    const circle = await exportArea("orcaslicer/flsun-q5/0.4");
    expect(circle.length).toBeGreaterThan(4);
    for (const [x, y] of circle) expect(Math.hypot(x, y)).toBeCloseTo(100, 5);
    const polygon = await exportArea("orcaslicer/deltamaker-2/0.35");
    expect(polygon).toEqual([
      [-69, -120],
      [-138, 0],
      [-69, 120],
      [69, 120],
      [138, 0],
      [69, -120],
    ]);
    expect(
      (await command(alice, design.id, "set_transform", { feature_id: "box-1", position: [85, 90, 0] })).status,
    ).toBe(200);
    for (const printer of ["flsun-q5/0.4", "deltamaker-2/0.35"]) {
      const response = await request(app)
        .get(`/api/studio/designs/${design.id}/export/3mf/orcaslicer/${printer}/-/Outline.3mf`)
        .set(auth(alice));
      expect(response.status).toBe(422);
      expect(response.body.detail).toMatch(/box-1 is outside the build volume/);
    }
    await exportArea("orcaslicer/bambulab-p1s/0.4");
    await command(alice, design.id, "set_visibility", { feature_id: "box-1", visible: false });
    await command(alice, design.id, "add_cylinder", { radius: 90, height: 4 });
    expect(await exportArea("orcaslicer/flsun-q5/0.4")).toEqual(circle);
  });

  it("refuses a 3MF body that Studio could not reopen", async () => {
    const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-dense-body-"));
    const triangles = LIMITS.meshTriangles + 1;
    const indices = new Uint32Array(triangles * 3);
    for (let i = 0; i < indices.length; i += 3) {
      indices[i + 1] = 1;
      indices[i + 2] = 2;
    }
    const asset_id = "dense";
    try {
      fs.writeFileSync(
        path.join(assetDir, `${asset_id}.tpsm`),
        encodeMesh({
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          indices,
        }),
      );
      const { document } = addMesh(
        emptyDocument(),
        {
          asset_id,
          solid: false,
          triangles,
          size: [1, 1, 0],
          source: { model_id: "fixture", file_id: "fixture", file_name: "dense.stl", model_title: "Dense body" },
        },
        {},
      );
      const result = await exportStudioGeometry({ name: "Dense body", document, assetDir, format: "3mf" });
      expect(result).toMatchObject({
        status: "refused",
        reason: expect.stringMatching(/1,000,000 triangles per 3MF body/),
      });
    } finally {
      fs.rmSync(assetDir, { recursive: true, force: true });
    }
  });

  it("refuses a seventeenth filament and reuses an inactive assignment's slot", async () => {
    const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Filament limit" }))
      .body;
    const colors = Array.from({ length: 17 }, (_, i) => `#${(i + 1).toString(16).padStart(6, "0")}`);
    for (const [i, color] of colors.entries()) {
      expect(
        (await command(alice, design.id, "add_box", { width: 2, depth: 2, height: 2, color, position: [5 * i, 0, 0] }))
          .status,
      ).toBe(200);
    }
    expect(
      (
        await command(alice, design.id, "set_filament_slots", {
          slots: colors.slice(0, 16).map((color, i) => ({ color, slot: i + 1, material: "PLA" })),
        })
      ).status,
    ).toBe(200);
    const url = `/api/studio/designs/${design.id}/export/3mf/orcaslicer/-/-/-/Filament.3mf`;
    const refused = await request(app).get(url).set(auth(alice));
    expect(refused.status).toBe(422);
    expect(refused.body.detail).toMatch(/16 filament slots/);
    await command(alice, design.id, "set_visibility", { feature_id: "box-1", visible: false });
    const exported = await request(app).get(url).set(auth(alice)).buffer(true).parse(readBinary);
    expect(exported.status).toBe(200);
    const pkg = await readBambuPackage(exported.body);
    expect(pkg.config.filament_colour).toHaveLength(16);
    expect(pkg.config.filament_colour?.[0]).toBe(colors[16].toUpperCase());
  });

  it("says it's on, and keeps each user's designs to themselves", async () => {
    expect((await request(app).get("/api/studio/status").set(auth(alice))).body).toEqual({ enabled: true });
    const created = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Bracket" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "Bracket", version: 0, can_undo: false, can_redo: false });
    expect(created.body.document).toEqual({ version: 1, features: [], next_id: 1, units: "mm" });

    const mine = await request(app).get("/api/studio/designs").set(auth(alice));
    expect(mine.body.map((design: { id: string }) => design.id)).toContain(created.body.id);
    expect((await request(app).get(`/api/studio/designs/${created.body.id}`).set(auth(bob))).status).toBe(404);
    expect((await command(bob, created.body.id, "add_box", { width: 1, depth: 1, height: 1 })).status).toBe(404);
    expect((await request(app).delete(`/api/studio/designs/${created.body.id}`).set(auth(bob))).status).toBe(404);
  });

  it("runs commands, refuses ones it can't carry out, and undoes and redoes them", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
    expect(design.name).toBe("Untitled design");

    const added = await command(alice, design.id, "add_box", { width: 20, depth: 10, height: 5 });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ created: ["box-1"], design: { version: 1, can_undo: true, can_redo: false } });

    const refused = await command(alice, design.id, "update_feature", { feature_id: "box-1", radius: 3 });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "studio_command_refused", detail: expect.stringMatching(/no radius/) });
    expect((await command(alice, design.id, "no_such_command")).status).toBe(400);

    await command(alice, design.id, "add_cylinder", { radius: 3, height: 10 });
    const undone = await command(alice, design.id, "undo");
    expect(undone.body.summary).toMatch(/^Undid: Added cylinder-2/);
    expect(undone.body.design.document.features.map((f: { id: string }) => f.id)).toEqual(["box-1"]);
    expect(undone.body.design.can_redo).toBe(true);

    const redone = await command(alice, design.id, "redo");
    expect(redone.body.design.document.features).toHaveLength(2);
    await command(alice, design.id, "undo");
    // A new change after an undo leaves nothing to redo.
    const changed = await command(alice, design.id, "set_visibility", { feature_id: "box-1", visible: false });
    expect(changed.body.design.can_redo).toBe(false);
    expect((await command(alice, design.id, "redo")).body.detail).toMatch(/nothing to redo/);

    const renamed = await command(alice, design.id, "rename_design", { name: "Shelf clip" });
    expect(renamed.body.design.name).toBe("Shelf clip");
    const version = await request(app).get(`/api/studio/designs/${design.id}/version`).set(auth(alice));
    expect(version.body).toEqual({ version: renamed.body.design.version });
  });

  it("writes text in Thingport's fonts, and says which fonts have a letter one hasn't", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
    const written = await command(alice, design.id, "add_text", { text: "Ąžuolas", size: 8, height: 1.5, plane: "XY" });
    expect(written.status).toBe(200);
    expect(written.body.created).toEqual(["sketch-1", "extrude-2"]);
    expect(written.body.summary).toMatch(/^Wrote “Ąžuolas” in PT Sans, letters 8 mm tall and 1.5 mm high/);
    const refused = await command(alice, design.id, "add_text", {
      text: "Ąžuolas",
      size: 8,
      height: 1,
      plane: "XY",
      font: "arvo",
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(/Arvo has no letter for “Ą”.*PT Sans/);
    // The server makes it in the same fonts: a solid, as tall as asked.
    const read = await callTool(await mcpToken(alice), "studio_get_design", { design_id: design.id });
    expect(read.data.problems).toEqual([]);
    const [body] = read.data.bodies as { bounds: { min: number[]; max: number[] } }[];
    expect(body.bounds.max[2] - body.bounds.min[2]).toBeCloseTo(1.5);
  });

  it("keeps pictures with a design, traces one into a solid, and traces it again", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
    // A black ring on white, 200 px across.
    const size = 200;
    const pixels = Buffer.alloc(size * size, 255);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const r = Math.hypot(x + 0.5 - 100, y + 0.5 - 100);
        if (r > 50 && r < 90) pixels[y * size + x] = 0;
      }
    const png = await sharp(pixels, { raw: { width: size, height: size, channels: 1 } })
      .png()
      .toBuffer();
    const kept = await request(app)
      .post(`/api/studio/designs/${design.id}/pictures`)
      .set(auth(alice))
      .set("Content-Type", "image/png")
      .send(png);
    expect(kept.status).toBe(201);
    expect(kept.body).toMatchObject({ id: expect.stringMatching(/^[0-9a-f]{24}$/), width: 200, height: 200 });
    expect(
      (await request(app).get(`/api/studio/designs/${design.id}/pictures/${kept.body.id}`).set(auth(bob))).status,
    ).toBe(404);
    const shown = await request(app).get(`/api/studio/designs/${design.id}/pictures/${kept.body.id}`).set(auth(alice));
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toMatch(/image\/png/);
    const junk = await request(app)
      .post(`/api/studio/designs/${design.id}/pictures`)
      .set(auth(alice))
      .set("Content-Type", "image/png")
      .send(Buffer.from("not a picture"));
    expect(junk.status).toBe(415);

    const traced = await command(alice, design.id, "trace_picture", {
      picture_id: kept.body.id,
      width: 36,
      plane: "XY",
      height: 2,
    });
    expect(traced.status).toBe(200);
    expect(traced.body.summary).toMatch(/^Traced the picture into sketch-1: 2 shapes \(1 of them holes\), 36 × 36 mm/);
    const read = await callTool(await mcpToken(alice), "studio_get_design", { design_id: design.id });
    expect(read.data.problems).toEqual([]);
    // The outline is said in a line, not sent point by point.
    expect(read.data.features[0].shapes[0].outline).toMatch(/^\(2 outlines, \d+ points\)$/);
    // A ring 36 mm across with a hole 20 mm across, 2 mm high.
    const volume = Math.PI * (18 ** 2 - 10 ** 2) * 2;
    expect(read.data.bodies[0].volume_mm3).toBeGreaterThan(volume * 0.95);
    expect(read.data.bodies[0].volume_mm3).toBeLessThan(volume * 1.05);

    const { body: otherPlate } = await command(alice, design.id, "create_plate", { name: "Another plate" });
    const conflict = await command(alice, design.id, "trace_picture", {
      picture_id: kept.body.id,
      width: 18,
      sketch_id: "sketch-1",
      index: 0,
      plate_id: otherPlate.created[0],
    });
    expect(conflict.status).toBe(400);
    expect(conflict.body.detail).toMatch(/sketch-1 is on plate-1/);
    const again = await command(alice, design.id, "trace_picture", {
      picture_id: kept.body.id,
      width: 18,
      sketch_id: "sketch-1",
      index: 0,
      plate_id: "plate-1",
    });
    expect(again.status).toBe(200);
    expect(again.body.design.document.features[0].shapes[0]).toMatchObject({ type: "trace", width: 18, height: 18 });
    const missing = await command(alice, design.id, "trace_picture", {
      picture_id: "f".repeat(24),
      width: 5,
      plane: "XY",
    });
    expect(missing.status).toBe(400);
  });

  it("exports only populated plates with colored thumbnails in an adapted project", async () => {
    const { body: design } = await request(app)
      .post("/api/studio/designs")
      .set(auth(alice))
      .send({ name: "Two plates" });
    const token = await mcpToken(alice);
    const tool = (name: string, args = {}) => callTool(token, `studio_${name}`, { design_id: design.id, ...args });
    const empty = (await tool("create_plate", { name: "Spare" })).data.created[0];
    const arrangeEmpty = await command(alice, design.id, "arrange_plate", { plate_id: empty });
    expect(arrangeEmpty.status).toBe(400);
    expect(arrangeEmpty.body.code).toBe("studio_arrange_empty");
    const plate = (await tool("create_plate", { name: "Lids" })).data.created[0];
    const box = { width: 12, depth: 12, height: 5 };
    const red = (await tool("add_box", { ...box, color: "#ff0000" })).data.created[0];
    const blue = (await tool("add_box", box)).data.created[0];
    expect((await tool("set_body_color", { feature_ids: [blue], color: "#0000FF" })).isError).toBe(false);
    expect((await tool("move_to_plate", { feature_ids: [blue], plate_id: plate })).isError).toBe(false);
    expect((await tool("check_print")).data.overlaps).toEqual([]);
    const state = (await tool("get_design")).data;
    expect(state.plates).toEqual([
      { id: "plate-1", name: "Plate 1", feature_ids: [red] },
      { id: empty, name: "Spare", feature_ids: [] },
      { id: plate, name: "Lids", feature_ids: [blue] },
    ]);
    expect(state.bodies).toMatchObject([
      { id: red, color: "#ff0000", plate_id: "plate-1" },
      { id: blue, color: "#0000ff", plate_id: plate },
    ]);
    expect((await tool("undo")).isError).toBe(false);
    expect((await tool("get_design")).data.plates[2].feature_ids).toEqual([]);
    expect((await tool("redo")).isError).toBe(false);

    const exportPath = `/studio/designs/${design.id}/export/3mf/orcaslicer/bambulab-p1s/0.4/-/Two.3mf`;
    expect((await request(app).get(`/api${exportPath}`).set(auth(bob))).status).toBe(404);
    const before = await prisma.print.count();
    const file = await request(app)
      .get(`/api/t/${encodeURIComponent(alice)}${exportPath}`)
      .buffer(true)
      .parse(readBinary);
    expect(file.status).toBe(200);
    expect(await prisma.print.count()).toBe(before);
    const pkg = await readBambuPackage(file.body);
    expect(pkg.plates.map(({ id, name, instances }) => [id, name, instances.length])).toEqual([
      ["1", "Plate 1", 1],
      ["2", "Lids", 1],
    ]);
    expect(pkg.modelSettingsXml?.match(/key="thumbnail_file" value="[^"]+"/g)).toEqual([
      'key="thumbnail_file" value="Metadata/plate_1.png"',
      'key="thumbnail_file" value="Metadata/plate_2.png"',
    ]);
    expect(pkg.zip.file("Metadata/plate_3.png")).toBeNull();
    expect(await pkg.zip.file("_rels/.rels")!.async("string")).toContain('Target="/Metadata/plate_1.png"');
    const redThumb = await sharp(await pkg.zip.file("Metadata/plate_1.png")!.async("nodebuffer")).stats();
    const blueThumb = await sharp(await pkg.zip.file("Metadata/plate_2.png")!.async("nodebuffer")).stats();
    expect(redThumb.channels[0].max).toBeGreaterThan(0);
    expect(redThumb.channels[2].max).toBe(0);
    expect(blueThumb.channels[0].max).toBe(0);
    expect(blueThumb.channels[2].max).toBeGreaterThan(0);
    expect(pkg.config).toMatchObject({
      printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
      filament_colour: ["#FF0000", "#0000FF"],
    });
    const models = await readBambuModels(pkg);
    expect(models["3d/3dmodel.model"].buildItems).toHaveLength(2);
    expect(Object.values(pkg.modelSettings).map((obj) => obj.extruder)).toEqual([1, 2]);

    const prusa = `/api/studio/designs/${design.id}/export/3mf/prusaslicer/-/-`;
    expect((await request(app).get(`${prusa}/-/Two.3mf`).set(auth(alice))).status).toBe(400);
    const single = await request(app).get(`${prusa}/${plate}/Lids.3mf`).set(auth(alice)).buffer(true).parse(readBinary);
    expect(single.status).toBe(200);
    const zip = await JSZip.loadAsync(single.body);
    expect(await zip.file("Metadata/thumbnail.png")!.async("nodebuffer")).toEqual(
      await pkg.zip.file("Metadata/plate_2.png")!.async("nodebuffer"),
    );
    const mesh = await zip.file("3D/3dmodel.model")!.async("string");
    expect(mesh).toMatch(/#0000ff/i);
    expect(mesh).not.toMatch(/#ff0000/i);
  });

  it("exports a plate as STL and packages each populated plate into an STL ZIP", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Test STL" });
    const base = `/api/studio/designs/${design.id}/export`;
    const download = (format: string, plate = "-", token = alice) =>
      request(app).get(`${base}/${format}/-/-/-/${plate}/Test`).set(auth(token)).buffer(true).parse(readBinary);
    const box = { width: 12, depth: 12, height: 5 };
    expect((await command(alice, design.id, "rename_plate", { plate_id: "plate-1", name: "Tray/A" })).status).toBe(200);
    expect((await command(alice, design.id, "add_box", { ...box, color: "#ff0000" })).status).toBe(200);
    const one = await download("stl-zip");
    expect(one.status).toBe(200);
    expect(one.headers["content-type"]).toBe("application/zip");
    expect(Object.keys((await JSZip.loadAsync(one.body)).files)).toEqual(["1 - Tray_A.stl"]);

    const spare = (await command(alice, design.id, "create_plate", { name: "Spare" })).body.created[0];
    const second = (await command(alice, design.id, "create_plate", { name: "Tray/A" })).body.created[0];
    expect((await command(alice, design.id, "add_box", { ...box, position: [20, 0, 0] })).status).toBe(200);
    expect((await command(alice, design.id, "add_box", { ...box, plate_id: second })).status).toBe(200);
    const hidden = (await command(alice, design.id, "add_box", { ...box, plate_id: second })).body.created[0];
    expect((await command(alice, design.id, "set_visibility", { feature_id: hidden, visible: false })).status).toBe(
      200,
    );

    const first = await download("stl", "plate-1");
    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toBe("model/stl");
    expect(first.headers["content-disposition"]).toContain("Test STL - Tray_A.stl");
    expect(first.body.readUInt32LE(80)).toBe(24);
    expect((await download("stl", spare)).status).toBe(400);
    expect((await download("stl", "plate-999")).status).toBe(400);
    expect((await download("stl-zip", "-", bob)).status).toBe(404);

    const zipped = await download("stl-zip");
    expect(zipped.status).toBe(200);
    expect(zipped.headers["content-disposition"]).toContain("Test STL.zip");
    const archive = await JSZip.loadAsync(zipped.body);
    expect(Object.keys(archive.files)).toEqual(["1 - Tray_A.stl", "3 - Tray_A.stl"]);
    expect(await archive.file("1 - Tray_A.stl")!.async("nodebuffer")).toEqual(first.body);
    expect((await archive.file("3 - Tray_A.stl")!.async("nodebuffer")).readUInt32LE(80)).toBe(12);
  }, 60_000);

  it("saves and exports plates in their order, leaving hidden plates out", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Order" });
    const token = await mcpToken(alice);
    const tool = (name: string, args = {}) => callTool(token, `studio_${name}`, { design_id: design.id, ...args });
    const base = `/api/studio/designs/${design.id}/export`;
    const download = (format: string, plate = "-") =>
      request(app).get(`${base}/${format}/-/-/-/${plate}/Order`).set(auth(alice)).buffer(true).parse(readBinary);
    const box = { width: 12, depth: 12, height: 5 };
    expect((await tool("add_box", box)).isError).toBe(false);
    const lids = (await tool("create_plate", { name: "Lids" })).data.created[0];
    const tests = (await tool("create_plate", { name: "Tests" })).data.created[0];
    expect((await tool("add_box", { ...box, plate_id: lids })).isError).toBe(false);
    expect((await tool("add_box", { ...box, plate_id: tests })).isError).toBe(false);
    expect((await tool("move_plate", { plate_id: tests, position: 1 })).isError).toBe(false);
    expect((await tool("set_plate_visibility", { plate_id: lids, visible: false })).isError).toBe(false);
    expect((await tool("get_design")).data.plates).toEqual([
      { id: tests, name: "Tests", feature_ids: ["box-3"] },
      { id: "plate-1", name: "Plate 1", feature_ids: ["box-1"] },
      { id: lids, name: "Lids", hidden: true, feature_ids: ["box-2"] },
    ]);

    const project = await download("3mf");
    expect(project.status).toBe(200);
    expect((await readBambuPackage(project.body)).plates.map(({ name }) => name)).toEqual(["Tests", "Plate 1"]);
    const zipped = await download("stl-zip");
    expect(Object.keys((await JSZip.loadAsync(zipped.body)).files)).toEqual(["1 - Tests.stl", "2 - Plate 1.stl"]);
    // A hidden plate still exports when it's the one asked for.
    expect((await download("stl", lids)).status).toBe(200);

    const saved = await request(app).post(`/api/studio/designs/${design.id}/save-to-library`).set(auth(alice)).send({});
    expect(saved.status).toBe(201);
    const file = await prisma.plate.findFirstOrThrow({ where: { printId: saved.body.model.id } });
    const library = await readBambuPackage(fs.readFileSync(resolvePlateFilePath(file)!));
    expect(library.plates.map(({ name }) => name)).toEqual(["Tests", "Plate 1"]);
    // Pictured by the first shown plate unless another is chosen; the 3MF's thumbnail follows the choice.
    const thumbnailOf = async (bytes: Buffer) =>
      (await (await JSZip.loadAsync(bytes)).file("_rels/.rels")!.async("string")).match(
        /Target="(\/Metadata\/[^"]+)"/,
      )?.[1];
    expect(await thumbnailOf(fs.readFileSync(resolvePlateFilePath(file)!))).toBe("/Metadata/plate_1.png");
    const picturedBy = (await tool("save_to_library", { name: "By plate 1", picture_plate_id: "plate-1" })).data;
    const pictured = await prisma.plate.findFirstOrThrow({ where: { printId: picturedBy.model_id } });
    expect(await thumbnailOf(fs.readFileSync(resolvePlateFilePath(pictured)!))).toBe("/Metadata/plate_2.png");
    expect(await prisma.previewImage.count({ where: { printId: picturedBy.model_id, generated: false } })).toBe(1);
    const hiddenPicture = await request(app)
      .post(`/api/studio/designs/${design.id}/save-to-library`)
      .set(auth(alice))
      .send({ picture_plate_id: lids });
    expect(hiddenPicture.status).toBe(400);
    expect(hiddenPicture.body.code).toBe("studio_picture_plate_invalid");
    // The plate pictures the save dialog offers.
    const platePicture = await request(app)
      .get(`/api/studio/designs/${design.id}/plates/plate-1/picture?v=1`)
      .set(auth(alice))
      .buffer(true)
      .parse(readBinary);
    expect(platePicture.status).toBe(200);
    expect(platePicture.headers["content-type"]).toBe("image/png");
    expect((await sharp(platePicture.body).metadata()).width).toBe(256);
    expect(
      (await request(app).get(`/api/studio/designs/${design.id}/plates/plate-9/picture`).set(auth(alice))).status,
    ).toBe(404);
    expect(
      (await request(app).get(`/api/studio/designs/${design.id}/plates/plate-1/picture`).set(auth(bob))).status,
    ).toBe(404);

    // A hidden plate too heavy to check doesn't stop the check of the shown ones.
    const heavy = (await tool("add_sphere", { plate_id: lids, radius: 5, segments: 256 })).data.created[0];
    expect((await tool("linear_pattern", { feature_id: heavy, count: 70, spacing: 12 })).isError).toBe(false);
    expect((await tool("check_print")).data.bodies.map((body: { id: string }) => body.id)).toEqual(["box-1", "box-3"]);
    expect((await tool("set_plate_visibility", { plate_id: lids, visible: true })).isError).toBe(false);
    expect((await tool("check_print")).text).toMatch(/too heavy to check/);
    expect((await tool("set_plate_visibility", { plate_id: lids, visible: false })).isError).toBe(false);

    for (const plate_id of [tests, "plate-1"]) await tool("set_plate_visibility", { plate_id, visible: false });
    const nothing = await request(app)
      .post(`/api/studio/designs/${design.id}/save-to-library`)
      .set(auth(alice))
      .send({});
    expect(nothing.status).toBe(400);
    expect(nothing.body.code).toBe("studio_save_empty");
  }, 60_000);

  it("moves plates between profiles and saves or downloads only populated, visible profiles", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Variants" });
    const base = `/api/studio/designs/${design.id}`;
    const run = async (name: string, args: Record<string, unknown>) => {
      const result = await command(alice, design.id, name, args);
      expect(result.status).toBe(200);
      return result.body;
    };
    const download = (format = "3mf", plate = "-", target = "") =>
      request(app)
        .get(`${base}/export/${format}/-/-/-/${plate}${target}/Variants`)
        .set(auth(alice))
        .buffer(true)
        .parse(readBinary);
    const save = (body = {}) => request(app).post(`${base}/save-to-library`).set(auth(alice)).send(body);
    const box = { width: 10, depth: 12, height: 2 };

    await run("add_box", box);
    await run("set_print_profile", { profile: { settings: { wall_loops: 2 } } });
    await run("rename_profile", { profile_id: "profile-1", name: "Draft" });
    const fine = (await run("create_profile", { name: "Fine" })).created[0];
    const hidden = (await run("create_profile", { name: "Hidden" })).created[0];
    await run("create_profile", { name: "Empty" });
    const finePlate = (await run("create_plate", { profile_id: fine, name: "Details" })).created[0];
    const movedPlate = (await run("create_plate", { name: "Moved" })).created[0];
    const hiddenPlate = (await run("create_plate", { profile_id: hidden, name: "Private plate" })).created[0];
    await run("add_box", { ...box, plate_id: finePlate });
    const movedBody = (await run("add_box", { ...box, plate_id: movedPlate, color: "#ff0000" })).created[0];
    await run("add_box", { ...box, plate_id: hiddenPlate, color: "#00ff00" });
    await run("move_plate", { plate_id: movedPlate, profile_id: fine, position: 1 });
    await run("move_profile", { profile_id: fine, position: 1 });
    await run("set_print_profile", { profile_id: fine, profile: { settings: { wall_loops: 6 } } });
    await run("set_print_setup", {
      profile_id: fine,
      setup: { printer: "small-bed", nozzle: "0.4", bed: [8, 8, 100], minWall: 0.8 },
    });
    await run("set_filament_slots", { profile_id: fine, slots: [{ color: "#ff0000", slot: 1, material: "PETG" }] });
    await run("set_profile_visibility", { profile_id: hidden, visible: false });

    const token = await mcpToken(alice);
    const read = (await callTool(token, "studio_get_design", { design_id: design.id })).data;
    expect(read.profiles.map((profile: { name: string }) => profile.name)).toEqual([
      "Fine",
      "Draft",
      "Hidden",
      "Empty",
    ]);
    expect(read.plates[0]).toMatchObject({ id: movedPlate, profile_id: fine, feature_ids: [movedBody] });
    expect(read.profiles[2]).toMatchObject({ id: hidden, hidden: true });
    const checked = (await callTool(token, "studio_check_print", { design_id: design.id })).data;
    expect(checked.bodies).toMatchObject([
      { plate_id: finePlate, fitsBed: false },
      { plate_id: movedPlate, fitsBed: false },
      { plate_id: "plate-1", fitsBed: true },
    ]);

    const downloaded = await download("auto");
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers["content-type"]).toBe("application/zip");
    const archive = await JSZip.loadAsync(downloaded.body);
    expect(Object.keys(archive.files)).toEqual(["1 - Fine.3mf", "2 - Draft.3mf"]);
    const readProfile = async (file: Buffer) => {
      const project = await readBambuPackage(file);
      const config = JSON.parse(await project.zip.file("Metadata/project_settings.config")!.async("string"));
      return { plates: project.plates.map(({ name }) => name), config };
    };
    expect(await readProfile(await archive.file("1 - Fine.3mf")!.async("nodebuffer"))).toMatchObject({
      plates: ["Moved", "Details"],
      config: { wall_loops: "6", filament_type: ["PETG", "PLA"] },
    });
    expect(await readProfile(await archive.file("2 - Draft.3mf")!.async("nodebuffer"))).toMatchObject({
      plates: ["Plate 1"],
      config: { wall_loops: "2" },
    });
    expect((await download("stl", hiddenPlate)).status).toBe(400);
    expect((await download("3mf", "-", `/${fine}`)).headers["content-type"]).toBe("model/3mf");

    const saved = await save();
    expect(saved.status).toBe(201);
    const printId = saved.body.model.id;
    const files = () => prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
    const plates = await files();
    expect(plates.map(({ filename }) => filename)).toEqual(["Fine.3mf", "Draft.3mf"]);
    expect(plates.map(({ profile }) => profile)).toMatchObject([
      { studio: { title: "Fine" } },
      { studio: { title: "Draft" } },
    ]);
    expect(await readProfile(fs.readFileSync(resolvePlateFilePath(plates[0])!))).toMatchObject({
      plates: ["Moved", "Details"],
      config: { wall_loops: "6" },
    });

    expect((await save({ model_id: printId })).status).toBe(201);
    expect(await files()).toHaveLength(4);
    await run("set_profile_visibility", { profile_id: fine, visible: false });
    expect((await download("auto")).headers["content-type"]).toBe("model/3mf");
    expect((await save({ picture_plate_id: finePlate })).body.code).toBe("studio_picture_plate_invalid");

    await run("move_profile", { profile_id: hidden, position: 1 });
    const view = (plate_id?: string) =>
      callTool(token, "studio_view_design", { design_id: design.id, plate_id, size: 128 });
    const image = (result: Awaited<ReturnType<typeof view>>) => result.content.find((entry) => entry.type === "image");
    const shown = image(await view("plate-1"));
    expect(shown).toBeDefined();
    expect(image(await view())).toEqual(shown);
    const hiddenImage = image(await view(hiddenPlate));
    expect(hiddenImage).toBeDefined();
    expect(hiddenImage).not.toEqual(shown);
  }, 60_000);

  it("ranks MCP print problems across profiles by severity and weight", async () => {
    const token = await mcpToken(alice);
    const { data: design } = await callTool(token, "studio_create_design");
    const tool = (name: string, args: Record<string, unknown> = {}) =>
      callTool(token, `studio_${name}`, { design_id: design.design_id, ...args });
    const box = { width: 4, depth: 4, height: 4 };
    const low = (await tool("add_box", { ...box, position: [0, 0, 2] })).data.created[0];
    const profile = (await tool("create_profile", { name: "Second profile" })).data.created[0];
    const plate = (await tool("create_plate", { profile_id: profile, name: "Second plate" })).data.created[0];
    const wide = (await tool("add_box", { ...box, width: 30, plate_id: plate })).data.created[0];
    const high = (await tool("add_box", { ...box, position: [0, 6, 5], plate_id: plate })).data.created[0];
    const bed = [24, 24, 100];

    const expected = [
      expect.stringContaining(`${wide} doesn't fit`),
      expect.stringContaining(`${high} is floating 5 mm`),
      expect.stringContaining(`${low} is floating 2 mm`),
    ];
    expect((await tool("check_print", { bed })).data.problems).toEqual(expected);
    expect((await tool("check_print", { bed, profile_id: profile })).data.problems).toEqual(expected.slice(0, 2));
  });

  it("saves a design to the library: its 3MF, its picture, and what was asked as its description", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Tag" });
    const empty = await request(app).post(`/api/studio/designs/${design.id}/save-to-library`).set(auth(alice)).send({});
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe("studio_save_empty");

    await command(alice, design.id, "add_box", { width: 30, depth: 20, height: 4 });
    await prisma.studioMessage.createMany({
      data: [
        { designId: design.id, role: "user", text: "Make a tag" },
        { designId: design.id, role: "assistant", text: "Made it." },
        { designId: design.id, role: "user", text: "Make it 4 mm thick" },
      ],
    });
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#336699" } })
      .png()
      .toBuffer();
    const picture = await request(app)
      .post(`/api/studio/designs/${design.id}/pictures`)
      .set(auth(alice))
      .set("Content-Type", "image/png")
      .send(png);
    expect(
      (await request(app).post(`/api/studio/designs/${design.id}/save-to-library`).set(auth(bob)).send({})).status,
    ).toBe(404);
    const saved = await request(app)
      .post(`/api/studio/designs/${design.id}/save-to-library`)
      .set(auth(alice))
      .send({ picture_id: picture.body.id });
    expect(saved.status).toBe(201);
    const model = saved.body.model;
    expect(model.title).toBe("Tag");
    expect(model.notes).toBe("- Make a tag\n- Make it 4 mm thick");
    expect(model.plates.map((plate: { filename: string }) => plate.filename)).toEqual(["Tag.3mf"]);
    expect(model.preview_images).toHaveLength(1);
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: model.id } });
    const project = await readBambuPackage(fs.readFileSync(resolvePlateFilePath(plate)!));
    expect(project.plates).toHaveLength(1);
    expect(project.zip.file("Metadata/plate_1.png")).not.toBeNull();
    const download = await request(app)
      .get(`/api/studio/designs/${design.id}/export/auto/-/-/-/-/Tag.stl`)
      .set(auth(alice))
      .buffer(true)
      .parse(readBinary);
    expect(download.status).toBe(200);
    expect(download.headers["content-disposition"]).toContain("Tag.stl");
    expect(download.body.readUInt32LE(80)).toBe(12);

    // An assistant saves it too, and the server pictures it.
    const token = await mcpToken(alice);
    const viaMcp = await callTool(token, "studio_save_to_library", { design_id: design.id, name: "Tag again" });
    expect(viaMcp.data).toMatchObject({ name: "Tag again", model_id: expect.any(String) });
    const again = await prisma.print.findUnique({
      where: { id: viaMcp.data.model_id },
      include: { previewImages: true },
    });
    expect(again?.previewImages).toHaveLength(1);
  });

  it("keeps a print profile with the design, writes it into the 3MF and shows it as the model's print profile", async () => {
    const token = await mcpToken(alice);
    const designFor = async (name: string) => {
      const created = await request(app).post("/api/studio/designs").set(auth(alice)).send({ name });
      await command(alice, created.body.id, "add_box", { width: 30, depth: 20, height: 4 });
      return created.body.id as string;
    };
    const hook = await designFor("Hose hook");

    // A preset, one setting changed on it, and what it's for.
    const set = await command(alice, hook, "set_print_profile", {
      profile: {
        preset: "outdoor",
        settings: { wall_loops: 6 },
        slicer: "orcaslicer",
        reason: "It hangs in the garden.",
      },
    });
    expect(set.status).toBe(200);
    expect(set.body.design.document.print_profile).toMatchObject({
      preset: "outdoor",
      material: "ASA",
      slicer: "orcaslicer",
      by: "person",
      settings: { wall_loops: 6, sparse_infill_density: 25, brim_width: 5 },
    });
    expect(
      (await command(alice, hook, "set_print_profile", { profile: { settings: { wall_loops: 99 } } })).status,
    ).toBe(400);
    // An assistant's change says so, and the design tells it what to warn about.
    await callTool(token, "studio_set_print_profile", {
      design_id: hook,
      profile: { settings: { seam_position: "back", layer_height: null, outer_wall_speed: 150 } },
    });
    const read = await callTool(token, "studio_get_design", { design_id: hook });
    expect(read.data.print_profile).toMatchObject({ by: "mcp", settings: { seam_position: "back" } });
    expect(read.data.print_profile.settings.layer_height).toBeUndefined();
    expect(read.data.profile_checks).toEqual([]);

    // Saved as a new model, its 3MF carries the settings and its plate is a print profile.
    const saved = await request(app).post(`/api/studio/designs/${hook}/save-to-library`).set(auth(alice)).send({});
    expect(saved.status).toBe(201);
    const modelId = saved.body.model.id as string;
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: modelId } });
    expect(plate.sourceInstanceId).toMatch(/^studio-[0-9a-f]{16}$/);
    expect(plate.profile).toMatchObject({
      studio: { title: "Outdoor ASA", description: "It hangs in the garden.", creator: "Studio alice", designId: hook },
    });
    const zip = await JSZip.loadAsync(fs.readFileSync(resolvePlateFilePath(plate)!));
    const config = JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string"));
    expect(config).toMatchObject({
      wall_loops: "6",
      sparse_infill_density: "25%",
      brim_type: "outer_only",
      brim_width: "5",
      seam_position: "back",
      // Bambu Studio keeps speeds per nozzle, as a list.
      outer_wall_speed: ["150"],
    });
    expect(config.layer_height).toBeUndefined();
    expect(String(config.different_settings_to_system[0]).split(";").toSorted()).toEqual([
      "bottom_shell_layers",
      "brim_type",
      "brim_width",
      "outer_wall_speed",
      "seam_position",
      "sparse_infill_density",
      "sparse_infill_pattern",
      "top_shell_layers",
      "wall_loops",
    ]);

    // The model page reads it like an imported profile, from its 3MF, with Studio's name for it.
    const profilesOf = async (id: string) => {
      await request(app).post(`/api/print/${id}/profiles/fill`).set(auth(alice));
      for (let i = 0; i < 50; i++) {
        const res = await request(app).get(`/api/print/${id}/profiles`).set(auth(alice));
        if (!res.body.pending && !res.body.filling) return res.body.profiles as Record<string, Record<string, unknown>>;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("The profiles were never read");
    };
    expect((await profilesOf(modelId))[plate.id]).toMatchObject({
      title: "Outdoor ASA",
      description: "It hangs in the garden.",
      creator: "Studio alice",
      walls: 6,
      infill: "25%",
    });

    // Another design goes onto the same model as a second profile; one without a profile can't, nor onto Bob's model.
    const second = await designFor("Hose hook, strong");
    await command(alice, second, "set_print_profile", { profile: { preset: "strong", name: "Heavy hose" } });
    const added = await callTool(token, "studio_save_to_library", { design_id: second, model_id: modelId });
    expect(added.data).toMatchObject({ model_id: modelId });
    const plates = await prisma.plate.findMany({ where: { printId: modelId }, orderBy: { position: "asc" } });
    expect(plates).toHaveLength(2);
    expect(plates[1].sourceInstanceId).toMatch(/^studio-/);
    expect(plates[1].filename).toBe("Heavy hose.3mf");
    expect((await profilesOf(modelId))[plates[1].id]).toMatchObject({ title: "Heavy hose", walls: 5 });

    const bare = await designFor("Bare");
    const refused = await request(app)
      .post(`/api/studio/designs/${bare}/save-to-library`)
      .set(auth(alice))
      .send({ model_id: modelId });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("studio_profile_required");
    const bobsModel = await request(app).post("/api/studio/designs").set(auth(bob)).send({ name: "Bob's" });
    await command(bob, bobsModel.body.id, "add_box", { width: 10, depth: 10, height: 10 });
    const bobs = await request(app)
      .post(`/api/studio/designs/${bobsModel.body.id}/save-to-library`)
      .set(auth(bob))
      .send({});
    expect(
      (
        await request(app)
          .post(`/api/studio/designs/${second}/save-to-library`)
          .set(auth(alice))
          .send({ model_id: bobs.body.model.id })
      ).status,
    ).toBe(404);

    // Made for a printer: the 3MF names the slicer's presets for it, and keeps the profile's changes over them.
    await command(alice, second, "set_print_profile", {
      profile: { slicer: "orcaslicer", printer: { id: "bambulab-p1s", nozzle: "0.4" } },
    });
    const forPrinter = await request(app)
      .post(`/api/studio/designs/${second}/save-to-library`)
      .set(auth(alice))
      .send({});
    const printerPlate = await prisma.plate.findFirstOrThrow({ where: { printId: forPrinter.body.model.id } });
    const printerZip = await JSZip.loadAsync(fs.readFileSync(resolvePlateFilePath(printerPlate)!));
    const printerConfig = JSON.parse(await printerZip.file("Metadata/project_settings.config")!.async("string"));
    expect(printerConfig.printer_settings_id).toMatch(/P1S/);
    expect(printerConfig.print_settings_id).toMatch(/0\.20mm/);
    expect(printerConfig).toMatchObject({ wall_loops: "5", sparse_infill_density: "35%" });
    expect(String(printerConfig.different_settings_to_system[0]).split(";")).toContain("wall_loops");
    expect((await profilesOf(forPrinter.body.model.id))[printerPlate.id]).toMatchObject({
      title: "Heavy hose",
      printer: expect.stringMatching(/P1S/),
      walls: 5,
    });

    // Cleared, the next save has no profile.
    await command(alice, hook, "set_print_profile", { profile: null });
    const plain = await request(app).post(`/api/studio/designs/${hook}/save-to-library`).set(auth(alice)).send({});
    const plainPlate = await prisma.plate.findFirstOrThrow({ where: { printId: plain.body.model.id } });
    expect(plainPlate.sourceInstanceId).toBeNull();
  });

  it("keeps each person's Studio settings: where the assistant shows, and the units new designs start in", async () => {
    const settings = (session: string) => request(app).get("/api/studio/settings").set(auth(session));
    const grid = { show: true, spacing: "adaptive", density: "normal", major: 10, subdivisions: 10, snap: true };
    expect((await settings(bob)).body).toEqual({ prompt_layout: "bar", units: "mm", grid });
    const set = await request(app).patch("/api/studio/settings").set(auth(bob)).send({ prompt_layout: "panel" });
    expect(set.body).toMatchObject({ prompt_layout: "panel", units: "mm" });
    await request(app).patch("/api/studio/settings").set(auth(bob)).send({ units: "in" });
    expect((await settings(bob)).body).toMatchObject({ prompt_layout: "panel", units: "in" });
    expect((await settings(alice)).body).toEqual({ prompt_layout: "bar", units: "mm", grid });
    // The grid's settings change one by one, each keeping the rest.
    await request(app)
      .patch("/api/studio/settings")
      .set(auth(bob))
      .send({ grid: { spacing: "fixed", major: 25.4 } });
    await request(app)
      .patch("/api/studio/settings")
      .set(auth(bob))
      .send({ grid: { snap: false } });
    expect((await settings(bob)).body.grid).toEqual({ ...grid, spacing: "fixed", major: 25.4, snap: false });
    expect(
      (
        await request(app)
          .patch("/api/studio/settings")
          .set(auth(bob))
          .send({ grid: { subdivisions: 0 } })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch("/api/studio/settings")
          .set(auth(bob))
          .send({ grid: { density: "dense" } })
      ).status,
    ).toBe(400);
    expect((await request(app).patch("/api/studio/settings").set(auth(bob)).send({ units: "ft" })).status).toBe(400);
    expect((await request(app).patch("/api/studio/settings").set(auth(bob)).send({ layout: "panel" })).status).toBe(
      400,
    );

    // A new design starts in them; an assistant can say otherwise, and anyone can change a design's own.
    const { body: inches } = await request(app).post("/api/studio/designs").set(auth(bob)).send({});
    expect(inches.document.units).toBe("in");
    const token = await mcpToken(bob);
    const metric = await callTool(token, "studio_create_design", { units: "cm" });
    const read = await callTool(token, "studio_get_design", { design_id: metric.data.design_id });
    expect(read.data).toMatchObject({ units: "mm", display_units: "cm", parameters: [] });
    const switched = await command(bob, inches.id, "set_units", { units: "mm" });
    expect(switched.body.design.document.units).toBe("mm");
    expect((await command(bob, inches.id, "undo")).body.design.document.units).toBe("in");

    // A formula typed in an inch design keeps its inches, and get_design lists parameters with their units.
    await command(bob, inches.id, "add_box", { width: 10, depth: 10, height: 10 });
    await command(bob, inches.id, "set_parameter", { name: "side", value: 1, unit: "in" });
    const followed = await command(bob, inches.id, "set_expression", {
      feature_id: "box-1",
      field: "width",
      expression: "side + 0.5",
    });
    expect(followed.body.summary).toBe("box-1's width follows side + 0.5 in: it's 38.1");
    const state = await callTool(token, "studio_get_design", { design_id: inches.id });
    expect(state.data.parameters).toEqual([{ name: "side", value: 1, unit: "in" }]);
    await request(app).patch("/api/studio/settings").set(auth(bob)).send({ prompt_layout: "bar", units: "mm", grid });
  });

  it("applies commands sent at once one after another, so none is lost", async () => {
    const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
    await Promise.all(Array.from({ length: 6 }, () => command(alice, design.id, "add_sphere", { radius: 2 })));
    const { body } = await request(app).get(`/api/studio/designs/${design.id}`).set(auth(alice));
    expect(body.document.features).toHaveLength(6);
    expect(body.version).toBe(6);
  });

  it("places, repeats and checks bodies for an assistant, measuring them on the server", async () => {
    const token = await mcpToken(alice);
    const id = (await callTool(token, "studio_create_design", { name: "Stand" })).data.design_id as string;
    await callTool(token, "studio_add_box", { design_id: id, width: 40, depth: 30, height: 10 });
    await callTool(token, "studio_add_cylinder", { design_id: id, radius: 4, height: 6, position: [-50, 20, 7] });

    // On top of the box and centred on it: touching, not overlapping, and floating once it's printed alone.
    const aligned = await callTool(token, "studio_align", {
      design_id: id,
      feature_id: "cylinder-2",
      to_id: "box-1",
      x: "center",
      y: "center",
      z: "after",
    });
    expect(aligned.data.problems).toEqual([]);
    const between = await callTool(token, "studio_measure", { design_id: id, a_id: "cylinder-2", b_id: "box-1" });
    expect(between.data).toMatchObject({ gap_mm: 0, overlap_mm3: 0, touching: true });
    expect(between.data["cylinder-2"].min).toEqual([-4, -4, 10]);
    const floating = await callTool(token, "studio_check_print", { design_id: id });
    expect(floating.data).toMatchObject({
      ready: false,
      problems: [expect.stringMatching(/cylinder-2 is floating 10 mm/)],
    });

    await callTool(token, "studio_boolean", {
      design_id: id,
      operation: "union",
      target_id: "box-1",
      tool_ids: ["cylinder-2"],
    });
    const joined = await callTool(token, "studio_check_print", { design_id: id, bed: [180, 180, 180] });
    expect(joined.data).toMatchObject({ ready: true, problems: [] });
    expect(joined.data.bodies[0]).toMatchObject({ id: "boolean-3", fitsBed: true, pieces: 1 });

    // Four in a row is one body, 3 × 50 mm wider: too wide now for a 180 mm bed, and in four pieces 10 mm apart.
    await callTool(token, "studio_linear_pattern", { design_id: id, feature_id: "boolean-3", count: 4, spacing: 50 });
    const row = await callTool(token, "studio_check_print", { design_id: id, bed: [180, 180, 180] });
    expect(row.data.bodies[0].size[0]).toBeCloseTo(190);
    expect(row.data.problems).toEqual([
      expect.stringMatching(/pattern-4 doesn't fit the 180 × 180 × 180 mm bed/),
      expect.stringMatching(/pattern-4 is in 4 loose pieces/),
    ]);

    // Laid flat on a tilted face, over REST as the page runs it: the server measures where it comes to rest.
    const { body: tilted } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
    await command(alice, tilted.id, "add_box", {
      width: 20,
      depth: 10,
      height: 6,
      rotation: [0, 30, 0],
      position: [5, 0, 8],
    });
    const inspected = await callTool(token, "studio_inspect_body", { design_id: tilted.id, feature_id: "box-1" });
    const face = inspected.data.faces.find(
      (each: { normal: number[] }) => each.normal[2] < -0.5 && Math.abs(each.normal[1]) < 0.01,
    );
    const flat = await command(alice, tilted.id, "lay_flat", {
      feature_id: "box-1",
      face: { point: face.point, normal: face.normal },
    });
    expect(flat.status).toBe(200);
    const laid = await callTool(token, "studio_get_design", { design_id: tilted.id });
    const size = laid.data.bodies[0].size as number[];
    [20, 10, 6].forEach((side, axis) => expect(size[axis]).toBeCloseTo(side, 2));
    expect((await callTool(token, "studio_check_print", { design_id: tilted.id })).data.ready).toBe(true);

    // A tapped hole keeps its ISO pitch with it.
    await command(alice, tilted.id, "hole", {
      feature_id: "box-1",
      point: [5, 0, 6],
      normal: [0, 0, 1],
      diameter: 5,
      thread: {},
    });
    const tapped = await request(app).get(`/api/studio/designs/${tilted.id}`).set(auth(alice));
    expect(tapped.body.document.features.at(-1)).toMatchObject({ type: "hole", thread: { pitch: 0.8 } });
  });

  it("offers every command as an MCP tool, off until the user turns Studio on", async () => {
    for (const each of STUDIO_COMMAND_LIST) expect(STUDIO_TOOLS).toContain(`studio_${each.name}`);
    expect(DEFAULT_MCP_TOOL_NAMES.some((name) => name.startsWith("studio_"))).toBe(false);

    const res = await request(app)
      .post("/api/profile/api-token")
      .set(auth(alice))
      .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, ...STUDIO_TOOLS] });
    const token = res.body.token as string;
    const listed = await request(app)
      .post("/api/mcp")
      .set(auth(token))
      .set("Accept", "application/json, text/event-stream")
      .send({ jsonrpc: "2.0", id: nextRpc++, method: "tools/list", params: {} });
    const tools = listed.body.result.tools as { name: string; annotations?: { destructiveHint?: boolean } }[];
    for (const name of [
      "update_split_connector",
      "apply_fit_clearance",
      "set_print_setup",
      "lock_plate_positions",
      "arrange_plate",
      "rename_plate",
      "move_to_plate",
      "set_body_color",
      "set_filament_slots",
    ]) {
      expect(tools.find((tool) => tool.name === `studio_${name}`)?.annotations).toMatchObject({
        destructiveHint: true,
      });
    }
    for (const name of ["create_plate", "make_fit_test"]) {
      expect(tools.find((tool) => tool.name === `studio_${name}`)?.annotations).toMatchObject({
        destructiveHint: false,
      });
    }

    const created = await callTool(token, "studio_create_design", { name: "From an assistant" });
    const id = created.data.design_id as string;
    expect(
      (await callTool(token, "studio_add_box", { design_id: id, width: 20, depth: 20, height: 10 })).data,
    ).toMatchObject({
      done: expect.stringContaining("box-1"),
      created: ["box-1"],
    });
    await callTool(token, "studio_add_cylinder", { design_id: id, radius: 5, height: 30, position: [0, 0, -5] });
    await callTool(token, "studio_boolean", {
      design_id: id,
      operation: "subtract",
      target_id: "box-1",
      tool_ids: ["cylinder-2"],
    });
    const refused = await callTool(token, "studio_delete_feature", { design_id: id, feature_id: "box-1" });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/part of boolean-3/) });

    const read = await callTool(token, "studio_get_design", { design_id: id });
    expect(read.data).toMatchObject({ units: "mm", up: "+Z", top_level: ["boolean-3"], problems: [] });
    expect(read.data.bodies[0].size).toEqual([20, 20, 10]);
    expect(read.data.bodies[0].volume_mm3).toBeLessThan(4000);
    expect(read.data.recent_changes[0]).toMatchObject({ by: "mcp", summary: expect.stringContaining("boolean-3") });

    const view = await callTool(token, "studio_view_design", { design_id: id, views: ["iso", "top"], size: 128 });
    expect(view.isError).toBe(false);
    expect(view.content.filter((part) => part.type === "image")).toHaveLength(2);
    const emptyPlate = await callTool(token, "studio_view_design", { design_id: id, plate_id: "" });
    expect(emptyPlate).toMatchObject({ isError: true, text: expect.stringMatching(/plate doesn't belong/) });

    // The page sees what the assistant did.
    const page = await request(app).get(`/api/studio/designs/${id}`).set(auth(alice));
    expect(page.body.document.features.map((f: { id: string }) => f.id)).toEqual(["box-1", "cylinder-2", "boolean-3"]);
  });

  it("lets an assistant read the guide, name edges from inspect_body, and round, drill and split with them", async () => {
    const res = await request(app)
      .post("/api/profile/api-token")
      .set(auth(alice))
      .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, ...STUDIO_TOOLS] });
    const token = res.body.token as string;
    expect((await callTool(token, "studio_guide")).data.guide).toMatch(/Naming faces and edges/);

    const id = (await callTool(token, "studio_create_design", {})).data.design_id as string;
    await callTool(token, "studio_add_box", { design_id: id, width: 40, depth: 30, height: 12 });
    const box = (await callTool(token, "studio_inspect_body", { design_id: id, feature_id: "box-1" })).data;
    expect(box.faces).toHaveLength(6);
    expect(box.edges).toHaveLength(12);
    const vertical = box.edges.filter((edge: { a: number[]; b: number[] }) => edge.a[2] !== edge.b[2]);
    const rounded = await callTool(token, "studio_fillet", {
      design_id: id,
      feature_id: "box-1",
      edges: vertical.map(({ a, b }: { a: number[]; b: number[] }) => ({ a, b })),
      radius: 4,
    });
    expect(rounded.data).toMatchObject({ created: ["fillet-2"], problems: [] });

    const drilled = await callTool(token, "studio_hole", {
      design_id: id,
      feature_id: "fillet-2",
      point: [0, 0, 12],
      normal: [0, 0, 1],
      diameter: 5,
      counterbore: { diameter: 10, depth: 4 },
    });
    expect(drilled.data).toMatchObject({ created: ["hole-3"], problems: [] });
    const read = await callTool(token, "studio_get_design", { design_id: id });
    const volume = read.data.bodies[0].volume_mm3 as number;
    const corners = 4 * (16 - 4 * Math.PI) * 12;
    const hole = Math.PI * 6.25 * 12 + Math.PI * (25 - 6.25) * 4;
    expect(Math.abs(volume - (40 * 30 * 12 - corners - hole)) / volume).toBeLessThan(0.01);

    // Too big a radius isn't refused outright: the reply says what's wrong, and undo takes it back.
    const tooBig = await callTool(token, "studio_update_feature", {
      design_id: id,
      feature_id: "fillet-2",
      radius: 20,
    });
    expect(tooBig.data.problems[0].message).toMatch(/too big/);
    await callTool(token, "studio_undo", { design_id: id });

    const split = await callTool(token, "studio_split", {
      design_id: id,
      feature_id: "hole-3",
      plane: { point: [0, 0, 6], normal: [0, 0, 1] },
    });
    expect(split.data).toMatchObject({ created: ["split-4", "split-5"], problems: [] });
  });

  describe("importing library models", () => {
    /** An ASCII STL of a w x d x h box from the origin, Z up; `open` leaves its top off. */
    function boxStl(w: number, d: number, h: number, open = false): string {
      return `solid box\n${boxFacets(w, d, h, open, [0, 0, 0])}\nendsolid box\n`;
    }

    /** A box's facets, from `at`. */
    function boxFacets(w: number, d: number, h: number, open: boolean, at: [number, number, number]): string {
      const v = (x: number, y: number, z: number) => `vertex ${at[0] + x * w} ${at[1] + y * d} ${at[2] + z * h}`;
      const quads: [number, number, number][][] = [
        [
          [0, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
          [1, 0, 0],
        ],
        [
          [0, 0, 1],
          [1, 0, 1],
          [1, 1, 1],
          [0, 1, 1],
        ],
        [
          [0, 0, 0],
          [1, 0, 0],
          [1, 0, 1],
          [0, 0, 1],
        ],
        [
          [0, 1, 0],
          [0, 1, 1],
          [1, 1, 1],
          [1, 1, 0],
        ],
        [
          [0, 0, 0],
          [0, 0, 1],
          [0, 1, 1],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
          [1, 1, 1],
          [1, 0, 1],
        ],
      ].filter((_, i) => !(open && i === 1)) as [number, number, number][][];
      return quads
        .flatMap(([a, b, c, e]) =>
          [
            [a, b, c],
            [a, c, e],
          ].map((tri) => `facet normal 0 0 0\nouter loop\n${tri.map((p) => v(...p)).join("\n")}\nendloop\nendfacet`),
        )
        .join("\n");
    }

    async function upload(session: string, filename: string, data: string | Buffer) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-studio-"));
      const file = path.join(dir, filename);
      fs.writeFileSync(file, data);
      const res = await request(app).post("/api/upload").set(auth(session)).attach("files", file);
      fs.rmSync(dir, { recursive: true, force: true });
      if (res.status !== 200) throw new Error(`upload: ${res.status} ${JSON.stringify(res.body)}`);
      return { modelId: res.body.prints[0].id as string, fileId: res.body.prints[0].plates[0].id as string };
    }

    it("cleans up a failed import only while the new design is untouched", async () => {
      const create = async () => (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const unused = await create();
      const edited = await create();
      const discard = (design: { id: string; version: number }, session = alice) =>
        request(app)
          .delete(`/api/studio/designs/${design.id}`)
          .set(auth(session))
          .send({ expected_version: design.version });
      expect((await discard(unused, bob)).status).toBe(404);
      expect((await discard(unused)).status).toBe(204);
      expect((await command(alice, edited.id, "add_box", { width: 10, depth: 10, height: 10 })).status).toBe(200);
      const refused = await discard(edited);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("studio_design_changed");
      const kept = await request(app).get(`/api/studio/designs/${edited.id}`).set(auth(alice));
      expect(kept.body.document.features).toMatchObject([{ id: "box-1" }]);
      expect((await command(alice, edited.id, "undo")).status).toBe(200);
      expect((await discard(edited)).status).toBe(409);

      const withConversation = await create();
      await prisma.studioMessage.create({ data: { designId: withConversation.id, role: "user", text: "A bracket" } });
      expect((await discard(withConversation)).status).toBe(409);
    });

    it("imports all model files as ordered profiles with their source plates and print settings", async () => {
      const project = async (plates: number[], walls: number, settingsEntry = "Metadata/project_settings.config") => {
        const zip = new JSZip();
        zip.file(
          "3D/3dmodel.model",
          `<model unit="millimeter"><resources><object id="1" type="model"><mesh>
            <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
            <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
          </mesh></object></resources><build>
            ${plates.map((id) => `<item objectid="1" plate_id="${id}"/>`).join("")}
          </build></model>`,
        );
        zip.file(settingsEntry, JSON.stringify({ wall_loops: String(walls), sparse_infill_density: "20%" }));
        return zip.generateAsync({ type: "nodebuffer" });
      };
      const uploadResult = await request(app)
        .post("/api/upload")
        .set(auth(alice))
        .field("mode", "multiplate")
        .attach("files", await project([1, 2], 3), "Brackets.3mf")
        .attach("files", Buffer.from(boxStl(10, 12, 5)), "Base.stl")
        .attach("files", await project([1], 6, "metadata/Project_Settings.config"), "Alternative.3mf")
        .attach("files", Buffer.from("assembly instructions"), "Readme.txt");
      expect(uploadResult.status).toBe(200);
      const model = uploadResult.body.prints[0];
      await prisma.plate.update({
        where: { id: model.plates[2].id },
        data: {
          sourceInstanceId: "studio-alternative",
          profile: { studio: { title: "Thick walls", designId: "source", description: null, creator: null } },
        },
      });
      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const args = { model_id: model.id, all_files: true };
      const opened = await command(alice, design.id, "import_model", args);
      expect(opened.status).toBe(200);
      expect(opened.body.design.document).toMatchObject({
        profiles: [
          { id: "profile-1", name: "Brackets" },
          { id: "profile-2", name: "Base" },
          { id: "profile-3", name: "Thick walls", print_profile: { settings: { wall_loops: 6 } } },
        ],
        print_profile: { settings: { wall_loops: 3, sparse_infill_density: 20 } },
        plates: [
          { id: "plate-1", source: { index: 1, model: { file_id: model.plates[0].id } } },
          { id: "plate-2", source: { index: 2, model: { file_id: model.plates[0].id } } },
          { id: "plate-3", profile_id: "profile-2" },
          { id: "plate-4", profile_id: "profile-3", source: { index: 1, model: { file_id: model.plates[2].id } } },
        ],
        features: [{ plate_id: "plate-3", name: "Base", source: { file_id: model.plates[1].id } }],
      });
      expect((await command(alice, design.id, "import_model", args)).status).toBe(400);
      const undone = await command(alice, design.id, "undo");
      expect(undone.body.design.document).toMatchObject({ features: [] });
      expect(undone.body.design.document.profiles).toBeUndefined();
      expect((await command(alice, design.id, "redo")).body.design.document).toEqual(opened.body.design.document);

      const loaded = await command(alice, design.id, "load_source_plate", { plate_id: "plate-4" });
      expect(loaded.status).toBe(200);
      expect(loaded.body.design.document.features[1]).toMatchObject({ plate_id: "plate-4", triangles: 1 });
      expect(loaded.body.design.document.plates[1].source).toBeDefined();
    }, 60_000);

    it("leaves the design untouched when a later file fails during an all-files import", async () => {
      const uploadResult = await request(app)
        .post("/api/upload")
        .set(auth(alice))
        .field("mode", "multiplate")
        .attach("files", Buffer.from(boxStl(10, 12, 5)), "Valid.stl")
        .attach("files", Buffer.from("invalid 3MF archive"), "Broken.3mf");
      expect(uploadResult.status).toBe(200);
      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const args = { model_id: uploadResult.body.prints[0].id, all_files: true };
      const imported = await command(alice, design.id, "import_model", args);
      expect(imported.status).toBe(422);
      const current = await request(app).get(`/api/studio/designs/${design.id}`).set(auth(alice));
      expect(current.body).toEqual(design);
      const stored = await prisma.studioDesign.findUniqueOrThrow({
        where: { id: design.id },
        select: { userId: true },
      });
      expect(await fsPromises.readdir(studioAssetDir(stored.userId, design.id))).toEqual([]);
    }, 60_000);

    it("leaves a sliced plate out of a library import, though its name ends in .3mf", async () => {
      const uploadResult = await request(app)
        .post("/api/upload")
        .set(auth(alice))
        .field("mode", "multiplate")
        .attach("files", Buffer.from(boxStl(10, 12, 5)), "Valid.stl")
        .attach("files", Buffer.from("not opened"), "Job.gcode.3mf");
      expect(uploadResult.status).toBe(200);
      const model = uploadResult.body.prints[0];
      const sliced = model.plates.find((plate: { filename: string }) => plate.filename === "Job.gcode.3mf");
      expect(sliced).toBeDefined();
      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const all = await command(alice, design.id, "import_model", { model_id: model.id, all_files: true });
      expect(all.status).toBe(200);
      expect(all.body.design.document.features.map((feature: { name: string }) => feature.name)).toEqual(["Valid"]);
      const other = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const one = await command(alice, other.id, "import_model", { model_id: model.id, file_id: sliced.id });
      expect([one.status, one.body.code]).toEqual([400, "studio_no_importable_file"]);
      // Nor is it listed for picking.
      const library = await request(app).get("/api/studio/library").set(auth(alice)).query({ q: "Valid" });
      const listed = library.body.models.find((each: { id: string }) => each.id === model.id);
      expect(listed.files.map((file: { name: string }) => file.name)).toEqual(["Valid.stl"]);
    }, 60_000);

    it("loads one 3MF build plate at a time from the design's own source snapshot", async () => {
      const zip = new JSZip();
      zip.file(
        "3D/3dmodel.model",
        `<model unit="millimeter"><resources><object id="1" type="model"><mesh>
          <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
          <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
        </mesh></object></resources>
          <build><item objectid="1" plate_id="1"/><item objectid="1" plate_id="2"/></build>
        </model>`,
      );
      const { modelId, fileId } = await upload(
        alice,
        "Lazy plates.3mf",
        await zip.generateAsync({ type: "nodebuffer" }),
      );
      const previewUrl = `/api/plate/${fileId}/preview.glb`;
      const manifest = await request(app).get(previewUrl).query({ plates: 1 }).set(auth(alice));
      expect(manifest.status).toBe(200);
      expect(manifest.body.plates.map((plate: { index: number }) => plate.index)).toEqual([1, 2]);
      expect((await request(app).get(previewUrl).query({ plates: 1 }).set(auth(bob))).status).toBe(404);
      const query = { buildPlate: 2, projectVersion: manifest.body.version };
      const ready = async () => {
        const preview = await request(app).get(previewUrl).query(query).set(auth(alice)).buffer(true).parse(readBinary);
        expect(preview.status).toBe(200);
        const metadata = JSON.parse(preview.body.toString("utf8", 20, 20 + preview.body.readUInt32LE(12)));
        const plateNodes = metadata.nodes
          .map((node: { name?: string }) => node.name)
          .filter((name?: string) => name?.startsWith("plate-"));
        expect(plateNodes).toEqual(["plate-2"]);
      };
      // Generating the preview can start both rendering and packing workers on a cold cache.
      await expect.poll(ready, { timeout: 30_000 }).toBeUndefined();

      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const opened = await command(alice, design.id, "import_model", {
        model_id: modelId,
        file_id: fileId,
        defer_plates: true,
      });
      expect(opened.status).toBe(200);
      expect(opened.body.design.document.features).toEqual([]);
      expect(
        opened.body.design.document.plates.map((plate: { source: { index: number } }) => plate.source.index),
      ).toEqual([1, 2]);
      expect(opened.body.design.document.plates).toMatchObject([{ default_name: 1 }, { default_name: 2 }]);
      const token = await mcpToken(alice);
      const listed = await callTool(token, "studio_get_design", { design_id: design.id });
      expect(listed.data.pending_plate_ids).toEqual(["plate-1", "plate-2"]);
      expect(listed.data.plates).toMatchObject([
        { id: "plate-1", pending_import: true },
        { id: "plate-2", pending_import: true },
      ]);
      const viewPending = await callTool(token, "studio_view_design", { design_id: design.id, plate_id: "plate-2" });
      expect(viewPending.isError).toBe(true);
      expect(viewPending.text).toContain("studio_load_source_plate");
      // A plate still to load goes without loading, and undo brings it back still to load.
      const deletePending = await command(alice, design.id, "delete_plate", { plate_id: "plate-2" });
      expect(deletePending.status).toBe(200);
      expect(deletePending.body.design.document.plates).toHaveLength(1);
      const undoneDelete = await command(alice, design.id, "undo");
      expect(undoneDelete.body.design.document.plates).toMatchObject([
        { id: "plate-1", source: { archive_id: expect.any(String) } },
        { id: "plate-2", source: { archive_id: expect.any(String) } },
      ]);
      const exported = await request(app)
        .get(`/api/studio/designs/${design.id}/export/auto/-/-/-/-/Lazy.3mf`)
        .set(auth(alice))
        .buffer(true)
        .parse(readBinary);
      expect(exported.status).toBe(200);
      const archive = await JSZip.loadAsync(exported.body);
      const settings = await archive.file("Metadata/model_settings.config")!.async("string");
      expect(settings.match(/<plate>/g)).toHaveLength(2);
      const stls = await request(app)
        .get(`/api/studio/designs/${design.id}/export/stl-zip/-/-/-/-/Lazy.zip`)
        .set(auth(alice))
        .buffer(true)
        .parse(readBinary);
      expect(stls.status).toBe(200);
      const stlArchive = await JSZip.loadAsync(stls.body);
      expect(Object.keys(stlArchive.files)).toEqual(["1 - Plate 1.stl", "2 - Plate 2.stl"]);
      const afterExport = await request(app).get(`/api/studio/designs/${design.id}`).set(auth(alice));
      expect(afterExport.body.document.features).toEqual([]);
      expect(afterExport.body.version).toBe(undoneDelete.body.design.version);
      const stored = await prisma.plate.findUniqueOrThrow({ where: { id: fileId } });
      fs.unlinkSync(resolvePlateFilePath(stored)!);
      const loaded = await Promise.all([
        command(alice, design.id, "load_source_plate", { plate_id: "plate-2" }),
        command(alice, design.id, "load_source_plate", { plate_id: "plate-2" }),
      ]);
      expect(loaded.map((response) => response.status)).toEqual([200, 200]);
      expect(loaded.flatMap((response) => response.body.created)).toEqual(["mesh-1"]);
      expect(loaded[0].body.design.document.features).toMatchObject([{ plate_id: "plate-2", triangles: 1 }]);
      expect(loaded[0].body.design.document.plates[0].source.index).toBe(1);
      expect(loaded[0].body.design.document.plates[1].source).toBeUndefined();
      expect((await command(alice, design.id, "rename_plate", { plate_id: "plate-2", name: "Tray" })).status).toBe(200);
      expect((await command(alice, design.id, "undo")).status).toBe(200);
      const undoneLoad = await command(alice, design.id, "undo");
      expect(undoneLoad.body.design).toMatchObject({ can_redo: true, undone_source_plate_ids: ["plate-2"] });
      const reopened = await request(app).get(`/api/studio/designs/${design.id}`).set(auth(alice));
      expect(reopened.body).toMatchObject({ can_redo: true, undone_source_plate_ids: ["plate-2"] });
      const redone = await command(alice, design.id, "redo");
      expect(redone.body.design.undone_source_plate_ids).toBeUndefined();
      const redoneEdit = await command(alice, design.id, "redo");
      expect(redoneEdit.body.design.document.plates[1].name).toBe("Tray");
      const mcpLoad = await callTool(token, "studio_load_source_plate", { design_id: design.id, plate_id: "plate-1" });
      expect(mcpLoad.data.created).toEqual(["mesh-2"]);
      expect(mcpLoad.data.pending_plate_ids).toEqual([]);
      const viewedDefault = await callTool(token, "studio_view_design", { design_id: design.id, size: 128 });
      expect(viewedDefault.data.bodies).toBe(1);
      const viewed = await callTool(token, "studio_view_design", {
        design_id: design.id,
        plate_id: "plate-2",
        size: 128,
      });
      expect(viewed.data.bodies).toBe(1);
      expect(viewed.content.some((entry) => entry.type === "image")).toBe(true);

      const profile = await command(alice, design.id, "create_profile", { name: "Shown" });
      expect(profile.status).toBe(200);
      const moved = await command(alice, design.id, "move_plate", {
        plate_id: "plate-2",
        profile_id: profile.body.created[0],
        position: 1,
      });
      expect(moved.status).toBe(200);
      const hidden = await command(alice, design.id, "set_profile_visibility", {
        profile_id: "profile-1",
        visible: false,
      });
      expect(hidden.status).toBe(200);
      expect(
        (await command(alice, design.id, "add_box", { width: 4, depth: 4, height: 4, plate_id: "plate-2" })).status,
      ).toBe(200);
      const shown = await callTool(token, "studio_view_design", { design_id: design.id, size: 128 });
      expect(shown.data).toMatchObject({ plate_id: "plate-2", bodies: 2 });
      const shownImage = shown.content.find((entry) => entry.type === "image");
      expect(shownImage).toBeDefined();
      const explicit = await callTool(token, "studio_view_design", {
        design_id: design.id,
        plate_id: "plate-2",
        size: 128,
      });
      expect(explicit.content.find((entry) => entry.type === "image")).toEqual(shownImage);
    }, 60_000);

    it.each([
      { stage: "moving a mesh", failRename: true, status: 422, detail: "Couldn't move the third mesh", count: 2 },
      {
        stage: "applying the command",
        failRename: false,
        status: 400,
        detail: "There's no plate plate-999 in this design.",
        count: 3,
      },
    ])(
      "keeps the import error from $stage when an asset cannot be removed",
      async ({ failRename, status, detail, count }) => {
        const zip = new JSZip();
        zip.file(
          "3D/3dmodel.model",
          `<model unit="millimeter"><resources><object id="1" type="model">
        <mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
        <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>
        <build><item objectid="1"/><item objectid="1"/><item objectid="1"/></build></model>`,
        );
        const file = await upload(alice, "staged.3mf", await zip.generateAsync({ type: "nodebuffer" }));
        const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
        const owner = (await prisma.studioDesign.findUniqueOrThrow({ where: { id: design.id } })).userId;
        const dir = studioAssetDir(owner, design.id);
        const remove = fsPromises.rm;
        const move = fsPromises.rename;
        const attempted: string[] = [];
        const cleanupError = new Error("Asset could not be removed");
        let moved = 0;
        const rename = vi.spyOn(fsPromises, "rename").mockImplementation(async (source, dest) => {
          if (failRename && path.dirname(String(dest)) === dir && ++moved === 3) throw new HttpError(422, detail);
          await move(source, dest);
        });
        const rm = vi.spyOn(fsPromises, "rm").mockImplementation(async (assetPath, options) => {
          const name = String(assetPath);
          if (path.dirname(name) === dir && name.endsWith(".tpsm")) {
            attempted.push(name);
            if (attempted.length === 1) throw cleanupError;
          }
          await remove(assetPath, options);
        });
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
          const res = await command(alice, design.id, "import_model", {
            model_id: file.modelId,
            plate_id: "plate-999",
          });
          expect(res.status).toBe(status);
          expect(res.body.detail).toBe(detail);
          expect(attempted).toHaveLength(count);
          expect(fs.readdirSync(dir)).toEqual([path.basename(attempted[0])]);
          expect(log).toHaveBeenCalledWith(expect.stringContaining(attempted[0]), cleanupError);
        } finally {
          rename.mockRestore();
          rm.mockRestore();
          log.mockRestore();
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    );

    it.each([
      { bed: "the default bed", points: null },
      {
        bed: "a polygon smaller than the declared bed",
        points: [
          [-50, -50],
          [50, -50],
          [0, 50],
        ],
      },
      {
        bed: "an off-center polygon",
        points: [
          [-70, -60],
          [80, -60],
          [80, 40],
          [-70, 55],
        ],
      },
    ])("reopens a Studio project on $bed with its plates, objects, colors, and placements", async ({ points }) => {
      const original = (await request(app).post("/api/studio/designs").set(auth(alice)).send({ name: "Round trip" }))
        .body;
      const setup = points
        ? {
            printer: "polygon-bed",
            nozzle: "0.4",
            bed: [200, 200, 200],
            minWall: 0.8,
            outline: { shape: "polygon", points },
          }
        : null;
      expect((await command(alice, original.id, "set_print_setup", { setup })).status).toBe(200);
      const lids = (await command(alice, original.id, "create_plate", { name: "Lids" })).body.created[0];
      const box = { width: 10, depth: 20, height: 6 };
      await command(alice, original.id, "add_box", {
        ...box,
        name: "Red base",
        color: "#ff0000",
        position: [30, -15, 0],
      });
      await command(alice, original.id, "add_box", {
        ...box,
        name: "Blue lid",
        color: "#0000ff",
        plate_id: lids,
        position: [-15, 5, 2],
      });
      const saved = await request(app)
        .post(`/api/studio/designs/${original.id}/save-to-library`)
        .set(auth(alice))
        .send({});
      expect(saved.status).toBe(201);
      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const opened = await command(alice, design.id, "import_model", { model_id: saved.body.model.id });
      expect(opened.status).toBe(200);
      expect(opened.body.created).toEqual(["mesh-1", "mesh-2"]);
      const { features, plates } = opened.body.design.document;
      expect(plates).toEqual([
        { name: "Plate 1", id: "plate-1" },
        { name: "Lids", id: "plate-2" },
      ]);
      expect(features).toMatchObject([
        { name: "Red base", type: "mesh", color: "#ff0000", plate_id: "plate-1", solid: true, size: [10, 20, 6] },
        { name: "Blue lid", type: "mesh", color: "#0000ff", plate_id: "plate-2", solid: true, size: [10, 20, 6] },
      ]);
      expect(features[0].transform.position).toEqual([30, -15, 0]);
      expect(features[1].transform.position[0]).toBeCloseTo(-15, 3);
      expect(features[1].transform.position.slice(1)).toEqual([5, 2]);
      const undone = await command(alice, design.id, "undo");
      expect(undone.body.design.document.features).toEqual([]);
      expect(undone.body.design.document.plates).toBeUndefined();
      const redone = await command(alice, design.id, "redo");
      expect(redone.body.design.document.features).toEqual(features);
    });

    it("opens a plain inch 3MF with repeated, mirrored build items at their relative spacing", async () => {
      const zip = new JSZip();
      const vertices = [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
        [0, 1, 1],
      ]
        .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
        .join("");
      const triangles = [
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      ];
      const faces = [];
      for (let i = 0; i < triangles.length; i += 3) {
        faces.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
      }
      zip.file(
        "3D/3dmodel.model",
        `<model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
        <resources><object id="1" name="Inch &amp; cube" type="model"><mesh>
        <vertices>${vertices}</vertices><triangles>${faces.join("")}</triangles>
        </mesh></object></resources><build><item objectid="1"/>
        <item objectid="1" transform="-1 0 0 0 1 0 0 0 1 3 0 0"/>
        <item objectid="1" printable="0" transform="1 0 0 0 1 0 0 0 1 20 0 0"/>
        <item objectid="1" printable="false" transform="1 0 0 0 1 0 0 0 1 30 0 0"/>
        </build></model>`,
      );
      const file = await upload(alice, "inches.3mf", await zip.generateAsync({ type: "nodebuffer" }));
      const design = (await request(app).post("/api/studio/designs").set(auth(alice)).send({})).body;
      const res = await command(alice, design.id, "import_model", { model_id: file.modelId });
      expect(res.status).toBe(200);
      const { features } = res.body.design.document;
      expect(features).toHaveLength(2);
      for (const body of features)
        expect(body).toMatchObject({ name: "Inch & cube", size: [25.4, 25.4, 25.4], solid: true });
      expect(features[1].transform.position[0] - features[0].transform.position[0]).toBeCloseTo(50.8, 3);
    });

    it("brings a closed STL in as a solid, centred on the bed, that booleans can cut", async () => {
      const box = await upload(alice, "studio-box.stl", boxStl(10, 20, 30));
      const library = await request(app).get("/api/studio/library").set(auth(alice));
      const listed = library.body.models.find((model: { id: string }) => model.id === box.modelId);
      expect(listed.files).toEqual([expect.objectContaining({ id: box.fileId, name: "studio-box.stl" })]);

      const { body: design } = await request(app).post("/api/studio/designs").set(auth(alice)).send({});
      const imported = await command(alice, design.id, "import_model", { model_id: box.modelId });
      expect(imported.status).toBe(200);
      expect(imported.body.created).toEqual(["mesh-1"]);
      const mesh = imported.body.design.document.features[0];
      expect(mesh).toMatchObject({
        type: "mesh",
        solid: true,
        size: [10, 20, 30],
        source: { model_id: box.modelId, file_id: box.fileId, file_name: "studio-box.stl" },
      });

      const asset = await request(app)
        .get(`/api/studio/designs/${design.id}/assets/${mesh.asset_id}`)
        .set(auth(alice))
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => done(null, Buffer.concat(chunks)));
        });
      expect(asset.status).toBe(200);
      const zs = decodeMesh(new Uint8Array(asset.body as Buffer)).positions.filter((_, i) => i % 3 === 2);
      expect([Math.min(...zs), Math.max(...zs)]).toEqual([0, 30]);
      expect(
        (await request(app).get(`/api/studio/designs/${design.id}/assets/${mesh.asset_id}`).set(auth(bob))).status,
      ).toBe(404);

      await command(alice, design.id, "add_cylinder", { radius: 3, height: 50, position: [0, 0, -10] });
      const cut = await command(alice, design.id, "boolean", {
        operation: "subtract",
        target_id: "mesh-1",
        tool_ids: ["cylinder-2"],
      });
      expect(cut.status).toBe(200);
      // Someone else's model isn't one to import.
      expect((await command(bob, design.id, "import_model", { model_id: box.modelId })).status).toBe(404);

      const owner = (await prisma.studioDesign.findUniqueOrThrow({ where: { id: design.id } })).userId;
      expect(fs.existsSync(studioAssetDir(owner, design.id))).toBe(true);
      await request(app).delete(`/api/studio/designs/${design.id}`).set(auth(alice));
      expect(fs.existsSync(studioAssetDir(owner, design.id))).toBe(false);
    });

    it("lets an assistant import an open mesh, which shows and measures but won't combine", async () => {
      const open = await upload(alice, "studio-tray.stl", boxStl(40, 40, 10, true));
      const res = await request(app)
        .post("/api/profile/api-token")
        .set(auth(alice))
        .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, ...STUDIO_TOOLS] });
      const token = res.body.token as string;
      const id = (await callTool(token, "studio_create_design", {})).data.design_id as string;
      const imported = await callTool(token, "studio_import_model", {
        design_id: id,
        model_id: open.modelId,
        position: [0, 0, 5],
      });
      expect(imported.data.done).toMatch(/not a closed solid/);
      await callTool(token, "studio_add_box", { design_id: id, width: 5, depth: 5, height: 5 });
      const refused = await callTool(token, "studio_boolean", {
        design_id: id,
        operation: "union",
        target_id: "mesh-1",
        tool_ids: ["box-2"],
      });
      expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/isn't a closed solid/) });
      const read = await callTool(token, "studio_get_design", { design_id: id });
      const body = read.data.bodies.find((each: { id: string }) => each.id === "mesh-1");
      expect(body).toMatchObject({ size: [40, 40, 10], volume_mm3: null });
      expect(body.bounds.min[2]).toBe(5);
      const view = await callTool(token, "studio_view_design", { design_id: id, size: 128 });
      expect(view.content.some((part) => part.type === "image")).toBe(true);
    });

    it("says a model came in as several parts, and separates them into bodies an assistant can work on", async () => {
      const pair = `solid pair\n${boxFacets(10, 10, 10, false, [0, 0, 0])}\n${boxFacets(10, 10, 20, false, [30, 0, 0])}\nendsolid pair\n`;
      const model = await upload(alice, "studio-pair.stl", pair);
      const res = await request(app)
        .post("/api/profile/api-token")
        .set(auth(alice))
        .send({ mcp_tools: [...DEFAULT_MCP_TOOL_NAMES, ...STUDIO_TOOLS] });
      const token = res.body.token as string;
      const id = (await callTool(token, "studio_create_design", {})).data.design_id as string;
      const imported = await callTool(token, "studio_import_model", { design_id: id, model_id: model.modelId });
      expect(imported.data.done).toMatch(/2 separate parts in one body: separate_parts/);

      const separated = await callTool(token, "studio_separate_parts", { design_id: id, feature_id: "mesh-1" });
      expect(separated.data).toMatchObject({ created: ["part-2", "part-3"], problems: [] });
      const read = await callTool(token, "studio_get_design", { design_id: id });
      expect(read.data.top_level).toEqual(["part-2", "part-3"]);
      // Largest first, each standing where it was, its own origin at its base's middle.
      const tall = read.data.features.find((each: { id: string }) => each.id === "part-2");
      expect(tall).toMatchObject({
        type: "part",
        source_id: "mesh-1",
        solid: true,
        transform: { position: [15, 0, 0] },
      });
      const sizes = read.data.bodies.map((each: { id: string; size: number[] }) => [each.id, each.size]);
      expect(sizes).toEqual([
        ["part-2", [10, 10, 20]],
        ["part-3", [10, 10, 10]],
      ]);
      // A part is a body like any other: it can be drilled, and it's one part.
      const hole = await callTool(token, "studio_hole", {
        design_id: id,
        feature_id: "part-3",
        point: [-15, 0, 10],
        normal: [0, 0, 1],
        diameter: 4,
      });
      expect(hole.data.problems).toEqual([]);
      const again = await callTool(token, "studio_separate_parts", { design_id: id, feature_id: "hole-4" });
      expect(again).toMatchObject({ isError: true, text: expect.stringMatching(/one part/) });

      // Deleting the parts gives the model back.
      await callTool(token, "studio_delete_feature", { design_id: id, feature_id: "part-2" });
      await callTool(token, "studio_delete_feature", { design_id: id, feature_id: "hole-4" });
      await callTool(token, "studio_delete_feature", { design_id: id, feature_id: "part-3" });
      expect((await callTool(token, "studio_get_design", { design_id: id })).data.top_level).toEqual(["mesh-1"]);
    });
  });
});
