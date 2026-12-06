// eufyMake Studio 3D's presets for the AnkerMake printers (assets/slicers/eufystudio3d.json, written by
// scripts/printers/eufystudio3d.mjs from its installer) and the whole configuration a project of it carries. It's
// PrusaSlicer's, whose projects hold every setting rather than naming presets to load, so a copy made for it needs
// their values: the printer's, a print preset's and a filament's, as eufyMake Studio saves them.

import fs from "node:fs";
import path from "node:path";

type PrintEntry = {
  name: string;
  layerHeight: number;
  /** Its notes' words: its quality (P_NORMAL) and the filaments it's for (F_PLA__Basic, PETG). */
  notes: string[];
  /** Which printers it goes with, as the project says it. */
  condition: string;
  /** The filament presets that go with it on this printer. */
  filaments: string[];
};

export type EufyPrinter = {
  preset: string;
  /** Its printer_model, M5 or M5C. */
  model: string;
  nozzle: string;
  /** printer's bed_shape and max_print_height. */
  bed: string;
  height: number | null;
  defaultPrint: string | null;
  defaultFilament: string | null;
  prints: PrintEntry[];
};

type FilamentEntry = { type: string; colour: string | null; printersCondition: string; printsCondition: string };
type Configs = { common: Record<string, string>; presets: Record<string, Record<string, string>> };

type PresetData = {
  app: string;
  version: string | null;
  configVersion: string | null;
  printers: EufyPrinter[];
  filaments: Record<string, FilamentEntry>;
  appKeys: Record<string, string>;
  configs: { printer: Configs; print: Configs; filament: Configs };
};

const FILE = path.resolve(__dirname, "../../assets/slicers/eufystudio3d.json");
let data: PresetData | null = null;
const presets = (): PresetData => (data ??= JSON.parse(fs.readFileSync(FILE, "utf8")) as PresetData);

// The printer catalogue's AnkerMake printers, by the printer_model eufyMake Studio's presets name them with. The M5
// with its all-metal hotend has presets too, but the catalogue doesn't list it.
const MODELS: Record<string, string> = { "ankermake-m5": "M5", "ankermake-m5c": "M5C" };

/** The model eufyMake names one of the catalogue's printers by (M5, M5C); null for another printer. */
export function eufyModelOf(printerId: string): string | null {
  return MODELS[printerId] ?? null;
}

const sameNozzle = (a: string, b: string) => Math.abs(Number(a) - Number(b)) < 1e-6;

/** eufyMake Studio's printer preset for one of the catalogue's printers and a nozzle; null where it has none. */
export function eufyPrinter(printerId: string, nozzle: string): EufyPrinter | null {
  const model = MODELS[printerId];
  if (!model) return null;
  return presets().printers.find((p) => p.model === model && sameNozzle(p.nozzle, nozzle)) ?? null;
}

/** The catalogue printer and nozzle a project of eufyMake Studio's is for, by its printer preset; null for another's. */
export function eufyPrinterOf(printerPreset: string): { id: string; nozzle: string } | null {
  const found = presets().printers.find((p) => p.preset === printerPreset);
  const id = found && Object.keys(MODELS).find((key) => MODELS[key] === found.model);
  return found && id ? { id, nozzle: found.nozzle } : null;
}

/** Whether eufyMake Studio has the printer preset, for a printer the catalogue lists or not (the M5's all-metal hotend):
 *  a project on one is its own slicer's, for another printer. */
export function isEufyPrinterPreset(printerPreset: string): boolean {
  return presets().printers.some((p) => p.preset === printerPreset);
}

/** The app and version its projects are saved as. */
export function eufyApp(): { app: string; version: string | null } {
  const { app, version } = presets();
  return { app, version };
}

