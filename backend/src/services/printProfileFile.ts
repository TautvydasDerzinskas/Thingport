// What a print profile's own 3MF says about it: the printer and settings it was made for, its plates, and -- when the
// designer uploaded it sliced -- each plate's time and filament. Bambu Studio and the slicers built on it (OrcaSlicer,
// Creality Print, Elegoo Slicer, Anycubic Slicer Next, Snapmaker Orca, QIDI Studio, Flash Studio) all write the same
// Metadata files. A PrusaSlicer project (eufyMake Studio's too) has its settings and beds, never a slice, and a Cura
// project its settings (printProfileCura.ts).

import { parsePrusaConfig } from "../adapter/readers/prusaProject";
import { decodeHtmlEntities } from "../utils/htmlEntities";
import { readCuraProject } from "./printProfileCura";
import { listZipEntries, readZipEntry } from "../utils/zipReader";
import { hexColor, percentText, rounded, settingCount, text, type ProfileFilament } from "./printProfileFacts";

const SETTINGS_LIMIT = 8 * 1024 * 1024;
const CONFIG_LIMIT = 16 * 1024 * 1024;
const PRUSA_CONFIG = "Metadata/Slic3r_PE.config";
// One entry per bed since PrusaSlicer 2.9, which allows 9; one with no bed number before that.
const PRUSA_BEDS = "Metadata/Prusa_Slicer_wipe_tower_information.xml";
const MAX_PRUSA_BEDS = 100;

export type ProfileFilePlate = {
  index: number;
  name: string | null;
  /** How many objects are on it. */
  objects: number | null;
  /** The project holds its picture (Metadata/plate_N.png). */
  thumb: boolean;
  seconds: number | null;
  grams: number | null;
  filaments: ProfileFilament[];
  /** False when the slice listed a filament without a usable weight, so the list can't stand for the plate. */
  filamentsComplete?: boolean;
};

export type ProfileFileFacts = {
  printer: string | null;
  nozzleMm: number | null;
  layerMm: number | null;
  infill: string | null;
  walls: number | null;
  supports: boolean | null;
  plates: ProfileFilePlate[];
};

/** Whether a file is a project this reads: any 3MF, a sliced one too. */
export function isProfileProject(filename: string): boolean {
  return filename.toLowerCase().endsWith(".3mf");
}

/** Whether a plate's file is read for these facts: a print profile's, and any other 3MF, which a slicer may have saved
 *  its printer, settings and slice in. */
export function readsProfileFacts(plate: { sourceInstanceId: string | null; filename: string }): boolean {
  return Boolean(plate.sourceInstanceId) || isProfileProject(plate.filename);
}

/** Whether a project names the print it was set up for: its printer or settings, or a slice. A 3MF that only holds
 *  meshes, as CAD programs write them, names none of it. */
export function hasSlicerFacts(facts: ProfileFileFacts | null | undefined): boolean {
  if (!facts) return false;
  const { printer, nozzleMm, layerMm, infill, walls, supports, plates } = facts;
  if ([printer, nozzleMm, layerMm, infill, walls, supports].some((value) => value != null)) return true;
  return plates.some((plate) => plate.seconds != null || plate.grams != null || plate.filaments.length > 0);
}

/** The zip entry holding a plate's picture. */
export function plateThumbEntry(index: number): string {
  return `Metadata/plate_${index}.png`;
}

// A start tag longer than this is no config's, and isn't read: its attributes would cost more to match than it's worth.
const MAX_TAG = 8192;

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (tag.length > MAX_TAG) return out;
  for (const [, name, value] of tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[name] = decodeHtmlEntities(value);
  return out;
}

// The configs are scanned with indexOf rather than regular expressions, in one pass each: a file is the provider's, and
// a run of unclosed tags would make a pattern rescan the rest of it for every one, on the request's thread.

/** Where the next `<tag` that is that tag (not one whose name only starts with it) begins, from `from`; -1 for none. */
function tagStart(xml: string, tag: string, from: number): number {
  const open = `<${tag}`;
  for (let at = xml.indexOf(open, from); at >= 0; at = xml.indexOf(open, at + open.length)) {
    const next = xml.charAt(at + open.length);
    if (!next || /[\s/>]/.test(next)) return at;
  }
  return -1;
}

/** Each `<tag ...>` start tag. An unclosed one ends the scan. */
function startTags(xml: string, tag: string): string[] {
  const out: string[] = [];
  for (let at = tagStart(xml, tag, 0); at >= 0;) {
    const end = xml.indexOf(">", at);
    if (end < 0) break;
    out.push(xml.slice(at, end + 1));
    at = tagStart(xml, tag, end + 1);
  }
  return out;
}

