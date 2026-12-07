// The printers of an OrcaSlicer-format profile tree (OrcaSlicer, Bambu Studio and the slicers built on them):
// resources/profiles/<Vendor>.json lists the vendor's printer models; <Vendor>/machine and <Vendor>/process hold the
// presets, each `inherits`-ing keys from a parent in the same vendor. Each printer model comes out with its nozzle
// variants (instantiated machine presets) and the process presets each variant can use.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Condition, holdsNil, optionValue, slicerPoints, slicerStrings } from "./condition.mjs";
import { bedGeometry, nozzleName, parsePoints } from "./geometry.mjs";
import { ORCA_EXTRUDER_KEYS, SLICER_TABLES } from "./optionTypes.mjs";

// Template printers, not real ones.
const SKIP_VENDORS = new Set(["Custom", "OrcaArena"]);

const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
const first = (v) => (Array.isArray(v) ? v[0] : v);
const toNumber = (v) => {
  const n = Number(first(v));
  return v == null || first(v) === "" || !Number.isFinite(n) ? null : n;
};
/** The printers a list of lists names: the text the slicer makes of it read as its list of text, undefined where it
 *  refuses that (`"A"#"B"`). */
const nestedPrinters = (list) => slicerStrings(jsonListText(list, ";", true));
/** The printers a preset names (compatible_printers, a list of text): a JSON list's items, a list of lists' as the
 *  slicer reads them (none where it refuses them, which refusedFit marks), or its text as the slicer reads a list of
 *  text (`""` none, so its condition runs; `A;B` two), or as one name where it can't read it. */
const printersOf = (v) => {
  if (v == null) return [];
  if (Array.isArray(v)) return v.some(Array.isArray) ? (nestedPrinters(v) ?? []) : v.map(String);
  return slicerStrings(String(v)) ?? [String(v)];
};
const asList = (v) => {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.includes(";")) return v.split(";").filter(Boolean);
  return [v];
};
// The text a JSON list's items are set apart by, where it isn't a comma, by the option's type (load_from_json).
const SEPARATORS = { coStrings: ";", coPointsGroups: "#" };
/** A JSON list as the slicer makes text of it before it reads it (load_from_json's parse_str_arr): its items set apart
 *  by `separator`, a list among them by "#" and its own items so; a list of strings' items quoted, with escapes. */
function jsonListText(list, separator, quoted) {
  return list
    .map((item, i) => {
      const text = Array.isArray(item)
        ? jsonListText(item, separator, quoted)
        : quoted
          ? `"${String(item).replace(/[\\"\r\n]/g, (c) => ({ "\r": "\\r", "\n": "\\n" })[c] ?? `\\${c}`)}"`
          : String(item);
      return i ? `${Array.isArray(item) ? "#" : separator}${text}` : text;
    })
    .join("");
}
/** The points a printer preset gives (printable_area, bed_exclude_area) as its conditions read them (slicerPoints),
 *  from the text the slicer makes of a JSON list: none where it gives none, or where `read`, the setting it was read
 *  as, is none, refused (an OrcaSlicer exclusion's `|`) or passed over. */
const givenPoints = (v, read) =>
  v == null || read === undefined ? [] : slicerPoints(Array.isArray(v) ? jsonListText(v, ",", false) : String(v));
/** A machine setting as a condition reads it, by the type the slicer reads its option as (optionValue), from the text
 *  the slicer makes of a JSON list; a flat list of strings is its strings. Undefined where a condition gets nothing it
 *  can read: a key the slicer doesn't declare, which it passes over (handle_legacy), and one a printer preset doesn't
 *  hold (a process's layer height), which it removes from one (remove_invalid_keys), among them. */
const settingValue = (slicer, key, v) => {
  const type = slicer.types.get(key);
  if (!type || !slicer.printerKeys.has(key)) return undefined;
  const nested = Array.isArray(v) && v.some(Array.isArray);
  if (type === "coStrings" && Array.isArray(v) && !nested) return v.map(String);
  const text = Array.isArray(v) ? jsonListText(v, SEPARATORS[type] ?? ",", type === "coStrings") : String(v);
  return optionValue(type, key, text, "orca", slicer.enums[key], { emptyIsZero: slicer.emptyIsZero });
};

// The slicers whose placeholder parser is Bambu Studio's (PlaceholderParser.cpp): it refuses an index on a single value
// (vector_variable_reference) and works out both choices of a ternary as it parses them. OrcaSlicer's, which the other
// forks have, reads past such an index and skips the choice not taken.
const BAMBU_PARSER = new Set(["bambustudio", "crealityprintlink", "qidistudio"]);

