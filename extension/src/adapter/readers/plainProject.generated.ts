// GENERATED from backend/src/adapter/readers/plainProject.ts by scripts/sync-adapter.mjs. Don't edit it here:
// change backend/src/adapter/ and run npm run adapter:sync.
// A plain 3MF, of no slicer's: meshes, and the colours the 3MF materials extension gives them, an object's own (its
// `pid` and `pindex`, into a colour group or base materials) and a triangle's (`pid` and `p1`). PrusaSlicer and Cura
// read none of them. This reads one as a Bambu layout package with a filament per colour, each object and part on its
// colour's and each triangle of another colour painted with its own, for the copies prusa.ts and cura.ts make.

import JSZip from "jszip";
import { encodePaintState } from "../paint.generated";
import { formatNumber, formatTransform, parseTransform } from "../transform.generated";
import { escapeXml, normalizePath, parseAttrs, pathKey, plainXml, replaceAttr, TAG_ATTRS } from "../xml.generated";
import {
  canonicalId,
  fileObjectKey,
  indexZipFiles,
  NO_MODEL,
  parseModelSettings,
  parseModelXml,
  type BambuPackage,
  type ModelObject,
  type ObjectSettings,
  type ParsedModel,
  type PartSettings,
} from "./bambuProject.generated";

// The most filaments a file's own numbering is taken up to.
const MAX_FILAMENTS = 64;

// Millimetres per unit (3MF core spec), which the copies are written in.
const UNITS: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

// Each with its attributes' quoted values read whole, in either quotes.
const GROUP_RE = new RegExp(
  String.raw`<(?:[\w-]+:)?(colorgroup|basematerials)${TAG_ATTRS}>([\s\S]*?)<\/(?:[\w-]+:)?\1>`,
  "gi",
);
const COLOR_RE = new RegExp(String.raw`<(?:[\w-]+:)?color${TAG_ATTRS}\/?>`, "gi");
const BASE_RE = new RegExp(String.raw`<(?:[\w-]+:)?base${TAG_ATTRS}\/?>`, "gi");
const MODEL_RE = new RegExp(String.raw`<model${TAG_ATTRS}>`, "i");
// Comments, CDATA sections and processing instructions, which the patterns below pass over whole.
const NOT_ELEMENTS = String.raw`<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>`;
// The tags a unit scales.
const SCALED_RE = new RegExp(String.raw`${NOT_ELEMENTS}|<(model|vertex|component|item)${TAG_ATTRS}(\/?)>`, "gi");
// An object's start, and the end of its body: its own closing tag, not one in a comment inside it.
const OBJECT_RE = new RegExp(String.raw`${NOT_ELEMENTS}|<object${TAG_ATTRS}>`, "gi");
const OBJECT_END_RE = new RegExp(String.raw`${NOT_ELEMENTS}|(<\/object>)`, "gi");
const TRIANGLE_RE = new RegExp(String.raw`<triangle${TAG_ATTRS}\/?>`, "gi");
// A triangle with one of these attributes, read past the attributes before it, a ">" in their values too.
const triangleWith = (names: string) => new RegExp(String.raw`<triangle${TAG_ATTRS}\s(?:${names})\s*=`, "i");
const TRIANGLE_COLOUR_RE = triangleWith("p1");
const TRIANGLE_GROUP_RE = triangleWith("pid|p1");
const PAINTED_RE = new RegExp(String.raw`${NOT_ELEMENTS}|${TRIANGLE_RE.source}`, "gi");
const COLOUR_ATTRS = new Set(["pid", "p1", "p2", "p3"]);

/** "#RRGGBB" of a 3MF colour ("#RRGGBB" or "#RRGGBBAA"), or null. */
function colourValue(raw: string | undefined): string | null {
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(String(raw ?? "").trim());
  return m ? `#${m[1].toUpperCase()}` : null;
}

/** Each colour group's and base materials' colours, by its id. */
function readColours(xml: string): Map<string, (string | null)[]> {
  const groups = new Map<string, (string | null)[]>();
  const re = new RegExp(GROUP_RE.source, GROUP_RE.flags);
  let m;
  while ((m = re.exec(xml))) {
    const id = parseAttrs(m[2]).id;
    if (!id) continue;
    const colorGroup = m[1].toLowerCase() === "colorgroup";
    const entryRe = new RegExp(colorGroup ? COLOR_RE : BASE_RE);
    const colours: (string | null)[] = [];
    let e;
    while ((e = entryRe.exec(m[3]))) colours.push(colourValue(parseAttrs(e[1])[colorGroup ? "color" : "displaycolor"]));
    groups.set(id, colours);
  }
  return groups;
}

