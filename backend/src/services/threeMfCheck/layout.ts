// A Bambu layout project's plates as the slicer prints them: each build item's printed parts where they are, the
// filaments they use, and their bounds on their plate. Read from the meshes, as nothing smaller says where an object
// ends.

import { paintShares } from "../../adapter/paint";
import { bedBoxOf, plateColumns, plateOrigin, type BedBox } from "../../adapter/printer";
import type { BambuPackage } from "../../adapter/readers/bambuProject";
import { asArray, firstValue, type Settings } from "../../adapter/settings";
import { composeTransform, parseTransform } from "../../adapter/transform";
import { checkXml, decodeXml, escapeXml, normalizePath, pathKey } from "../../adapter/xml";

export type Vec3 = [number, number, number];
export type Box3 = { min: Vec3; max: Vec3 };
export type Box2 = { minX: number; minY: number; maxX: number; maxY: number };

/** A mesh as its file has it: the filaments its painting uses, and whether any of it is unpainted, printing in its
 *  part's own. */
export type Mesh = {
  positions: Float32Array;
  triangles: Uint32Array;
  painted: Set<number>;
  unpainted: boolean;
  /** How many of its triangles each paint state has, 0 the unpainted: a split triangle shared among its pieces' by
   *  how much each paints. */
  shares: Map<number, number>;
  /** A vertex has a coordinate that isn't a number, so where it prints can't be told. */
  unreadable: boolean;
};
export type PlacedMesh = { mesh: Mesh; matrix: number[] };

export type LayoutItem = {
  /** Its place in the build. */
  index: number;
  objectId: string;
  /** Its place among its object's build items, which model_settings.config numbers instances by. */
  instance: number;
  /** Its object is in a model part of its own, not the main model, which a merge can't rewrite. */
  external: boolean;
  /** Some of its meshes are further down than its object's own components, whose part rows a merge can't match. */
  nested: boolean;
  name: string;
  /** Into the layout's plates. */
  plate: number;
  /** The parts it prints, in the bed's coordinates. */
  parts: PlacedMesh[];
  /** In the bed's coordinates, and in its plate's. */
  world: Box3;
  bounds: Box3;
  /** How far the slicer lowers it: it prints each object from the bed up, so one above the bed comes down onto it
   *  (and one partly below it is cut off there). */
  lift: number;
  filaments: Set<number>;
  /** How many of its triangles print in each filament, by their painting over their part's own. */
  filamentTriangles: Map<number, number>;
  /** The filaments its supports print in, where it prints supports, by its own settings over the project's. */
  supports: number[];
};

/** The heights an item prints between once the slicer has it on the bed. */
export function printedHeights(item: LayoutItem): [number, number] {
  return [Math.max(item.world.min[2] - item.lift, 0), item.world.max[2] - item.lift];
}

export type LayoutPlate = { items: LayoutItem[]; origin: [number, number] };

export type Layout = {
  /** One plate's printable area, in its own coordinates. */
  bed: BedBox;
  height: number | null;
  /** Areas of the bed nothing may print on. */
  exclude: Box2[];
  plates: LayoutPlate[];
  /** Printed objects whose meshes can't be placed, by plate (0-based) and name: left out of the plates. */
  unreadable: { plate: number; name: string }[];
};

export const DEFAULT_BED: BedBox = { minX: 0, minY: 0, maxX: 256, maxY: 256 };

type Component = { objectid: string; path: string | null; transform: string | null };
type FileObject = { mesh: Mesh | null; components: Component[] };

