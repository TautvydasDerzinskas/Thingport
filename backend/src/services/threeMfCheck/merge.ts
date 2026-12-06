// Objects that print into each other made one object with a part for each, as Bambu Studio keeps a multi-colour
// model: it slices an object's parts together, and separate objects apart. Only the main model's objects and build and
// model_settings.config change; the meshes stay where they are, now components of the one object. That object is the
// largest's, placed as it was, the others' parts placed relative to it.
//
// The slicer numbers objects by where each first comes in the build, and the files keeping per-object things it
// draws (layer heights, height ranges, brim ears, cut pieces) say which by that number, so those are renumbered.

import { randomUUID } from "node:crypto";
import type { ObjectSettings } from "../../adapter/readers/bambuProject";
import { composeTransform, parseTransform } from "../../adapter/transform";
import { decodeXml, escapeXml, plainXml } from "../../adapter/xml";
import {
  ATTRS,
  attrValue,
  buildAt,
  buildItems,
  elementsOnly,
  itemKey,
  replaceElements,
  withAttr,
  withoutComments,
  type LayoutItem,
} from "./layout";

export type ProjectFiles = {
  rootXml: string;
  modelSettingsXml: string | null;
  /** The files that name objects by their place in the build, by entry name, where the project has them. */
  sideFiles: Record<string, string>;
};

/** The project's files naming objects by their place in the build, and how each does: by lines `object_id=N|...`, or
 *  as XML, `<object id="N">`. */
export const SIDE_FILES: Record<string, "lines" | "xml"> = {
  "Metadata/layer_heights_profile.txt": "lines",
  "Metadata/brim_ear_points.txt": "lines",
  "Metadata/layer_config_ranges.xml": "xml",
  "Metadata/cut_information.xml": "xml",
};

/** Whether a side file names its objects by lines; its entry name in any case, as zips spell it. */
const byLines = (name: string) =>
  Object.entries(SIDE_FILES).some(([file, kind]) => kind === "lines" && file.toLowerCase() === name.toLowerCase());

// Tags read up to their real end: XML lets a quoted value hold a `>`.
const tags = (source: string) => new RegExp(source, "g");
const XML_OBJECT_RE = tags(String.raw`<object\b(${ATTRS})>[\s\S]*?<\/object>\s*`);
const SETTINGS_OBJECT_RE = tags(String.raw`<object\b(${ATTRS})>([\s\S]*?)<\/object>`);
const PART_RE = tags(String.raw`<part\b${ATTRS}(?:\/>|>[\s\S]*?<\/part>)`);
const PART_OPEN_RE = new RegExp(String.raw`<part\b${ATTRS}\/?>`);
const INSTANCE_RE = /<model_instance>([\s\S]*?)<\/model_instance>\s*/g;
const ASSEMBLE_RE = tags(String.raw`<assemble_item\b(${ATTRS})\/?>\s*`);
const ROOT_OBJECT_RE = tags(String.raw`<object\b(${ATTRS})>([\s\S]*?)<\/object>\s*`);
const COMPONENT_RE = tags(String.raw`<component\b(${ATTRS})\/?>`);
// The whole item, paired or not: a paired one left behind its opening tag would leave its end tag stranded.
const ITEM_TAG_RE = tags(String.raw`<item\b(${ATTRS})(?:\/>|>[\s\S]*?<\/item\s*>)\s*`);
const OPTION_RE = tags(String.raw`<option\b(${ATTRS})>([^<]*)<\/option\s*>`);
const MAX_RESOURCE_ID = 2_147_483_647;
// The resources a 3MF numbers: every one's id is unique across them (3MF Core Specification, Resources).
const RESOURCE_RE = tags(
  String.raw`<(?:[\w-]+:)?(?:object|basematerials|colorgroup|texture2d|texture2dgroup|compositematerials|multiproperties|slicestack|displacement2d|normvectorgroup|disp2dgroup)\b(${ATTRS})\/?>`,
);
// What Bambu Studio writes at an object's level besides the settings changed for it.
const OBJECT_INFO = new Set(["name", "extruder", "module"]);