type ModelFile = {
  relativePath: string;
  xml: string;
  parsed: ParsedModel;
  colours: Map<string, (string | null)[]>;
  /** Each object's own attributes (name, pid, pindex), by id. */
  attrs: Map<string, Record<string, string>>;
  /** Each mesh's triangles' own colours, once read. */
  triangleColours: Map<string, string[]>;
};

/** An object's own colour: the one its `pid` and `pindex` name. */
function ownColour(file: ModelFile, id: string): string | null {
  const a = file.attrs.get(id);
  return a?.pid ? (file.colours.get(a.pid)?.[Number.parseInt(a.pindex ?? "0", 10) || 0] ?? null) : null;
}

/** A triangle's own colour, by its `p1` in its own `pid`'s group or its object's. */
function triangleColour(file: ModelFile, objectId: string, triangle: Record<string, string>): string | null {
  if (triangle.p1 === undefined) return null;
  const group = triangle.pid ?? file.attrs.get(objectId)?.pid ?? "";
  return file.colours.get(group)?.[Number.parseInt(triangle.p1, 10)] ?? null;
}

/** A mesh's triangles' own colours, each once, in order. */
function triangleColours(file: ModelFile, obj: ModelObject): string[] {
  const known = file.triangleColours.get(obj.id);
  if (known) return known;
  const out: string[] = [];
  if (TRIANGLE_COLOUR_RE.test(obj.body)) {
    const re = new RegExp(TRIANGLE_RE.source, TRIANGLE_RE.flags);
    let m;
    while ((m = re.exec(obj.body))) {
      const colour = triangleColour(file, obj.id, parseAttrs(m[1]));
      if (colour && !out.includes(colour)) out.push(colour);
    }
  }
  file.triangleColours.set(obj.id, out);
  return out;
}

/** A model file's objects, their parts and its build items with each id as the slicers read it (`01` is 1), so one
 *  written another way still names its object (as flatten.ts finds it). */
function canonicalIds(model: ParsedModel): ParsedModel {
  return {
    ...model,
    objects: model.objects.map((o) => ({
      ...o,
      id: canonicalId(o.id),
      components: o.components.map((c) => ({ ...c, objectid: canonicalId(c.objectid) })),
    })),
    buildItems: model.buildItems.map((item) => ({ ...item, objectid: canonicalId(item.objectid) })),
  };
}

/** Whether a settings row names a part's object: its id as the slicers read it (`01` is 1), as the components' are
 *  (canonicalIds). */
const rowNames = (row: PartSettings | undefined, objectId: string) =>
  row?.id !== undefined && canonicalId(row.id) === canonicalId(objectId);

function objectAttrs(xml: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const re = new RegExp(String.raw`<object${TAG_ATTRS}>`, "gi");
  let m;
  while ((m = re.exec(xml))) {
    const attrs = parseAttrs(m[1]);
    if (attrs.id) out.set(canonicalId(attrs.id), attrs);
  }
  return out;
}

/** A model file in millimetres: its vertices and the moves in its transforms scaled, its unit said. */
function inMillimetres(xml: string): string {
  // The unit of the model element, not of a tag in a comment.
  const unit = parseAttrs(MODEL_RE.exec(plainXml(xml))?.[1]).unit?.toLowerCase() ?? "millimeter";
  const scale = UNITS[unit] ?? 1;
  if (scale === 1) return xml;
  const scaled = (value: string) => formatNumber((Number.parseFloat(value) || 0) * scale);
  return xml.replace(SCALED_RE, (tag: string, name: string | undefined, attrs: string, close: string) => {
    if (name === undefined) return tag;
    const a = parseAttrs(attrs);
    switch (name.toLowerCase()) {
      case "model":
        return `<model${replaceAttr(attrs, "unit", 'unit="millimeter"') ?? attrs}${close}>`;
      case "vertex":
        return `<vertex x="${scaled(a.x)}" y="${scaled(a.y)}" z="${scaled(a.z)}"/>`;
      default: {
        if (a.transform === undefined) return tag;
        const m = parseTransform(a.transform);
        for (const i of [9, 10, 11]) m[i] *= scale;
        return `<${name}${replaceAttr(attrs, "transform", `transform="${formatTransform(m)}"`) ?? attrs}${close}>`;
      }
    }
  });
}

