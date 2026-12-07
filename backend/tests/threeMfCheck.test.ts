import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { paintShares, paintStates } from "../src/adapter/paint";
import { readBambuPackage } from "../src/adapter/readers/bambuProject";
import { makerworldThreeMfRules as RULES } from "../src/providers/makerworld/threeMfRules";
import { crealitycloudThreeMfRules } from "../src/providers/crealitycloud/threeMfRules";
import { nexprintThreeMfRules } from "../src/providers/nexprint/threeMfRules";
import { qidimakerThreeMfRules } from "../src/providers/qidimaker/threeMfRules";
import { voxelshareThreeMfRules } from "../src/providers/voxelshare/threeMfRules";
import { eufymakeThreeMfRules } from "../src/providers/eufymake/threeMfRules";
import { mainFilament, plateBuild } from "../src/services/threeMfCheck/prusaCopy";
import { checkThreeMf, fixThreeMf } from "../src/services/threeMfCheck";
import { runThreeMfCheck } from "../src/services/threeMfCheck/check";
import { solidsOverlap } from "../src/services/threeMfCheck/overlap";
import type { ThreeMfRules } from "../src/services/threeMfCheck/types";
import { invertTransform, rangeSettingPlaces } from "../src/services/threeMfCheck/merge";
import { plateFootprint } from "../src/services/threeMfCheck/footprint";
import {
  attrValue,
  readLayout,
  withAttr,
  withoutComments,
  type Box2,
  type Box3,
  type LayoutItem,
} from "../src/services/threeMfCheck/layout";
import {
  placeTower,
  towerClear,
  towerFootprint,
  towerSettings,
  towerSize,
} from "../src/services/threeMfCheck/wipeTower";

// Pure: no database. 3MFs a site would turn down, what the check says of each, and the copy it makes.

type Vec3 = [number, number, number];
type MeshSpec = { vertices: Vec3[]; triangles: [number, number, number][] };

/** A closed box standing on z = 0, its corners given. */
function box([x0, y0]: [number, number], [x1, y1]: [number, number], height: number, z0 = 0): MeshSpec {
  const vertices = [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [
    i & 1 ? x1 : x0,
    i & 2 ? y1 : y0,
    i & 4 ? z0 + height : z0,
  ]);
  // prettier-ignore
  const triangles: [number, number, number][] = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
  return { vertices, triangles };
}

/** Several closed meshes as one. */
function joined(...meshes: MeshSpec[]): MeshSpec {
  const out: MeshSpec = { vertices: [], triangles: [] };
  for (const mesh of meshes) {
    const at = out.vertices.length;
    out.vertices.push(...mesh.vertices);
    out.triangles.push(...mesh.triangles.map(([a, b, c]): [number, number, number] => [a + at, b + at, c + at]));
  }
  return out;
}

/** A square frame around the origin: `outer` wide, a hole `inner` wide. */
function frame(outer: number, inner: number, height: number): MeshSpec {
  const [o, i] = [outer / 2, inner / 2];
  return joined(
    box([-o, -o], [-i, o], height),
    box([i, -o], [o, o], height),
    box([-i, -o], [i, -i], height),
    box([-i, i], [i, o], height),
  );
}

const meshXml = ({ vertices, triangles }: MeshSpec, paint?: string) =>
  `<mesh><vertices>${vertices.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices><triangles>${triangles
    .map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"${paint ? ` paint_color="${paint}"` : ""}/>`)
    .join("")}</triangles></mesh>`;

type PartSpec = { name: string; mesh: MeshSpec; extruder?: number; settings?: Record<string, string> };
type ObjectSpec = {
  name: string;
  /** Its one part's mesh, or its parts. */
  mesh?: MeshSpec;
  parts?: PartSpec[];
  extruder?: number;
  settings?: Record<string, string>;
  /** Every triangle painted so. */
  paint?: string;
  /** Its parts' rows in model_settings.config in the reverse of their components' order. */
  rowsReversed?: boolean;
  /** Made of another object (by its place in `objects`), moved this far along X, rather than a mesh of its own. */
  of?: { object: number; dx: number };
};
/** A build item: the object (by its place in `objects`), where its origin goes on the plate, and the plate. */
type ItemSpec = { object: number; at: [number, number]; plate?: number };

const P1S_SETTINGS = {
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
  bed_exclude_area: ["0x0", "18x0", "18x28", "0x28"],
  enable_prime_tower: "1",
  wipe_tower_x: ["165", "165"],
  wipe_tower_y: ["200", "200"],
};

/** The P1S's settings with a third filament, for a part on filament 3. */
const THREE_FILAMENTS = {
  ...P1S_SETTINGS,
  filament_settings_id: Array.from({ length: 3 }, () => "Bambu PLA Basic @BBL X1C"),
  filament_colour: ["#FF0000", "#00FF00", "#0000FF"],
  filament_type: ["PLA", "PLA", "PLA"],
};

const BED_STRIDE = 256 * 1.2;

/** A Bambu Studio project as it writes one: each object's meshes in its own file, components of the object. */
async function bambuProject(options: {
  objects: ObjectSpec[];
  items: ItemSpec[];
  settings?: Record<string, unknown>;
  app?: string;
  plates?: number;
  files?: Record<string, string>;
  /** How the build items quote their attributes. */
  quoting?: "single" | "spaced";
}): Promise<Uint8Array> {
  const zip = new JSZip();
  const { objects, items } = options;
  const objectId = (i: number) => 2 * i + 2;
  // One part keeps the id Bambu Studio would give it; several get their own.
  const meshIds = (i: number) => {
    const parts = objects[i].parts;
    return parts ? parts.map((_, k) => 100 * (i + 1) + k) : [2 * i + 1];
  };
  const partsOf = (object: ObjectSpec): PartSpec[] =>
    object.parts ?? [{ name: object.name, mesh: object.mesh!, extruder: undefined }];
  objects.forEach((object, i) => {
    if (object.of) return;
    const meshes = partsOf(object)
      .map((part, k) => `<object id="${meshIds(i)[k]}" type="model">${meshXml(part.mesh, object.paint)}</object>`)
      .join("");
    zip.file(
      `3D/Objects/object_${i + 1}.model`,
      `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${meshes}</resources><build/></model>`,
    );
  });
  const components = (object: ObjectSpec, i: number) =>
    object.of
      ? `<component objectid="${objectId(object.of.object)}" transform="1 0 0 0 1 0 0 0 1 ${object.of.dx} 0 0"/>`
      : meshIds(i)
          .map(
            (id, k) =>
              `<component p:path="/3D/Objects/object_${i + 1}.model" objectid="${id}" p:UUID="000${k}000${i}-b206-40ff-9872-83e8017abed1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`,
          )
          .join("");
  const plates = options.plates ?? 1;
  const attr = (name: string, value: string) =>
    options.quoting === "single"
      ? `${name}='${value}'`
      : options.quoting === "spaced"
        ? `${name} = "${value}"`
        : `${name}="${value}"`;
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">${options.app ?? "BambuStudio-02.03.00.70"}</metadata>
 <resources>
${objects
  .map(
    (object, i) =>
      `  <object id="${objectId(i)}" p:UUID="0000000${i}-61cb-4c03-9d28-80fed5dfa1dc" type="model"><components>${components(object, i)}</components></object>`,
  )
  .join("\n")}
 </resources>
 <build>
${items
  .map(({ object, at: [x, y], plate = 1 }) => {
    const [ox, oy] = [((plate - 1) % 2) * BED_STRIDE, -Math.floor((plate - 1) / 2) * BED_STRIDE];
    return `  <item ${attr("objectid", String(objectId(object)))} ${attr("transform", `1 0 0 0 1 0 0 0 1 ${x + ox} ${y + oy} 0`)} ${attr("printable", "1")}/>`;
  })
  .join("\n")}
 </build>
</model>`,
  );
  const meta = (key: string, value: unknown) => `<metadata key="${key}" value="${value}"/>`;
  const seen = new Map<number, number>();
  const instances = items.map(({ object, plate = 1 }) => {
    const instance = seen.get(object) ?? 0;
    seen.set(object, instance + 1);
    return {
      plate,
      xml: `<model_instance>${meta("object_id", objectId(object))}${meta("instance_id", instance)}${meta("identify_id", 100 + instance)}</model_instance>`,
    };
  });
  const rowsOf = (object: ObjectSpec, i: number) => {
    const source = object.of ? object.of.object : i;
    const rows = partsOf(objects[source]).map(
      (part, k) =>
        `<part id="${meshIds(source)[k]}" subtype="normal_part">${meta("name", part.name)}${
          part.extruder ? meta("extruder", part.extruder) : ""
        }${meta("matrix", "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1")}${Object.entries(part.settings ?? {})
          .map(([key, value]) => meta(key, value))
          .join("")}</part>`,
    );
    return (object.rowsReversed ? rows.toReversed() : rows).join("");
  };
  zip.file(
    "Metadata/model_settings.config",
    `<?xml version="1.0" encoding="UTF-8"?>
<config>
${objects
  .map(
    (object, i) =>
      `<object id="${objectId(i)}">${meta("name", object.name)}${meta("extruder", object.extruder ?? 1)}${Object.entries(
        object.settings ?? {},
      )
        .map(([key, value]) => meta(key, value))
        .join("")}${rowsOf(object, i)}</object>`,
  )
  .join("\n")}
${Array.from(
  { length: plates },
  (_, p) =>
    `<plate>${meta("plater_id", p + 1)}${meta("plater_name", "")}${instances
      .filter((inst) => inst.plate === p + 1)
      .map((inst) => inst.xml)
      .join("")}</plate>`,
).join("\n")}
</config>`,
  );
  zip.file("Metadata/project_settings.config", JSON.stringify(options.settings ?? P1S_SETTINGS));
  for (const [name, text] of Object.entries(options.files ?? {})) zip.file(name, text);
  return zip.generateAsync({ type: "uint8array" });
}

const coin = (extruder = 1) => ({ name: "Coin", mesh: box([-20, -20], [20, 20], 2), extruder });
// Sunk into the coin's top, as an inlay modelled as its own body is.
const logo = (extruder = 2) => ({ name: "Logo", mesh: box([-8, -8], [8, 8], 1, 1.4), extruder });

async function fixed(bytes: Uint8Array, options = {}) {
  const run = await runThreeMfCheck(bytes, RULES, options);
  const copy = run.zip ? await run.zip.generateAsync({ type: "uint8array" }) : null;
  return { ...run.result, copy };
}

async function settingsOf(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  return JSON.parse(await zip.file("Metadata/project_settings.config")!.async("string")) as Record<string, unknown>;
}

function boundsOf(item: LayoutItem, part: number): Box3 {
  const { mesh, matrix: t } = item.parts[part];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const [x, y, z] = [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]];
    const p = [
      x * t[0] + y * t[3] + z * t[6] + t[9],
      x * t[1] + y * t[4] + z * t[7] + t[10],
      x * t[2] + y * t[5] + z * t[8] + t[11],
    ];
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p[a]);
      max[a] = Math.max(max[a], p[a]);
    }
  }
  return { min, max };
}

function expectBox(actual: Box3, expected: Box3) {
  for (let a = 0; a < 3; a++) {
    expect(actual.min[a]).toBeCloseTo(expected.min[a], 4);
    expect(actual.max[a]).toBeCloseTo(expected.max[a], 4);
  }
}

describe("3MF check for publishing", () => {
  it("makes objects printing into each other one object, places the wipe tower and names the nozzle variant", async () => {
    const { printer_variant: _variant, wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    const bytes = await bambuProject({
      objects: [coin(), logo(), { name: "Token", mesh: box([-10, -10], [10, 10], 2) }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
        { object: 2, at: [60, 180] },
      ],
      settings,
    });
    const { printer, needsPrinter, issues, copy } = await fixed(bytes);

    expect(printer).toEqual({ id: "bambulab-p1s", nozzle: "0.4" });
    expect(needsPrinter).toBe(false);
    expect(issues).toEqual([
      { check: "nozzle", problem: "no-nozzle", plate: null, fix: "set-nozzle" },
      {
        check: "overlapping-objects",
        problem: "overlapping-objects",
        plate: 1,
        objects: ["Coin", "Logo"],
        fix: "merge-objects",
      },
      { check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" },
    ]);
    expect(copy).not.toBeNull();

    // The copy: the coin's object holds the logo as a second part on its own filament, the token as it was.
    const zip = await JSZip.loadAsync(copy!);
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    expect(model.match(/<item /g)).toHaveLength(2);
    const config = await zip.file("Metadata/model_settings.config")!.async("string");
    const merged = config.match(/<object id="2">[\s\S]*?<\/object>/)![0];
    expect(
      [...merged.matchAll(/<part id="(\d+)"[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => [m[1], m[2]]),
    ).toEqual([
      ["1", "1"],
      ["3", "2"],
    ]);
    expect(config).not.toMatch(/<object id="4">/);
    expect(config.match(/<model_instance>/g)).toHaveLength(2);

    // Each part prints where it did.
    const layout = await readLayout(await readBambuPackage(zip));
    const [one, token] = layout.plates[0].items;
    expect(one.parts).toHaveLength(2);
    expectBox(boundsOf(one, 0), { min: [100, 100, 0], max: [140, 140, 2] });
    expectBox(boundsOf(one, 1), { min: [112, 112, 1.4], max: [128, 128, 2.4] });
    expect(token.bounds).toEqual({ min: [50, 170, 0], max: [70, 190, 2] });

    // The tower: on the bed, off its corner nothing prints on, clear of both objects.
    const out = await settingsOf(copy!);
    expect(out.printer_variant).toBe("0.4");
    const [x, y] = [Number((out.wipe_tower_x as string[])[0]), Number((out.wipe_tower_y as string[])[0])];
    const [width, depth] = towerSize({ boxes: [], filaments: 2, height: 2.4 }, towerSettings(out));
    const tower = { minX: x - 3, minY: y - 3, maxX: x + width + 3, maxY: y + depth + 3 };
    expect(tower.minX).toBeGreaterThanOrEqual(0);
    expect(tower.maxX).toBeLessThanOrEqual(256);
    expect(tower.maxY).toBeLessThanOrEqual(256);
    for (const taken of [
      { minX: 100, minY: 100, maxX: 140, maxY: 140 },
      { minX: 50, minY: 170, maxX: 70, maxY: 190 },
      { minX: 0, minY: 0, maxX: 18, maxY: 28 },
    ])
      expect(
        tower.maxX <= taken.minX || tower.minX >= taken.maxX || tower.maxY <= taken.minY || tower.minY >= taken.maxY,
      ).toBe(true);

    // Checked again, the copy needs nothing.
    expect((await fixed(copy!)).issues).toEqual([]);
  });

  it("counts an inlay sitting in its pocket as an object of its own, which the slicer lowers into the coin", async () => {
    // The pocket fits the inlay exactly, so as placed they only touch; the slicer prints each object from the bed up.
    const pocketed = joined(
      box([-20, -20], [20, 20], 1.5),
      // The rim around the pocket.
      box([-20, -20], [-8, 20], 0.4, 1.5),
      box([8, -20], [20, 20], 0.4, 1.5),
      box([-8, -20], [8, -8], 0.4, 1.5),
      box([-8, 8], [8, 20], 0.4, 1.5),
    );
    const bytes = await bambuProject({
      objects: [
        { name: "Coin", mesh: pocketed, extruder: 1 },
        { name: "Inlay", mesh: box([-8, -8], [8, 8], 0.8, 1.5), extruder: 2 },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues).toEqual([
      {
        check: "overlapping-objects",
        problem: "overlapping-objects",
        plate: 1,
        objects: ["Coin", "Inlay"],
        fix: "merge-objects",
      },
    ]);
    // One object, the inlay a part of it where it was: in the pocket.
    const [item] = (await readLayout(await readBambuPackage(await JSZip.loadAsync(copy!)))).plates[0].items;
    expect(item.lift).toBe(0);
    expectBox(boundsOf(item, 1), { min: [112, 112, 1.5], max: [128, 128, 2.3] });
  });

  it("leaves apart objects that share their bounds without printing into each other", async () => {
    const bytes = await bambuProject({
      objects: [
        { name: "Frame", mesh: frame(60, 30, 10) },
        { name: "Cube", mesh: box([-5, -5], [5, 5], 10) },
      ],
      items: [
        { object: 0, at: [128, 128] },
        { object: 1, at: [128, 128] },
      ],
    });
    expect(await fixed(bytes)).toEqual({
      printer: { id: "bambulab-p1s", nozzle: "0.4" },
      needsPrinter: false,
      issues: [],
      copy: null,
    });
  });

  it("leaves to the slicer what Thingport can't fix, and makes no copy", async () => {
    const own = await bambuProject({
      objects: [coin(), { ...logo(), settings: { wall_loops: "3" } }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
    });
    const kept = await fixed(own);
    expect(kept.issues).toEqual([
      { check: "overlapping-objects", problem: "overlapping-objects", plate: 1, objects: ["Coin", "Logo"], fix: null },
    ]);
    expect(kept.copy).toBeNull();

    const off = await bambuProject({
      objects: [coin(), { name: "Corner", mesh: box([-4, -4], [4, 4], 2), extruder: 1 }],
      items: [
        { object: 0, at: [250, 120] },
        { object: 1, at: [10, 10] },
      ],
    });
    expect((await fixed(off)).issues).toEqual([
      { check: "off-bed", problem: "off-bed", plate: 1, objects: ["Coin", "Corner"], fix: null },
    ]);

    const sliced = new JSZip();
    sliced.file("3D/3dmodel.model", "<model/>");
    sliced.file("Metadata/plate_1.gcode", "G28");
    expect((await fixed(await sliced.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "sliced", problem: "sliced", plate: null, fix: null },
    ]);

    const plain = new JSZip();
    plain.file(
      "3D/3dmodel.model",
      `<model><resources><object id="1">${meshXml(box([0, 0], [5, 5], 5))}</object></resources><build><item objectid="1"/></build></model>`,
    );
    expect((await fixed(await plain.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "not-a-project", plate: null, fix: null },
    ]);
  });

  it("moves a wipe tower that would print into an object", async () => {
    const bytes = await bambuProject({
      objects: [coin(1), { name: "Badge", mesh: box([-10, -10], [10, 10], 2), extruder: 2 }],
      items: [
        { object: 0, at: [180, 210] },
        { object: 1, at: [60, 60] },
      ],
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues).toEqual([{ check: "wipe-tower", problem: "tower-in-the-way", plate: 1, fix: "place-tower" }]);
    const out = await settingsOf(copy!);
    expect((out.wipe_tower_x as string[])[0]).not.toBe("165");
    expect((await fixed(copy!)).issues).toEqual([]);
  });

  it("renumbers the instances and per-object files of what stays when objects merge", async () => {
    // The logo comes first in the build, so the objects after it move up a place once it's part of the coin.
    const bytes = await bambuProject({
      objects: [coin(), logo(), { name: "Token", mesh: box([-10, -10], [10, 10], 2) }],
      items: [
        { object: 1, at: [120, 120] },
        { object: 0, at: [120, 120] },
        { object: 2, at: [60, 180] },
        { object: 0, at: [120, 120], plate: 2 },
      ],
      plates: 2,
      files: { "Metadata/layer_heights_profile.txt": "object_id= 3|0;0.2;2;0.1\n" },
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues.map((issue) => [issue.check, issue.plate, issue.fix])).toEqual([
      ["overlapping-objects", 1, "merge-objects"],
    ]);
    const zip = await JSZip.loadAsync(copy!);
    // The coin has another instance, so the merged one is a new object, in the coin's place in the build.
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    expect([...model.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1])).toEqual(["7", "6", "2"]);
    expect(await zip.file("Metadata/layer_heights_profile.txt")!.async("string")).toBe("object_id=2|0;0.2;2;0.1\n");
    const config = await zip.file("Metadata/model_settings.config")!.async("string");
    const plates = config.match(/<plate>[\s\S]*?<\/plate>/g)!;
    const instancesOf = (plate: string) =>
      [...plate.matchAll(/key="object_id" value="(\d+)"\/><metadata key="instance_id" value="(\d+)"/g)].map(
        (m) => `${m[1]}:${m[2]}`,
      );
    expect(instancesOf(plates[0])).toEqual(["7:0", "6:0"]);
    expect(instancesOf(plates[1])).toEqual(["2:0"]);
    expect((await fixed(copy!)).issues).toEqual([]);
  });

  it.each([
    ["Creality Cloud", crealitycloudThreeMfRules, "creality-k1c"],
    ["NexPrint", nexprintThreeMfRules, "elegoo-centauricarbon"],
    ["QIDI Maker", qidimakerThreeMfRules, "qidi-q1pro"],
    ["VoxelShare", voxelshareThreeMfRules, "flashforge-adventurer5m"],
  ] as const)(
    "merges a logo printed as an object of its own into the coin for %s, on its printer",
    async (_, rules, id) => {
      const printer = { printer: { id, nozzle: "0.4" } };
      const bytes = await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      });
      const run = await runThreeMfCheck(bytes, rules, printer);
      expect(run.result.issues.map((issue) => [issue.check, issue.fix])).toEqual([
        ["project", "retarget"],
        ["overlapping-objects", "merge-objects"],
      ]);
      const copy = await run.zip!.generateAsync({ type: "uint8array" });
      const model = await (await JSZip.loadAsync(copy)).file("3D/3dmodel.model")!.async("string");
      expect(model.match(/<item /g)).toHaveLength(1);
      expect((await runThreeMfCheck(copy, rules, printer)).result.issues).toEqual([]);
    },
  );

  it("takes the nozzle a project names over another size its printer preset's name gives", async () => {
    // A name can be sized from another slicer's preset of it ("Creality Ender-3" is PrusaSlicer's 0.4 and the Orca
    // slicers' model): what the project's own settings name is its nozzle.
    const p1s = (nozzle: string | null) =>
      bambuProject({
        objects: [coin()],
        items: [{ object: 0, at: [128, 128] }],
        settings: {
          ...P1S_SETTINGS,
          nozzle_diameter: nozzle === null ? undefined : [nozzle],
          printer_variant: nozzle ?? undefined,
        },
      });
    expect((await fixed(await p1s("0.6"))).printer).toEqual({ id: "bambulab-p1s", nozzle: "0.6" });
    // Naming none, it's the name's.
    expect((await fixed(await p1s(null))).printer).toEqual({ id: "bambulab-p1s", nozzle: "0.4" });
  });

  it("names Bambu Studio as the app of an OrcaSlicer project", async () => {
    const bytes = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [128, 128] }],
      app: "OrcaSlicer-2.3.0",
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues).toEqual([{ check: "project", problem: "other-app", plate: null, fix: "retag" }]);
    const model = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
    expect(model).toMatch(/<metadata name="Application">BambuStudio-/);
  });

  it("puts a project for another printer, or on the user's own preset, on Bambu's preset for the printer", async () => {
    const k1c = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [110, 110] }],
      settings: {
        ...P1S_SETTINGS,
        printer_settings_id: "Creality K1C 0.4 nozzle",
        printer_model: "Creality K1C",
        printable_area: ["0x0", "220x0", "220x220", "0x220"],
      },
    });
    expect(await fixed(k1c)).toEqual({
      printer: null,
      needsPrinter: true,
      issues: [{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }],
      copy: null,
    });
    const forP1S = await fixed(k1c, { printer: { id: "bambulab-p1s", nozzle: "0.4" } });
    expect(forP1S.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
    const out = await settingsOf(forP1S.copy!);
    expect(out.printer_settings_id).toBe("Bambu Lab P1S 0.4 nozzle");
    expect(out.printer_variant).toBe("0.4");
    expect((await fixed(forP1S.copy!)).issues).toEqual([]);

    const mine = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [128, 128] }],
      settings: { ...P1S_SETTINGS, printer_settings_id: "My P1S" },
    });
    const own = await fixed(mine);
    expect(own.issues).toEqual([{ check: "project", problem: "custom-printer", plate: null, fix: "retarget" }]);
    expect((await settingsOf(own.copy!)).printer_settings_id).toBe("Bambu Lab P1S 0.4 nozzle");
  });

  it("converts a PrusaSlicer project once a printer is picked", async () => {
    const zip = new JSZip();
    zip.file(
      "3D/3dmodel.model",
      `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
 <metadata name="slic3rpe:Version3mf">1</metadata>
 <metadata name="Application">PrusaSlicer-2.9.2+win64</metadata>
 <resources><object id="1" type="model">${meshXml(box([-10, -10], [10, 10], 5))}</object></resources>
 <build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 125 105 0" printable="1"/></build>