/** A tag's attributes up to its end: a `>` inside a quoted value doesn't end it, as XML allows one there. */
export const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*?`;
const OBJECT_RE = new RegExp(String.raw`<object\b(${ATTRS})>([\s\S]*?)<\/object>`, "g");
const COMPONENT_RE = new RegExp(String.raw`<component\b(${ATTRS})\/?>`, "g");
const VERTEX_RE = new RegExp(String.raw`<vertex\b(${ATTRS})\/?>`, "g");
const TRIANGLE_RE = new RegExp(String.raw`<triangle\b(${ATTRS})\/?>`, "g");
const ITEM_RE = new RegExp(String.raw`<item\b(${ATTRS})\/?>`, "g");
const MAX_DEPTH = 8;

// Each attribute of a tag in turn, a quoted value taken whole, so text inside one is never read as another.
const ATTR_RE = /([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** An attribute's value, in any of XML's ways: double- or single-quoted, spaced around the `=` or not, its entities
 *  and character references read. */
export function attrValue(tag: string, name: string): string | null {
  for (const m of tag.matchAll(ATTR_RE)) if (m[1] === name) return decodeXml(m[2] ?? m[3]);
  return null;
}

/** The tag with its attribute set to `value`, read as attrValue reads it, so only that attribute changes; added
 *  before the tag's end where it has none. */
export function withAttr(tag: string, name: string, value: string): string {
  const written = `${name}="${escapeXml(value)}"`;
  for (const m of tag.matchAll(ATTR_RE))
    if (m[1] === name) return tag.slice(0, m.index) + written + tag.slice(m.index + m[0].length);
  return tag.replace(/(\/?>)$/, ` ${written}$1`);
}

/** A vertex's or triangle's attribute: indexOf where it's written as writers write it, as a mesh has millions of
 *  tags, whose values are numbers and paint codes; otherwise read as any tag's. Only a value in single quotes can
 *  hold a literal `x="`, so a tag with one is read as any tag is. */
function meshAttr(tag: string, name: string): string | null {
  if (tag.includes("'")) return attrValue(tag, name);
  const key = `${name}="`;
  let at = tag.indexOf(key);
  while (at > 0 && !/\s/.test(tag[at - 1])) at = tag.indexOf(key, at + 1);
  if (at >= 0) {
    const start = at + key.length;
    const end = tag.indexOf('"', start);
    return end < 0 ? null : decodeXml(tag.slice(start, end));
  }
  return tag.includes(name) ? attrValue(tag, name) : null;
}

/** A vertex index: a whole number of one of the mesh's vertices, else null. */
function vertexIndex(value: string | null, count: number): number | null {
  const n = Number(value);
  return value !== null && value !== "" && Number.isInteger(n) && n >= 0 && n < count ? n : null;
}

/** A vertex's coordinate, or NaN where it has none: a missing one isn't 0. */
const coordinate = (value: string | null) => (value === null || value.trim() === "" ? Number.NaN : Number(value));

function readMesh(body: string, paints: Map<string, Map<number, number> | null>): Mesh {
  const positions: number[] = [];
  const triangles: number[] = [];
  const painted = new Set<number>();
  let unpainted = false;
  const shares = new Map<number, number>();
  const share = (state: number, part: number) => shares.set(state, (shares.get(state) ?? 0) + part);
  let m;
  const vertices = new RegExp(VERTEX_RE.source, VERTEX_RE.flags);
  while ((m = vertices.exec(body)))
    positions.push(coordinate(meshAttr(m[1], "x")), coordinate(meshAttr(m[1], "y")), coordinate(meshAttr(m[1], "z")));
  const count = positions.length / 3;
  let badFace = false;
  const faces = new RegExp(TRIANGLE_RE.source, TRIANGLE_RE.flags);
  while ((m = faces.exec(body))) {
    const a = vertexIndex(meshAttr(m[1], "v1"), count);
    const b = vertexIndex(meshAttr(m[1], "v2"), count);
    const c = vertexIndex(meshAttr(m[1], "v3"), count);
    // A face naming a vertex the mesh hasn't is one Bambu Studio refuses the file over, so the mesh is unreadable.
    if (a === null || b === null || c === null) {
      badFace = true;
      continue;
    }
    triangles.push(a, b, c);
    const paint = meshAttr(m[1], "paint_color");
    // Bambu Studio drops a paint code that isn't all hex digits, leaving the triangle unpainted.
    if (!paint || !/^[0-9a-f]+$/i.test(paint)) {
      unpainted = true;
      share(0, 1);
      continue;
    }
    // Every filament a split triangle's pieces are in, which the tower is sized by, and how much of it each paints.
    let shared = paints.get(paint);
    if (shared === undefined) {
      shared = paintShares(paint);
      paints.set(paint, shared);
    }
    // One the slicer can't read through it drops, leaving the triangle unpainted.
    if (!shared) {
      unpainted = true;
      share(0, 1);
      continue;
    }
    for (const [state, part] of shared) {
      if (state > 0) painted.add(state);
      else unpainted = true;
      share(state, part);
    }
  }
  return {
    positions: Float32Array.from(positions),
    triangles: Uint32Array.from(triangles),
    painted,
    unpainted,
    shares,
    // A mesh with no faces, or a face it can't read, prints nothing the check can trust.
    unreadable: badFace || !triangles.length || !positions.every(Number.isFinite),
  };
}

