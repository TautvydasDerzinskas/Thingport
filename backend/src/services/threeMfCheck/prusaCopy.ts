// The copy a site whose slicer reads PrusaSlicer's layout takes as a print profile (eufyMake's, opened in eufyMake
// Studio): one plate of the checked project as that slicer's own project, carrying every setting of its presets for
// the printer, with the designer's changes on them. PrusaSlicer has one bed, so a project of several plates goes as a
// copy per plate; and the printers it's for print one filament, so every part prints in the one most of it is in.

import JSZip from "jszip";
import { bedBoxOf, type BedBox } from "../../adapter/printer";
import { readBambuModels, readBambuPackage } from "../../adapter/readers/bambuProject";
import { asArray, firstValue, prusaObjectSettings, type Settings } from "../../adapter/settings";
import { parseTransform, formatTransform } from "../../adapter/transform";
import { contentTypesXml, flattenProject, relsXml } from "../../adapter/writers/flatten";
import { slic3rModelConfig } from "../../adapter/writers/prusa";
import { joinModelXml } from "../../adapter/writers/types";
import { ATTRS, attrValue, elementsOnly, replaceElements, withAttr, withoutComments, type LayoutItem } from "./layout";
import {
  chooseEufyPresets,
  eufyApp,
  eufyConfig,
  eufyPrinter,
  prusaConfigText,
  type EufyChoice,
} from "../../printers/eufyStudioPresets";
import type { ThreeMfPrinter } from "./types";

// PrusaSlicer reads a 3MF without it as another app's, its settings ignored.
const PRUSA_3MF_VERSION = { "slic3rpe:Version3mf": "1" };

/** Whether Thingport can make a copy for `slicer` and the printer: it has the slicer's presets for it. */
export function prusaCopyFor(slicer: string, printer: ThreeMfPrinter): boolean {
  return slicer === "eufystudio3d" && eufyPrinter(printer.id, printer.nozzle) !== null;
}

/** The bed a copy for `slicer` prints on, whatever the project's: its printer preset's area and height, with no areas
 *  kept clear, which PrusaSlicer has none of. Null where Thingport has no presets for it. */
export function prusaCopyBed(
  slicer: string,
  printer: ThreeMfPrinter,
): { bed: BedBox; height: number | null; exclude: [] } | null {
  const own = slicer === "eufystudio3d" ? eufyPrinter(printer.id, printer.nozzle) : null;
  const bed = typeof own?.bed === "string" ? bedBoxOf(own.bed.split(",")) : null;
  return own && bed ? { bed, height: own.height, exclude: [] } : null;
}

// A build item whole, its attributes read as the layout reads them (layout.ts ITEM_RE): quoted either way.
const ITEM_ELEMENT_RE = new RegExp(String.raw`<item\b(${ATTRS})(\/>|>[\s\S]*?<\/item>)`, "g");

/** The root model with only the plate's build items (by their place in the build, as the check's layout numbers
 *  them), moved from where the plate lies among the others onto the bed (`origin`, which goes to 0,0); every item when
 *  `keep` is null. Its comments go, as they're skipped when items are numbered. */
export function plateBuild(rootXml: string, keep: Set<number> | null, origin: [number, number]): string {
  const xml = withoutComments(rootXml);
  // Read past CDATA sections and instructions too, which are written out as they are.
  const view = elementsOnly(rootXml);
  const at = view.lastIndexOf("<build");
  if (at < 0) return xml;
  let index = 0;
  const build = replaceElements(xml.slice(at), view.slice(at), ITEM_ELEMENT_RE, ([, attrStr, tail], whole) => {
    if (!attrValue(attrStr, "objectid")) return null;
    if (keep && !keep.has(index++)) return "";
    const rest = whole.slice(whole.length - tail.length);
    const m = parseTransform(attrValue(attrStr, "transform"));
    m[9] -= origin[0];
    m[10] -= origin[1];
    const transform = formatTransform(m);
    const moved =
      attrValue(attrStr, "transform") === null
        ? `${attrStr} transform="${transform}"`
        : withAttr(attrStr, "transform", transform);
    return `<item${moved}${rest}`;
  });
  return xml.slice(0, at) + build;
}

/** Where each build item's origin lies across the bed (its transform's X and Y), in the build's order. */
export function buildOffsets(rootXml: string): [number, number][] {
  const xml = elementsOnly(rootXml);
  const at = xml.lastIndexOf("<build");
  if (at < 0) return [];
  return [...xml.slice(at).matchAll(ITEM_ELEMENT_RE)].flatMap(([, attrStr]): [number, number][] => {
    if (!attrValue(attrStr, "objectid")) return [];
    const m = parseTransform(attrValue(attrStr, "transform"));
    return [[m[9], m[10]]];
  });
}

