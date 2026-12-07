// Writes lib/optionTypes.mjs from PrusaSlicer's and OrcaSlicer's own code at the release sources.json pins: the type
// each reads every option as, from the options PrintConfigDef declares (src/libslic3r/PrintConfig.cpp), the default
// of each option a printer preset holds (Preset::printer_options in src/libslic3r/Preset.cpp), as a preset file writes
// it, and the number each name of OrcaSlicer's lists of enums stands for (PrintConfig.hpp and the headers it includes);
// and the same of each other slicer of OrcaSlicer's format. Run it after bumping any of their refs:
//
//   node scripts/printers/option-types.mjs                       fetch each slicer's files from GitHub
//   node scripts/printers/option-types.mjs prusaslicer=<dir> orcaslicer=<dir> …   or read them from a copy of libslic3r

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// `lists`: how the slicer sizes a printer's per-extruder lists when it loads one: PrusaSlicer to its nozzles
// (Preset::normalize); OrcaSlicer to its extruder variants (extend_default_config_length), and to its nozzles too
// without single-extruder multi-material (Preset::normalize).
// `enumLists`: its placeholder parser gives a condition an item of a list of enums, as the number its name stands for
// (PrusaSlicer's reads none).
const SLICERS = [
  { id: "prusaslicer", prefix: "PRUSA", lists: "nozzles", enumLists: false },
  { id: "orcaslicer", prefix: "ORCA", lists: "variants", enumLists: true },
];
// Every other source of OrcaSlicer's format (Bambu Studio and the slicers built on either) is read with its own types,
// enum numbers, printer defaults and options it sizes to a printer's nozzles, written as <PREFIX>_OPTIONS and so on, the
// prefix from its id; and those it sizes to its extruder variants, where it has them (printer_options_with_variant_1).
const prefixOf = (id) => id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** The text with its comments blanked out, so a declaration that's commented out isn't read. */
function withoutComments(text) {
  let out = "";
  for (let i = 0; i < text.length;) {
    if (text[i] === '"' || text[i] === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== text[i]) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else out += text[i++];
  }
  return out;
}

/** The text with each string literal's characters blanked, so nothing inside one is taken for code. */
const outsideStrings = (text) =>
  text.replace(/'(?:[^'\\]|\\.)'|"(?:[^"\\]|\\.)*"/g, (s) => (s.startsWith('"') ? `"${" ".repeat(s.length - 2)}"` : s));

/** The arguments of the call or list whose "(" or "{" is at `open`, split at its top-level commas. */
function callArguments(text, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      if (--depth === 0) {
        const last = text.slice(start, i).trim();
        // A brace initialiser may end in a comma ({ 0.4, }); an empty argument anywhere else is still one.
        if (last || (args.length && c !== "}")) args.push(last);
        return args;
      }
    } else if (c === "," && depth === 1) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  throw new Error(`unclosed call at ${open}`);
}

const lastMatch = (text, re) => [...text.matchAll(re)].at(-1);
const lastWord = (text) => /(\w+)\W*$/.exec(text)?.[1];

/** The keys an `add(<key>, …)` declares, each with what the code around it binds its names to (a loop's variable, a
 *  lambda's parameters), read from the code before it; or null for one the printer and print presets the readers read
 *  never hold: the SLA support options made per prefix, and the overrides of other options a filament or an SLA
 *  material preset makes (filament_*, material_ow_*). */
