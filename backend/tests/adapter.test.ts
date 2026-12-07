import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import {
  adapt3mf,
  classify3mf,
  COMPATIBLE_TAG,
  FORMAT_VERSION,
  parseGenerator,
  planAdaptation,
  planKey,
  slicerProfile,
  storedFormat,
  versionAtMost,
  type AdaptPlan,
  type ThreeMfFormat,
} from "../src/adapter";
import { findStartPart, partNames } from "../src/adapter/format";
import { decodePaintState, encodePaintState, stateToMaterialIndex } from "../src/adapter/paint";
import { parseModelSettings, parseModelXml, parsePlates } from "../src/adapter/readers/bambuProject";
import {
  curaObjectSettings,
  curaPrintSettings,
  extractBambuSettings,
  normalizeProjectSettings,
  prusaObjectSettings,
  prusaVolumeSettings,
  settingsDialectOf,
  settingsIn,
} from "../src/adapter/settings";
import { composeTransform, mirrors, transformPoint } from "../src/adapter/transform";
import { retagModelHead } from "../src/adapter/writers/bambu";
import { decodeXml, parseAttrs, plainXml } from "../src/adapter/xml";

// Pure: no database. The cache test points storage at a temp dir before loading config.

const MODEL_NS =
  'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"';

const SINGLE_COMPONENT_ROOT = `  <object id="2" p:UUID="root" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>`;

function modelXml(
  body: string,
  head = ' <metadata name="Title">Test Cube</metadata>',
  app = "BambuStudio-02.08.02.61",
) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${MODEL_NS}>
${head}
 <metadata name="Application">${app}</metadata>
 <resources>
${body}
 </resources>
 <build>
  <item objectid="2" p:UUID="bbbb" transform="1 0 0 0 1 0 0 0 1 10 20 3" printable="1"/>
 </build>
</model>
`;
}

const MESH_OBJECT = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${MODEL_NS}>
 <resources>
  <object id="1" p:UUID="aaaa" type="other">
   <mesh>
    <vertices>
     <vertex x="0" y="0" z="0"/>
     <vertex x="1" y="0" z="0"/>
     <vertex x="0" y="1" z="0"/>
     <vertex x="1" y="1" z="0"/>
    </vertices>
    <triangles>
     <triangle v1="0" v2="1" v3="2" paint_color="4" paint_supports="8"/>
     <triangle v1="1" v2="3" v3="2" paint_color="8"/>
    </triangles>
   </mesh>
  </object>
 </resources>
 <build/>
</model>
`;

const PROJECT_SETTINGS = {
  layer_height: "0.2",
  wall_loops: "3",
  line_width: "0.42",
  inner_wall_line_width: "0.45",
  sparse_infill_density: "15%",
  sparse_infill_pattern: "crosshatch",
  enable_support: "1",
  brim_type: "auto_brim",
  ensure_vertical_shell_thickness: "enabled",
  filament_colour: ["#FFFFFF", "#C52C18"],
  filament_type: ["PLA", "PLA"],
  nozzle_diameter: ["0.4"],
  nozzle_temperature: ["220", "220"],
  filament_settings_id: ["Generic PLA @BBL A1M", "Generic PLA @BBL A1M"],
  printer_settings_id: "Bambu Lab A1 mini 0.4 nozzle",
  printer_model: "Bambu Lab A1 mini",
  machine_start_gcode: "M104 S200",
  printable_area: ["0x0", "180x180"],
};

const MODEL_SETTINGS = `<?xml version="1.0"?>
<config>
  <object id="2">
    <metadata key="name" value="DesignerPart"/>
    <metadata key="extruder" value="2"/>
    <metadata key="sparse_infill_density" value="40%"/>
    <metadata key="ensure_vertical_shell_thickness" value="partial"/>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <model_instance><metadata key="object_id" value="2"/><metadata key="instance_id" value="0"/></model_instance>
  </plate>
</config>`;

async function makeBambuZip(
  overrides: { rootXml?: string; settings?: Record<string, unknown> } = {},
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("3D/3dmodel.model", overrides.rootXml ?? modelXml(SINGLE_COMPONENT_ROOT));
  zip.file("3D/Objects/object_1.model", MESH_OBJECT);
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types/>');
  zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships/>');
  zip.file("Metadata/project_settings.config", JSON.stringify(overrides.settings ?? PROJECT_SETTINGS));
  zip.file("Metadata/model_settings.config", MODEL_SETTINGS);
  zip.file("Metadata/slice_info.config", "<config/>");
  zip.file("3D/_rels/3dmodel.model.rels", "<Relationships/>");
  return zip.generateAsync({ type: "uint8array" });
}

const ASSEMBLY_ROOT = `<?xml version="1.0"?>
<model unit="millimeter" ${MODEL_NS}>
 <metadata name="Application">BambuStudio-02.08.02.61</metadata>
 <resources>
  <object id="6" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
    <component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
   </components>
  </object>
 </resources>
 <build><item objectid="6" transform="1 0 0 0 1 0 0 0 1 10 20 3" printable="1"/></build>
</model>`;

const ASSEMBLY_PARTS = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model">
   <mesh>
    <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
   </mesh>
  </object>
  <object id="2" type="model">
   <mesh>
    <vertices><vertex x="2" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="2" y="1" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
   </mesh>
  </object>
 </resources>
 <build/>
</model>`;

async function makeAssemblyZip(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("3D/3dmodel.model", ASSEMBLY_ROOT);
  zip.file("3D/Objects/object_1.model", ASSEMBLY_PARTS);
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({
      filament_colour: ["#FBFCFF", "#F2910B", "#000000"],
      filament_type: ["PLA", "PLA", "PLA"],
      wall_loops: "4",
    }),
  );
  zip.file(
    "Metadata/model_settings.config",
    `<?xml version="1.0"?>
<config>
  <object id="6">
    <metadata key="name" value="Chip"/>
    <metadata key="extruder" value="3"/>
    <part id="1" subtype="normal_part"><metadata key="name" value="Background"/><metadata key="extruder" value="3"/></part>
    <part id="2" subtype="normal_part"><metadata key="name" value="QR"/><metadata key="extruder" value="1"/></part>
  </object>
</config>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

async function generate(input: Uint8Array, plan: AdaptPlan) {
  const written = await adapt3mf(input, plan);
  const bytes = await written.zip.generateAsync({ type: "uint8array" });
  return { bytes, zip: await JSZip.loadAsync(bytes), report: written.report() };
}

async function readOut(zip: JSZip, name: string): Promise<string> {
  const file = zip.file(name);
  if (!file) throw new Error(`missing ${name}`);
  return file.async("string");
}

/** A triangle whose first corner is at (x, 0, 0), so where it lands shows the transforms it went through. */
const triangleMesh = (id: string, x = 0) => `  <object id="${id}" type="model"><mesh>
   <vertices><vertex x="${x}" y="0" z="0"/><vertex x="${x + 1}" y="0" z="0"/><vertex x="${x}" y="1" z="0"/></vertices>
   <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
  </mesh></object>`;

