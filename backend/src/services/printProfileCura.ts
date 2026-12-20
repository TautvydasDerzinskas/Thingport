// What a Cura project (its Cura/ folder) says of the print it's set up for. Cura keeps each setting in a stack of
// containers, the user's changes first and the printer's definition last, and the first that sets one decides it; an
// extruder's stack falls back to the printer's. Cura writes every container of both stacks, the definitions whole, with
// what they take from Cura's own base folded in. A value that's a formula ("=layer_height * 2") needs Cura to work out,
// so it stays unknown. A UCP (Cura 5.7 on) also has the settings it shares, worked out (user-settings.json), which win.

import type { ProfileFileFacts, ProfileFilePlate } from "./printProfileFile";
import { percentText, rounded, settingCount, text } from "./printProfileFacts";

type Read = (entry: string, limit: number) => Promise<string | null>;
type Value = string | number | boolean;
/** A container's settings, by key; a formula keeps its leading "=". */
type Container = Map<string, Value>;
type Stack = { containers: Container[] };

const STACK_LIMIT = 1024 * 1024;
const CONTAINER_LIMIT = 16 * 1024 * 1024;
// A stack has 8 (Cura's GlobalStack and ExtruderStack); a printer up to 8 extruders.
const MAX_CONTAINERS = 16;
const MAX_EXTRUDERS = 16;
const USER_SETTINGS = "Cura/user-settings.json";

/** An INI file as Python's configparser writes one: `[section]`s of `key = value`, a long value's further lines
 *  indented. Read line by line, in one pass. */
function iniSections(source: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  let last: string | null = null;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (raw !== raw.trimStart()) {
      if (current && last !== null) current.set(last, `${current.get(last)}\n${line}`);
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      current = new Map();
      sections.set(line.slice(1, -1).trim(), current);
      last = null;
      continue;
    }
    const at = line.indexOf("=");
    if (!current || at <= 0) {
      last = null;
      continue;
    }
    last = line.slice(0, at).trim().toLowerCase();
    current.set(last, line.slice(at + 1).trim());
  }
  return sections;
}

/** A definition's settings, by key, from its tree of categories and children: what a formula gives where it has one
 *  (Cura's `value`), else its default. */
function definitionSettings(json: string): { name: string | null; hidden: boolean; settings: Container } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as { name?: unknown; metadata?: { visible?: unknown }; settings?: unknown };
  const settings: Container = new Map();
  const pending: unknown[] = [doc.settings];
  for (let seen = 0; pending.length && seen < 100_000; seen++) {
    const level = pending.pop();
    if (!level || typeof level !== "object" || Array.isArray(level)) continue;
    for (const [key, node] of Object.entries(level as Record<string, unknown>)) {
      if (!node || typeof node !== "object" || Array.isArray(node)) continue;
      const { value, default_value: fallback, children } = node as Record<string, unknown>;
      const own = value ?? fallback;
      if ((typeof own === "string" || typeof own === "number" || typeof own === "boolean") && !settings.has(key))
        settings.set(key, own);
      pending.push(children);
    }
  }
  const visible = doc.metadata?.visible;
  return { name: text(doc.name), hidden: visible === false || visible === "False", settings };
}

/** A setting's value, where it's one rather than a formula: a formula of only a number or a flag is one too. */
function literal(value: Value): Value | null {
  if (typeof value !== "string" || !value.startsWith("=")) return value;
  const body = value.slice(1).trim();
  return /^-?\d+(?:\.\d+)?$/.test(body) || body === "True" || body === "False" ? body : null;
}

/** The first container in `stacks`, in order, that sets `key` decides it. */
function settingOf(stacks: Stack[], key: string): Value | null {
  for (const stack of stacks) {
    for (const container of stack.containers) {
      const value = container.get(key);
      if (value !== undefined) return literal(value);
    }
  }
  return null;
}

function flag(value: Value | null | undefined): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "True" || value === "true") return true;
  if (value === "False" || value === "false") return false;
  return null;
}

