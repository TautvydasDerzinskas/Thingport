import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { hasSlicerFacts, projectFilaments, readProfileFile } from "../src/services/printProfileFile";
import {
  durationSeconds,
  hexColor,
  percentText,
  plainText,
  positive,
  rounded,
  settingCount,
} from "../src/services/printProfileFacts";
import { curaProject, profileProject, prusaProject } from "./helpers/profileProject";
import { adapt3mf } from "../src/adapter";
import { readCuraProject } from "../src/services/printProfileCura";

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "profile-file-"));
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a print profile's 3MF", () => {
  it("gives its printer, settings and plates, with a sliced plate's time and filament", async () => {
    const facts = await readProfileFile(await profileProject(dir, "sliced.3mf", "first"));
    expect(facts).toMatchObject({
      printer: "Bambu Lab X1 Carbon",
      nozzleMm: 0.4,
      layerMm: 0.16,
      infill: "20%",
      walls: 3,
      supports: true,
    });
    expect(facts!.plates).toEqual([
      {
        index: 1,
        name: "Body & lid",
        objects: 2,
        thumb: true,
        seconds: 3600,
        grams: 12.5,
        filaments: [
          { type: "PLA", color: "#FFFFFF", grams: 10.25 },
          { type: "PETG", color: "#000000", grams: 2.25 },
        ],
      },
      { index: 2, name: null, objects: 1, thumb: true, seconds: null, grams: null, filaments: [] },
    ]);
  });

  it("reads an unsliced project's plates without inventing times", async () => {
    const facts = await readProfileFile(await profileProject(dir, "unsliced.3mf", "none"));
    expect(facts!.plates.map((plate) => [plate.index, plate.seconds, plate.grams])).toEqual([
      [1, null, null],
      [2, null, null],
    ]);
  });

  it("reads a PrusaSlicer project's printer, settings and beds, never a slice", async () => {
    const facts = await readProfileFile(await prusaProject(dir, "prusa.3mf"));
    expect(facts).toMatchObject({
      // Its preset's name, without the nozzle: printer_model is only "MK4S".
      printer: "Original Prusa MK4S",
      nozzleMm: 0.4,
      layerMm: 0.2,
      infill: "25%",
      walls: 3,
      supports: true,
    });
    expect(facts!.plates).toEqual(
      [1, 2, 3].map((index) => ({
        index,
        name: null,
        objects: null,
        thumb: false,
        seconds: null,
        grams: null,
        filaments: [],
      })),
    );
    // Before 2.9 there's one bed, whatever its file says of it, and older presets name their nozzle with a space.
    const older = await readProfileFile(
      await prusaProject(dir, "prusa-older.3mf", { beds: 0, printer: "Original Prusa i3 MK3S & MK3S+ 0.6 nozzle" }),
    );
    expect(older).toMatchObject({ printer: "Original Prusa i3 MK3S & MK3S+", plates: [{ index: 1 }] });
    expect(older!.plates).toHaveLength(1);
  });

  it("reads a Cura project's settings through its stacks, the first extruder's before the printer's", async () => {
    const facts = await readProfileFile(await curaProject(dir, "cura.3mf"));
    expect(facts).toEqual({
      // Its definition's name, not the one the user gave the printer.
      printer: "Creality Ender-3 Pro",
      // The first extruder's variant over its definition's default; the second extruder's left alone.
      nozzleMm: 0.6,
      // The quality profile's, over the definition's default and the start G-code's text.
      layerMm: 0.2,
      // The user's change.
      infill: "15%",
      // A formula of only a number is one.
      walls: 3,
      supports: true,
      plates: [{ index: 1, name: null, objects: null, thumb: false, seconds: null, grams: null, filaments: [] }],
    });
    // One that needs Cura to work out stays unknown, rather than falling back to a lower container's.
    const formula = await readProfileFile(await curaProject(dir, "cura-formula.3mf", { wallFormula: true }));
    expect(formula).toMatchObject({ walls: null, infill: "15%" });
  });

  it("keeps walls a project sets to 0 as 0, its own setting rather than an unknown", async () => {
    expect(await readProfileFile(await profileProject(dir, "no-walls.3mf", "none", { walls: 0 }))).toMatchObject({
      walls: 0,
    });
    expect(await readProfileFile(await prusaProject(dir, "no-walls-prusa.3mf", { walls: 0 }))).toMatchObject({
      walls: 0,
    });
    expect(await readProfileFile(await curaProject(dir, "no-walls-cura.3mf", { walls: 0 }))).toMatchObject({
      walls: 0,
    });
    expect([settingCount("2"), settingCount(" 0 "), settingCount("-1"), settingCount("n/a")]).toEqual([
      2,
      0,
      null,
      null,
    ]);
  });

  it("lets a disk failure on a Cura project's worked-out values reach the retry, a damaged file aside", async () => {
    const zip = await JSZip.loadAsync(await fs.readFile(await curaProject(dir, "cura-shared.3mf")));
    const entries = new Set([...Object.keys(zip.files), "Cura/user-settings.json"]);
    const read = (diskFails: boolean) => async (entry: string) => {
      if (entry !== "Cura/user-settings.json") return (await zip.file(entry)?.async("string")) ?? null;
      if (diskFails) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
      return "{ not json";
    };
    await expect(readCuraProject(entries, read(true))).rejects.toThrow("EIO");
    // A damaged one leaves the stacks to speak alone.
    expect(await readCuraProject(entries, read(false))).toMatchObject({ layerMm: 0.2, walls: 3, infill: "15%" });
  });

  it("reads Thingport's own copy for Cura, on Cura's hidden base printer, as no one's printer", async () => {
    // The project with a mesh to copy: a tetrahedron.
    const project = await JSZip.loadAsync(await fs.readFile(await profileProject(dir, "for-cura.3mf", "none")));
    project.file(
      "3D/3dmodel.model",
      '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" ' +
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model">' +
        '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/>' +
        '<vertex x="0" y="0" z="10"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/>' +
        '<triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/>' +
        '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
    );
    const copy = await adapt3mf(await project.generateAsync({ type: "uint8array" }), { output: "cura" });
    const file = path.join(dir, "copy-for-cura.3mf");
    await fs.writeFile(file, await copy.zip.generateAsync({ type: "nodebuffer" }));
    const facts = await readProfileFile(file);
    // What its UCP worked out: the layer height. Walls and infill go on each object there, not the print.
    expect(facts).toMatchObject({ printer: null, layerMm: 0.16, infill: null, walls: null });
    expect(hasSlicerFacts(facts)).toBe(true);
  });

  it("has nothing to say about a 3MF without slicer metadata, and nothing at all about a file that isn't one", async () => {
    const zip = new JSZip();
    zip.file("3D/3dmodel.model", "<model/>");
    const bare = path.join(dir, "bare.3mf");
    await fs.writeFile(bare, await zip.generateAsync({ type: "nodebuffer" }));
    expect(await readProfileFile(bare)).toEqual({
      printer: null,
      nozzleMm: null,
      layerMm: null,
      infill: null,
      walls: null,
      supports: null,
      plates: [],
    });
    const text = path.join(dir, "not-a-zip.3mf");
    await fs.writeFile(text, "solid nothing\nendsolid\n");
    expect(await readProfileFile(text)).toBeNull();
  });

  it("reads a config full of unclosed tags in one pass", async () => {
    const zip = new JSZip();
    // One good plate, then hundreds of thousands of tags that never close, as a file made to stall a parser would be.
    const junk = "<plate <metadata key=".repeat(300_000);
    zip.file(
      "Metadata/model_settings.config",
      `<config><plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="Only"/></plate>${junk}</config>`,
    );
    zip.file("Metadata/slice_info.config", `<config>${"<plate><filament ".repeat(300_000)}</config>`);
    const file = path.join(dir, "unclosed.3mf");
    await fs.writeFile(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
    const started = Date.now();
    const facts = await readProfileFile(file);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(facts!.plates).toEqual([
      { index: 1, name: "Only", objects: 0, thumb: false, seconds: null, grams: null, filaments: [] },
    ]);
  });

  it("leaves out an unused filament, and marks a list with one it can't weigh as incomplete", async () => {
    const facts = await readProfileFile(await profileProject(dir, "incomplete.3mf", "incomplete"));
    expect(facts!.plates[0]).toMatchObject({
      filaments: [{ type: "PLA", color: "#FFFFFF", grams: 10.25 }],
      filamentsComplete: false,
    });
    expect(facts!.plates[1]).not.toHaveProperty("filamentsComplete");
  });

  it("knows a filament without a weight is unused by its length, and incomplete only when it was used", async () => {
    const plate = (index: number, filaments: string) =>
      `<plate><metadata key="index" value="${index}"/>${filaments}</plate>`;
    const zip = new JSZip();
    zip.file(
      "Metadata/slice_info.config",
      "<config>" +
        plate(
          1,
          '<filament type="PLA" color="#FFFFFF" used_m="3.4" used_g="10"/>' +
            '<filament type="PETG" color="#000000" used_m="0.00"/>' +
            '<filament type="ASA" color="#FF0000" used_m="0.00" used_g="0.00"/>',
        ) +
        plate(2, '<filament type="PLA" color="#FFFFFF" used_m="1.2"/>') +
        // A length that makes no sense, and none of a filament used with no density to weigh it by.
        plate(3, '<filament type="PLA" color="#FFFFFF" used_m="-1"/>') +
        plate(4, '<filament type="PLA" color="#FFFFFF" used_m="2.5" used_g="0.00"/>') +
        "</config>",
    );
    const file = path.join(dir, "lengths.3mf");
    await fs.writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
    const facts = await readProfileFile(file);
    expect(facts!.plates[0]).toMatchObject({ filaments: [{ type: "PLA", grams: 10 }] });
    expect(facts!.plates[0]).not.toHaveProperty("filamentsComplete");
    for (const unsure of facts!.plates.slice(1)) {
      expect(unsure).toMatchObject({ filaments: [], filamentsComplete: false });
    }
  });

  it("reads past an entry whose compressed data is corrupt, without calling it a disk failure", async () => {
    const zip = new JSZip();
    zip.file("Metadata/project_settings.config", JSON.stringify({ printer_model: "x".repeat(4000) }));
    zip.file("Metadata/model_settings.config", '<config><plate><metadata key="plater_id" value="1"/></plate></config>');
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    // Garble the middle of the settings entry's compressed bytes, past its local header.
    const name = Buffer.from("Metadata/project_settings.config");
    const header = bytes.indexOf(name) - 30;
    const data = header + 30 + bytes.readUInt16LE(header + 26) + bytes.readUInt16LE(header + 28);
    const size = bytes.readUInt32LE(header + 18);
    for (let i = data + 2; i < data + size - 2; i++) bytes[i] ^= 0xa5;
    const file = path.join(dir, "corrupt.3mf");
    await fs.writeFile(file, bytes);
    const facts = await readProfileFile(file);
    expect(facts).toMatchObject({ printer: null, plates: [{ index: 1 }] });
  });

  it("adds up the same filament across plates", () => {
    expect(
      projectFilaments([
        { filaments: [{ type: "PLA", color: "#FFFFFF", grams: 10 }] },
        {
          filaments: [
            { type: "PLA", color: "#FFFFFF", grams: 5.5 },
            { type: "PLA", color: "#000000", grams: 1 },
          ],
        },
      ]),
    ).toEqual([
      { type: "PLA", color: "#FFFFFF", grams: 15.5 },
      { type: "PLA", color: "#000000", grams: 1 },
    ]);
  });
});

