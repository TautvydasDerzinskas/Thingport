import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  adapt3mf,
  classify3mf,
  planAdaptation,
  planKey,
  plainModelScanner,
  slicerProfile,
  storedFormat,
  type AdaptPlan,
  type ThreeMfFormat,
} from "../src/adapter";
import { FORMAT_VERSION } from "../src/adapter/format";
import { readPlainPackage } from "../src/adapter/readers/plainProject";

// Pure: no database.

const NS =
  'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"';
const PRODUCTION = 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';

const triangle = (
  id: string,
  name: string,
  colour: string,
  x = 0,
) => `  <object id="${id}" type="model" name="${name}" ${colour}>
   <mesh>
    <vertices><vertex x="${x}" y="0" z="0"/><vertex x="${x + 1}" y="0" z="0"/><vertex x="${x}" y="1" z="0"/><vertex x="${x + 1}" y="1" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="1" v2="3" v3="2"/></triangles>
   </mesh>
  </object>`;

/** A keyring like Thingport's: a base and two letters as parts of one object, the letters another colour; a tag of
 *  its own beside it, painted per triangle. */
function plainModel(unit = "millimeter"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="${unit}" xml:lang="en-US" ${NS}>
 <metadata name="Title">Keyring</metadata>
 <metadata name="Application">Thingport keyring generator</metadata>
 <resources>
  <m:colorgroup id="10"><m:color color="#77916AFF"/></m:colorgroup>
  <m:colorgroup id="11"><m:color color="#F0EEDFFF"/><m:color color="#C52C18"/></m:colorgroup>
  <basematerials id="12"><base name="Black" displaycolor="#000000FF"/></basematerials>
${triangle("1", "base", 'pid="10" pindex="0"')}
${triangle("2", "letter T", 'pid="11" pindex="0"', 5)}
${triangle("3", "letter h", 'pid="11" pindex="0"', 8)}
  <object id="4" type="model" name="Keyring">
   <components>
    <component objectid="1"/>
    <component objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 2"/>
    <component objectid="3" transform="1 0 0 0 1 0 0 0 1 0 0 2"/>
   </components>
  </object>
  <object id="5" type="model" name="Tag" pid="12" pindex="0">
   <mesh>
    <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="1" y="1" z="0"/></vertices>
    <triangles><triangle v1="0" v2="1" v3="2" pid="11" p1="1"/><triangle v1="1" v2="3" v3="2"/></triangles>
   </mesh>
  </object>
 </resources>
 <build>
  <item objectid="4" transform="1 0 0 0 1 0 0 0 1 10 20 0"/>
  <item objectid="5" transform="1 0 0 0 1 0 0 0 1 40 20 0"/>
 </build>
</model>`;
}

async function plainZip(model = plainModel()): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("3D/3dmodel.model", model);
  zip.file("Metadata/thumbnail.png", "png");
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types/>');
  zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships/>');
  return zip.generateAsync({ type: "uint8array" });
}

const PLAIN: ThreeMfFormat = {
  v: FORMAT_VERSION,
  kind: "plain",
  app: "Thingport keyring generator",
  appVersion: null,
  orcaTag: null,
  printer: null,
  nozzle: null,
  filaments: 4,
  plates: null,
  dialect: null,
  painted: false,
};

async function copyOf(bytes: Uint8Array, plan: AdaptPlan) {
  const written = await adapt3mf(bytes, plan);
  const zip = await JSZip.loadAsync(await written.zip.generateAsync({ type: "uint8array" }));
  const text = async (name: string) => {
    const file = zip.file(name);
    if (!file) throw new Error(`missing ${name}`);
    return file.async("string");
  };
  return { zip, text, report: written.report() };
}

describe("a plain 3MF's colours", () => {
  it("are classified from what the whole model says, for the slicers that read none", () => {
    const files = {
      entries: ["3D/3dmodel.model"],
      modelHead: plainModel(),
      projectSettings: null,
      modelSettings: null,
      prusaConfig: null,
    };
    expect(classify3mf(files)).toMatchObject({ kind: "plain", filaments: null });
    expect(classify3mf({ ...files, plainModel: { colours: 4, painted: false } })).toMatchObject({
      kind: "plain",
      filaments: 4,
      painted: false,
    });
    expect(storedFormat(PLAIN)).toEqual(PLAIN);
  });

  it("get copies for PrusaSlicer, eufyMake Studio and Cura", () => {
    expect(planAdaptation(PLAIN, slicerProfile("prusaslicer"))).toEqual({ output: "prusa", from: "plain" });
    expect(planAdaptation(PLAIN, slicerProfile("eufystudio3d"))).toEqual({ output: "prusa", from: "plain" });
    expect(planAdaptation(PLAIN, slicerProfile("cura"))).toEqual({ output: "cura", from: "plain" });
    // One colour is nothing to keep, painting PrusaSlicer reads is kept as it is, and the Bambu family reads colours.
    expect(planAdaptation({ ...PLAIN, filaments: 1 }, slicerProfile("prusaslicer"))).toBeNull();
    expect(planAdaptation({ ...PLAIN, painted: true }, slicerProfile("prusaslicer"))).toBeNull();
    expect(planAdaptation(PLAIN, slicerProfile("orcaslicer"))).toBeNull();
    expect(planKey({ output: "prusa", from: "plain" })).not.toBe(planKey({ output: "prusa" }));
  });

  it("are filaments, each object and part on its colour's, and a triangle of another painted", async () => {
    const pkg = await readPlainPackage(await plainZip());
    expect(pkg.settings.filament_colour).toEqual(["#77916A", "#F0EEDF", "#000000", "#C52C18"]);
    expect(pkg.modelSettings["4"]).toMatchObject({
      name: "Keyring",
      extruder: 1,
      // In their components' order, which the copies find them by.
      parts: [
        { name: "base", extruder: 1 },
        { name: "letter T", extruder: 2 },
        { name: "letter h", extruder: 2 },
      ],
    });
    expect(pkg.modelSettings["4"].parts.every((part) => part.id === undefined)).toBe(true);
    expect(pkg.modelSettings["5"]).toMatchObject({ name: "Tag", extruder: 3, parts: [] });
    const root = await pkg.root.entry.async("string");
    // The tag's first triangle is the fourth colour; its other is the tag's own, left to its extruder.
    const tag = /<object id="5"[\s\S]*?<\/object>/.exec(root)?.[0] ?? "";
    expect([...tag.matchAll(/<triangle [^>]*\/>/g)].map((m) => m[0])).toEqual([
      '<triangle v1="0" v2="1" v3="2" paint_color="1C"/>',
      '<triangle v1="1" v2="3" v3="2"/>',
    ]);
    expect(root).not.toMatch(/<triangle [^>]*\bp1=/);
  });

  it("are read only from the model files the build names, as an unused one may not be XML", async () => {
    const broken = `<?xml version="1.0"?>\n<model><!-- never closed <resources/></model>`;
    const zip = await JSZip.loadAsync(await plainZip());
    zip.file("3D/Objects/unused.model", broken);
    const pkg = await readPlainPackage(zip);
    expect(pkg.settings.filament_colour).toEqual(["#77916A", "#F0EEDF", "#000000", "#C52C18"]);
    // Named by a build item, it's read, and refused as a slicer refuses it.
    const named = await JSZip.loadAsync(
      await plainZip(plainModel().replace("<build>", '<build><item p:path="/3D/Objects/unused.model" objectid="1"/>')),
    );
    named.file("3D/Objects/unused.model", broken);
    await expect(readPlainPackage(named)).rejects.toThrow(/never closed/);
  });

  it("keep the filaments a file numbers them with itself", async () => {
    const zip = await JSZip.loadAsync(await plainZip());
    // A file that numbers its filaments itself, as Thingport's keyring generator does: here the base on the third,
    // the letters on the first.
    zip.file(
      "Metadata/model_settings.config",
      `<config><object id="4"><metadata key="extruder" value="1"/>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="3"/></part>
  <part id="2" subtype="normal_part"><metadata key="extruder" value="1"/></part>
</object><object id="5"><metadata key="extruder" value="4"/></object></config>`,
    );
    const pkg = await readPlainPackage(zip);
    // A colour the file numbers none for takes the first number free.
    expect(pkg.settings.filament_colour).toEqual(["#F0EEDF", "#C52C18", "#77916A", "#000000"]);
    expect(pkg.modelSettings["4"].parts.map((part) => part.extruder)).toEqual([3, 1, 1]);
    expect(pkg.modelSettings["5"].extruder).toBe(4);
  });

  it("keep the object's filament for a whole object a file numbers, not its part's", async () => {
    const zip = await JSZip.loadAsync(await plainZip());
    // The tag, one mesh, on the second filament, its part's row on the first: the slicers print it in the object's.
    zip.file(
      "Metadata/model_settings.config",
      `<config><object id="5"><metadata key="extruder" value="2"/>
  <part id="5" subtype="normal_part"><metadata key="extruder" value="1"/></part>
</object></config>`,
    );
    const pkg = await readPlainPackage(zip);
    expect(pkg.settings.filament_colour[1]).toBe("#000000");
    expect(pkg.modelSettings["5"].extruder).toBe(2);
  });

  it("are in millimetres whatever unit the file is in", async () => {
    const pkg = await readPlainPackage(await plainZip(plainModel("centimeter")));
    const root = await pkg.root.entry.async("string");
    expect(root).toContain('unit="millimeter"');
    expect(root).toContain('<vertex x="50" y="0" z="0"/>');
    expect(root).toContain('<component objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 20"/>');
    expect(root).toContain('<item objectid="4" transform="1 0 0 0 1 0 0 0 1 100 200 0"/>');
  });

  it("are in millimetres whatever quotes the unit and moves are in", async () => {
    const model = plainModel()
      .replace('unit="millimeter"', "unit='centimeter'")
      .replace('<component objectid="2" transform="', `<component partnumber="a > b" objectid="2" transform='`)
      .replace(
        '1 0 0 0 1 0 0 0 1 0 0 2"/>\n    <component objectid="3"',
        '1 0 0 0 1 0 0 0 1 0 0 2\'/>\n    <component objectid="3"',
      );
    const root = await (await readPlainPackage(await plainZip(model))).root.entry.async("string");
    expect(root).toContain('unit="millimeter"');
    expect(root).toContain('<vertex x="50" y="0" z="0"/>');
    expect(root).toContain('<component partnumber="a > b" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 20"/>');
    expect(root).toContain('<item objectid="4" transform="1 0 0 0 1 0 0 0 1 100 200 0"/>');
  });

  it("are in millimetres by the model's own unit, not one in a comment", async () => {
    const comment = `<!-- <model unit='inch'> <vertex x="1" y="0" z="0"/> -->`;
    const kept = await (
      await readPlainPackage(await plainZip(plainModel().replace("<model ", `${comment}\n<model `)))
    ).root.entry.async("string");
    expect(kept).toContain('<vertex x="5" y="0" z="0"/>');
    const scaled = await (
      await readPlainPackage(await plainZip(plainModel("centimeter").replace("<model ", `${comment}\n<model `)))
    ).root.entry.async("string");
    expect(scaled).toContain('<vertex x="50" y="0" z="0"/>');
    expect(scaled).toContain(comment);
  });

  it("paint an object's triangles in its own group where its id is written another way", async () => {
    // The tag is object 05, placed as 5: the same whole number, as the slicers read it. Its first triangle is in its
    // own group's first colour, the tag's being the second.
    const model = plainModel()
      .replace(
        '<object id="5" type="model" name="Tag" pid="12" pindex="0">',
        '<object id="05" type="model" name="Tag" pid="11" pindex="1">',
      )
      .replace('<triangle v1="0" v2="1" v3="2" pid="11" p1="1"/>', '<triangle v1="0" v2="1" v3="2" p1="0"/>');
    const root = await (await readPlainPackage(await plainZip(model))).root.entry.async("string");
    const tag = /<object id="05"[\s\S]*?<\/object>/.exec(root)?.[0] ?? "";
    expect(tag.match(/paint_color=/g) ?? []).toHaveLength(1);
  });

  it("paint an object's triangles whose attributes hold a > before its id", async () => {
    // The tag in the first colour group's second colour, one triangle in its first, by the object's own group.
    const model = plainModel()
      .replace(
        '<object id="5" type="model" name="Tag" pid="12" pindex="0">',
        '<object name="Tag > 1" id="5" type="model" pid="11" pindex="1">',
      )
      .replace('<triangle v1="0" v2="1" v3="2" pid="11" p1="1"/>', '<triangle v1="0" v2="1" v3="2" p1="0"/>');
    const root = await (await readPlainPackage(await plainZip(model))).root.entry.async("string");
    const tag = /<object name="Tag > 1"[\s\S]*?<\/object>/.exec(root)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag.match(/paint_color=/g) ?? []).toHaveLength(1);
  });

  it("read, paint and copy vertices and triangles whose attributes hold a > before their values", async () => {
    // The tag's first triangle in a colour no object has, the first colour group's third.
    const coloured = plainModel()
      .replace('<m:color color="#C52C18"/>', '<m:color color="#C52C18"/><m:color color="#2E86C1"/>')
      .replace('<triangle v1="0" v2="1" v3="2" pid="11" p1="1"/>', '<triangle v1="0" v2="1" v3="2" pid="11" p1="2"/>');
    // A note holding a ">" before the values of that triangle, and of the base's second vertex and first triangle.
    const noted = coloured
      .replace(
        '<triangle v1="0" v2="1" v3="2" pid="11" p1="2"/>',
        '<triangle note="a>b" v1="0" v2="1" v3="2" pid="11" p1="2"/>',
      )
      .replace('<vertex x="1" y="0" z="0"/>', '<vertex note="a>b" x="1" y="0" z="0"/>')
      .replace('<triangle v1="0" v2="1" v3="2"/>', '<triangle note="a>b" v1="0" v2="1" v3="2"/>');
    const pkg = await readPlainPackage(await plainZip(noted));
    expect(pkg.settings.filament_colour).toContain("#2E86C1");
    const root = await pkg.root.entry.async("string");
    const tag = root.slice(root.indexOf('name="Tag"'), root.indexOf("</resources>"));
    expect(tag).toMatch(/<triangle note="a&gt;b" v1="0" v2="1" v3="2" paint_color="[0-9A-F]+"\/>/);
    // PrusaSlicer's copy has the vertices and triangles it has without the notes.
    const copy = async (model: string) =>
      (await copyOf(await plainZip(model), { output: "prusa", from: "plain" })).text("3D/3dmodel.model");
    const mesh = (xml: string) => [xml.match(/<vertex [^>]*>/g), xml.match(/<triangle [^>]*>/g)];
    expect(mesh(await copy(noted))).toEqual(mesh(await copy(coloured)));
  });

  it("paint an object's triangles after a commented-out object", async () => {
    const model = plainModel()
      .replace(
        '<object id="5" type="model" name="Tag" pid="12" pindex="0">',
        '<!-- <object id="99" type="model"> -->\n  <object id="5" type="model" name="Tag" pid="11" pindex="1">',
      )
      .replace('<triangle v1="0" v2="1" v3="2" pid="11" p1="1"/>', '<triangle v1="0" v2="1" v3="2" p1="0"/>');
    const root = await (await readPlainPackage(await plainZip(model))).root.entry.async("string");
    const tag = /<object id="5"[\s\S]*?<\/object>/.exec(root)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag.match(/paint_color=/g) ?? []).toHaveLength(1);
  });

  it("paint an object's triangles after a comment inside it, and leave the comment as it is", async () => {
    // The tag in the first colour group's second colour, one triangle in its first; a comment in its mesh holds a
    // closing tag and a triangle.
    const comment = '<!-- </object> <triangle v1="0" v2="1" v3="2" p1="0"/> -->';
    const model = plainModel()
      .replace(
        '<object id="5" type="model" name="Tag" pid="12" pindex="0">\n   <mesh>',
        `<object id="5" type="model" name="Tag" pid="11" pindex="1">\n   <mesh>${comment}`,
      )
      .replace('<triangle v1="0" v2="1" v3="2" pid="11" p1="1"/>', '<triangle v1="0" v2="1" v3="2" p1="0"/>');
    expect(model).toContain(comment);
    const root = await (await readPlainPackage(await plainZip(model))).root.entry.async("string");
    const tag = root.slice(root.indexOf('<object id="5"'), root.indexOf("</resources>"));
    expect(tag).toContain(comment);
    const outside = tag.replace(comment, "");
    expect(outside).not.toMatch(/\bp1=/);
    expect(outside.match(/paint_color=/g) ?? []).toHaveLength(1);
    expect(tag.match(/paint_color=/g) ?? []).toHaveLength(1);
  });

  it("are read from colours whose names hold a >", async () => {
    const model = plainModel().replace('<base name="Black"', '<base name="Black > Grey"');
    expect((await readPlainPackage(await plainZip(model))).settings.filament_colour).toEqual(
      (await readPlainPackage(await plainZip())).settings.filament_colour,
    );
  });

  it("go into PrusaSlicer's copy as extruders and painting", async () => {
    const { text, report } = await copyOf(await plainZip(), { output: "prusa", from: "plain" });
    expect(report).toMatchObject({ output: "prusa" });
    const config = await text("Metadata/Slic3r_PE_model.config");
    // The keyring is one object of three volumes, the letters on the second extruder.
    expect(config).toContain('<metadata type="object" key="name" value="Keyring"/>');
    expect([...config.matchAll(/key="extruder" value="(\d+)"/g)].map((m) => m[1])).toEqual([
      "1",
      "1",
      "2",
      "2",
      "3",
      "3",
    ]);
    const model = await text("3D/3dmodel.model");
    expect(model).toContain('slic3rpe:mmu_segmentation="1C"');
  });

  it("go into Cura's copy as each object's and part's extruder, a UCP with no settings to change", async () => {
    const { text } = await copyOf(await plainZip(), { output: "cura", from: "plain" });
    const model = await text("3D/3dmodel.model");
    // The keyring's parts, then the tag, a whole object, which Cura keeps on its extruder when opened as a UCP.
    expect([...model.matchAll(/name="cura:extruder_nr">(\d+)</g)].map((m) => m[1])).toEqual(["0", "1", "1", "2"]);
    expect(JSON.parse(await text("Cura/user-settings.json"))).toEqual({ global: {} });
  });

  it("are read from the model file a build item names, its parts each on its colour's filament", async () => {
    // The keyring in a model file of its own, placed from the root's build.
    const zip = new JSZip();
    zip.file(
      "3D/3dmodel.model",
      `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${NS} xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
 <resources/>
 <build><item objectid="4" p:path="/3D/Objects/keyring.model" transform="1 0 0 0 1 0 0 0 1 10 20 0"/></build>
</model>`,
    );
    zip.file("3D/Objects/keyring.model", plainModel().replace(/<build>[\s\S]*<\/build>/, "<build/>"));
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types/>');
    zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships/>');
    const { text } = await copyOf(await zip.generateAsync({ type: "uint8array" }), { output: "cura", from: "plain" });
    const model = await text("3D/3dmodel.model");
    expect([...model.matchAll(/name="cura:extruder_nr">(\d+)</g)].map((m) => m[1])).toEqual(["0", "1", "1"]);
  });

  /** A plain 3MF whose root places objects from model files of their own: `files` by name, `items` their path and id. */
  async function placedFrom(files: Record<string, string>, items: [string, string][], settings?: string) {
    const zip = new JSZip();
    const build = items.map(([file, id]) => `<item objectid="${id}" p:path="/3D/Objects/${file}"/>`).join("");
    zip.file(
      "3D/3dmodel.model",
      `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" ${NS} ${PRODUCTION}>
 <resources/>
 <build>${build}</build>
</model>`,
    );
    for (const [name, objects] of Object.entries(files))
      zip.file(
        `3D/Objects/${name}`,
        `<?xml version="1.0"?><model unit="millimeter" ${NS} ${PRODUCTION}><resources>${objects}</resources><build/></model>`,
      );
    if (settings) zip.file("Metadata/model_settings.config", settings);
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types/>');
    zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships/>');
    return zip.generateAsync({ type: "uint8array" });
  }
  const colourGroup = (id: string, colour: string) =>
    `<m:colorgroup id="${id}"><m:color color="${colour}"/></m:colorgroup>`;
  const extruders = async (bytes: Uint8Array) => {
    const { text } = await copyOf(bytes, { output: "cura", from: "plain" });
    return [...(await text("3D/3dmodel.model")).matchAll(/name="cura:extruder_nr">(\d+)</g)].map((m) => m[1]);
  };

  it("keep apart the parts of an assembly in different model files whose objects share an id", async () => {
    const bytes = await placedFrom(
      {
        "assembly.model": `<object id="9" type="model" name="pair"><components>
<component p:path="/3D/Objects/red.model" objectid="1"/>
<component p:path="/3D/Objects/blue.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
</components></object>`,
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("1", "blue", 'pid="10" pindex="0"')}`,
      },
      [["assembly.model", "9"]],
    );
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("keep the filaments a file numbers for parts of one id in different model files by their places", async () => {
    const bytes = await placedFrom(
      {
        "assembly.model": `<object id="9" type="model" name="pair"><components>
<component p:path="/3D/Objects/red.model" objectid="1"/>
<component p:path="/3D/Objects/blue.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
</components></object>`,
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("1", "blue", 'pid="10" pindex="0"')}`,
      },
      [["assembly.model", "9"]],
      // Each part's row in its place, the red on the first filament, the blue on the third.
      `<config><object id="9"><metadata key="extruder" value="1"/>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="1"/></part>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="3"/></part>
</object></config>`,
    );
    const pkg = await readPlainPackage(bytes);
    expect(pkg.settings.filament_colour).toEqual(["#FF0000", "#808080", "#0000FF"]);
  });

  it("keep each placed object's filament where an item writes its id another way", async () => {
    // The blue mesh is object 2, placed as 02: the same whole number, as the slicers read it.
    const bytes = await placedFrom(
      {
        "pair.model": `${colourGroup("10", "#FF0000")}${colourGroup("11", "#0000FF")}
${triangle("1", "red", 'pid="10" pindex="0"')}${triangle("2", "blue", 'pid="11" pindex="0"', 5)}`,
      },
      [
        ["pair.model", "1"],
        ["pair.model", "02"],
      ],
    );
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("keep the filaments a file numbers for parts its rows name another way", async () => {
    // Red 01 and blue 02, their rows the other way round and their ids written as the components don't: 02 on the
    // second filament, 01 on the first. Each row names its part, as the slicers read the ids.
    const bytes = await placedFrom(
      {
        "pair.model": `${colourGroup("10", "#FF0000")}${colourGroup("11", "#0000FF")}
${triangle("01", "red", 'pid="10" pindex="0"')}${triangle("02", "blue", 'pid="11" pindex="0"', 5)}
<object id="9" type="model" name="pair"><components><component objectid="1"/><component objectid="2"/></components></object>`,
      },
      [["pair.model", "9"]],
      `<config><object id="9"><metadata key="extruder" value="1"/>
  <part id="02" subtype="normal_part"><metadata key="extruder" value="2"/></part>
  <part id="01" subtype="normal_part"><metadata key="extruder" value="1"/></part>
</object></config>`,
    );
    expect((await readPlainPackage(bytes)).settings.filament_colour).toEqual(["#FF0000", "#0000FF"]);
  });

  it("give each part of an assembly behind a wrapper its own filament", async () => {
    // Object 9 holds only assembly 8, of a red mesh and a blue one.
    const bytes = await placedFrom(
      {
        "assembly.model": `${colourGroup("10", "#FF0000")}${colourGroup("11", "#0000FF")}
${triangle("1", "red", 'pid="10" pindex="0"')}${triangle("2", "blue", 'pid="11" pindex="0"', 5)}
<object id="8" type="model" name="pair"><components><component objectid="1"/><component objectid="2"/></components></object>
<object id="9" type="model" name="wrapped"><components><component objectid="8"/></components></object>`,
      },
      [["assembly.model", "9"]],
    );
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("are read as a plain 3MF's when its parts are in 3D/Objects with no project's rows to number them", async () => {
    // A red and blue pair in a model file of its own, as Bambu Studio lays parts out, but with no settings of a project.
    const bytes = await placedFrom(
      {
        "pair.model": `${colourGroup("10", "#FF0000")}${colourGroup("11", "#0000FF")}
${triangle("1", "red", 'pid="10" pindex="0"')}${triangle("2", "blue", 'pid="11" pindex="0"', 5)}
<object id="9" type="model" name="pair"><components><component objectid="1"/><component objectid="2"/></components></object>`,
      },
      [["pair.model", "9"]],
    );
    // As the server and Grab read it: the entries, the root's head, and every model file through the scanner.
    const zip = await JSZip.loadAsync(bytes);
    const scanner = plainModelScanner();
    for (const name of Object.keys(zip.files).filter((entry) => entry.endsWith(".model"))) {
      scanner.add(await zip.file(name)!.async("string"));
      scanner.endFile();
    }
    const format = classify3mf({
      entries: Object.keys(zip.files),
      modelHead: await zip.file("3D/3dmodel.model")!.async("string"),
      projectSettings: null,
      modelSettings: null,
      prusaConfig: null,
      plainModel: scanner.result(),
    });
    expect(format).toMatchObject({ kind: "plain", filaments: 2 });
    expect(planAdaptation(format, slicerProfile("cura"))).toEqual({ output: "cura", from: "plain" });
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("keep the filaments a file numbers the parts of an assembly behind a wrapper with", async () => {
    // Object 9 holds only assembly 8, of red 1 and blue 2 in model files of their own; the file puts red on the second
    // filament and blue on the first.
    const bytes = await placedFrom(
      {
        "assembly.model": `<object id="8" type="model" name="pair"><components>
<component p:path="/3D/Objects/red.model" objectid="1"/>
<component p:path="/3D/Objects/blue.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
</components></object>
<object id="9" type="model" name="wrapped"><components><component objectid="8"/></components></object>`,
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("2", "blue", 'pid="10" pindex="0"')}`,
      },
      [["assembly.model", "9"]],
      `<config><object id="9">
  <part id="1" subtype="normal_part"><metadata key="extruder" value="2"/></part>
  <part id="2" subtype="normal_part"><metadata key="extruder" value="1"/></part>
</object></config>`,
    );
    const pkg = await readPlainPackage(await JSZip.loadAsync(bytes));
    expect(pkg.settings.filament_colour).toEqual(["#0000FF", "#FF0000"]);
    expect(await extruders(bytes)).toEqual(["1", "0"]);
  });

  it("keep the filaments a file numbers an assembly's parts with in rows that name no part, by their places", async () => {
    // As above, but the rows give no ids: each is the part at its place, as the copies read it.
    const bytes = await placedFrom(
      {
        "assembly.model": `<object id="8" type="model" name="pair"><components>
<component p:path="/3D/Objects/red.model" objectid="1"/>
<component p:path="/3D/Objects/blue.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
</components></object>
<object id="9" type="model" name="wrapped"><components><component objectid="8"/></components></object>`,
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("2", "blue", 'pid="10" pindex="0"')}`,
      },
      [["assembly.model", "9"]],
      `<config><object id="9">
  <part subtype="normal_part"><metadata key="extruder" value="2"/></part>
  <part subtype="normal_part"><metadata key="extruder" value="1"/></part>
</object></config>`,
    );
    const pkg = await readPlainPackage(await JSZip.loadAsync(bytes));
    expect(pkg.settings.filament_colour).toEqual(["#0000FF", "#FF0000"]);
    expect(await extruders(bytes)).toEqual(["1", "0"]);
  });

  it("keep the filament a row names a part for by its id, before a part that takes the row by its place", async () => {
    // The one row names blue, the second part, for the second filament; red, first, takes it by its place too.
    const bytes = await placedFrom(
      {
        "assembly.model": `<object id="8" type="model" name="pair"><components>
<component p:path="/3D/Objects/red.model" objectid="1"/>
<component p:path="/3D/Objects/blue.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>
</components></object>
<object id="9" type="model" name="wrapped"><components><component objectid="8"/></components></object>`,
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("2", "blue", 'pid="10" pindex="0"')}`,
      },
      [["assembly.model", "9"]],
      `<config><object id="9">
  <part id="2" subtype="normal_part"><metadata key="extruder" value="2"/></part>
</object></config>`,
    );
    const pkg = await readPlainPackage(await JSZip.loadAsync(bytes));
    expect(pkg.settings.filament_colour).toEqual(["#FF0000", "#0000FF"]);
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("give each mesh of an assembly inside an assembly its own filament", async () => {
    // Object 9 holds assembly 8 and a green mesh; assembly 8 a red mesh and a blue one.
    const bytes = await placedFrom(
      {
        "assembly.model": `${colourGroup("10", "#FF0000")}${colourGroup("11", "#0000FF")}${colourGroup("12", "#00FF00")}
${triangle("1", "red", 'pid="10" pindex="0"')}${triangle("2", "blue", 'pid="11" pindex="0"', 5)}${triangle("3", "green", 'pid="12" pindex="0"', 10)}
<object id="8" type="model" name="pair"><components><component objectid="1"/><component objectid="2"/></components></object>
<object id="9" type="model" name="set"><components><component objectid="8"/><component objectid="3"/></components></object>`,
      },
      [["assembly.model", "9"]],
    );
    expect(await extruders(bytes)).toEqual(["0", "1", "2"]);
  });

  it("keep the filaments a file numbers objects of other model files with", async () => {
    // Green 7 on the second filament and blue 8 on the first, in a model file the root has neither in.
    const bytes = await placedFrom(
      {
        "parts.model": `${colourGroup("10", "#00FF00")}${colourGroup("11", "#0000FF")}
${triangle("7", "green", 'pid="10" pindex="0"')}${triangle("8", "blue", 'pid="11" pindex="0"', 5)}`,
      },
      [
        ["parts.model", "7"],
        ["parts.model", "8"],
      ],
      `<config><object id="7"><metadata key="extruder" value="2"/></object>
<object id="8"><metadata key="extruder" value="1"/></object></config>`,
    );
    const zip = await JSZip.loadAsync(bytes);
    expect((await readPlainPackage(zip)).settings.filament_colour).toEqual(["#0000FF", "#00FF00"]);
    expect(await extruders(bytes)).toEqual(["1", "0"]);
  });

  it("keep apart objects of one id in different model files", async () => {
    const bytes = await placedFrom(
      {
        "red.model": `${colourGroup("10", "#FF0000")}${triangle("1", "red", 'pid="10" pindex="0"')}`,
        "blue.model": `${colourGroup("10", "#0000FF")}${triangle("1", "blue", 'pid="10" pindex="0"')}`,
      },
      [
        ["red.model", "1"],
        ["blue.model", "1"],
      ],
    );
    const pkg = await readPlainPackage(await JSZip.loadAsync(bytes));
    expect(pkg.settings.filament_colour).toEqual(["#FF0000", "#0000FF"]);
    expect(Object.values(pkg.modelSettings).map((o) => [o.name, o.extruder])).toEqual([
      ["red", 1],
      ["blue", 2],
    ]);
    expect(await extruders(bytes)).toEqual(["0", "1"]);
  });

  it("are read from an object whose attributes hold a >", async () => {
    const pkg = await readPlainPackage(
      await JSZip.loadAsync(await plainZip(plainModel().replace('name="base"', 'name="base > top"'))),
    );
    const plain = await readPlainPackage(await JSZip.loadAsync(await plainZip()));
    expect(pkg.modelSettings["4"].parts[0].name).toBe("base > top");
    expect(pkg.settings.filament_colour).toEqual(plain.settings.filament_colour);
    expect(pkg.modelSettings["4"].parts.map((part) => part.extruder)).toEqual(
      plain.modelSettings["4"].parts.map((part) => part.extruder),
    );
  });
});