// The slicers that neither pad a printer preset's lists (extend_default_config_length) nor size them to its nozzles
// (set_num_extruders) as they load their vendors' presets, calling Preset::normalize alone: they keep them as written.
const KEEPS_LISTS = new Set(["bambustudio", "qidistudio"]);

// The slicers whose ConfigOptionFloats::deserialize reads an empty text as a single 0 (OrcaSlicer's): the others'
// (Bambu Studio's, QIDI Studio's, Creality Print's, Anycubic's) leave the list empty.
const EMPTY_IS_ZERO = new Set(["orcaslicer", "elegooslicer", "orca-flashforge", "snapmaker-orca"]);

// The slicers whose set_num_extruders first makes one extruder variant list per nozzle and rebuilds the variants from it
// (extend_extruder_variant): the other forks size each list alone.
const EXTENDS_VARIANTS = new Set(["orcaslicer", "elegooslicer", "orca-flashforge"]);

// The slicers whose Preset::normalize sizes a printer's lists with single-extruder multi-material on too, and whose
// get_parameter_size gives the layer height limits a row per nozzle variant and the variants one where there are none.
const NOZZLE_ROWS = new Set(["crealityprintlink"]);

const slicers = new Map();
/** How a slicer of OrcaSlicer's format reads a preset, by its source id (OrcaSlicer's, its tables and its loading alike,
 *  for one option-types.mjs hasn't read): the type it reads each option as, the number each name of its lists of enums stands for, its rules for a
 *  condition (those types, the count of extruders as a whole number, and its parser's), and its own defaults for a printer preset as
 *  a condition reads them, each it can't read left out and an empty list (which a preset file can't write) empty.
 *  Never changed. */
function slicerOf(id) {
  if (slicers.has(id)) return slicers.get(id);
  const own = SLICER_TABLES[id]?.enumValues ? id : "orcaslicer";
  const tables = SLICER_TABLES[own];
  const slicer = {
    types: tables.options,
    enums: tables.enumValues,
    rules: { types: new Map([...tables.options, ["num_extruders", "coInt"]]), bambu: BAMBU_PARSER.has(own) },
    printerKeys: new Set(Object.keys(tables.printerDefaults)),
    nullable: new Set(tables.nullableKeys),
    dropped: new Set(tables.droppedKeys),
    readsIncludes: READS_INCLUDES.has(own),
    keepsLists: KEEPS_LISTS.has(own),
    emptyIsZero: EMPTY_IS_ZERO.has(own),
    extendsVariants: EXTENDS_VARIANTS.has(own),
    padsEachPreset: PADS_EACH_PRESET.has(own),
    // The options it sizes to a printer's nozzles (its extruder option keys), and to its extruder variants or twice
    // them, where it has any.
    extruderKeys: tables.extruderKeys ?? ORCA_EXTRUDER_KEYS,
    variantKeys: new Set(tables.variantKeys),
    variantPairKeys: tables.variantPairKeys ?? [],
    nozzleRows: NOZZLE_ROWS.has(own),
  };
  slicer.defaults = Object.fromEntries(
    Object.entries(tables.printerDefaults)
      .map(([key, v]) => [key, Array.isArray(v) && !v.length ? [] : settingValue(slicer, key, v)])
      .filter(([, v]) => v !== undefined),
  );
  slicers.set(id, slicer);
  return slicer;
}

/** A condition's text as the slicer reads the setting before it parses it: text with its escapes
 *  (unescape_string_cstyle), a JSON list's whole text (jsonListText). One ending in a lone backslash, which it won't
 *  load, throws. */
function conditionText(src) {
  const raw = Array.isArray(src) ? jsonListText(src, ",", false) : String(src);
  const text = optionValue("coString", "compatible_printers_condition", raw, "orca");
  if (text === undefined) throw new Error("it ends in a lone backslash");
  return text;
}

/** A preset's condition as the slicer reads it, null where its text is empty (an empty JSON list's), which restricts
 *  nothing (is_compatible_with_printer); one it can't read throws. */
function conditionOf(src) {
  const text = conditionText(src);
  return text === "" ? null : new Condition(text);
}

// The list types with a value that may be nil, which one holding no other reads as (is_nil).
const NIL_LISTS = new Set(["coFloats", "coPercents", "coFloatsOrPercents", "coInts", "coEnums", "coBools"]);

/** A list cut or grown to `n` items as the slicer resizes one (ConfigOptionVector::resize): grown with its first item,
 *  or with `fill` where it has none, its default's first. */
const resized = (list, n, fill) =>
  n <= list.length ? list.slice(0, n) : [...list, ...Array(n - list.length).fill(list.length ? list[0] : fill)];

const variantCount = (settings) => settings.printer_extruder_variant?.length ?? settings.nozzle_diameter.length;