</model>`,
    );
    zip.file(
      "Metadata/Slic3r_PE.config",
      '; bed_shape = 0x0,250x0,250x210,0x210\n; filament_colour = #FF8000\n; filament_settings_id = "Prusament PLA"\n; filament_type = PLA\n; layer_height = 0.2\n; nozzle_diameter = 0.4\n; printer_model = MK4S\n; printer_settings_id = Original Prusa MK4S 0.4 nozzle\n; print_settings_id = 0.20mm SPEED @MK4S 0.4\n',
    );
    zip.file(
      "Metadata/Slic3r_PE_model.config",
      `<?xml version="1.0" encoding="UTF-8"?><config><object id="1" instances_count="1"><metadata type="object" key="name" value="Block"/><volume firstid="0" lastid="11"><metadata type="volume" key="name" value="Block"/></volume></object></config>`,
    );
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect((await fixed(bytes)).needsPrinter).toBe(true);
    const converted = await fixed(bytes, { printer: { id: "bambulab-p1s", nozzle: "0.4" } });
    expect(converted.issues[0]).toEqual({ check: "project", problem: "other-slicer", plate: null, fix: "convert" });
    const out = await settingsOf(converted.copy!);
    expect(out.printer_settings_id).toBe("Bambu Lab P1S 0.4 nozzle");
    // Bambu Studio's command line stops dead on a project naming no nozzle, which a converted one doesn't.
    expect(out.nozzle_diameter).toEqual(["0.4"]);
    expect((await fixed(converted.copy!)).issues).toEqual([]);
  });

  it("tests each no-print rectangle against what's printed there, by its outline", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    const bytes = await bambuProject({
      objects: [
        // Over the first rectangle with none of its corners in it.
        { name: "Cover", mesh: box([-20, -20], [20, 20], 2) },
        // Between the two, where a box around both would be.
        { name: "Between", mesh: box([-10, -10], [10, 10], 2) },
      ],
      items: [
        { object: 0, at: [110, 110] },
        { object: 1, at: [160, 160] },
      ],
      settings: {
        ...settings,
        bed_exclude_area: ["100x100", "120x100", "120x120", "100x120", "200x200", "220x200", "220x220", "200x220"],
      },
    });
    expect((await fixed(bytes)).issues).toEqual([
      { check: "off-bed", problem: "off-bed", plate: 1, objects: ["Cover"], fix: null },
    ]);
  });

  it("reports a 3MF whose build prints nothing", async () => {
    const bytes = await bambuProject({ objects: [coin()], items: [] });
    expect((await fixed(bytes)).issues).toEqual([{ check: "project", problem: "unreadable", plate: null, fix: null }]);
  });

  it("doesn't merge objects that would then print taller than the printer", async () => {
    // Apart, the slicer lowers the body onto the bed; as one object it stays on the base, 11 mm up.
    const bytes = await bambuProject({
      objects: [
        { name: "Base", mesh: box([-20, -20], [20, 20], 9) },
        { name: "Body", mesh: box([-5, -5], [5, 5], 3, 8) },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
      settings: { ...P1S_SETTINGS, printable_height: "10" },
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues).toEqual([
      { check: "overlapping-objects", problem: "overlapping-objects", plate: 1, objects: ["Base", "Body"], fix: null },
    ]);
    expect(copy).toBeNull();
  });

  it("reads build items however they quote their attributes", async () => {
    expect(attrValue(` objectid='2' transform = "1 0 0"`, "objectid")).toBe("2");
    expect(attrValue(` objectid='2' transform = "1 0 0"`, "transform")).toBe("1 0 0");
    for (const quoting of ["single", "spaced"] as const) {
      const bytes = await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
        quoting,
      });
      const { issues, copy } = await fixed(bytes);
      expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
      const model = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
      const items = model.match(/<item\b[^>]*>/g)!;
      expect(items).toHaveLength(1);
      expect(items[0].match(/objectid/g)).toHaveLength(1);
    }
  });

  it("counts every filament a split triangle is painted in", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    // "8442": a triangle split into pieces on filaments 1 and 2, mostly 1.
    const bytes = await bambuProject({
      objects: [{ name: "Painted", mesh: box([-10, -10], [10, 10], 2), paint: "8442" }],
      items: [{ object: 0, at: [120, 120] }],
      settings,
    });
    expect((await fixed(bytes)).issues).toEqual([
      { check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" },
    ]);
  });

  it("keeps each joining object's parts on their own filaments when its rows are out of order", async () => {
    const bytes = await bambuProject({
      objects: [
        coin(),
        {
          name: "Badge",
          parts: [
            { name: "Left", mesh: box([-8, -8], [0, 8], 1, 1.4), extruder: 2 },
            { name: "Right", mesh: box([0, -8], [8, 8], 1, 1.4), extruder: 3 },
          ],
          rowsReversed: true,
        },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
      settings: THREE_FILAMENTS,
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    // The merged object prints in all three, read back as the slicer reads it.
    const layout = await readLayout(await readBambuPackage(await JSZip.loadAsync(copy!)));
    expect([...layout.plates[0].items[0].filaments].toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
    const config = await (await JSZip.loadAsync(copy!)).file("Metadata/model_settings.config")!.async("string");
    const merged = config.match(/<object id="2">[\s\S]*?<\/object>/)![0];
    expect(
      [...merged.matchAll(/<part id="(\d+)"[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => [m[1], m[2]]),
    ).toEqual([
      ["1", "1"],
      ["200", "2"],
      ["201", "3"],
    ]);
  });

  it("keeps an object that another one is made of when it joins a third", async () => {
    const bytes = await bambuProject({
      objects: [coin(), logo(), { name: "Twin", of: { object: 1, dx: 80 } }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
        { object: 2, at: [20, 200] },
      ],
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues.map((issue) => [issue.problem, issue.objects])).toEqual([["overlapping-objects", ["Coin", "Logo"]]]);
    const zip = await JSZip.loadAsync(copy!);
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    // The logo's object stays for the twin, made of it, though the logo itself is now part of the coin.
    expect(model).toMatch(/<object id="4"/);
    const layout = await readLayout(await readBambuPackage(zip));
    expect(layout.plates[0].items.map((item) => [item.name, item.parts.length])).toEqual([
      ["Coin", 2],
      ["Twin", 1],
    ]);
    expect((await fixed(copy!)).issues).toEqual([]);
  });

  it("joins an object's overlapping parts before testing it against another", async () => {
    // Read together by the even-odd rule, the parts' shared middle would be a hole, and the pin in it unseen.
    const bytes = await bambuProject({
      objects: [
        {
          name: "Bar",
          parts: [
            { name: "Left", mesh: box([0, 0], [10, 10], 2) },
            { name: "Right", mesh: box([4, 0], [14, 10], 2) },
          ],
        },
        { name: "Pin", mesh: box([5, 2], [9, 8], 2) },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(bytes)).issues).toEqual([
      {
        check: "overlapping-objects",
        problem: "overlapping-objects",
        plate: 1,
        objects: ["Bar", "Pin"],
        fix: "merge-objects",
      },
    ]);
  });

  it("sizes and places a tower as the slicer does: its brim, its turn and room for a bigger one", () => {
    const bed = { minX: 0, minY: 0, maxX: 256, maxY: 256 };
    const empty = (size: number) =>
      plateFootprint({ items: [], origin: [0, 0] }, { minX: 0, minY: 0, maxX: size, maxY: size }, []);
    const plate = { footprint: empty(256), filaments: 2, height: 50 };
    const base = towerSettings({ layer_height: "0.2", prime_tower_rib_wall: "0" });
    const [width, depth] = towerSize(plate, base);
    // No brim where it's 0; one by the tower's height where it's negative (4 mm at 50 mm).
    expect(towerFootprint(plate, { ...base, brim: 0 }, 100, 100)).toEqual({
      minX: 100,
      minY: 100,
      maxX: 100 + width,
      maxY: 100 + depth,
    });
    expect(towerFootprint(plate, { ...base, brim: -1 }, 100, 100).minX).toBeCloseTo(96, 5);
    // Turned 90 degrees about its corner, it reaches back along X.
    const turned = towerFootprint(plate, { ...base, brim: 0, rotation: 90 }, 100, 100);
    expect(turned.minX).toBeCloseTo(100 - depth, 5);
    expect(turned.maxY).toBeCloseTo(100 + width, 5);
    expect(placeTower(plate, bed, base).clear).toBe(true);
    // A bed too small for the bigger tower takes the project's own; one too small for either has no spot.
    const rib = towerSettings({ layer_height: "0.2" });
    expect(placeTower({ ...plate, footprint: empty(40), height: 2 }, { ...bed, maxX: 40, maxY: 40 }, rib).clear).toBe(
      true,
    );
    expect(placeTower({ ...plate, footprint: empty(20), height: 2 }, { ...bed, maxX: 20, maxY: 20 }, rib).clear).toBe(
      false,
    );
  });

  it("keeps the grid of what's on the bed bounded, whatever bed a file names", () => {
    const f = plateFootprint({ items: [], origin: [0, 0] }, { minX: 0, minY: 0, maxX: 100_000, maxY: 100_000 }, []);
    expect(f.cell).toBeGreaterThan(1);
    expect(f.taken.length).toBeLessThanOrEqual(4_000_000);
  });

  it("leaves to the slicer a merge that would put a part where another object is", async () => {
    // The bead floats over the coin, so alone the slicer lowers it into the coin; kept at its height as a part of the
    // coin, it would print into the arch, which clears both as they are.
    const bytes = await bambuProject({
      objects: [
        coin(),
        { name: "Bead", mesh: box([-5, -5], [5, 5], 2, 10) },
        {
          name: "Arch",
          parts: [
            { name: "Left", mesh: box([-30, -5], [-25, 5], 12) },
            { name: "Right", mesh: box([25, -5], [30, 5], 12) },
            { name: "Top", mesh: box([-30, -5], [30, 5], 2, 10) },
          ],
        },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
        { object: 2, at: [120, 120] },
      ],
    });
    const { issues, copy } = await fixed(bytes);
    expect(issues).toEqual([
      { check: "overlapping-objects", problem: "overlapping-objects", plate: 1, objects: ["Coin", "Bead"], fix: null },
    ]);
    expect(copy).toBeNull();
  });

  it("slices where the geometry changes, so thin feet of tall objects are seen", async () => {
    // Columns 100 mm tall, apart, on 0.6 mm feet that overlap: evenly spaced heights would all miss the feet.
    const footed = (x: number, column: number) => ({
      name: `Column ${x}`,
      parts: [
        { name: "Foot", mesh: box([x, 0], [x + 30, 10], 0.6) },
        { name: "Column", mesh: box([column, 0], [column + 5, 10], 100) },
      ],
    });
    const bytes = await bambuProject({
      objects: [footed(0, 0), footed(20, 45)],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(bytes)).issues.map((issue) => [issue.problem, issue.fix])).toEqual([
      ["overlapping-objects", "merge-objects"],
    ]);
  });

  it("leaves out build items marked not to print, and reads one whose object is in another model part", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), { name: "Far", mesh: box([-4, -4], [4, 4], 2) }, logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [300, 120] },
          { object: 2, at: [120, 120] },
        ],
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace(/(<item objectid="4"[^>]*)printable="1"/, '$1printable="false"')
        // The logo's build item names its mesh in its own model part.
        .replace(/<item objectid="6"/, '<item p:path="/3D/Objects/object_3.model" objectid="5"'),
    );
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    // The far object doesn't print, so isn't off the bed; the logo is read from its part and overlaps the coin, but a
    // merge can't move an object out of its own model part.
    expect(issues).toEqual([
      {
        check: "overlapping-objects",
        problem: "overlapping-objects",
        plate: 1,
        objects: ["Coin", "Object 5"],
        fix: null,
      },
    ]);
    expect(copy).toBeNull();
  });

  it("reads a settings entry with a single-quoted id, and won't copy a mesh with a bad triangle", async () => {
    const project = async () =>
      JSZip.loadAsync(
        await bambuProject({
          objects: [coin(), logo()],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
        }),
      );
    // Bambu Studio refuses a face naming a vertex the mesh hasn't: no copy keeps one.
    const bad = await project();
    const part = await bad.file("3D/Objects/object_2.model")!.async("string");
    bad.file(
      "3D/Objects/object_2.model",
      part.replace("</triangles>", '<triangle v1="-1" v2="0" v3="1"/></triangles>'),
    );
    expect((await fixed(await bad.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Logo"], fix: null },
    ]);
    const zip = await project();
    const config = await zip.file("Metadata/model_settings.config")!.async("string");
    zip.file("Metadata/model_settings.config", config.replace('<object id="4">', "<object id='4'>"));
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    const merged = (await (await JSZip.loadAsync(copy!)).file("Metadata/model_settings.config")!.async("string")).match(
      /<object id="2">[\s\S]*?<\/object>/,
    )![0];
    expect(
      [...merged.matchAll(/<part id="(\d+)"[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => [m[1], m[2]]),
    ).toEqual([
      ["1", "1"],
      ["3", "2"],
    ]);
  });

  it("reads attributes and paint however deep or strangely written, and undoes tiny scales", () => {
    expect(attrValue(` partnumber='note objectid="7"' objectid='2'`, "objectid")).toBe("2");
    expect(() => paintStates("F".repeat(100_000))).not.toThrow();
    const undone = invertTransform([1e-5, 0, 0, 0, 1e-5, 0, 0, 0, 1e-5, 1, 2, 3])!;
    [1e5, 0, 0, 0, 1e5, 0, 0, 0, 1e5, -1e5, -2e5, -3e5].forEach((n, i) => expect(undone[i]).toBeCloseTo(n, 3));
    expect(invertTransform([1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2, 3])).toBeNull();
  });

  it("tests a turned tower against its own shape, not the box around it", () => {
    const turned = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      wipe_tower_rotation_angle: "45",
    });
    const bed = { minX: 0, minY: 0, maxX: 256, maxY: 256 };
    const plate = (block: Box2) => {
      const model = box([block.minX, block.minY], [block.maxX, block.maxY], 2);
      const item = {
        parts: [
          {
            mesh: {
              positions: Float32Array.from(model.vertices.flat()),
              triangles: Uint32Array.from(model.triangles.flat()),
              painted: new Set<number>(),
              unpainted: true,
              unreadable: false,
            },
            matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
          },
        ],
        lift: 0,
      } as unknown as LayoutItem;
      return { footprint: plateFootprint({ items: [item], origin: [0, 0] }, bed, []), filaments: 2, height: 2 };
    };
    const [, depth] = towerSize(plate({ minX: 0, minY: 0, maxX: 1, maxY: 1 }), turned);
    // Inside the box around the tower, in the corner its back-left side cuts off.
    const left = 100 - depth * Math.SQRT1_2;
    const corner = { minX: left + 1, minY: 101, maxX: left + 2, maxY: 102 };
    expect(towerClear(plate(corner), bed, turned, 100, 100)).toBe(true);
    const around = towerFootprint(plate(corner), turned, 100, 100);
    const [cx, cy] = [(around.minX + around.maxX) / 2, (around.minY + around.maxY) / 2];
    expect(towerClear(plate({ minX: cx - 1, minY: cy - 1, maxX: cx + 1, maxY: cy + 1 }), bed, turned, 100, 100)).toBe(
      false,
    );
  });

  it("finds a tower room right up to the bed's edges, and stays bounded far from the origin", () => {
    const flat = towerSettings({ layer_height: "0.2", prime_tower_rib_wall: "0", prime_tower_brim_width: "0" });
    const bed = { minX: 0, minY: 0, maxX: 36, maxY: 80 };
    const plate = { footprint: plateFootprint({ items: [], origin: [0, 0] }, bed, []), filaments: 2, height: 2 };
    // A 35 mm tower on a 36 mm bed only fits without the 2 mm kept from the edges.
    expect(placeTower(plate, bed, flat).clear).toBe(true);
    const far = { minX: 1e17, minY: 1e17, maxX: 1e17 + 256, maxY: 1e17 + 256 };
    const covering = [{ ...far, minY: -1e12 }];
    const farPlate = {
      ...plate,
      footprint: plateFootprint({ items: [], origin: [0, 0] }, far, covering),
      exclude: covering,
    };
    expect(placeTower(farPlate, far, flat).clear).toBe(false);
  });

  it("counts a part's own filament only where some of it isn't painted another", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    // On filament 1, every triangle painted 2: one filament, no tower.
    const bytes = await bambuProject({
      objects: [{ name: "Painted", mesh: box([-10, -10], [10, 10], 2), paint: "8", extruder: 1 }],
      items: [{ object: 0, at: [120, 120] }],
      settings,
    });
    expect((await fixed(bytes)).issues).toEqual([]);
  });

  it("rewrites only the attribute it means, and reads metadata in either order", async () => {
    expect(withAttr(`<item partnumber='note objectid="7"' objectid='2'/>`, "objectid", "9")).toBe(
      `<item partnumber='note objectid="7"' objectid="9"/>`,
    );
    const mergedLogo = async (parts: number) => {
      const zip = await JSZip.loadAsync(
        await bambuProject({
          objects: [
            coin(),
            {
              name: "Logo",
              parts: Array.from({ length: parts }, (_, k) => ({
                name: `Logo ${k}`,
                mesh: box([-8 + k, -8], [-7 + k, 8], 1, 1.4),
                extruder: 3,
              })),
              extruder: 2,
            },
          ],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
          settings: THREE_FILAMENTS,
        }),
      );
      const config = await zip.file("Metadata/model_settings.config")!.async("string");
      zip.file(
        "Metadata/model_settings.config",
        config.replace('<metadata key="extruder" value="3"/>', '<metadata value="3" key="extruder"/>'),
      );
      const { copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
      const merged = await (await JSZip.loadAsync(copy!)).file("Metadata/model_settings.config")!.async("string");
      return merged.match(/<part id="200"[\s\S]*?<\/part>/)![0];
    };
    // Its own filament, 3, kept, written value first: not the object's 2 added after it.
    const own = await mergedLogo(2);
    expect(own.match(/extruder/g)).toHaveLength(1);
    expect(own).toContain('value="3" key="extruder"');
    // An object's only volume prints in the object's filament whatever it says, so it joins on that one.
    const lone = await mergedLogo(1);
    expect(lone.match(/extruder/g)).toHaveLength(1);
    expect(lone).toContain('value="2" key="extruder"');
  });

  it("never fills the grid from an area off it, and finds a clear tower spot where the best-ranked isn't", () => {
    const bed = { minX: 0, minY: 0, maxX: 36, maxY: 30 };
    const off = plateFootprint({ items: [], origin: [0, 0] }, bed, [{ minX: -20, minY: 0, maxX: -10, maxY: 10 }]);
    expect(off.taken.every((cell) => cell === 0)).toBe(true);
    // Taken: a strip down the left edge, which every spot is near, and a block at the back, where the slicer's own
    // spot (and so the best-ranked) is.
    const areas = [
      { minX: 0, minY: 0, maxX: 0.9, maxY: 30 },
      { minX: 10, minY: 25, maxX: 20, maxY: 30 },
    ];
    const footprint = { ...plateFootprint({ items: [], origin: [0, 0] }, bed, areas) };
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["10"],
    });
    expect(placeTower({ footprint, exclude: areas, filaments: 2, height: 2 }, bed, flat).clear).toBe(true);
  });

  it("reads the project as its slicer would even where the site lists no project check", async () => {
    const bytes = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [128, 128] }],
      app: "OrcaSlicer-2.3.0",
    });
    const run = await runThreeMfCheck(bytes, { ...RULES, checks: ["off-bed"] });
    expect(run.result.issues).toEqual([{ check: "project", problem: "other-app", plate: null, fix: "retag" }]);
    expect(run.zip).not.toBeNull();
  });

  it("leaves to the slicer objects made of components of components, and those a side file keeps settings for", async () => {
    // The twin is made of the logo's object, which is made of its mesh: rows the merge can't match.
    const nested = await bambuProject({
      objects: [coin(), logo(), { name: "Twin", of: { object: 1, dx: 0 } }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 2, at: [120, 120] },
      ],
    });
    expect((await fixed(nested)).issues).toEqual([
      { check: "overlapping-objects", problem: "overlapping-objects", plate: 1, objects: ["Coin", "Twin"], fix: null },
    ]);
    const ranged = await bambuProject({
      objects: [coin(), logo()],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
      // Single-quoted, as an XML writer may: the logo's (the second object's) height range.
      files: {
        "Metadata/layer_config_ranges.xml": `<objects><object id='2'><range min_z="0" max_z="1"/></object></objects>`,
      },
    });
    expect((await fixed(ranged)).issues.map((issue) => issue.fix)).toEqual([null]);
  });

  it("reads tags whose values hold a '>' or a character reference", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [
          coin(),
          logo(),
          { name: "Plain", mesh: box([-5, -5], [5, 5], 2) },
          { name: "Painted", mesh: box([-5, -5], [5, 5], 2), paint: "&#56;" },
        ],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
          { object: 2, at: [40, 40] },
          { object: 3, at: [40, 80] },
        ],
        settings: { ...P1S_SETTINGS, wipe_tower_x: ["165"], wipe_tower_y: ["200"] },
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace('<item objectid="4"', '<item partnumber="A > B" objectid="4"')
        .replace('<object id="2" ', '<object id="2" name="A > B" '),
    );
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    // The logo's item is read past its '>', and the painted object's &#56; is filament 2.
    expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    const merged = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
    expect(merged).toMatch(/<object id="2" name="A > B" /);
    expect((await fixed(copy!)).issues).toEqual([]);
    expect(paintStates(attrValue(` paint_color="&#56;"`, "paint_color")!)).toEqual([2]);
  });

  it("gives a merged object an id no resource has, and keeps tiny relative scales exact", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [{ name: "Coin", mesh: box([-2e-7, -2e-7], [2e-7, 2e-7], 2e-8) }, logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 0, at: [120, 120], plate: 2 },
          { object: 1, at: [120, 120] },
        ],
        plates: 2,
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace(
          " <resources>",
          ' <resources>\n  <basematerials id="7"><base name="White" displaycolor="#FFFFFF"/></basematerials>',
        )
        // The coin is scaled up by its build item from a mesh a hundred-millionth its size.
        .replaceAll(
          '<item objectid="2" transform="1 0 0 0 1 0 0 0 1',
          '<item objectid="2" transform="1e8 0 0 0 1e8 0 0 0 1e8',
        ),
    );
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    expect(issues.map((issue) => [issue.problem, issue.plate])).toEqual([["overlapping-objects", 1]]);
    const out = await JSZip.loadAsync(copy!);
    expect(
      [...(await out.file("3D/3dmodel.model")!.async("string")).matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1]),
    ).toEqual(["8", "2"]);
    const [merged] = (await readLayout(await readBambuPackage(out))).plates[0].items;
    expectBox(boundsOf(merged, 1), { min: [112, 112, 1.4], max: [128, 128, 2.4] });
  });

  it("finds overlaps between vertex heights, and doesn't count area past the shared band", async () => {
    const slanted: MeshSpec = {
      vertices: [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [
        (i & 4 ? 40 : 0) + (i & 1 ? 74 : 72),
        i & 2 ? 2 : 0,
        i & 4 ? 10 : 0,
      ]),
      triangles: box([0, 0], [1, 1], 1).triangles,
    };
    const crossing = await bambuProject({
      objects: [
        { name: "Slanted", mesh: slanted },
        { name: "Upright", mesh: box([80, 0], [82, 2], 10) },
      ],
      items: [
        { object: 0, at: [20, 100] },
        { object: 1, at: [20, 100] },
      ],
    });
    expect((await fixed(crossing)).issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    // 3 mm by 0.06 mm shared: 0.18 mm², under the 0.25 that counts.
    const grazing = await bambuProject({
      objects: [
        { name: "A", mesh: box([0, 0], [10, 10], 2) },
        { name: "B", mesh: box([7, 9.94], [17, 20], 2) },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(grazing)).issues).toEqual([]);
  });

  it("places a tower only at coordinates as they're written, in a gap narrower than a step, and on any bed", () => {
    const flat = (extra: Record<string, unknown> = {}) =>
      towerSettings({
        layer_height: "0.2",
        prime_tower_rib_wall: "0",
        prime_tower_brim_width: "0",
        filament_prime_volume: ["10"],
        ...extra,
      });
    // Only X = 0.0004 fits, which isn't a thousandth: nothing as written does.
    const shifted = { minX: 0.0004, minY: 0, maxX: 35.0004, maxY: 60 };
    const free = (bed: typeof shifted, exclude: Box2[] = []) =>
      plateFootprint({ items: [], origin: [0, 0] }, bed, exclude);
    expect(placeTower({ footprint: free(shifted), filaments: 2, height: 2 }, shifted, flat()).clear).toBe(false);
    // No-print at X 0-1.05 and 36.9-40: a 35.8 mm tower fits only at X 1.05-1.1, between the search's steps.
    const narrow = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
    const sides = [
      { minX: 0, minY: 0, maxX: 1.05, maxY: 20 },
      { minX: 36.9, minY: 0, maxX: 40, maxY: 20 },
    ];
    const placed = placeTower(
      { footprint: free(narrow, sides), exclude: sides, filaments: 2, height: 2 },
      narrow,
      flat({ prime_tower_width: "35.8" }),
    );
    expect(placed.clear).toBe(true);
    expect(placed.spot[0]).toBeGreaterThanOrEqual(1.05);
    expect(placed.spot[0]).toBeLessThanOrEqual(1.1);
    // A bed whose cells had to grow still covers all of it.
    const big = plateFootprint({ items: [], origin: [0, 0] }, { minX: 0, minY: 0, maxX: 3000, maxY: 2000 }, []);
    expect(big.cols * big.rows).toBeLessThanOrEqual(4_000_000);
    expect(big.cols * big.cell).toBeGreaterThanOrEqual(3000);
    expect(big.rows * big.cell).toBeGreaterThanOrEqual(2000);
  });

  it("counts the filaments a plate really prints in: supports', and no paint Bambu Studio would drop", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    const one = (extra: Record<string, unknown>, paint?: string) =>
      bambuProject({
        objects: [{ name: "Block", mesh: box([-10, -10], [10, 10], 2), extruder: 1, paint }],
        items: [{ object: 0, at: [120, 120] }],
        settings: { ...settings, ...extra },
      });
    const tower = [{ check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" }];
    expect((await fixed(await one({ enable_support: "1", support_filament: "2" }))).issues).toEqual(tower);
    expect((await fixed(await one({ enable_support: "0", support_filament: "2" }))).issues).toEqual([]);
    // "8Z" isn't all hex: the slicer drops it, and the block prints in its own filament alone.
    expect((await fixed(await one({}, "8Z"))).issues).toEqual([]);
    // Paint in a filament past the project's two prints in the block's own, beside a coin in it: one filament.
    const past = await bambuProject({
      objects: [{ name: "Block", mesh: box([-10, -10], [10, 10], 2), extruder: 1, paint: "6C" }, coin(1)],
      items: [
        { object: 0, at: [60, 60] },
        { object: 1, at: [160, 160] },
      ],
      settings,
    });
    expect((await fixed(past)).issues).toEqual([]);
    // Its filaments as many as its colours, which Bambu Studio counts them by, though it names fewer presets: paint in
    // the third is a filament of its own, and the plate prints in two.
    const third = await bambuProject({
      objects: [{ name: "Block", mesh: box([-10, -10], [10, 10], 2), extruder: 1, paint: "0C" }, coin(1)],
      items: [
        { object: 0, at: [60, 60] },
        { object: 1, at: [160, 160] },
      ],
      settings: {
        ...settings,
        filament_colour: ["#FF0000", "#00FF00", "#0000FF"],
        filament_type: ["PLA", "PLA", "PLA"],
      },
    });
    expect((await fixed(third)).issues).toEqual(tower);
  });

  it("says which objects it can't read, and leaves out build items in comments", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), { name: "Broken", mesh: box([-4, -4], [4, 4], 2) }],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [40, 40] },
        ],
      }),
    );
    const part = await zip.file("3D/Objects/object_2.model")!.async("string");
    zip.file("3D/Objects/object_2.model", part.replace(/y="-4"/g, 'y="abc"'));
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model.replace(" </build>", ' <!-- <item objectid="2" transform="1 0 0 0 1 0 0 0 1 400 400 0"/> -->\n </build>'),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Broken"], fix: null },
    ]);
  });

  it("checks only for slicers that read Bambu Studio projects", async () => {
    const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
    await expect(runThreeMfCheck(bytes, { ...RULES, slicer: "prusaslicer" })).rejects.toThrow(/Bambu Studio projects/);
  });

  it("writes a merged object after the objects it's made of, with an id in the 3MF's range", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 0, at: [120, 120], plate: 2 },
          { object: 1, at: [120, 120] },
        ],
        plates: 2,
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace(
          " <resources>",
          ' <resources>\n  <basematerials id="2147483647"><base name="White" displaycolor="#FFFFFF"/></basematerials>',
        )
        // The logo as a mesh of the main model's own, declared after the coin.
        .replace(/<object id="4"[\s\S]*?<\/object>/, `<object id="4" type="model">${meshXml(logo().mesh)}</object>`),
    );
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    const out = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
    // Past the largest id there is, the lowest free one; and the object comes after the mesh it uses.
    expect([...out.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "2"]);
    const [mesh, merged] = [out.indexOf('<object id="4"'), out.indexOf('<object id="1"')];
    expect(mesh).toBeGreaterThanOrEqual(0);
    expect(merged).toBeGreaterThanOrEqual(0);
    expect(mesh).toBeLessThan(merged);
  });

  it("fills overlapping shells of one mesh, and samples the last row inside the shared band", async () => {
    const shells = await bambuProject({
      objects: [
        { name: "Bar", mesh: joined(box([0, 0], [10, 10], 2), box([4, 0], [14, 10], 2)) },
        { name: "Pin", mesh: box([5, 2], [9, 8], 2) },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(shells)).issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    // 2 mm by 0.13 mm shared: 0.26 mm², just over the 0.25 that counts.
    const thin = await bambuProject({
      objects: [
        { name: "A", mesh: box([0, 0], [10, 10], 2) },
        { name: "B", mesh: box([8, 9.87], [18, 20], 2) },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(thin)).issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
  });

  it("sizes a two-nozzle tower with its changes, and keeps the whole tower off a no-print area", () => {
    const plate = (bed: Box2, exclude: Box2[] = []) => ({
      footprint: plateFootprint({ items: [], origin: [0, 0] }, bed, exclude),
      exclude,
      filaments: 2,
      height: 2,
    });
    const bed = { minX: 0, minY: 0, maxX: 256, maxY: 256 };
    const dual = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["15", "15"],
      nozzle_diameter: ["0.4", "0.4"],
      filament_change_length: ["20", "20"],
      filament_diameter: ["1.75", "1.75"],
    });
    expect(towerSize(plate(bed), dual)[1]).toBeGreaterThan(towerSize(plate(bed), { ...dual, changeVolume: 0 })[1]);
    // A strip at X 10-11 the whole bed deep: a brimless tower from X 10 reaches into it.
    const strip = [{ minX: 10, minY: 0, maxX: 11, maxY: 256 }];
    expect(towerClear(plate(bed, strip), bed, dual, 10, 100)).toBe(false);
    // A 35.8 x 5.8 tower on a 40 x 10 bed whose edges are taken fits only at about (1.01-1.19, 1.01-1.19).
    const small = { minX: 0, minY: 0, maxX: 40, maxY: 10 };
    const edges = [
      { minX: 0, minY: 0, maxX: 1.01, maxY: 10 },
      { minX: 36.99, minY: 0, maxX: 40, maxY: 10 },
      { minX: 0, minY: 0, maxX: 40, maxY: 1.01 },
      { minX: 0, minY: 6.99, maxX: 40, maxY: 10 },
    ];
    const snug = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      prime_tower_width: "35.8",
      filament_prime_volume: ["27.69"],
    });
    expect(towerSize(plate(small, edges), snug)[1]).toBeCloseTo(5.8, 2);
    expect(placeTower(plate(small, edges), small, snug).clear).toBe(true);
  });

  it("needs a tower where the slicer prints one: an object's own supports, smooth timelapse, and readable paint", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    const one = (extra: Record<string, unknown>, object: Partial<ObjectSpec> = {}) =>
      bambuProject({
        objects: [{ name: "Block", mesh: box([-10, -10], [10, 10], 2), extruder: 1, ...object }],
        items: [{ object: 0, at: [120, 120] }],
        settings: { ...settings, ...extra },
      });
    const tower = [{ check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" }];
    // Supports off for the project, on for the object, on filament 2.
    expect(
      (await fixed(await one({ enable_support: "0" }, { settings: { enable_support: "1", support_filament: "2" } })))
        .issues,
    ).toEqual(tower);
    expect((await fixed(await one({ timelapse_type: "1" }))).issues).toEqual(tower);
    // "C" is cut off before its state's last nibble; "0C" is filament 3 whole.
    expect((await fixed(await one({}, { paint: "C" }))).issues).toEqual([]);
    expect(paintStates("0C")).toEqual([3]);
    expect(paintStates("C")).toBeNull();
  });

  it("names objects it can't read whole, and finds the build past a comment that names one", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [
          coin(),
          { name: "Gap", mesh: box([-4, -4], [4, 4], 2) },
          { name: "Half", mesh: box([-4, -4], [4, 4], 2) },
        ],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [40, 40] },
          { object: 2, at: [40, 200] },
        ],
      }),
    );
    zip.file(
      "3D/Objects/object_2.model",
      (await zip.file("3D/Objects/object_2.model")!.async("string")).replace(/ x="-4"/, ""),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace(/(<object id="6"[^>]*><components>)/, '$1<component p:path="/3D/Objects/missing.model" objectid="9"/>')
        .replace("</model>", "</model>\n<!-- <build/> -->"),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Gap", "Half"], fix: null },
    ]);
  });

  it("leaves to the slicer merges that would carry one object's settings or acting parts over to another", async () => {
    const pair = (main: Partial<ObjectSpec>, joining: Partial<ObjectSpec>) =>
      bambuProject({
        objects: [
          { ...coin(), ...main },
          { ...logo(), ...joining },
        ],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      });
    const fixes = async (bytes: Uint8Array) => (await fixed(bytes)).issues.map((issue) => issue.fix);
    expect(await fixes(await pair({ settings: { layer_height: "0.08" } }, {}))).toEqual([null]);
    const negative = await JSZip.loadAsync(await pair({}, {}));
    const config = await negative.file("Metadata/model_settings.config")!.async("string");
    negative.file(
      "Metadata/model_settings.config",
      config.replace('<part id="3" subtype="normal_part">', '<part id="3" subtype="negative_part">'),
    );
    // The logo is all a negative part, so it prints nothing of itself: no overlap to fix at all.
    expect(await fixes(await negative.generateAsync({ type: "uint8array" }))).toEqual([]);
    const cutter = await pair(
      {},
      {
        parts: [
          { name: "Logo", mesh: box([-8, -8], [8, 8], 1, 1.4) },
          { name: "Cutter", mesh: box([-2, -2], [2, 2], 1, 1) },
        ],
      },
    );
    const withCutter = await JSZip.loadAsync(cutter);
    const rows = await withCutter.file("Metadata/model_settings.config")!.async("string");
    withCutter.file(
      "Metadata/model_settings.config",
      rows.replace('<part id="201" subtype="normal_part">', '<part id="201" subtype="negative_part">'),
    );
    expect(await fixes(await withCutter.generateAsync({ type: "uint8array" }))).toEqual([null]);
  });

  it("merges by the settings the slicer reads, comments left out, and fills as its slicing mode does", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo(2)],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      }),
    );
    const config = await zip.file("Metadata/model_settings.config")!.async("string");
    zip.file(
      "Metadata/model_settings.config",
      config.replace(
        "</config>",
        '<!-- <object id="4"><metadata key="name" value="Old"/><metadata key="extruder" value="3"/></object> -->\n</config>',
      ),
    );
    const { copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    const merged = (await (await JSZip.loadAsync(copy!)).file("Metadata/model_settings.config")!.async("string")).match(
      /<object id="2">[\s\S]*?<\/object>/,
    )![0];
    expect([...merged.matchAll(/<part id="(\d+)"[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => m[2])).toEqual([
      "1",
      "2",
    ]);
    const shells = (mode: string) =>
      bambuProject({
        objects: [
          { name: "Bar", mesh: joined(box([0, 0], [10, 10], 2), box([4, 0], [14, 10], 2)) },
          { name: "Pin", mesh: box([5, 2], [9, 8], 2) },
        ],
        items: [
          { object: 0, at: [100, 100] },
          { object: 1, at: [100, 100] },
        ],
        settings: { ...P1S_SETTINGS, slicing_mode: mode },
      });
    // Even-odd, the bar's shared middle is empty, and the pin in it prints apart.
    expect((await fixed(await shells("even_odd"))).issues).toEqual([]);
    expect((await fixed(await shells("close_holes"))).issues.map((issue) => issue.fix)).toEqual([null]);
  });

  it("reads a CDATA section holding a comment's opening as text, and calls a comment left open unreadable", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }] }),
    );
    const config = await zip.file("Metadata/model_settings.config")!.async("string");
    const settingsWith = async (text: string) => {
      zip.file("Metadata/model_settings.config", config.replace("</config>", `${text}\n</config>`));
      return fixed(await zip.generateAsync({ type: "uint8array" }));
    };
    // Valid XML, which the slicer opens: the "<!--" is the CDATA section's text.
    expect(await settingsWith("<note><![CDATA[<!--]]></note><!-- note -->")).toEqual(await settingsWith(""));
    // A comment never closed, for which the slicer's XML reader refuses the file.
    const unreadable = {
      printer: null,
      needsPrinter: false,
      issues: [{ check: "project", problem: "unreadable", plate: null, fix: null }],
      copy: null,
    };
    expect(await settingsWith("<!-- never closed")).toEqual(unreadable);
    // In the root model or a model file it places, which a file needing no copy has read by the check alone.
    zip.file("Metadata/model_settings.config", config);
    for (const name of ["3D/3dmodel.model", "3D/Objects/object_1.model"]) {
      const model = await zip.file(name)!.async("string");
      zip.file(name, model.replace("</model>", "<!-- never closed\n</model>"));
      expect([name, await fixed(await zip.generateAsync({ type: "uint8array" }))]).toEqual([name, unreadable]);
      zip.file(name, model);
    }
    // In a root whose build item names its object in another model part, so places nothing of its own.
    const root = await zip.file("3D/3dmodel.model")!.async("string");
    const external = root.replace('<item objectid="2"', '<item p:path="/3D/Objects/object_1.model" objectid="1"');
    zip.file("3D/3dmodel.model", external);
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([]);
    zip.file("3D/3dmodel.model", external.replace("</model>", "<!-- never closed\n</model>"));
    expect(await fixed(await zip.generateAsync({ type: "uint8array" }))).toEqual(unreadable);
  });

  it("reads a vertex and a triangle whose attributes hold a > before their corners", async () => {
    const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }] });
    const zip = await JSZip.loadAsync(bytes);
    for (const name of Object.keys(zip.files).filter((file) => file.endsWith(".model"))) {
      const xml = await zip.file(name)!.async("string");
      zip.file(
        name,
        xml.replaceAll("<vertex ", '<vertex note="a>b" ').replaceAll("<triangle ", '<triangle note="a>b" '),
      );
    }
    expect(await fixed(await zip.generateAsync({ type: "uint8array" }))).toEqual(await fixed(bytes));
  });

  it("reads and merges objects and build items past CDATA sections and instructions, which hold no elements", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo(), { name: "Token", mesh: box([-10, -10], [10, 10], 2) }],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
          { object: 2, at: [60, 180] },
        ],
      }),
    );
    const root = await zip.file("3D/3dmodel.model")!.async("string");
    const withRoot = async (text: string) => {
      zip.file("3D/3dmodel.model", text);
      return fixed(await zip.generateAsync({ type: "uint8array" }));
    };
    // An object's tag in a CDATA section before the resources, an item in one in the build, and a build in an
    // instruction after it: text, not elements, which the copy keeps as it is. An instruction after each object and
    // item too, kept where the merge takes one away.
    const odd = root
      .replace(/(<item\b[^>]*\/>)/g, "$1<?keep item?>")
      .replaceAll("</object>", "</object><?keep object?>")
      .replace(" <resources>", ' <metadata name="Note"><![CDATA[<!-- <object id="99"> -->]]></metadata>\n <resources>')
      .replace(" <build>", ' <build><![CDATA[<item objectid="99"/>]]>')
      .replace(" </build>", ' </build>\n <?note <!-- <build><item objectid="2"/> --> ?>');
    expect(odd).not.toBe(root);
    const plain = await withRoot(root);
    // And a row in a CDATA section before and after the coin's own in model_settings.config, and a filament in one in
    // its own row, which the slicer doesn't read: not the merged object's settings, nor where they're written.
    const settings = await zip.file("Metadata/model_settings.config")!.async("string");
    const [real, coinId] = settings.match(/<object id="(\d+)">[\s\S]*?<\/object>/)!;
    const ghost = `<![CDATA[<object id="${coinId}"><metadata key="extruder" value="2"/><metadata key="wall_loops" value="9"/></object>]]>`;
    const inner = '<![CDATA[<metadata key="extruder" value="2"/>]]>';
    const realWithInner = real.replace("<part ", `${inner}<part `);
    expect(realWithInner).not.toBe(real);
    zip.file("Metadata/model_settings.config", settings.replace(real, ghost + realWithInner + ghost));
    const read = await withRoot(odd);
    expect(read.issues).toEqual(plain.issues);
    expect(read.printer).toEqual(plain.printer);
    const itemsOf = async (copy: Uint8Array) =>
      [...(await (await JSZip.loadAsync(copy)).file("3D/3dmodel.model")!.async("string")).matchAll(/<item [^>]*>/g)]
        .map(([tag]) => tag)
        .filter((tag) => tag.includes("transform"));
    expect(await itemsOf(read.copy!)).toEqual(await itemsOf(plain.copy!));
    const copied = await (await JSZip.loadAsync(read.copy!)).file("3D/3dmodel.model")!.async("string");
    expect(copied).toContain('<![CDATA[<item objectid="99"/>]]>');
    expect(copied).toContain('<?note <!-- <build><item objectid="2"/> --> ?>');
    const configOf = async (copy: Uint8Array) =>
      (await JSZip.loadAsync(copy)).file("Metadata/model_settings.config")!.async("string");
    const readSettings = await configOf(read.copy!);
    expect(readSettings.split(ghost).length - 1).toBe(2);
    expect(readSettings.replaceAll(ghost, "").replace(inner, "")).toBe(await configOf(plain.copy!));
    const count = (text: string, what: string) => text.split(what).length - 1;
    expect([count(copied, "<?keep item?>"), count(copied, "<?keep object?>")]).toEqual([
      count(odd, "<?keep item?>"),
      count(odd, "<?keep object?>"),
    ]);
    expect(count(odd, "<?keep item?>")).toBe(3);
  });

  it("blanks comments alone, a CDATA section or instruction holding a comment's opening left as it is", () => {
    const xml = "<a><![CDATA[<!--]]><?pi <!-- ?><!-- x --><b/></a>";
    expect(withoutComments(xml)).toBe(`<a><![CDATA[<!--]]><?pi <!-- ?>${" ".repeat(10)}<b/></a>`);
    // One never closed is left: the text past it is in it.
    expect(withoutComments("<a><!-- x --><!-- open")).toBe(`<a>${" ".repeat(10)}<!-- open`);
  });

  it("keeps a tower corner that can be written on a bed narrower than a step", () => {
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["10"],
    });
    const bed = { minX: 0.0004, minY: 0, maxX: 35.0016, maxY: 60 };
    const placed = placeTower(
      { footprint: plateFootprint({ items: [], origin: [0, 0] }, bed, []), filaments: 2, height: 2 },
      bed,
      flat,
    );
    expect(placed).toEqual({ spot: [0.001, expect.any(Number)], clear: true });
  });

  it("reads the project as the slicer merges it, and its build items' printable as the slicer reads it", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    // An older project turns the tower off only in its nested process block: two filaments, no tower wanted.
    const nested = await bambuProject({
      objects: [coin(1), { name: "Badge", mesh: box([-5, -5], [5, 5], 2), extruder: 2 }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [40, 40] },
      ],
      settings: { ...settings, process_settings: { "1": { enable_prime_tower: "0" } } },
    });
    expect((await fixed(nested)).issues).toEqual([]);
    // printable="true" is atoi's 0 to Bambu Studio: the reference off the bed doesn't print.
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), { name: "Reference", mesh: box([-4, -4], [4, 4], 2) }],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [400, 120] },
        ],
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file("3D/3dmodel.model", model.replace(/(<item objectid="4"[^>]*)printable="1"/, '$1printable="true"'));
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([]);
  });

  it("puts a joining object's parts on filament 1 where the object says 0", async () => {
    const bytes = await bambuProject({
      objects: [
        coin(),
        {
          name: "Logo",
          parts: [
            { name: "Left", mesh: box([-8, -8], [0, 8], 1, 1.4) },
            { name: "Right", mesh: box([0, -8], [8, 8], 1, 1.4) },
          ],
          extruder: 0,
        },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [120, 120] },
      ],
    });
    const { copy } = await fixed(bytes);
    const merged = (await (await JSZip.loadAsync(copy!)).file("Metadata/model_settings.config")!.async("string")).match(
      /<object id="2">[\s\S]*?<\/object>/,
    )![0];
    expect([...merged.matchAll(/<part id="(\d+)"[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => m[2])).toEqual([
      "1",
      "1",
      "1",
    ]);
  });

  it("confirms an overlap's area on finer rows before it merges", async () => {
    // A diamond 4 mm across and 0.08 mm deep, sunk in a block: 0.16 mm² shared, though one row through its middle
    // would count 0.32.
    const diamond: MeshSpec = {
      vertices: [
        [0, 0.04, 0],
        [2, 0, 0],
        [4, 0.04, 0],
        [2, 0.08, 0],
        [0, 0.04, 2],
        [2, 0, 2],
        [4, 0.04, 2],
        [2, 0.08, 2],
      ],
      // prettier-ignore
      triangles: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
    };
    const bytes = await bambuProject({
      objects: [
        { name: "Block", mesh: box([-10, -10], [10, 10], 2) },
        { name: "Diamond", mesh: diamond },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [98, 100] },
      ],
    });
    expect((await fixed(bytes)).issues).toEqual([]);
  });

  it("tests a tower against how far an object reaches into a cell, and on any bed a number holds", () => {
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["10"],
    });
    const bed = { minX: 0, minY: 0, maxX: 256, maxY: 256 };
    // A model ending at X 10.8, a tower from X 10: 0.8 mm into it, more than touching.
    const model = box([0, 0], [10.8, 200], 2);
    const item = {
      parts: [
        {
          mesh: {
            positions: Float32Array.from(model.vertices.flat()),
            triangles: Uint32Array.from(model.triangles.flat()),
            painted: new Set<number>(),
            unpainted: true,
            unreadable: false,
          },
          matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        },
      ],
      lift: 0,
    } as unknown as LayoutItem;
    const withModel = (area: typeof bed) => ({
      footprint: plateFootprint({ items: [item], origin: [0, 0] }, area, []),
      filaments: 2,
      height: 2,
    });
    expect(towerClear(withModel(bed), bed, flat, 10, 50)).toBe(false);
    expect(towerClear(withModel(bed), bed, flat, 10.5, 50)).toBe(true);
    const huge = { minX: 0, minY: 0, maxX: 1e155, maxY: 1e155 };
    const f = plateFootprint({ items: [item], origin: [0, 0] }, huge, []);
    expect(Number.isFinite(f.cell)).toBe(true);
    expect(towerClear(withModel(huge), huge, flat, 0, 0)).toBe(false);
  });

  it("reads a split's unread pieces as unpainted, and a printer's nozzle from its variant", async () => {
    expect(paintStates("882")?.toSorted()).toEqual([0, 2]);
    expect(paintStates("8882")).toEqual([2]);
    const { nozzle_diameter: _n, ...settings } = P1S_SETTINGS;
    const bytes = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [128, 128] }],
      settings: { ...settings, printer_settings_id: "My P1S", printer_variant: "0.6" },
    });
    expect((await fixed(bytes)).printer).toEqual({ id: "bambulab-p1s", nozzle: "0.6" });
  });

  it("leaves out what's below the bed, which the slicer cuts off, when it tests a tower", async () => {
    // A wide base sunk below the bed under the tower's spot, and the post above the bed clear of it.
    const sunk = joined(box([-30, -30], [30, 30], 2, -2), box([25, 25], [29, 29], 10));
    const bytes = await bambuProject({
      objects: [
        { name: "Sunk", mesh: sunk, extruder: 1 },
        { name: "Badge", mesh: box([-5, -5], [5, 5], 2), extruder: 2 },
      ],
      items: [
        { object: 0, at: [170, 210] },
        { object: 1, at: [40, 40] },
      ],
    });
    expect((await fixed(bytes)).issues).toEqual([]);
  });

  it("puts another model part's build items on their plate by where they are, and can't place infinity", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), { name: "Far", mesh: box([-4, -4], [4, 4], 2) }],
        items: [
          { object: 0, at: [120, 120], plate: 2 },
          { object: 1, at: [40, 40] },
        ],
        plates: 2,
      }),
    );
    // Object 2 of a part of its own, on plate 1: not the main model's object 2 on plate 2.
    zip.file(
      "3D/Objects/extra.model",
      `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="2" type="model">${meshXml(box([-5, -5], [5, 5], 2))}</object></resources><build/></model>`,
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model.replace(
        " <build>",
        ' <build>\n  <item p:path="/3D/Objects/extra.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 80 80 0"/>',
      ),
    );
    const twoPlates = await zip.generateAsync({ type: "uint8array" });
    expect((await fixed(twoPlates)).issues).toEqual([]);
    // The other part's object 2 on plate 1, the main model's on plate 2.
    const layout = await readLayout(await readBambuPackage(await JSZip.loadAsync(twoPlates)));
    expect(layout.plates.map((plate) => plate.items.map((item) => [item.objectId, item.external]).toSorted())).toEqual([
      [
        ["2", true],
        ["4", false],
      ],
      [["2", false]],
    ]);
    // A component moved to an infinite height can't be placed.
    zip.file(
      "3D/3dmodel.model",
      model.replace(/(<object id="4"[\s\S]*?transform=")1 0 0 0 1 0 0 0 1 0 0 0/, "$11 0 0 0 1 0 0 0 1 0 0 Infinity"),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Far"], fix: null },
    ]);
  });

  it("reads side files past their comments, and never gives two merged objects one id", async () => {
    // Build order: coin, apart, logo (over the coin), token. The logo's height range follows a comment.
    const ranged = await bambuProject({
      objects: [
        coin(),
        { name: "Apart", mesh: box([-4, -4], [4, 4], 2) },
        logo(),
        { name: "Token", mesh: box([-4, -4], [4, 4], 2) },
      ],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [40, 40] },
        { object: 2, at: [120, 120] },
        { object: 3, at: [40, 200] },
      ],
      files: {
        "Metadata/layer_config_ranges.xml": `<objects><!-- <object id="2"> --><object id="3"><range min_z="0" max_z="1"/></object></objects>`,
      },
    });
    expect((await fixed(ranged)).issues.map((issue) => issue.fix)).toEqual([null]);
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
          { object: 0, at: [120, 120], plate: 2 },
          { object: 2, at: [120, 120], plate: 2 },
        ],
        plates: 2,
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model.replace(
        " <resources>",
        ' <resources>\n  <basematerials id="2147483647"><base name="White" displaycolor="#FFFFFF"/></basematerials>',
      ),
    );
    const { copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    const out = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
    const ids = [...out.matchAll(/<(?:object|basematerials) id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...out.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "3"]);
  });

  it("keeps an object far from the origin where it is, and won't place one with a part it can't", async () => {
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["10"],
    });
    const bed = { minX: 1e9, minY: 0, maxX: 1e9 + 256, maxY: 256 };
    // A block from X 1e9 + 20, placed there by its transform: in singles it would round down to 1e9.
    const block = box([0, 0], [8, 10], 2);
    const item = {
      parts: [
        {
          mesh: {
            positions: Float32Array.from(block.vertices.flat()),
            triangles: Uint32Array.from(block.triangles.flat()),
            painted: new Set(),
            unpainted: true,
            unreadable: false,
          },
          matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1, 1e9 + 20, 50, 0],
        },
      ],
      lift: 0,
    } as unknown as LayoutItem;
    const plate = { footprint: plateFootprint({ items: [item], origin: [0, 0] }, bed, []), filaments: 2, height: 2 };
    expect(towerClear(plate, bed, flat, 1e9 + 16, 52)).toBe(false);
    expect(towerClear(plate, bed, flat, 1e9 + 40, 52)).toBe(true);
    // One part placed, the other by a transform that puts its vertices nowhere.
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [
          coin(),
          {
            name: "Pair",
            parts: [
              { name: "Fine", mesh: box([-4, -4], [4, 4], 2) },
              { name: "Lost", mesh: box([0, 0], [4, 4], 2) },
            ],
          },
        ],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [40, 40] },
        ],
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file("3D/3dmodel.model", model.replace(/(objectid="201"[^>]*transform=")1 0 0/, "$1Infinity 0 0"));
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Pair"], fix: null },
    ]);
  });

  it("won't merge an object whose id another model part's build item shares", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      }),
    );
    zip.file(
      "3D/Objects/extra.model",
      `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="4" type="model">${meshXml(box([-5, -5], [5, 5], 2))}</object></resources><build/></model>`,
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    // Object 4 of another part, which takes settings row 4 as the logo does.
    zip.file(
      "3D/3dmodel.model",
      model.replace(
        " </build>",
        ' <item p:path="/3D/Objects/extra.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 40 200 0"/>\n </build>',
      ),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues.map((issue) => issue.fix)).toEqual([
      null,
    ]);
  });

  it("finds a narrow overlap that rows a tenth of a millimetre apart would step over", async () => {
    // 10 mm across Y 0.06-0.10 shared (0.4 mm²); the band runs from Y 0 because another part of the bar reaches it.
    const bytes = await bambuProject({
      objects: [
        {
          name: "Bar",
          parts: [
            { name: "Body", mesh: box([0, 0.06], [10, 10], 2) },
            { name: "Tab", mesh: box([50, 0], [60, 1], 2) },
          ],
        },
        { name: "Strip", mesh: box([0, -5], [10, 0.1], 2) },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [100, 100] },
      ],
    });
    expect((await fixed(bytes)).issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
  });

  it("names an object of an empty mesh as unreadable", async () => {
    const bytes = await bambuProject({
      objects: [coin(), { name: "Empty", mesh: { vertices: [], triangles: [] } }],
      items: [
        { object: 0, at: [120, 120] },
        { object: 1, at: [40, 40] },
      ],
    });
    expect((await fixed(bytes)).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Empty"], fix: null },
    ]);
  });

  it("counts the pieces a cut-off split did read, and names every unreadable object where nothing reads", async () => {
    expect(paintStates("C82")?.toSorted()).toEqual([0, 2]);
    expect(paintStates("C")).toBeNull();
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [
          { name: "Bare", mesh: box([-4, -4], [4, 4], 2) },
          { name: "Skewed", mesh: box([-4, -4], [4, 4], 2) },
        ],
        items: [
          { object: 0, at: [40, 40] },
          { object: 1, at: [40, 40], plate: 2 },
        ],
        plates: 2,
      }),
    );
    // One mesh with vertices and no faces, one placed by eleven numbers: neither can be placed for sure.
    const part = await zip.file("3D/Objects/object_1.model")!.async("string");
    zip.file("3D/Objects/object_1.model", part.replace(/<triangles>[\s\S]*<\/triangles>/, "<triangles></triangles>"));
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model.replace(/(<item objectid="4" transform=")1 0 0 0 1 0 0 0 1 /, "$11 0 0 0 1 0 0 0 "),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "project", problem: "unreadable", plate: 1, objects: ["Bare"], fix: null },
      { check: "project", problem: "unreadable", plate: 2, objects: ["Skewed"], fix: null },
    ]);
  });

  it("gives another model part's object its settings row, as the slicer finds it by id", async () => {
    const { wipe_tower_x: _x, wipe_tower_y: _y, ...settings } = P1S_SETTINGS;
    const zip = await JSZip.loadAsync(
      await bambuProject({ objects: [coin(1), logo(2)], items: [{ object: 0, at: [120, 120] }], settings }),
    );
    zip.file(
      "3D/Objects/extra.model",
      `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="4" type="model">${meshXml(box([-5, -5], [5, 5], 2))}</object></resources><build/></model>`,
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    // Object 4 of another part takes row 4, on filament 2: the plate needs a tower.
    zip.file(
      "3D/3dmodel.model",
      model.replace(
        " </build>",
        ' <item p:path="/3D/Objects/extra.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 40 200 0"/>\n </build>',
      ),
    );
    expect((await fixed(await zip.generateAsync({ type: "uint8array" }))).issues).toEqual([
      { check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" },
    ]);
  });

  it("merges where there are no settings yet, around a spaced resources tag, with an id none other uses", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 0, at: [60, 200] },
          { object: 1, at: [120, 120] },
        ],
      }),
    );
    zip.file(
      "3D/Objects/extra.model",
      `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="5" type="model">${meshXml(box([-5, -5], [5, 5], 2))}</object></resources><build/></model>`,
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file(
      "3D/3dmodel.model",
      model
        .replace("</resources>", "</resources >")
        // Another part's object 5, which a new object 5 would share settings row 5 with.
        .replace(
          " </build>",
          ' <item p:path="/3D/Objects/extra.model" objectid="5" transform="1 0 0 0 1 0 0 0 1 200 40 0"/>\n </build>',
        ),
    );
    zip.remove("Metadata/model_settings.config");
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
    const out = await JSZip.loadAsync(copy!);
    const root = await out.file("3D/3dmodel.model")!.async("string");
    expect([...root.matchAll(/<item objectid="(\d+)"/g)].map((m) => m[1])).toEqual(["6", "2"]);
    expect(root.indexOf('<object id="6"')).toBeGreaterThanOrEqual(0);
    expect(root.indexOf('<object id="6"')).toBeLessThan(root.indexOf("</resources >"));
    expect(await out.file("Metadata/model_settings.config")!.async("string")).toMatch(/<object id="6">/);
  });

  it("writes merged settings before a spaced end of the config, and merges nothing with no end to write before", async () => {
    const project = async (edit: (settings: string) => string) => {
      const zip = await JSZip.loadAsync(
        await bambuProject({
          objects: [coin(), logo()],
          // A second coin apart: the merged one can't keep the coin's id, so it's a new object with a row of its own.
          items: [
            { object: 0, at: [60, 60] },
            { object: 0, at: [180, 180] },
            { object: 1, at: [60, 60] },
          ],
        }),
      );
      const settings = await zip.file("Metadata/model_settings.config")!.async("string");
      // No plates, which merged objects would otherwise go before.
      zip.file("Metadata/model_settings.config", edit(settings.replace(/<plate>[\s\S]*?<\/plate>\s*/g, "")));
      return fixed(await zip.generateAsync({ type: "uint8array" }));
    };

    // The second coin is where the tower would go, which is placed apart: only the merge is at issue here.
    const merges = (run: { issues: { problem: string; fix: string | null }[] }) =>
      run.issues.filter((issue) => issue.problem === "overlapping-objects").map((issue) => issue.fix);
    const spaced = await project((settings) => settings.replace("</config>", "</config >"));
    expect(merges(spaced)).toEqual(["merge-objects"]);
    const out = await JSZip.loadAsync(spaced.copy!);
    const written = await out.file("Metadata/model_settings.config")!.async("string");
    const merged = [...written.matchAll(/<object id="(\d+)">[\s\S]*?<\/object>/g)].find(
      ([, id]) => !["1", "2"].includes(id),
    );
    // The object's filament, then its parts': the coin's and the logo's.
    expect([...merged![0].matchAll(/key="extruder" value="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "1", "2"]);
    expect(written.indexOf(merged![0])).toBeLessThan(written.indexOf("</config >"));

    const open = await project((settings) => settings.replace("</config>", ""));
    expect(merges(open)).toEqual([null]);
    expect(open.copy).toBeNull();
  });

  it("finds an overlap far from the origin, and keeps one just under the threshold out", async () => {
    const farItem = (name: string, [x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      const mesh = box([x0, y0], [x1, y1], 2);
      return {
        name,
        parts: [
          {
            mesh: {
              positions: Float32Array.from(mesh.vertices.flat()),
              triangles: Uint32Array.from(mesh.triangles.flat()),
              painted: new Set(),
              unpainted: true,
              unreadable: false,
            },
            matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1, 1e9, 0, 0],
          },
        ],
        world: { min: [1e9 + x0, y0, 0], max: [1e9 + x1, y1, 2] },
        lift: 0,
      } as unknown as LayoutItem;
    };
    expect(solidsOverlap(farItem("A", [0, 0], [8, 8]), farItem("B", [4, 0], [12, 8]))).toBe(true);
    // A diamond 7.9 mm across and 0.0625 deep (0.246875 mm²), sunk in a block.
    const [w, d] = [7.9, 0.0625];
    const diamond: MeshSpec = {
      vertices: [0, 2].flatMap((z): Vec3[] => [
        [0, d / 2, z],
        [w / 2, 0, z],
        [w, d / 2, z],
        [w / 2, d, z],
      ]),
      // prettier-ignore
      triangles: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
    };
    const bytes = await bambuProject({
      objects: [
        { name: "Block", mesh: box([-10, -10], [10, 10], 2) },
        { name: "Diamond", mesh: diamond },
      ],
      items: [
        { object: 0, at: [100, 100] },
        { object: 1, at: [96, 100] },
      ],
    });
    expect((await fixed(bytes)).issues).toEqual([]);
  });

  it("places a tower in a gap that only a corner rounded into it fits", () => {
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      prime_tower_width: "35.8",
      filament_prime_volume: ["10"],
    });
    const bed = { minX: 0, minY: 0, maxX: 40, maxY: 10 };
    const areas = [
      { minX: 0, minY: 0, maxX: 1.0004, maxY: 10 },
      { minX: 36.8016, minY: 0, maxX: 40, maxY: 10 },
    ];
    const plate = {
      footprint: plateFootprint({ items: [], origin: [0, 0] }, bed, areas),
      exclude: areas,
      filaments: 2,
      height: 2,
    };
    expect(placeTower(plate, bed, flat)).toEqual({ spot: [1.001, expect.any(Number)], clear: true });
  });

  it("decides on a tower as the slicer does: layer ranges' filaments count, spiral mode prints none of its own", async () => {
    const unplaced: Record<string, unknown> = { ...P1S_SETTINGS };
    delete unplaced.wipe_tower_x;
    delete unplaced.wipe_tower_y;
    const tower = [{ check: "wipe-tower", problem: "no-tower-position", plate: 1, fix: "place-tower" }];
    const one = (settings: Record<string, unknown>, files?: Record<string, string>) =>
      bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }], settings, files });
    const ranges = (extruder: number | string) => ({
      "Metadata/layer_config_ranges.xml": `<?xml version="1.0" encoding="utf-8"?>