function keysOf(expr, code, plain, at) {
  const literal = /^"([A-Za-z0-9_]+)"$/.exec(expr);
  if (literal) return [{ key: literal[1], bind: {} }];
  const perAxis = /^"([A-Za-z0-9_]+)"\s*\+\s*(\w+)\.name$/.exec(expr);
  if (perAxis) {
    // for (const AxisDefault &axis : axes) { … add("machine_max_feedrate_" + axis.name, …) }
    const axes = lastMatch(code.slice(0, at), /std::vector<AxisDefault>\s+axes\s*\{/g);
    if (!axes) throw new Error(`no axes before ${expr}`);
    // Each axis's fields by the struct's names; its name is the first.
    const struct = lastMatch(code.slice(0, at), /struct\s+AxisDefault\s*\{([\s\S]*?)\};/g);
    const fields = struct ? struct[1].split(";").map(lastWord).filter(Boolean) : ["name"];
    const variable = perAxis[2];
    return callArguments(code, axes.index + axes[0].length - 1).map((entry) => {
      const values = callArguments(entry, 0);
      const bind = Object.fromEntries(fields.map((field, i) => [`${variable}.${field}`, values[i]]));
      return { key: perAxis[1] + JSON.parse(bind[`${variable}.name`]), bind };
    });
  }
  if (/^prefix\s*\+\s*"/.test(expr) || /^(?:std::string\("[a-z_]+"\)\s*\+\s*)?opt_key$/.test(expr)) return null;
  // The version of a project's settings schema (Snapmaker Orca's), which a 3MF project holds and no preset does:
  // const ProjectSchemaDefinition& project_schema = ProjectSchemaRegistry::definition(); add(project_schema.config_key, …)
  const schema = /^(\w+)\.config_key$/.exec(expr);
  if (
    schema &&
    new RegExp(String.raw`\b${schema[1]}\s*=\s*ProjectSchemaRegistry::definition\(\)`).test(code.slice(0, at))
  )
    return null;
  if (/^[A-Za-z_]\w*$/.test(expr)) {
    const before = code.slice(0, at);
    // for (const char* key : {"a", "b"}) { … add(key, …) }
    const loop = lastMatch(before, new RegExp(String.raw`for\s*\([^:;()]*\b${expr}\s*:\s*\{([^{}]*)\}\s*\)`, "g"));
    // auto add_x = [this](const char *key, …) { … add(key, …) }; add_x("a", …);
    const lambda = lastMatch(
      before,
      new RegExp(String.raw`auto\s+(\w+)\s*=\s*\[[^\]]*\]\s*\(\s*const\s+char\s*\*\s*${expr}\b`, "g"),
    );
    if (lambda && (!loop || lambda.index > loop.index)) {
      const params = callArguments(code, code.indexOf("(", lambda.index + lambda[0].indexOf("]"))).map(lastWord);
      // Its calls, up to where a lambda of that name is made again.
      const next = new RegExp(String.raw`auto\s+${lambda[1]}\s*=`, "g");
      next.lastIndex = at;
      const end = next.exec(plain)?.index ?? plain.length;
      return [...plain.slice(at, end).matchAll(new RegExp(String.raw`\b${lambda[1]}\s*\(`, "g"))].map((m) => {
        const args = callArguments(code, at + m.index + m[0].length - 1);
        const bind = Object.fromEntries(params.map((param, i) => [param, args[i]]));
        const key = /^"([A-Za-z0-9_]+)"$/.exec(bind[expr] ?? "");
        if (!key) throw new Error(`${lambda[1]}(${args.join(", ")}): no key`);
        return { key: key[1], bind };
      });
    }
    if (loop) {
      // Each entry a key's literal, as keyList reads a list: one that isn't stops it, rather than leave that key out.
      const entries = loop[1].split(",").map((entry) => entry.trim());
      if (entries.at(-1) === "") entries.pop();
      return entries.map((entry) => {
        const key = /^"([A-Za-z0-9_]+)"$/.exec(entry)?.[1];
        if (!key) throw new Error(`for (… ${expr} : {…}): can't read the entry ${entry || "(empty)"}`);
        return { key, bind: {} };
      });
    }
  }
  throw new Error(`can't read the key of add(${expr}, …): teach option-types.mjs this declaration`);
}

/** `text` with the names a loop or lambda makes a declaration with replaced by what its call gives each (`bind`). */
const bound = (bind, text) =>
  Object.entries(bind)
    .toSorted(([a], [b]) => b.length - a.length)
    .reduce(
      (out, [name, value]) =>
        out.replace(new RegExp(String.raw`(?<![\w.])${name.replace(".", String.raw`\.`)}(?!\w)`, "g"), value),
      text,
    );

/** Each `add(<key>, <type>)` in PrintConfigDef's constructor, in order: the keys it declares, its type, and its code
 *  up to the next one, which sets its default. */
function declarations(source) {
  const text = withoutComments(source);
  const from = text.indexOf("PrintConfigDef::PrintConfigDef()");
  const to = text.indexOf("void PrintConfigDef::handle_legacy(");
  if (from < 0 || to < from) throw new Error("PrintConfigDef's declarations not found");
  const code = text.slice(from, to);
  // Calls are looked for outside strings, a tooltip's text included.
  const plain = outsideStrings(code);
  const calls = [...plain.matchAll(/\badd(?:_nullable)?\s*\(/g)];
  return calls.flatMap((m, i) => {
    const args = callArguments(code, m.index + m[0].length - 1);
    if (args.length !== 2) throw new Error(`add(${args.join(", ")}): not a key and a type`);
    const keys = keysOf(args[0], code, plain, m.index);
    if (!keys) return [];
    if (!/^co[A-Za-z]+$/.test(args[1])) throw new Error(`add(${args[0]}, ${args[1]}): no type`);
    if (!keys.length) throw new Error(`add(${args[0]}, …) declares nothing`);
    const end = i + 1 < calls.length ? calls[i + 1].index : code.length;
    return [{ keys, type: args[1], code: code.slice(m.index, end), plain: plain.slice(m.index, end) }];
  });
}

/** The options PrintConfigDef lets be nil, which the slicer makes a nullable option of (create_empty_option): those
 *  declared by add_nullable or marked `nullable = true`. Any other refuses a nil when it's loaded. */
export function nullableKeys(source) {
  const keys = new Set();
  for (const { keys: declared, plain } of declarations(source))
    if (/^add_nullable\b/.test(plain) || /\bnullable\s*=\s*true\b/.test(plain))
      for (const { key } of declared) keys.add(key);
  return [...keys];
}

/** Each option PrintConfigDef declares, by key: its type (coBool, coFloats, …). */
export function optionTypes(source) {
  const types = new Map();
  for (const { keys, type } of declarations(source))
    for (const { key } of keys) {
      if (types.has(key) && types.get(key) !== type)
        throw new Error(`${key} is declared as both ${types.get(key)} and ${type}`);
      types.set(key, type);
    }
  return types;
}

/** The options PrintConfigDef declares that handle_legacy drops (the set of keys it ignores, `ignore` or
 *  `PrintConfigDef_ignore`) all the same: a preset file's one, like a key it doesn't declare, is passed over before its
 *  value is read. */
export function droppedKeys(source) {
  const text = withoutComments(source);
  const from = text.indexOf("void PrintConfigDef::handle_legacy(");
  const name = from < 0 ? null : /\b(\w+)\.find\(\s*opt_key\s*\)\s*!=\s*\1\.end\(\)/.exec(text.slice(from))?.[1];
  const list =
    name && new RegExp(String.raw`\bstd::(?:unordered_)?set<std::string>\s+${name}\s*=\s*\{([^}]*)\}`).exec(text);
  if (!list) throw new Error("handle_legacy's ignore list not found");
  const declared = optionTypes(source);
  return [...new Set([...list[1].matchAll(/"([^"\\]*)"/g)].map((m) => m[1]))].filter((key) => declared.has(key));
}

/** The string constants the code defines (`constexpr const char* NAME = "text";`), by name. */
const stringConstants = (texts) =>
  new Map(
    texts.flatMap((text) =>
      [
        ...withoutComments(text).matchAll(
          /\b(?:constexpr|const)\s+(?:const\s+)?char\s*\*\s*(?:const\s+)?(\w+)\s*=\s*("(?:[^"\\]|\\.)*")\s*;/g,
        ),
      ].map((m) => [m[1], stringValue(m[2])]),
    ),
  );

// One entry of a keys map: its name, a literal or a constant, and its value, an enumerator (`X::y` too) or one cast to a
// number (`int(X::y)`), read as the enumerator's own name.
const ENUM_ENTRY =
  /^\{\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z_]\w*))\s*,\s*(?:(?:\w+\s*::\s*)*(\w+)|int\s*\(\s*(?:\w+\s*::\s*)*(\w+)\s*\))\s*\}$/;

/** Each enum's keys map (its s_keys_map_*), by the enum: the names, each with the value it stands for. A name is a
 *  literal or one of `constants`, a value an enumerator, as ENUM_ENTRY reads them; a map holding anything else (a name
 *  made by a call, a value worked out by a sum) is null, unread, rather than read without it. */
function enumKeys(text, constants = new Map()) {
  const maps = new Map();
  for (const m of text.matchAll(/\bs_keys_map_(\w+)\s*=?\s*\{([\s\S]*?)\};/g)) {
    const items = m[2].match(/\{[^{}]*\}/g) ?? [];
    const rest = m[2].replace(/\{[^{}]*\}/g, "");
    const entries = items.map((item) => {
      const e = ENUM_ENTRY.exec(item.trim());
      return e ? [e[1] ?? constants.get(e[2]), e[3] ?? e[4]] : [undefined];
    });
    const read = /^[\s,]*$/.test(rest) && entries.every(([name]) => name !== undefined);
    maps.set(m[1], read ? entries : null);
  }
  return maps;
}

/** Each enum's names by the value each stands for: where two share one, the one sorting last, as
 *  enum_names_from_keys_map leaves it, iterating a std::map. Values are compared by their numbers where `numbers`
 *  (enumConstants) has the enum, so an alias (`alias = first`) shares its value's name, else by the enumerator. An
 *  unread keys map's is null, and so is one naming a value whose number the header has but can't be read, which may
 *  be another's alias. */
function enumNames(text, constants, numbers = new Map()) {
  const enums = new Map();
  for (const [type, keys] of enumKeys(text, constants)) {
    const known = numbers.get(type);
    if (!keys || (known && keys.some(([, value]) => known.has(value) && typeof known.get(value) !== "number"))) {
      enums.set(type, null);
      continue;
    }
    const valueOf = (value) => (typeof known?.get(value) === "number" ? known.get(value) : value);
    const last = new Map();
    for (const [name, value] of keys) {
      const at = valueOf(value);
      if (!last.has(at) || last.get(at) < name) last.set(at, name);
    }
    const names = new Map(keys.map(([, value]) => [value, last.get(valueOf(value))]));
    // An enumerator the keys map doesn't name, of a value it does.
    for (const [value] of known ?? [])
      if (!names.has(value) && last.has(valueOf(value))) names.set(value, last.get(valueOf(value)));
    enums.set(type, names);
  }
  return enums;
}

/** An integer literal's value as C++ reads one: decimal, hexadecimal (0x), binary (0b) or octal (a leading 0), signed
 *  or not, with a suffix (u, l, ll); null for anything else. */
function integerLiteral(text) {
  const m = /^([+-]?)\s*(0[xX][\da-fA-F]+|0[bB][01]+|0[0-7]*|[1-9]\d*)(?:[uU](?:ll?|LL?)?|(?:ll?|LL?)[uU]?)?$/.exec(
    text,
  );
  if (!m) return null;
  const [, sign, digits] = m;
  const value = /^0[xX]/.test(digits)
    ? Number.parseInt(digits.slice(2), 16)
    : /^0[bB]/.test(digits)
      ? Number.parseInt(digits.slice(2), 2)
      : digits.startsWith("0")
        ? Number.parseInt(digits, 8)
        : Number(digits);
  return sign === "-" ? -value : value;
}

/** Each enum the headers define, with the number of each of its values: the one it's given (integerLiteral), an earlier
 *  value's, or one past the value before it. A value written another way (a sum) is unknown, as are the ones after it,
 *  and so is every value of an enum two headers define; each throws only where it's needed. */
function enumConstants(headers) {
  const enums = new Map();
  for (const header of headers)
    for (const m of withoutComments(header).matchAll(
      /\benum\s+(?:class\s+|struct\s+)?(\w+)\s*(?::[\w\s]+)?\{([^{}]*)\}/g,
    )) {
      const values = new Map();
      let next = 0;
      for (const item of m[2].split(",").map((s) => s.trim())) {
        const [, name, given] = /^(\w+)\s*(?:=\s*([\s\S]+))?$/.exec(item) ?? [];
        if (!name) continue;
        const value = given === undefined ? next : (integerLiteral(given.trim()) ?? values.get(given.trim()) ?? null);
        values.set(name, value);
        next = value === null ? null : value + 1;
      }
      enums.set(m[1], enums.has(m[1]) ? null : values);
    }
  return enums;
}

/** The number each name of each enum list stands for, by key, as OrcaSlicer's placeholder parser gives a condition one
 *  item of such a list. */
export function enumListValues(source, headers) {
  const keys = enumKeys(withoutComments(source), stringConstants([source, ...headers]));
  const constants = enumConstants(headers);
  const lists = new Map();
  for (const declaration of declarations(source)) {
    if (declaration.type !== "coEnums") continue;
    for (const { key, bind } of declaration.keys) {
      // Its enum, where a lambda it's declared in is given it too.
      const declared = /ConfigOptionEnum<(\w+)>::get_enum_values|set_enum<(\w+)>/.exec(bound(bind, declaration.code));
      const type = declared?.[1] ?? declared?.[2];
      const names = keys.get(type);
      const values = constants.get(type);
      if (values === null) throw new Error(`${key}: its enum ${type} is defined twice`);
      if (names === null) throw new Error(`${key}: can't read the names of ${type}`);
      if (!names || !values) throw new Error(`${key}: the values of its enum ${type} not found`);
      lists.set(
        key,
        names.map(([name, value]) => {
          if (typeof values.get(value) !== "number")
            throw new Error(`${key}: can't read the number of ${type}::${value}`);
          return [name, values.get(value)];
        }),
      );
    }
  }
  return lists;
}

/** The name an enum's value is written as: its type from `ConfigOptionEnum<T>`, its own `T::` or the declaration's
 *  keys map, else the only enum that has it. */
function enumName(value, type, enums, code) {
  const parts = value.replace(/\s+/g, "").split("::");
  const name = parts.at(-1);
  const own = parts.length > 1 ? parts.at(-2) : null;
  const declared = /ConfigOptionEnum<(\w+)>::get_enum_values|set_enum<(\w+)>/.exec(code);
  const candidates = [type, own, declared?.[1] ?? declared?.[2]].filter((t) => t && enums.has(t));
  if (candidates.length && !enums.get(candidates[0])) throw new Error(`can't read the names of ${candidates[0]}`);
  const found = candidates.length
    ? [enums.get(candidates[0])]
    : [...enums.values()].filter((names) => names?.has(name));
  if (found.length !== 1 || !found[0].has(name)) throw new Error(`no name for the enum value ${value}`);
  return found[0].get(name);
}

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?f?$/i;
const C_ESCAPES = { n: "\n", r: "\r", t: "\t", "\\": "\\", '"': '"', "'": "'", 0: "\0" };

/** A default's number as text. */
function numberText(value, nullable) {
  if (nullable && /nil_value\s*\(\s*\)$/.test(value)) return "nil";
  if (!NUMBER.test(value)) throw new Error(`${value}: not a number`);
  return String(Number(value.replace(/f$/i, "")));
}

/** A C++ string: its literals, run together, a translated one's, or one of `constants`. */
function stringValue(value, constants = new Map()) {
  const bare = value.replace(/^(?:L|_u8L|_L|u8)\s*\(([\s\S]*)\)$/, "$1").trim();
  if (/^std::string\s*\(\s*\)$/.test(bare)) return "";
  if (constants.has(bare)) return constants.get(bare);
  const parts = [...bare.matchAll(/"((?:[^"\\]|\\.)*)"/g)];
  if (!parts.length || bare.replace(/"(?:[^"\\]|\\.)*"/g, "").trim()) throw new Error(`${value}: not a string`);
  return parts.map((m) => m[1].replace(/\\(.)/g, (s, c) => C_ESCAPES[c] ?? c)).join("");
}