function readObjects(file: string, paints: Map<string, Map<number, number> | null>): Map<string, FileObject> {
  const objects = new Map<string, FileObject>();
  const xml = elementsOnly(file);
  const re = new RegExp(OBJECT_RE.source, OBJECT_RE.flags);
  let m;
  while ((m = re.exec(xml))) {
    const id = attrValue(m[1], "id");
    if (!id) continue;
    const body = m[2];
    const components: Component[] = [];
    const comps = new RegExp(COMPONENT_RE.source, COMPONENT_RE.flags);
    let c;
    while ((c = comps.exec(body))) {
      // One naming no object is kept as naming none, so its object can't be told whole rather than passing without it.
      components.push({
        objectid: attrValue(c[1], "objectid") ?? "",
        path: attrValue(c[1], "p:path") ?? attrValue(c[1], "path"),
        transform: attrValue(c[1], "transform"),
      });
    }
    objects.set(id, { mesh: /<mesh[\s>]/.test(body) ? readMesh(body, paints) : null, components });
  }
  return objects;
}

/** The build's items as the main model lists them, each numbered among its object's. */
/** An object as a build item names it: by its id in the main model, by its model part and id in another. */
export const itemKey = (path: string | null, objectId: string) => (path ? `${path}#${objectId}` : objectId);

const printableOf = (value: string | null) => value === null || (Number.parseInt(value.trim(), 10) || 0) !== 0;

/** Whether a transform is left out (the identity) or twelve numbers as Bambu Studio reads them: split at spaces alone,
 *  where anything else (commas, tabs, a space at either end) leaves it the identity, not what the numbers say. */
function transformValid(value: string | null): boolean {
  if (value === null) return true;
  const numbers = value.split(/ +/);
  return numbers.length === 12 && numbers.every((n) => DECIMAL.test(n) && Number.isFinite(Number(n)));
}

/** A number as atof reads all of it: JavaScript's Number reads "0b1111000" as 120, which atof reads as 0. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// What an XML reader passes over as no element, each read whole: a "<!--" in a CDATA section or instruction is no comment.
const SPANS = [
  { open: "<!--", close: "-->" },
  { open: "<![CDATA[", close: "]]>" },
  { open: "<?", close: "?>" },
];
const DECLARATION = /^\uFEFF?\s*<\?xml\s[^>]*?\?>/;

/** The text with its comments blanked to spaces, and with `every`, its CDATA sections and processing instructions too
 *  (the declaration it opens with left, as no element is in it); every offset still holds. Read forward once, up to a
 *  span left open. */
function blanked(xml: string, every: boolean): string {
  const chunks: string[] = [];
  let last = 0;
  const declared = every ? (DECLARATION.exec(xml)?.[0].length ?? 0) : 0;
  let bang = xml.indexOf("<!");
  let question = xml.indexOf("<?");
  for (let from = 0; ;) {
    if (bang >= 0 && bang < from) bang = xml.indexOf("<!", from);
    if (question >= 0 && question < from) question = xml.indexOf("<?", from);
    const at = bang < 0 ? question : question < 0 ? bang : Math.min(bang, question);
    if (at < 0) break;
    const span = SPANS.find(({ open }) => xml.startsWith(open, at));
    if (!span) {
      from = at + 2;
      continue;
    }
    const end = xml.indexOf(span.close, at + span.open.length);
    if (end < 0) break;
    const after = end + span.close.length;
    if ((span === SPANS[0] || every) && after > declared) {
      chunks.push(xml.slice(last, at), " ".repeat(after - at));
      last = after;
    }
    from = after;
  }
  return last ? chunks.join("") + xml.slice(last) : xml;
}