export async function readPlainPackage(input: Uint8Array | JSZip): Promise<BambuPackage> {
  const zip = input instanceof JSZip ? input : await JSZip.loadAsync(input);
  const source = indexZipFiles(zip);
  if (!source["3d/3dmodel.model"]) throw new Error(NO_MODEL);
  // The root model file and each one its build items and objects name (p:path), as readBambuModels reads them: one
  // nothing names isn't read, so an unused one an XML reader refuses doesn't stop the copy.
  const files = new Map<string, ModelFile>();
  const named = ["3d/3dmodel.model"];
  for (let next; (next = named.pop()) !== undefined;) {
    const key = pathKey(next);
    const rec = source[key];
    if (!rec || files.has(key)) continue;
    const xml = inMillimetres(await rec.entry.async("string"));
    // Read without its comments, so a tag in one isn't taken for an element.
    const plain = plainXml(xml);
    const parsed = canonicalIds(parseModelXml(xml));
    files.set(key, {
      relativePath: rec.relativePath,
      xml,
      parsed,
      colours: readColours(plain),
      attrs: objectAttrs(plain),
      triangleColours: new Map(),
    });
    for (const item of parsed.buildItems) if (item.path) named.push(item.path);
    for (const obj of parsed.objects) for (const c of obj.components) if (c.path) named.push(c.path);
  }
  const rootFile = files.get("3d/3dmodel.model") as ModelFile;

  // A filament per colour, numbered as they're first met from the build down, in the first number free.
  const palette: (string | undefined)[] = [];
  const extruderOf = (colour: string | null) => {
    if (!colour) return 0;
    if (!palette.includes(colour)) {
      const free = palette.findIndex((slot) => slot === undefined);
      if (free >= 0) palette[free] = colour;
      else palette.push(colour);
    }
    return palette.indexOf(colour) + 1;
  };
  const objectIn = (file: ModelFile, id: string) => file.parsed.objects.find((o) => o.id === canonicalId(id)) ?? null;
  const fileOf = (path: string | null, from: ModelFile) =>
    path ? (files.get(pathKey(normalizePath(path))) ?? null) : from;

  // The colour each mesh's unpainted triangles print in: its part's, met first.
  const against = new Map<string, string | null>();
  // The first mesh's colour under an object, which its part prints in.
  const firstColour = (file: ModelFile, id: string, seen: Set<string>): string | null => {
    const mark = `${file.relativePath}::${id}`;
    const obj = objectIn(file, id);
    if (!obj || seen.has(mark)) return null;
    seen.add(mark);
    if (obj.hasMesh) return ownColour(file, id) ?? triangleColours(file, obj)[0] ?? null;
    for (const c of obj.components) {
      const child = fileOf(c.path, file);
      const colour = child ? firstColour(child, c.objectid, seen) : null;
      if (colour) return colour;
    }
    return null;
  };
  // Every mesh under an object gets the colour its unpainted triangles print in, and the colours are numbered.
  const visit = (file: ModelFile, id: string, part: string | null, seen: Set<string>) => {
    const mark = `${file.relativePath}::${id}`;
    const obj = objectIn(file, id);
    if (!obj || seen.has(mark)) return;
    seen.add(mark);
    if (obj.hasMesh) {
      if (!against.has(mark)) against.set(mark, part ?? ownColour(file, id));
      extruderOf(ownColour(file, id));
      for (const colour of triangleColours(file, obj)) extruderOf(colour);
      return;
    }
    for (const c of obj.components) {
      const child = fileOf(c.path, file);
      if (child) visit(child, c.objectid, part, new Set(seen));
    }
  };

  // What the copies place for an object (flatten.ts: resolveTarget): through objects of one component, to a mesh or
  // an assembly.
  const placedAs = (file: ModelFile, id: string, obj: ModelObject) => {
    let [at, atId, target] = [file, id, obj];
    const seen = new Set<string>();
    while (!target.hasMesh && target.components.length === 1) {
      seen.add(`${at.relativePath}::${atId}`);
      const c = target.components[0];
      const child = fileOf(c.path, at);
      const childObj = child ? objectIn(child, c.objectid) : null;
      if (!child || !childObj || seen.has(`${child.relativePath}::${c.objectid}`)) break;
      [at, atId, target] = [child, c.objectid, childObj];
    }
    return { at, atId, target };
  };

  // Each placed object from the model file its build item names, as it's placed.
  const items = rootFile.parsed.buildItems.length
    ? rootFile.parsed.buildItems.map((item) => ({ file: fileOf(item.path ?? null, rootFile), id: item.objectid }))
    : rootFile.parsed.objects.map((o) => ({ file: rootFile, id: o.id }));

  // A file that says which filament each object and part prints in keeps those numbers for their colours: Thingport's
  // own tools write Bambu Studio's model_settings.config beside their colours. It names an object by its id, found in
  // the model file the first build item naming it places it from, and a part by its id in the file its component names.
  const modelSettingsXml = source["metadata/model_settings.config"];
  const said = modelSettingsXml ? parseModelSettings(await modelSettingsXml.entry.async("string")) : {};
  const placedFrom = new Map<string, ModelFile>();
  for (const { file, id } of items) if (file && objectIn(file, id) && !placedFrom.has(id)) placedFrom.set(id, file);
  const give = (file: ModelFile | null, objectId: string, extruder: number) => {
    const colour = file ? firstColour(file, objectId, new Set()) : null;
    if (colour && extruder > 0 && extruder <= MAX_FILAMENTS && !palette[extruder - 1] && !palette.includes(colour))
      palette[extruder - 1] = colour;
  };
  for (const [written, entry] of Object.entries(said)) {
    const id = canonicalId(written);
    const file = placedFrom.get(id) ?? rootFile;
    const obj = objectIn(file, id);
    if (!entry.parts.length) give(file, id, entry.extruder);
    if (!entry.parts.length || !obj) continue;
    const { at, target } = placedAs(file, id, obj);
    // What the copies place for it coming to a mesh, it prints in the object's filament, its part's dropped
    // (flatten.ts).
    if (target.hasMesh) {
      give(file, id, entry.extruder);
      continue;
    }
    // Its parts are the components of what the copies place for it, past any wrappers; each takes the row at its place
    // where that names its object, else the first naming it, else the row at its place, as the copies find it
    // (flatten.ts: partInfo). The parts a row names by id take their filaments first, so one reached only by its place
    // doesn't take another's.
    const ownRow = (objectId: string, index: number) => {
      const atPlace = entry.parts[index];
      return rowNames(atPlace, objectId) ? atPlace : entry.parts.find((p) => rowNames(p, objectId));
    };
    const placed = target.components.map((c) => ({ file: fileOf(c.path, at), objectId: c.objectid }));
    placed.forEach(({ file: partFile, objectId }, index) => {
      const row = ownRow(objectId, index);
      if (row) give(partFile, objectId, row.extruder);
    });
    placed.forEach(({ file: partFile, objectId }, index) => {
      const row = entry.parts[index];
      if (!ownRow(objectId, index) && row) give(partFile, objectId, row.extruder);
    });
  }

  // An assembly's part rows: one per component, in order, which is how the copies find a part's row (flatten.ts:
  // partInfo) without an id, as components in two model files can name objects of one id. A part that is an assembly
  // itself has its own parts' rows, each mesh printing in its own part's colour.
  const partRows = (file: ModelFile, assembly: ModelObject, seen: Set<string>): PartSettings[] =>
    assembly.components.map((c) => {
      const child = fileOf(c.path, file);
      const obj = child ? objectIn(child, c.objectid) : null;
      const colour = child ? firstColour(child, c.objectid, new Set()) : null;
      let parts: PartSettings[] = [];
      if (child && obj) {
        const { at, atId, target } = placedAs(child, c.objectid, obj);
        const mark = `${at.relativePath}::${atId}`;
        // Its own parts first, so their meshes keep their own colours.
        if (!target.hasMesh && !seen.has(mark)) parts = partRows(at, target, new Set(seen).add(mark));
        visit(child, c.objectid, colour, new Set());
      }
      return {
        name: child?.attrs.get(c.objectid)?.name ?? "",
        extruder: extruderOf(colour) || 1,
        role: "normal_part",
        settings: {},
        ...(parts.length ? { parts } : {}),
      };
    });

  // Each placed object's settings row, by its id, or by fileObjectKey in another model file than the root one, where
  // two files can hold objects of one id.
  const modelSettings: Record<string, ObjectSettings> = {};
  for (const { file, id } of items) {
    const obj = file ? objectIn(file, id) : null;
    const key = file === rootFile ? id : file ? fileObjectKey(file.relativePath, id) : "";
    if (!file || !obj || modelSettings[key]) continue;
    const name = file.attrs.get(id)?.name ?? "";
    const { at, atId, target } = placedAs(file, id, obj);
    if (target.hasMesh) visit(at, atId, null, new Set());
    const parts = target.hasMesh ? [] : partRows(at, target, new Set([`${at.relativePath}::${atId}`]));
    const extruder = extruderOf(target.hasMesh ? (ownColour(at, atId) ?? firstColour(at, atId, new Set())) : null);
    modelSettings[key] = { id, name, extruder: extruder || parts[0]?.extruder || 1, parts, settings: {} };
  }

  // Model files with each triangle of another colour than its part's painted with its own, the materials' own
  // references gone (the writers give each triangle its filament's).
  const out = new JSZip();
  for (const file of files.values()) {
    const xml = paintedXml(file, (id) => against.get(`${file.relativePath}::${id}`) ?? null, extruderOf);
    out.file(file.relativePath, xml, { createFolders: false });
  }
  const thumbnail = source["metadata/thumbnail.png"];
  if (thumbnail) out.file(thumbnail.relativePath, await thumbnail.entry.async("uint8array"), { createFolders: false });
  const filesByKey = indexZipFiles(out);
  return {
    zip: out,
    filesByKey,
    root: filesByKey["3d/3dmodel.model"],
    config: null,
    // Only for the colours the copies show their filaments in; a number the file named but gave no colour is grey.
    settings: {
      filament_colour: Array.from(palette, (colour) => colour ?? "#808080"),
      filament_type: Array.from(palette, () => "PLA"),
    },
    modelSettingsXml: null,
    modelSettings,
    plates: [],
  };
}