/** A Bambu layout project: `root` objects and `build` items in 3D/3dmodel.model, `meshes` in 3D/Objects/object_1.model. */
async function projectZip(options: {
  root: string;
  build: string;
  meshes: string;
  objects?: string;
  settings?: Record<string, unknown>;
  head?: string;
}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?>
<model unit="millimeter" ${MODEL_NS}>
${options.head ?? ""}
 <metadata name="Application">BambuStudio-02.08.02.61</metadata>
 <resources>
${options.root}
 </resources>
 <build>${options.build}</build>
</model>`,
  );
  zip.file(
    "3D/Objects/object_1.model",
    `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
${options.meshes}
 </resources>
 <build/>
</model>`,
  );
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({ filament_colour: ["#FFFFFF", "#000000"], ...options.settings }),
  );
  zip.file("Metadata/model_settings.config", `<?xml version="1.0"?>\n<config>\n${options.objects ?? ""}\n</config>`);
  return zip.generateAsync({ type: "uint8array" });
}

const component = (objectid: string, transform?: string, inObjects = true) =>
  `<component${inObjects ? ' p:path="/3D/Objects/object_1.model"' : ""} objectid="${objectid}"${transform ? ` transform="${transform}"` : ""}/>`;

/** Every vertex of the model, in order, -0 read as 0. */
function vertices(xml: string): number[][] {
  return [...xml.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map((m) =>
    m.slice(1, 4).map((n) => Number(n) + 0),
  );
}

/** Each object's `<metadatagroup>`, by name, in the order the objects come. */
function objectMetadata(xml: string): Record<string, string>[] {
  return [...xml.matchAll(/<object id="\d+"[^>]*>([\s\S]*?)<\/object>/g)]
    .filter((m) => m[1].includes("<mesh>"))
    .map((m) =>
      Object.fromEntries([...m[1].matchAll(/<metadata name="([^"]+)">([^<]*)<\/metadata>/g)].map((e) => [e[1], e[2]])),
    );
}

/** Slic3r_PE_model.config's volumes, each its metadata by key. */
function volumesOf(config: string): Record<string, string>[] {
  return [...config.matchAll(/<volume firstid="(\d+)" lastid="(\d+)">([\s\S]*?)<\/volume>/g)].map((m) => ({
    range: `${m[1]}-${m[2]}`,
    ...Object.fromEntries([...m[3].matchAll(/key="([^"]+)" value="([^"]*)"/g)].map((e) => [e[1], e[2]])),
  }));
}

function format(overrides: Partial<ThreeMfFormat> = {}): ThreeMfFormat {
  return {
    v: FORMAT_VERSION,
    kind: "bambu",
    app: "BambuStudio",
    appVersion: "02.08.02.61",
    orcaTag: null,
    printer: "Bambu Lab A1 mini 0.4 nozzle",
    nozzle: 0.4,
    filaments: 2,
    plates: 1,
    dialect: "bambu",
    ...overrides,
  };
}

describe("project settings", () => {
  it("merges legacy nested process_settings.1", () => {
    expect(extractBambuSettings({ process_settings: { "1": { wall_loops: "6" } } }).wall_loops).toBe("6");
  });

  it("strips the printer, machine limits, G-code and inherit sentinels", () => {
    const cleaned = normalizeProjectSettings({
      wall_loops: "3",
      filament_colour: ["#FFFFFF", "#C52C18"],
      extruder_colour: ["#018001"],
      filament_settings_id: ["Generic PLA @BBL A1M"],
      printer_model: "Bambu Lab A1 mini",
      machine_start_gcode: "M104",
      raft_first_layer_expansion: "-1",
      filament_retraction_length: ["nil", "nil"],
      wall_filament: "0",
    });
    expect(cleaned).toEqual({
      wall_loops: "3",
      filament_colour: ["#FFFFFF", "#C52C18"],
      extruder_colour: ["#FFFFFF", "#C52C18"],
    });
  });

  it("tells Bambu Studio's names from Orca's and translates between them", () => {
    expect(settingsDialectOf({ ensure_vertical_shell_thickness: "enabled" })).toBe("bambu");
    expect(settingsDialectOf({ ensure_vertical_shell_thickness: "ensure_moderate" })).toBe("orca");
    expect(settingsDialectOf({ ensure_vertical_shell_thickness: "1" })).toBeNull();
    expect(settingsIn("orca", { ensure_vertical_shell_thickness: "disabled" }).ensure_vertical_shell_thickness).toBe(
      "none",
    );
    expect(settingsIn("bambu", { ensure_vertical_shell_thickness: "ensure_all" }).ensure_vertical_shell_thickness).toBe(
      "enabled",
    );
  });

  it("gives PrusaSlicer the per-object settings it knows, in its own names", () => {
    const out = prusaObjectSettings(PROJECT_SETTINGS);
    expect(out).toMatchObject({
      layer_height: "0.2",
      perimeters: "3",
      fill_density: "15%",
      fill_pattern: "grid",
      support_material: "1",
      brim_type: "outer_only",
      ensure_vertical_shell_thickness: "enabled",
    });
    // Line widths belong to the user's nozzle, temperatures to their filament.
    expect(Object.keys(out)).not.toContain("extrusion_width");
    expect(Object.keys(out)).not.toContain("temperature");
    expect(prusaObjectSettings({ sparse_infill_pattern: "2dlattice" })).toEqual({});
  });

  it("translates the legacy nested process block too, leaving the file's own settings as they were", () => {
    const config = {
      ensure_vertical_shell_thickness: "partial",
      process_settings: { "1": { ensure_vertical_shell_thickness: "enabled", wall_loops: "3" }, "2": { x: 1 } },
    };
    const out = settingsIn("orca", config);
    expect(out.ensure_vertical_shell_thickness).toBe("ensure_moderate");
    expect(out.process_settings).toEqual({
      "1": { ensure_vertical_shell_thickness: "ensure_all", wall_loops: "3" },
      "2": { x: 1 },
    });
    expect(config.process_settings["1"].ensure_vertical_shell_thickness).toBe("enabled");
  });

  it("gives a PrusaSlicer part only the settings PrusaSlicer takes per part", () => {
    expect(prusaVolumeSettings({ wall_loops: "5", sparse_infill_density: "100%", layer_height: "0.1" })).toEqual({
      perimeters: "5",
      fill_density: "100%",
    });
  });

  it("gives Cura the walls, layers, infill and supports it takes per object", () => {
    expect(curaObjectSettings(PROJECT_SETTINGS)).toEqual({
      wall_line_count: "3",
      infill_sparse_density: "15",
      infill_pattern: "grid",
      support_enable: "True",
    });
  });
});

describe("paint state", () => {
  it("round-trips Bambu TriangleSelector states", () => {
    expect(decodePaintState("4")).toBe(1);
    expect(decodePaintState("8")).toBe(2);
    expect(decodePaintState("0C")).toBe(3);
    expect(decodePaintState("2C")).toBe(5);
    expect(decodePaintState("")).toBe(0);
    expect(encodePaintState(1)).toBe("4");
    expect(encodePaintState(3)).toBe("0C");
    expect(decodePaintState(encodePaintState(4))).toBe(4);
    // Past 17, a nibble 15 for each 15 more before the last.
    expect(encodePaintState(17)).toBe("EC");
    expect(encodePaintState(18)).toBe("0FC");
    expect(encodePaintState(33)).toBe("0FFC");
    for (const state of [16, 17, 18, 19, 32, 33, 40]) expect(decodePaintState(encodePaintState(state))).toBe(state);
    // A split triangle mostly on the 19th.
    expect(decodePaintState("1FC1FC1")).toBe(19);
    expect(stateToMaterialIndex(1, 2, 5)).toBe(0);
    expect(stateToMaterialIndex(0, 2, 5)).toBe(1);
    expect(stateToMaterialIndex(5, 1, 5)).toBe(4);
  });
});

describe("a 3MF's start part", () => {
  const rels = (target: string, type = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel") =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Target='${target}' Type="${type}"/></Relationships>`;

  it("is the model _rels/.rels names, matched in any case, as the zip spells it", () => {
    expect(findStartPart(["_rels/.rels", "3D/3DModel.model"], rels("/3D/3DModel.model"))).toBe("3D/3DModel.model");
    expect(findStartPart(["3D/main.model", "3D/3dmodel.model"], rels("/3D/Main.model"))).toBe("3D/main.model");
  });

  it("is 3D/3dmodel.model in any case without a relationship that leads anywhere", () => {
    expect(findStartPart(["3D/3DModel.model"], null)).toBe("3D/3DModel.model");
    expect(findStartPart(["3D/3dmodel.model"], rels("/3D/gone.model"))).toBe("3D/3dmodel.model");
    expect(findStartPart(["3D/3dmodel.model", "3D/thumb.model"], rels("/3D/thumb.model", "urn:other"))).toBe(
      "3D/3dmodel.model",
    );
  });

  it("reads a relationship under a namespace prefix", () => {
    const prefixed = `<r:Relationships xmlns:r="http://schemas.openxmlformats.org/package/2006/relationships"><r:Relationship Id="r" Target="/3D/main.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></r:Relationships>`;
    expect(findStartPart(["3D/main.model"], prefixed)).toBe("3D/main.model");
  });

  it("passes over a relationship that's commented out", () => {
    const commented = rels("/3D/main.model").replace(
      "<Relationship ",
      `<!-- <Relationship Id="old" Target="/3D/old.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/> --><Relationship `,
    );
    expect(findStartPart(["3D/old.model", "3D/main.model"], commented)).toBe("3D/main.model");
    // Relationships an XML reader refuses name none, read in one pass however many comments they leave open.
    const unclosed = rels("/3D/main.model").replace("<Relationship ", `${"<!--".repeat(100_000)}<Relationship `);
    const started = performance.now();
    expect(findStartPart(["3D/3dmodel.model", "3D/main.model"], unclosed)).toBe("3D/3dmodel.model");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("reads a target written with character references", () => {
    expect(findStartPart(["3D/main.model"], rels("/3D/ma&#105;n.model"))).toBe("3D/main.model");
    expect(findStartPart(["3D/a&b.model"], rels("/3D/a&amp;b.model"))).toBe("3D/a&b.model");
  });

  it("is nothing for a zip with neither", () => {
    expect(findStartPart(["3D/model.model"], null)).toBeNull();
  });

  it("finds a part with or without its leading slash", () => {
    const named = partNames(["3D/Objects/Part_1.model"]);
    expect(named("/3D/Objects/part_1.model")).toBe("3D/Objects/Part_1.model");
    expect(named("3d/objects/PART_1.model")).toBe("3D/Objects/Part_1.model");
    expect(named("3D/Objects/part_2.model")).toBeNull();
  });
});

describe("classify3mf", () => {
  it("names the app and version a file says wrote it", () => {
    expect(parseGenerator("BambuStudio-02.08.02.61")).toEqual({ app: "BambuStudio", version: "02.08.02.61" });
    expect(parseGenerator("Creality_Print V7.2.1.5476 Release")).toEqual({
      app: "Creality_Print",
      version: "7.2.1.5476",
    });
    expect(parseGenerator("PrusaSlicer-2.7.4+win64")).toEqual({ app: "PrusaSlicer", version: "2.7.4" });
    expect(parseGenerator("eufyMake Studio-1.5.26")).toEqual({ app: "eufyMake Studio", version: "1.5.26" });
    expect(parseGenerator("Thingport")).toEqual({ app: "Thingport", version: null });
  });

  it("reads a Bambu project's printer, filaments, plates and settings names", async () => {
    const zip = await JSZip.loadAsync(await makeBambuZip());
    const result = classify3mf({
      entries: Object.keys(zip.files),
      modelHead: await readOut(zip, "3D/3dmodel.model"),
      projectSettings: await readOut(zip, "Metadata/project_settings.config"),
      modelSettings: MODEL_SETTINGS,
      prusaConfig: null,
    });
    expect(result).toEqual(format({ plates: 1, filamentList: expect.any(Array) }));
    expect(result.filamentList).toHaveLength(2);
  });

  it("lists each filament a project sets up, with its material and maker", () => {
    const base = { modelHead: null, modelSettings: null, prusaConfig: null };
    const bambu = classify3mf({
      ...base,
      entries: ["3D/3dmodel.model", "Metadata/project_settings.config"],
      projectSettings: JSON.stringify({
        filament_colour: ["#ffffffff", "#000", "#C62828"],
        filament_type: ["PLA", "PETG", "PLA"],
        filament_vendor: ["Bambu Lab", "Generic", ""],
        filament_settings_id: ["Bambu PLA Basic @BBL X1C", "Generic PETG", "Bambu PLA Matte @BBL A1"],
      }),
    });
    expect(bambu.filamentList).toEqual([
      { type: "PLA", color: "#FFFFFF", brand: "Bambu Lab" },
      { type: "PETG", color: "#000000", brand: null },
      { type: "PLA", color: "#C62828", brand: "Bambu Lab" },
    ]);
    const prusa = classify3mf({
      ...base,
      projectSettings: null,
      entries: ["3D/3dmodel.model", "Metadata/Slic3r_PE.config"],
      modelHead: '<model><metadata name="Application">PrusaSlicer-2.9.2</metadata>',
      prusaConfig:
        "; filament_colour = #FF8000;#3C3C3C\n; filament_type = PETG;PLA\n; filament_vendor = Prusa Polymers;Generic",
    });
    expect(prusa.filamentList).toEqual([
      { type: "PETG", color: "#FF8000", brand: "Prusa Polymers" },
      { type: "PLA", color: "#3C3C3C", brand: null },
    ]);
    // Names with spaces in them come quoted, and a quoted one may hold a ";" of its own.
    const quoted = classify3mf({
      ...base,
      projectSettings: null,
      entries: ["3D/3dmodel.model", "Metadata/Slic3r_PE.config"],
      modelHead: '<model><metadata name="Application">PrusaSlicer-2.9.2</metadata>',
      prusaConfig: [
        "; filament_colour = #FF8000;#3C3C3C;#FFFFFF",
        "; filament_type = PETG;PLA;PLA",
        '; filament_vendor = "Prusa Polymers";Generic;""',
        '; filament_settings_id = "Prusament PETG";"Generic; PLA";"Bambu PLA Basic @BBL X1C"',
      ].join("\n"),
    });
    expect(quoted.filamentList).toEqual([
      { type: "PETG", color: "#FF8000", brand: "Prusa Polymers" },
      { type: "PLA", color: "#3C3C3C", brand: null },
      { type: "PLA", color: "#FFFFFF", brand: "Bambu Lab" },
    ]);
    // A colour list PrusaSlicer can't read counts no filaments, and formats stored before lists were read so are read
    // again.
    const unreadable = classify3mf({
      ...base,
      projectSettings: null,
      entries: ["3D/3dmodel.model", "Metadata/Slic3r_PE.config"],
      modelHead: '<model><metadata name="Application">PrusaSlicer-2.9.2</metadata>',
      prusaConfig: '; filament_colour = "#FF8000;#3C3C3C',
    });
    expect(unreadable.filaments).toBeNull();
    expect(storedFormat(quoted)).not.toBeNull();
    expect(storedFormat({ ...quoted, v: 4 })).toBeNull();
  });

  it("tells PrusaSlicer projects, sliced files, Cura projects and plain 3MFs apart", () => {
    const base = { modelHead: null, projectSettings: null, modelSettings: null, prusaConfig: null };
    const prusa = classify3mf({
      ...base,
      entries: ["3D/3dmodel.model", "Metadata/Slic3r_PE.config"],
      modelHead: '<model><metadata name="Application">PrusaSlicer-2.9.2</metadata>',
      prusaConfig:
        "; printer_settings_id = Original Prusa MK4S\n; nozzle_diameter = 0.4\n; filament_colour = #FF0000;#00FF00",
    });
    expect(prusa).toMatchObject({ kind: "prusa", app: "PrusaSlicer", printer: "Original Prusa MK4S", filaments: 2 });
    expect(prusa.filamentList).toEqual([
      { type: null, color: "#FF0000", brand: null },
      { type: null, color: "#00FF00", brand: null },
    ]);
    expect(classify3mf({ ...base, entries: ["Metadata/plate_1.gcode", "Metadata/project_settings.config"] }).kind).toBe(
      "sliced",
    );
    expect(classify3mf({ ...base, entries: ["3D/3dmodel.model", "Cura/x.global.cfg"] }).kind).toBe("cura");
    expect(classify3mf({ ...base, entries: ["3D/3dmodel.model"] }).kind).toBe("plain");
    // What Thingport's own tools write: colour groups and painting every slicer reads, with part names beside them.
    const tool = classify3mf({ ...base, entries: ["3D/3dmodel.model", "Metadata/model_settings.config"] });
    expect(tool.kind).toBe("plain");
    // Parts in 3D/Objects are a project's with its rows or its settings beside them, and a plain 3MF's without.
    const objects = ["3D/3dmodel.model", "3D/Objects/object_1.model"];
    expect(classify3mf({ ...base, entries: objects }).kind).toBe("plain");
    expect(classify3mf({ ...base, entries: [...objects, "Metadata/model_settings.config"] }).kind).toBe("bambu");
    expect(classify3mf({ ...base, entries: [...objects, "Metadata/project_settings.config"] }).kind).toBe("bambu");
  });

  it("notes the OrcaSlicer tag Orca 2.5 writes beside a Bambu one", () => {
    const result = classify3mf({
      entries: ["3D/3dmodel.model", "Metadata/project_settings.config"],
      modelHead:
        '<model><metadata name="Application">BambuStudio-02.08.01.55</metadata><metadata name="OrcaSlicer">2.5.0</metadata>',
      projectSettings: JSON.stringify({ ensure_vertical_shell_thickness: "ensure_all" }),
      modelSettings: null,
      prusaConfig: null,
    });
    expect(result).toMatchObject({ kind: "bambu", orcaTag: "2.5.0", dialect: "orca" });
  });
});

describe("planAdaptation", () => {
  const plan = (slicer: string, f = format()) => planAdaptation(f, slicerProfile(slicer));

  it("compares versions with zero-padded parts", () => {
    expect(versionAtMost("02.03.02.00", "2.3.2")).toBe(true);
    expect(versionAtMost("02.03.02.61", "2.3.2")).toBe(false);
    expect(versionAtMost("02.01.00.00", "2.3.1")).toBe(true);
  });

  it("leaves a MakerWorld project as it is for Bambu Studio", () => {
    expect(plan("bambustudio")).toBeNull();
  });

  it("translates its settings' names for the Orca family, and retags it where a version would be questioned", () => {
    expect(plan("orcaslicer")).toEqual({ output: "bambu", tag: null, dropOrcaTag: false, dialect: "orca" });
    expect(plan("snapmaker-orca")).toEqual({ output: "bambu", tag: null, dropOrcaTag: false, dialect: "orca" });
    expect(plan("elegooslicer")).toEqual({ output: "bambu", tag: COMPATIBLE_TAG, dropOrcaTag: false, dialect: "orca" });
    expect(plan("anycubicslicernext")).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: false,
      dialect: "orca",
    });
  });

  it("leaves QIDI Studio a Bambu Studio project, which it puts on its own printer, and its own tag on a printer's copy", () => {
    const q1 = { id: "qidi-q1pro", nozzle: "0.4", preset: "Q1 Pro 0.4 nozzle" };
    const qidi = slicerProfile("qidistudio");
    const ownTag = "QIDIStudio-02.01.00.00";
    expect(plan("qidistudio")).toBeNull();
    // Any other app's project would open without its settings.
    const snapmaker = format({ app: "Snapmaker_Orca", appVersion: "2.4.1", dialect: "orca" });
    expect(plan("qidistudio", snapmaker)).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: false,
      dialect: "bambu",
    });
    expect(planAdaptation(format(), qidi, q1)).toEqual({
      output: "bambu",
      tag: ownTag,
      dropOrcaTag: false,
      dialect: null,
      printer: q1,
    });
    expect(
      planAdaptation(format({ app: "QIDIStudio", appVersion: "02.07.02.73", printer: q1.preset }), qidi, q1),
    ).toBeNull();
    // Another app's project naming that very printer would still open on the one selected in QIDI Studio.
    expect(planAdaptation(format({ printer: q1.preset }), qidi, q1)).toEqual({
      output: "bambu",
      tag: ownTag,
      dropOrcaTag: false,
      dialect: null,
      printer: q1,
    });
    expect(planAdaptation(format({ printer: q1.preset }), qidi)).toBeNull();
    expect(planAdaptation({ ...snapmaker, printer: q1.preset }, qidi, q1)).toMatchObject({
      tag: ownTag,
      dialect: "bambu",
      printer: q1,
    });
    // Bambu Studio opens it on the printer it names.
    expect(planAdaptation(format({ printer: q1.preset }), slicerProfile("bambustudio"), q1)).toBeNull();
    const prusa = format({ kind: "prusa", app: "PrusaSlicer", appVersion: "2.9.7", dialect: null });
    expect(planAdaptation(prusa, qidi)).toMatchObject({ from: "prusa", tag: COMPATIBLE_TAG });
    expect(planAdaptation(prusa, qidi, q1)).toMatchObject({ from: "prusa", tag: ownTag, printer: q1 });
    // Bambu Studio's copy for the same printer isn't QIDI Studio's.
    expect(planKey(planAdaptation(format(), qidi, q1)!)).toBe("bambu-tag-qidistudio-for-qidi-q1pro-0.4");
    expect(planKey(planAdaptation(format(), slicerProfile("bambustudio"), q1)!)).toBe("bambu-for-qidi-q1pro-0.4");
  });

  it("questions nothing Flash Studio takes as its own, and retags what its OrcaSlicer 2.3.2 would warn about", () => {
    const flash = slicerProfile("orca-flashforge");
    const own = format({ appVersion: "01.10.01.50", orcaTag: "2.3.2", dialect: "orca" });
    expect(plan("orca-flashforge", own)).toBeNull();
    // A newer OrcaSlicer's project, and a recent Bambu Studio one, past its 2.3.2.
    const orca25 = format({ appVersion: "02.08.01.55", orcaTag: "2.5.0", dialect: "orca" });
    expect(plan("orca-flashforge", orca25)).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: true,
      dialect: null,
    });
    expect(plan("orca-flashforge")).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: false,
      dialect: "orca",
    });
    // An OrcaSlicer project as old as its own opens as it is.
    expect(plan("orca-flashforge", format({ app: "OrcaSlicer", appVersion: "2.3.0", dialect: "orca" }))).toBeNull();
    // The tag is the version it goes by where there is one, whatever the Bambu Studio version beside it.
    expect(
      plan("orca-flashforge", format({ appVersion: "02.08.01.55", orcaTag: "2.3.2", dialect: "orca" })),
    ).toBeNull();
    // A copy for the user's Flashforge printer names its own presets.
    const ad5m = { id: "flashforge-adventurer5m", nozzle: "0.4", preset: "Flashforge Adventurer 5M 0.4 Nozzle" };
    expect(planAdaptation(own, flash, ad5m)).toMatchObject({ printer: ad5m, tag: null });
    expect(planAdaptation({ ...own, printer: ad5m.preset }, flash, ad5m)).toBeNull();
    expect(planKey(planAdaptation(own, flash, ad5m)!)).toBe("bambu-for-flashforge-adventurer5m-0.4");
  });

  it("keeps another maker's project foreign to Creality Print, which asks for a printer", () => {
    expect(plan("crealityprintlink")).toEqual({ output: "bambu", tag: null, dropOrcaTag: false, dialect: "orca" });
    expect(plan("crealityprintlink", format({ dialect: "orca" }))).toBeNull();
  });

  it("flattens it for PrusaSlicer, eufyMake Studio and Cura", () => {
    expect(plan("prusaslicer")).toEqual({ output: "prusa" });
    expect(plan("eufystudio3d")).toEqual({ output: "prusa" });
    expect(plan("cura")).toEqual({ output: "cura" });
  });

  it("retags a fork's project for slicers that don't take its tag", () => {
    const snapmaker = format({ app: "Snapmaker_Orca", appVersion: "2.4.1", dialect: "orca" });
    expect(plan("snapmaker-orca", snapmaker)).toBeNull();
    expect(plan("orcaslicer", snapmaker)).toMatchObject({ tag: COMPATIBLE_TAG });
    expect(plan("bambustudio", snapmaker)).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: false,
      dialect: "bambu",
    });
  });

  it("drops an OrcaSlicer tag Elegoo Slicer would warn about", () => {
    const orca25 = format({ appVersion: "02.08.01.55", orcaTag: "2.5.0", dialect: "orca" });
    expect(plan("orcaslicer", orca25)).toBeNull();
    expect(plan("elegooslicer", orca25)).toEqual({
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: true,
      dialect: null,
    });
  });

  it("knows only its own slicers, not an object's inherited names", () => {
    for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) expect(slicerProfile(id)).toBeNull();
    expect(planAdaptation(format(), slicerProfile("constructor"))).toBeNull();
  });

  it("makes nothing of other kinds of file, or for a slicer it doesn't know", () => {
    // A plain 3MF without colours, too.
    for (const kind of ["prusa", "cura", "plain", "sliced"] as const)
      expect(plan("cura", format({ kind, filaments: null }))).toBeNull();
    expect(plan("other")).toBeNull();
    expect(planAdaptation(null, slicerProfile("prusaslicer"))).toBeNull();
  });

  it("names copies by what's in them, so slicers getting the same one share it", () => {
    expect(planKey({ output: "prusa" })).toBe("prusa");
    expect(planKey({ output: "bambu", tag: COMPATIBLE_TAG, dropOrcaTag: true, dialect: "orca" })).toBe(
      "bambu-tag-noorca-orca",
    );
    expect(planKey(plan("orcaslicer")!)).toBe(planKey(plan("snapmaker-orca")!));
  });
});