const textAt = (value: unknown, index: number) => String(asArray(value)[index] ?? firstValue(value) ?? "");

// Choices the shared object table leaves out, by Bambu Studio's key: eufyMake Studio's key and its value for each of
// Bambu Studio's. PrusaSlicer 2.5 has no fuzzy skin on all walls, nor a seam aligned at the back: their nearest, the
// outer walls of holes too and an aligned seam. Its back is PrusaSlicer's rear.
const CHOICES: Record<string, [string, Record<string, string>]> = {
  fuzzy_skin: ["fuzzy_skin", { none: "none", external: "external", all: "all", allwalls: "all" }],
  ironing_type: ["ironing_type", { top: "top", topmost: "topmost", solid: "solid" }],
  seam_position: [
    "seam_position",
    { nearest: "nearest", aligned: "aligned", aligned_back: "aligned", back: "rear", random: "random" },
  ],
};

/** The settings the designer changed from the process preset they started from (`different_settings_to_system`'s
 *  first slot), as PrusaSlicer names them: what the copy keeps over eufyMake Studio's print preset. */
function designerChanges(settings: Settings): Record<string, string> {
  const changed = textAt(settings.different_settings_to_system, 0)
    .split(";")
    .map((key) => key.trim())
    .filter(Boolean);
  const picked: Settings = Object.fromEntries(changed.map((key) => [key, settings[key]]));
  return { ...prusaObjectSettings(picked), ...choiceSettings(picked) };
}

/** What the shared object table leaves out of settings, as PrusaSlicer names them: supports only where painted or
 *  enforced ("normal(manual)"), fuzzy skin, the ironing mode (whether it irons at all is the table's) and the seam. The
 *  project's and an object's own alike. */
function choiceSettings(settings: Settings): Record<string, string> {
  const out: Record<string, string> = {};
  const text = (key: string) =>
    String(firstValue(settings[key]) ?? "")
      .trim()
      .toLowerCase();
  const mode = /\((auto|manual)\)/.exec(text("support_type"))?.[1];
  if (mode) out.support_material_auto = mode === "auto" ? "1" : "0";
  for (const [key, [prusaKey, values]] of Object.entries(CHOICES))
    if (Object.hasOwn(values, text(key))) out[prusaKey] = values[text(key)];
  for (const [key, prusaKey] of [
    ["fuzzy_skin_thickness", "fuzzy_skin_thickness"],
    ["fuzzy_skin_point_distance", "fuzzy_skin_point_dist"],
  ]) {
    const mm = Number(text(key));
    if (text(key) !== "" && mm > 0) out[prusaKey] = String(mm);
  }
  return out;
}

// Of those, the ones PrusaSlicer 2.5 also takes from a part (PrintRegionConfig): supports and the seam are the object's.
const REGION_CHOICES = new Set(["fuzzy_skin", "fuzzy_skin_thickness", "fuzzy_skin_point_dist", "ironing_type"]);
const regionOnly = (settings: Record<string, string>) =>
  Object.fromEntries(Object.entries(settings).filter(([key]) => REGION_CHOICES.has(key)));

/** How many of the items' triangles print in each filament, every instance's counted. */
export function plateTriangles(items: LayoutItem[]): Map<number, number> {
  const totals = new Map<number, number>();
  for (const item of items)
    for (const [filament, count] of item.filamentTriangles) totals.set(filament, (totals.get(filament) ?? 0) + count);
  return totals;
}

/** The filament most of the items' triangles print in, painted ones in the filament they're painted: the one a copy
 *  for a printer of one filament prints everything in. The lowest of those as many; the first for none. */
export function mainFilament(items: LayoutItem[]): number {
  let best: [number, number] | null = null;
  for (const entry of [...plateTriangles(items)].toSorted((a, b) => a[0] - b[0]))
    if (!best || (entry[1] > best[1] && !sameTotal(entry[1], best[1]))) best = entry;
  return best?.[0] ?? 1;
}

// Totals add up shares of triangles (a third each, of one cut in three), which floating point leaves a hair apart.
const sameTotal = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, a, b);

export type PrusaCopy = { zip: JSZip; presets: EufyChoice };

export type PrusaCopyPlate = {
  /** Into the project's plates. */
  index: number;
  /** Where it lies in the project, which the copy's bed starts at. */
  origin: [number, number];
  /** What's on it, by each item's place in the build. */
  items: number[];
  /** The filament it prints in (mainFilament), from 1. */
  filament: number;
};

/**
 * One plate of the checked project at `zip`, as a project of eufyMake Studio's for the printer. The zip is read, and
 * its model changed, along the way: pass one that's the check's own.
 */