<objects>
 <object id="1">
  <range min_z="0" max_z="1">
   <option opt_key="extruder">${extruder}</option>
   <option opt_key="layer_height">0.2</option>
  </range>
 </object>
</objects>
`,
    });
    expect((await fixed(await one(unplaced))).issues).toEqual([]);
    // Its first millimetre on filament 2: two filaments, so a tower.
    expect((await fixed(await one(unplaced, ranges(2)))).issues).toEqual(tower);
    // As the XML reader hands it on, a character reference expanded.
    expect((await fixed(await one(unplaced, ranges("&#50;")))).issues).toEqual(tower);
    // And a CDATA section's text kept, as text.
    expect((await fixed(await one(unplaced, ranges("<![CDATA[2]]>")))).issues).toEqual(tower);
    // 0 is the object's own filament.
    expect((await fixed(await one(unplaced, ranges(0)))).issues).toEqual([]);

    const two = (settings: Record<string, unknown>) =>
      bambuProject({
        objects: [coin(1), { ...coin(2), name: "Coin 2" }],
        items: [
          { object: 0, at: [60, 60] },
          { object: 1, at: [160, 120] },
        ],
        settings,
      });
    expect((await fixed(await two(unplaced))).issues).toEqual(tower);
    expect((await fixed(await two({ ...unplaced, spiral_mode: "1" }))).issues).toEqual([]);
    // Smooth timelapse films from the tower and wrapping detection keeps one, spiral or not, on one filament too.
    expect((await fixed(await one({ ...unplaced, spiral_mode: "1", timelapse_type: "1" }))).issues).toEqual(tower);
    const wrapping = { ...unplaced, enable_wrapping_detection: "1", wrapping_exclude_area: ["0x0", "20x0", "20x20"] };
    expect((await fixed(await one(wrapping))).issues).toEqual(tower);
  });

  it("names the nozzle where the variant names none, and reads a setting holding an object as left out", async () => {
    const nozzle = { check: "nozzle", problem: "no-nozzle", plate: null, fix: "set-nozzle" };
    for (const printer_variant of ["not a nozzle", { toString: "0.4" }]) {
      const bytes = await bambuProject({
        objects: [coin()],
        items: [{ object: 0, at: [120, 120] }],
        settings: { ...P1S_SETTINGS, printer_variant },
      });
      const { issues, copy } = await fixed(bytes);
      expect(issues).toEqual([nozzle]);
      expect((await settingsOf(copy!)).printer_variant).toBe("0.4");
    }
    // String() throws on an object whose toString isn't a function: the slicer's default stands in for it.
    expect(towerSettings({ prime_tower_width: { toString: "35" } }).width).toBe(35);
  });

  it("names the nozzle a copy is made for in every extruder's diameter, not only its preset", async () => {
    const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }] });
    const { printer, copy } = await fixed(bytes, { printer: { id: "bambulab-p1s", nozzle: "0.6" } });
    expect(printer?.nozzle).toBe("0.6");
    const settings = await settingsOf(copy!);
    expect([settings.printer_variant, settings.nozzle_diameter]).toEqual(["0.6", ["0.6"]]);
    // A project with a diameter for two nozzles gets the one the P1S has, or its tower is sized for two.
    const twoNozzles = await bambuProject({
      objects: [coin()],
      items: [{ object: 0, at: [120, 120] }],
      settings: { ...P1S_SETTINGS, nozzle_diameter: ["0.4", "0.4"] },
    });
    const retargeted = await fixed(twoNozzles, { printer: { id: "bambulab-p1s", nozzle: "0.6" } });
    expect((await settingsOf(retargeted.copy!)).nozzle_diameter).toEqual(["0.6"]);
  });

  it("can't place an object with a component naming no object, or a transform the slicer reads as none", async () => {
    const edited = async (edit: (model: string) => string) => {
      const zip = await JSZip.loadAsync(
        await bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }] }),
      );
      zip.file("3D/3dmodel.model", edit(await zip.file("3D/3dmodel.model")!.async("string")));
      return (await fixed(await zip.generateAsync({ type: "uint8array" }))).issues;
    };
    const unreadable = [{ check: "project", problem: "unreadable", plate: 1, objects: ["Coin"], fix: null }];
    expect(await edited((model) => model.replace("<components>", "<components><component/>"))).toEqual(unreadable);
    // Bambu Studio splits a transform at spaces alone: with commas it's the identity, at the bed's corner.
    const commas = (model: string) =>
      model.replace(
        /(<item\b[^>]*transform=")([^"]*)"/,
        (_, start: string, value: string) => `${start}${value.replaceAll(" ", ",")}"`,
      );
    expect(await edited(commas)).toEqual(unreadable);
    // atof reads "0b1111000" as 0 where Number reads it as 120: only decimal numbers are read alike.
    const binary = (model: string) => model.replace(/(<item\b[^>]*transform="(?:\S+ ){9})\S+/, "$10b1111000");
    expect(await edited(binary)).toEqual(unreadable);
    // A long run of digits that isn't a number is refused in time that grows with it, not with its square.
    const long = (model: string) =>
      model.replace(/(<item\b[^>]*transform="(?:\S+ ){9})\S+/, `$1${"0".repeat(200_000)}x`);
    const started = performance.now();
    expect(await edited(long)).toEqual(unreadable);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("reads a vertex's coordinates from its own attributes, not from inside another's value", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({ objects: [coin()], items: [{ object: 0, at: [120, 120] }] }),
    );
    const bounds = async () => (await readLayout(await readBambuPackage(zip))).plates[0].items[0].bounds;
    const before = await bounds();
    for (const name of Object.keys(zip.files).filter((n) => n.endsWith(".model"))) {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, xml.replaceAll("<vertex ", `<vertex e:note=' x="400"' `));
    }
    expect(await bounds()).toEqual(before);
  });

  it("gives the components a merge makes a UUID where the package's objects carry one, and none where they don't", async () => {
    for (const uuids of [true, false]) {
      const zip = await JSZip.loadAsync(
        await bambuProject({
          objects: [coin(), logo()],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
        }),
      );
      // Each object's mesh in the main model, as some writers keep it.
      let root = await zip.file("3D/3dmodel.model")!.async("string");
      for (const [i, name] of ["3D/Objects/object_1.model", "3D/Objects/object_2.model"].entries()) {
        const mesh = (await zip.file(name)!.async("string")).match(/<mesh>[\s\S]*<\/mesh>/)![0];
        root = root.replace(
          new RegExp(`(<object id="${2 * i + 2}"[^>]*>)<components>[\\s\\S]*?</components>`),
          `$1${mesh}`,
        );
        zip.remove(name);
      }
      zip.file("3D/3dmodel.model", uuids ? root : root.replaceAll(/ p:UUID="[^"]*"/g, ""));
      const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
      expect(issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
      const out = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
      const made = [...out.matchAll(/<component\b[^>]*>/g)].map((m) => m[0]);
      expect(made).toHaveLength(2);
      for (const tag of made) expect(/ p:UUID="[0-9a-f-]{36}"/.test(tag)).toBe(uuids);
    }
  });

  it("merges build items written with an end tag as whole elements", async () => {
    const zip = await JSZip.loadAsync(
      await bambuProject({
        objects: [coin(), logo(2)],
        items: [
          { object: 0, at: [60, 60] },
          { object: 0, at: [180, 60] },
          { object: 1, at: [60, 60] },
        ],
      }),
    );
    const model = await zip.file("3D/3dmodel.model")!.async("string");
    zip.file("3D/3dmodel.model", model.replace(/(<item\b[^>]*?)\s*\/>/g, "$1></item>"));
    const { issues, copy } = await fixed(await zip.generateAsync({ type: "uint8array" }));
    expect(issues.map((issue) => issue.fix)).toContain("merge-objects");
    const written = await (await JSZip.loadAsync(copy!)).file("3D/3dmodel.model")!.async("string");
    // The logo's item gone whole, and the coin's renamed one still paired.
    expect([[...written.matchAll(/<item\b/g)].length, [...written.matchAll(/<\/item>/g)].length]).toEqual([2, 2]);
  });

  it("takes in the inside of a triangle in a cell its edge crosses, and turns a tower a quarter exactly", () => {
    const flat = towerSettings({
      layer_height: "0.2",
      prime_tower_rib_wall: "0",
      prime_tower_brim_width: "0",
      filament_prime_volume: ["10"],
    });
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    // A face from (10, 80) to (290, 180), over a bed so large its cells are 100 mm: in the cell from (100, 0), the
    // face covers Y 80 to 100 though neither the cell's middle nor a corner of the face is in it.
    const face = {
      parts: [
        {
          mesh: {
            positions: Float32Array.from([10, 80, 2, 290, 80, 2, 290, 180, 2]),
            triangles: Uint32Array.from([0, 1, 2]),
            painted: new Set<number>(),
            unpainted: true,
            unreadable: false,
          },
          matrix: identity,
        },
      ],
      lift: 0,
    } as unknown as LayoutItem;
    const huge = { minX: 0, minY: 0, maxX: 200_000, maxY: 200_000 };
    const plate = { footprint: plateFootprint({ items: [face], origin: [0, 0] }, huge, []), filaments: 2, height: 2 };
    expect(plate.footprint.cell).toBe(100);
    expect(towerClear(plate, huge, flat, 120, 86)).toBe(false);
    expect(towerClear(plate, huge, flat, 120, 30)).toBe(true);

    // A tower turned 90 degrees on a bed just its size, about its corner at the bed's right edge.
    const sizing = { footprint: plateFootprint({ items: [], origin: [0, 0] }, huge, []), filaments: 2, height: 2 };
    const [width, depth] = towerSize(sizing, flat);
    const bed = { minX: 0, minY: 0, maxX: depth, maxY: width };
    const fitted = { footprint: plateFootprint({ items: [], origin: [0, 0] }, bed, []), filaments: 2, height: 2 };
    const turned = { ...flat, rotation: 90 };
    expect(towerFootprint(fitted, turned, depth, 0)).toEqual({ minX: 0, minY: 0, maxX: depth, maxY: width });
    expect(towerClear(fitted, bed, turned, depth, 0)).toBe(true);
  });

  it("confirms an overlap the coarse rows overstate before it counts", () => {
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    const item = (name: string, meshes: MeshSpec[]) => {
      const vertices = meshes.flatMap((mesh) => mesh.vertices);
      const axis = (k: number) => vertices.map((v) => v[k]);
      return {
        name,
        parts: meshes.map((mesh) => ({
          mesh: {
            positions: Float32Array.from(mesh.vertices.flat()),
            triangles: Uint32Array.from(mesh.triangles.flat()),
            painted: new Set<number>(),
            unpainted: true,
            unreadable: false,
          },
          matrix: identity,
        })),
        world: {
          min: [Math.min(...axis(0)), Math.min(...axis(1)), Math.min(...axis(2))],
          max: [Math.max(...axis(0)), Math.max(...axis(1)), Math.max(...axis(2))],
        },
        lift: 0,
      } as unknown as LayoutItem;
    };
    // A diamond 14 mm across and `d` deep at Y 0.0125, sunk in a block; a part of its own far off stretches the rows
    // shared with the block to 1 mm, so the coarse rows are 0.025 mm and the first one sees the diamond's full width.
    const diamond = (d: number): MeshSpec => ({
      vertices: [0, 2].flatMap((z): Vec3[] => [
        [0, 0.0125, z],
        [7, 0.0125 - d / 2, z],
        [14, 0.0125, z],
        [7, 0.0125 + d / 2, z],
      ]),
      // prettier-ignore
      triangles: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
    });
    const block = item("Block", [box([-1, -0.5], [15, 1], 2)]);
    const shallow = item("Diamond", [diamond(0.02), box([50, 0], [51, 1], 2)]);
    // 0.14 mm², under the threshold, though the coarse rows put it at 0.35.
    expect(solidsOverlap(shallow, block)).toBe(false);
    expect(solidsOverlap(item("Diamond", [diamond(0.1), box([50, 0], [51, 1], 2)]), block)).toBe(true);
  });

  describe("for a slicer reading PrusaSlicer's projects (eufyMake Studio)", () => {
    const EUFY = eufymakeThreeMfRules;
    const M5C = { id: "ankermake-m5c", nozzle: "0.4" };

    async function copyFor(bytes: Uint8Array, options = {}) {
      const run = await runThreeMfCheck(bytes, EUFY, options);
      const copy = run.zip ? await run.zip.generateAsync({ type: "uint8array" }) : null;
      return { ...run.result, copy };
    }

    async function filesOf(copy: Uint8Array) {
      const zip = await JSZip.loadAsync(copy);
      const text = async (name: string) => (await zip.file(name)?.async("string")) ?? null;
      const configText = (await text("Metadata/Slic3r_PE.config"))!;
      return {
        names: Object.keys(zip.files)
          .filter((name) => !zip.files[name].dir)
          .toSorted(),
        model: (await text("3D/3dmodel.model"))!,
        objects: (await text("Metadata/Slic3r_PE_model.config"))!,
        configText,
        config: Object.fromEntries([...configText.matchAll(/^; (\w+) = (.*)$/gm)].map((m) => [m[1], m[2]])),
      };
    }

    /** Where each build item's mesh lies on the bed, across X and Y. */
    function itemExtents(model: string) {
      const meshes = new Map(
        [...model.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)].map((m) => [
          m[1],
          [...m[2].matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)].map((v) => v.slice(1, 4).map(Number)),
        ]),
      );
      return [...model.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)].map((m) => {
        const t = m[2].split(" ").map(Number);
        const xs = meshes.get(m[1])!.map(([x, y, z]) => x * t[0] + y * t[3] + z * t[6] + t[9]);
        const ys = meshes.get(m[1])!.map(([x, y, z]) => x * t[1] + y * t[4] + z * t[7] + t[10]);
        return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
      });
    }

    it("makes a project eufyMake Studio's own for the printer, a plate at a time, in one filament", async () => {
      const bytes = await bambuProject({
        objects: [coin(), logo(), { name: "Token", mesh: box([-10, -10], [10, 10], 2), extruder: 2 }],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
          { object: 2, at: [60, 180], plate: 2 },
        ],
        plates: 2,
      });
      const first = await copyFor(bytes, { printer: M5C });
      expect(first.printer).toEqual(M5C);
      expect(first.needsPrinter).toBe(false);
      expect(first.issues).toEqual([
        { check: "project", problem: "other-slicer", plate: null, fix: "convert" },
        {
          check: "overlapping-objects",
          problem: "overlapping-objects",
          plate: 1,
          objects: ["Coin", "Logo"],
          fix: "merge-objects",
        },
        { check: "project", problem: "several-plates", plate: null, fix: "split-plates" },
        { check: "project", problem: "several-filaments", plate: null, fix: "one-filament" },
      ]);
      expect(first.plates).toEqual([1, 2]);

      // The first plate by default: the coin and its logo as one object, its parts all on the one filament.
      const one = await filesOf(first.copy!);
      expect(one.names).toEqual([
        "3D/3dmodel.model",
        "Metadata/Slic3r_PE.config",
        "Metadata/Slic3r_PE_model.config",
        "[Content_Types].xml",
        "_rels/.rels",
      ]);
      expect(one.configText).toMatch(/^; generated by Thingport for eufyMake Studio 3D 1\.5\.27\S* on /);
      expect(one.config).toMatchObject({
        printer_settings_id: "AnkerMake M5C 0.4 mm Nozzle",
        print_settings_id: "Normal - M5C 0.4mm - PLA+ Basic",
        // The coin's red: as many of its triangles as of the logo's, and the first filament.
        filament_settings_id: '"AnkerMake PLA+ Basic (Red)"',
        layer_height: "0.2",
      });
      expect(one.model).toContain('<metadata name="slic3rpe:Version3mf">1</metadata>');
      expect(one.model).not.toMatch(/paint_color|mmu_segmentation/);
      expect(one.model.match(/<item /g)).toHaveLength(1);
      expect(one.objects.match(/<volume /g)).toHaveLength(2);
      expect([...one.objects.matchAll(/key="extruder" value="(\d+)"/g)].map((m) => m[1])).toEqual(["1", "1", "1"]);
      // On the M5C's 220 mm bed, where the adapter puts the plate.
      const [coinOn] = itemExtents(one.model);
      expect(coinOn.minX).toBeGreaterThanOrEqual(0);
      expect(coinOn.maxX).toBeLessThanOrEqual(220);
      expect(coinOn.maxX - coinOn.minX).toBeCloseTo(40, 4);
      expect(coinOn.minY).toBeGreaterThanOrEqual(0);
      expect(coinOn.maxY).toBeLessThanOrEqual(220);

      // The second plate on its own, moved from where it lay beside the first onto the bed.
      const two = await filesOf((await copyFor(bytes, { printer: M5C, plate: 2 })).copy!);
      expect(two.model.match(/<item /g)).toHaveLength(1);
      const [token] = itemExtents(two.model);
      expect(token.maxX - token.minX).toBeCloseTo(20, 4);
      expect(token.minX).toBeGreaterThanOrEqual(0);
      expect(token.maxX).toBeLessThanOrEqual(220);
      expect(token.minY).toBeGreaterThanOrEqual(0);
      expect(token.maxY).toBeLessThanOrEqual(220);
      expect(two.config.filament_settings_id).toBe('"AnkerMake PLA+ Basic (Green)"');

      // Checked again, the copy is eufyMake Studio's own project for the M5C, which goes as it is.
      expect(await copyFor(first.copy!)).toEqual({
        printer: M5C,
        needsPrinter: false,
        issues: [],
        plates: [1],
        copy: null,
      });
      // For another printer it's made that printer's.
      const m5 = await copyFor(first.copy!, { printer: { id: "ankermake-m5", nozzle: "0.4" } });
      expect(m5.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      expect((await filesOf(m5.copy!)).config.printer_settings_id).toBe("AnkerMake M5 0.4 mm Nozzle");
    });

    it("keeps the designer's changes on eufyMake Studio's presets, and their layer height where the printer has it", async () => {
      const settings = {
        ...P1S_SETTINGS,
        filament_type: ["PETG", "PETG"],
        filament_colour: ["#FFFFFF", "#000000"],
        layer_height: "0.12",
        wall_loops: "5",
        brim_type: "no_brim",
        different_settings_to_system: ["layer_height;wall_loops;brim_type", "", ""],
      };
      const project = (layerHeight: string) =>
        bambuProject({
          objects: [coin()],
          items: [{ object: 0, at: [128, 128] }],
          settings: { ...settings, layer_height: layerHeight },
        });

      const { issues, copy } = await copyFor(await project("0.12"), { printer: M5C });
      expect(issues).toEqual([{ check: "project", problem: "other-slicer", plate: null, fix: "convert" }]);
      expect((await filesOf(copy!)).config).toMatchObject({
        print_settings_id: "Normal - M5C 0.4mm - PETG",
        // White, not the clear PETG of the same colour.
        filament_settings_id: '"PETG (White)"',
        layer_height: "0.12",
        perimeters: "5",
        brim_type: "no_brim",
      });
      // Thinner than the printer prints: the print preset's.
      const heightOf = async (height: string) =>
        (await filesOf((await copyFor(await project(height), { printer: M5C })).copy!)).config.layer_height;
      expect(await heightOf("0.04")).toBe("0.2");
      // One it prints, however near a preset's: the designer's.
      expect(await heightOf("0.203")).toBe("0.203");
    });

    it("keeps the designer's support mode and fuzzy skin, which PrusaSlicer names its own way", async () => {
      const configWith = async (changes: Record<string, string>) => {
        const bytes = await bambuProject({
          objects: [coin()],
          items: [{ object: 0, at: [128, 128] }],
          settings: {
            ...P1S_SETTINGS,
            ...changes,
            different_settings_to_system: [Object.keys(changes).join(";"), "", ""],
          },
        });
        return (await filesOf((await copyFor(bytes, { printer: M5C })).copy!)).config;
      };
      // Supports only where painted or enforced, not everywhere they'd help.
      expect(await configWith({ enable_support: "1", support_type: "normal(manual)" })).toMatchObject({
        support_material: "1",
        support_material_auto: "0",
      });
      expect((await configWith({ enable_support: "1", support_type: "tree(auto)" })).support_material_auto).toBe("1");
      // Bambu Studio's all walls is PrusaSlicer 2.5's all, the nearest it has.
      expect(
        await configWith({ fuzzy_skin: "allwalls", fuzzy_skin_thickness: "0.2", fuzzy_skin_point_distance: "0.5" }),
      ).toMatchObject({ fuzzy_skin: "all", fuzzy_skin_thickness: "0.2", fuzzy_skin_point_dist: "0.5" });
      expect((await configWith({ fuzzy_skin: "external" })).fuzzy_skin).toBe("external");
      // The ironing mode as well as ironing, and the seam: Bambu Studio's back is PrusaSlicer's rear.
      expect(await configWith({ ironing_type: "topmost" })).toMatchObject({ ironing: "1", ironing_type: "topmost" });
      expect((await configWith({ seam_position: "back" })).seam_position).toBe("rear");
      expect((await configWith({ seam_position: "random" })).seam_position).toBe("random");
      // Left as they were, the preset's.
      expect(await configWith({ wall_loops: "3" })).toMatchObject({
        fuzzy_skin: "none",
        support_material_auto: "1",
        ironing_type: "no ironing",
        seam_position: "aligned",
      });
    });

    it("keeps an object's own support mode, fuzzy skin and seam, which PrusaSlicer names its own way", async () => {
      // The project's supports everywhere they'd help; the coin's own only where painted or enforced.
      const bytes = await bambuProject({
        objects: [
          {
            ...coin(),
            settings: {
              enable_support: "1",
              support_type: "normal(manual)",
              fuzzy_skin: "allwalls",
              seam_position: "back",
            },
          },
        ],
        items: [{ object: 0, at: [128, 128] }],
        settings: {
          ...P1S_SETTINGS,
          enable_support: "1",
          support_type: "normal(auto)",
          different_settings_to_system: ["enable_support;support_type", "", ""],
        },
      });
      const { config, objects } = await filesOf((await copyFor(bytes, { printer: M5C })).copy!);
      expect(config.support_material_auto).toBe("1");
      const own = (key: string) =>
        new RegExp(`<metadata type="object" key="${key}" value="([^"]*)"/>`).exec(objects)?.[1] ?? null;
      expect(["support_material", "support_material_auto", "fuzzy_skin", "seam_position"].map(own)).toEqual([
        "1",
        "0",
        "all",
        "rear",
      ]);
    });

    it("keeps a part's own fuzzy skin and ironing mode, which PrusaSlicer takes from a part too", async () => {
      const part = {
        ...coin(),
        settings: { fuzzy_skin: "external", fuzzy_skin_thickness: "0.2", ironing_type: "top", seam_position: "back" },
      };
      const bytes = await bambuProject({
        objects: [{ name: "Coin", parts: [part, logo(1)] }],
        items: [{ object: 0, at: [128, 128] }],
        settings: P1S_SETTINGS,
      });
      const { objects } = await filesOf((await copyFor(bytes, { printer: M5C })).copy!);
      const volumes = [...objects.matchAll(/<volume [^>]*>([\s\S]*?)<\/volume>/g)].map((m) =>
        Object.fromEntries(
          [...m[1].matchAll(/<metadata type="volume" key="(\w+)" value="([^"]*)"\/>/g)].map((k) => [k[1], k[2]]),
        ),
      );
      expect(volumes.map((v) => v.name)).toEqual(["Coin", "Logo"]);
      expect(volumes[0]).toMatchObject({ fuzzy_skin: "external", fuzzy_skin_thickness: "0.2", ironing_type: "top" });
      // The seam is the object's, and a part without its own leaves the project's.
      expect(volumes[0]).not.toHaveProperty("seam_position");
      expect(volumes[1]).not.toHaveProperty("fuzzy_skin");
    });

    it("prints paint past the project's filaments in the part's own, as Bambu Studio does", async () => {
      // On filament 2, all of it painted 9 of a project of two.
      const bytes = await bambuProject({
        objects: [{ ...coin(2), paint: "6C" }],
        items: [{ object: 0, at: [128, 128] }],
        settings: { ...P1S_SETTINGS, filament_type: ["PETG", "PETG"], filament_colour: ["#FFFFFF", "#000000"] },
      });
      const { copy } = await copyFor(bytes, { printer: M5C });
      expect((await filesOf(copy!)).config.filament_settings_id).toBe('"PETG (Black)"');
    });

    it("says colours are lost only where a plate prints in several filaments", async () => {
      const bytes = await bambuProject({
        objects: [coin(1), { name: "Token", mesh: box([-10, -10], [10, 10], 2), extruder: 2 }],
        items: [
          { object: 0, at: [128, 128] },
          { object: 1, at: [128, 128], plate: 2 },
        ],
        plates: 2,
      });
      const { issues, plates, copy } = await copyFor(bytes, { printer: M5C, plate: 2 });
      expect(issues.map((issue) => issue.problem)).toEqual(["other-slicer", "several-plates"]);
      expect(plates).toEqual([1, 2]);
      // Each plate's copy in its own filament: the token's green.
      expect((await filesOf(copy!)).config.filament_settings_id).toBe('"AnkerMake PLA+ Basic (Green)"');
    });

    it("prints in the filament most of the plate is in, every instance counted and painted parts by their paint", async () => {
      const peg = { name: "Peg", mesh: box([-3, -3], [3, 3], 2), extruder: 2 };
      const block = {
        name: "Block",
        mesh: joined(box([-10, -10], [-1, 10], 2), box([1, -10], [10, 10], 2)),
        extruder: 1,
      };
      const pegs = await bambuProject({
        objects: [peg, block],
        items: [
          { object: 0, at: [40, 60] },
          { object: 0, at: [60, 60] },
          { object: 0, at: [80, 60] },
          { object: 1, at: [150, 150] },
        ],
      });
      // Three pegs of 12 triangles in the green outweigh the block's 24 in the red.
      expect((await filesOf((await copyFor(pegs, { printer: M5C })).copy!)).config.filament_settings_id).toBe(
        '"AnkerMake PLA+ Basic (Green)"',
      );
      // A part on the red painted all over in the green prints in the green, the one filament it uses.
      const painted = await bambuProject({
        objects: [{ ...coin(1), paint: "8" }],
        items: [{ object: 0, at: [128, 128] }],
      });
      const { issues, copy } = await copyFor(painted, { printer: M5C });
      expect(issues).toEqual([{ check: "project", problem: "other-slicer", plate: null, fix: "convert" }]);
      expect((await filesOf(copy!)).config.filament_settings_id).toBe('"AnkerMake PLA+ Basic (Green)"');
      // Each triangle cut in four, three pieces painted green and one red: the green by three to one.
      expect(paintShares("48181")).toEqual(
        new Map([
          [2, 0.75],
          [1, 0.25],
        ]),
      );
      const split = await bambuProject({
        objects: [{ ...coin(1), paint: "48181" }],
        items: [{ object: 0, at: [128, 128] }],
      });
      expect((await filesOf((await copyFor(split, { printer: M5C })).copy!)).config.filament_settings_id).toBe(
        '"AnkerMake PLA+ Basic (Green)"',
      );
    });

    it("shares a split triangle among the filaments its pieces are in, by how much each paints", () => {
      // Cut on two sides: the half across is read first, then the two quarters (Bambu Studio's TriangleSelector).
      expect(paintShares("8442")).toEqual(
        new Map([
          [1, 3 / 4],
          [2, 1 / 4],
        ]),
      );
      expect(paintShares("C")).toBeNull();
      // A whole triangle's shares, for every short code, cut-off ones too.
      for (const len of [1, 2, 3])
        for (let n = 0; n < 16 ** len; n++) {
          const shares = paintShares(n.toString(16).toUpperCase().padStart(len, "0"));
          expect([...(shares ?? new Map([[0, 1]])).values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
        }
      // Six thirds of a triangle in filament 1 are as many as two whole ones in filament 2, though floating point adds
      // them up to 1.9999999999999998: the lower filament.
      const items = (parts: [number, number][]) =>
        parts.map(
          ([filament, count]) => ({ filamentTriangles: new Map([[filament, count]]) }) as unknown as LayoutItem,
        );
      const thirds = Array.from({ length: 6 }, (): [number, number] => [1, 1 / 3]);
      expect(mainFilament(items([...thirds, [2, 2]]))).toBe(1);
      expect(mainFilament(items([[2, 2], ...thirds]))).toBe(1);
      expect(mainFilament(items([...thirds, [2, 2.5]]))).toBe(2);
    });

    it("keeps an object's own layer height only where the printer prints it", async () => {
      const bytes = await bambuProject({
        objects: [
          { ...coin(), settings: { layer_height: "0.04" } },
          { ...coin(), name: "Fine coin", settings: { layer_height: "0.12" } },
        ],
        items: [
          { object: 0, at: [80, 128] },
          { object: 1, at: [180, 128] },
        ],
      });
      // The M5C 0.4's prints are 0.08 to 0.32 mm high: the 0.04 gives way to the plate's, the 0.12 stays.
      const { objects } = await filesOf((await copyFor(bytes, { printer: M5C })).copy!);
      expect([...objects.matchAll(/key="layer_height" value="([^"]*)"/g)].map((m) => m[1])).toEqual(["0.12"]);
    });

    it("picks the filament preset by the colour a PrusaSlicer project gives its filament", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      const zip = await JSZip.loadAsync((await copyFor(bytes, { printer: M5C })).copy!);
      const config = await zip.file("Metadata/Slic3r_PE.config")!.async("string");
      // Clear PETG: an eight-digit colour, under the printer's own extruder colour.
      expect(config).toMatch(/\n; extruder_colour = #[0-9A-F]{6}\n/);
      zip.file(
        "Metadata/Slic3r_PE.config",
        config
          .replace(/\n; filament_colour = [^\n]*/, "\n; filament_colour = #FFFFFFCF")
          .replace(/\n; filament_type = [^\n]*/, "\n; filament_type = PETG")
          .replace(/\n; filament_settings_id = [^\n]*/, '\n; filament_settings_id = "PETG (Transparent)"'),
      );
      const m5 = await copyFor(await zip.generateAsync({ type: "uint8array" }), {
        printer: { id: "ankermake-m5", nozzle: "0.4" },
      });
      expect((await filesOf(m5.copy!)).config.filament_settings_id).toBe('"PETG (Transparent)"');
    });

    it("says when the filament's material has no print on the printer, and puts it on the nearest one", async () => {
      const project = (type: string) =>
        bambuProject({
          objects: [coin()],
          items: [{ object: 0, at: [128, 128] }],
          settings: { ...P1S_SETTINGS, filament_type: [type, type], filament_settings_id: [`Generic ${type}`, ""] },
        });
      const hips = await copyFor(await project("HIPS"), { printer: M5C });
      expect(hips.issues).toContainEqual({
        check: "project",
        problem: "no-material-preset",
        plate: 1,
        fix: "nearest-preset",
      });
      expect((await filesOf(hips.copy!)).config.print_settings_id).toBe("Normal - M5C 0.4mm - PLA+ Basic");
      const pla = await copyFor(await project("PLA"), { printer: M5C });
      expect(pla.issues.map((issue) => issue.problem)).not.toContain("no-material-preset");
    });

    it("copies the objects the check read, past a commented-out one in a part's file", async () => {
      const zip = await JSZip.loadAsync(
        await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] }),
      );
      const vertices = async () => {
        const { copy } = await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
        return (await filesOf(copy!)).model.match(/<vertex /g)?.length;
      };
      const live = await vertices();
      // An old version of the coin's mesh, commented out before it with its id: a frame of four boxes.
      const part = await zip.file("3D/Objects/object_1.model")!.async("string");
      zip.file(
        "3D/Objects/object_1.model",
        part.replace(
          "<resources>",
          `<resources><!-- <object id="1" type="model">${meshXml(frame(30, 10, 2))}</object> -->`,
        ),
      );
      expect(live).toBe(8);
      expect(await vertices()).toBe(live);
    });

    it("says when the copy leaves out settings an object has for some heights, but not a range that only changes filament", async () => {
      const project = (options: string) =>
        bambuProject({
          objects: [coin()],
          items: [{ object: 0, at: [128, 128] }],
          files: {
            "Metadata/layer_config_ranges.xml": `<objects><object id="1"><range min_z="0" max_z="1">${options}</range></object></objects>`,
          },
        });
      const walls = await copyFor(await project('<option opt_key="wall_loops">4</option>'), { printer: M5C });
      expect(walls.issues).toContainEqual({
        check: "project",
        problem: "height-ranges",
        plate: 1,
        fix: "drop-height-ranges",
      });
      expect(walls.copy).not.toBeNull();
      const filament = await copyFor(await project('<option opt_key="extruder">1</option>'), { printer: M5C });
      expect(filament.issues.map((issue) => issue.problem)).not.toContain("height-ranges");
      // A PrusaSlicer project's own ranges too, which the adapter doesn't carry across: on its one bed.
      const m5 = await copyFor(await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] }), {
        printer: { id: "ankermake-m5", nozzle: "0.4" },
      });
      const prusaRanged = async (options: string) => {
        const zip = await JSZip.loadAsync(m5.copy!);
        zip.file(
          "Metadata/Prusa_Slicer_layer_config_ranges.xml",
          `<?xml version="1.0" encoding="utf-8"?>\n<objects>\n <object id="1">\n  <range min_z="0" max_z="1">${options}</range>\n </object>\n</objects>\n`,
        );
        return copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
      };
      const height = await prusaRanged(
        '<option opt_key="extruder">1</option><option opt_key="layer_height">0.1</option>',
      );
      expect(height.issues).toContainEqual({
        check: "project",
        problem: "height-ranges",
        plate: 1,
        fix: "drop-height-ranges",
      });
      const prusaFilament = await prusaRanged('<option opt_key="extruder">1</option>');
      expect(prusaFilament.issues.map((issue) => issue.problem)).not.toContain("height-ranges");
      // Read as the slicer reads the ranges: a place's first entry, and only a place that's one.
      const ranges = (objects: string) =>
        rangeSettingPlaces({ "Metadata/layer_config_ranges.xml": `<objects>${objects}</objects>` });
      const walls4 = '<range min_z="0" max_z="1"><option opt_key="wall_loops">4</option></range>';
      const extruder = '<range min_z="0" max_z="1"><option opt_key="extruder">1</option></range>';
      expect([...ranges(`<object>${walls4}</object><object id="0">${walls4}</object>`)]).toEqual([]);
      expect([...ranges(`<object id="1">${extruder}</object><object id="1">${walls4}</object>`)]).toEqual([]);
      expect([...ranges(`<object id="2">${walls4}</object>`)]).toEqual([2]);
    });

    it("takes a project of eufyMake Studio's on a printer the site doesn't take as another printer's, not another slicer's", async () => {
      const m5 = await copyFor(await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] }), {
        printer: { id: "ankermake-m5", nozzle: "0.4" },
      });
      const on = async (preset: string, options = {}) => {
        const zip = await JSZip.loadAsync(m5.copy!);
        const config = await zip.file("Metadata/Slic3r_PE.config")!.async("string");
        zip.file(
          "Metadata/Slic3r_PE.config",
          config.replace(/\n; printer_settings_id = [^\n]*/, `\n; printer_settings_id = ${preset}`),
        );
        return copyFor(await zip.generateAsync({ type: "uint8array" }), options);
      };
      const hotend = await on("AnkerMake M5 All Metal Hotend 0.4 mm Nozzle");
      expect(hotend).toMatchObject({ needsPrinter: true, copy: null });
      expect(hotend.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      // Its name read as the slicer reads it, escapes and all.
      const escaped = await on("AnkerMake M5 All Metal Hotend 0.4 mm\\ Nozzle");
      expect(escaped.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      // So it stays once a printer is picked, the copy made for that one.
      const picked = await on("AnkerMake M5 All Metal Hotend 0.4 mm Nozzle", { printer: M5C });
      expect(picked.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      expect(picked.copy).not.toBeNull();
      // A preset it hasn't is another slicer's.
      const other = await on("Original Prusa MK4");
      expect(other.issues).toEqual([{ check: "project", problem: "other-slicer", plate: null, fix: "convert" }]);
    });

    it("picks the finish the project's own filament name says, not the one the printer's preset is named", async () => {
      const silk = { filament_settings_id: ["Workshop PLA Silk", "Workshop PLA Silk"], filament_colour: ["#FFD700"] };
      const bytes = await bambuProject({
        objects: [coin()],
        items: [{ object: 0, at: [128, 128] }],
        settings: { ...P1S_SETTINGS, ...silk },
      });
      const wanted = {
        print_settings_id: "Fast - M5C 0.4mm - PLA+ Silk",
        filament_settings_id: '"AnkerMake PLA+ Silk (Silk Gold)"',
      };
      expect((await filesOf((await copyFor(bytes, { printer: M5C })).copy!)).config).toMatchObject(wanted);
      // An older project's names as its nested process settings give them, over its own.
      const nested = await bambuProject({
        objects: [coin()],
        items: [{ object: 0, at: [128, 128] }],
        settings: {
          ...P1S_SETTINGS,
          filament_settings_id: ["Workshop PLA Basic", "Workshop PLA Basic"],
          filament_colour: ["#FFD700"],
          process_settings: { "1": { filament_settings_id: silk.filament_settings_id } },
        },
      });
      expect((await filesOf((await copyFor(nested, { printer: M5C })).copy!)).config).toMatchObject(wanted);
      // A PrusaSlicer project's too, made another printer's: its filaments named and coloured as given, the coin on
      // the one given.
      const m5 = await copyFor(await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] }), {
        printer: { id: "ankermake-m5", nozzle: "0.4" },
      });
      const prusaWith = async (names: string, colours: string, filament: number, nozzles = "0.4", types = "PLA") => {
        const zip = await JSZip.loadAsync(m5.copy!);
        const config = await zip.file("Metadata/Slic3r_PE.config")!.async("string");
        zip.file(
          "Metadata/Slic3r_PE.config",
          config
            .replace(/\n; filament_colour = [^\n]*/, `\n; filament_colour = ${colours}`)
            .replace(/\n; filament_type = [^\n]*/, `\n; filament_type = ${types}`)
            .replace(/\n; nozzle_diameter = [^\n]*/, `\n; nozzle_diameter = ${nozzles}`)
            .replace(/\n; filament_settings_id = [^\n]*/, `\n; filament_settings_id = ${names}`),
        );
        const objects = await zip.file("Metadata/Slic3r_PE_model.config")!.async("string");
        zip.file(
          "Metadata/Slic3r_PE_model.config",
          objects.replaceAll('key="extruder" value="1"', `key="extruder" value="${filament}"`),
        );
        return copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
      };
      const prusa = await prusaWith('"Workshop PLA Silk"', "#FFD700", 1);
      expect(prusa.issues[0]).toMatchObject({ problem: "other-printer", fix: "retarget" });
      expect((await filesOf(prusa.copy!)).config).toMatchObject(wanted);
      // Two extruders', the second's named and coloured bare after a quoted first: each at its own place.
      const mixed = await prusaWith('"Workshop PLA Basic";Workshop PLA Silk', '"#FF0000";#FFD700', 2, "0.4,0.4");
      expect((await filesOf(mixed.copy!)).config).toMatchObject(wanted);
      // Its types too: the second's bare after a quoted first, the presets picked by it.
      for (const types of ['"PLA";ABS', "PLA;ABS"]) {
        const abs = await prusaWith('"Spool A";Spool B', '"#FF0000";#000000', 2, "0.4,0.4", types);
        expect((await filesOf(abs.copy!)).config.print_settings_id).toBe("Normal - M5C 0.4mm - ABS");
      }
    });

    it("keeps an object's brim type in a PrusaSlicer project's copy without the project's brim of no width", async () => {
      const m5 = await copyFor(await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] }), {
        printer: { id: "ankermake-m5", nozzle: "0.4" },
      });
      const prusaBrim = async (own: Record<string, string>) => {
        const zip = await JSZip.loadAsync(m5.copy!);
        const config = await zip.file("Metadata/Slic3r_PE.config")!.async("string");
        zip.file(
          "Metadata/Slic3r_PE.config",
          `${config.replace(/\n; brim_(?:type|width) = [^\n]*/g, "").trimEnd()}\n; brim_width = 0\n`,
        );
        const objects = await zip.file("Metadata/Slic3r_PE_model.config")!.async("string");
        const metadata = Object.entries(own)
          .map(([key, value]) => `\n  <metadata type="object" key="${key}" value="${value}"/>`)
          .join("");
        zip.file("Metadata/Slic3r_PE_model.config", objects.replace(/(<object id="\d+"[^>]*>)/, `$1${metadata}`));
        const { objects: copied } = await filesOf(
          (await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C })).copy!,
        );
        return Object.fromEntries(
          [...copied.matchAll(/<metadata type="object" key="(brim_\w+)" value="([^"]*)"\/>/g)].map((m) => [m[1], m[2]]),
        );
      };
      // An object setting its brim type alone keeps it, its width the profile's, not the project's 0, which reads as
      // no brim; one setting its width keeps that.
      expect(await prusaBrim({ brim_type: "outer_only" })).toEqual({ brim_type: "outer_only" });
      expect(await prusaBrim({ brim_type: "outer_only", brim_width: "0" })).toEqual({
        brim_type: "no_brim",
        brim_width: "0",
      });
      expect(await prusaBrim({ brim_type: "outer_only", brim_width: "3" })).toEqual({
        brim_type: "outer_only",
        brim_width: "3",
      });
    });

    it("makes a copy of the site's slicer's own project whose objects stand beyond its bed, as of any other", async () => {
      const made = await copyFor(await bambuProject({ objects: [coin()], items: [{ object: 0, at: [110, 110] }] }), {
        printer: M5C,
      });
      expect((await copyFor(made.copy!)).copy).toBeNull();
      // Its coin 300 mm to the right, off eufyMake Studio's one bed: a copy, the coin on the bed.
      const zip = await JSZip.loadAsync(made.copy!);
      const model = await zip.file("3D/3dmodel.model")!.async("string");
      zip.file(
        "3D/3dmodel.model",
        model.replace(
          /(<item [^>]*transform="(?:\S+ ){9})(\S+)/,
          (_, head: string, x: string) => `${head}${Number(x) + 300}`,
        ),
      );
      const moved = await copyFor(await zip.generateAsync({ type: "uint8array" }));
      expect(moved.issues).toEqual([]);
      const [coinOn] = itemExtents((await filesOf(moved.copy!)).model);
      expect(coinOn.minX).toBeGreaterThanOrEqual(0);
      expect(coinOn.maxX).toBeLessThanOrEqual(220);
    });

    it("checks what's on the plate against the bed the copy prints on, not one the project says", async () => {
      // OrcaSlicer's own project for the M5C, its bed made 300 mm square: the copy's is eufyMake Studio's 220 mm.
      const bytes = await bambuProject({
        objects: [coin()],
        items: [{ object: 0, at: [250, 150] }],
        app: "OrcaSlicer-2.3.0",
        settings: {
          ...P1S_SETTINGS,
          printer_settings_id: "Anker M5C 0.4 nozzle",
          printer_model: "Anker M5C",
          printable_area: ["0x0", "300x0", "300x300", "0x300"],
        },
      });
      const { issues, copy } = await copyFor(bytes, { printer: M5C });
      expect(issues).toContainEqual({ check: "off-bed", problem: "off-bed", plate: 1, objects: ["Coin"], fix: null });
      expect(copy).toBeNull();
    });

    it("makes no copy where something is left for the slicer, the printer's own included", async () => {
      const spire = { name: "Spire", mesh: box([-5, -5], [5, 5], 400), extruder: 1 };
      const bytes = await bambuProject({ objects: [spire], items: [{ object: 0, at: [128, 128] }] });
      const { issues, copy } = await copyFor(bytes, { printer: M5C });
      expect(issues).toContainEqual({ check: "off-bed", problem: "off-bed", plate: 1, objects: ["Spire"], fix: null });
      expect(copy).toBeNull();
    });

    it("reads the project's model settings without their comments, as the check does", async () => {
      const bytes = await bambuProject({
        objects: [coin(), { name: "Token", mesh: box([-10, -10], [10, 10], 2), extruder: 2 }],
        items: [
          { object: 0, at: [128, 128] },
          { object: 1, at: [60, 180], plate: 2 },
        ],
        plates: 2,
      });
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file("Metadata/model_settings.config")!.async("string");
      zip.file(
        "Metadata/model_settings.config",
        xml
          // A plate left out before the first, and the token's row again after it, left out, as another object.
          .replace("<plate>", '<!-- <plate><metadata key="plater_id" value="9"/></plate> --><plate>')
          .replace(
            /(<object id="4">[\s\S]*?<\/object>)/,
            '$1<!-- <object id="4"><metadata key="name" value="Ghost"/><metadata key="wall_loops" value="9"/></object> -->',
          ),
      );
      const commented = await zip.generateAsync({ type: "uint8array" });
      const { plates, copy } = await copyFor(commented, { printer: M5C, plate: 2 });
      expect(plates).toEqual([1, 2]);
      const two = await filesOf(copy!);
      expect(two.model.match(/<item /g)).toHaveLength(1);
      const [token] = itemExtents(two.model);
      expect(token.maxX - token.minX).toBeCloseTo(20, 4);
      expect(token.minX).toBeGreaterThanOrEqual(0);
      expect(token.maxX).toBeLessThanOrEqual(220);
      expect(two.objects).toContain('key="name" value="Token"');
      expect(two.objects).not.toMatch(/Ghost|perimeters/);
    });

    it("copies a plate's items past a CDATA section and an instruction holding build items", async () => {
      const bytes = await bambuProject({
        objects: [coin(), { name: "Token", mesh: box([-10, -10], [10, 10], 2), extruder: 2 }],
        items: [
          { object: 0, at: [128, 128] },
          { object: 1, at: [60, 180], plate: 2 },
        ],
        plates: 2,
      });
      const zip = await JSZip.loadAsync(bytes);
      const root = await zip.file("3D/3dmodel.model")!.async("string");
      zip.file(
        "3D/3dmodel.model",
        root
          .replace(" <build>", ' <build><![CDATA[<item objectid="99"/>]]>')
          .replace(" </build>", ' </build>\n <?note <!-- <build><item objectid="2"/> --> ?>'),
      );
      const odd = await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C, plate: 2 });
      const plain = await copyFor(bytes, { printer: M5C, plate: 2 });
      expect(odd.issues).toEqual(plain.issues);
      const [oddModel, plainModel] = [(await filesOf(odd.copy!)).model, (await filesOf(plain.copy!)).model];
      expect(oddModel.match(/<item /g)).toHaveLength(1);
      expect(itemExtents(oddModel)).toEqual(itemExtents(plainModel));
    });

    it("copies a project whose model settings hold a comment's opening in a CDATA section", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      const zip = await JSZip.loadAsync(bytes);
      const xml = await zip.file("Metadata/model_settings.config")!.async("string");
      // Valid XML, which the slicer opens: the "<!--" is the CDATA section's text.
      zip.file(
        "Metadata/model_settings.config",
        xml.replace("</config>", "<note><![CDATA[<!--]]></note><!-- note -->\n</config>"),
      );
      const withText = await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
      const plain = await copyFor(bytes, { printer: M5C });
      expect(withText.issues).toEqual(plain.issues);
      expect(withText.copy).not.toBeNull();
    });

    it("sends eufyMake Studio's own project as it is only where its nozzle is the printer's too", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      const native = (await copyFor(bytes, { printer: M5C })).copy!;
      const zip = await JSZip.loadAsync(native);
      const config = await zip.file("Metadata/Slic3r_PE.config")!.async("string");
      expect(config).toContain("\n; nozzle_diameter = 0.4\n");
      // A setting left empty doesn't take the line after it for its value.
      zip.file(
        "Metadata/Slic3r_PE.config",
        config.replace("\n; printer_settings_id = ", "\n; printer_label =\n; printer_settings_id = "),
      );
      expect(await copyFor(await zip.generateAsync({ type: "uint8array" }))).toEqual({
        printer: M5C,
        needsPrinter: false,
        issues: [],
        plates: [1],
        copy: null,
      });
      zip.file(
        "Metadata/Slic3r_PE.config",
        config.replace("\n; nozzle_diameter = 0.4\n", "\n; nozzle_diameter = 0.6\n"),
      );
      // Its preset the M5C's 0.4 mm, set to print with a 0.6.
      const changed = await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
      expect(changed.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      expect((await filesOf(changed.copy!)).config.nozzle_diameter).toBe("0.4");
      // Two nozzles, the first the printer's: remade with the one.
      zip.file(
        "Metadata/Slic3r_PE.config",
        config.replace("\n; nozzle_diameter = 0.4\n", "\n; nozzle_diameter = 0.4,0.6\n"),
      );
      const two = await copyFor(await zip.generateAsync({ type: "uint8array" }), { printer: M5C });
      expect(two.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
      expect((await filesOf(two.copy!)).config.nozzle_diameter).toBe("0.4");
    });

    it("makes the copy for the nozzle picked, one the stand-in slicer has no preset of too", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      const wide = { id: "ankermake-m5c", nozzle: "0.8" };
      const run = await copyFor(bytes, { printer: wide });
      expect(run.printer).toEqual(wide);
      expect((await filesOf(run.copy!)).config).toMatchObject({
        printer_settings_id: "AnkerMake M5C 0.8 mm Nozzle",
        nozzle_diameter: "0.8",
      });
    });

    it("waits for an AnkerMake printer and nozzle it takes and has presets for", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      expect(await copyFor(bytes)).toEqual({
        printer: null,
        needsPrinter: true,
        issues: [{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }],
        copy: null,
      });
      const refused = {
        printer: null,
        needsPrinter: true,
        issues: [{ check: "project", problem: "other-printer", plate: null, fix: null }],
      };
      const m5c25 = { printer: { id: "ankermake-m5c", nozzle: "0.25" } };
      // A nozzle it takes no profiles for, and one it takes but eufyMake Studio has no presets of.
      expect(await copyFor(bytes, m5c25)).toEqual({ ...refused, copy: null });
      expect((await runThreeMfCheck(bytes, { ...EUFY, nozzles: undefined }, m5c25)).result).toEqual(refused);
      // Its own project for a nozzle the site doesn't take: another has to be picked.
      const own = (await copyFor(bytes, { printer: M5C })).copy!;
      expect((await runThreeMfCheck(own, { ...EUFY, nozzles: ["0.6"] })).result).toEqual(refused);
      // Its own project for a printer the site doesn't take: another printer's, made the one picked.
      const m5Only = { ...EUFY, printers: ["ankermake-m5"] };
      expect((await runThreeMfCheck(own, m5Only)).result).toEqual({
        printer: null,
        needsPrinter: true,
        issues: [{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }],
      });
      const m5 = await runThreeMfCheck(own, m5Only, { printer: { id: "ankermake-m5", nozzle: "0.4" } });
      expect(m5.result.issues).toEqual([{ check: "project", problem: "other-printer", plate: null, fix: "retarget" }]);
    });

    it("takes no profile for a nozzle the site doesn't, whatever the slicer makes of the one picked", async () => {
      const bytes = await bambuProject({ objects: [coin()], items: [{ object: 0, at: [128, 128] }] });
      // OrcaSlicer's nearest preset to the M5C's 0.8 mm is its 0.6, which this site doesn't take.
      const orca: ThreeMfRules = { slicer: "orcaslicer", brand: "ankermake", nozzles: ["0.8"], checks: ["project"] };
      const run = await runThreeMfCheck(bytes, orca, { printer: { id: "ankermake-m5c", nozzle: "0.8" } });
      expect(run.result).toMatchObject({ needsPrinter: true });
      expect(run.zip).toBeNull();
    });

    it("keeps only the plate's build items, by their place in the build, moved onto the bed", () => {
      const xml =
        '<model><resources><object id="1"/></resources>\n<!-- <build><item objectid="1"/></build> -->\n<build>' +
        '<!-- <item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/> -->' +
        '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 20 0"/>' +
        '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 317 20 0" printable="1"/>' +
        '<item objectid="1"><metadatagroup/></item></build></model>';
      const kept = plateBuild(xml, new Set([1, 2]), [307.2, 0]);
      expect(kept.match(/<item /g)).toHaveLength(2);
      expect(kept).toContain('<item objectid="1" transform="1 0 0 0 1 0 0 0 1 9.8 20 0" printable="1"/>');
      expect(kept).toMatch(/<item objectid="1" transform="1 0 0 0 1 0 0 0 1 -307.2 0 0"><metadatagroup\/><\/item>/);
      expect(plateBuild(xml, null, [0, 0]).match(/<item /g)).toHaveLength(3);
      // Quoted with single quotes, counted and moved as the layout reads them, its transform written once.
      const single =
        "<model><build><item objectid='1' transform='1 0 0 0 1 0 0 0 1 10 20 0'/>" +
        "<item objectid='1' transform='1 0 0 0 1 0 0 0 1 317 20 0'/><item objectid=\"1\"/></build></model>";
      const second = plateBuild(single, new Set([1, 2]), [307.2, 0]);
      expect(second.match(/<item /g)).toHaveLength(2);
      expect(second).toContain("<item objectid='1' transform=\"1 0 0 0 1 0 0 0 1 9.8 20 0\"/>");
      expect(second).toContain('<item objectid="1" transform="1 0 0 0 1 0 0 0 1 -307.2 0 0"/>');
      expect(second.match(/transform=/g)).toHaveLength(2);
    });
  });

  describe("in a worker", () => {
    let dir: string;
    beforeAll(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), "thingport-3mf-check-"));
    });
    afterAll(async () => {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it("writes the copy beside the file and leaves the file as it was", async () => {
      const src = path.join(dir, "coin.3mf");
      const dest = path.join(dir, "coin.makerworld.3mf");
      const bytes = await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      });
      await fs.writeFile(src, bytes);
      const result = await fixThreeMf(src, dest, RULES);
      expect(result.written).toBe(true);
      expect(result.issues.map((issue) => issue.problem)).toEqual(["overlapping-objects"]);
      expect(new Uint8Array(await fs.readFile(src))).toEqual(bytes);
      expect((await checkThreeMf(dest, RULES)).issues).toEqual([]);
    });

    it("never writes the copy over a file already there, the checked one least of all", async () => {
      const src = path.join(dir, "kept.3mf");
      const bytes = await bambuProject({
        objects: [coin(), logo()],
        items: [
          { object: 0, at: [120, 120] },
          { object: 1, at: [120, 120] },
        ],
      });
      await fs.writeFile(src, bytes);
      await expect(fixThreeMf(src, src, RULES)).rejects.toThrow(/EEXIST/);
      expect(new Uint8Array(await fs.readFile(src))).toEqual(bytes);
      // What the worker wrote it to first is gone either way.
      expect((await fs.readdir(dir)).filter((name) => name.endsWith(".part"))).toEqual([]);
      // A name as long as one may be still gets its copy: the worker's file has a short name of its own.
      const long = path.join(dir, `${"é".repeat(110)}.3mf`);
      expect((await fixThreeMf(src, long, RULES)).written).toBe(true);
    });

    it("moves the copy into place whole on a disk without hard links, still never over a file there", async () => {
      const src = path.join(dir, "linkless.3mf");
      await fs.writeFile(
        src,
        await bambuProject({
          objects: [coin(), logo()],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
        }),
      );
      const link = vi.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("no links"), { code: "ENOTSUP" }));
      const copy = vi.spyOn(fs, "copyFile");
      try {
        const dest = path.join(dir, "linkless.makerworld.3mf");
        expect((await fixThreeMf(src, dest, RULES)).written).toBe(true);
        expect((await checkThreeMf(dest, RULES)).issues).toEqual([]);
        // Moved, not copied, so it's never there part written.
        expect(copy).not.toHaveBeenCalled();
        const taken = path.join(dir, "taken.3mf");
        await fs.writeFile(taken, "mine");
        await expect(fixThreeMf(src, taken, RULES)).rejects.toThrow(/EEXIST/);
        expect(await fs.readFile(taken, "utf8")).toBe("mine");
      } finally {
        link.mockRestore();
        copy.mockRestore();
      }
    });

    it("frees the name again when the copy can be neither moved nor copied into place", async () => {
      const src = path.join(dir, "stuck.3mf");
      await fs.writeFile(
        src,
        await bambuProject({
          objects: [coin(), logo()],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
        }),
      );
      const fail = (code: string) => Object.assign(new Error(code), { code });
      const link = vi.spyOn(fs, "link").mockRejectedValue(fail("ENOTSUP"));
      const rename = vi.spyOn(fs, "rename").mockRejectedValue(fail("EXDEV"));
      const copy = vi.spyOn(fs, "copyFile").mockRejectedValue(fail("ENOSPC"));
      const dest = path.join(dir, "stuck.makerworld.3mf");
      try {
        await expect(fixThreeMf(src, dest, RULES)).rejects.toThrow(/ENOSPC/);
      } finally {
        link.mockRestore();
        rename.mockRestore();
        copy.mockRestore();
      }
      await expect(fs.access(dest)).rejects.toThrow(/ENOENT/);
      // So trying again goes through.
      expect((await fixThreeMf(src, dest, RULES)).written).toBe(true);
    });

    it("frees the name again when the file taking it can't be closed", async () => {
      const src = path.join(dir, "unclosed.3mf");
      await fs.writeFile(
        src,
        await bambuProject({
          objects: [coin(), logo()],
          items: [
            { object: 0, at: [120, 120] },
            { object: 1, at: [120, 120] },
          ],
        }),
      );
      const dest = path.join(dir, "unclosed.makerworld.3mf");
      const realOpen = fs.open.bind(fs);
      const link = vi.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("no links"), { code: "ENOTSUP" }));
      const open = vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
        const handle = await realOpen(...args);
        if (args[0] !== dest) return handle;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        };
        return handle;
      });
      try {
        await expect(fixThreeMf(src, dest, RULES)).rejects.toThrow(/EIO/);
      } finally {
        link.mockRestore();
        open.mockRestore();
      }
      await expect(fs.access(dest)).rejects.toThrow(/ENOENT/);
      expect((await fixThreeMf(src, dest, RULES)).written).toBe(true);
    });
  });
});