/** A string as a preset file writes one (escape_string_cstyle). */
const escapeString = (s) => s.replace(/[\\"\r\n]/g, (c) => ({ "\r": "\\r", "\n": "\\n" })[c] ?? `\\${c}`);

/** Strings as a preset file writes a list of them (escape_strings_cstyle): each bare, or quoted with escapes where it
 *  holds a blank, a semicolon, a quote, a backslash or a line break, or is the list's only one and empty. */
const escapeStrings = (list) =>
  list
    .map((s) =>
      /[ \t;\\"\r\n]/.test(s) || (list.length === 1 && !s)
        ? `"${s.replace(/[\\"\r\n]/g, (c) => ({ "\r": "\\r", "\n": "\\n" })[c] ?? `\\${c}`)}"`
        : s,
    )
    .join(";");

/** A `Vec2d(x, y)` as a preset file writes a point: `x,y` alone (ConfigOptionPoint::serialize), `XxY` in a list
 *  (ConfigOptionPoints::serialize). */
function pointText(value, separator = "x") {
  const m = /^Vec2d\s*\(([^,()]+),([^,()]+)\)$/.exec(value);
  if (!m) throw new Error(`${value}: not a point`);
  return `${numberText(m[1].trim())}${separator}${numberText(m[2].trim())}`;
}

/** An option's default, `new ConfigOption…(…)`, as a preset file writes its value; an empty list of numbers, which a
 *  preset file can't write (OrcaSlicer reads an empty text as one 0), as an empty array. A string may be one of
 *  `constants`. */
function defaultText(expr, type, enums, code, constants) {
  const m = /^new\s+ConfigOption(\w+?)(Nullable)?(?:<\s*(\w+)\s*>)?\s*[({]/.exec(expr);
  if (!m) throw new Error(`${expr}: not a default`);
  const [, kind, nullable, enumType] = m;
  const expected = { Enum: "coEnum", EnumsGeneric: "coEnums" }[kind] ?? `co${kind}`;
  if (expected !== type) throw new Error(`${expr}: a ${type}'s default`);
  let args = callArguments(expr, m[0].length - 1);
  // ConfigOptionFloats({ 1, 2 }) and the like.
  if (args.length === 1 && args[0].startsWith("{")) args = callArguments(args[0], 0);
  const enumValue = (value) => enumName(value, enumType, enums, code);
  const number = (value) => numberText(value, nullable);
  const bool = (value) => {
    if (!/^(?:true|false|0|1)$/.test(value)) throw new Error(`${value}: not true or false`);
    return value === "true" || value === "1" ? "1" : "0";
  };
  switch (kind) {
    case "Float":
    case "Int":
      return args.length ? number(args[0]) : "0";
    case "Bool":
      return args.length ? bool(args[0]) : "0";
    case "Percent":
      return `${args.length ? number(args[0]) : "0"}%`;
    case "FloatOrPercent":
      return `${number(args[0])}${args[1] && bool(args[1]) === "1" ? "%" : ""}`;
    case "String":
      return args.length ? escapeString(stringValue(args[0], constants)) : "";
    case "Point":
      return args.length ? pointText(args[0], ",") : "0,0";
    case "Enum":
      return enumValue(args[0]);
    case "Strings":
      return escapeStrings(args.map((arg) => stringValue(arg, constants)));
    case "Points":
      return args.map((arg) => pointText(arg)).join(",");
    case "PointsGroups":
      if (args.length) throw new Error(`${expr}: point groups`);
      return "";
    case "EnumsGeneric":
      return args.map(enumValue).join(",");
    case "Floats":
    case "Ints":
    case "Bools":
    case "Percents":
      if (!args.length) return [];
      return args
        .map((value) => (kind === "Bools" ? bool(value) : `${number(value)}${kind === "Percents" ? "%" : ""}`))
        .join(",");
    default:
      throw new Error(`${expr}: teach option-types.mjs this kind of default`);
  }
}

/** A `static std::vector<std::string> <name> { … }` list's keys, each a literal: any other entry (a constant, say)
 *  stops it, so that no key is left out unseen. */
function keyList(text, name) {
  const m = new RegExp(String.raw`\b${name}\s*=?\s*\{([^{}]*)\}`).exec(text);
  if (!m) throw new Error(`${name} not found`);
  const entries = m[1].split(",").map((entry) => entry.trim());
  // A trailing comma leaves an empty last entry.
  if (entries.at(-1) === "") entries.pop();
  return entries.map((entry) => {
    const key = /^"([A-Za-z0-9_]+)"$/.exec(entry)?.[1];
    if (!key) throw new Error(`${name}: can't read the entry ${entry || "(empty)"}`);
    return key;
  });
}

/** The options a printer preset holds (Preset::printer_options): each one's default as a preset file writes it, by key,
 *  and those sized to its nozzles (PrintConfigDef's extruder option keys). `headers` (PrintConfig.hpp) may define the
 *  string constants an enum's names are given as. */
export function printerDefaults(source, presetSource, headers = []) {
  const text = withoutComments(source);
  const presets = withoutComments(presetSource);
  const extruderKeys = keyList(text, "m_extruder_option_keys");
  const wanted = new Set([
    ...keyList(presets, "s_Preset_printer_options"),
    ...keyList(presets, "s_Preset_machine_limits_options"),
    ...extruderKeys,
  ]);
  const constants = stringConstants([source, ...headers]);
  const enums = enumNames(text, constants, enumConstants(headers));
  const defaults = new Map();
  for (const declaration of declarations(source))
    for (const { key, bind } of declaration.keys) {
      if (!wanted.has(key)) continue;
      const sets = [...declaration.plain.matchAll(/\bset_default_value\s*\(/g)];
      if (sets.length !== 1) throw new Error(`${key}: ${sets.length} defaults`);
      // What a loop or lambda gives the names it's made with, in its default and in the code naming its enum.
      const expr = bound(bind, callArguments(declaration.code, sets[0].index + sets[0][0].length - 1)[0]);
      try {
        defaults.set(key, defaultText(expr, declaration.type, enums, bound(bind, declaration.code), constants));
      } catch (err) {
        throw new Error(`${key}: ${err.message}`);
      }
    }
  const missing = [...wanted].filter((key) => !defaults.has(key));
  if (missing.length) throw new Error(`printer options PrintConfigDef doesn't declare: ${missing.join(", ")}`);
  return { defaults, extruderKeys };
}

/** A slicer's printer options it sizes to the extruder variants (printer_options_with_variant_1) and to twice as many
 *  (printer_options_with_variant_2, the machine limits). A printer option it sizes to a print's or a filament's variants
 *  instead, which a printer preset doesn't have, stops it. */
export function variantKeys(source, printerKeys) {
  const text = withoutComments(source);
  const others = new Set([
    ...keyList(text, "print_options_with_variant"),
    ...keyList(text, "filament_options_with_variant"),
  ]);
  const sized = printerKeys.filter((key) => others.has(key));
  if (sized.length) throw new Error(`printer options sized to a print's or a filament's variants: ${sized.join(", ")}`);
  // Sets, which hold a key once however often it's written.
  const set = (name) => [...new Set(keyList(text, name))];
  const [variant, pair] = [set("printer_options_with_variant_1"), set("printer_options_with_variant_2")];
  // One in both would be sized twice over.
  const both = variant.filter((key) => pair.includes(key));
  if (both.length)
    throw new Error(`printer options sized to the extruder variants and to twice them: ${both.join(", ")}`);
  return { variant, pair };
}

/** Words wrapped into lines of at most `width`, each indented. */
function wrap(words, width = 118, indent = "  ") {
  const lines = [];
  let line = "";
  for (const word of words) {
    if (line && indent.length + line.length + 1 + word.length > width) {
      lines.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(indent + line);
  return lines.join("\n");
}

/** The `export const <PREFIX>_PRINTER_DEFAULTS` of a slicer's printer defaults, by key, in key order. */
const defaultsBlock = (prefix, label, defaults) =>
  `/** ${label}'s defaults of the ${defaults.size} options a printer preset holds. */\nexport const ${prefix}_PRINTER_DEFAULTS = {\n${[
    ...defaults,
  ]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `  ${key}: ${Array.isArray(value) ? "[]" : quoted(value)},`)
    .join("\n")}\n};`;

/** A string as prettier writes it: in double quotes, unless it holds more of them than single ones. */
function quoted(s) {
  const json = JSON.stringify(s);
  const doubles = (s.match(/"/g) ?? []).length;
  const singles = (s.match(/'/g) ?? []).length;
  return doubles > singles ? `'${json.slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'` : json;
}

async function read(given, source, file) {
  if (given) return readFileSync(path.join(given, file), "utf8");
  const url = `https://raw.githubusercontent.com/${source.repo}/${source.ref}/src/libslic3r/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

/** What a slicer's tables are read from, `readFile` giving each file of its src/libslic3r by name: PrintConfig.cpp,
 *  Preset.cpp, and PrintConfig.hpp with the headers beside it that it includes, where its enums and the constants
 *  naming their values are defined, read alike for its defaults and its lists of enums. */
export async function slicerTables(readFile) {
  const config = await readFile("PrintConfig.cpp");
  const preset = await readFile("Preset.cpp");
  const header = await readFile("PrintConfig.hpp");
  const included = [...withoutComments(header).matchAll(/^\s*#include\s+"([\w.]+)"/gm)].map((m) => m[1]);
  const headers = [header, ...(await Promise.all(included.map((file) => readFile(file))))];
  return { config, headers, types: optionTypes(config), ...printerDefaults(config, preset, headers) };
}

async function main() {
  const { sources } = JSON.parse(readFileSync(path.join(HERE, "sources.json"), "utf8"));
  const given = Object.fromEntries(process.argv.slice(2).map((arg) => arg.split(/=(.*)/s).slice(0, 2)));
  const blocks = [];
  const forks = sources
    .filter(({ id, format }) => format === "orca" && !SLICERS.some((s) => s.id === id))
    .map(({ id }) => ({ id, prefix: prefixOf(id), lists: "nozzles", enumLists: true }));
  const slicers = [...SLICERS, ...forks];
  for (const slicer of slicers) {
    const { id, prefix, enumLists } = slicer;
    const source = sources.find((s) => s.id === id);
    const { config, headers, types, defaults, extruderKeys } = await slicerTables((file) =>
      read(given[id], source, file),
    );
    // A fork sizes some of them to its extruder variants where it has any.
    if (slicer.lists === "nozzles" && /\bprinter_options_with_variant_1\b/.test(withoutComments(config)))
      slicer.lists = "variants";
    const sizing = slicer.lists;
    const byType = new Map();
    for (const [key, type] of [...types].toSorted(([a], [b]) => a.localeCompare(b)))
      byType.set(type, [...(byType.get(type) ?? []), key]);
    const groups = [...byType]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([type, keys]) => `  ${type}: \`\n${wrap(keys, 118, "    ")}\n  \`,`);
    const label = `${source.name} ${source.ref}`;
    blocks.push(
      `/** ${label}'s ${types.size}. */\nexport const ${prefix}_OPTIONS = table({\n${groups.join("\n")}\n});`,
      defaultsBlock(prefix, label, defaults),
    );
    if (enumLists) {
      const lists = [...enumListValues(config, headers)].toSorted(([a], [b]) => a.localeCompare(b));
      const name = (s) => (/^[A-Za-z_$][\w$]*$/.test(s) ? s : JSON.stringify(s));
      blocks.push(
        `/** The number each name of ${label}'s lists of enums stands for, by key. */\nexport const ${prefix}_ENUM_VALUES = {\n${lists
          .map(([key, names]) => `  ${key}: {\n${names.map(([n, v]) => `    ${name(n)}: ${v},`).join("\n")}\n  },`)
          .join("\n")}\n};`,
      );
    }
    const keyWords = (name, doc, keys) =>
      `/** ${doc} */\nexport const ${prefix}_${name} = ${
        keys.length ? `words(\`\n${wrap(keys.toSorted(), 118, "  ")}\n\`)` : "[]"
      };`;
    blocks.push(
      keyWords(
        "NULLABLE_KEYS",
        `The options ${label} lets be nil, and refuses a nil in any other.`,
        nullableKeys(config),
      ),
    );
    blocks.push(
      keyWords(
        "DROPPED_KEYS",
        `The options ${label} declares and drops from a preset file all the same (handle_legacy).`,
        droppedKeys(config),
      ),
    );
    if (sizing)
      blocks.push(keyWords("EXTRUDER_KEYS", `The options ${label} sizes to a printer's nozzles.`, extruderKeys));
    if (sizing === "variants") {
      const { variant, pair } = variantKeys(config, [...defaults.keys()]);
      blocks.push(
        keyWords("VARIANT_KEYS", `The options ${label} sizes to a printer's extruder variants.`, variant),
        keyWords("VARIANT_PAIR_KEYS", `The options ${label} sizes to twice a printer's extruder variants.`, pair),
      );
    }
    console.log(`${label}: ${types.size} options, ${defaults.size} printer defaults`);
  }
  blocks.push(
    `/** Each slicer's tables, by its id in sources.json. */\nexport const SLICER_TABLES = {\n${slicers
      .map(({ id, prefix, lists, enumLists }) =>
        [
          `  ${/^[A-Za-z_$][\w$]*$/.test(id) ? id : JSON.stringify(id)}: {`,
          `    options: ${prefix}_OPTIONS,`,
          `    printerDefaults: ${prefix}_PRINTER_DEFAULTS,`,
          `    nullableKeys: ${prefix}_NULLABLE_KEYS,`,
          `    droppedKeys: ${prefix}_DROPPED_KEYS,`,
          ...(lists ? [`    extruderKeys: ${prefix}_EXTRUDER_KEYS,`] : []),
          ...(lists === "variants"
            ? [`    variantKeys: ${prefix}_VARIANT_KEYS,`, `    variantPairKeys: ${prefix}_VARIANT_PAIR_KEYS,`]
            : []),
          ...(enumLists ? [`    enumValues: ${prefix}_ENUM_VALUES,`] : []),
          "  },",
        ].join("\n"),
      )
      .join("\n")}\n};`,
  );
  const out = `// Generated by scripts/printers/option-types.mjs from each slicer's PrintConfig.cpp, Preset.cpp and PrintConfig.hpp at
// the release sources.json pins: don't edit it, run that again after bumping one. Each option the slicer knows, by key:
// the type it reads it as; the default of each option a printer preset holds, as a preset file writes it; the options
// it lets be nil, and those it drops from a preset file all the same; the number each name of a list of enums stands
// for, where a condition reads one; the options it sizes
// to a printer's nozzles; and those it sizes to its extruder variants, where it has them.

const words = (text) => text.trim().split(/\\s+/);
const table = (groups) =>
  new Map(Object.entries(groups).flatMap(([type, keys]) => words(keys).map((key) => [key, type])));

${blocks.join("\n\n")}
`;
  writeFileSync(path.join(HERE, "lib", "optionTypes.mjs"), out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
