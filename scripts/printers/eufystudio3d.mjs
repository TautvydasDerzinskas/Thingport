#!/usr/bin/env node
// eufyMake Studio 3D's presets for the AnkerMake printers, as a project of its names them: what Thingport writes into
// a copy it makes for eufyMake (backend/src/printers/eufyStudioPresets.ts). eufyMake Studio is PrusaSlicer's, and a
// PrusaSlicer project carries every setting rather than naming presets to load, so the copy needs their values.
// eufyMake publishes no source, so they're read from its installer's bundle (Contents/Resources/profiles/Anker-ini,
// PrusaSlicer's vendor layout split across files) rather than from a release like the catalogue's (update.mjs).
//
//   hdiutil attach -readonly -nobrowse -mountpoint /tmp/eufy eufyMakeStudio_3d_Installer_Mac.dmg
//   npm run printers:eufystudio3d -- "/tmp/eufy/eufyMake Studio 3D.app"
//
// The installer: https://public-make-moat-us.s3.us-east-2.amazonaws.com/eufymake/pc/installers/global/
// eufyMakeStudio_3d_Installer_Mac.dmg (linked from https://www.eufymake.com/eufymake-studio).

import { readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Condition, holdsNil, optionValue, prusaBool } from "./lib/condition.mjs";
import { PRUSA_NULLABLE_KEYS, PRUSA_OPTIONS } from "./lib/optionTypes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "backend/assets/slicers/eufystudio3d.json");

// What eufyMake Studio 3D 1.5.27 writes into a project beside its presets' own keys: its defaults for keys no preset
// sets, read off projects it saved with its presets unchanged. The presets' names, and the compatibility conditions
// that go with them, are added for each project (backend/src/printers/eufyStudioPresets.ts).
const APP_KEYS = {
  bed_custom_model: "",
  bed_custom_texture: "",
  brim_ears_detection_length: "1",
  brim_ears_max_angle: "120",
  brim_smart_ordering: "0",
  colorprint_heights: "",
  cooling_tube_length: "5",
  cooling_tube_retraction: "91.5",
  duplicate_distance: "6",
  external_perimeter_flow_ratio: "1",
  extra_loading_move: "-2",
  extrusion_axis: "E",
  filter_out_gap_fill: "0",
  first_layer_min_bead_width: "85%",
  first_layer_travel_speed: "130",
  high_current_on_filament_swap: "0",
  host_type: "ankerlink",
  idle_temperature: "nil",
  infill_flow_ratio: "1",
  ironing_angle: "-1",
  only_one_wall_first_layer: "1",
  parking_pos_retraction: "92",
  perimeter_flow_ratio: "1",
  physical_printer_settings_id: "",
  print_bed_temperature: "nil",
  print_deretract_speed: "nil",
  print_first_layer_bed_temperature: "nil",
  print_first_layer_temperature: "nil",
  print_flow_ratio: "1",
  print_min_print_speed: "nil",
  print_retract_before_travel: "nil",
  print_retract_before_wipe: "nil",
  print_retract_layer_change: "nil",
  print_retract_length: "nil",
  print_retract_lift: "nil",
  print_retract_lift_above: "nil",
  print_retract_lift_below: "nil",
  print_retract_restart_extra: "nil",
  print_retract_speed: "nil",
  print_slowdown_below_layer_time: "nil",
  print_temperature: "nil",
  print_wipe: "nil",
  printer_technology: "FFF",
  role_based_wipe_speed: "1",
  skirt_speed: "50",
  slow_down_layers: "0",
  solid_infill_flow_ratio: "1",
  threads: "4",
  top_infill_flow_ratio: "1",
  wipe_into_infill: "0",
  wipe_into_objects: "0",
  wiping_volumes_extruders: "70,70",
  wiping_volumes_matrix: "0",
};

// What eufyMake Studio 3D 1.5.27 saves over its presets' own value: every project it saved has pressure advance at
// 0.02 (and off), where its filaments' base preset says 0.05.
const APP_OVERRIDES = { pressure_advance: "0.02" };

// What a preset has that a project doesn't: which presets go together, which a project says with the presets' names
// and their conditions put together (`*_cummulative`), and settings this build reads but doesn't save.
const NOT_SAVED = new Set([
  "inherits",
  "compatible_printers",
  "compatible_printers_condition",
  "compatible_prints",
  "compatible_prints_condition",
  "support_tree_branch_diameter_double_wall",
  "wipe_tower_extruder",
]);

// Settings that are a list of text, one per filament (ConfigOptionStrings): saved as PrusaSlicer writes such a list,
// each item quoted where it has to be. A setting that's one text is saved unquoted.
const TEXT_LISTS = new Set([
  "default_filament_profile",
  "end_filament_gcode",
  "filament_notes",
  "filament_ramming_parameters",
  "filament_settings_id",
  "filament_type",
  "gcode_substitutions",
  "post_process",
  "start_filament_gcode",
]);
// PrusaSlicer 2.5's single texts (PrintConfig.cpp's coString), kept as written, quotes and all: a number in one is a
// name (`default_print_profile = 0.20`), not a value. A list of one that reads as a number (eufyMake Studio's filament
// ids) is saved bare, as its projects save it.
const TEXT = new Set([
  "bed_custom_model",
  "bed_custom_texture",
  "default_print_profile",
  "extrusion_axis",
  "filament_vendor",
  "output_filename_format",
  "print_settings_id",
  "printer_model",
  "printer_settings_id",
  "printer_variant",
  "printer_vendor",
]);
const TEXT_ITEMS = new Set(["anker_colour_id", "anker_filament_id"]);
const singleText = (key) => TEXT.has(key) || key.endsWith("_gcode") || key.endsWith("notes");
// PrusaSlicer 2.5's lists of points (coPoints), which a condition reads point by point: this parser doesn't.
const POINT_LISTS = new Set(["bed_shape", "extruder_offset", "thumbnails"]);
// Every setting the slicer reads as a list of text, which it won't load written wrong: those, the colours, and the
// names of the presets one goes with and of its parents.
const READ_AS_LISTS = new Set([
  ...TEXT_LISTS,
  ...TEXT_ITEMS,
  "filament_colour",
  "extruder_colour",
  "compatible_printers",
  "compatible_prints",
  "inherits",
]);