/** The objects' places in the build, 1-based, as the slicer numbers them, by itemKey: another model part's count. */
function buildPlaces(rootXml: string): Map<string, number> {
  const places = new Map<string, number>();
  for (const item of buildItems(rootXml)) {
    const key = itemKey(item.path, item.objectId);
    if (!places.has(key)) places.set(key, places.size + 1);
  }
  return places;
}

/** The build place a line of a side file kept by lines is for, as Bambu Studio reads one: split at "|" into two, the
 *  first at "=" into two, and the id read by atoi, so " 3" and "03" are 3; null for a line it skips. */
function lineObjectId(line: string): number | null {
  const halves = line.replace(/\r?\n$/, "").split("|");
  if (halves.length !== 2) return null;
  const key = halves[0].split("=");
  if (key.length !== 2) return null;
  const id = Number.parseInt(/^\s*([+-]?\d+)/.exec(key[1])?.[1] ?? "", 10);
  return id > 0 ? id : null;
}

/** The line with its build place changed to `to`, the rest as written. */
const withLineObjectId = (line: string, to: number) =>
  line.slice(0, line.indexOf("=") + 1) + to + line.slice(line.indexOf("|"));

/** The filaments the layer ranges (Metadata/layer_config_ranges.xml) put objects' heights on, by build place: the
 *  slicer counts them as the objects', a tower's among them. A place's first entry is the one it reads, and 0 is the
 *  object's own. */
export function rangeFilaments(files: Record<string, string>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const [name, file] of Object.entries(files)) {
    if (name.toLowerCase() !== "metadata/layer_config_ranges.xml") continue;
    for (const m of elementsOnly(file).matchAll(SETTINGS_OBJECT_RE)) {
      const place = Number(attrValue(m[1], "id"));
      if (!Number.isInteger(place) || place <= 0 || out.has(place)) continue;
      const body = m.index + "<object".length + m[1].length + 1;
      const filaments = [...m[2].matchAll(OPTION_RE)]
        .filter((option) => attrValue(option[1], "opt_key") === "extruder")
        // Its text as the XML reader hands it on: a CDATA section's text kept, references expanded (&#50; is 2).
        .map((option) => {
          const at = body + option.index + "<option".length + option[1].length + 1;
          return Number.parseInt(decodeXml(plainXml(file.slice(at, at + option[2].length))).trim(), 10);
        })
        .filter((n) => n > 0);
      out.set(place, filaments);
    }
  }
  return out;
}

const RANGE_FILES = new Set(["metadata/layer_config_ranges.xml", "metadata/prusa_slicer_layer_config_ranges.xml"]);

/** The places whose layer ranges change more than the filament for some heights (a wall count, a layer height): Bambu
 *  Studio's build places, or a PrusaSlicer project's objects in its own file of them, written alike. */
export function rangeSettingPlaces(files: Record<string, string>): Set<number> {
  const out = new Set<number>();
  // Read as rangeFilaments reads them: a place's first entry, and only a place that's one.
  const seen = new Set<number>();
  for (const [name, file] of Object.entries(files)) {
    if (!RANGE_FILES.has(name.toLowerCase())) continue;
    for (const m of elementsOnly(file).matchAll(SETTINGS_OBJECT_RE)) {
      const place = Number(attrValue(m[1], "id"));
      if (!Number.isInteger(place) || place <= 0 || seen.has(place)) continue;
      seen.add(place);
      if ([...m[2].matchAll(OPTION_RE)].some((option) => attrValue(option[1], "opt_key") !== "extruder"))
        out.add(place);
    }
  }
  return out;
}

/** Each item's place in the build, as the side files number objects. */
export function itemPlaces(rootXml: string): (item: LayoutItem) => number | undefined {
  const places = buildPlaces(rootXml);
  const items = buildItems(rootXml);
  return (item) => places.get(itemKey(items[item.index]?.path ?? null, item.objectId));
}

/** The build places the side files name. */
export function sideFilePlaces(files: Record<string, string>): Set<number> {
  const places = new Set<number>();
  for (const [name, file] of Object.entries(files)) {
    // Comments left out, as the slicer's XML reader leaves them: one mustn't swallow an entry after it. An XML file's
    // elements read as it reads them, past CDATA sections and instructions too.
    if (byLines(name)) {
      for (const line of withoutComments(file).split(/\r?\n/)) {
        const id = lineObjectId(line);
        if (id !== null) places.add(id);
      }
    } else
      for (const m of elementsOnly(file).matchAll(XML_OBJECT_RE)) {
        const id = Number(attrValue(m[1], "id"));
        if (Number.isInteger(id)) places.add(id);
      }
  }
  return places;
}