/** The text with its comments blanked to spaces, so what an XML reader skips is skipped and every offset still holds;
 *  its CDATA sections and processing instructions as they are, for a text that's written out again. */
export function withoutComments(xml: string): string {
  return blanked(xml, false);
}

/** The text as an XML reader reads its elements: comments, CDATA sections and processing instructions blanked to
 *  spaces, at the offsets they hold, so a tag in one isn't taken for an element. What reads elements reads this. */
export function elementsOnly(xml: string): string {
  return blanked(xml, true);
}

/** Where the build starts, as elementsOnly finds it: -1 for none. */
export function buildAt(xml: string): number {
  return elementsOnly(xml).lastIndexOf("<build");
}

/** `text` with each match of `re` (global) in `view`, elementsOnly of it at the same offsets, swapped for what `swap`
 *  gives for it and its own text there; null leaves it. A tag in a CDATA section or instruction is no match, and one
 *  that holds one keeps it. */
export function replaceElements(
  text: string,
  view: string,
  re: RegExp,
  swap: (match: RegExpExecArray, whole: string) => string | null,
): string {
  const out: string[] = [];
  let last = 0;
  for (const m of view.matchAll(re)) {
    const end = m.index + m[0].length;
    const swapped = swap(m, text.slice(m.index, end));
    if (swapped === null) continue;
    out.push(text.slice(last, m.index), swapped);
    last = end;
  }
  return out.length ? out.join("") + text.slice(last) : text;
}

export function buildItems(rootXml: string) {
  // Comments, CDATA sections and instructions blanked first, so a "<build" or item inside one isn't taken for one.
  const xml = elementsOnly(rootXml);
  const at = xml.lastIndexOf("<build");
  const build = at < 0 ? "" : xml.slice(at);
  const seen = new Map<string, number>();
  const items: {
    objectId: string;
    instance: number;
    transform: string | null;
    printable: boolean;
    /** The model part its object is in, where it isn't the main model (the production extension's `p:path`). */
    path: string | null;
  }[] = [];
  const re = new RegExp(ITEM_RE.source, ITEM_RE.flags);
  let m;
  while ((m = re.exec(build))) {
    const objectId = attrValue(m[1], "objectid");
    if (!objectId) continue;
    // Numbered among the items of the same object in the same model part: another part's object 2 isn't this one.
    const path = attrValue(m[1], "p:path");
    const key = itemKey(path, objectId);
    const instance = seen.get(key) ?? 0;
    seen.set(key, instance + 1);
    items.push({
      objectId,
      instance,
      transform: attrValue(m[1], "transform"),
      // As Bambu Studio reads it (atoi): printed with none, or with a value whose leading number isn't 0.
      printable: printableOf(attrValue(m[1], "printable")),
      path,
    });
  }
  return items;
}

function emptyBox(): Box3 {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

/** `box` grown by the mesh's vertices where `matrix` puts them. */
/** False where a vertex lands nowhere a number says (a transform of NaN or infinity), which bounds can't show. */
function extend(box: Box3, { mesh, matrix: t }: PlacedMesh): boolean {
  const p = mesh.positions;
  let placed = true;
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
    const out = [
      x * t[0] + y * t[3] + z * t[6] + t[9],
      x * t[1] + y * t[4] + z * t[7] + t[10],
      x * t[2] + y * t[5] + z * t[8] + t[11],
    ];
    if (!out.every(Number.isFinite)) placed = false;
    for (let axis = 0; axis < 3; axis++) {
      if (out[axis] < box.min[axis]) box.min[axis] = out[axis];
      if (out[axis] > box.max[axis]) box.max[axis] = out[axis];
    }
  }
  return placed;
}

