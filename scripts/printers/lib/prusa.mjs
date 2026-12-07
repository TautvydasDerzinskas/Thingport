// The FFF printers of PrusaSlicer's vendor bundles (resources/profiles/<Vendor>.ini): [printer_model:ID] sections
// name the printers, [printer:Name] presets their nozzle variants and [print:Name] presets the processes. A preset
// named *like this* is abstract; `inherits` may list several parents ("a; b"), applied in order, then its own keys.
// A print preset fits a printer by its compatible_printers list or its compatible_printers_condition.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Condition, holdsNil, optionValue, prusaBool, slicerPoints } from "./condition.mjs";
import { bedGeometry, nozzleName } from "./geometry.mjs";
import { PRUSA_EXTRUDER_KEYS, PRUSA_NULLABLE_KEYS, PRUSA_OPTIONS, PRUSA_PRINTER_DEFAULTS } from "./optionTypes.mjs";

// How PrusaSlicer reads a condition: its option types, the count of extruders it gives one as a whole number, and its
// stricter indexing.
const NULLABLE = new Set(PRUSA_NULLABLE_KEYS);
/** Whether a setting holds a nil PrusaSlicer refuses, its option not one that may be nil: loading the bundle fails. */
const refusedNil = (key, raw) => !NULLABLE.has(key) && holdsNil(PRUSA_OPTIONS.get(key), String(raw));
const RULES = { types: new Map([...PRUSA_OPTIONS, ["num_extruders", "coInt"]]), prusa: true };

