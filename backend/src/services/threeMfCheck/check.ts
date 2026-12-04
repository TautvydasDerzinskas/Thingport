// A 3MF looked at for one site (types.ts): what the site would refuse, and the copy Thingport uploads instead, made the
// site's slicer's project for the printer with what it would refuse fixed. The file itself is never changed.

import JSZip from "jszip";
import { adapt3mf, classify3mf, planAdaptation, slicerProfile, type ThreeMfFormat } from "../../adapter";
import { parseModelSettings, parsePlates, readBambuPackage } from "../../adapter/readers/bambuProject";
import { prusaList } from "../../adapter/readers/prusaProject";
import { asArray, extractBambuSettings, firstValue, type Settings } from "../../adapter/settings";
import { printerForName, printerSummary } from "../../printers/catalogue";
import { eufyPrinterOf, isEufyPrinterPreset, prusaTextValue } from "../../printers/eufyStudioPresets";
import { printerTarget } from "../../printers/targets";
import { convexHull, hullMeetsBox, plateFootprint } from "./footprint";
import {
  printedHeights,
  readLayout,
  withoutComments,
  type Box2,
  type Layout,
  type LayoutItem,
  type LayoutPlate,
} from "./layout";
import {
  itemPlaces,
  mergeLoses,
  mergeObjects,
  rangeFilaments,
  rangeSettingPlaces,
  SIDE_FILES,
  sideFilePlaces,
} from "./merge";
import { overlappingGroups, solidsOverlap, type Fill } from "./overlap";
import { buildOffsets, mainFilament, plateTriangles, prusaCopyBed, prusaCopyFor, writePrusaCopy } from "./prusaCopy";
import type { ThreeMfCheckOptions, ThreeMfCheckResult, ThreeMfIssue, ThreeMfPrinter, ThreeMfRules } from "./types";
import { placeTower, towerClear, towerSettings, type TowerPlate } from "./wipeTower";

// Past the bed's edge or height by less than this is on it.
const EDGE = 0.05;

/** A zip entry by its name in any case. */
function entryNamed(zip: JSZip, name: string): JSZip.JSZipObject | null {
  return Object.values(zip.files).find((file) => !file.dir && file.name.toLowerCase() === name.toLowerCase()) ?? null;
}

// A PrusaSlicer project's layer ranges, its objects numbered from 1 in its order of them.
const PRUSA_RANGES = "Metadata/Prusa_Slicer_layer_config_ranges.xml";

async function textOf(zip: JSZip, name: string): Promise<string | null> {
  return (await entryNamed(zip, name)?.async("string")) ?? null;
}

async function formatOf(zip: JSZip): Promise<ThreeMfFormat> {
  const root = await textOf(zip, "3D/3dmodel.model");
  return classify3mf({
    entries: Object.values(zip.files)
      .filter((file) => !file.dir)
      .map((file) => file.name),
    modelHead: root ? root.slice(0, 256 * 1024) : null,
    projectSettings: await textOf(zip, "Metadata/project_settings.config"),
    modelSettings: await textOf(zip, "Metadata/model_settings.config"),
    prusaConfig: await textOf(zip, "Metadata/Slic3r_PE.config"),
  });
}

/** A PrusaSlicer project's settings (Metadata/Slic3r_PE.config, a `; key = value` line each). */
function prusaSettings(text: string | null): Settings {
  const out: Settings = {};
  // Spaces and tabs only around the key: a line break matched there would take the next line for an empty value.
  for (const m of (text ?? "").matchAll(/^;[ \t]*(\w+)[ \t]*=(.*)$/gm)) out[m[1]] = m[2].trim();
  return out;
}

/** A PrusaSlicer text list's items at their places, as the slicer reads them: a quoted one with its \n and \r read
 *  (any other escaped character as itself), a bare one as written. prusaList keeps only the quoted ones of a list
 *  that mixes them. Null for one it can't read. */