/** What's inside each `<tag>…</tag>`. An unclosed one ends the scan. */
function blocksOf(xml: string, tag: string): string[] {
  const out: string[] = [];
  const close = `</${tag}>`;
  for (let at = tagStart(xml, tag, 0); at >= 0;) {
    const openEnd = xml.indexOf(">", at);
    if (openEnd < 0) break;
    if (xml.charAt(openEnd - 1) === "/") {
      out.push("");
      at = tagStart(xml, tag, openEnd + 1);
      continue;
    }
    const end = xml.indexOf(close, openEnd + 1);
    if (end < 0) break;
    out.push(xml.slice(openEnd + 1, end));
    at = tagStart(xml, tag, end + close.length);
  }
  return out;
}

/** The `<metadata key value>` pairs in a piece of a config, first one winning. */
function metadataOf(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const tag of startTags(xml, "metadata")) {
    const { key, value } = attributes(tag);
    if (key && value !== undefined && !out.has(key)) out.set(key, value);
  }
  return out;
}

function plateIndex(value: string | undefined): number | null {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

/** "Bambu Lab A1 mini 0.4 nozzle", or PrusaSlicer's "Original Prusa MK4S HF0.4 nozzle", as just the printer. */
function printerOfPreset(preset: unknown): string | null {
  const name = text(preset);
  return name ? name.replace(/\s+(?:HF)?\d+(?:\.\d+)?\s*(?:mm\s*)?nozzle$/i, "").trim() || null : null;
}

type Settings = Omit<ProfileFileFacts, "plates">;

function readSettings(json: string): Settings | null {
  let config: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    config = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const supports = text(first(config.enable_support));
  const walls = settingCount(first(config.wall_loops));
  return {
    printer: text(config.printer_model) ?? printerOfPreset(config.printer_settings_id),
    nozzleMm: rounded(first(config.nozzle_diameter), 2),
    layerMm: rounded(first(config.layer_height), 3),
    infill: percentText(first(config.sparse_infill_density)),
    walls,
    supports: supports === null ? null : supports === "1" || supports.toLowerCase() === "true",
  };
}

/** PrusaSlicer's settings, by its own names. Its printer_model is a short id ("MK4S"), so its printer preset's name
 *  comes first. */
function readPrusaSettings(config: Record<string, string>): Settings {
  const supports = config.support_material?.trim();
  return {
    printer: printerOfPreset(config.printer_settings_id) ?? text(config.printer_model),
    // One per extruder: "0.4,0.4".
    nozzleMm: rounded(config.nozzle_diameter?.split(/[,;]/)[0], 2),
    layerMm: rounded(config.layer_height, 3),
    infill: percentText(config.fill_density),
    walls: settingCount(config.perimeters),
    supports: supports ? supports === "1" : null,
  };
}

/** A PrusaSlicer project's beds, as plates with nothing but their numbers: it keeps no name, picture or slice of
 *  each. */
function prusaPlates(bedsXml: string | null): ProfileFilePlate[] {
  const beds = bedsXml ? startTags(bedsXml, "wipe_tower_information").length : 0;
  return Array.from({ length: Math.min(Math.max(beds, 1), MAX_PRUSA_BEDS) }, (_, at) => ({
    index: at + 1,
    name: null,
    objects: null,
    thumb: false,
    seconds: null,
    grams: null,
    filaments: [],
  }));
}

type PlateLayout = { index: number; name: string | null; objects: number };

function readLayout(xml: string): PlateLayout[] {
  const plates: PlateLayout[] = [];
  for (const block of blocksOf(xml, "plate")) {
    const meta = metadataOf(block);
    const index = plateIndex(meta.get("plater_id") ?? meta.get("plate_id"));
    if (index === null) continue;
    plates.push({
      index,
      name: text(meta.get("plater_name")),
      objects: startTags(block, "model_instance").length,
    });
  }
  return plates;
}

type PlateSlice = {
  index: number;
  seconds: number | null;
  grams: number | null;
  filaments: ProfileFilament[];
  filamentsComplete: boolean;
};

const amountOf = (value: string | undefined) => (value?.trim() ? Number(value) : NaN);

function readSlices(xml: string): PlateSlice[] {
  const plates: PlateSlice[] = [];
  for (const block of blocksOf(xml, "plate")) {
    const meta = metadataOf(block);
    const index = plateIndex(meta.get("index"));
    if (index === null) continue;
    // A filament the slice used none of ("0.00" grams and no length past that, or no grams and "0.00" metres) is left
    // out. One it can't say the weight of -- none it could read, or none for a length it did use, as a filament
    // profile without a density gives -- makes the list incomplete, so the provider's stands instead.
    let filamentsComplete = true;
    const filaments = startTags(block, "filament").flatMap((tag) => {
      const attrs = attributes(tag);
      const used = amountOf(attrs.used_g);
      if (used > 0) return [{ type: text(attrs.type), color: hexColor(attrs.color), grams: rounded(used, 2) }];
      const metres = amountOf(attrs.used_m);
      const unused = used === 0 ? !(metres > 0) : Number.isNaN(used) && metres === 0;
      if (!unused) filamentsComplete = false;
      return [];
    });
    plates.push({
      index,
      seconds: rounded(meta.get("prediction")),
      grams: rounded(meta.get("weight"), 2),
      filaments,
      filamentsComplete,
    });
  }
  return plates;
}

/** A failure of the disk rather than of the file -- an errno code, "EACCES" or "EIO" -- worth trying again later, so it's
 *  thrown rather than read as a file that says nothing. A zip that isn't one has no code, and corrupt compressed data
 *  zlib's own ("Z_DATA_ERROR"): both the file's fault, which no retry mends. */
function isIoError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^E[A-Z]+$/.test(code);
}