describe("the PrusaSlicer copy", () => {
  it("is one core model with no project settings, so it joins the user's own setup", async () => {
    const { zip } = await generate(await makeBambuZip(), { output: "prusa" });
    for (const gone of [
      "3D/Objects/object_1.model",
      "Metadata/Slic3r_PE.config",
      "Metadata/project_settings.config",
      "Metadata/model_settings.config",
      "Metadata/slice_info.config",
    ]) {
      expect(zip.file(gone)).toBeNull();
    }
    const xml = await readOut(zip, "3D/3dmodel.model");
    expect(xml).toMatch(/<vertex /);
    expect(xml).not.toMatch(/requiredextensions|p:path|xmlns:p=|type="other"|slic3r:/);
    expect(xml).toMatch(/<metadata name="Application">Thingport<\/metadata>/);
    expect(xml).toMatch(/<metadata name="Title">Test Cube<\/metadata>/);
  });

  it("keeps painting under PrusaSlicer's names and the filament colours", async () => {
    const { zip, report } = await generate(await makeBambuZip(), { output: "prusa" });
    const xml = await readOut(zip, "3D/3dmodel.model");
    expect(xml).toMatch(/paint_color="4" slic3rpe:mmu_segmentation="4"/);
    expect(xml).toMatch(/slic3rpe:custom_supports="8"/);
    expect(xml).toMatch(/displaycolor="#C52C18FF"/);
    expect(report.stats).toMatchObject({ paintColors: 2, triangles: 2, vertices: 4 });
  });

  it("carries the designer's settings per object, its own changes on top", async () => {
    const { zip } = await generate(await makeBambuZip(), { output: "prusa" });
    const config = await readOut(zip, "Metadata/Slic3r_PE_model.config");
    expect(config).toMatch(/key="name" value="DesignerPart"/);
    expect(config).toMatch(/key="perimeters" value="3"/);
    expect(config).toMatch(/key="fill_density" value="40%"/);
    expect(config).toMatch(/key="ensure_vertical_shell_thickness" value="partial"/);
    expect(config).not.toMatch(/extrusion_width/);
  });

  it("merges a multi-part object into one with a volume per part", async () => {
    const { zip } = await generate(await makeAssemblyZip(), { output: "prusa" });
    const xml = await readOut(zip, "3D/3dmodel.model");
    expect(xml.match(/<item\b/g)).toHaveLength(1);
    expect(xml).toMatch(/paint_color="0C"/);
    expect(xml).toMatch(/paint_color="4"/);
    const config = await readOut(zip, "Metadata/Slic3r_PE_model.config");
    expect(config).toMatch(/<volume firstid="0" lastid="0">/);
    expect(config).toMatch(/<volume firstid="1" lastid="1">/);
    expect(config).toMatch(/value="QR"/);
  });

  it("rejects archives without a model", async () => {
    const zip = new JSZip();
    zip.file("readme.txt", "no model");
    await expect(adapt3mf(await zip.generateAsync({ type: "uint8array" }), { output: "prusa" })).rejects.toThrow(
      /No valid 3D model/,
    );
  });
});