export async function writePrusaCopy(
  zip: JSZip,
  {
    printer,
    plate,
    colours = null,
    names = null,
    types = null,
    when = new Date(),
  }: {
    printer: ThreeMfPrinter;
    plate: PrusaCopyPlate;
    /** The filaments' colours as a PrusaSlicer project has them, where the project was one: its Bambu copy takes an
     *  extruder's own colour over its filament's, and loses a clear one's opacity. */
    colours?: string[] | null;
    /** The filaments' preset names as the project has them: the copy for the printer names its own presets, and a
     *  name can say a finish ("Workshop PLA Silk"). */
    names?: string[] | null;
    /** The filaments' types as a PrusaSlicer project has them, each at its own place: what the presets are picked by. */
    types?: string[] | null;
    when?: Date;
  },
): Promise<PrusaCopy> {
  const target = eufyPrinter(printer.id, printer.nozzle);
  if (!target) throw new Error(`eufyMake Studio has no preset for ${printer.id} with a ${printer.nozzle} mm nozzle`);
  // Its model settings as the check read them, comments left out as the slicer's XML reader leaves them
  // (parseModelSettings, parsePlates): a commented-out plate or object isn't counted, nor read over the one it repeats.
  const before = await readBambuPackage(zip);
  // Its parts' model files too, as the check read them: a commented-out object isn't taken over the live one it
  // repeats. The root's are blanked as its build is written.
  for (const [key, rec] of Object.entries(before.filesByKey)) {
    if (!key.endsWith(".model") || rec === before.root) continue;
    const text = await rec.entry.async("string");
    if (text.includes("<!--")) zip.file(rec.relativePath, withoutComments(text));
  }
  const chosen = before.plates[plate.index] ?? null;
  zip.file(
    before.root.relativePath,
    plateBuild(await before.root.entry.async("string"), new Set(plate.items), plate.origin),
  );
  const pkg = await readBambuPackage(zip);
  const settings = pkg.settings;

  const flat = flattenProject({
    parsedModels: await readBambuModels(pkg),
    rootPath: pkg.root.relativePath,
    modelSettings: pkg.modelSettings,
    settings,
    plates: chosen ? [chosen] : [],
    mode: "merge",
    paint: "prusa-uncoloured",
    modelMetadata: PRUSA_3MF_VERSION,
  });

  const slot = Math.max(plate.filament - 1, 0);
  const designerHeight = Number(firstValue(settings.layer_height));
  const presets = chooseEufyPresets(target, {
    type: types?.[slot] || textAt(settings.filament_type, slot),
    name: names?.[slot] || textAt(settings.filament_settings_id, slot),
    colour: colours?.[slot] || textAt(settings.filament_colour, slot) || null,
    layerHeight: Number.isFinite(designerHeight) && designerHeight > 0 ? designerHeight : null,
  });
  // The designer's layer height only where the printer prints it, which its print preset may not.
  const { layer_height: _height, ...changes } = designerChanges(settings);
  const config = { ...eufyConfig(presets), ...changes };
  const [min, max] = [Number(config.min_layer_height), Number(config.max_layer_height)];
  const printable = (height: number) => Number.isFinite(height) && !(height < min - 1e-9) && !(height > max + 1e-9);
  if (printable(designerHeight) && Math.abs(designerHeight - presets.layerHeight) > 1e-6)
    config.layer_height = String(designerHeight);

  const objects = flat.objectMeta.map((obj) => {
    // An object's own layer height too: one the printer can't print gives way to the plate's.
    const { layer_height: height, ...others } = obj.settings;
    return {
      ...obj,
      settings: height === undefined || printable(Number(height)) ? obj.settings : others,
      extruder: 1,
      volumes: obj.volumes.map((vol) => ({ ...vol, extruder: 1 })),
    };
  });
  const { app, version } = eufyApp();
  const out = new JSZip();
  out.file("[Content_Types].xml", contentTypesXml());
  const thumb =
    pkg.filesByKey[`metadata/plate_${plate.index + 1}.png`] ?? pkg.filesByKey["metadata/thumbnail.png"] ?? null;
  if (thumb) out.file("Metadata/thumbnail.png", await thumb.entry.async("uint8array"));
  out.file("_rels/.rels", relsXml(Boolean(thumb)));
  out.file("3D/3dmodel.model", joinModelXml(flat.modelXml()) as string);
  out.file("Metadata/Slic3r_PE.config", prusaConfigText(config, `Thingport for ${app} ${version ?? ""}`.trim(), when));
  out.file(
    "Metadata/Slic3r_PE_model.config",
    slic3rModelConfig(
      objects,
      {},
      (obj) => choiceSettings(obj.settings),
      (vol) => regionOnly(choiceSettings(vol.settings)),
    ),
  );
  return { zip: out, presets };
}