/** The group's main item: the largest, whose object the others' parts join. */
export function mainItem(group: LayoutItem[]): LayoutItem {
  const volume = ({ world: { min, max } }: LayoutItem) => (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
  return group.reduce((best, item) => (volume(item) > volume(best) ? item : best));
}

/** Whether the main item's object can take the others' parts as it is: it's made of components and has no other
 *  instance, which would get them too. */
function reusable(main: LayoutItem, rootXml: string): boolean {
  const object = [...elementsOnly(rootXml).matchAll(ROOT_OBJECT_RE)].find(
    (m) => attrValue(m[1], "id") === main.objectId,
  );
  const instances = buildItems(rootXml).filter((item) => !item.path && item.objectId === main.objectId).length;
  const component = referencesIn(rootXml).has(main.objectId);
  return Boolean(object) && !/<mesh[\s>]/.test(object![2]) && instances === 1 && !component;
}

/** Which of the main model's objects others have as components, and which those others are. */
function referencesIn(rootXml: string): Map<string, Set<string>> {
  const references = new Map<string, Set<string>>();
  for (const m of elementsOnly(rootXml).matchAll(ROOT_OBJECT_RE)) {
    const id = attrValue(m[1], "id");
    if (!id) continue;
    for (const c of m[2].matchAll(COMPONENT_RE)) {
      const target = attrValue(c[0], "objectid");
      if (!target || attrValue(c[0], "p:path") || attrValue(c[0], "path")) continue;
      if (!references.has(target)) references.set(target, new Set());
      references.get(target)!.add(id);
    }
  }
  return references;
}

/** Whether merging the group would lose what's set for an object (the joining objects' own settings or anything a
 *  side file keeps for them, or the main one's side files where its parts go on a new object), or can't be written:
 *  an object in a model part of its own or made of components of components, or a main one placed by a transform that
 *  can't be undone. */
export function mergeLoses(
  group: LayoutItem[],
  modelSettings: Record<string, ObjectSettings>,
  rootXml: string,
  sidePlaces: Set<number>,
  settingsXml: string | null = null,
): boolean {
  const main = mainItem(group);
  if (group.some((item) => item.external || item.nested)) return true;
  // Nowhere to write the merged object: no end to the resources a scan of the tags finds, or, in a project with
  // model_settings.config, no plate or end of the config to write its settings before.
  if (resourcesClose(rootXml.slice(0, Math.max(buildAt(rootXml), 0))) < 0) return true;
  if (settingsXml !== null && settingsInsertAt(elementsOnly(settingsXml)) < 0) return true;
  // Bambu Studio finds an object's settings by its id alone, another model part's too: one of those sharing a
  // member's id would take the merged object's row, or lose the member's.
  const external = new Set(
    buildItems(rootXml)
      .filter((item) => item.path)
      .map((item) => item.objectId),
  );
  if (group.some((item) => external.has(item.objectId))) return true;
  if (!invertTransform(parseTransform(buildItems(rootXml)[main.index]?.transform))) return true;
  const places = buildPlaces(rootXml);
  const kept = (item: LayoutItem) => sidePlaces.has(places.get(item.objectId) ?? 0);
  if (kept(main) && !reusable(main, rootXml)) return true;
  return group.some((item) => {
    const object = modelSettings[item.objectId];
    // One object's settings would then apply to the others' parts too (the main one's, which the merged object
    // keeps), and so would a negative part, modifier or support volume of any of them.
    const own = Object.keys(object?.settings ?? {}).some((key) => !OBJECT_INFO.has(key));
    const acting = (object?.parts ?? []).some((part) => part.role !== "normal_part");
    return own || acting || (item !== main && kept(item));
  });
}

/** Where the last tag closing `name` starts, however spaced or prefixed; -1 without one. */
function lastClose(xml: string, name: string): number {
  let at = -1;
  for (const m of xml.matchAll(new RegExp(String.raw`<\/(?:[\w-]+:)?${name}\s*>`, "g"))) at = m.index;
  return at;
}

/** Where the main model's resources end: their closing tag, however spaced or prefixed, none in a CDATA section or
 *  instruction; -1 without one. */
export const resourcesClose = (head: string) => lastClose(elementsOnly(head), "resources");

/** Where model_settings.config takes new objects: before its first plate, as Bambu Studio writes them, else before
 *  the end of the config, however spaced or prefixed; -1 with neither. */
export function settingsInsertAt(xml: string): number {
  const plate = xml.search(/<(?:[\w-]+:)?plate[\s/>]/);
  return plate >= 0 ? plate : lastClose(xml, "config");
}

/** `m` undone, for an affine 3MF transform in row-vector form; null where it can't be, reliably: flat, or near enough
 *  for its size (a determinant judged against the scale, so a tiny uniform scale still inverts). */
export function invertTransform(m: number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const scale = Math.max(...m.slice(0, 9).map(Math.abs));
  if (!Number.isFinite(det) || !(scale > 0) || Math.abs(det) / scale ** 3 < 1e-9) return null;
  const inv = [
    (e * i - f * h) / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    (f * g - d * i) / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    (d * h - e * g) / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
  const [x, y, z] = [m[9], m[10], m[11]];
  return [
    ...inv,
    -(x * inv[0] + y * inv[3] + z * inv[6]),
    -(x * inv[1] + y * inv[4] + z * inv[7]),
    -(x * inv[2] + y * inv[5] + z * inv[8]),
  ];
}

const compose = (outer: number[], inner: number[]) => composeTransform(outer.join(" "), inner.join(" "));

/** A transform written as exactly as its numbers are: a part placed relative to another can be scaled by far less
 *  than the adapter's seven decimals keep. */
const exact = (m: number[]) => m.map((n) => (Object.is(n, -0) ? "0" : String(n))).join(" ");

const METADATA_TAG_RE = tags(String.raw`<metadata\b${ATTRS}\/?>`);

/** A metadata entry's value by its key, as Bambu Studio's reader takes it: its attributes in any order, the last entry
 *  with that key. */
function metadataValue(xml: string, key: string): string | null {
  let value: string | null = null;
  for (const [tag] of elementsOnly(xml).matchAll(METADATA_TAG_RE))
    if (attrValue(tag, "key") === key) value = attrValue(tag, "value");
  return value;
}

/** The entries with that key given `value`. */
function withMetadata(xml: string, key: string, value: string): string {
  return replaceElements(xml, elementsOnly(xml), METADATA_TAG_RE, (_m, tag) =>
    attrValue(tag, "key") === key ? withAttr(tag, "value", value) : null,
  );
}

/** What follows an element taken away in the blank space its match ends in: a CDATA section or instruction there,
 *  which elementsOnly blanked, written as it is. */
const afterElement = (match: RegExpExecArray, whole: string) => whole.slice(match[0].trimEnd().length).trimStart();

/** An object's settings before its first part, as an XML reader finds that part. */
function objectHead(entry: string): string {
  const at = elementsOnly(entry).search(/<part\b/);
  return at < 0 ? entry : entry.slice(0, at);
}

/** The project with each group made one object. Groups are of one plate's items, and none loses anything
 *  (mergeLoses). */
export function mergeObjects(files: ProjectFiles, groups: LayoutItem[][]): ProjectFiles {
  if (!groups.length) return files;
  const { rootXml } = files;
  const items = buildItems(rootXml);
  const objects = new Map<string, { attrs: string; body: string }>();
  // Read as the layout reads them, past CDATA sections and instructions.
  for (const m of elementsOnly(rootXml).matchAll(ROOT_OBJECT_RE)) {
    const id = attrValue(m[1], "id");
    if (id) objects.set(id, { attrs: m[1], body: m[2] });
  }
  // Comments left out, as the slicer's XML reader leaves them: an old entry in one mustn't stand for the real one. Its
  // rows read past CDATA sections and instructions too, each as written.
  const settingsXml = withoutComments(files.modelSettingsXml ?? "");
  const entries = new Map<string, string>();
  for (const m of elementsOnly(settingsXml).matchAll(SETTINGS_OBJECT_RE)) {
    const id = attrValue(m[1], "id");
    const body = m.index + "<object".length + m[1].length + 1;
    if (id) entries.set(id, settingsXml.slice(body, body + m[2].length));
  }
  const taken = [
    ...elementsOnly(rootXml)
      .slice(0, Math.max(buildAt(rootXml), 0))
      .matchAll(RESOURCE_RE),
  ]
    .map((m) => Number(attrValue(m[1], "id")))
    .filter(Number.isFinite);
  // Resource ids are positive 32-bit integers: past the largest, the lowest free one.
  // Nor any another model part's build item uses, or a settings row has: the slicer finds settings by the id alone.
  const used = new Set(
    [
      ...taken,
      ...items.filter((item) => item.path).map((item) => Number(item.objectId)),
      ...[...entries.keys()].map(Number),
    ].filter(Number.isFinite),
  );
  let nextId = Math.max(0, ...taken) + 1;
  // Every one checked against those taken, after the largest wraps to the lowest free ones too.
  const newId = () => {
    let id = nextId;
    while (id > MAX_RESOURCE_ID || used.has(id)) id = id > MAX_RESOURCE_ID ? 1 : id + 1;
    used.add(id);
    nextId = id + 1;
    return String(id);
  };

  // What changes: each object rewritten or added, build items dropped or renamed, settings entries likewise.
  const newObjects = new Map<string, string>();
  const newEntries = new Map<string, string>();
  const dropItems = new Set<number>();
  const renameItem = new Map<number, string>();
  /** `objectId:instance` of a merged item -> the object it's part of now, for plates and the assembly. */
  const mergedInto = new Map<string, string | null>();

  for (const group of groups) {
    const main = mainItem(group);
    const members = [main, ...group.filter((item) => item !== main)];
    const mainObject = objects.get(main.objectId);
    if (!mainObject) continue;
    const reuse = reusable(main, rootXml);
    const targetId = reuse ? main.objectId : newId();
    const undo = invertTransform(parseTransform(items[main.index].transform));
    if (!undo) continue;

    const components: string[] = [];
    const parts: string[] = [];
    for (const member of members) {
      const object = objects.get(member.objectId);
      if (!object) continue;
      const relative = compose(undo, parseTransform(items[member.index].transform));
      const entry = entries.get(member.objectId) ?? "";
      // An object on filament 0 is on the first, as Bambu Studio loads it; written into its parts as that.
      const objectExtruder = metadataValue(objectHead(entry), "extruder") ?? "1";
      const extruder = objectExtruder.trim() === "0" ? "1" : objectExtruder;
      const leafIds: string[] = [];
      if (/<mesh[\s>]/.test(object.body)) {
        // A package of the production extension, whose objects carry a UUID, gives every component one too.
        const uuid = attrValue(object.attrs, "p:UUID") !== null ? ` p:UUID="${randomUUID()}"` : "";
        components.push(`<component objectid="${member.objectId}"${uuid} transform="${exact(relative)}"/>`);
        leafIds.push(member.objectId);
      } else {
        for (const c of object.body.matchAll(COMPONENT_RE)) {
          const tag = c[0];
          const placed = exact(compose(relative, parseTransform(attrValue(tag, "transform"))));
          let out = withAttr(tag, "transform", placed);
          if (attrValue(tag, "p:UUID") !== null && !(reuse && member === main))
            out = withAttr(out, "p:UUID", randomUUID());
          components.push(out);
          leafIds.push(attrValue(tag, "objectid") ?? "");
        }
      }
      // Each part keeps the filament it prints in: a part on "the object's" is on its own object's, and so is an
      // object's only volume, whatever it says, as Bambu Studio drops a lone volume's own when it loads it.
      const single = leafIds.length === 1;
      const rows = [...elementsOnly(entry).matchAll(PART_RE)].map((m) => {
        const part = entry.slice(m.index, m.index + m[0].length);
        const id = attrValue(PART_OPEN_RE.exec(part)?.[0] ?? "", "id");
        const value = metadataValue(part, "extruder");
        if (value && value !== "0" && !single) return { id, xml: part };
        if (value) return { id, xml: withMetadata(part, "extruder", extruder) };
        const xml = part
          .replace(new RegExp(String.raw`^(<part\b${ATTRS})\/>$`), "$1></part>")
          .replace(/<\/part>$/, `<metadata key="extruder" value="${escapeXml(extruder)}"/></part>`);
        return { id, xml };
      });
      // In the order of the member's own components, each with the row the slicer gives it (the one at its place,
      // else the first with its id), so they still match once they follow the other members' parts.
      leafIds.forEach((id, i) => {
        const row = rows[i]?.id === id ? rows[i] : rows.find((r) => r.id === id);
        parts.push(
          row?.xml ??
            `<part id="${escapeXml(id)}" subtype="normal_part"><metadata key="name" value="${escapeXml(member.name)}"/>` +
              `<metadata key="extruder" value="${escapeXml(extruder)}"/></part>`,
        );
      });
      mergedInto.set(`${member.objectId}:${member.instance}`, member === main ? targetId : null);
      if (member === main) {
        if (!reuse) renameItem.set(member.index, targetId);
      } else dropItems.add(member.index);
    }

    const uuid = attrValue(mainObject.attrs, "p:UUID");
    const attrs = reuse
      ? mainObject.attrs
      : ` id="${targetId}"${uuid !== null ? ` p:UUID="${randomUUID()}"` : ""} type="model"`;
    newObjects.set(targetId, `<object${attrs}><components>${components.join("")}</components></object>\n`);
    const mainEntry = entries.get(main.objectId);
    const head = mainEntry
      ? objectHead(mainEntry)
      : `<metadata key="name" value="${escapeXml(main.name)}"/><metadata key="extruder" value="1"/>`;
    newEntries.set(targetId, `<object id="${targetId}">${head}${parts.join("\n")}\n</object>`);
  }

  // The build: merged items gone, the main ones on their new objects, other instances renumbered.
  const renumber = new Map<string, number>();
  const counts = new Map<string, number>();
  items.forEach((item, index) => {
    // Another model part's items keep their numbering; plates and the merge are the main model's.
    if (dropItems.has(index) || item.path) return;
    const objectId = renameItem.get(index) ?? item.objectId;
    const instance = counts.get(objectId) ?? 0;
    counts.set(objectId, instance + 1);
    if (objectId === item.objectId) renumber.set(`${item.objectId}:${item.instance}`, instance);
  });
  // Objects the build had and no longer has leave model_settings.config, and the main model too unless they're now
  // a component of a merged one.
  const unbuilt = new Set(
    items
      .filter((item) => !item.path)
      .map((item) => item.objectId)
      .filter((id) => !counts.has(id)),
  );
  const asComponents = new Set<string>();
  for (const body of newObjects.values())
    for (const c of body.matchAll(COMPONENT_RE))
      if (!attrValue(c[0], "p:path")) asComponents.add(attrValue(c[0], "objectid") ?? "");
  // Nor do objects that one left in the main model has as a component.
  const references = referencesIn(rootXml);
  const gone = new Set([...unbuilt].filter((id) => !asComponents.has(id)));
  for (let changed = true; changed;) {
    changed = false;
    for (const id of gone)
      if ([...(references.get(id) ?? [])].some((by) => !gone.has(by))) {
        gone.delete(id);
        changed = true;
      }
  }

  let itemIndex = -1;
  // Its elements read past CDATA sections and instructions too, as the layout reads them; those written as they are,
  // one after an element taken away too (afterElement).
  const view = elementsOnly(rootXml);
  const buildStart = view.lastIndexOf("<build");
  const head = replaceElements(rootXml.slice(0, buildStart), view.slice(0, buildStart), ROOT_OBJECT_RE, (m, whole) => {
    const id = attrValue(m[1], "id") ?? "";
    // A rewritten object goes after every resource, as its components may be objects declared after it.
    return gone.has(id) || newObjects.has(id) ? afterElement(m, whole) : null;
  });
  const added = [...newObjects.values()].join("");
  const build = replaceElements(rootXml.slice(buildStart), view.slice(buildStart), ITEM_TAG_RE, (m, whole) => {
    const attrs = m[1];
    if (!attrValue(attrs, "objectid")) return null;
    itemIndex++;
    if (dropItems.has(itemIndex)) return afterElement(m, whole);
    const renamed = renameItem.get(itemIndex);
    if (!renamed) return null;
    // Its opening tag's own attribute: a paired item's children keep theirs.
    const open = whole.indexOf(">", "<item".length + attrs.length) + 1;
    return withAttr(whole.slice(0, open), "objectid", renamed) + whole.slice(open).trimEnd() + "\n";
  });
  const resourcesEnd = resourcesClose(head);
  const newRoot = head.slice(0, resourcesEnd) + added + head.slice(resourcesEnd) + build;

  const place = (objectId: string, instance: string | null) => {
    const key = `${objectId}:${instance ?? "0"}`;
    if (mergedInto.has(key)) {
      const into = mergedInto.get(key);
      return into ? { objectId: into, instance: "0" } : null;
    }
    const next = renumber.get(key);
    return { objectId, instance: next === undefined ? instance : String(next) };
  };

  // A project without model_settings.config gets one, for the merged objects' names and parts.
  let newSettings: string | null =
    files.modelSettingsXml === null ? '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n</config>' : settingsXml;
  // Its elements found past CDATA sections and instructions, as an XML reader finds them; those written as they are.
  const swapped = (xml: string, re: RegExp, swap: (m: RegExpExecArray, whole: string) => string | null) =>
    replaceElements(xml, elementsOnly(xml), re, swap);
  if (newSettings !== null) {
    newSettings = swapped(newSettings, SETTINGS_OBJECT_RE, (m) => {
      const id = attrValue(m[1], "id") ?? "";
      if (newEntries.has(id)) {
        const entry = newEntries.get(id)!;
        newEntries.delete(id);
        return entry;
      }
      return unbuilt.has(id) ? "" : null;
    });
    const extra = [...newEntries.values()].join("\n");
    // mergeLoses refuses a merge with nowhere to write: never one whose settings are dropped.
    const at = settingsInsertAt(elementsOnly(newSettings));
    if (at < 0) throw new Error("model_settings.config has no plate or end of its config");
    newSettings = newSettings.slice(0, at) + extra + "\n" + newSettings.slice(at);
    newSettings = swapped(newSettings, INSTANCE_RE, (m, whole) => {
      const objectId = metadataValue(m[1], "object_id");
      if (!objectId) return null;
      const to = place(objectId, metadataValue(m[1], "instance_id"));
      if (!to) return afterElement(m, whole);
      let out = withMetadata(whole, "object_id", to.objectId);
      if (to.instance !== null) out = withMetadata(out, "instance_id", to.instance);
      return out;
    });
    newSettings = swapped(newSettings, ASSEMBLE_RE, (m, whole) => {
      const objectId = attrValue(m[1], "object_id");
      if (!objectId) return null;
      const to = place(objectId, attrValue(m[1], "instance_id"));
      if (!to) return afterElement(m, whole);
      let out = withAttr(whole.slice(0, m[0].trimEnd().length), "object_id", to.objectId);
      if (to.instance !== null) out = withAttr(out, "instance_id", to.instance);
      const after = afterElement(m, whole);
      return out + "\n" + (after ? `${after}\n` : "");
    });
  }

  // Side files follow the objects to their new places in the build.
  const before = buildPlaces(rootXml);
  const after = buildPlaces(newRoot);
  const moved = new Map<number, number>();
  for (const [id, at] of before) {
    const now = after.get(id);
    if (now !== undefined) moved.set(at, now);
  }
  const sideFiles = Object.fromEntries(
    Object.entries(files.sideFiles).map(([name, file]) => {
      const text = withoutComments(file);
      if (byLines(name))
        return [
          name,
          text
            .split(/(?<=\n)/)
            .map((line) => {
              const id = lineObjectId(line);
              if (id === null) return line;
              const to = moved.get(id);
              return to === undefined ? "" : withLineObjectId(line, to);
            })
            .join(""),
        ];
      return [
        name,
        swapped(text, XML_OBJECT_RE, (m, whole) => {
          const to = moved.get(Number(attrValue(m[1], "id")));
          if (to === undefined) return afterElement(m, whole);
          // Only the opening tag's own id: the cut pieces' entries hold ids of their own further in.
          const open = whole.slice(0, "<object".length + m[1].length + 1);
          return withAttr(open, "id", String(to)) + whole.slice(open.length);
        }),
      ];
    }),
  );
  return { rootXml: newRoot, modelSettingsXml: newSettings, sideFiles };
}