describe("the Cura copy", () => {
  it("keeps a multi-part object a group whose parts have their own extruders", async () => {
    const { zip } = await generate(await makeAssemblyZip(), { output: "cura" });
    const xml = await readOut(zip, "3D/3dmodel.model");
    expect(xml).toMatch(/<components>\n {4}<component objectid="\d+"\/>\n {4}<component objectid="\d+"\/>/);
    const extruders = [...xml.matchAll(/<metadata name="cura:extruder_nr">(\d+)<\/metadata>/g)].map((m) => m[1]);
    expect(extruders).toEqual(["2", "0"]);
    expect(xml).toMatch(/<metadata name="cura:wall_line_count">4<\/metadata>/);
    expect(xml).not.toMatch(/paint_color/);
  });

  it("is a project for any printer that puts the designer's print-wide settings on the user's own", async () => {
    const { zip } = await generate(await makeBambuZip(), { output: "cura" });
    expect(JSON.parse(await readOut(zip, "Cura/user-settings.json"))).toEqual({
      global: { layer_height: 0.2, support_structure: "normal", support_type: "everywhere" },
    });
    // Cura's hidden base printer, which every Cura has: a UCP goes on the user's own, an older Cura makes a new one.
    const stack = await readOut(zip, "Cura/thingport.global.cfg");
    expect(stack).toContain("type = machine");
    expect(stack).toContain("7 = fdmprinter");
    expect(stack).toMatch(/0 = empty_user_changes\n1 = empty_quality_changes\n2 = empty_intent\n3 = empty_quality\n/);
    expect(JSON.parse(await readOut(zip, "Cura/fdmprinter.def.json")).metadata.type).toBe("machine");
    expect(await readOut(zip, "Cura/preferences.cfg")).toContain("version = 7");
  });

  it("takes the layer height, adhesion and the supports' kind for the whole print, each on Cura's stack for it", () => {
    expect(
      curaPrintSettings(
        {
          layer_height: "0.16",
          brim_type: "outer_only",
          brim_width: "6",
          enable_support: "1",
          support_type: "tree(auto)",
          support_on_build_plate_only: "1",
        },
        2,
      ),
    ).toEqual({
      global: { layer_height: 0.16, adhesion_type: "brim", support_structure: "tree", support_type: "buildplate" },
      extruder_0: { brim_width: 6 },
      extruder_1: { brim_width: 6 },
    });
    expect(curaPrintSettings({ raft_layers: "3", brim_type: "outer_only" }, 1)).toEqual({
      global: { adhesion_type: "raft" },
    });
    // An automatic brim, no supports and no raft are the user's profile's to decide.
    expect(curaPrintSettings({ brim_type: "auto_brim", enable_support: "0", raft_layers: "0" }, 1)).toEqual({
      global: {},
    });
  });
});