function prusaItems(value: unknown): string[] | null {
  const text = String(value ?? "");
  const items: string[] = [];
  let i = 0;
  for (;;) {
    while (text[i] === " " || text[i] === "\t") i++;
    let item = "";
    if (text[i] === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] !== "\\") item += text[i];
        else if (++i < text.length) item += text[i] === "n" ? "\n" : text[i] === "r" ? "\r" : text[i];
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

function projectSettings(text: string | null): Settings {
  try {
    const parsed: unknown = JSON.parse(text ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Settings) : {};
  } catch {
    return {};
  }
}

const nozzleOf = (value: unknown) => {
  const n = Number(firstValue(value));
  return Number.isFinite(n) && n > 0 ? String(n) : null;
};

/** Whether the site takes print profiles for a printer: one of its brand's, and of those it names where it names some. */
const takes = (rules: ThreeMfRules, printer: { id: string; brand: string }) =>
  printer.brand === rules.brand && (!rules.printers || rules.printers.includes(printer.id));

/** Whether the site takes profiles for the nozzle: one `nozzles` names, any where it names none. */
const takesNozzle = (rules: ThreeMfRules, nozzle: string) =>
  !rules.nozzles || rules.nozzles.some((n) => Number(n) === Number(nozzle));

/** The printer the project names, where it's one the site takes: by its printer preset (`system`, the slicer's own),
 *  else by its printer model, on the user's own preset. */
function filePrinter(settings: Settings, rules: ThreeMfRules): { printer: ThreeMfPrinter; system: boolean } | null {
  // The nozzle its settings name, the variant where they name no diameter, and the common one where neither does.
  const nozzle = nozzleOf(settings.nozzle_diameter) ?? nozzleOf(settings.printer_variant);
  const preset = printerForName(String(firstValue(settings.printer_settings_id) ?? ""));
  if (preset && takes(rules, preset.printer))
    return { printer: { id: preset.printer.id, nozzle: preset.nozzle ?? nozzle ?? "0.4" }, system: true };
  const model = printerForName(String(firstValue(settings.printer_model) ?? ""));
  if (model && takes(rules, model.printer))
    return { printer: { id: model.printer.id, nozzle: nozzle ?? "0.4" }, system: false };
  return null;
}

function towerEnabled(settings: Settings): boolean {
  const value = firstValue(settings.enable_prime_tower);
  return !(value === "0" || value === 0 || value === false || value === "false");
}

const xyOf = (item: LayoutItem): Box2 => ({
  minX: item.bounds.min[0],
  minY: item.bounds.min[1],
  maxX: item.bounds.max[0],
  maxY: item.bounds.max[1],
});

/** Whether the item prints on `area` of its plate, as Bambu Studio tests it: each part's outline from above, its
 *  convex hull, against the area. */
function onArea(item: LayoutItem, origin: [number, number], area: Box2): boolean {
  const box = xyOf(item);
  if (box.maxX <= area.minX || box.minX >= area.maxX || box.maxY <= area.minY || box.minY >= area.maxY) return false;
  return item.parts.some(({ mesh, matrix: t }) => {
    const p = mesh.positions;
    const xy = new Float64Array((p.length / 3) * 2);
    for (let i = 0, j = 0; i < p.length; i += 3, j += 2) {
      xy[j] = p[i] * t[0] + p[i + 1] * t[3] + p[i + 2] * t[6] + t[9] - origin[0];
      xy[j + 1] = p[i] * t[1] + p[i + 1] * t[4] + p[i + 2] * t[7] + t[10] - origin[1];
    }
    return hullMeetsBox(convexHull(xy), area);
  });
}

/** How high a group prints once it's one object: the slicer lowers that onto the bed by its lowest point, which can
 *  leave it taller than any of its objects was alone. */
function mergedTop(group: LayoutItem[]): number {
  const bottom = Math.min(...group.map((item) => item.world.min[2]));
  return Math.max(...group.map((item) => item.world.max[2])) - Math.max(bottom, 0);
}

/** The filaments an item's layer ranges put its heights on (Metadata/layer_config_ranges.xml). */
type Ranged = (item: LayoutItem) => number[];

/** The filaments a plate prints with: its objects', those their layer ranges switch to, and their supports' where they
 *  print supports on filaments of their own, which the tower primes too. */
const filamentsOn = (plate: LayoutPlate, ranged: Ranged) =>
  new Set(plate.items.flatMap((item) => [...item.filaments, ...item.supports, ...ranged(item)])).size;

/** Whether a tower's printed with its settings (Print::has_wipe_tower): wrapping detection with an area to keep clear
 *  and smooth timelapse print one whatever the filaments; otherwise two or more, and not in spiral mode. */
function printsTower(settings: Settings, filaments: number): boolean {
  const on = (key: string) => {
    const value = firstValue(settings[key]);
    return value === "1" || value === 1 || value === true || value === "true";
  };
  const wrapping = on("enable_wrapping_detection") && asArray(settings.wrapping_exclude_area).length > 2;
  const smooth = String(firstValue(settings.timelapse_type) ?? "") === "1";
  return wrapping || smooth || (!on("spiral_mode") && filaments > 1);
}

/** The plate as its tower sees it, with each group that's merged printing as one object, as tall as that makes it. */
function towerPlate(plate: LayoutPlate, layout: Layout, merges: LayoutItem[][], ranged: Ranged): TowerPlate {
  const merged = new Set(merges.flat());
  const tops = [
    ...plate.items.filter((item) => !merged.has(item)).map((item) => printedHeights(item)[1]),
    ...merges.filter((group) => plate.items.includes(group[0])).map(mergedTop),
  ];
  // A merged group is lowered by its lowest point together, which can leave a part above the bed it was cut at.
  const lifts = new Map<LayoutItem, number>();
  for (const group of merges)
    if (plate.items.includes(group[0])) {
      const lift = Math.max(Math.min(...group.map((item) => item.world.min[2])), 0);
      for (const item of group) lifts.set(item, lift);
    }
  return {
    footprint: plateFootprint(plate, layout.bed, layout.exclude, (item) => lifts.get(item) ?? item.lift),
    exclude: layout.exclude,
    filaments: filamentsOn(plate, ranged),
    height: Math.max(0, ...tops),
  };
}

/** A group as the one object a merge makes of it: its parts together, lowered onto the bed by its lowest point. */
function asOne(group: LayoutItem[]): LayoutItem {
  const world = {
    min: [0, 1, 2].map((a) => Math.min(...group.map((item) => item.world.min[a]))) as LayoutItem["world"]["min"],
    max: [0, 1, 2].map((a) => Math.max(...group.map((item) => item.world.max[a]))) as LayoutItem["world"]["max"],
  };
  const bounds = {
    min: [0, 1, 2].map((a) => Math.min(...group.map((item) => item.bounds.min[a]))) as LayoutItem["bounds"]["min"],
    max: [0, 1, 2].map((a) => Math.max(...group.map((item) => item.bounds.max[a]))) as LayoutItem["bounds"]["max"],
  };
  return {
    ...group[0],
    parts: group.flatMap((item) => item.parts),
    world,
    bounds,
    lift: Math.max(world.min[2], 0),
    filaments: new Set(group.flatMap((item) => [...item.filaments])),
    filamentTriangles: plateTriangles(group),
  };
}

export type ThreeMfCheckRun = { result: ThreeMfCheckResult; zip: JSZip | null };

/** What the site would refuse of the file, and the copy to upload instead: null when the file needs nothing, or has
 *  something only the slicer can fix. */
export async function runThreeMfCheck(
  input: Uint8Array,
  rules: ThreeMfRules,
  options: ThreeMfCheckOptions = {},
): Promise<ThreeMfCheckRun> {
  // What's read and written is Bambu Studio's layout, which only the slicers reading it can be checked for: a site
  // whose slicer reads PrusaSlicer's is checked as `checkAs`'s, and its copy written from that.
  const prusaSite = slicerProfile(rules.slicer)?.reads === "prusa";
  const checkSlicer = prusaSite ? rules.checkAs : rules.slicer;
  if (!checkSlicer || slicerProfile(checkSlicer)?.reads !== "bambu")
    throw new Error(`3MF checks are for slicers reading Bambu Studio projects, not "${checkSlicer ?? rules.slicer}"`);
  const checks = new Set(rules.checks);
  const issues: ThreeMfIssue[] = [];
  // For a site whose slicer has one bed, the plates with something on them, once they're known.
  let plates: number[] | undefined;
  const done = (printer: ThreeMfPrinter | null, needsPrinter = false): ThreeMfCheckRun => ({
    result: { printer, needsPrinter, issues, ...(plates ? { plates } : {}) },
    zip: null,
  });
  // Its own archive, read from the bytes, which the fixes then change.
  const source = await JSZip.loadAsync(input).catch(() => null);
  if (!source || !entryNamed(source, "3D/3dmodel.model")) {
    issues.push({ check: "project", problem: "unreadable", plate: null, fix: null });
    return done(null);
  }

  const format = await formatOf(source);
  if (format.kind === "sliced") {
    issues.push({ check: "sliced", problem: "sliced", plate: null, fix: null });
    return done(null);
  }
  if (format.kind !== "bambu" && format.kind !== "prusa") {
    issues.push({ check: "project", problem: "not-a-project", plate: null, fix: null });
    return done(null);
  }

  // The printer: the one asked for, else the file's where it's one the site takes. A project of the site's own slicer
  // (eufyMake Studio's) is for the printer its preset is.
  const prusaConfig =
    prusaSite && format.kind === "prusa" ? prusaSettings(await textOf(source, "Metadata/Slic3r_PE.config")) : null;
  // Its preset's name as the slicer reads it, escapes and all (`M5\ 0.4` is M5 0.4).
  const presetName = prusaConfig ? prusaTextValue(String(prusaConfig.printer_settings_id ?? "")) : null;
  const native = presetName === null ? null : eufyPrinterOf(presetName);
  // Its own slicer's preset for a printer the catalogue may not list (the M5's all-metal hotend): another printer's.
  const studioPreset = presetName !== null && isEufyPrinterPreset(presetName);
  const nativeSummary = native ? printerSummary(native.id) : null;
  const bambuSettings =
    format.kind === "bambu" ? projectSettings(await textOf(source, "Metadata/project_settings.config")) : null;
  const own = bambuSettings
    ? filePrinter(bambuSettings, rules)
    : native && nativeSummary && takes(rules, nativeSummary)
      ? { printer: native, system: true }
      : null;
  const summary = options.printer ? printerSummary(options.printer.id) : null;
  const asked = summary && takes(rules, summary) ? options.printer : null;
  const chosen = asked ?? own?.printer ?? null;
  const target = chosen ? printerTarget(checkSlicer, chosen.id, chosen.nozzle) : null;
  if (!chosen || !target) {
    // The site's slicer's own project for a printer it doesn't take is another printer's.
    const otherSlicer = format.kind === "prusa" && !native && !studioPreset;
    issues.push({
      check: "project",
      problem: otherSlicer ? "other-slicer" : "other-printer",
      plate: null,
      fix: otherSlicer ? "convert" : "retarget",
    });
    return done(null, true);
  }
  // The nozzle the slicer has presets for, the nearest; where it's only the stand-in the check reads the project as,
  // the one picked, whose presets the copy takes (OrcaSlicer has no M5C 0.8 mm, eufyMake Studio has).
  const printer: ThreeMfPrinter = { id: chosen.id, nozzle: prusaSite ? chosen.nozzle : target.choice.nozzle };
  // A nozzle the site takes no profiles for, or a printer and nozzle the site's slicer has no presets of, can't have a
  // copy made: another has to be picked.
  if (!takesNozzle(rules, printer.nozzle) || (prusaSite && !prusaCopyFor(rules.slicer, printer))) {
    issues.push({ check: "project", problem: "other-printer", plate: null, fix: null });
    return done(null, true);
  }

  // The slicer's own project for that printer, through the adapter, which Thingport opens files in slicers with too.
  // Every other check reads the project as the slicer would, so this one always runs.
  const profile = slicerProfile(checkSlicer);
  const slicer =
    profile && rules.ownTag
      ? { ...profile, asksForPrinter: false, targetsPrinter: true, ownTag: rules.ownTag }
      : profile;
  const plan = planAdaptation(format, slicer, target.choice);
  let changed = Boolean(plan);
  // Every file but the site's slicer's own project for the printer goes as one made for it: its preset that printer's
  // with the nozzle, and the nozzle it's set to print with that one too, which a designer can change from its preset's.
  // One nozzle, that one: the printers print with one.
  const fileNozzles = String(prusaConfig?.nozzle_diameter ?? "").split(",");
  const nativeFor =
    native &&
    native.id === printer.id &&
    Number(native.nozzle) === Number(printer.nozzle) &&
    fileNozzles.length === 1 &&
    Number(fileNozzles[0]) === Number(printer.nozzle);
  if (prusaSite) {
    if (!nativeFor)
      issues.push(
        native || studioPreset
          ? { check: "project", problem: "other-printer", plate: null, fix: "retarget" }
          : { check: "project", problem: "other-slicer", plate: null, fix: "convert" },
      );
  } else if (plan) {
    const sameAsOwn = own && own.printer.id === printer.id && own.printer.nozzle === printer.nozzle;
    issues.push({
      check: "project",
      problem:
        format.kind === "prusa"
          ? "other-slicer"
          : plan.output === "bambu" && plan.printer
            ? sameAsOwn && !own.system
              ? "custom-printer"
              : "other-printer"
            : "other-app",
      plate: null,
      fix: format.kind === "prusa" ? "convert" : plan.output === "bambu" && plan.printer ? "retarget" : "retag",
    });
  }
  const zip = plan ? (await adapt3mf(source, plan, { printer: target.recipe })).zip : source;
  const pkg = await readBambuPackage(zip);
  // What the slicer reads of model_settings.config, comments left out as its XML reader leaves them.
  if (pkg.modelSettingsXml?.includes("<!--")) {
    const xml = withoutComments(pkg.modelSettingsXml);
    pkg.modelSettings = parseModelSettings(xml);
    pkg.plates = parsePlates(xml);
  }
  if (!pkg.config) {
    issues.length = 0;
    issues.push({ check: "project", problem: "not-a-project", plate: null, fix: null });
    return done(null);
  }
  const settings: Settings = { ...pkg.config };

  const nozzle = String(target.recipe.nozzle);
  // The variant is the nozzle's diameter, as the slicer matches presets by it: anything else names none.
  const noVariant = nozzleOf(settings.printer_variant) === null;
  const noDiameter = nozzleOf(settings.nozzle_diameter) === null;
  if (checks.has("nozzle") && (noVariant || noDiameter)) {
    issues.push({ check: "nozzle", problem: "no-nozzle", plate: null, fix: "set-nozzle" });
    if (noVariant) settings.printer_variant = nozzle;
    if (noDiameter) settings.nozzle_diameter = Array.from({ length: target.recipe.extruders }, () => nozzle);
    changed = true;
  }
  // A copy made for another printer or nozzle names it in each of that printer's extruders' diameters, as its preset
  // and variant do: the adapter leaves per-extruder values as the designer had them, two for a two-nozzle project,
  // which would size the tower for two nozzles.
  if (plan && !noDiameter) {
    const diameters = asArray(settings.nozzle_diameter).map(String);
    const extruders = target.recipe.extruders;
    if (diameters.length !== extruders || diameters.some((d) => Number(d) !== Number(nozzle)))
      settings.nozzle_diameter = Array.from({ length: extruders }, () => nozzle);
  }

  const layout = await readLayout(pkg, target.recipe.bed);
  // A site's slicer prints the copy on its own printer preset's bed, whatever the project says its bed is: the plates
  // lie where the project has them, and what's on each is checked against that bed.
  const copyBed = prusaSite ? prusaCopyBed(rules.slicer, printer) : null;
  if (copyBed) Object.assign(layout, copyBed);
  // Objects whose meshes can't be placed are left out of every check, so they're said, and leave the copy to the slicer.
  const named = [...new Set(layout.unreadable.map(({ plate: p }) => p))].map((plate): ThreeMfIssue => ({
    check: "project",
    problem: "unreadable",
    plate: plate + 1,
    objects: layout.unreadable.filter(({ plate: p }) => p === plate).map(({ name }) => name),
    fix: null,
  }));
  if (!layout.plates.some((plate) => plate.items.length)) {
    issues.length = 0;
    // Which objects, where it can say; the file as a whole where nothing in it was read.
    issues.push(
      ...(named.length ? named : [{ check: "project", problem: "unreadable", plate: null, fix: null } as const]),
    );
    return done(null);
  }
  issues.push(...named);
  // Its comments blanked, as an XML reader skips them: a commented-out item or object is neither checked nor merged.
  const rootXml = withoutComments(await pkg.root.entry.async("string"));
  const sideFiles: Record<string, string> = {};
  for (const name of Object.keys(SIDE_FILES)) {
    const rec = pkg.filesByKey[name.toLowerCase()];
    if (rec) sideFiles[rec.relativePath] = await rec.entry.async("string");
  }
  const sidePlaces = sideFilePlaces(sideFiles);
  const ranges = rangeFilaments(sideFiles);
  const placeOf = itemPlaces(rootXml);
  const ranged: Ranged = (item) => ranges.get(placeOf(item) ?? 0) ?? [];
  const merges: LayoutItem[][] = [];
  // How the slicer fills an object's cross-sections (slicing_mode): "close_holes" fills what the test can't tell
  // apart, so an overlap found then is left to the slicer.
  // The settings as Bambu Studio reads them, an older project's nested process block over the rest; the tower's
  // position is read and written where it's kept, at the top.
  const effective = extractBambuSettings(settings);
  const mode = String(firstValue(effective.slicing_mode) ?? "regular");
  const fill: Fill = mode === "even_odd" ? "even-odd" : "nonzero";

  layout.plates.forEach((plate, p) => {
    const number = p + 1;
    const candidates: { group: LayoutItem[]; issue: ThreeMfIssue }[] = [];
    if (checks.has("overlapping-objects"))
      for (const group of overlappingGroups(plate, fill)) {
        const loses = mergeLoses(group, pkg.modelSettings, rootXml, sidePlaces, pkg.modelSettingsXml);
        const tooTall = layout.height !== null && mergedTop(group) > layout.height + EDGE;
        const issue: ThreeMfIssue = {
          check: "overlapping-objects",
          problem: "overlapping-objects",
          plate: number,
          objects: group.map((item) => item.name),
          fix: loses || tooTall || mode === "close_holes" ? null : "merge-objects",
        };
        issues.push(issue);
        if (issue.fix) candidates.push({ group, issue });
      }
    // Merged, a part lowered with its object no longer: one that cleared the rest of the plate as an object of its
    // own may then reach into another. A merge that would is left to the slicer.
    const merged = new Set(candidates.flatMap(({ group }) => group));
    const after = [...candidates.map(({ group }) => asOne(group)), ...plate.items.filter((item) => !merged.has(item))];
    candidates.forEach(({ group, issue }, i) => {
      const one = after[i];
      if (after.some((other) => other !== one && solidsOverlap(one, other, fill))) issue.fix = null;
      else merges.push(group);
    });

    if (checks.has("off-bed")) {
      const { bed, height } = layout;
      const off = plate.items.filter(
        (item) =>
          item.bounds.min[0] < bed.minX - EDGE ||
          item.bounds.min[1] < bed.minY - EDGE ||
          item.bounds.max[0] > bed.maxX + EDGE ||
          item.bounds.max[1] > bed.maxY + EDGE ||
          (height !== null && printedHeights(item)[1] > height + EDGE),
      );
      const blocked = plate.items.filter(
        (item) => !off.includes(item) && layout.exclude.some((area) => onArea(item, plate.origin, area)),
      );
      if (off.length || blocked.length)
        issues.push({
          check: "off-bed",
          problem: "off-bed",
          plate: number,
          objects: [...off, ...blocked].map((item) => item.name),
          fix: null,
        });
    }
  });

  if (prusaSite) {
    plates = layout.plates.flatMap((plate, p) => (plate.items.length ? [p + 1] : []));
    if (plates.length > 1)
      issues.push({ check: "project", problem: "several-plates", plate: null, fix: "split-plates" });
    // Its printers print one filament: a plate printing in more, supports' included, loses its colours. A project of
    // a plate per colour loses none, each plate's copy printing in its own.
    if (layout.plates.some((plate) => filamentsOn(plate, ranged) > 1))
      issues.push({ check: "project", problem: "several-filaments", plate: null, fix: "one-filament" });
  }

  if (checks.has("wipe-tower") && towerEnabled(effective)) {
    const sizing = towerSettings(effective);
    const xs = asArray(settings.wipe_tower_x).map(String);
    const ys = asArray(settings.wipe_tower_y).map(String);
    const has = (p: number) =>
      xs[p] !== undefined && ys[p] !== undefined && [xs[p], ys[p]].every((v) => Number.isFinite(Number(v)));
    const write = (p: number, [sx, sy]: [number, number]) => {
      xs[p] = String(Math.round(sx * 1000) / 1000);
      ys[p] = String(Math.round(sy * 1000) / 1000);
    };
    // The plates whose tower needs moving or placing, each placed as the filaments it has size it.
    let moved = false;
    layout.plates.forEach((plate, p) => {
      // Only a plate that prints a tower is worth the grid of what's on it.
      if (!plate.items.length || !printsTower(effective, filamentsOn(plate, ranged))) return;
      const tower = towerPlate(plate, layout, merges, ranged);
      const placed = has(p);
      if (!printsTower(effective, tower.filaments)) return;
      if (placed && towerClear(tower, layout.bed, sizing, Number(xs[p]), Number(ys[p]))) return;
      const { spot, clear } = placeTower({ ...tower, filaments: Math.max(tower.filaments, 1) }, layout.bed, sizing);
      write(p, spot);
      issues.push({
        check: "wipe-tower",
        problem: placed ? "tower-in-the-way" : "no-tower-position",
        plate: p + 1,
        // Nowhere on the plate keeps it clear: the plate needs room made for it.
        fix: clear ? "place-tower" : null,
      });
      moved = true;
    });
    // Where the positions are written, a plate without one would take the first plate's, so each gets one.
    if (moved)
      layout.plates.forEach((plate, p) => {
        if (has(p)) return;
        const tower = towerPlate(plate, layout, merges, ranged);
        write(p, placeTower({ ...tower, filaments: Math.max(tower.filaments, 2) }, layout.bed, sizing).spot);
      });
    if (moved) {
      settings.wipe_tower_x = xs;
      settings.wipe_tower_y = ys;
      changed = true;
    }
  }

  // Only what Thingport can fix makes a copy: with anything left for the slicer, the copy wouldn't be taken either.
  if (issues.some((issue) => issue.fix === null)) return done(printer);
  if (merges.length) {
    const modelSettings = pkg.filesByKey["metadata/model_settings.config"];
    const merged = mergeObjects(
      { rootXml, modelSettingsXml: modelSettings ? await modelSettings.entry.async("string") : null, sideFiles },
      merges,
    );
    zip.file(pkg.root.relativePath, merged.rootXml);
    if (merged.modelSettingsXml !== null)
      zip.file(modelSettings?.relativePath ?? "Metadata/model_settings.config", merged.modelSettingsXml);
    for (const [name, text] of Object.entries(merged.sideFiles)) zip.file(name, text);
    changed = true;
  }
  // The site's slicer's own project goes as it is only where it's for the printer and nozzle it's checked for
  // (nativeFor), nothing in it needs changing, and reading it moved nothing: objects standing beyond its one bed are
  // moved onto it here, so the checks pass them, and would go off it there. Anything else goes as a copy made for it.
  const inPlace = async () => {
    const before = buildOffsets((await textOf(source, "3D/3dmodel.model")) ?? "");
    const after = buildOffsets(rootXml);
    return (
      before.length === after.length &&
      before.every(([x, y], i) => Math.abs(x - after[i][0]) < 1e-3 && Math.abs(y - after[i][1]) < 1e-3)
    );
  };
  if (prusaSite ? nativeFor && !issues.length && (await inPlace()) : !changed) return done(printer);
  const settingsEntry = pkg.filesByKey["metadata/project_settings.config"];
  zip.file(settingsEntry?.relativePath ?? "Metadata/project_settings.config", JSON.stringify(settings, null, 4));
  if (prusaSite) {
    const index = options.plate ? options.plate - 1 : (plates?.[0] ?? 1) - 1;
    // What's on the plate as the project has it now: a merge can give the object it makes an id of its own.
    const now = merges.length ? await readLayout(await readBambuPackage(zip), target.recipe.bed) : layout;
    const plate = now.plates[index];
    if (!plate?.items.length) throw new Error(`Plate ${index + 1} of the project has nothing on it`);
    const copy = await writePrusaCopy(zip, {
      printer,
      // Each filament's at its own place, a list mixing quoted and bare items too.
      colours: prusaConfig
        ? (prusaItems(prusaConfig.filament_colour) ?? prusaList(String(prusaConfig.filament_colour ?? "")))
        : null,
      names: prusaConfig
        ? (prusaItems(prusaConfig.filament_settings_id) ?? prusaList(String(prusaConfig.filament_settings_id ?? "")))
        : // As the project's settings have them, an older one's nested process settings over its own.
          asArray(extractBambuSettings(bambuSettings).filament_settings_id).map(String),
      types: prusaConfig
        ? (prusaItems(prusaConfig.filament_type) ?? prusaList(String(prusaConfig.filament_type ?? "")))
        : null,
      plate: {
        index,
        origin: plate.origin,
        items: plate.items.map((item) => item.index),
        filament: mainFilament(plate.items),
      },
    });
    // A material or finish the printer has no print of goes on the nearest it has, which the user is told: its own
    // settings are lost.
    if (copy.presets.nearest)
      issues.push({ check: "project", problem: "no-material-preset", plate: index + 1, fix: "nearest-preset" });
    // PrusaSlicer's layout keeps no layer ranges of Bambu Studio's: a range changing more than the filament (a wall
    // count, a layer height, for some heights) is lost, which the user is told too. A PrusaSlicer project's own, which
    // the adapter doesn't carry across, as well: on its one bed, whatever object it's for.
    const rangeSettings = rangeSettingPlaces(sideFiles);
    const prusaRanges = format.kind === "prusa" ? await textOf(source, PRUSA_RANGES) : null;
    if (
      (prusaRanges !== null && rangeSettingPlaces({ [PRUSA_RANGES]: prusaRanges }).size > 0) ||
      layout.plates[index]?.items.some((item) => rangeSettings.has(placeOf(item) ?? 0))
    )
      issues.push({ check: "project", problem: "height-ranges", plate: index + 1, fix: "drop-height-ranges" });
    return { result: { printer, needsPrinter: false, issues, plates }, zip: copy.zip };
  }
  return { result: { printer, needsPrinter: false, issues }, zip };
}