// A PLA's finish, by the words that name it, and the print presets' word for it. Basic last: a type that says it
// ("AnkerMake PLA+ Basic") is one, whatever its name says.
const FINISHES: [RegExp, string][] = [
  [/silk/, "F_PLA__Silk"],
  [/matte/, "F_PLA__Matte"],
  [/metal/, "F_PLA__Metallic"],
  [/glitter|sparkle|galaxy/, "F_PLA__Glitter"],
  [/basic/, "F_PLA__Basic"],
];
const finishOf = (text: string) => FINISHES.find(([words]) => words.test(text))?.[1] ?? null;
// A name's finish is the first it says: "PLA Matte for silk trim" is matte.
function firstFinishOf(text: string): string | null {
  let first: [number, string] | null = null;
  for (const [words, finish] of FINISHES) {
    const at = text.search(words);
    if (at >= 0 && (!first || at < first[0])) first = [at, finish];
  }
  return first?.[1] ?? null;
}

/** The print presets' filament words for a filament, best first: none for a material the printer has no preset of. */
// The materials a filament's name can say, the first it names taken where its type says none ("Workshop PLA Silk").
// Nylon only as its labels name it (PA, PA6, PA12, PAHT, each carbon-filled or not), not a word such as "Pastel".
const NAMED_MATERIAL =
  /\b(PA(?:\d+|HT)?[\s-]*CF|PLA[\s-]*[CG]F|(?:PETG|PCTG|PET|ABS|ASA)[\s-]*[CG]F|PLA\+?|PETG|PCTG|PET|ABS|ASA|TPU|TPE|PA(?:\d+|HT)?)\b/i;

// Materials besides those, as PrusaSlicer 2.5 and Bambu Studio type filaments, which the printers have no print of.
const OTHER_MATERIAL =
  /\b(?:HIPS|FLEX|NGEN|NYLON|PVA|BVOH|PC|PP|PE|PEI|PEEK|PEKK|POM|PSU|PVDF|PPS|PPA|EVA|PHA|SCAFF)\b/i;

const NEAREST_MATERIAL: Record<string, string> = { PCTG: "PETG", PET: "PETG", ASA: "ABS", TPE: "TPU" };

/** The first material a name says, one the printers have no print of too: "HIPS support for PLA-CF" is a HIPS. */
function namedMaterial(name: string): string {
  const known = NAMED_MATERIAL.exec(name);
  const other = OTHER_MATERIAL.exec(name);
  return (other && (!known || other.index < known.index) ? other[0] : (known?.[1] ?? "")).toUpperCase();
}

/** What a type or name says a filament is, not what it's for: "Workshop spool for PLA-CF parts" says no material. */
const designation = (text: string) => text.toLowerCase().split(/\bfor\b/)[0];

function families(type: string, name: string): string[] {
  // AnkerMake's own filaments name their brand first ("AnkerMake PLA+ Silk").
  const named = namedMaterial(name);
  const typed = type
    .trim()
    .toUpperCase()
    .replace(/^ANKERMAKE\s+/, "");
  // A type that says no more than a plain material takes the filled one of it its name says first ("Generic PLA-GF",
  // "Generic PETG-CF", "Generic PA-CF"), not one it says later: a PLA named "PLA Silk for PLA-CF parts" is a silk one,
  // as with no type. "PETG for PLA-CF parts" is a PETG, and a "PLA+ Matte" named "for PLA-CF parts" a matte PLA, and a
  // PLA named "Workshop spool for PLA-CF parts" a plain one: what it's for isn't what it is. With no material anywhere,
  // a name that says PLA-CF.
  const plain = /^(PLA|PETG|PCTG|PET|ABS|ASA|PA(?:\d+|HT)?)\+?$/.exec(typed)?.[1];
  // A nylon type takes any filled nylon its name says first: a PA named "Generic PA6-CF" is a PA6-CF.
  const filledOf = plain?.startsWith("PA") ? "PA(?:\\d+|HT)?" : plain;
  const filled = namedMaterial(designation(name));
  const material = plain && new RegExp(`^${filledOf}[\\s-]*[CG]F`).test(filled) ? filled : typed || named;
  if (/^PLA[\s-]*CF/.test(material) || (material === "" && /pla[\s-]*cf/.test(name.toLowerCase())))
    return ["F_PLA__CF"];
  // The printers' only nylon is carbon filled (PA-CF, PA6-CF, PAHT-CF): plain PA has no preset.
  if (/^PA[0-9A-Z]*[\s-]*CF\b/.test(material)) return ["F_PA__CF"];
  if (material.startsWith("PA")) return [];
  // Filled with carbon or glass where only PLA and nylon have prints of that (a PLA-CF's taken above): its own, then
  // its plain material's.
  const fibre = /^(PETG|PCTG|PET|ABS|ASA|PLA)[\s-]*[CG]F\b/.exec(material);
  if (fibre) return [fibre[0], ...families(fibre[1], "")];
  // One the printers have no print of, then the nearest they have, whose settings aren't its own (an ASA on ABS's).
  const own = /^(PCTG|PET|ASA|TPE)\b/.exec(material)?.[1];
  if (own) return [own, NEAREST_MATERIAL[own]];
  if (material.startsWith("PETG")) return ["PETG"];
  if (material.startsWith("ABS")) return ["ABS"];
  if (material.startsWith("TPU")) return ["TPU"];
  if (material.startsWith("PLA")) {
    // The type's own finish first, then its name's: a "PLA+ Matte" named "for silk trim" is matte. Each from what it
    // is, not what it's for: "Generic PLA for metal parts" is a plain PLA, as is a type "PLA (for silk trim)".
    const finish = finishOf(designation(type)) ?? firstFinishOf(designation(name));
    return [...new Set([finish ?? "F_PLA__Basic", "F_PLA__Basic"])];
  }
  return [];
}