function parseIni(text) {
  const sections = [];
  let current = null;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      const body = line.slice(1, -1);
      const at = body.indexOf(":");
      current = {
        kind: (at < 0 ? body : body.slice(0, at)).trim(),
        name: at < 0 ? "" : body.slice(at + 1).trim(),
        keys: {},
      };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf("=");
    if (!current || eq < 0) continue;
    current.keys[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

/** Each kind's presets with their inheritance applied, by name. */
function resolveAll(sections) {
  const byKind = new Map();
  for (const s of sections) {
    if (!byKind.has(s.kind)) byKind.set(s.kind, new Map());
    byKind.get(s.kind).set(s.name, s.keys);
  }
  const out = new Map();
  for (const [kind, items] of byKind) {
    const cache = new Map();
    const resolve = (name, seen = new Set()) => {
      if (cache.has(name)) return cache.get(name);
      const own = items.get(name);
      if (!own) return null;
      const merged = {};
      for (const parent of (own.inherits ?? "")
        .split(";")
        .map((x) => x.trim())
        .filter(Boolean)) {
        if (seen.has(parent)) continue;
        Object.assign(merged, resolve(parent, new Set(seen).add(name)) ?? {});
      }
      // A nil PrusaSlicer refuses, which fails the bundle (said where it's read), passed over: the inherited one left.
      for (const [k, v] of Object.entries(own)) if (k !== "inherits" && !refusedNil(k, v)) merged[k] = v;
      cache.set(name, merged);
      return merged;
    };
    out.set(kind, new Map([...items.keys()].map((name) => [name, resolve(name)])));
  }
  return out;
}

const isAbstract = (name) => name.startsWith("*") && name.endsWith("*");
const unquote = (s) => {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  try {
    return JSON.parse(s);
  } catch {
    return s.slice(1, -1);
  }
};
/** A printer setting as a condition reads it, by the type PrusaSlicer reads its option as (optionValue); undefined
 *  where a condition gets nothing it can read. A key PrusaSlicer doesn't know as a condition is likeliest to read it:
 *  numbers (a list of them item by item) where each is one, its text otherwise. */
function settingValue(key, raw) {
  const text = String(raw).trim();
  const type = PRUSA_OPTIONS.get(key);
  // As a system bundle loads it: `enabled` is true, `true` isn't (prusaBool).
  if (type === "coBool" || type === "coBools") return prusaBool(type, text, PRUSA_PRINTER_DEFAULTS[key] === "1");
  if (type) return optionValue(type, key, text, "prusa");
  const items = text.split(",").map((item) => item.trim());
  if (text && items.every((item) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(item)))
    return items.length > 1 ? items.map(Number) : Number(items[0]);
  return unquote(text);
}

/** `"a"; "b"` (or a bare `a`) as its names. */
const quotedList = (s) => {
  const quoted = [...String(s ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  return quoted.length ? quoted : String(s ?? "").trim() ? [String(s).trim()] : [];
};

export function readPrusaProfiles(sourceDir) {
  const profiles = path.join(sourceDir, "resources", "profiles");
  const result = { vendors: [], problems: [] };
  for (const bundle of readdirSync(profiles)
    .filter((f) => f.endsWith(".ini"))
    .sort()) {
    const vendorDir = bundle.slice(0, -4);
    const sections = parseIni(readFileSync(path.join(profiles, bundle), "utf8"));
    const vendor = sections.find((s) => s.kind === "vendor")?.keys ?? {};
    const resolved = resolveAll(sections);
    // A nil PrusaSlicer refuses fails the whole bundle there: said, and passed over (the default left) here.
    for (const s of sections) {
      const nils = Object.entries(s.keys).filter(([k, v]) => refusedNil(k, v));
      if (nils.length)
        result.problems.push(
          `${bundle}: ${s.kind} ${s.name} gives ${nils.map(([k]) => k).join(", ")} nil, which fails the bundle`,
        );
    }

    const models = new Map();
    for (const s of sections) {
      if (s.kind !== "printer_model" || (s.keys.technology ?? "FFF") !== "FFF") continue;
      const cover = path.join(profiles, vendorDir, `${s.name}_thumbnail.png`);
      models.set(s.name, {
        name: (s.keys.name ?? s.name).replace(/&&/g, "&"),
        modelId: s.name,
        family: s.keys.family ?? null,
        cover: existsSync(cover) ? cover : null,
        variants: [],
      });
    }

    const prints = [...(resolved.get("print") ?? new Map())].filter(([name]) => !isAbstract(name));
    const conditions = new Map();
    for (const [name, keys] of prints) {
      const raw = keys.compatible_printers_condition?.trim() ?? "";
      if (!raw) continue;
      // Read as the slicer reads the setting, as text with its escapes (unescape_string_cstyle), then parsed.
      const text = optionValue("coString", "compatible_printers_condition", raw, "prusa");
      if (text === undefined) {
        result.problems.push(`${bundle}: condition of ${name} not read: it ends in a lone backslash`);
        continue;
      }
      try {
        // Its quotes kept: a condition in quotes is text, not true or false, as the slicer reads it.
        conditions.set(name, new Condition(text));
      } catch (err) {
        result.problems.push(`${bundle}: condition of ${name} not read: ${err.message}`);
      }
    }

    for (const [name, keys] of resolved.get("printer") ?? new Map()) {
      if (isAbstract(name)) continue;
      const get = (k) => (keys[k] == null || keys[k] === "" ? PRUSA_PRINTER_DEFAULTS[k] : keys[k]);
      if (get("printer_technology") !== "FFF") continue;
      const model = models.get(keys.printer_model);
      if (!model) continue;
      // Every setting the printer gives, and the slicer's default for each other one a printer preset holds, as a
      // condition reads them, so a condition reading one isn't refused; but only those a printer preset holds, as the
      // slicer removes the others from one (remove_invalid_keys).
      const settings = Object.fromEntries(
        Object.entries({ ...PRUSA_PRINTER_DEFAULTS, ...keys })
          .filter(([k]) => Object.hasOwn(PRUSA_PRINTER_DEFAULTS, k))
          .map(([k, v]) => [k, settingValue(k, v)])
          .filter(([, v]) => v !== undefined),
      );
      const sizes = settings.nozzle_diameter;
      // Each per-extruder list one item per nozzle, as the slicer makes it when it loads the preset (Preset::normalize):
      // cut, or grown with its first item (ConfigOptionVector::resize), or its default's first where it has none. But
      // default_filament_profile, which set_num_extruders leaves as the printer gives it.
      for (const key of PRUSA_EXTRUDER_KEYS) {
        const list = settings[key];
        if (key === "default_filament_profile" || !Array.isArray(list)) continue;
        const fill = list.length ? list[0] : settingValue(key, PRUSA_PRINTER_DEFAULTS[key])?.[0];
        settings[key] = Array.from({ length: sizes.length }, (_, i) => (i < list.length ? list[i] : fill));
      }
      // One per nozzle size, as the slicer counts them; never fewer than one.
      const extruders = Math.max(1, sizes.length);
      // Its notes, model and variant among the settings, unescaped as the slicer reads them.
      const env = {
        ...settings,
        // As many as it has sizes, as the slicer gives a condition (Preset.cpp): none for an empty list.
        num_extruders: sizes.length,
        printer_technology: "FFF",
        // The preset's own name, which the slicer gives a condition too (Preset.cpp).
        printer_preset: name,
      };
      const fits = [];
      for (const [printName, printKeys] of prints) {
        const listed = (printKeys.compatible_printers ?? "")
          .split(/;|"\s+"/)
          .map((x) => x.trim().replace(/^"|"$/g, ""))
          .filter(Boolean);
        if (listed.length) {
          if (listed.includes(name)) fits.push(printName);
          continue;
        }
        const condition = conditions.get(printName);
        if (!condition) {
          if (!printKeys.compatible_printers_condition?.trim()) fits.push(printName);
          continue;
        }
        try {
          if (condition.test(env, RULES)) fits.push(printName);
        } catch {
          // An unknown variable: not taken as compatible.
        }
      }
      model.variants.push({
        preset: name,
        // Its variant as its conditions read it (`0\\.6` is 0.6) where that says a size ("0.6", "HF0.4"), else its first
        // nozzle's ("HS"), where that's a size (-0.4mm and 1e309 aren't: nozzleName).
        nozzle: (nozzleName(settings.printer_variant) && settings.printer_variant) || nozzleName(sizes[0]),
        extruders,
        // Its corners as its conditions read them (`250mmx0` is 250,0), from the same text.
        bed: bedGeometry(slicerPoints(String(keys.bed_shape ?? PRUSA_PRINTER_DEFAULTS.bed_shape).trim())),
        exclude: null,
        extruderBeds: null,
        // As its conditions read it (`250mm` is 250): the default where it's left out, none where it's blank or
        // unreadable, as a condition reading it is refused then, or isn't a height (-1mm).
        height:
          settings.max_print_height > 0 && Number.isFinite(settings.max_print_height)
            ? settings.max_print_height
            : null,
        gcodeFlavor: get("gcode_flavor"),
        // As its conditions read it.
        relativeE: settings.use_relative_e_distances === true,
        structure: null,
        // As the slicer reads the name (`Fine\\ PLA` is Fine PLA), which its prints go by.
        defaultProcess: settings.default_print_profile || null,
        processes: fits
          .map((p) => ({
            name: p,
            layerHeight: Number(resolved.get("print").get(p).layer_height) || null,
          }))
          .sort((a, b) => (a.layerHeight ?? 0) - (b.layerHeight ?? 0) || a.name.localeCompare(b.name)),
        multiMaterial: env.single_extruder_multi_material && extruders > 1 ? ["single-extruder multi-material"] : [],
        renamedFrom: quotedList(keys.renamed_from),
      });
    }

    result.vendors.push({
      dir: vendorDir,
      name: vendor.name ?? vendorDir,
      version: vendor.config_version ?? null,
      models: [...models.values()].filter((m) => m.variants.length),
    });
  }
  return { ...result, devices: {} };
}