/** A machine's settings padded as the slicer pads each preset it loads (extend_default_config_length): one item per
 *  extruder variant (printer_extruder_variant), two for a machine limit, a list holding nothing but nil taking the first
 *  of `defaults`' (its parent's, or the slicer's defaults); a list of text or points it can't grow from nothing stays
 *  empty. The keys are the slicer's own (slicerOf). */
function padLists(settings, defaults, slicer) {
  padKeys(settings, slicer.variantKeys, variantCount(settings), defaults, slicer.types);
  padKeys(settings, slicer.variantPairKeys, variantCount(settings) * 2, defaults, slicer.types);
}

function padKeys(settings, keys, n, defaults, types) {
  for (const key of keys) {
    const list = settings[key];
    if (!Array.isArray(list)) continue;
    const nil = NIL_LISTS.has(types.get(key)) && list.every((v) => v === null);
    if (nil) settings[key] = resized([], n, defaults[key]?.[0]);
    else if (list.length) settings[key] = resized(list, n);
  }
}

/** The length the slicer sizes one of its extruder options to (get_parameter_size): the printer's extruder variants for
 *  one it sizes to them, else its nozzles. Creality Print's (NOZZLE_ROWS) gives a layer height limit one item per
 *  extruder variant where the printer gives as many nozzle variants, and a variant option one item where it gives no
 *  variants. */
function parameterSize(settings, slicer, key) {
  if (!slicer.nozzleRows) return slicer.variantKeys.has(key) ? variantCount(settings) : settings.nozzle_diameter.length;
  const rows = Array.isArray(settings.printer_extruder_variant) ? settings.printer_extruder_variant.length : 0;
  const nozzleVariants = settings.printer_nozzle_variant;
  if (
    (key === "min_layer_height" || key === "max_layer_height") &&
    Array.isArray(nozzleVariants) &&
    nozzleVariants.length &&
    nozzleVariants.length === rows
  )
    return rows;
  return slicer.variantKeys.has(key) ? rows || 1 : settings.nozzle_diameter.length;
}

/**
 * A machine's per-extruder lists sized as the slicer sizes them when it loads the machine (Preset::normalize,
 * set_num_extruders), without single-extruder multi-material, or with it too in Creality Print (NOZZLE_ROWS): where it
 * extends the variants (EXTENDS_VARIANTS), one extruder variant list per nozzle, the variants rebuilt from it and the
 * machine limits two per rebuilt variant; then each of its own extruder options as long as parameterSize says, an empty
 * one grown from the slicer's defaults (slicerOf). A list sized to the variants that isn't an extruder option
 * (hotend_cooling_rate) keeps its length, as the slicer resizes neither. Only the slicers that pad each preset
 * (PADS_EACH_PRESET) have padded them first (padLists): no other has extend_default_config_length. A slicer that keeps
 * them as written (KEEPS_LISTS) sizes none either, as its vendor loader calls Preset::normalize alone
 * (load_vendor_configs_from_json).
 */
function sizeLists(settings, slicer) {
  if (slicer.keepsLists || (!slicer.nozzleRows && settings.single_extruder_multi_material !== false)) return;
  const { defaults, types } = slicer;
  const variants = () => variantCount(settings);
  const nozzles = settings.nozzle_diameter.length;
  const list = settings.extruder_variant_list;
  // An empty variant list has no first item to grow from (the slicer's resize reads one that isn't there): the variants
  // stay as they are, and the other lists are sized all the same.
  if (slicer.extendsVariants && list?.length) {
    settings.extruder_variant_list = resized(list, nozzles);
    // Each extruder's variants, split at commas, run together, with the extruder each is one of.
    const split = settings.extruder_variant_list.map((v) => String(v).split(/,+/));
    settings.printer_extruder_variant = split.flat();
    settings.printer_extruder_id = split.flatMap((each, i) => each.map(() => i + 1));
    padKeys(settings, slicer.variantPairKeys, variants() * 2, defaults, types);
  }
  for (const key of slicer.extruderKeys) {
    if (key === "default_filament_profile" || !Array.isArray(settings[key])) continue;
    settings[key] = resized(settings[key], parameterSize(settings, slicer, key), defaults[key]?.[0]);
  }
}

function* jsonFiles(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsonFiles(full);
    else if (entry.name.endsWith(".json")) yield full;
  }
}