describe("reading providers' numbers", () => {
  it("takes colours however sites write them", () => {
    expect(hexColor("#ffffff")).toBe("#FFFFFF");
    expect(hexColor("#6667ABFF")).toBe("#6667AB");
    expect(hexColor("0,64,128")).toBe("#004080");
    expect(hexColor("fff")).toBe("#FFFFFF");
    expect(hexColor("300,0,0")).toBeNull();
    expect(hexColor("blue")).toBeNull();
  });

  it("reads durations as seconds, numbers and text alike", () => {
    expect(durationSeconds(2415)).toBe(2415);
    expect(durationSeconds("6h41m")).toBe(24060);
    expect(durationSeconds("11h 52m 23s")).toBe(42743);
    expect(durationSeconds("7.4h")).toBe(26640);
    expect(durationSeconds("1d 2h")).toBe(93600);
    expect(durationSeconds("soon")).toBeNull();
    expect(durationSeconds(0)).toBeNull();
  });

  it("treats zero and junk as unknown", () => {
    expect(positive(0)).toBeNull();
    expect(positive("0")).toBeNull();
    expect(positive("12.5")).toBe(12.5);
    expect(positive("n/a")).toBeNull();
    expect(rounded("12.345", 2)).toBe(12.35);
  });

  it("writes infill as a percentage and descriptions as plain text", () => {
    expect(percentText(15)).toBe("15%");
    expect(percentText("15 %")).toBe("15%");
    expect(percentText("dense")).toBeNull();
    expect(plainText("<p>4 color</p><p>with <b>supports</b></p>")).toBe("4 color\n\nwith supports");
    expect(plainText("<p> </p>")).toBeNull();
  });
});