const unquote = (s) =>
  s.length >= 2 && s.startsWith('"') && s.endsWith('"') && !s.slice(1, -1).includes('";"') ? s.slice(1, -1) : s;

/** One item of a text list as PrusaSlicer writes it (escape_strings_cstyle): quoted where it's empty or has a space,
 *  a semicolon, a quote, a backslash or a line break. */
function listItem(text) {
  if (text !== "" && !/[\s;"\\]/.test(text)) return text;
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
}

/** A text list's items as PrusaSlicer reads them (unescape_strings_cstyle): between its semicolons, blanks before
 *  each left out, an item in quotes taken whole with its escapes read, a bare one as written, and only blanks left
 *  none (a blank list has no items); null for one it can't read. */
export function listItems(text) {
  const items = [];
  let i = 0;
  for (;;) {
    while (text[i] === " " || text[i] === "\t") i++;
    if (i >= text.length) return items;
    let item = "";
    if (text[i] === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] !== "\\") item += text[i];
        // Only \n and \r: PrusaSlicer reads any other escaped character as itself (\t is a t).
        else if (++i < text.length) item += { n: "\n", r: "\r" }[text[i]] ?? text[i];
      }
      if (i >= text.length) return null;
      i++;
    } else {
      for (; i < text.length && text[i] !== ";"; i++) item += text[i];
    }
    items.push(item);
    while (text[i] === " " || text[i] === "\t") i++;
    if (i >= text.length) return items;
    if (text[i] !== ";") return null;
    if (++i >= text.length) return [...items, ""];
  }
}

/** A value as a project saves it: a text list quoted item by item, a single text as written (its quotes are part of
 *  it), a number without the trailing zeros PrusaSlicer's own writer drops ("0.0" is "0"). */
export function savedValue(key, raw) {
  const value = raw.trim();
  if (TEXT_LISTS.has(key)) {
    // A list the preset already quotes is written back as it is, another one item by item as PrusaSlicer reads it,
    // and nothing is none.
    if (!value) return "";
    if (value.startsWith('"')) return value;
    const items = listItems(value);
    return items ? items.map(listItem).join(";") : listItem(value);
  }
  if (READ_AS_LISTS.has(key)) {
    // Any other list (ids, colours) read as the slicer reads it, escapes and all, then written as it writes one: an id
    // or a colour bare.
    const items = listItems(value);
    return items ? items.map(listItem).join(";") : unquote(value);
  }
  // A single text as the slicer types it (`print_host = 0.20`) is written as it is, as conditions read it.
  if (singleText(key) || placeholderType(key) === "coString") return value;
  const items = value.split(",");
  if (items.every((item) => /^-?\d+\.\d+$/.test(item.trim())))
    return items.map((item) => String(Number(item.trim()))).join(",");
  // Any other single text (`printer_vendor = "Anker"`) keeps its quotes too.
  return value;
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : name.endsWith(".ini") ? [full] : [];
  });
}