/** Bambu Studio's and QIDI Studio's device files (resources/printers): model codes, limits and the like by model id. */
export function readDevices(dir) {
  const out = {};
  if (!dir || !existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || name.includes("blacklist") || name.includes("filament")) continue;
    let json;
    try {
      json = readJson(path.join(dir, name));
    } catch {
      continue;
    }
    const v = json["00.00.00.00"] ?? json;
    const print = v.print ?? {};
    const info = {
      modelId: v.model_id,
      printerType: v.printer_type,
      displayName: v.display_name,
      snPrefix: v.sn_prefix,
      subseries: v.subseries,
      arch: v.printer_arch,
      series: v.printer_series,
      enclosed: v.printer_is_enclosed,
      amsType: v.use_ams_type,
      nozzleTempMax: print.nozzle_temp_range?.[1],
      bedTempMax: print.bed_temp_range?.[1],
      chamberTempMax: print.support_chamber_temp_edit ? print.support_chamber_temp_edit_range?.[1] : undefined,
      nozzleCount: print.default_nozzle_count,
    };
    out[v.model_id ?? name.slice(0, -5)] = Object.fromEntries(
      Object.entries(info).filter(([, x]) => x != null && x !== "" && !(Array.isArray(x) && !x.length)),
    );
  }
  return out;
}

// The vendor whose filaments OrcaSlicer 2.3+ and its forks install for every printer, and whose bases other vendors'
// filaments may inherit from.
const LIBRARY = "OrcaFilamentLibrary";

// What the slicer reads of a preset file as facts about it rather than its settings (load_from_json).
const FACTS = new Set([
  "version",
  "is_custom_defined",
  "name",
  "url",
  "type",
  "setting_id",
  "filament_id",
  "from",
  "description",
  "instantiation",
  "inherits",
  "includes",
  "renamed_from",
]);

/** Whether the slicer reads a JSON list (parse_str_arr): its items all of one JSON type, each text or such a list. */
const readableList = (list) =>
  new Set(list.map((v) => (Array.isArray(v) ? "array" : typeof v))).size <= 1 &&
  list.every((v) => (Array.isArray(v) ? readableList(v) : typeof v === "string"));

/** Whether the slicer passes over a preset file's setting before it reads the value (handle_legacy): one it doesn't
 *  declare, or one it drops all the same (tree_support_with_infill). */
const passedOver = (slicer, key) => !slicer.types.has(key) || slicer.dropped.has(key);

/** Whether a preset file's setting stops the slicer reading the file: a list it refuses (readableList) of one it reads,
 *  load_from_json breaking there. */
const stopsAt = (slicer, key, v) =>
  !FACTS.has(key.toLowerCase()) && !passedOver(slicer, key) && Array.isArray(v) && !readableList(v);

/** The keys of a preset file the slicer reads: in its JSON object's order, by key (nlohmann::json holds one in a
 *  std::map), as far as the first that stops it (stopsAt), that one among them, its facts too, which load_from_json
 *  reads in the same pass (loadedPreset). presetProblems says where it stopped. */
const readKeys = (own, slicer) => {
  const keys = Object.keys(own);
  const stop = keys.filter((k) => stopsAt(slicer, k, own[k])).toSorted()[0];
  return new Set(stop === undefined ? keys : keys.filter((k) => k <= stop));
};

/** A preset file as the slicer loads it: what it reads of it (readKeys). One whose `inherits` comes after where it
 *  stops has no parent; whose `instantiation` and `name` do, it keeps as a base (instantiated). Its type stays, which
 *  the reader files it by and the slicer takes from its vendor's index instead. */
const loadedPreset = (json, slicer) => {
  const read = readKeys(json, slicer);
  return Object.fromEntries(Object.entries(json).filter(([k]) => read.has(k) || k === "type"));
};

/** A preset's settings as the slicer loads them: those it reads (readKeys) from text or a list it reads alone, anything
 *  else (null, a number, true, a list of mixed items) passed over as an invalid JSON type, so the inherited one, or
 *  its default, stays, as for one it drops (passedOver). Its facts as given. */
const given = (own, slicer) => {
  const read = readKeys(own, slicer);
  return Object.fromEntries(
    Object.entries(own).filter(
      ([k, v]) =>
        read.has(k) &&
        (FACTS.has(k.toLowerCase()) ||
          (!slicer.dropped.has(k) && (typeof v === "string" || (Array.isArray(v) && readableList(v))))),
    ),
  );
};