/** The bed's areas nothing may print on: Bambu Studio reads `bed_exclude_area` as rectangles of four points each. */
function excludedAreas(points: unknown): Box2[] {
  const list = asArray(points);
  const areas: Box2[] = [];
  for (let i = 0; i + 3 < list.length; i += 4) {
    const box = bedBoxOf(list.slice(i, i + 4));
    if (box) areas.push(box);
  }
  return areas;
}

/** The project's plates and what's printed on each. */
export async function readLayout(pkg: BambuPackage, fallbackBed?: BedBox | null): Promise<Layout> {
  // As Bambu Studio reads them: an older project's nested process block over the rest.
  const settings = pkg.settings;
  const bed = bedBoxOf(settings.printable_area) ?? fallbackBed ?? DEFAULT_BED;
  const heightValue = Number(firstValue(settings.printable_height));
  const exclude = excludedAreas(settings.bed_exclude_area);
  // As many as its colours, which Bambu Studio counts its filaments by (and the paint it reads).
  const filamentCount =
    asArray(settings.filament_colour).length || asArray(settings.filament_settings_id).length || Infinity;
  const unreadable: Layout["unreadable"] = [];

  const paints = new Map<string, Map<number, number> | null>();
  const files = new Map<string, Map<string, FileObject>>();
  const rootKey = pathKey(pkg.root.relativePath);
  const objectsIn = async (key: string) => {
    let objects = files.get(key);
    if (!objects) {
      const rec = pkg.filesByKey[key];
      const text = rec ? await rec.entry.async("string") : null;
      // One the slicer's XML reader refuses (a comment left open) throws, so the file is reported unreadable.
      if (text !== null) checkXml(text);
      objects = text !== null ? readObjects(text, paints) : new Map();
      files.set(key, objects);
    }
    return objects;
  };

  // The meshes under an object, each with the transform that places it, in the order the slicer makes its parts.
  const leaves = async (
    key: string,
    id: string,
    matrix: number[],
    depth: number,
    out: { id: string; placed: PlacedMesh; depth: number }[],
  ): Promise<boolean> => {
    // False where a component names an object that isn't there: the object can't be told whole.
    const object = (await objectsIn(key)).get(id);
    if (!object || depth > MAX_DEPTH) return false;
    if (object.mesh) out.push({ id, placed: { mesh: object.mesh, matrix }, depth });
    let whole = true;
    for (const c of object.components) {
      const child = c.path ? pathKey(normalizePath(c.path)) : key;
      // One written but not twelve numbers isn't the identity it would be read as: the part can't be placed.
      if (!transformValid(c.transform)) whole = false;
      const placed = composeTransform(matrixString(matrix), c.transform);
      whole = (await leaves(child, c.objectid, placed, depth + 1, out)) && whole;
    }
    return whole;
  };

  const rootXml = await pkg.root.entry.async("string");
  // Checked as the model files are, though every build item may name its object in another.
  checkXml(rootXml);
  const plateCount = Math.max(pkg.plates.length, 1);
  const columns = plateColumns(plateCount);
  const plates: LayoutPlate[] = Array.from({ length: plateCount }, (_, i) => ({
    items: [],
    origin: plateOrigin(i, columns, bed),
  }));
  const plateOf = new Map<string, number>();
  pkg.plates.forEach((plate, i) => {
    for (const inst of plate.instances) plateOf.set(`${inst.objectId}:${inst.instanceId}`, i);
  });

  for (const [index, item] of buildItems(rootXml).entries()) {
    if (!item.printable) continue;
    const found: { id: string; placed: PlacedMesh; depth: number }[] = [];
    const start = item.path ? pathKey(normalizePath(item.path)) : rootKey;
    const whole =
      (await leaves(start, item.objectId, parseTransform(item.transform), 0, found)) && transformValid(item.transform);
    // model_settings.config describes the main model's objects.
    // Bambu Studio finds an object's settings by its id alone, another model part's object too.
    const object = pkg.modelSettings[item.objectId];
    const listed = object?.parts ?? [];
    const parts: PlacedMesh[] = [];
    const filaments = new Set<number>();
    const filamentTriangles = new Map<number, number>();
    // As Bambu Studio loads them: a filament it hasn't, or 0, is the first; an object of one volume is all its own.
    const usable = (n: number) => (n >= 1 && n <= filamentCount ? n : 1);
    const objectFilament = usable(object?.extruder ?? 1);
    found.forEach(({ id, placed }, i) => {
      // As the slicer matches them: the part at the same place, else the first with the mesh's id.
      const part = listed[i]?.id === id ? listed[i] : listed.find((p) => p.id === id);
      if (part && part.role !== "normal_part") return;
      parts.push(placed);
      // The part's own filament only where some of it isn't painted another.
      const own = found.length === 1 ? objectFilament : usable(part?.extruder ?? objectFilament);
      // Bambu Studio reads paint only in the filaments it has: one past them prints in the part's own.
      const paintedIn = (state: number) => (state > 0 && state <= filamentCount ? state : own);
      if (placed.mesh.unpainted) filaments.add(own);
      for (const state of placed.mesh.painted) filaments.add(paintedIn(state));
      for (const [state, count] of placed.mesh.shares) {
        const filament = paintedIn(state);
        filamentTriangles.set(filament, (filamentTriangles.get(filament) ?? 0) + count);
      }
    });
    const name = object?.name || `Object ${item.objectId}`;
    if (!parts.length && whole) continue;
    const world = emptyBox();
    let everyVertex = true;
    for (const placed of parts) everyVertex = extend(world, placed) && everyVertex;
    // model_settings.config's plates list the main model's objects; another part's go by where they are.
    const listedPlate = item.path ? undefined : plateOf.get(`${item.objectId}:${item.instance}`);
    // Every vertex placed, and something to place: an object of empty meshes has no bounds to check.
    const bounded = [...world.min, ...world.max].every(Number.isFinite);
    if (!whole || !everyVertex || !bounded || parts.some(({ mesh }) => mesh.unreadable)) {
      unreadable.push({ plate: listedPlate ?? 0, name });
      continue;
    }
    const plate = listedPlate ?? plateAt(world, plates, bed);
    const [ox, oy] = plates[plate].origin;
    plates[plate].items.push({
      index,
      objectId: item.objectId,
      instance: item.instance,
      external: Boolean(item.path),
      nested: found.some((leaf) => leaf.depth > 1),
      name,
      plate,
      parts,
      world,
      bounds: {
        min: [world.min[0] - ox, world.min[1] - oy, world.min[2]],
        max: [world.max[0] - ox, world.max[1] - oy, world.max[2]],
      },
      lift: Math.max(world.min[2], 0),
      filaments,
      filamentTriangles,
      supports: supportsOf(settings, object?.settings),
    });
  }
  return {
    bed,
    height: Number.isFinite(heightValue) && heightValue > 0 ? heightValue : null,
    exclude,
    plates,
    unreadable,
  };
}

const matrixString = (m: number[]) => m.join(" ");

/** The filaments an object's supports print in: its own settings over the project's, none with supports off, and
 *  none of their own where they're on "the object's" (0). */
function supportsOf(project: Settings, own: Record<string, string> | undefined): number[] {
  const value = (key: string) => own?.[key] ?? firstValue(project[key]);
  const on = value("enable_support");
  if (on === undefined || on === null || ["0", "false", ""].includes(String(on))) return [];
  return ["support_filament", "support_interface_filament"]
    .map((key) => Number(value(key)))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** The plate an item no plate lists is on: the one its middle is over, else the first. */
function plateAt(world: Box3, plates: LayoutPlate[], bed: BedBox): number {
  const x = (world.min[0] + world.max[0]) / 2;
  const y = (world.min[1] + world.max[1]) / 2;
  const found = plates.findIndex(
    ({ origin: [ox, oy] }) => x >= ox + bed.minX && x <= ox + bed.maxX && y >= oy + bed.minY && y <= oy + bed.maxY,
  );
  return Math.max(found, 0);
}