function readBundle(dir) {
  const sections = new Map();
  for (const file of walk(dir).sort()) {
    let current = null;
    for (const raw of readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      if (/^\[.*\]$/.test(line)) {
        // Every section ends the one before; one that isn't a preset's is read as nothing. Its name trimmed, as the
        // slicer's ini reader trims it (`[printer:*Base ]` is *Base).
        // A preset's is its kind, a colon and its name (`[printer:P]`); a bare one (`[vendor]`, `[printer]`) none's.
        const head = /^([a-z_]+)(?::(.+))?$/.exec(line.slice(1, -1).trim());
        current = head ? (head[2] === undefined ? head[1] : `${head[1]}:${head[2]}`) : null;
        if (current && !sections.has(current)) sections.set(current, {});
        continue;
      }
      const eq = line.indexOf("=");
      if (current && eq > 0) sections.get(current)[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return sections;
}

// PrusaSlicer drops every preset whose name starts with "*" once the others have inherited from it.
const isAbstract = (name) => name.startsWith("*") && name.length > 1;

function resolver(sections) {
  const cache = new Map();
  const missing = new Set();
  // Presets that inherit, through their parents, from themselves: what they'd have isn't known, as in PrusaSlicer.
  const cycles = new Set();
  const resolve = (kind, name, path = new Set()) => {
    const key = `${kind}:${name}`;
    if (cache.has(key)) return cache.get(key);
    if (path.has(key)) {
      cycles.add(key);
      return {};
    }
    const own = sections.get(key);
    if (!own) {
      missing.add(key);
      return {};
    }
    const merged = {};
    // A list of names, as PrusaSlicer reads it: bare, or quoted, each looked up as it reads it (`"*Base "` keeps its
    // space). One it can't read is refused bundle-wide.
    const inherits = own.inherits ?? "";
    const parents = listItems(inherits.trim()) ?? inherits.split(";").map((p) => p.trim());
    for (const parent of parents.filter(Boolean)) {
      Object.assign(merged, resolve(kind, parent, new Set(path).add(key)));
    }
    for (const [k, v] of Object.entries(own)) if (k !== "inherits") merged[k] = v;
    cache.set(key, merged);
    return merged;
  };
  return { resolve, missing, cycles };
}

const names = (sections, kind) =>
  [...sections.keys()]
    .filter((key) => key.startsWith(`${kind}:`))
    .map((key) => key.slice(kind.length + 1))
    .filter((name) => !isAbstract(name));

/** A text setting as PrusaSlicer reads it (unescape_string_cstyle): `\n` and `\r` a line break, a backslash before
 *  anything else that thing (`\+` is `+`, `\\` one backslash), and its quotes kept; null for one ending in a lone
 *  backslash, which the slicer won't load. */
function settingText(text) {
  if (/(?:^|[^\\])(?:\\\\)*\\$/.test(text)) return null;
  return text.replace(/\\([\s\S])/g, (_, c) => ({ n: "\n", r: "\r" })[c] ?? c);
}
const conditionText = (src) => settingText(src.trim());
// A text as PrusaSlicer 2.5 writes it (escape_string_cstyle): line breaks and backslashes escaped.
const escapedText = (text) => text.replace(/[\\\r\n]/g, (c) => ({ "\\": "\\\\", "\r": "\\r", "\n": "\\n" })[c]);
/** Notes, read the same way: those the slicer won't load are noted, so the catalogue isn't written. */
function notesText(src, unreadable) {
  const text = settingText(src ?? "");
  if (text === null) unreadable.values.add(src);
  return text ?? "";
}

/** A condition as the catalogue keeps it, decoded: one the slicer won't load is noted, even where a list of names
 *  decides instead, as the copies carry it. */
/** The settings a condition reads, each once: none for one it can't read, which is reported as that. */
function conditionReads(text) {
  try {
    const ids = new Condition(String(text ?? "")).tokens.filter((t) => t.kind === "id").map((t) => t.value);
    return [...new Set(ids)].sort();
  } catch {
    return [];
  }
}

function savedCondition(src, unreadable) {
  const text = conditionText(src ?? "");
  if (text === null) unreadable.conditions.add(String(src).trim());
  return text ?? "";
}

// Every printer, print and filament option PrusaSlicer 2.5 types otherwise than the release optionTypes.mjs holds
// (2.5.0's PrintConfig.cpp): true or false then and enums since, or since dropped. `thumbnails`, a list of points then,
// is one of POINT_LISTS.
const PRUSA25_TYPES = {
  clip_multipart_objects: "coBool",
  ensure_vertical_shell_thickness: "coBool",
  gcode_label_objects: "coBool",
  infill_only_where_needed: "coBool",
  threads: "coInt",
  wipe_tower_rotation_angle: "coFloat",
  wipe_tower_x: "coFloat",
  wipe_tower_y: "coFloat",
  wiping_volumes_extruders: "coFloats",
};

/** Whether a setting holds a nil PrusaSlicer 2.5 refuses in its list ("Deserializing nil into a non-nullable object"),
 *  which fails the bundle. The options it lets hold one (add_nullable), a filament's overrides of the printer's
 *  retraction, have no type here, and those the release does (idle_temperature) are ones 2.5 hasn't got: neither is
 *  refused. */
const PRUSA_NULLABLE = new Set(PRUSA_NULLABLE_KEYS);
const refusedNil = (key, text) =>
  !PRUSA_NULLABLE.has(key) && holdsNil(PRUSA25_TYPES[key] ?? PRUSA_OPTIONS.get(key), text);

/** The type PrusaSlicer 2.5 gives a setting a condition reads, where it's known here: PresetBundle's number of nozzles a
 *  whole number, which halves to one; the preset's name and a single text a text; and any other PrusaSlicer declares
 *  its type (PRUSA_OPTIONS, which 2.5 shares but for PRUSA25_TYPES), by which it refuses an index on a single value
 *  ("Trying to index a scalar variable") and a list read without one. A list read here item by item takes its type
 *  where PrusaSlicer declares it a list (extruder_colour), so it isn't read without an index either; `inherits`, which
 *  it declares a single text, the lists of points (fits refuses a condition reading one) and settings eufyMake adds
 *  stay untyped. */
function placeholderType(key) {
  if (key === "num_extruders") return "coInt";
  if (key === "printer_preset") return "coString";
  if (READ_AS_LISTS.has(key)) return PRUSA_OPTIONS.get(key)?.endsWith("s") ? PRUSA_OPTIONS.get(key) : undefined;
  if (POINT_LISTS.has(key)) return undefined;
  if (singleText(key)) return "coString";
  return PRUSA25_TYPES[key] ?? PRUSA_OPTIONS.get(key);
}

/** The types of the settings in `env` placeholderType knows, by key, once for each. */
const typesOf = new WeakMap();
function placeholderTypes(env) {
  if (!typesOf.has(env))
    typesOf.set(
      env,
      new Map(Object.keys(env).flatMap((key) => (placeholderType(key) ? [[key, placeholderType(key)]] : []))),
    );
  return typesOf.get(env);
}

function fits(src, env, unreadable) {
  const text = conditionText(src ?? "");
  // One the slicer won't load.
  if (text === null) {
    unreadable.add(String(src).trim());
    return false;
  }
  if (!text) return true;
  let condition;
  try {
    condition = new Condition(text);
  } catch {
    // One this parser can't read (a signed number, say), which the slicer may: noted, so the catalogue isn't written
    // without the presets it would take.
    unreadable.add(text);
    return false;
  }
  // A setting the bundle doesn't give: the slicer reads its default, which isn't here, or takes the preset as compatible
  // with everything for a name it doesn't know (Preset.cpp). Neither can be told here, so it's one it can't read, as is
  // one given as a percent of another, which the slicer works out from that one (left out of `env`). So is
  // a pattern that isn't one (`=~ /[/`), which the slicer refuses as it reads the condition, even where an earlier
  // operand decides it. And a list with no items, which it won't index ("Indexing an empty vector variable"), and a
  // list of points (`bed_shape[0]`), which isn't read here as the slicer reads it.
  const unknown = (name) =>
    POINT_LISTS.has(name) || !Object.hasOwn(env, name) || (Array.isArray(env[name]) && !env[name].length);
  if (condition.tokens.some((token) => (token.kind === "id" ? unknown(token.value) : !pattern(token)))) {
    unreadable.add(text);
    return false;
  }
  try {
    // By the types known here (placeholderTypes); a ternary's two choices both read, as PrusaSlicer 2.5 reads them.
    return condition.test(env, { types: placeholderTypes(env), prusa25: true });
  } catch {
    // Anything else it can't evaluate.
    unreadable.add(text);
    return false;
  }
}

/** Whether a token is no pattern or one that compiles, as the condition matches it. */
function pattern(token) {
  if (token.kind !== "re") return true;
  try {
    new RegExp(`^(?:${token.value})$`, "s");
    return true;
  } catch {
    return false;
  }
}

/** Whether a preset is for a printer or a print (its compatible_printers or compatible_prints), as PrusaSlicer decides:
 *  by its list of their names where that has any, else by its condition. */
function compatible(list, name, condition, env, unreadable) {
  // Only a blank setting is an empty list: `""` is one naming a printer called nothing, which no printer is.
  const text = String(list ?? "").trim();
  const names = text ? listItems(text) : [];
  // One it can't read (`"Other"x`), which the slicer won't load: noted, so the catalogue isn't written, and not taken.
  if (!names) {
    unreadable.values.add(text);
    return false;
  }
  return names.length ? names.includes(name) : fits(condition, env, unreadable.conditions);
}

/** The condition a copy carries for a preset taken (compatible above): none where its list named what it's for, as the
 *  slicer doesn't evaluate the condition then, and a copy carries no list. Its own otherwise. One the slicer won't load
 *  is noted either way. */
function decidedCondition(list, condition, unreadable) {
  const saved = savedCondition(condition, unreadable);
  return String(list ?? "").trim() ? "" : saved;
}

// PrusaSlicer 2.5's options that are true or false (PrintConfig.cpp's coBool and coBools), saved as 1 and 0.
const BOOLEANS = new Set(
  `
  avoid_crossing_perimeters clip_multipart_objects complete_objects cooling display_mirror_x display_mirror_y
  dont_support_bridges ensure_vertical_shell_thickness external_perimeters_first extra_perimeters fan_always_on
  filament_soluble gap_fill_enabled gcode_comments gcode_label_objects high_current_on_filament_swap
  hollowing_enable infill_first infill_only_where_needed interface_shells ironing
  only_retract_when_crossing_perimeters ooze_prevention overhangs pad_around_object pad_around_object_everywhere
  pad_enable printhost_ssl_ignore_revoke remaining_times retract_layer_change silent_mode
  single_extruder_multi_material single_extruder_multi_material_priming spiral_vase support_buildplate_only
  support_material support_material_auto support_material_buildplate_only support_material_interface_contact_loops
  support_material_synchronize_layers support_material_with_sheath supports_enable thick_bridges thin_walls
  use_firmware_retraction use_relative_e_distances use_volumetric_e variable_layer_height wipe wipe_into_infill
  wipe_into_objects wipe_tower wipe_tower_no_sparse_layers
  `
    .trim()
    .split(/\s+/),
);

// PrusaSlicer 2.5's options that are a number or a percent of another (PrintConfig.cpp's coFloatOrPercent), which a
// condition reads worked out from that other one, through its own (`ratio_over`).
const FLOAT_OR_PERCENT = new Set(
  `
  avoid_crossing_perimeters_max_detour external_perimeter_extrusion_width external_perimeter_speed extrusion_width
  first_layer_extrusion_width first_layer_height first_layer_speed first_layer_speed_over_raft infill_anchor
  infill_anchor_max infill_extrusion_width infill_overlap min_bead_width min_feature_size perimeter_extrusion_width
  small_perimeter_speed solid_infill_extrusion_width solid_infill_speed support_material_extrusion_width
  support_material_interface_speed support_material_xy_spacing top_infill_extrusion_width top_solid_infill_speed
  wall_transition_filter_deviation wall_transition_length
  `
    .trim()
    .split(/\s+/),
);

/** Whether text is a number in a form the slicer reads one: decimal, signed or not, `1.5e1` too, but not `0xDC`. */
// The types PrusaSlicer reads a number of, item by item for a list; a float-or-percent's a number where it isn't a
// percent or an extrusion width, which the slicer works out from other settings (optionValue).
const NUMBER_TYPES = new Set(["coInt", "coInts", "coFloat", "coFloats", "coPercent", "coPercents", "coFloatOrPercent"]);
const isNumber = (text) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text));
// A setting's number as PrusaSlicer reads it, NaN for one it won't ("0x1").
const decimal = (value) => (isNumber(String(value ?? "").trim()) ? Number(value) : NaN);

/** A preset's settings as a condition reads them: a true-or-false option's as true or false, numbers (a percent's and
 *  lists of them too) as numbers, text lists item by item, the rest as text. The slicer types each by its option; a number and its text compare
 *  alike in a condition, a boolean and its 1 or 0 don't. */
function settingsEnv(keys) {
  const env = {};
  for (const [key, raw] of Object.entries(keys)) {
    const text = String(raw).trim();
    // A text list as the slicer reads it, item by item (`"F";"G"` is F and G), one of one item too; one it can't read
    // is refused bundle-wide.
    if (READ_AS_LISTS.has(key)) {
      // A blank one has no items, as the slicer holds it: a condition reading it is refused (fits).
      env[key] = listItems(text) ?? [unquote(text)];
      continue;
    }
    // A single text quotes kept and escapes decoded (one it can't decode is refused bundle-wide), text even where it
    // reads as a number (`default_print_profile = 0.20` is "0.20").
    const value = settingText(text) ?? text;
    // So is any other the slicer types a single text (`print_host = 0.20` is "0.20").
    if (singleText(key) || placeholderType(key) === "coString") {
      env[key] = value;
      continue;
    }
    // A percent of another setting isn't worked out here: a condition naming it is one it can't read.
    if (FLOAT_OR_PERCENT.has(key) && value.endsWith("%")) continue;
    const items = value.split(",").map((item) => item.trim().replace(/%$/, ""));
    // One of the release's true-or-false options too, which the bundle gives beside 2.5's (enable_dynamic_fan_speeds)
    // and a condition types so (placeholderType).
    if (BOOLEANS.has(key) || /^coBools?$/.test(placeholderType(key) ?? "")) {
      // As the slicer loads its bundle (prusaBool): items at commas, none after a trailing one (`1,` is one), `on`
      // true and `true` not, a printer's or print's list defaulting to false (only a filament's, cooling, defaults to
      // true, which no condition reads). One it refuses is left out, so a condition naming it isn't read.
      const flags = prusaBool(placeholderType(key) === "coBools" ? "coBools" : "coBool", text);
      if (flags !== undefined) env[key] = Array.isArray(flags) && flags.length === 1 ? flags[0] : flags;
      continue;
    }
    // A number as PrusaSlicer reads its type (deserialize's `iss >> value`): a single one as far as it's one (3mm is 3,
    // 250,300 is 250, a first layer's 0.2mm 0.2), a whole one as far as it's whole (3.5 is 3), a list's items at
    // commas; a single one it can't read is left out, so a condition naming it isn't read.
    const type = placeholderType(key);
    if (NUMBER_TYPES.has(type)) {
      const read = optionValue(type, key, text, "prusa");
      if (read !== undefined) env[key] = Array.isArray(read) && read.length === 1 ? read[0] : read;
      continue;
    }
    const numbers = items.every(isNumber) ? items.map(Number) : null;
    env[key] = numbers ? (numbers.length > 1 ? numbers : numbers[0]) : value;
  }
  return env;
}

/** What a printer preset is to conditions: its settings, PresetBundle's placeholders for it, and its name. */
function printerEnv(keys, preset, unreadable) {
  const env = settingsEnv(keys);
  // The nozzles' sizes as PrusaSlicer reads them (settingsEnv: no item after a trailing comma), which it counts for a
  // condition (PresetBundle); its default, one of 0.4 mm, where the printer gives none.
  const nozzles = keys.nozzle_diameter == null ? [0.4] : [env.nozzle_diameter ?? []].flat();
  return {
    ...env,
    printer_preset: preset,
    printer_notes: notesText(keys.printer_notes, unreadable),
    // Decoded as the slicer reads them, and blank where the printer gives none.
    printer_model: env.printer_model ?? "",
    printer_variant: env.printer_variant ?? "",
    nozzle_diameter: nozzles,
    num_extruders: nozzles.length,
    printer_technology: "FFF",
    // As settingsEnv reads it (`on` is true, one it refuses left out), false, its default, where it's left out.
    ...(keys.single_extruder_multi_material == null && { single_extruder_multi_material: false }),
  };
}

/** The keys every preset of a kind has alike, and what each has of its own. */
function shared(configs) {
  const all = Object.values(configs);
  const common = {};
  for (const [key, value] of Object.entries(all[0] ?? {})) {
    if (all.every((c) => c[key] === value)) common[key] = value;
  }
  const presets = Object.fromEntries(
    Object.entries(configs).map(([name, config]) => [
      name,
      Object.fromEntries(Object.entries(config).filter(([key]) => common[key] !== config[key])),
    ]),
  );
  return { common, presets };
}

// A colour the bundle mistyped with the letter O for a zero (Black Glitter's #0DODOD), which reads as no colour: the
// colour it means.
const HEX_COLOUR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
export function mendedColour(value) {
  if (typeof value !== "string" || HEX_COLOUR.test(value.trim())) return value;
  const mended = value.trim().replace(/o/gi, "0");
  return HEX_COLOUR.test(mended) ? mended : value;
}

/** The print a printer starts with: its own default, or where that's a print it can't use (the M5C's 0.8 mm nozzle
 *  names the 0.2 mm one's), the same print for its own nozzle, if it has one. */
export function defaultPrintFor(named, nozzle, prints) {
  // A blank one, PrusaSlicer's default, names none.
  if (!named?.trim()) return null;
  if (prints.includes(named)) return named;
  const own = named.replace(/\d+(?:\.\d+)?mm/, `${nozzle}mm`);
  return prints.includes(own) ? own : named;
}

function saved(config) {
  return Object.fromEntries(
    Object.entries(config)
      .filter(([key]) => !NOT_SAVED.has(key))
      .map(([key, value]) => [key, APP_OVERRIDES[key] ?? savedValue(key, value)])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

function bundleDir(input) {
  for (const candidate of [
    input,
    path.join(input, "Anker-ini"),
    path.join(input, "profiles", "Anker-ini"),
    path.join(input, "Contents", "Resources", "profiles", "Anker-ini"),
  ]) {
    try {
      if (statSync(path.join(candidate, "Anker.ini")).isFile()) return candidate;
    } catch {
      // Not this one.
    }
  }
  throw new Error(`No Anker-ini bundle (Anker.ini) under ${input}`);
}

function appVersion(input) {
  try {
    const plist = readFileSync(path.join(input, "Contents", "Info.plist"), "utf8");
    return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function buildPresets(dir) {
  const sections = readBundle(dir);
  const { resolve, missing, cycles } = resolver(sections);
  // What it couldn't read: conditions, and the lists of names and notes the slicer won't load.
  const unreadable = { conditions: new Set(), values: new Set() };
  // A text list the slicer won't load (`"PLA"x`, `"#FFFFFF"x`), a text ending in a lone backslash or a nil in a list
  // that can't hold one, in any preset, which the copies would carry as it is; or parents it can't read, whose
  // settings would be left out. A condition that can't be read is noted as one.
  // Only the presets' sections: PrusaSlicer reads the vendor's and the models' as no settings, and skips any other.
  for (const [name, section] of sections)
    if (/^(?:print|filament|printer):/.test(name))
      for (const [key, value] of Object.entries(section)) {
        const text = value.trim();
        const unloadable = READ_AS_LISTS.has(key)
          ? text !== "" && !listItems(text)
          : !key.endsWith("_condition") && (settingText(text) === null || refusedNil(key, text));
        if (unloadable) unreadable.values.add(text);
      }
  const vendor = sections.get("vendor") ?? {};

  const printers = [];
  // By preset name, which can be any text (`__proto__` too): dictionaries with nothing inherited.
  const prints = Object.create(null);
  const filaments = Object.create(null);
  // Each filament's colour as the slicer reads it, which the backend picks by; the settings keep it as a list.
  const colours = Object.create(null);
  // The printers that would take other presets once their default print is mended.
  const defaultMismatches = new Set();
  // The printer models the vendor declares, each with its variants, as PrusaSlicer reads them (VendorProfile): one with
  // no variants isn't declared.
  const declared = new Map();
  for (const [name, section] of sections)
    if (name.startsWith("printer_model:")) {
      const variants = listItems(String(section.variants ?? "")) ?? [];
      if (variants.length) declared.set(name.slice("printer_model:".length), variants);
    }
  // The printers PrusaSlicer skips as system presets (PresetBundle.cpp): not of a declared model, or not in a variant
  // declared for it, each matched as text (a 0.40 isn't the 0.4 declared).
  const undeclared = new Set();
  const printNames = names(sections, "print");
  const filamentNames = names(sections, "filament");
  for (const preset of names(sections, "printer").sort()) {
    const keys = resolve("printer", preset);
    if ((keys.printer_technology ?? "FFF") !== "FFF") continue;
    const env = printerEnv(keys, preset, unreadable);
    const [model, variant] = [keys.printer_model, keys.printer_variant].map((v) => settingText(String(v ?? "").trim()));
    if (!model || !variant || !declared.get(model)?.includes(variant)) undeclared.add(preset);
    // The prints it takes by the printer's settings `penv`, each with the filaments that go with both.
    const takenWith = (penv) =>
      printNames
        .filter((name) => {
          const print = resolve("print", name);
          // One with no layer height too, which catalogueProblems reports: the slicer would print it at its default.
          return compatible(print.compatible_printers, preset, print.compatible_printers_condition, penv, unreadable);
        })
        .sort()
        .map((name) => {
          const print = resolve("print", name);
          const notes = notesText(print.notes, unreadable);
          // A filament's condition on prints reads the print's settings alone, as PrusaSlicer evaluates it
          // (Preset.cpp): a printer's setting there is one it can't read.
          // Its height as the slicer types it (settingsEnv: 0.2mm is 0.2, a blank one none, not the 0 JavaScript would
          // make it), for the condition and the copy alike. One it doesn't save or can't read is none to a condition,
          // which then can't be read: not NaN, which compares as false.
          const { layer_height: typed, ...printSettings } = settingsEnv(print);
          const height = Number.isFinite(typed) ? typed : NaN;
          const printEnv = { ...printSettings, notes, ...(Number.isFinite(height) ? { layer_height: height } : {}) };
          const filamentsFor = filamentNames
            .filter((f) => {
              const filament = resolve("filament", f);
              return (
                compatible(
                  filament.compatible_printers,
                  preset,
                  filament.compatible_printers_condition,
                  penv,
                  unreadable,
                ) &&
                compatible(filament.compatible_prints, name, filament.compatible_prints_condition, printEnv, unreadable)
              );
            })
            .sort();
          return { name, print, notes, height, filaments: filamentsFor };
        })
        .filter((taken) => taken.filaments.length);
    const entry = {
      preset,
      // As the slicer reads it, which the backend looks printers up by; the settings keep it as written.
      model: env.printer_model,
      // None for a printer whose first size is missing or isn't one (`abc` reads 0, `1e309` a double's range's end),
      // which catalogueProblems reports.
      nozzle:
        env.nozzle_diameter[0] > 0 && env.nozzle_diameter[0] < Number.MAX_VALUE ? String(env.nozzle_diameter[0]) : null,
      bed: keys.bed_shape,
      // As a condition reads it, the slicer's way (`250mm` is 250, `0xFA` is 0): none for one it can't read, or one
      // that isn't a height (0, -1mm).
      height: env.max_print_height > 0 && Number.isFinite(env.max_print_height) ? env.max_print_height : null,
      // Its name as the slicer reads it, escapes decoded (`N\-PLA` is N-PLA); one it can't read is refused.
      defaultPrint: keys.default_print_profile === undefined ? null : settingText(keys.default_print_profile.trim()),
      // Its first name, as the presets are named: the setting may quote it.
      defaultFilament: listItems(keys.default_filament_profile?.trim() ?? "")?.[0] || null,
      prints: [],
    };
    for (const { name, print, notes, height, filaments: filamentsFor } of takenWith(env)) {
      prints[name] = print;
      for (const f of filamentsFor) {
        const filament = resolve("filament", f);
        // Its colour as PrusaSlicer reads it, the list's first item, which the bundle may quote; saved as a list of
        // that one (`""` is one blank colour, which a blank list isn't). A blank list stays one, and one it can't read
        // as it is, which is refused.
        const colour = filament.filament_colour;
        const items = colour === undefined ? [] : listItems(colour.trim());
        const first = items === null ? mendedColour(colour) : items.length ? mendedColour(items[0]) : colour;
        colours[f] = first ?? null;
        filaments[f] =
          first === undefined ? filament : { ...filament, filament_colour: items?.length ? listItem(first) : first };
      }
      entry.prints.push({
        name,
        layerHeight: height,
        notes: notes.split(/\s+/).filter(Boolean),
        condition: decidedCondition(print.compatible_printers, print.compatible_printers_condition, unreadable),
        filaments: filamentsFor,
      });
    }
    const named = entry.defaultPrint;
    entry.defaultPrint = defaultPrintFor(
      named,
      entry.nozzle,
      entry.prints.map((print) => print.name),
    );
    // Mended, the default is the printer's as the copy saves it, by which it must take the same presets: a condition
    // naming the default, the one it had or the mended one, would go the other way there. A blank one, none, is saved
    // as it is.
    if (entry.defaultPrint !== null && entry.defaultPrint !== named) {
      const mended = printerEnv(
        { ...keys, default_print_profile: escapedText(entry.defaultPrint) },
        preset,
        unreadable,
      );
      const pairs = (taken) => JSON.stringify(taken.map((t) => [t.name, t.filaments]));
      if (pairs(takenWith(mended)) !== pairs(entry.prints)) defaultMismatches.add(preset);
    }
    // Saved escaped again, as the slicer writes it.
    const config =
      entry.defaultPrint === null ? keys : { ...keys, default_print_profile: escapedText(entry.defaultPrint) };
    if (entry.prints.length) printers.push({ ...entry, config });
  }

  const filamentInfo = Object.fromEntries(
    Object.entries(filaments).map(([name, keys]) => [
      name,
      {
        type: unquote(keys.filament_type ?? ""),
        colour: colours[name],
        printersCondition: decidedCondition(keys.compatible_printers, keys.compatible_printers_condition, unreadable),
        printsCondition: decidedCondition(keys.compatible_prints, keys.compatible_prints_condition, unreadable),
      },
    ]),
  );
  return {
    configVersion: vendor.config_version ?? null,
    printers: printers.map(({ config: _config, ...entry }) => entry),
    filaments: filamentInfo,
    appKeys: APP_KEYS,
    configs: {
      printer: shared(Object.fromEntries(printers.map((p) => [p.preset, saved(p.config)]))),
      print: shared(Object.fromEntries(Object.entries(prints).map(([n, k]) => [n, saved(k)]))),
      filament: shared(Object.fromEntries(Object.entries(filaments).map(([n, k]) => [n, saved(k)]))),
    },
    missing: [...missing].sort(),
    cycles: [...cycles].sort(),
    unreadable: [...unreadable.conditions].sort(),
    unreadableValues: [...unreadable.values].sort(),
    defaultMismatches: [...defaultMismatches].sort(),
    undeclared: [...undeclared].sort(),
  };
}

/** Whether a bed_shape is a rectangle with some area ("0x0,220x0,220x220,0x220"), as the check reads a bed by its
 *  bounds: its four corners, each once, round its edge either way. A line, a round bed or a corner left out isn't. */
function bedOf(shape) {
  const written = String(shape ?? "")
    .split(",")
    .map((point) => point.split("x").map((n) => n.trim()));
  // Decimal coordinates, as the slicer reads them: JavaScript would read `0XDC` as 220.
  if (written.length !== 4 || !written.every((p) => p.length === 2 && p.every(isNumber))) return false;
  const points = written.map((p) => p.map(Number));
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (!(maxX > minX && maxY > minY)) return false;
  const corner = ([x, y]) => (x === minX || x === maxX) && (y === minY || y === maxY);
  // Neighbours share a side, not a diagonal: one coordinate alike.
  const side = ([x, y], i) => {
    const [nx, ny] = points[(i + 1) % 4];
    return (x === nx) !== (y === ny);
  };
  return new Set(points.map(String)).size === 4 && points.every(corner) && points.every(side);
}

// The printers and nozzles the backend makes copies for (eufyStudioPresets.ts's MODELS, eufyMake's nozzles rule).
const REQUIRED = { M5: ["0.2", "0.4", "0.6", "0.8"], M5C: ["0.2", "0.4", "0.6", "0.8"] };

/** What a built catalogue lacks of what the backend needs: a printer and nozzle it makes copies for, or a print or
 *  filament preset one of them names; and presets it couldn't read whole, those that inherit from themselves. */
export function catalogueProblems(built) {
  const problems = [];
  for (const preset of built.cycles ?? []) problems.push(`${preset} inherits from itself`);
  for (const condition of built.unreadable ?? []) problems.push(`a condition it can't read: ${condition}`);
  for (const value of built.unreadableValues ?? []) problems.push(`a value it can't read: ${value}`);
  for (const preset of built.defaultMismatches ?? [])
    problems.push(`${preset} takes other presets once its default print is mended`);
  // A copy can save the designer's layer height and other settings over its print's: a filament's condition on prints
  // may read the print's notes alone, which a copy keeps, or the filament it names could be one the print doesn't take.
  for (const [name, filament] of Object.entries(built.filaments ?? {})) {
    const others = conditionReads(filament.printsCondition).filter((variable) => variable !== "notes");
    if (others.length)
      problems.push(`filament ${name}'s condition on prints reads ${others.join(", ")}, which a copy may change`);
  }
  // Every printer by its first nozzle's size, which the backend looks it up by.
  for (const printer of built.printers ?? [])
    if (printer.nozzle === null) problems.push(`${printer.preset} saves no nozzle size`);
  for (const [model, nozzles] of Object.entries(REQUIRED))
    for (const nozzle of nozzles) {
      // The one the backend picks (eufyPrinter): the first of the model's within a millionth of the nozzle.
      const printer = built.printers.find(
        (p) => p.model === model && Math.abs(Number(p.nozzle) - Number(nozzle)) < 1e-6,
      );
      if (!printer) problems.push(`no ${model} ${nozzle} mm printer with prints`);
      else if (!Object.hasOwn(built.configs.printer.presets, printer.preset))
        problems.push(`no settings for ${printer.preset}`);
      else if (printer.defaultPrint !== null && !printer.prints.some((print) => print.name === printer.defaultPrint))
        problems.push(`no default print ${printer.defaultPrint} for ${printer.preset}`);
      // A default filament it names is one the catalogue has, as a copy carries its name.
      else if (printer.defaultFilament && !Object.hasOwn(built.filaments, printer.defaultFilament))
        problems.push(`no default filament ${printer.defaultFilament} for ${printer.preset}`);
      else {
        // The nozzle a copy names is the one its settings save, not the 0.4 a preset without one is taken for.
        // And that one alone: a copy prints with one extruder.
        const saved = { ...built.configs.printer.common, ...built.configs.printer.presets[printer.preset] };
        const diameters = String(saved.nozzle_diameter ?? "").split(",");
        if (diameters.length !== 1 || Number(diameters[0]) !== Number(nozzle))
          problems.push(`${printer.preset} doesn't save nozzle_diameter ${nozzle} alone`);
        // Its variant, which names the nozzle as eufyMake Studio's printers are told apart by, the same one.
        if (decimal(settingText(String(saved.printer_variant ?? "").trim())) !== Number(nozzle))
          problems.push(`${printer.preset} doesn't save printer_variant ${nozzle}`);
        // One the slicer loads: of a model, and in a variant of it, that the bundle declares.
        if ((built.undeclared ?? []).includes(printer.preset))
          problems.push(`${printer.preset} isn't of a model and variant the bundle declares`);
        // The heights a copy keeps the designer's within: without them every height would pass.
        const [min, max] = [decimal(saved.min_layer_height), decimal(saved.max_layer_height)];
        if (!(min > 0 && Number.isFinite(max) && max >= min))
          problems.push(`${printer.preset} doesn't save its min and max layer heights`);
        // The bed and height what's on a plate is checked against, and the copy prints on.
        if (!bedOf(printer.bed) || !(Number.isFinite(printer.height) && printer.height > 0))
          problems.push(`${printer.preset} doesn't save its bed_shape and max_print_height`);
      }
    }
  // The printer's technology, nozzle, layer heights, bed, who and which it is and its default presets (PrusaSlicer 2.5
  // keeps those to a printer preset) alone, and the print's layer height: a copy takes a print's settings over the
  // printer's, and a filament's over both.
  const alsoRefused = { print: [], filament: ["layer_height"] };
  const printerOnly = [
    "printer_technology",
    "nozzle_diameter",
    "min_layer_height",
    "max_layer_height",
    "bed_shape",
    "max_print_height",
    "printer_vendor",
    "printer_model",
    "printer_variant",
    "default_print_profile",
    "default_filament_profile",
  ];
  for (const kind of ["print", "filament"])
    for (const [name, settings] of Object.entries(built.configs[kind].presets))
      for (const key of [...printerOnly, ...alsoRefused[kind]])
        if (key in { ...built.configs[kind].common, ...settings }) problems.push(`${kind} ${name} saves ${key}`);
  for (const printer of built.printers) {
    // Each print at a height its printer prints, which a copy keeps where the project gives none it can.
    const saved = { ...built.configs.printer.common, ...built.configs.printer.presets[printer.preset] };
    const [min, max] = [decimal(saved.min_layer_height), decimal(saved.max_layer_height)];
    // Limits it doesn't save are a problem of their own, above, for the printers copies are made for.
    const limited = min > 0 && Number.isFinite(max) && max >= min;
    for (const print of printer.prints) {
      if (!(Number.isFinite(print.layerHeight) && print.layerHeight > 0))
        problems.push(`print ${print.name} has no layer height`);
      else if (limited && (print.layerHeight < min - 1e-9 || print.layerHeight > max + 1e-9))
        problems.push(`print ${print.name} is ${print.layerHeight} mm high, outside ${printer.preset}'s ${min}-${max}`);
      if (!Object.hasOwn(built.configs.print.presets, print.name)) problems.push(`no settings for print ${print.name}`);
      for (const f of print.filaments)
        if (!Object.hasOwn(built.filaments, f) || !Object.hasOwn(built.configs.filament.presets, f))
          problems.push(`no settings for filament ${f}`);
    }
  }
  return [...new Set(problems)];
}

/** Writes a file whole or not at all: a write cut short (a full disk) leaves the one already there. */
export function writeWhole(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function main() {
  const input = process.argv[2];
  if (!input) {
    console.error("Usage: npm run printers:eufystudio3d -- <eufyMake Studio 3D.app or its Anker-ini folder>");
    process.exit(1);
  }
  const dir = bundleDir(path.resolve(input));
  const { missing, cycles, unreadable, unreadableValues, defaultMismatches, undeclared, ...built } = buildPresets(dir);
  // A bundle missing what the backend needs leaves the catalogue as it is.
  const problems = catalogueProblems({ ...built, cycles, unreadable, unreadableValues, defaultMismatches, undeclared });
  if (problems.length) {
    console.error(`Not written, the bundle lacks: ${problems.join("; ")}`);
    process.exit(1);
  }
  const version = appVersion(path.resolve(input));
  const out = {
    $comment:
      "eufyMake Studio 3D's presets for the AnkerMake printers, written by scripts/printers/eufystudio3d.mjs from its " +
      "installer's bundle: don't edit it here. eufyMake Studio is PrusaSlicer's, licensed AGPL-3.0.",
    app: "eufyMake Studio 3D",
    version,
    ...built,
  };
  writeWhole(OUT, `${JSON.stringify(out, null, 1)}\n`);
  const count = (kind) => Object.keys(built.configs[kind].presets).length;
  console.log(
    `Wrote ${path.relative(ROOT, OUT)}: ${count("printer")} printers, ${count("print")} print and ` +
      `${count("filament")} filament presets (eufyMake Studio 3D ${version ?? "?"}, config ${built.configVersion}).`,
  );
  if (missing.length) console.log(`Presets the bundle inherits but doesn't have, left out: ${missing.join(", ")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