// Which of the settings giving the printers a preset goes with it, or one it inherits, gives in a list the slicer refuses
// (readableList), its printers in a list of lists whose text it refuses too: each until a preset inheriting it gives
// that one as the slicer reads it, an empty list too. One past where the slicer stops reading the file (readKeys)
// neither.
const REFUSED_FIT = Symbol("refused fit");
const refusedFit = (own, inherited, slicer) => {
  const refused = new Set(inherited);
  const read = readKeys(own, slicer);
  for (const key of ["compatible_printers", "compatible_printers_condition"]) {
    const v = read.has(key) ? own[key] : undefined;
    const unread =
      key === "compatible_printers" && Array.isArray(v) && v.some(Array.isArray) && nestedPrinters(v) === undefined;
    if (Array.isArray(v) && (!readableList(v) || unread)) refused.add(key);
    else if (typeof v === "string" || Array.isArray(v)) refused.delete(key);
  }
  return refused;
};
/** Whether which printers a preset goes with is unread: given in a list the slicer refuses (REFUSED_FIT) with none
 *  inherited in its place, which its condition doesn't stand in for, as the slicer reads no further than that list; or
 *  its condition so, with neither a list nor a condition left. */
const fitUnread = (r, printers, condition) =>
  !printers.length &&
  (r[REFUSED_FIT]?.has("compatible_printers") || (!condition && r[REFUSED_FIT]?.has("compatible_printers_condition")));

/** Whether the slicer lists a preset rather than keeping it as a base to inherit from, as it compares its
 *  instantiation: anything but "false" ("False" too, with an error logged); none only where its name doesn't say G-code
 *  (an included template) and it read one (loadedPreset). One whose name it doesn't read but whose instantiation it
 *  does it would list nameless, which no copy can name: not listed either. */
const instantiated = (own) => {
  const value = String(own.instantiation ?? "");
  const name = String(own.name ?? "");
  return Boolean(name) && (value ? value !== "false" : !name.includes("gcode"));
};

/** Whether a preset's JSON value holds a nil the slicer refuses, its option not one that may be nil: in the text the
 *  slicer makes of it (jsonListText), which its option's deserialize reads ("0.6#nil" is no nil). */
const refusedNil = (slicer, key, v) => {
  const type = slicer.types.get(key);
  if (slicer.nullable.has(key) || !(typeof v === "string" || Array.isArray(v))) return false;
  return holdsNil(type, Array.isArray(v) ? jsonListText(v, SEPARATORS[type] ?? ",", type === "coStrings") : v);
};

/** `settings` with each of `raw`'s set over it as the slicer's condition reads it (settingValue), one it can't read
 *  taking away the one under it. */
function setOver(settings, raw, slicer) {
  for (const [key, v] of Object.entries(raw)) {
    const value = settingValue(slicer, key, v);
    if (value === undefined) delete settings[key];
    else settings[key] = value;
  }
  return settings;
}

// The slicers that pad each machine preset as they load it, before one inheriting it takes its settings
// (resolve_vendor_preset, parse_subfile, extend_default_config_length): the others pad none, and size the printer's
// lists alone (sizeLists).
const PADS_EACH_PRESET = new Set(["orcaslicer", "elegooslicer", "orca-flashforge"]);

// The slicers that layer the presets a preset `includes` over its parent (resolve_vendor_preset): OrcaSlicer alone,
// the others passing the key over. The reader doesn't, and says so where one does, rather than read it otherwise.
const READS_INCLUDES = new Set(["orcaslicer"]);

/** What a preset file holds that the reader doesn't read as the slicer does, said rather than read otherwise: presets
 *  it includes, where the slicer layers them; a setting given as a JSON list the slicer refuses, which it stops reading
 *  the file at, and a nil in a list of an option that may not be nil, which fails the whole file (the reader passes
 *  over that setting alone). */
function presetProblems(file, json, slicer) {
  const problems = [];
  if (slicer.readsIncludes && json.includes != null && readKeys(json, slicer).has("includes"))
    problems.push(`${file}: includes ${JSON.stringify(json.includes)}, which the reader doesn't apply`);
  const refused = Object.entries(json).filter(([k, v]) => stopsAt(slicer, k, v));
  if (refused.length)
    problems.push(
      `${file}: ${refused.map(([k]) => k).join(", ")} given as a list the slicer refuses, and reads no further`,
    );
  const nils = Object.entries(json).filter(([k, v]) => refusedNil(slicer, k, v));
  if (nils.length)
    problems.push(`${file}: ${nils.map(([k]) => k).join(", ")} given nil, which the slicer refuses, failing the file`);
  return problems;
}

/**
 * Every vendor's instantiated filament presets: name, type and the printer presets it goes with (a list or a
 * condition; neither means every printer, as the library's do).
 */