describe("the Bambu layout copy", () => {
  it("retags it, translates its settings' names and leaves everything else as it was", async () => {
    const input = await makeBambuZip();
    const { zip, report } = await generate(input, {
      output: "bambu",
      tag: COMPATIBLE_TAG,
      dropOrcaTag: false,
      dialect: "orca",
    });
    const source = await JSZip.loadAsync(input);
    expect(await readOut(zip, "3D/Objects/object_1.model")).toBe(await readOut(source, "3D/Objects/object_1.model"));
    expect(await readOut(zip, "Metadata/slice_info.config")).toBe("<config/>");
    const root = await readOut(zip, "3D/3dmodel.model");
    expect(root).toMatch(new RegExp(`<metadata name="Application">${COMPATIBLE_TAG}</metadata>`));
    expect(root).toMatch(/<metadata name="Title">Test Cube<\/metadata>/);
    expect(root).toMatch(/p:path="\/3D\/Objects\/object_1.model"/);
    const project = JSON.parse(await readOut(zip, "Metadata/project_settings.config"));
    expect(project.ensure_vertical_shell_thickness).toBe("ensure_all");
    expect(project.printer_settings_id).toBe("Bambu Lab A1 mini 0.4 nozzle");
    const objects = await readOut(zip, "Metadata/model_settings.config");
    expect(objects).toMatch(/key="ensure_vertical_shell_thickness" value="ensure_moderate"/);
    expect(parsePlates(objects)).toHaveLength(1);
    expect(report).toMatchObject({ output: "bambu", retagged: true, translated: true });
  });

  it("drops an OrcaSlicer tag and adds an Application tag a file lacks", () => {
    const head = '<model a="1">\n <metadata name="OrcaSlicer">2.5.0</metadata>\n <metadata name="Title">X</metadata>\n';
    const out = retagModelHead(head, COMPATIBLE_TAG, true);
    expect(out).not.toMatch(/OrcaSlicer/);
    expect(out).toMatch(new RegExp(`<model a="1">\n <metadata name="Application">${COMPATIBLE_TAG}</metadata>`));
  });
});

describe("3MF transforms", () => {
  const TURN = "0 1 0 -1 0 0 0 0 1 0 0 0"; // A quarter turn about Z: x goes to y.
  const SHIFT = "1 0 0 0 1 0 0 0 1 10 0 0";
  const at = (point: number[], matrix: string | number[]) => transformPoint(point, matrix).map((n) => n + 0);

  it("move a point as a row vector, the translation last", () => {
    expect(at([1, 0, 0], "0 1 0 -1 0 0 0 0 1 5 0 0")).toEqual([5, 1, 0]);
    expect(at([0, 1, 0], TURN)).toEqual([-1, 0, 0]);
  });

  it("place a component inside its parent: the component's first, then the parent's", () => {
    const placed = composeTransform(TURN, SHIFT);
    expect(at([0, 0, 0], placed)).toEqual([0, 10, 0]);
    for (const point of [
      [1, 2, 3],
      [-4, 0.5, 7],
    ]) {
      expect(at(point, placed)).toEqual(at(at(point, SHIFT), TURN));
    }
  });

  it("tell a mirroring transform from a turn", () => {
    expect(mirrors("-1 0 0 0 1 0 0 0 1 0 0 0")).toBe(true);
    expect(mirrors(composeTransform(TURN, "1 0 0 0 1 0 0 0 -1 0 0 0"))).toBe(true);
    expect(mirrors(TURN)).toBe(false);
  });
});