/** What a Cura project says, or null for a 3MF without one. */
export async function readCuraProject(entries: Set<string>, read: Read): Promise<ProfileFileFacts | null> {
  const cura = [...entries].filter((entry) => entry.startsWith("Cura/"));
  const globalFile = cura.find((entry) => entry.endsWith(".global.cfg"));
  if (!globalFile) return null;

  const loadStack = async (file: string, sections?: Map<string, Map<string, string>>) => {
    const own = sections ?? iniSections((await read(file, STACK_LIMIT)) ?? "");
    const ids = [...(own.get("containers") ?? new Map<string, string>()).entries()]
      .map(([index, id]) => [Number(index), id] as const)
      .filter(([index, id]) => Number.isInteger(index) && id)
      .toSorted((a, b) => a[0] - b[0])
      .slice(0, MAX_CONTAINERS);
    const containers: Container[] = [];
    let definition: { name: string | null; hidden: boolean } | null = null;
    for (const [, id] of ids) {
      if (entries.has(`Cura/${id}.inst.cfg`)) {
        const values = iniSections((await read(`Cura/${id}.inst.cfg`, CONTAINER_LIMIT)) ?? "").get("values");
        if (values) containers.push(values);
      } else if (entries.has(`Cura/${id}.def.json`)) {
        const parsed = definitionSettings((await read(`Cura/${id}.def.json`, CONTAINER_LIMIT)) ?? "");
        if (!parsed) continue;
        containers.push(parsed.settings);
        definition = parsed;
      }
    }
    return { sections: own, containers, definition };
  };

  const global = await loadStack(globalFile);
  // The printer's definition names it. Cura's hidden base is no one's printer: a project for any printer names it, as
  // Thingport's copies for Cura do. Without a definition, the name the user gave the printer.
  const printer = global.definition
    ? global.definition.hidden
      ? null
      : global.definition.name
    : text(global.sections.get("general")?.get("name"));

  // The first extruder's stack, by its position.
  let first: { file: string; sections: Map<string, Map<string, string>>; at: number } | null = null;
  for (const file of cura.filter((entry) => entry.endsWith(".extruder.cfg")).slice(0, MAX_EXTRUDERS)) {
    const sections = iniSections((await read(file, STACK_LIMIT)) ?? "");
    const position = Number(sections.get("metadata")?.get("position"));
    const at = Number.isInteger(position) ? position : MAX_EXTRUDERS;
    if (!first || at < first.at) first = { file, sections, at };
  }
  const extruder = first ? await loadStack(first.file, first.sections) : null;

  // What a UCP worked out, before anything the stacks say.
  const shared = { global: new Map() as Container, extruder: new Map() as Container };
  if (entries.has(USER_SETTINGS)) {
    // Read outside the parse, so a disk failure reaches the fill's retry rather than passing for a damaged file.
    const source = (await read(USER_SETTINGS, STACK_LIMIT)) ?? "";
    try {
      const parsed: unknown = JSON.parse(source);
      const part = (value: unknown): Container =>
        new Map(
          Object.entries(value && typeof value === "object" && !Array.isArray(value) ? value : {}).filter(
            (entry): entry is [string, Value] => ["string", "number", "boolean"].includes(typeof entry[1]),
          ),
        );
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const byPart = parsed as Record<string, unknown>;
        shared.global = part(byPart.global);
        shared.extruder = part(byPart[`extruder_${first && first.at < MAX_EXTRUDERS ? first.at : 0}`]);
      }
    } catch {
      // Unreadable, so the stacks speak alone.
    }
  }
  const globalStacks: Stack[] = [{ containers: [shared.global] }, global];
  const extruderStacks: Stack[] = [{ containers: [shared.extruder] }, ...(extruder ? [extruder] : []), ...globalStacks];

  const plate: ProfileFilePlate = {
    index: 1,
    name: null,
    objects: null,
    thumb: false,
    seconds: null,
    grams: null,
    filaments: [],
  };
  return {
    printer,
    nozzleMm: rounded(settingOf(extruderStacks, "machine_nozzle_size"), 2),
    layerMm: rounded(settingOf(globalStacks, "layer_height"), 3),
    infill: percentText(settingOf(extruderStacks, "infill_sparse_density")),
    walls: settingCount(settingOf(extruderStacks, "wall_line_count")),
    supports: flag(settingOf(globalStacks, "support_enable")),
    // Cura prints on one build plate.
    plates: [plate],
  };
}