// Of prints at the same height, the everyday one first.
const QUALITY = ["P_NORMAL", "P_PRECISION", "P_FAST"];
const quality = (print: PrintEntry) => {
  const at = QUALITY.findIndex((q) => print.notes.includes(q));
  return at < 0 ? QUALITY.length : at;
};

/** A colour's red, green, blue and opacity: a clear filament is as far from an opaque one of its colour as its
 *  opacity is from full. */
function rgba(hex: string | null | undefined): [number, number, number, number] | null {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? Number.parseInt(m[2], 16) : 255];
}

export type EufyFilamentWanted = {
  /** The project's filament type ("PLA", "PETG-CF") and preset name, which can say its finish ("PLA Silk"). */
  type: string;
  name: string;
  colour: string | null;
  layerHeight: number | null;
};

export type EufyChoice = {
  printer: string;
  print: string;
  filament: string;
  layerHeight: number;
  /** Not a print for the filament's own material and finish: the nearest the printer has (ABS's for an ASA, the plain
   *  PLA's for a matte one), or its everyday one for a material the project names that it has none near. */
  nearest: boolean;
};

/**
 * The print and filament presets for a project's filament on the printer: a print for that material at the height
 * nearest the project's (the everyday quality where two are as near), else the printer's own default for a material
 * it has none of; and of the filaments that print goes with, the one nearest the project's colour.
 */
export function chooseEufyPresets(printer: EufyPrinter, wanted: EufyFilamentWanted): EufyChoice {
  const wantedFamilies = families(wanted.type, wanted.name);
  let candidates: PrintEntry[] = [];
  let at = 0;
  for (const family of wantedFamilies) {
    candidates = printer.prints.filter((p) => p.notes.includes(family));
    if (candidates.length) break;
    at++;
  }
  // The everyday print only counts for a material the project names: one that names none is the everyday one's anyway.
  const nearest = candidates.length
    ? at > 0
    : Boolean(wanted.type.trim() || NAMED_MATERIAL.test(wanted.name) || OTHER_MATERIAL.test(wanted.name));
  if (!candidates.length) {
    const fallback = printer.prints.find((p) => p.name === printer.defaultPrint);
    candidates = fallback ? [fallback] : printer.prints.filter((p) => p.notes.includes("F_PLA__Basic"));
  }
  if (!candidates.length) candidates = printer.prints;
  const height = wanted.layerHeight;
  // As near within a rounding error: 0.2 and 0.16 are both 0.02 from 0.18, which floating point puts apart. Each
  // print's distance rounded once, to a millionth of a millimetre, so the order is one whatever the list's.
  const off = (p: PrintEntry) => (height === null ? 0 : Math.round(Math.abs(p.layerHeight - height) * 1e6));
  const nearer = (a: PrintEntry, b: PrintEntry) => off(a) - off(b);
  const print = candidates.toSorted(
    (a, b) => nearer(a, b) || quality(a) - quality(b) || a.name.localeCompare(b.name),
  )[0];

  const target = rgba(wanted.colour);
  const { filaments } = presets();
  const distance = (name: string) => {
    const colour = rgba(filaments[name]?.colour);
    if (!target || !colour) return Number.POSITIVE_INFINITY;
    return colour.reduce((sum, c, i) => sum + (c - target[i]) ** 2, 0);
  };
  const filament = print.filaments.toSorted(
    (a, b) =>
      distance(a) - distance(b) ||
      Number(b === printer.defaultFilament) - Number(a === printer.defaultFilament) ||
      a.localeCompare(b),
  )[0];
  return { printer: printer.preset, print: print.name, filament, layerHeight: print.layerHeight, nearest };
}

