// Writes lib/optionTypes.mjs: the type PrusaSlicer and OrcaSlicer read each option as, from the options their
// PrintConfigDef declares in src/libslic3r/PrintConfig.cpp at the release sources.json pins. Run it after bumping
// either one's ref:
//
//   node scripts/printers/option-types.mjs                 fetch each PrintConfig.cpp from GitHub
//   node scripts/printers/option-types.mjs prusaslicer=<file> orcaslicer=<file>   or read a copy

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SLICERS = [
  { id: "prusaslicer", name: "PRUSA_OPTIONS" },
  { id: "orcaslicer", name: "ORCA_OPTIONS" },
];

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

/** The arguments of the call whose "(" is at `open`, split at its top-level commas. */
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
        args.push(text.slice(start, i).trim());
        return args;
      }
    } else if (c === "," && depth === 1) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  throw new Error(`unclosed call at ${open}`);
}

const literals = (text) => [...text.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]);
const lastMatch = (text, re) => [...text.matchAll(re)].at(-1);

/** The keys an `add(<key>, …)` declares, read from the code before it, or null for one the printer and print presets
 *  the readers read never hold: the SLA support options made per prefix, and the overrides of other options a filament
 *  or an SLA material preset makes (filament_*, material_ow_*). */
function keysOf(expr, code, at) {
  const literal = /^"([A-Za-z0-9_]+)"$/.exec(expr);
  if (literal) return [literal[1]];
  const perAxis = /^"([A-Za-z0-9_]+)"\s*\+\s*axis\.name$/.exec(expr);
  if (perAxis) {
    const axes = lastMatch(code.slice(0, at), /std::vector<AxisDefault>\s+axes\s*\{([\s\S]*?)\};/g);
    if (!axes) throw new Error(`no axes before ${expr}`);
    return [...axes[1].matchAll(/\{\s*"([a-z]+)"\s*,/g)].map((m) => perAxis[1] + m[1]);
  }
  if (/^prefix\s*\+\s*"/.test(expr) || /^(?:std::string\("[a-z_]+"\)\s*\+\s*)?opt_key$/.test(expr)) return null;
  if (/^[A-Za-z_]\w*$/.test(expr)) {
    const before = code.slice(0, at);
    // for (const char* key : {"a", "b"}) { … add(key, …) }
    const loop = lastMatch(before, new RegExp(String.raw`for\s*\([^:;()]*\b${expr}\s*:\s*\{([^{}]*)\}\s*\)`, "g"));
    // auto add_x = [this](const char *key, …) { … add(key, …) }; add_x("a", …);
    const lambda = lastMatch(
      before,
      new RegExp(String.raw`auto\s+(\w+)\s*=\s*\[[^\]]*\]\s*\(\s*const\s+char\s*\*\s*${expr}\b`, "g"),
    );
    if (lambda && (!loop || lambda.index > loop.index))
      return [...code.slice(at).matchAll(new RegExp(String.raw`\b${lambda[1]}\s*\(\s*"([A-Za-z0-9_]+)"`, "g"))].map(
        (m) => m[1],
      );
    if (loop) return literals(loop[1]);
  }
  throw new Error(`can't read the key of add(${expr}, …): teach option-types.mjs this declaration`);
}

/** Each option PrintConfigDef declares, by key: its type (coBool, coFloats, …). */
export function optionTypes(source) {
  const text = withoutComments(source);
  const from = text.indexOf("PrintConfigDef::PrintConfigDef()");
  const to = text.indexOf("void PrintConfigDef::handle_legacy(");
  if (from < 0 || to < from) throw new Error("PrintConfigDef's declarations not found");
  const code = text.slice(from, to);
  // Calls are looked for outside strings, a tooltip's text included.
  const outsideStrings = code.replace(/'(?:[^'\\]|\\.)'|"(?:[^"\\]|\\.)*"/g, (s) =>
    s.startsWith('"') ? `"${" ".repeat(s.length - 2)}"` : s,
  );
  const types = new Map();
  for (const m of outsideStrings.matchAll(/\badd(?:_nullable)?\s*\(/g)) {
    const args = callArguments(code, m.index + m[0].length - 1);
    if (args.length !== 2) throw new Error(`add(${args.join(", ")}): not a key and a type`);
    const keys = keysOf(args[0], code, m.index);
    if (!keys) continue;
    if (!/^co[A-Za-z]+$/.test(args[1])) throw new Error(`add(${args[0]}, ${args[1]}): no type`);
    if (!keys.length) throw new Error(`add(${args[0]}, …) declares nothing`);
    for (const key of keys) {
      if (types.has(key) && types.get(key) !== args[1])
        throw new Error(`${key} is declared as both ${types.get(key)} and ${args[1]}`);
      types.set(key, args[1]);
    }
  }
  return types;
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

async function main() {
  const { sources } = JSON.parse(readFileSync(path.join(HERE, "sources.json"), "utf8"));
  const given = Object.fromEntries(process.argv.slice(2).map((arg) => arg.split(/=(.*)/s).slice(0, 2)));
  const blocks = [];
  for (const { id, name } of SLICERS) {
    const source = sources.find((s) => s.id === id);
    let text;
    if (given[id]) text = readFileSync(given[id], "utf8");
    else {
      const url = `https://raw.githubusercontent.com/${source.repo}/${source.ref}/src/libslic3r/PrintConfig.cpp`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      text = await res.text();
    }
    const types = optionTypes(text);
    const byType = new Map();
    for (const [key, type] of [...types].toSorted(([a], [b]) => a.localeCompare(b)))
      byType.set(type, [...(byType.get(type) ?? []), key]);
    const groups = [...byType]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([type, keys]) => `  ${type}: \`\n${wrap(keys, 118, "    ")}\n  \`,`);
    blocks.push(
      `/** ${source.name} ${source.ref}'s ${types.size}. */\nexport const ${name} = table({\n${groups.join("\n")}\n});`,
    );
    console.log(`${source.name} ${source.ref}: ${types.size} options`);
  }
  const out = `// Generated by scripts/printers/option-types.mjs from each slicer's PrintConfig.cpp at the release sources.json pins:
// don't edit it, run that again after bumping one. Each option the slicer knows, by key: the type it reads it as.

const table = (groups) =>
  new Map(
    Object.entries(groups).flatMap(([type, keys]) =>
      keys
        .trim()
        .split(/\\s+/)
        .map((key) => [key, type]),
    ),
  );

${blocks.join("\n\n")}
`;
  writeFileSync(path.join(HERE, "lib", "optionTypes.mjs"), out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