function paintedXml(
  file: ModelFile,
  againstOf: (id: string) => string | null,
  extruderOf: (colour: string | null) => number,
): string {
  const chunks: string[] = [];
  let last = 0;
  const re = new RegExp(OBJECT_RE.source, OBJECT_RE.flags);
  const endRe = new RegExp(OBJECT_END_RE.source, OBJECT_END_RE.flags);
  let m;
  while ((m = re.exec(file.xml))) {
    if (m[1] === undefined) continue;
    const start = re.lastIndex;
    endRe.lastIndex = start;
    let end = endRe.exec(file.xml);
    while (end && end[1] === undefined) end = endRe.exec(file.xml);
    if (!end) break;
    re.lastIndex = end.index + end[0].length;
    // Its id as the slicers read it (`02` is 2), as the reader keys its colours and parts by (canonicalIds).
    const id = canonicalId(parseAttrs(m[1]).id);
    const body = file.xml.slice(start, end.index);
    if (!/<mesh[\s>]/i.test(body)) continue;
    const own = ownColour(file, id);
    const part = againstOf(id);
    const needs = TRIANGLE_GROUP_RE.test(body) || (own !== null && own !== part);
    if (!needs) continue;
    // A triangle in a comment stays as it is.
    const painted = body.replace(new RegExp(PAINTED_RE.source, PAINTED_RE.flags), (tag: string, attrs?: string) => {
      if (attrs === undefined) return tag;
      const t = parseAttrs(attrs);
      const colour = triangleColour(file, id, t) ?? own;
      const kept = Object.entries(t).filter(([key]) => !COLOUR_ATTRS.has(key));
      const paint =
        colour && colour !== part && !t.paint_color && !t["slic3rpe:mmu_segmentation"]
          ? ` paint_color="${encodePaintState(extruderOf(colour))}"`
          : "";
      return `<triangle ${kept.map(([key, value]) => `${key}="${escapeXml(value)}"`).join(" ")}${paint}/>`;
    });
    chunks.push(file.xml.slice(last, start), painted);
    last = end.index;
  }
  chunks.push(file.xml.slice(last));
  return chunks.join("");
}