/** A single text as PrusaSlicer saves it (escape_string_cstyle): its backslashes and line breaks escaped. */
export function prusaText(text: string): string {
  return text.replace(/[\\\r\n]/g, (c) => (c === "\\" ? "\\\\" : c === "\r" ? "\\r" : "\\n"));
}

/** A single text as PrusaSlicer reads it (unescape_string_cstyle): `\n` and `\r` a line break, a backslash before
 *  anything else that thing; null for one ending in a lone backslash, which it won't load. */
export function prusaTextValue(text: string): string | null {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\") out += text[i];
    else if (++i >= text.length) return null;
    else out += text[i] === "n" ? "\n" : text[i] === "r" ? "\r" : text[i];
  }
  return out;
}

/** One item of a text list as PrusaSlicer saves it: quoted where it's empty or has a space, a semicolon, a quote, a
 *  backslash or a line break. */
export function prusaListItem(text: string): string {
  if (text !== "" && !/[\s;"\\]/.test(text)) return text;
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
}

/** Every setting a project of eufyMake Studio's carries for these presets, as it saves them. */
export function eufyConfig(choice: EufyChoice): Record<string, string> {
  const { appKeys, configs, printers, filaments } = presets();
  const layer = (kind: keyof PresetData["configs"], name: string) => {
    const own = configs[kind].presets[name];
    if (!own) throw new Error(`eufyMake Studio has no ${kind} preset "${name}"`);
    return { ...configs[kind].common, ...own };
  };
  const print = printers.find((p) => p.preset === choice.printer)?.prints.find((p) => p.name === choice.print);
  const filament = filaments[choice.filament];
  // A filament the print goes with, as the presets say: another's settings would print it with the wrong material's.
  if (!print || !filament || !print.filaments.includes(choice.filament))
    throw new Error(`eufyMake Studio's ${choice.print} or ${choice.filament} isn't for ${choice.printer}`);
  return {
    ...appKeys,
    ...layer("printer", choice.printer),
    ...layer("print", choice.print),
    ...layer("filament", choice.filament),
    // Single texts, escaped as the slicer saves them so it reads the names back as they are.
    printer_settings_id: prusaText(choice.printer),
    print_settings_id: prusaText(choice.print),
    filament_settings_id: prusaListItem(choice.filament),
    // Which printers the print and filament presets go with, and which prints the filament does, as the presets say.
    compatible_printers_condition_cummulative: [print.condition, filament.printersCondition]
      .map(prusaListItem)
      .join(";"),
    compatible_prints_condition_cummulative: prusaListItem(filament.printsCondition),
  };
}

/** A configuration as Metadata/Slic3r_PE.config holds it: a line naming what wrote it, then each setting, in order. */
export function prusaConfigText(config: Record<string, string>, generatedBy: string, when: Date): string {
  const stamp = when.toISOString().replace(/T(\d\d:\d\d:\d\d).*$/, " at $1 UTC");
  const lines = Object.keys(config)
    .toSorted()
    .map((key) => `; ${key} = ${config[key]}`);
  return `; generated by ${generatedBy} on ${stamp}\n\n${lines.join("\n")}\n`;
}