function readFilaments(profiles, bundles, problems, slicer) {
  const byVendor = new Map();
  for (const bundle of bundles) {
    const dir = bundle.slice(0, -5);
    const presets = new Map();
    for (const file of jsonFiles(path.join(profiles, dir, "filament"))) {
      try {
        const json = readJson(file);
        if (!json || typeof json !== "object" || !json.name) continue;
        problems.push(...presetProblems(path.relative(profiles, file), json, slicer));
        presets.set(json.name, loadedPreset(json, slicer));
      } catch (err) {
        problems.push(`${path.relative(profiles, file)}: ${err.message}`);
      }
    }
    if (presets.size) byVendor.set(dir, presets);
  }
  const library = byVendor.get(LIBRARY) ?? new Map();
  const out = [];
  for (const [dir, presets] of byVendor) {
    const resolved = new Map();
    const resolve = (name, seen) => {
      if (resolved.has(name)) return resolved.get(name);
      const own = presets.get(name) ?? library.get(name);
      if (!own || seen.has(name)) return null;
      const base = own.inherits ? (resolve(own.inherits, new Set(seen).add(name)) ?? {}) : {};
      const merged = { ...base, ...given(own, slicer), [REFUSED_FIT]: refusedFit(own, base[REFUSED_FIT], slicer) };
      resolved.set(name, merged);
      return merged;
    };
    for (const [name, own] of presets) {
      if (!instantiated(own)) continue;
      const r = resolve(name, new Set());
      if (!r) continue;
      const type = String(first(r.filament_type) ?? "").trim();
      if (!type) continue;
      const printers = printersOf(r.compatible_printers);
      let condition = null;
      if (!printers.length && r.compatible_printers_condition) {
        try {
          condition = conditionOf(r.compatible_printers_condition);
        } catch (err) {
          problems.push(`${dir}: condition of filament ${name} not read: ${err.message}`);
          continue;
        }
      }
      // Which printers it goes with unread (fitUnread): not every printer, as passing that over would make it, nor
      // those its condition reads.
      if (fitUnread(r, printers, condition)) {
        problems.push(`${dir}: printers of filament ${name} not read: given in a list the slicer refuses`);
        continue;
      }
      out.push({
        name,
        type,
        printers: new Set(printers),
        condition,
        universal: !printers.length && !condition,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The product a filament preset is for: its name without the printer it's tuned for ("Bambu PLA Basic @BBL A1M",
 * "Anker Generic PLA 0.2 nozzle"), lower case. Slicers give one product different ids (Bambu Studio's GFA00 is
 * OrcaSlicer's OFoiVqVM) but the same name. backend/src/adapter/filaments.ts reads names the same way.
 */
export function filamentProduct(name) {
  return String(name)
    .replace(/\s+@.*$/, "")
    .replace(/\s+\d+(?:\.\d+)?\s*(?:mm\s*)?nozzle$/i, "")
    .trim()
    .toLowerCase();
}

/** The pick among filaments for one printer: a filament type's generic preset where there is one, else the shortest
 *  name; a product its shortest name. */
function better(a, b) {
  const generic = (f) => (/\bgeneric\b/i.test(f.name) ? 0 : 1);
  return generic(a) - generic(b) || a.name.length - b.name.length || a.name.localeCompare(b.name);
}

/** The filaments to name for a printer, by type ("PLA") and by product ("bambu pla basic"). */
export function filamentChoices(filaments) {
  const types = new Map();
  const products = new Map();
  for (const f of filaments) {
    const t = types.get(f.type);
    if (!t || better(f, t) < 0) types.set(f.type, f);
    const key = filamentProduct(f.name);
    const p = products.get(key);
    if (key && (!p || better(f, p) < 0)) products.set(key, f);
  }
  const named = (map) =>
    Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)).map(([k, f]) => [k, f.name]));
  return { types: named(types), products: named(products) };
}

export function readOrcaProfiles(sourceDir, source) {
  const profiles = existsSync(path.join(sourceDir, "resources", "profiles"))
    ? path.join(sourceDir, "resources", "profiles")
    : sourceDir;
  const result = { vendors: [], problems: [] };
  const slicer = slicerOf(source.id);
  const bundles = readdirSync(profiles)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const filaments = readFilaments(profiles, bundles, result.problems, slicer);
  const universal = filaments.filter((f) => f.universal);
  const listed = filaments.filter((f) => !f.universal);
  result.filaments = filamentChoices(universal);

  for (const bundle of bundles) {
    const vendorDir = bundle.slice(0, -5);
    if (SKIP_VENDORS.has(vendorDir)) continue;
    const vendorPath = path.join(profiles, vendorDir);
    let vendor;
    try {
      vendor = readJson(path.join(profiles, bundle));
    } catch (err) {
      result.problems.push(`${bundle}: ${err.message}`);
      continue;
    }
    if (!vendor || typeof vendor !== "object" || !vendor.machine_model_list?.length) continue;
    if (!existsSync(path.join(vendorPath, "machine"))) {
      result.problems.push(`${vendorDir}: no machine folder`);
      continue;
    }

    const presets = { machine: new Map(), process: new Map() };
    for (const kind of ["machine", "process"]) {
      for (const file of jsonFiles(path.join(vendorPath, kind))) {
        let json;
        try {
          json = readJson(file);
        } catch (err) {
          result.problems.push(`${path.relative(profiles, file)}: ${err.message}`);
          continue;
        }
        if (!json || typeof json !== "object" || !json.name || json.type === "machine_model") continue;
        result.problems.push(...presetProblems(path.relative(profiles, file), json, slicer));
        presets[kind].set(json.name, loadedPreset(json, slicer));
      }
    }

    const resolved = { machine: new Map(), process: new Map() };
    const resolve = (kind, name, seen = new Set()) => {
      if (resolved[kind].has(name)) return resolved[kind].get(name);
      const own = presets[kind].get(name);
      if (!own) return null;
      let base = {};
      const parent = own.inherits;
      if (parent) {
        if (seen.has(parent)) result.problems.push(`${vendorDir}: inheritance loop at ${name}`);
        else {
          const inherited = resolve(kind, parent, new Set(seen).add(name));
          if (inherited) base = { ...inherited };
          else result.problems.push(`${vendorDir}: ${name} inherits missing ${parent}`);
        }
      }
      const merged = { ...base, [REFUSED_FIT]: refusedFit(own, base[REFUSED_FIT], slicer) };
      // A nil the slicer refuses, which fails the file (presetProblems), passed over: the inherited one left.
      for (const [k, v] of Object.entries(given(own, slicer)))
        if (k !== "inherits" && k !== "instantiation" && !refusedNil(slicer, k, v)) merged[k] = v;
      merged.instantiation = own.instantiation;
      resolved[kind].set(name, merged);
      return merged;
    };

    // Each machine preset's settings as a condition reads them, where the slicer pads each preset it loads: its
    // parent's as the slicer left them, its own over them, then padded, and sized whole where it's instantiated, as
    // the slicer normalizes one (resolve_vendor_preset).
    const padded = new Map();
    const paddedSettings = (name, seen = new Set()) => {
      if (padded.has(name)) return padded.get(name);
      const own = presets.machine.get(name);
      const parent =
        own.inherits && !seen.has(own.inherits) && presets.machine.has(own.inherits)
          ? paddedSettings(own.inherits, new Set(seen).add(name))
          : slicer.defaults;
      const settings = { ...parent };
      for (const [key, v] of Object.entries(given(own, slicer))) {
        if (key === "inherits" || key === "instantiation" || refusedNil(slicer, key, v)) continue;
        const value = settingValue(slicer, key, v);
        if (value === undefined) delete settings[key];
        else settings[key] = value;
      }
      padLists(settings, parent, slicer);
      if (instantiated(own)) sizeLists(settings, slicer);
      padded.set(name, settings);
      return settings;
    };

    const models = new Map();
    for (const entry of vendor.machine_model_list) {
      const file = path.join(vendorPath, entry.sub_path ?? "");
      if (!entry.sub_path || !existsSync(file)) {
        result.problems.push(`${vendorDir}: missing model file ${entry.sub_path}`);
        continue;
      }
      const model = readJson(file);
      const cover = path.join(vendorPath, `${entry.name}_cover.png`);
      models.set(entry.name, {
        name: entry.name,
        modelId: model.model_id ?? null,
        family: model.family ?? null,
        cover: existsSync(cover) ? cover : null,
        variants: [],
      });
    }

    const processes = [];
    for (const [name, own] of presets.process) {
      if (!instantiated(own)) continue;
      const r = resolve("process", name);
      // Which printers it goes with unread (fitUnread), as a filament's.
      if (fitUnread(r, printersOf(r.compatible_printers), r.compatible_printers_condition)) {
        result.problems.push(`${vendorDir}: printers of process ${name} not read: given in a list the slicer refuses`);
        continue;
      }
      let condition = null;
      const src = r.compatible_printers_condition;
      if (src && !printersOf(r.compatible_printers).length) {
        try {
          condition = conditionOf(src);
        } catch (err) {
          result.problems.push(`${vendorDir}: condition of ${name} not read: ${err.message}`);
        }
      }
      processes.push({
        name,
        printers: new Set(printersOf(r.compatible_printers)),
        condition,
        layerHeight: toNumber(r.layer_height),
      });
    }

    for (const [name, own] of presets.machine) {
      if (own.type !== "machine" || !instantiated(own)) continue;
      const r = resolve("machine", name);
      // Its model's name as the slicer reads the setting (`Acme\\ One` is Acme One), which it finds the model by.
      const modelName = settingValue(slicer, "printer_model", r.printer_model) ?? r.printer_model;
      const model = models.get(modelName);
      if (!model) {
        result.problems.push(`${vendorDir}: ${name} names printer model ${JSON.stringify(modelName)}, not listed`);
        continue;
      }
      // Every setting the machine gives, and the slicer's own default for each other one a printer preset holds, as a
      // condition reads them, so a condition reading one isn't refused; its lists sized as the slicer sizes them.
      let settings;
      if (slicer.padsEachPreset) settings = { ...paddedSettings(name) };
      else {
        settings = setOver({ ...slicer.defaults }, r, slicer);
        sizeLists(settings, slicer);
      }
      // Its bed and the areas off it as the conditions it's matched by read them (`250mm` is 250).
      let exclude = givenPoints(r.bed_exclude_area, settings.bed_exclude_area);
      if (exclude.every(([x, y]) => x === 0 && y === 0)) exclude = [];
      // One per nozzle size, as the slicer counts them for a condition: none for an empty list where it stays empty
      // (EMPTY_IS_ZERO). The catalogue lists the printer with one all the same.
      const nozzles = settings.nozzle_diameter.length;
      const extruders = Math.max(1, nozzles);
      // Its notes, model and variant among the settings, unescaped as the slicer reads them.
      const env = {
        ...settings,
        num_extruders: nozzles,
        printer_technology: "FFF",
        // The preset's own name, which the slicer gives a condition too (Preset.cpp).
        printer_preset: name,
      };
      const extruderBeds = asList(r.extruder_printable_area)
        .map((a) => bedGeometry(parsePoints(a)))
        .filter(Boolean);
      const goesWith = (p) => {
        if (p.printers.has(name)) return true;
        if (!p.condition) return false;
        try {
          return p.condition.test(env, slicer.rules);
        } catch {
          return false;
        }
      };
      const fits = processes.filter(goesWith);
      // Its variant as the slicer reads it (`0\\.6` is 0.6), where it names a size; one that names none ("HS") leaves it
      // to the nozzle's, the slicer's default (0.4) where it gives no sizes: so marked, as merge.mjs prefers one that
      // says its size.
      const variantNozzle = nozzleName(settings.printer_variant ?? r.printer_variant);
      const nozzle = variantNozzle ?? nozzleName(settings.nozzle_diameter[0]);
      model.variants.push({
        preset: name,
        nozzle,
        ...(variantNozzle === null && nozzle !== null && r.nozzle_diameter == null ? { nozzleInferred: true } : {}),
        extruders,
        bed: bedGeometry(givenPoints(r.printable_area, settings.printable_area)),
        exclude: exclude.length ? exclude : null,
        extruderBeds: extruderBeds.length ? extruderBeds : null,
        // As the conditions it was matched by read it (`250mm` is 250): none where it gives none, or one that can't be
        // read or is 0 or less.
        height:
          r.printable_height != null && settings.printable_height > 0 && Number.isFinite(settings.printable_height)
            ? settings.printable_height
            : null,
        gcodeFlavor: first(r.gcode_flavor) ?? null,
        // As the conditions it was matched by read it (`1,0` is its first, true): none where it gives none, or one the
        // slicer can't read.
        relativeE:
          r.use_relative_e_distances != null && typeof settings.use_relative_e_distances === "boolean"
            ? settings.use_relative_e_distances
            : null,
        structure: first(r.printer_structure) ?? null,
        // Its default print and filament as the slicer reads them (`Fine\\ PLA` is Fine PLA, `A;B` two filaments), the
        // names its lists go by: none where it gives none, or none the slicer can read.
        defaultProcess:
          r.default_print_profile != null && typeof settings.default_print_profile === "string"
            ? settings.default_print_profile || null
            : null,
        processes: fits
          .map((p) => ({ name: p.name, layerHeight: p.layerHeight }))
          .sort((a, b) => (a.layerHeight ?? 0) - (b.layerHeight ?? 0) || a.name.localeCompare(b.name)),
        defaultFilament: r.default_filament_profile != null ? settings.default_filament_profile?.[0] || null : null,
        filaments: filamentChoices(listed.filter(goesWith)),
        multiMaterial: [
          String(r.is_support_multi_box) === "1" && "QIDI Box",
          String(r.support_multi_filament) === "1" && "multi-filament unit",
          r.default_ams_type && `AMS (${r.default_ams_type})`,
        ].filter(Boolean),
      });
    }

    result.vendors.push({
      dir: vendorDir,
      name: vendor.name ?? vendorDir,
      version: vendor.version ?? null,
      models: [...models.values()].filter((m) => m.variants.length),
    });
  }

  const devices = source.devices ? readDevices(path.join(sourceDir, source.devices)) : {};
  return { ...result, devices };
}