describe("XML text", () => {
  it("is read once, so what's written again is escaped once", () => {
    expect(decodeXml("Fish &amp; Chips &lt;3 &#38; &#x26; &quot;x&quot; &apos;")).toBe(`Fish & Chips <3 & & "x" '`);
    expect(decodeXml("&amp;amp; &unknown; &#0;")).toBe("&amp; &unknown; &#0;");
    expect(parseAttrs('name="A &amp; B" value="&lt;5"')).toEqual({ name: "A & B", value: "<5" });
    // XML quotes an attribute either way.
    expect(parseAttrs(`p:path='/3D/Objects/a.model' objectid="1" name='Say "hi" &amp; go'`)).toEqual({
      "p:path": "/3D/Objects/a.model",
      objectid: "1",
      name: 'Say "hi" & go',
    });
    // A name in any letters is read whole, so its value isn't taken for another attribute.
    expect(parseAttrs(`ext:é="transform='x'" objectid="1"`)).toEqual({ "ext:é": "transform='x'", objectid: "1" });
  });

  it("passes over only the declaration unread, an instruction named otherwise left out", () => {
    expect(plainXml('<?xml version="1.0"?><model/>')).toBe('<?xml version="1.0"?><model/>');
    expect(plainXml('<?xml-note <item objectid="5"?><model/>')).toBe("<model/>");
  });

  it("is read in one pass, and what an XML reader refuses is refused however many spans it leaves open", () => {
    expect(plainXml('<a/><!-- <b/> --><![CDATA[<c>]]><?pi x?><d k="1 > 0"/>')).toBe('<a/>&lt;c&gt;<d k="1 > 0"/>');
    // One left open, a tag without its end, and a < inside a tag.
    for (const bad of ["<a/><!-- open", "<a/><![CDATA[ open", "<a/><? open", '<a k="1/>', "<a <b/>", `<a k="<"/>`])
      expect(() => plainXml(bad)).toThrow(/Not XML/);
    const many = `<model>${"<!--".repeat(100_000)}</model>`;
    const started = performance.now();
    expect(() => plainXml(many)).toThrow(/never closed/);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the PrusaSlicer copy's objects", () => {
  it("gives a single mesh a volume, which PrusaSlicer makes the object's geometry of, and tags the 3MF as its own", async () => {
    const { zip } = await generate(await makeBambuZip(), { output: "prusa" });
    expect(volumesOf(await readOut(zip, "Metadata/Slic3r_PE_model.config"))).toEqual([
      { range: "0-1", name: "DesignerPart", volume_type: "ModelPart", extruder: "2" },
    ]);
    expect(await readOut(zip, "3D/3dmodel.model")).toMatch(/<metadata name="slic3rpe:Version3mf">1<\/metadata>/);
    const cura = await generate(await makeBambuZip(), { output: "cura" });
    expect(await readOut(cura.zip, "3D/3dmodel.model")).not.toMatch(/slic3rpe:Version3mf/);
  });

  it("keeps each part what it is, with its own settings, and paints only the printed ones", async () => {
    const ids = ["1", "2", "3", "4", "5"];
    const input = await projectZip({
      root: `<object id="9" type="model"><components>${ids.map((id) => component(id)).join("")}</components></object>`,
      build: `<item objectid="9" transform="1 0 0 0 1 0 0 0 1 50 50 0" printable="1"/>`,
      meshes: ids.map((id, i) => triangleMesh(id, i * 2)).join("\n"),
      objects: `<object id="9"><metadata key="name" value="Box"/><metadata key="extruder" value="2"/>
  <part id="1" subtype="normal_part"><metadata key="name" value="Body"/><metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/><metadata key="source_object_id" value="0"/><metadata key="wall_loops" value="5"/><metadata key="layer_height" value="0.1"/></part>
  <part id="2" subtype="modifier_part"><metadata key="name" value="Dense"/><metadata key="extruder" value="0"/><metadata key="sparse_infill_density" value="100%"/></part>
  <part id="3" subtype="negative_part"><metadata key="name" value="Hole"/></part>
  <part id="4" subtype="support_enforcer"><metadata key="name" value="Enforcer"/></part>
  <part id="5" subtype="support_blocker"><metadata key="name" value="Blocker"/></part>
</object>`,
    });
    const { zip } = await generate(input, { output: "prusa" });
    expect(volumesOf(await readOut(zip, "Metadata/Slic3r_PE_model.config"))).toEqual([
      // A part takes the settings PrusaSlicer keeps per part; the layer height is the whole object's.
      { range: "0-0", name: "Body", volume_type: "ModelPart", extruder: "2", perimeters: "5" },
      { range: "1-1", name: "Dense", volume_type: "ParameterModifier", fill_density: "100%" },
      { range: "2-2", name: "Hole", volume_type: "NegativeVolume" },
      { range: "3-3", name: "Enforcer", volume_type: "SupportEnforcer" },
      { range: "4-4", name: "Blocker", volume_type: "SupportBlocker" },
    ]);
    expect((await readOut(zip, "3D/3dmodel.model")).match(/paint_color=/g)).toHaveLength(1);
  });

  it("numbers a build item among its own model file's, and gives a plate the root file's", async () => {
    // Plate 1 names object 2's first item, plate 2 its second: the root file has one, after another file's.
    const plate = (id: number, object: string, instance: number) =>
      `<plate><metadata key="plater_id" value="${id}"/><model_instance><metadata key="object_id" value="${object}"/>` +
      `<metadata key="instance_id" value="${instance}"/></model_instance></plate>`;
    const input = await projectZip({
      root: triangleMesh("2", 100),
      build: `<item p:path="/3D/Objects/object_1.model" objectid="2" printable="1"/><item objectid="2" printable="1"/>`,
      meshes: triangleMesh("2", 7),
      objects: plate(1, "2", 0) + plate(2, "2", 1),
    });
    const root = await readOut(await JSZip.loadAsync(input), "3D/3dmodel.model");
    expect(parseModelXml(root).buildItems.map((item) => [item.path, item.instanceId])).toEqual([
      ["3D/Objects/object_1.model", 0],
      [null, 0],
    ]);
    // The root file's item on plate 1, the other file's after it on the last: none is plate 2's.
    const { report } = await generate(input, { output: "prusa" });
    expect(report).toMatchObject({ stats: { plates: 1 } });
    // Items naming `2` and `02` are one object's two, as the slicers read the ids: plate 2 keeps the second.
    const padded = await projectZip({
      root: triangleMesh("2", 100),
      build: `<item objectid="2" printable="1"/><item objectid="02" printable="1"/>`,
      meshes: "",
      objects: plate(1, "2", 0) + plate(2, "2", 1),
    });
    const paddedRoot = await readOut(await JSZip.loadAsync(padded), "3D/3dmodel.model");
    expect(parseModelXml(paddedRoot).buildItems.map((item) => item.instanceId)).toEqual([0, 1]);
    expect((await generate(padded, { output: "prusa" })).report).toMatchObject({ stats: { plates: 2 } });
    // Plate 2 names an object 2, which only another file's item places: not that one, which goes on the last plate.
    const elsewhere = await projectZip({
      root: triangleMesh("3", 100),
      build: `<item objectid="3" printable="1"/><item p:path="/3D/Objects/object_1.model" objectid="2" printable="1"/>`,
      meshes: triangleMesh("2", 7),
      objects: plate(1, "3", 0) + plate(2, "2", 0),
    });
    expect((await generate(elsewhere, { output: "prusa" })).report).toMatchObject({ stats: { plates: 1 } });
  });

  it("places a build item's object from the model file it names, and refuses a project placing one it hasn't got", async () => {
    // The root model has an object 1 of its own, at x 100; the first item names object_1.model's, at x 7.
    const input = await projectZip({
      root: triangleMesh("1", 100),
      build: `<item p:path="/3D/Objects/object_1.model" objectid="1" printable="1"/><item objectid="1" printable="1"/>`,
      meshes: triangleMesh("1", 7),
    });
    const { zip } = await generate(input, { output: "prusa" });
    expect(vertices(await readOut(zip, "3D/3dmodel.model")).map(([x]) => x)).toEqual([7, 8, 7, 100, 101, 100]);
    const missing = await projectZip({
      root: triangleMesh("1"),
      build: `<item objectid="1" printable="1"/><item objectid="5" printable="1"/>`,
      meshes: "",
    });
    await expect(generate(missing, { output: "prusa" })).rejects.toThrow(/object 5, which it hasn't got/);
    // An id with a leading zero is the same whole number, as the slicers read it.
    const padded = await projectZip({
      root: triangleMesh("1"),
      build: `<item objectid="01" printable="1"/>`,
      meshes: "",
    });
    const { zip: same } = await generate(padded, { output: "prusa" });
    expect(vertices(await readOut(same, "3D/3dmodel.model"))).toHaveLength(3);
    // An item in a comment isn't one: the slicers skip it.
    const commented = await projectZip({
      root: triangleMesh("1"),
      build: `<!-- <item objectid="5" printable="1"/> --><item objectid="1" printable="1"/>`,
      meshes: "",
    });
    const { zip: kept } = await generate(commented, { output: "prusa" });
    expect(vertices(await readOut(kept, "3D/3dmodel.model"))).toHaveLength(3);
    // Nor is one in a processing instruction, nor another element whose name begins with item.
    const instructed = await projectZip({
      root: triangleMesh("1"),
      build: `<?note <item objectid="5" printable="1"/> ?><item:note objectid="5"/><item objectid="1" printable="1"/>`,
      meshes: "",
    });
    const { zip: noted } = await generate(instructed, { output: "prusa" });
    expect(vertices(await readOut(noted, "3D/3dmodel.model"))).toHaveLength(3);
    // A comment's marks in a CDATA section are text: nothing up to the next comment's end is taken for one.
    const cdata = await projectZip({
      head: '<metadata name="Description"><![CDATA[Fits a <!-- marked slot]]></metadata>',
      root: triangleMesh("1"),
      build: `<!-- <item objectid="5" printable="1"/> --><item objectid="1" printable="1"/>`,
      meshes: "",
    });
    const { zip: text } = await generate(cdata, { output: "prusa" });
    expect(vertices(await readOut(text, "3D/3dmodel.model"))).toHaveLength(3);
    // Nor is a tag in one taken for an element, while its words stay the description's.
    const tagged = await projectZip({
      head: '<metadata name="Description"><![CDATA[Fits <item objectid="5" printable="1"/> too]]></metadata>',
      root: triangleMesh("1"),
      build: `<item objectid="1" printable="1"/>`,
      meshes: "",
    });
    const { zip: described } = await generate(tagged, { output: "prusa" });
    const out = await readOut(described, "3D/3dmodel.model");
    expect(vertices(out)).toHaveLength(3);
    expect(out).toContain("Fits &lt;item objectid=&quot;5&quot; printable=&quot;1&quot;/&gt; too");
    // A ">" in a quoted value doesn't end the item: its transform and model file are both read.
    const quoted = await projectZip({
      root: "",
      build: `<item objectid="4" p:path="/3D/Objects/object_1.model" partnumber="A > B" transform="1 0 0 0 1 0 0 0 1 10 20 0" printable="1"/>`,
      meshes: triangleMesh("4", 7),
    });
    const { zip: placed } = await generate(quoted, { output: "prusa" });
    const placedXml = await readOut(placed, "3D/3dmodel.model");
    expect(vertices(placedXml)).toHaveLength(3);
    expect(placedXml).toMatch(/<item objectid="\d+" transform="1 0 0 0 1 0 0 0 1 10 20 0" printable="1"\/>/);
    // An assembly in another model file is placed whole, and refused with a part it hasn't got, as a build item is.
    const assembly = (parts: string) =>
      projectZip({
        root: "",
        build: `<item p:path="/3D/Objects/object_1.model" objectid="4" printable="1"/>`,
        meshes: `${triangleMesh("1", 7)}${triangleMesh("2", 20)}
  <object id="4" type="model"><components>${parts}</components></object>`,
      });
    const { zip: whole } = await generate(await assembly(component("1") + component("2")), { output: "prusa" });
    expect(vertices(await readOut(whole, "3D/3dmodel.model"))).toHaveLength(6);
    await expect(generate(await assembly(component("1") + component("3")), { output: "prusa" })).rejects.toThrow(
      /object 3 of 3D\/Objects\/object_1\.model, which it hasn't got/,
    );
  });

  it("reads only the model files the project names, as Bambu Studio leaves an unlisted part unread", async () => {
    const withPart = async (input: Uint8Array, text: string) => {
      const zip = await JSZip.loadAsync(input);
      zip.file("3D/Objects/unused.model", text);
      return zip.generateAsync({ type: "uint8array" });
    };
    const broken = `<?xml version="1.0"?>\n<model><!-- never closed <resources/></model>`;
    // A part nothing names, which an XML reader refuses, doesn't stop the copy.
    const unnamed = await withPart(
      await projectZip({ root: triangleMesh("1"), build: `<item objectid="1" printable="1"/>`, meshes: "" }),
      broken,
    );
    const { zip } = await generate(unnamed, { output: "prusa" });
    expect(vertices(await readOut(zip, "3D/3dmodel.model"))).toHaveLength(3);
    // One a build item names is read, and refused as the slicer refuses it.
    const named = await withPart(
      await projectZip({
        root: "",
        build: `<item p:path="/3D/Objects/unused.model" objectid="1" printable="1"/>`,
        meshes: "",
      }),
      broken,
    );
    await expect(generate(named, { output: "prusa" })).rejects.toThrow(/never closed/);
  });

  it("gives an item from another model file its settings row, as the slicer finds it by id alone", async () => {
    const input = await projectZip({
      root: "",
      build: `<item p:path="/3D/Objects/object_1.model" objectid="4" printable="1"/>`,
      meshes: triangleMesh("4", 7),
      objects: `<object id="4"><metadata key="name" value="Extra"/><metadata key="extruder" value="2"/></object>`,
    });
    const { zip } = await generate(input, { output: "prusa" });
    expect(volumesOf(await readOut(zip, "Metadata/Slic3r_PE_model.config"))).toEqual([
      expect.objectContaining({ volume_type: "ModelPart", extruder: "2" }),
    ]);
    // Its one part's row naming another filament doesn't count: Bambu Studio drops a one-volume object's part
    // filament, as the check does.
    const parted = await projectZip({
      root: "",
      build: `<item p:path="/3D/Objects/object_1.model" objectid="4" printable="1"/>`,
      meshes: triangleMesh("4", 7),
      objects: `<object id="4"><metadata key="name" value="Extra"/><metadata key="extruder" value="2"/>
  <part id="4" subtype="normal_part"><metadata key="name" value="Body"/><metadata key="extruder" value="1"/></part></object>`,
    });
    const { zip: partedZip } = await generate(parted, { output: "prusa" });
    expect(volumesOf(await readOut(partedZip, "Metadata/Slic3r_PE_model.config"))).toEqual([
      expect.objectContaining({ volume_type: "ModelPart", extruder: "2" }),
    ]);
    // Its row by the id as Bambu Studio reads it: `01` is the object an item's `1` names.
    const padded = await projectZip({
      root: triangleMesh("01"),
      build: `<item objectid="1" printable="1"/>`,
      meshes: "",
      objects: `<object id="01"><metadata key="name" value="Padded"/><metadata key="extruder" value="2"/></object>`,
    });
    const { zip: paddedZip } = await generate(padded, { output: "prusa" });
    expect(volumesOf(await readOut(paddedZip, "Metadata/Slic3r_PE_model.config"))).toEqual([
      expect.objectContaining({ volume_type: "ModelPart", extruder: "2" }),
    ]);
  });

  it("gives each part its row at its place where two rows share an id, its objects in two model files", async () => {
    const input = await JSZip.loadAsync(
      await projectZip({
        root: `<object id="7" type="model"><components>${component("1")}<component p:path="/3D/Objects/object_2.model" objectid="1"/></components></object>`,
        build: `<item objectid="7" printable="1"/>`,
        meshes: triangleMesh("1"),
        objects: `<object id="7"><metadata key="name" value="Pair"/><metadata key="extruder" value="1"/>
  <part id="1" subtype="normal_part"><metadata key="name" value="A"/><metadata key="extruder" value="1"/></part>
  <part id="1" subtype="normal_part"><metadata key="name" value="B"/><metadata key="extruder" value="2"/></part></object>`,
      }),
    );
    input.file(
      "3D/Objects/object_2.model",
      `<?xml version="1.0"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources>\n${triangleMesh("1", 20)}\n </resources>\n <build/>\n</model>`,
    );
    const { zip } = await generate(await input.generateAsync({ type: "uint8array" }), { output: "prusa" });
    expect(volumesOf(await readOut(zip, "Metadata/Slic3r_PE_model.config")).map((v) => v.extruder)).toEqual(["1", "2"]);
  });

  it("places parts as the 3MF spec turns and moves them, through every wrapper on the way", async () => {
    const input = await projectZip({
      root: `<object id="8" type="model"><components>${component("1", "1 0 0 0 1 0 0 0 1 10 0 0")}</components></object>
  <object id="9" type="model"><components>${component("8", "0 1 0 -1 0 0 0 0 1 0 0 0", false)}${component("2")}</components></object>
  <object id="7" type="model"><components>${component("9", "1 0 0 0 1 0 0 0 1 0 0 5", false)}</components></object>`,
      build: `<item objectid="7" transform="1 0 0 0 1 0 0 0 1 50 50 0" printable="1"/>`,
      meshes: `${triangleMesh("1")}\n${triangleMesh("2", 2)}`,
    });
    const { zip } = await generate(input, { output: "prusa" });
    const xml = await readOut(zip, "3D/3dmodel.model");
    // Mesh 1 moved 10 along x by its wrapper, then turned a quarter: (0,0,0) lands on (0,10,0).
    expect(vertices(xml)).toEqual([
      [0, 10, 0],
      [0, 11, 0],
      [-1, 10, 0],
      [2, 0, 0],
      [3, 0, 0],
      [2, 1, 0],
    ]);
    // The wrapper above the assembly lifts it 5.
    expect(xml).toMatch(/<item objectid="\d+" transform="1 0 0 0 1 0 0 0 1 50 50 5" printable="1"\/>/);
  });

  it("places the parts of an assembly inside another, turned one the same way", async () => {
    const input = await projectZip({
      root: `<object id="10" type="model"><components>${component("1", "1 0 0 0 1 0 0 0 1 10 0 0")}${component("2")}</components></object>
  <object id="9" type="model"><components>${component("10", "0 1 0 -1 0 0 0 0 1 0 0 0", false)}${component("3")}</components></object>`,
      build: `<item objectid="9" printable="1"/>`,
      meshes: `${triangleMesh("1")}\n${triangleMesh("2", 2)}\n${triangleMesh("3", 4)}`,
    });
    const xml = await readOut((await generate(input, { output: "prusa" })).zip, "3D/3dmodel.model");
    expect(vertices(xml)).toEqual([
      [0, 10, 0],
      [0, 11, 0],
      [-1, 10, 0],
      [0, 2, 0],
      [0, 3, 0],
      [-1, 2, 0],
      [4, 0, 0],
      [5, 0, 0],
      [4, 1, 0],
    ]);
  });

  it("composes a single mesh's placement the same way", async () => {
    const input = await projectZip({
      root: `<object id="2" type="model"><components>${component("1", "1 0 0 0 1 0 0 0 1 5 0 0")}</components></object>`,
      build: `<item objectid="2" transform="0 1 0 -1 0 0 0 0 1 100 0 0" printable="1"/>`,
      meshes: triangleMesh("1"),
    });
    const xml = await readOut((await generate(input, { output: "prusa" })).zip, "3D/3dmodel.model");
    expect(xml).toMatch(/<item objectid="\d+" transform="0 1 0 -1 0 0 0 0 1 100 5 0" printable="1"\/>/);
  });

  it("turns a mirrored part's triangles back outward, as PrusaSlicer writes one", async () => {
    const input = await projectZip({
      root: `<object id="9" type="model"><components>${component("1", "-1 0 0 0 1 0 0 0 1 0 0 0")}${component("2")}</components></object>`,
      build: `<item objectid="9" printable="1"/>`,
      meshes: `${triangleMesh("1")}\n${triangleMesh("2", 2)}`,
    });
    const xml = await readOut((await generate(input, { output: "prusa" })).zip, "3D/3dmodel.model");
    const triangles = [...xml.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)].map((m) => m.slice(1, 4));
    expect(triangles).toEqual([
      ["2", "1", "0"],
      ["3", "4", "5"],
    ]);
  });

  it("shares a mesh between objects only while their settings agree", async () => {
    const twoObjects = (second: string) =>
      projectZip({
        root: `<object id="2" type="model"><components>${component("1")}</components></object>
  <object id="3" type="model"><components>${component("1")}</components></object>`,
        build: `<item objectid="2" printable="1"/><item objectid="3" printable="1"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 9 0 0" printable="1"/>`,
        meshes: triangleMesh("1"),
        objects: `<object id="2"><metadata key="name" value="A &amp; B"/><metadata key="wall_loops" value="3"/></object>
  <object id="3"><metadata key="name" value="C"/><metadata key="wall_loops" value="${second}"/></object>`,
      });
    const apart = await generate(await twoObjects("5"), { output: "prusa" });
    const config = await readOut(apart.zip, "Metadata/Slic3r_PE_model.config");
    expect(config.match(/<object id=/g)).toHaveLength(2);
    expect(config).toMatch(/key="perimeters" value="3"[\s\S]*key="perimeters" value="5"/);
    expect(config).toMatch(/key="name" value="A &amp; B"/);
    const items = (xml: string) => [...xml.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1]);
    const [a, b, c] = items(await readOut(apart.zip, "3D/3dmodel.model"));
    expect(a).not.toBe(b);
    expect(b).toBe(c);

    const shared = await generate(await twoObjects("3"), { output: "prusa" });
    expect(new Set(items(await readOut(shared.zip, "3D/3dmodel.model")))).toHaveProperty("size", 1);
  });

  it("decodes the model's text once and leaves out meshes with no triangles", async () => {
    const input = await projectZip({
      head: ' <metadata name="Title">Fish &amp; Chips</metadata>',
      root: `<object id="2" type="model"><components>${component("1")}</components></object>
  <object id="3" type="model"><components>${component("4")}</components></object>`,
      build: `<item objectid="2" printable="1"/><item objectid="3" printable="1"/>`,
      meshes: `${triangleMesh("1")}\n  <object id="4" type="model"><mesh><vertices></vertices><triangles></triangles></mesh></object>`,
    });
    const { zip } = await generate(input, { output: "prusa" });
    const xml = await readOut(zip, "3D/3dmodel.model");
    expect(xml).toMatch(/<metadata name="Title">Fish &amp; Chips<\/metadata>/);
    expect(xml.match(/<item\b/g)).toHaveLength(1);
    expect(volumesOf(await readOut(zip, "Metadata/Slic3r_PE_model.config"))).toHaveLength(1);
  });
});

describe("a project's object rows", () => {
  it("are read from the file's own rows, not one in a comment", () => {
    const rows = parseModelSettings(`<config><object id="4"><metadata key="extruder" value="2"/></object>
<!-- <object id='4'><metadata key='extruder' value='1'/></object> --></config>`);
    expect(rows["4"].extruder).toBe(2);
  });

  it("read each metadata tag whole: a `>` in a value doesn't end it", () => {
    const rows = parseModelSettings(`<config><object id="4"><metadata key="extruder" value="1"/>
<metadata key="name" value="key='extruder' value='2' > note"/></object></config>`);
    expect(rows["4"]).toMatchObject({ extruder: 1, name: "key='extruder' value='2' > note" });
  });

  it("put instances on the file's own plates, not one in a comment", () => {
    const plates = parsePlates(`<config><plate><metadata key="plater_id" value="1"/>
<model_instance><metadata key="object_id" value="4"/><metadata key="instance_id" value="0"/></model_instance></plate>
<!-- <plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="4"/></model_instance></plate> -->
</config>`);
    expect(plates.map((plate) => [plate.id, plate.instances.map((i) => i.objectId)])).toEqual([["1", ["4"]]]);
  });
});

describe("a project's parts", () => {
  it("are what Bambu Studio reads them as: the subtype, unless an older file's metadata names one", () => {
    const parts = parseModelSettings(`<config><object id="9"><metadata key="extruder" value="2"/>
  <part id="1" subtype="modifier_part"/>
  <part id="2" subtype="normal_part"><metadata key="volume_type" value="negative_part"/></part>
  <part id="3"><metadata key="part_type" value="support_blocker"/></part>
  <part id="4" subtype="ParameterModifier"><metadata key="extruder" value="3"/></part>
</object></config>`)["9"].parts;
    expect(parts.map((part) => [part.role, part.extruder])).toEqual([
      ["modifier_part", 2],
      ["negative_part", 2],
      ["support_blocker", 2],
      ["normal_part", 3],
    ]);
  });
});

describe("the Cura copy's parts", () => {
  it("are Cura's mesh types: a modifier and a negative part cut, support volumes say where support goes", async () => {
    const ids = ["1", "2", "3", "4", "5"];
    const input = await projectZip({
      root: `<object id="9" type="model"><components>${ids.map((id) => component(id)).join("")}</components></object>`,
      build: `<item objectid="9" printable="1"/>`,
      meshes: ids.map((id, i) => triangleMesh(id, i * 2)).join("\n"),
      settings: { wall_loops: "2" },
      objects: `<object id="9"><metadata key="name" value="Box"/><metadata key="extruder" value="2"/><metadata key="top_shell_layers" value="6"/>
  <part id="1" subtype="normal_part"><metadata key="name" value="Body"/><metadata key="wall_loops" value="5"/></part>
  <part id="2" subtype="modifier_part"><metadata key="name" value="Dense"/><metadata key="sparse_infill_density" value="100%"/></part>
  <part id="3" subtype="negative_part"><metadata key="name" value="Hole"/></part>
  <part id="4" subtype="support_enforcer"><metadata key="name" value="Enforcer"/></part>
  <part id="5" subtype="support_blocker"><metadata key="name" value="Blocker"/></part>
</object>`,
    });
    const { zip } = await generate(input, { output: "cura" });
    expect(objectMetadata(await readOut(zip, "3D/3dmodel.model"))).toEqual([
      { "cura:wall_line_count": "5", "cura:top_layers": "6", "cura:extruder_nr": "1" },
      {
        "cura:wall_line_count": "2",
        "cura:top_layers": "6",
        "cura:infill_sparse_density": "100",
        "cura:cutting_mesh": "True",
        "cura:extruder_nr": "1",
      },
      {
        "cura:cutting_mesh": "True",
        "cura:wall_line_count": "0",
        "cura:top_layers": "0",
        "cura:bottom_layers": "0",
        "cura:infill_sparse_density": "0",
      },
      { "cura:support_mesh": "True" },
      { "cura:anti_overhang_mesh": "True" },
    ]);
  });
});

describe("adapted3mfFor", () => {
  it("adapts in a worker, caches the copy, falls back to null for a broken file and deletes a plate's copies", async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-adapt-"));
    process.env.FILE_STORAGE = storage;
    const { adapted3mfFor, deleteAdapted3mfs } = await import("../src/services/adapted3mfCache");

    const src = path.join(storage, "model.3mf");
    fs.writeFileSync(src, await makeBambuZip());
    const first = await adapted3mfFor("plate-a", src, { output: "prusa" });
    expect(first).not.toBeNull();
    expect(await readOut(await JSZip.loadAsync(fs.readFileSync(first!)), "3D/3dmodel.model")).toMatch(/Thingport/);
    const mtime = fs.statSync(first!).mtimeMs;
    expect(await adapted3mfFor("plate-a", src, { output: "prusa" })).toBe(first);
    expect(fs.statSync(first!).mtimeMs).toBe(mtime);
    const cura = await adapted3mfFor("plate-a", src, { output: "cura" });
    expect(cura).not.toBe(first);

    const broken = path.join(storage, "broken.3mf");
    fs.writeFileSync(broken, "not a zip");
    expect(await adapted3mfFor("plate-b", broken, { output: "prusa" })).toBeNull();

    await deleteAdapted3mfs("plate-a");
    expect(fs.existsSync(first!)).toBe(false);
    expect(fs.existsSync(cura!)).toBe(false);
    fs.rmSync(storage, { recursive: true, force: true });
  });

  it("keeps nothing of a copy whose plate is deleted while it's made, nor of one made from a file that changed", async () => {
    const { ADAPTED_3MFS } = await import("../src/config");
    const { adapt3mfStatus, adapted3mfFor, deleteAdapted3mfs } = await import("../src/services/adapted3mfCache");
    const plan: AdaptPlan = { output: "prusa" };
    const left = (plateId: string) =>
      (fs.existsSync(ADAPTED_3MFS) ? fs.readdirSync(ADAPTED_3MFS) : []).filter((name) =>
        name.startsWith(`${plateId}.`),
      );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-adapt-src-"));
    try {
      const big = await bigProject();

      const deleted = path.join(dir, "deleted.3mf");
      fs.writeFileSync(deleted, big);
      expect(await adapt3mfStatus("plate-c", deleted, plan)).toBe("preparing");
      await deleteAdapted3mfs("plate-c");
      expect(await adapted3mfFor("plate-c", deleted, plan)).toBeNull();
      expect(left("plate-c")).toEqual([]);

      const changing = path.join(dir, "changing.3mf");
      fs.writeFileSync(changing, big);
      expect(await adapt3mfStatus("plate-d", changing, plan)).toBe("preparing");
      // Changed once the copy is being written, so after it was read.
      await until(() => left("plate-d").some((name) => name.endsWith(".tmp")));
      fs.writeFileSync(changing, await makeBambuZip());
      expect(await adapted3mfFor("plate-d", changing, plan)).toBeNull();
      expect(left("plate-d")).toEqual([]);
      const fresh = await adapted3mfFor("plate-d", changing, plan);
      expect(await readOut(await JSZip.loadAsync(fs.readFileSync(fresh!)), "3D/3dmodel.model")).toMatch(/Test Cube/);
      await deleteAdapted3mfs("plate-d");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("gives the new copy though an older one can't be removed, and leaves that one", async () => {
    const { ADAPTED_3MFS } = await import("../src/config");
    const { ADAPTER_VERSION } = await import("../src/adapter");
    const { adapted3mfFor, deleteAdapted3mfs } = await import("../src/services/adapted3mfCache");
    const plan: AdaptPlan = { output: "prusa" };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-adapt-src-"));
    const older = path.join(ADAPTED_3MFS, `plate-e.${planKey(plan)}.v${ADAPTER_VERSION - 1}.3mf`);
    fs.mkdirSync(ADAPTED_3MFS, { recursive: true });
    fs.writeFileSync(older, "older copy");
    const realRm = fsPromises.rm;
    const rm = vi.spyOn(fsPromises, "rm").mockImplementation(async (target, options) => {
      if (String(target) === older) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      return realRm(target, options);
    });
    try {
      const src = path.join(dir, "model.3mf");
      fs.writeFileSync(src, await makeBambuZip());
      const copy = await adapted3mfFor("plate-e", src, plan);
      expect(copy).not.toBeNull();
      expect(fs.existsSync(copy!)).toBe(true);
      expect(fs.existsSync(older)).toBe(true);
    } finally {
      rm.mockRestore();
      await deleteAdapted3mfs("plate-e");
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

/** A project of one mesh with `triangles` triangles, whose copy takes a while (about a second). */
async function bigProject(triangles = 150_000): Promise<Uint8Array> {
  const vertexList: string[] = [];
  const triangleList: string[] = [];
  for (let i = 0; i < triangles + 2; i++) vertexList.push(`<vertex x="${i}" y="${i % 7}" z="${i % 3}"/>`);
  for (let i = 0; i < triangles; i++) triangleList.push(`<triangle v1="${i}" v2="${i + 1}" v3="${i + 2}"/>`);
  return projectZip({
    root: `<object id="2" type="model"><components>${component("1")}</components></object>`,
    build: `<item objectid="2" printable="1"/>`,
    meshes: `<object id="1" type="model"><mesh><vertices>${vertexList.join("")}</vertices><triangles>${triangleList.join("")}</triangles></mesh></object>`,
  });
}

async function until(check: () => boolean, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