async function readText(filePath: string, entry: string, limit: number): Promise<string | null> {
  const buf = await readZipEntry(filePath, entry, limit).catch((err: unknown) => {
    if (isIoError(err)) throw err;
    return null;
  });
  return buf ? buf.toString("utf-8") : null;
}

/** What a profile's 3MF says, or null for a file that isn't one. Throws when the disk fails it, so the read can be
 *  tried again. Reads only its small config files, never the meshes, so it's quick however big the model is. */
export async function readProfileFile(filePath: string): Promise<ProfileFileFacts | null> {
  let entries: string[];
  try {
    entries = (await listZipEntries(filePath)).filter((entry) => !entry.isDirectory).map((entry) => entry.name);
  } catch (err) {
    if (isIoError(err)) throw err;
    return null;
  }
  const has = new Set(entries);
  if (has.has(PRUSA_CONFIG) && !has.has("Metadata/project_settings.config")) {
    const [config, beds] = await Promise.all([
      readText(filePath, PRUSA_CONFIG, SETTINGS_LIMIT),
      has.has(PRUSA_BEDS) ? readText(filePath, PRUSA_BEDS, CONFIG_LIMIT) : null,
    ]);
    return { ...readPrusaSettings(parsePrusaConfig(config)), plates: prusaPlates(beds) };
  }
  if (!has.has("Metadata/project_settings.config")) {
    const cura = await readCuraProject(has, (entry, limit) => readText(filePath, entry, limit));
    if (cura) return cura;
  }
  const [settingsJson, layoutXml, sliceXml] = await Promise.all([
    has.has("Metadata/project_settings.config")
      ? readText(filePath, "Metadata/project_settings.config", SETTINGS_LIMIT)
      : null,
    has.has("Metadata/model_settings.config")
      ? readText(filePath, "Metadata/model_settings.config", CONFIG_LIMIT)
      : null,
    has.has("Metadata/slice_info.config") ? readText(filePath, "Metadata/slice_info.config", CONFIG_LIMIT) : null,
  ]);
  const settings = (settingsJson && readSettings(settingsJson)) || {
    printer: null,
    nozzleMm: null,
    layerMm: null,
    infill: null,
    walls: null,
    supports: null,
  };
  const layout = layoutXml ? readLayout(layoutXml) : [];
  const slices = sliceXml ? readSlices(sliceXml) : [];
  const thumbs = new Set(
    entries.flatMap((entry) => {
      const match = entry.match(/^Metadata\/plate_(\d+)\.png$/);
      return match ? [Number(match[1])] : [];
    }),
  );

  // The project's own plates; a project without them (or one that's only sliced) by what else names plates.
  const indexes = layout.length
    ? layout.map((plate) => plate.index)
    : slices.length
      ? slices.map((plate) => plate.index)
      : [...thumbs];
  const plates = [...new Set(indexes)]
    .toSorted((a, b) => a - b)
    .map((index): ProfileFilePlate => {
      const shape = layout.find((plate) => plate.index === index);
      const slice = slices.find((plate) => plate.index === index);
      return {
        index,
        name: shape?.name ?? null,
        objects: shape ? shape.objects : null,
        thumb: thumbs.has(index),
        seconds: slice?.seconds ?? null,
        grams: slice?.grams ?? null,
        filaments: slice?.filaments ?? [],
        ...(slice && !slice.filamentsComplete && { filamentsComplete: false }),
      };
    });

  return { ...settings, plates };
}

/** The filaments of the whole project, from its plates' slices: the same filament on several plates once, its grams
 *  added up. */
export function projectFilaments(plates: { filaments: ProfileFilament[] }[]): ProfileFilament[] {
  const byKey = new Map<string, ProfileFilament>();
  for (const filament of plates.flatMap((plate) => plate.filaments)) {
    const key = `${filament.type ?? ""}|${filament.color ?? ""}`;
    const seen = byKey.get(key);
    if (seen) seen.grams = rounded((seen.grams ?? 0) + (filament.grams ?? 0), 2);
    else byKey.set(key, { ...filament });
  }
  return [...byKey.values()];
}
