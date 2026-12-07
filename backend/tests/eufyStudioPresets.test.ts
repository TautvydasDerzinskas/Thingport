import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  chooseEufyPresets,
  eufyConfig,
  eufyPrinter,
  eufyPrinterOf,
  prusaConfigText,
  prusaListItem,
  prusaText,
  prusaTextValue,
} from "../src/printers/eufyStudioPresets";
// The generator's own parts, which the committed presets are made with.
import {
  buildPresets,
  catalogueProblems,
  defaultPrintFor,
  listItems,
  mendedColour,
  savedValue,
  writeWhole,
} from "../../scripts/printers/eufystudio3d.mjs";

// Pure: no database. eufyMake Studio 3D's presets, and the configuration a project of it carries for them.

const FIXTURES = path.join(__dirname, "fixtures/providers/eufymake/studio");

/** A Slic3r_PE.config's settings. */
function settingsOf(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/^; (\w+) = (.*)$/gm)].map((m) => [m[1], m[2]]));
}

const m5c = () => eufyPrinter("ankermake-m5c", "0.4")!;

describe("eufyMake Studio presets", () => {
  // Projects eufyMake Studio 3D 1.5.27 saved with its presets unchanged, published on eufyMake.
  it.each(["m5c-normal-pla.config", "m5-normal-pla.config"])(
    "carries every setting a project of eufyMake Studio's does, as it saves them (%s)",
    (name) => {
      const real = settingsOf(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
      const ours = eufyConfig({
        printer: real.printer_settings_id,
        print: real.print_settings_id,
        filament: real.filament_settings_id.replace(/^"|"$/g, ""),
        layerHeight: Number(real.layer_height),
      });
      // How many threads it slices with is the computer's that saved it.
      const { threads: _real, ...expected } = real;
      const { threads: _ours, ...actual } = ours;
      expect(actual).toEqual(expected);
    },
  );

  it("is written only from a bundle with every printer, nozzle and preset the copies need, its typos mended", () => {
    const committed = JSON.parse(fs.readFileSync(path.join(__dirname, "../assets/slicers/eufystudio3d.json"), "utf8"));
    expect(catalogueProblems(committed)).toEqual([]);
    expect(catalogueProblems({ ...committed, printers: [] })).toContain("no M5C 0.4 mm printer with prints");
    const without = (kind: "printer" | "print" | "filament", name: string) => {
      const { [name]: _gone, ...presets } = committed.configs[kind].presets;
      return { ...committed, configs: { ...committed.configs, [kind]: { ...committed.configs[kind], presets } } };
    };
    expect(catalogueProblems(without("print", "Normal - M5C 0.4mm - PLA+ Basic"))).toEqual([
      "no settings for print Normal - M5C 0.4mm - PLA+ Basic",
    ]);
    expect(catalogueProblems(without("filament", "PETG (White)"))).toEqual(["no settings for filament PETG (White)"]);
    expect(catalogueProblems(without("printer", "AnkerMake M5 0.2 mm Nozzle"))).toEqual([
      "no settings for AnkerMake M5 0.2 mm Nozzle",
    ]);

    // A print or a filament that sets the nozzle: a copy would take it over the printer's.
    const nozzled = {
      ...committed,
      configs: {
        ...committed.configs,
        print: {
          ...committed.configs.print,
          presets: {
            ...committed.configs.print.presets,
            "Normal - M5C 0.4mm - PLA+ Basic": {
              ...committed.configs.print.presets["Normal - M5C 0.4mm - PLA+ Basic"],
              nozzle_diameter: "0.6",
            },
          },
        },
      },
    };
    expect(catalogueProblems(nozzled)).toEqual(["print Normal - M5C 0.4mm - PLA+ Basic saves nozzle_diameter"]);
    // Nor its layer heights' limits, which would take the place of the printer's.
    const limited = (kind: "print" | "filament", name: string, key: string) => ({
      ...committed,
      configs: {
        ...committed.configs,
        [kind]: {
          ...committed.configs[kind],
          presets: {
            ...committed.configs[kind].presets,
            [name]: { ...committed.configs[kind].presets[name], [key]: "0.4" },
          },
        },
      },
    });
    expect(catalogueProblems(limited("print", "Normal - M5C 0.4mm - PLA+ Basic", "max_layer_height"))).toEqual([
      "print Normal - M5C 0.4mm - PLA+ Basic saves max_layer_height",
    ]);
    expect(catalogueProblems(limited("filament", "PETG (White)", "min_layer_height"))).toEqual([
      "filament PETG (White) saves min_layer_height",
    ]);
    // Nor a layer height, which would take the place of the designer's.
    expect(catalogueProblems(limited("filament", "PETG (White)", "layer_height"))).toEqual([
      "filament PETG (White) saves layer_height",
    ]);
    // Nor a bed, which would take the place of the one the plate is checked against.
    expect(catalogueProblems(limited("print", "Normal - M5C 0.4mm - PLA+ Basic", "bed_shape"))).toEqual([
      "print Normal - M5C 0.4mm - PLA+ Basic saves bed_shape",
    ]);
    expect(catalogueProblems(limited("filament", "PETG (White)", "max_print_height"))).toEqual([
      "filament PETG (White) saves max_print_height",
    ]);
    // Nor which printer it is, which would make an M5C's copy say it's for an M5, nor what kind (SLA).
    // Nor the printer's default presets, which the copy names as the printer's.
    for (const key of [
      "printer_vendor",
      "printer_model",
      "printer_variant",
      "printer_technology",
      "default_print_profile",
      "default_filament_profile",
    ]) {
      expect(catalogueProblems(limited("print", "Normal - M5C 0.4mm - PLA+ Basic", key))).toEqual([
        `print Normal - M5C 0.4mm - PLA+ Basic saves ${key}`,
      ]);
      expect(catalogueProblems(limited("filament", "PETG (White)", key))).toEqual([
        `filament PETG (White) saves ${key}`,
      ]);
    }
    // A print without a height it prints at.
    const atHeight = (layerHeight: number) =>
      committed.printers.map((p: { preset: string; prints: { name: string }[] }) =>
        p.preset === "AnkerMake M5C 0.4 mm Nozzle"
          ? {
              ...p,
              prints: p.prints.map((print) =>
                print.name === "Normal - M5C 0.4mm - PLA+ Basic" ? { ...print, layerHeight } : print,
              ),
            }
          : p,
      );
    expect(catalogueProblems({ ...committed, printers: atHeight(0) })).toEqual([
      "print Normal - M5C 0.4mm - PLA+ Basic has no layer height",
    ]);
    // Nor one higher than its printer prints, which a copy of a project giving no height would keep.
    expect(catalogueProblems({ ...committed, printers: atHeight(0.5) })).toEqual([
      "print Normal - M5C 0.4mm - PLA+ Basic is 0.5 mm high, outside AnkerMake M5C 0.4 mm Nozzle's 0.08-0.32",
    ]);

    const m5c04 = committed.printers.findIndex((p: { preset: string }) => p.preset === "AnkerMake M5C 0.4 mm Nozzle");
    const printers = committed.printers.map((p: object, i: number) =>
      i === m5c04 ? { ...p, defaultPrint: "Gone" } : p,
    );
    expect(catalogueProblems({ ...committed, printers })).toEqual([
      "no default print Gone for AnkerMake M5C 0.4 mm Nozzle",
    ]);
    // Round the other way is the same bed; no default filament is fine, one the catalogue hasn't isn't.
    for (const fine of [{ bed: "0x0,0x220,220x220,220x0" }, { defaultFilament: null }])
      expect(
        catalogueProblems({
          ...committed,
          printers: committed.printers.map((p: object, i: number) => (i === m5c04 ? { ...p, ...fine } : p)),
        }),
      ).toEqual([]);
    expect(
      catalogueProblems({
        ...committed,
        printers: committed.printers.map((p: object, i: number) =>
          i === m5c04 ? { ...p, defaultFilament: "Gone" } : p,
        ),
      }),
    ).toEqual(["no default filament Gone for AnkerMake M5C 0.4 mm Nozzle"]);
    // A print it lists has settings of its own, whatever it's named: an object's own words aren't any.
    const named = committed.printers.map((p: { prints: object[] }, i: number) =>
      i === m5c04 ? { ...p, prints: [...p.prints, { name: "toString", layerHeight: 0.2, filaments: [] }] } : p,
    );
    expect(catalogueProblems({ ...committed, printers: named })).toEqual(["no settings for print toString"]);
    // A printer copies are made for has the bed and height they're checked against.
    // A line isn't a bed, nor a height past any number one.
    for (const lacking of [
      { bed: undefined },
      { bed: "0x0" },
      { bed: "0x0,220x220" },
      { bed: "0x0,220x0,110x220" },
      // A triangle gone round twice, whose outline's area is the bounds', and the corners out of order.
      { bed: "0x0,220x0,0x220,0x0,220x0,0x220" },
      { bed: "0x0,220x220,220x0,0x220" },
      // Nor four corners and a fifth point, the outline cutting back across the bed.
      { bed: "0x0,220x0,220x220,0x220,220x220" },
      // Nor coordinates the slicer reads as no number: JavaScript would read 0XDC as 220.
      { bed: "0x0,220x0,220x0XDC,0x0XDC" },
      { height: null },
      { height: Infinity },
    ])
      expect(
        catalogueProblems({
          ...committed,
          printers: committed.printers.map((p: object, i: number) => (i === m5c04 ? { ...p, ...lacking } : p)),
        }),
      ).toEqual(["AnkerMake M5C 0.4 mm Nozzle doesn't save its bed_shape and max_print_height"]);

    // A bare list's items are between its semicolons, as PrusaSlicer reads them; a quoted one is kept as it is.
    expect(savedValue("gcode_substitutions", "M104;M109;r;note")).toBe("M104;M109;r;note");
    expect(savedValue("gcode_substitutions", "a b; c")).toBe('"a b";c');
    expect(savedValue("gcode_substitutions", '"a;b";c')).toBe('"a;b";c');
    // Item by item: a quoted one after a bare one taken whole, its escapes read.
    expect(listItems('M104;"M109 ; wait";;note')).toEqual(["M104", "M109 ; wait", "", "note"]);
    expect(savedValue("gcode_substitutions", 'M104;"M109 ; wait";;note')).toBe('M104;"M109 ; wait";"";note');
    expect(listItems('a;"b\\"c\\nd"')).toEqual(["a", 'b"c\nd']);
    expect(listItems('a;"open')).toBeNull();
    // Only \n and \r are escapes: PrusaSlicer reads a quoted \t as a t.
    expect(listItems('find;"a\\tb";r;note')).toEqual(["find", "atb", "r", "note"]);
    // A bare item as written, its backslashes too.
    expect(listItems("C:\\new\\post.cmd")).toEqual(["C:\\new\\post.cmd"]);
    // A blank list has no items, so it's saved blank, not as one empty item; `""` and a final semicolon do name one.
    expect([listItems(""), listItems(" \t"), listItems("a; ")]).toEqual([[], [], ["a"]]);
    expect([listItems('""'), listItems("a;")]).toEqual([[""], ["a", ""]]);
    expect(savedValue("extruder_colour", "")).toBe("");
    expect(savedValue("post_process", "C:\\new\\post.cmd")).toBe('"C:\\\\new\\\\post.cmd"');
    // A single text keeps its quotes, which the slicer reads as part of it and a condition may look for; a list of one
    // (a filament id) is saved bare, as eufyMake Studio's projects have it.
    expect(savedValue("printer_notes", '"MARKER"')).toBe('"MARKER"');
    expect(savedValue("start_gcode", '"G28"')).toBe('"G28"');
    expect(savedValue("printer_model", '"M5C"')).toBe('"M5C"');
    expect(savedValue("anker_colour_id", '"10000001"')).toBe("10000001");
    // Its escapes read as the slicer reads the list's: bare, it would keep the backslash.
    expect(savedValue("anker_colour_id", '"1001\\0002"')).toBe("10010002");
    expect(savedValue("printer_vendor", '"Anker"')).toBe('"Anker"');
    // A preset's name that reads as a number stays its name; a number drops its zeros.
    expect(savedValue("default_print_profile", "0.20")).toBe("0.20");
    expect(savedValue("layer_height", "0.20")).toBe("0.2");
    expect(savedValue("filament_colour", '"#FFFFFF"')).toBe("#FFFFFF");
    // A colour's escapes read as the slicer reads the list's too.
    expect(savedValue("extruder_colour", '"#FF\\FFFF"')).toBe("#FFFFFF");
    const m5c04Settings = committed.configs.printer.presets["AnkerMake M5C 0.4 mm Nozzle"];
    expect(m5c04Settings.nozzle_diameter).toBe("0.4");
    const { nozzle_diameter: _nozzle, ...noNozzle } = m5c04Settings;
    const unnozzled = {
      ...committed,
      configs: {
        ...committed.configs,
        printer: {
          ...committed.configs.printer,
          presets: { ...committed.configs.printer.presets, "AnkerMake M5C 0.4 mm Nozzle": noNozzle },
        },
      },
    };
    expect(catalogueProblems(unnozzled)).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save nozzle_diameter 0.4 alone",
    ]);
    // Two nozzles, the first the right one: a copy prints with one extruder.
    const twoNozzles = {
      ...unnozzled,
      configs: {
        ...unnozzled.configs,
        printer: {
          ...unnozzled.configs.printer,
          presets: {
            ...unnozzled.configs.printer.presets,
            "AnkerMake M5C 0.4 mm Nozzle": { ...noNozzle, nozzle_diameter: "0.4,0.6" },
          },
        },
      },
    };
    // The printer the backend picks for a nozzle is the one checked: the first within a millionth of it.
    const odd = "Odd M5C 0.4 mm Nozzle";
    const oddEntry = { ...committed.printers[m5c04], preset: odd, nozzle: "0.4000001" };
    const withOdd = {
      ...committed,
      printers: [oddEntry, ...committed.printers],
      configs: {
        ...committed.configs,
        printer: {
          ...committed.configs.printer,
          presets: {
            ...committed.configs.printer.presets,
            [odd]: { ...m5c04Settings, nozzle_diameter: "0.4000001,0.6" },
          },
        },
      },
    };
    expect(catalogueProblems(withOdd)).toEqual([`${odd} doesn't save nozzle_diameter 0.4 alone`]);
    expect(catalogueProblems(twoNozzles)).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save nozzle_diameter 0.4 alone",
    ]);
    // Without its layer heights' limits, a copy would keep any height the designer set.
    const { max_layer_height: _max, ...unlimited } = m5c04Settings;
    const limitless = (settings: object) => ({
      ...committed,
      configs: {
        ...committed.configs,
        printer: {
          ...committed.configs.printer,
          presets: { ...committed.configs.printer.presets, "AnkerMake M5C 0.4 mm Nozzle": settings },
        },
      },
    });
    expect(m5c04Settings).toMatchObject({ min_layer_height: "0.08", max_layer_height: "0.32" });
    expect(catalogueProblems(limitless(unlimited))).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save its min and max layer heights",
    ]);
    expect(catalogueProblems(limitless({ ...m5c04Settings, max_layer_height: "1e309" }))).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save its min and max layer heights",
    ]);
    expect(catalogueProblems(limitless({ ...m5c04Settings, min_layer_height: "0.4" }))).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save its min and max layer heights",
    ]);
    // A variant naming another nozzle than the one it saves.
    expect(catalogueProblems(limitless({ ...m5c04Settings, printer_variant: "0.6" }))).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle doesn't save printer_variant 0.4",
    ]);
    // One the slicer skips: of a model, or in a variant, the bundle doesn't declare.
    expect(catalogueProblems({ ...committed, undeclared: ["AnkerMake M5C 0.4 mm Nozzle"] })).toEqual([
      "AnkerMake M5C 0.4 mm Nozzle isn't of a model and variant the bundle declares",
    ]);
    // A filament whose condition on prints reads more than the print's notes: a copy may save other values of those.
    const petg = committed.filaments["PETG (White)"];
    const heightBound = {
      ...committed,
      filaments: {
        ...committed.filaments,
        "PETG (White)": { ...petg, printsCondition: `layer_height == 0.2 and ${petg.printsCondition}` },
      },
    };
    expect(petg.printsCondition).toMatch(/notes/);
    expect(catalogueProblems(heightBound)).toEqual([
      "filament PETG (White)'s condition on prints reads layer_height, which a copy may change",
    ]);
    // A limit the slicer reads as no number (it takes 0x1 for 0, not 1).
    for (const limits of [{ max_layer_height: "0x1" }, { min_layer_height: "0x1" }])
      expect(catalogueProblems(limitless({ ...m5c04Settings, ...limits }))).toEqual([
        "AnkerMake M5C 0.4 mm Nozzle doesn't save its min and max layer heights",
      ]);
    expect(mendedColour("#0DODOD")).toBe("#0D0D0D");
    expect(mendedColour("#0d0d0dFF")).toBe("#0d0d0dFF");
    expect(mendedColour("#BOOK12")).toBe("#BOOK12");
    expect(defaultPrintFor("Normal - M5C 0.2mm - PLA+ Basic", "0.8", ["Normal - M5C 0.8mm - PLA+ Basic"])).toBe(
      "Normal - M5C 0.8mm - PLA+ Basic",
    );
    expect(defaultPrintFor("Normal - M5C 0.4mm - PLA+ Basic", "0.4", ["Normal - M5C 0.4mm - PLA+ Basic"])).toBe(
      "Normal - M5C 0.4mm - PLA+ Basic",
    );
    // A blank one, PrusaSlicer's default, names none.
    expect(defaultPrintFor("", "0.4", ["Normal - M5C 0.4mm - PLA+ Basic"])).toBeNull();
  });

  it("saves the presets' names escaped as single texts, so the slicer reads them back as they are", async () => {
    expect(prusaText("PLA\\new\r\n")).toBe("PLA\\\\new\\r\\n");
    expect(prusaTextValue(prusaText("PLA\\new\r\n"))).toBe("PLA\\new\r\n");
    expect(prusaTextValue("M5\\ 0.4")).toBe("M5 0.4");
    expect(prusaTextValue("M5\\")).toBeNull();
    // A catalogue naming its print and printer with a backslash: the copy names them escaped.
    const file = path.resolve(__dirname, "../assets/slicers/eufystudio3d.json");
    const renamed = fs
      .readFileSync(file, "utf8")
      .replaceAll('"Normal - M5C 0.4mm - PLA+ Basic"', JSON.stringify("Normal\\new M5C 0.4mm"))
      .replaceAll('"AnkerMake M5C 0.4 mm Nozzle"', JSON.stringify("AnkerMake\\M5C 0.4"));
    const read = fs.readFileSync;
    const spy = vi
      .spyOn(fs, "readFileSync")
      .mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) =>
        p === file ? renamed : (read as (...a: unknown[]) => unknown)(p, ...rest)) as typeof fs.readFileSync);
    try {
      vi.resetModules();
      const fresh = await import("../src/printers/eufyStudioPresets");
      const config = fresh.eufyConfig({
        printer: "AnkerMake\\M5C 0.4",
        print: "Normal\\new M5C 0.4mm",
        filament: "AnkerMake PLA+ Basic (Black)",
        layerHeight: 0.2,
      });
      expect([config.printer_settings_id, config.print_settings_id]).toEqual([
        "AnkerMake\\\\M5C 0.4",
        "Normal\\\\new M5C 0.4mm",
      ]);
    } finally {
      spy.mockRestore();
      vi.resetModules();
    }
  });

  it("writes the configuration as eufyMake Studio does: what wrote it, a blank line, then each setting by name", () => {
    const text = prusaConfigText(
      { layer_height: "0.2", bed_shape: "0x0,220x0,220x220,0x220" },
      "Thingport for eufyMake Studio 3D 1.5.27_E1.8.0",
      new Date("2026-12-02T18:20:20.123Z"),
    );
    expect(text).toBe(
      "; generated by Thingport for eufyMake Studio 3D 1.5.27_E1.8.0 on 2026-12-02 at 18:20:20 UTC\n\n" +
        "; bed_shape = 0x0,220x0,220x220,0x220\n; layer_height = 0.2\n",
    );
  });

  it("quotes a text list's item only where PrusaSlicer does", () => {
    expect(prusaListItem("PLA")).toBe("PLA");
    expect(prusaListItem("PETG (White)")).toBe('"PETG (White)"');
    expect(prusaListItem("")).toBe('""');
    expect(prusaListItem('a;b"c\\d\ne')).toBe('"a;b\\"c\\\\d\\ne"');
  });

  it("knows the catalogue's AnkerMake printers by nozzle, and a project's printer by its preset", () => {
    expect(m5c().preset).toBe("AnkerMake M5C 0.4 mm Nozzle");
    expect(eufyPrinter("ankermake-m5", "0.80")?.preset).toBe("AnkerMake M5 0.8 mm Nozzle");
    // Its default print its own nozzle's, where eufyMake Studio's bundle names the 0.2 mm nozzle's.
    expect(eufyPrinter("ankermake-m5c", "0.8")?.defaultPrint).toBe("Normal - M5C 0.8mm - PLA+ Basic");
    expect(eufyPrinter("ankermake-m5c", "0.25")).toBeNull();
    expect(eufyPrinter("bambulab-p1s", "0.4")).toBeNull();
    expect(eufyPrinterOf("AnkerMake M5 0.6 mm Nozzle")).toEqual({ id: "ankermake-m5", nozzle: "0.6" });
    // The all-metal hotend's presets are for a printer the catalogue doesn't list.
    expect(eufyPrinterOf("AnkerMake M5 All Metal Hotend 0.4 mm Nozzle")).toBeNull();
    expect(eufyPrinterOf("Bambu Lab P1S 0.4 nozzle")).toBeNull();
  });

  /** What the generator makes of a bundle of these lines. */
  function built(lines: string[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eufy-bundle-"));
    try {
      fs.writeFileSync(path.join(dir, "Anker.ini"), ["[vendor]", "config_version = 1", ...lines].join("\n"));
      return buildPresets(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const PRINTER = ["[printer:P]", "printer_model = M5C", "nozzle_diameter = 0.4"];

  it("notes a printer of a model or variant the bundle doesn't declare, each read as text as PrusaSlicer reads them", () => {
    const undeclared = (models: string[], ...printer: string[]) =>
      built([
        ...models,
        ...PRINTER,
        ...printer,
        "[print:N]",
        "layer_height = 0.2",
        "[filament:F]",
        "filament_type = PLA",
      ]).undeclared;
    const declaredM5C = ["[printer_model:M5C]", "variants = 0.4; 0.6"];
    expect(undeclared(declaredM5C, "printer_variant = 0.4")).toEqual([]);
    expect(undeclared(declaredM5C, "printer_variant = 0.6")).toEqual([]);
    expect(undeclared(declaredM5C, "printer_variant = 0.40")).toEqual(["P"]);
    expect(undeclared(declaredM5C)).toEqual(["P"]);
    expect(undeclared(["[printer_model:M5]", "variants = 0.4"], "printer_variant = 0.4")).toEqual(["P"]);
    // A model with no variants isn't one.
    expect(undeclared(["[printer_model:M5C]", "variants ="], "printer_variant = 0.4")).toEqual(["P"]);
  });

  it("saves no colour for a filament the bundle gives none", () => {
    const bundle = built([...PRINTER, "[print:N]", "layer_height = 0.2", "[filament:F]", "filament_type = PLA"]);
    expect(bundle.filaments.F.colour).toBeNull();
    expect({ ...bundle.configs.filament.common, ...bundle.configs.filament.presets.F }).not.toHaveProperty(
      "filament_colour",
    );
  });

  it("reads a bundle's lists of printers and prints, and its default filament, as PrusaSlicer does", () => {
    const bundle = built([
      ...PRINTER,
      'default_filament_profile = "F"',
      "[print:N]",
      "layer_height = 0.2",
      // Listing another printer, with no condition: not one of P's.
      "[print:Other]",
      "layer_height = 0.2",
      'compatible_printers = "Q"',
      "[filament:F]",
      "filament_type = PLA",
      // Listing another print, and its list decides over the condition every print meets.
      "[filament:G]",
      "filament_type = PLA",
      'compatible_prints = "Other"',
      "compatible_prints_condition = layer_height > 0",
      // Listing P among others.
      "[filament:H]",
      "filament_type = PLA",
      'compatible_printers = "Q";"P"',
    ]);
    const [printer] = bundle.printers;
    expect(printer.prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
    expect(printer.prints[0].filaments).toEqual(["F", "H"]);
    expect(printer.defaultFilament).toBe("F");
  });

  it("reads conditions against the settings of the printer and the print they're on, as PrusaSlicer does", () => {
    const bundle = built([
      ...PRINTER,
      "printer_vendor = Anker",
      "[print:N]",
      "layer_height = 0.2",
      "perimeters = 3",
      "fill_density = 15%",
      "[print:Thin]",
      "layer_height = 0.2",
      "perimeters = 2",
      "fill_density = 15%",
      "[filament:F]",
      "filament_type = PLA",
      'compatible_printers_condition = printer_vendor == "Anker"',
      "compatible_prints_condition = perimeters == 3 and fill_density < 20",
      "[filament:G]",
      "filament_type = PLA",
    ]);
    const prints = bundle.printers[0].prints.map((p: { name: string; filaments: string[] }) => [p.name, p.filaments]);
    expect(prints).toEqual([
      ["N", ["F", "G"]],
      ["Thin", ["G"]],
    ]);
    // A number as PrusaSlicer reads its type: a whole one as far as it's whole, 3.5 perimeters being 3, twice which isn't
    // 7, and 3mm 3; a list's items at commas, a trailing one ending it.
    const whole = built([
      ...PRINTER,
      "retract_length = 0.8,",
      "[print:N]",
      "layer_height = 0.2",
      "perimeters = 3.5",
      "[print:Suffixed]",
      "layer_height = 0.2mm",
      "perimeters = 3mm",
      "[filament:F]",
      "filament_type = PLA",
      "compatible_prints_condition = perimeters * 2 == 6 and layer_height * 2 == 0.4",
      "[filament:G]",
      "filament_type = PLA",
      "compatible_prints_condition = perimeters * 2 == 7",
      "[filament:H]",
      "filament_type = PLA",
      "compatible_printers_condition = retract_length[0] * 2 == 1.6",
    ]);
    expect(whole.printers[0].prints.map((p: { name: string; filaments: string[] }) => [p.name, p.filaments])).toEqual([
      ["N", ["F", "H"]],
      ["Suffixed", ["F", "H"]],
    ]);
    expect(whole.unreadable).toEqual([]);
    // Its height 0.2mm is 0.2 to a filament's condition on prints, and to the copy.
    expect(whole.printers[0].prints[1]).toMatchObject({ name: "Suffixed", layerHeight: 0.2 });
    // A text list item by item: `"F";"G"` is F and G.
    const listed = built([
      ...PRINTER,
      'default_filament_profile = "F";"G"',
      "[print:First]",
      "layer_height = 0.2",
      'compatible_printers_condition = default_filament_profile[0] == "F"',
      "[print:Second]",
      "layer_height = 0.2",
      'compatible_printers_condition = default_filament_profile[1] == "G"',
      "[filament:F]",
      "filament_type = PLA",
      "[filament:G]",
      "filament_type = PLA",
    ]);
    expect(listed.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["First", "Second"]);
    // A speed as a percent of another is that one's share, which isn't worked out here: a condition on it is one it
    // can't read. A speed given as one, and a percent of nothing else (fill_density), are read.
    const speeds = (speed: string) =>
      built([
        ...PRINTER,
        "[print:N]",
        "layer_height = 0.2",
        "perimeter_speed = 60",
        `external_perimeter_speed = ${speed}`,
        "fill_density = 15%",
        "[filament:F]",
        "filament_type = PLA",
        "compatible_prints_condition = external_perimeter_speed < 40 and fill_density < 20",
        "[filament:G]",
        "filament_type = PLA",
      ]);
    expect(speeds("50%").unreadable).toEqual(["external_perimeter_speed < 40 and fill_density < 20"]);
    expect(speeds("30").printers[0].prints[0].filaments).toEqual(["F", "G"]);
    expect(speeds("30").unreadable).toEqual([]);
    // A number in any form the slicer reads one: 1.5e1% and +15% are 15%.
    for (const density of ["1.5e1%", "+15%"]) {
      const written = built([
        ...PRINTER,
        "[print:N]",
        "layer_height = 0.2",
        `fill_density = ${density}`,
        "[filament:F]",
        "filament_type = PLA",
        "compatible_prints_condition = fill_density == 15",
        "[filament:G]",
        "filament_type = PLA",
      ]);
      expect(written.printers[0].prints[0].filaments).toEqual(["F", "G"]);
    }
    // A single text that reads as a number is text: a preset named 0.20 isn't 0.2.
    const named = built([
      ...PRINTER,
      "default_print_profile = 0.20",
      "[print:0.20]",
      "layer_height = 0.2",
      'compatible_printers_condition = default_print_profile == "0.20"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(named.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["0.20"]);
    // The default print by the name the slicer reads, escapes decoded, and saved as the slicer writes it.
    const escaped = built([
      ...PRINTER,
      "default_print_profile = N\\-PLA",
      "[print:N-PLA]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(escaped.printers[0].defaultPrint).toBe("N-PLA");
    // So is its model, which the backend finds the printer by, its settings keeping it as written.
    const model = built([
      "[printer:P]",
      "printer_model = M5\\C",
      "nozzle_diameter = 0.4",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(model.printers[0].model).toBe("M5C");
    expect({ ...model.configs.printer.common, ...model.configs.printer.presets.P }.printer_model).toBe("M5\\C");
    // So is its variant, which a condition reads decoded.
    const variant = built([
      ...PRINTER,
      "printer_variant = 0\\.4",
      "[print:N]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_variant == "0.4"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(variant.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
    // A preset may be named anything, an object's own words too.
    const proto = built([...PRINTER, "[print:__proto__]", "layer_height = 0.2", "[filament:F]", "filament_type = PLA"]);
    expect(proto.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["__proto__"]);
    expect(Object.hasOwn(proto.configs.print.presets, "__proto__")).toBe(true);
    const savedPrinter = { ...escaped.configs.printer.common, ...escaped.configs.printer.presets.P };
    expect(savedPrinter.default_print_profile).toBe("N-PLA");
  });

  it("reads the number of nozzles as a whole number, as PrusaSlicer types it", () => {
    // Halved as a whole number: nozzle 0, not 0.5, which isn't one.
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[filament:Halved]",
      "filament_type = PLA",
      "compatible_printers_condition = nozzle_diameter[num_extruders / 2] == 0.4",
    ]);
    expect(bundle.unreadable).toEqual([]);
    expect(bundle.printers[0].prints[0].filaments).toEqual(["Halved"]);
  });

  it("counts the nozzles PrusaSlicer reads, and reads the height as a condition does", () => {
    // No nozzle after a trailing comma: one, as PrusaSlicer counts them. 250mm is 250, there and in the catalogue.
    const bundle = built([
      "[printer:P]",
      "printer_model = M5C",
      "nozzle_diameter = 0.4,",
      "max_print_height = 250mm",
      "[print:Two]",
      "layer_height = 0.2",
      "compatible_printers_condition = num_extruders == 2 and nozzle_diameter[num_extruders - 2] == 0.4",
      "[print:One]",
      "layer_height = 0.2",
      "compatible_printers_condition = num_extruders == 1 and nozzle_diameter[0] == 0.4 and max_print_height == 250",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["One"]);
    expect(bundle.printers[0].height).toBe(250);
    expect(bundle.unreadable).toEqual([]);
    // A height past a double's range is one PrusaSlicer won't read, so a condition reading it isn't read either.
    const overflowing = built([
      ...PRINTER,
      "max_print_height = 1e309",
      "[print:High]",
      "layer_height = 0.2",
      "compatible_printers_condition = max_print_height > 200",
      "[print:Other]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_model == "M5C"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(overflowing.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["Other"]);
    expect(overflowing.printers[0].height).toBeNull();
    expect(overflowing.unreadable).toEqual(["max_print_height > 200"]);
    // One below nothing, which a condition reads as -1, isn't a height.
    const below = built([
      ...PRINTER,
      "max_print_height = -1mm",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(below.printers[0].height).toBeNull();
  });

  it("reads a true-or-false list's items, one eufyMake adds, and a single text as PrusaSlicer types them", () => {
    // `1,` is one item, which an index past it reads; `0.20` a text where the option is one.
    const bundle = built([
      ...PRINTER,
      "wipe = 1,",
      "print_host = 0.20",
      // As a system bundle loads them: on is true, true isn't.
      "use_relative_e_distances = on",
      "retract_layer_change = true",
      // An option 2.5 hasn't got, which the bundle gives as the release types it: true or false.
      "autoemit_temperature_commands = 1",
      // A number or a percent of another, read as far as it's a number where it isn't a percent.
      "first_layer_height = 0.2mm",
      "[print:Second]",
      "layer_height = 0.2",
      "compatible_printers_condition = wipe[1 + 0] == false",
      "[print:First]",
      "layer_height = 0.2",
      "compatible_printers_condition = wipe[1 + 0] == true",
      "[print:Number]",
      "layer_height = 0.2",
      'compatible_printers_condition = print_host + "x" == "0.2x"',
      "[print:Text]",
      "layer_height = 0.2",
      'compatible_printers_condition = print_host + "x" == "0.20x"',
      "[print:Words]",
      "layer_height = 0.2",
      "compatible_printers_condition = use_relative_e_distances and retract_layer_change[0] == false",
      "[print:Emits]",
      "layer_height = 0.2",
      "compatible_printers_condition = autoemit_temperature_commands == true",
      "[print:First layer]",
      "layer_height = 0.2",
      "compatible_printers_condition = first_layer_height == 0.2 and first_layer_height + 0.1 == 0.3",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual([
      "Emits",
      "First",
      "First layer",
      "Text",
      "Words",
    ]);
    expect(bundle.unreadable).toEqual([]);
    // Saved as the conditions read it, too.
    expect(bundle.configs.printer.common.print_host).toBe("0.20");
  });

  it("reads whether the printer feeds one nozzle several filaments as PrusaSlicer does, on as true", () => {
    const bundle = built([
      ...PRINTER,
      "single_extruder_multi_material = on",
      "[print:One]",
      "layer_height = 0.2",
      "compatible_printers_condition = single_extruder_multi_material",
      "[print:Several]",
      "layer_height = 0.2",
      "compatible_printers_condition = !single_extruder_multi_material",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["One"]);
    expect(bundle.unreadable).toEqual([]);
  });

  it("won't write a catalogue with a printer naming no nozzle size", () => {
    // An empty list of sizes: no nozzle to look it up by, so it isn't published as one.
    const bundle = built([
      "[printer:P]",
      "printer_model = M5C",
      "nozzle_diameter = ",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].nozzle).toBeNull();
    expect(catalogueProblems(bundle)).toContain("P saves no nozzle size");
    // Nor one whose first size isn't one, which reads as 0.
    const unread = built([
      "[printer:P]",
      "printer_model = M5C",
      "nozzle_diameter = abc",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(unread.printers[0].nozzle).toBeNull();
    expect(catalogueProblems(unread)).toContain("P saves no nozzle size");
    // Nor one past a double's range, which reads as its end.
    const huge = built([
      "[printer:P]",
      "printer_model = M5C",
      "nozzle_diameter = 1e309",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(huge.printers[0].nozzle).toBeNull();
  });

  it("types the settings PrusaSlicer 2.5 has and its release dropped, as 2.5 does", () => {
    // True or false, and a number: a single value each, so neither is indexed, and each reads as what it is.
    const refused = ["infill_only_where_needed[1 + 0] == true", "wipe_tower_x[0] == 170"];
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "infill_only_where_needed = 1",
      "wipe_tower_x = 170",
      ...refused.flatMap((condition, i) => [
        `[filament:R${i}]`,
        "filament_type = PLA",
        `compatible_prints_condition = ${condition}`,
      ]),
      "[filament:Read]",
      "filament_type = PLA",
      "compatible_prints_condition = infill_only_where_needed == true and wipe_tower_x == 170",
    ]);
    expect(bundle.printers[0].prints[0].filaments).toEqual(["Read"]);
    expect(bundle.unreadable.toSorted()).toEqual(refused.toSorted());
  });

  it("reads both choices of a ternary, as PrusaSlicer 2.5 does, so one it can't work out isn't taken", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = true ? true : (1 / 0 == 0)",
      "[print:Other]",
      "layer_height = 0.2",
      "compatible_printers_condition = true ? true : (1 / 1 == 0)",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["Other"]);
    expect(bundle.unreadable).toEqual(["true ? true : (1 / 0 == 0)"]);
  });

  it("refuses an index on a single value, a list without one, or an index by a fraction, as PrusaSlicer 2.5 does", () => {
    // The number of nozzles, the printer's model and its height are single values; the nozzles' sizes a list, of one
    // here, of fractions, which don't index even times 0; the nozzles' colours a list of text, read item by item.
    const refused = [
      "num_extruders[0] == 1",
      'printer_model[1 + 0] == "M5C"',
      "max_print_height[0 + 0] == 250",
      "z_offset[0 + 0] == 0",
      "nozzle_diameter[nozzle_diameter[0] * 0] == 0.4",
      "+nozzle_diameter == 0.4",
      "nozzle_diameter == 0.4",
      'extruder_colour == "#FF0000"',
      // An enum, which its parser gives no value of ("Unknown scalar variable type").
      'gcode_flavor == "marlin"',
      '+gcode_flavor == "marlin"',
    ];
    const bundle = built([
      ...PRINTER,
      "gcode_flavor = marlin",
      "max_print_height = 250",
      "z_offset = 0",
      'extruder_colour = "#FF0000"',
      ...refused.flatMap((condition, i) => [
        `[print:N${i}]`,
        "layer_height = 0.2",
        `compatible_printers_condition = ${condition}`,
      ]),
      "[print:Other]",
      "layer_height = 0.2",
      'compatible_printers_condition = num_extruders == 1 and printer_model == "M5C" and nozzle_diameter[num_extruders - 1] == 0.4 and max_print_height == 250 and extruder_colour[0] == "#FF0000"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["Other"]);
    expect(bundle.unreadable.toSorted()).toEqual(refused.toSorted());
    // By its type, however the bundle writes it: a single value given as a list isn't indexed either.
    const listed = built([
      ...PRINTER,
      "max_print_height = 250,300",
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = max_print_height[1 + 0] == 300",
      "[print:Other]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_model == "M5C"',
      // Read as the single number it is, as far as one is: 250.
      "[print:Single]",
      "layer_height = 0.2",
      "compatible_printers_condition = max_print_height == 250",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(listed.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["Other", "Single"]);
    expect(listed.unreadable).toEqual(["max_print_height[1 + 0] == 300"]);
  });

  it("reads a list of one empty name as naming no printer, and true-or-false settings as true or false", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "support_material = 1",
      "[print:Bare]",
      "layer_height = 0.2",
      "support_material = 0",
      // A list naming a printer called nothing: P isn't it, so the condition every print meets doesn't count.
      "[filament:Nowhere]",
      "filament_type = PLA",
      'compatible_printers = ""',
      "compatible_printers_condition = nozzle_diameter[0] > 0",
      // Blank: no list, its condition decides.
      "[filament:Anywhere]",
      "filament_type = PLA",
      "compatible_printers = ",
      "compatible_printers_condition = nozzle_diameter[0] > 0",
      "[filament:Supported]",
      "filament_type = PLA",
      "compatible_prints_condition = support_material == true",
    ]);
    const prints = bundle.printers[0].prints.map((p: { name: string; filaments: string[] }) => [p.name, p.filaments]);
    expect(prints).toEqual([
      ["Bare", ["Anywhere"]],
      ["N", ["Anywhere", "Supported"]],
    ]);
  });

  it("won't write a catalogue with a condition it can't read, rather than leave out the presets it names", () => {
    const bundle = built([
      ...PRINTER,
      "z_offset = 0",
      "[print:N]",
      "layer_height = 0.2",
      // A pattern without its closing slash.
      "compatible_printers_condition = z_offset >= -0.1 and printer_notes =~ /MK4",
      "[print:Other]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["Other"]);
    expect(bundle.unreadable).toEqual(["z_offset >= -0.1 and printer_notes =~ /MK4"]);
    // Nor a pattern that isn't one, which only fails once it's matched.
    const badPattern = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = printer_notes =~ /[/",
    ]);
    expect(badPattern.unreadable).toEqual(["printer_notes =~ /[/"]);
    // Even where an earlier operand decides it: the slicer refuses it as it reads it. One that only doesn't match is
    // no more than a mismatch.
    const decided = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_technology == "FFF" or printer_notes =~ /[/',
      "[print:Other]",
      "layer_height = 0.2",
      "compatible_printers_condition = printer_notes =~ /nothing/",
    ]);
    expect(decided.unreadable).toEqual(['printer_technology == "FFF" or printer_notes =~ /[/']);
    expect(catalogueProblems(bundle)).toContain(
      "a condition it can't read: z_offset >= -0.1 and printer_notes =~ /MK4",
    );
    // Nor one naming a setting the bundle doesn't give, wherever it is in the condition: the slicer would read its
    // default, or take the preset for every printer for a name it doesn't know.
    const unknown = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_model == "M3" and nowhere == 1',
    ]);
    expect(unknown.unreadable).toEqual(['printer_model == "M3" and nowhere == 1']);
    // One the print gives is read: support_material saved as 0 or 1.
    const supports = (saved: string[]) =>
      built([
        ...PRINTER,
        "[print:N]",
        "layer_height = 0.2",
        ...saved,
        "[filament:F]",
        "filament_type = PLA",
        "compatible_prints_condition = not support_material",
      ]);
    expect(supports(["support_material = 0"]).printers[0].prints[0].filaments).toEqual(["F"]);
    const excluded = supports(["support_material = 1"]).printers;
    expect(
      excluded.flatMap((p: { prints: { filaments: string[] }[] }) => p.prints.flatMap((print) => print.filaments)),
    ).toEqual([]);
    expect(supports([]).unreadable).toEqual(["not support_material"]);
    // Nor one reading a list with no items, which the slicer won't index: noted, not taken as a mismatch.
    const blankList = (saved: string) =>
      built([
        ...PRINTER,
        "[print:N]",
        "layer_height = 0.2",
        saved,
        "[filament:F]",
        "filament_type = PLA",
        'compatible_prints_condition = post_process[0] == ""',
      ]);
    expect(blankList("post_process = ").unreadable).toEqual(['post_process[0] == ""']);
    expect(blankList('post_process = ""').printers[0].prints[0].filaments).toEqual(["F"]);
    // Nor one reading a list of points, which the slicer reads point by point (bed_shape[0] is 0x0).
    const points = built([
      ...PRINTER,
      "bed_shape = 0x0,220x0,220x220,0x220",
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = bed_shape[0] != bed_shape[1]",
    ]);
    expect(points.unreadable).toEqual(["bed_shape[0] != bed_shape[1]"]);
  });

  it("won't write a catalogue with a list of names it can't read, nor take what it lists", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[print:Other]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
      'compatible_prints = "Other"x',
      "[filament:G]",
      "filament_type = PLA",
    ]);
    // Not read as empty, which would take F for every print.
    expect(
      bundle.printers[0].prints.map((print: { name: string; filaments: string[] }) => [print.name, print.filaments]),
    ).toEqual([
      ["N", ["G"]],
      ["Other", ["G"]],
    ]);
    expect(bundle.unreadableValues).toEqual(['"Other"x']);
    expect(catalogueProblems(bundle)).toContain('a value it can\'t read: "Other"x');
  });

  it("reads a condition's escapes as the slicer reads the setting, and won't write one ending in a lone backslash", () => {
    const bundle = built([
      ...PRINTER,
      "printer_notes = L1\\nL2",
      // `\\n` is `\n` to the pattern, a line break; `\+` is `+`.
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = printer_notes =~ /L1\\\\nL2/ and printer_model =~ /M5C\\+?/",
      "[print:Other]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N", "Other"]);
    expect(bundle.printers[0].prints[0].condition).toBe("printer_notes =~ /L1\\nL2/ and printer_model =~ /M5C+?/");
    expect(bundle.unreadable).toEqual([]);
    const lone = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = printer_model =~ /M5C/ \\",
    ]);
    expect(lone.printers.flatMap((printer: { prints: unknown[] }) => printer.prints)).toEqual([]);
    expect(lone.unreadable).toEqual(["printer_model =~ /M5C/ \\"]);
    // Noted once, as a condition.
    expect(lone.unreadableValues).toEqual([]);
  });

  it("reports a print it goes with that saves no layer height, rather than leaving it out", () => {
    // The slicer would print it at its default height, which isn't eufyMake Studio's known: the catalogue isn't written.
    const heightless = built([...PRINTER, "[print:N]", "perimeters = 2", "[filament:F]", "filament_type = PLA"]);
    expect(heightless.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
    expect(catalogueProblems(heightless)).toContain("print N has no layer height");
    // Nor left out through a filament's condition on its height, which can't be read without one; one it saves is read.
    const conditioned = (height: string[]) =>
      built([
        ...PRINTER,
        "[print:N]",
        ...height,
        "[filament:F]",
        "filament_type = PLA",
        "compatible_prints_condition = layer_height == 0.3",
      ]);
    expect(catalogueProblems(conditioned([]))).toContain("a condition it can't read: layer_height == 0.3");
    expect(conditioned(["layer_height = 0.3"]).printers[0].prints[0].filaments).toEqual(["F"]);
    // A blank one is none too, not a height of 0.
    expect(conditioned(["layer_height = "]).unreadable).toEqual(["layer_height == 0.3"]);
  });

  it("carries no condition for a preset its list says it's for, as the slicer reads none then", () => {
    const bundle = built([
      ...PRINTER,
      "max_print_height = 250",
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers = P",
      'compatible_printers_condition = printer_model == "M5"',
      "[filament:F]",
      "filament_type = PLA",
      "compatible_printers = P",
      'compatible_printers_condition = printer_model == "M5"',
      "compatible_prints = N",
      "compatible_prints_condition = layer_height == 0.3",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string; condition: string }) => print.condition)).toEqual([
      "",
    ]);
    expect(bundle.filaments.F).toMatchObject({ printersCondition: "", printsCondition: "" });
    // A printer's height as the slicer reads it, a decimal: JavaScript would read 0xFA as 250.
    expect(bundle.printers[0].height).toBe(250);
    const hex = built([...PRINTER, "max_print_height = 0xFA", "[print:N]", "layer_height = 0.2", "[filament:F]"]);
    expect(hex.printers[0].height).toBeNull();
  });

  it("keeps a condition's own quotes, and reads notes' escapes as the slicer reads them", () => {
    const bundle = built([
      ...PRINTER,
      "printer_notes = L1\\rL2",
      "[print:N]",
      "layer_height = 0.2",
      // Quotes at both ends that are the expression's, not the setting's.
      'compatible_printers_condition = "P" == printer_preset and printer_preset == "P"',
      "[print:R]",
      "layer_height = 0.2",
      "compatible_printers_condition = printer_notes =~ /L1\\\\rL2/",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.unreadable).toEqual([]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N", "R"]);
    // Notes the slicer won't load: the catalogue isn't written.
    const lone = built([...PRINTER, "printer_notes = PRINTER_VENDOR \\", "[print:N]", "layer_height = 0.2"]);
    expect(catalogueProblems(lone)).toContain("a value it can't read: PRINTER_VENDOR \\");
    // Nor any other single text, which keeps its quotes and has its escapes read like them.
    const vendor = (value: string, condition: string) =>
      built([
        ...PRINTER,
        `printer_vendor = ${value}`,
        "[print:N]",
        "layer_height = 0.2",
        `compatible_printers_condition = ${condition}`,
        "[filament:F]",
        "filament_type = PLA",
      ]);
    const quoted = vendor('"Anker"', 'printer_vendor =~ /"Anker"/');
    expect(quoted.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
    expect(vendor("Anker", 'printer_vendor == "Anker"').printers[0].prints).toHaveLength(1);
    expect(vendor("An\\nker", "printer_vendor =~ /An\\nker/").printers[0].prints).toHaveLength(1);
    expect(vendor("Anker \\", "1").unreadableValues).toEqual(["Anker \\"]);
  });

  it("reads only the presets' sections for values the slicer won't load, as it skips the others", () => {
    const skipped = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
      "[quality]",
      "notes = draft \\",
    ]);
    expect(skipped.unreadableValues).toEqual([]);
    expect(skipped.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
  });

  it("won't write a catalogue with a text list the slicer won't load, in any preset", () => {
    const bundle = built([
      ...PRINTER,
      'default_filament_profile = "F"x',
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
      "[filament:*unused*]",
      'filament_type = "PLA";"PETG"x',
      'filament_colour = "#FFFFFFCF"x',
    ]);
    expect(bundle.unreadableValues).toEqual(['"#FFFFFFCF"x', '"F"x', '"PLA";"PETG"x']);
    expect(catalogueProblems(bundle)).toContain('a value it can\'t read: "F"x');
    // A quoted list it reads, a bare one and a blank one are fine.
    const fine = built([
      ...PRINTER,
      'default_filament_profile = "F"',
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA;PETG",
      "filament_notes = ",
      'filament_colour = "#FFFFFF"',
      "[filament:G]",
      "filament_type = PLA",
      "filament_colour = #000000",
    ]);
    expect(fine.unreadableValues).toEqual([]);
  });

  it("won't write a catalogue with a nil PrusaSlicer 2.5 refuses, in a list that can't hold one", () => {
    const bundle = built([
      ...PRINTER,
      "retract_length = 0.8,nil",
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers_condition = retract_length[0] * 2 == 1.6",
      "[filament:F]",
      "filament_type = PLA",
      // A filament's override of the printer's retraction may be nil.
      "filament_retract_length = nil",
    ]);
    expect(bundle.unreadableValues).toEqual(["0.8,nil"]);
    expect(catalogueProblems(bundle)).toContain("a value it can't read: 0.8,nil");
    // A trailing comma ends the list, with no nil in it.
    const fine = built([
      ...PRINTER,
      "retract_length = 0.8,",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
      "filament_retract_length = nil",
      // One the release lets hold a nil, which 2.5 hasn't got.
      "idle_temperature = nil",
    ]);
    expect(fine.unreadableValues).toEqual([]);
  });

  it("won't write a catalogue with parents it can't read, a printer's setting in a print condition, or a broken condition a list overrules", () => {
    const parents = built([...PRINTER, 'inherits = "*Base*"x', "[print:N]", "layer_height = 0.2"]);
    expect(parents.unreadableValues).toEqual(['"*Base*"x']);
    // PrusaSlicer reads a filament's condition on prints against the print's settings alone.
    const nozzle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "perimeters = 3",
      "[filament:F]",
      "filament_type = PLA",
      "compatible_prints_condition = nozzle_diameter[0] == 0.6",
      "[filament:G]",
      "filament_type = PLA",
      "compatible_prints_condition = perimeters == 3",
    ]);
    expect(nozzle.unreadable).toEqual(["nozzle_diameter[0] == 0.6"]);
    expect(nozzle.printers[0].prints[0].filaments).toEqual(["G"]);
    // A list of printers decides, and the copies carry no condition for it, but one the slicer won't load is refused.
    const listed = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "compatible_printers = P",
      "compatible_printers_condition = printer_model == M5C \\",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(listed.unreadable).toEqual(["printer_model == M5C \\"]);
    expect(listed.printers[0].prints[0].condition).toBe("");
  });

  it("won't write a catalogue whose mended default print leaves a printer without the presets it took", () => {
    const bundle = (condition: string) =>
      built([
        "[printer:P]",
        "printer_model = M5C",
        "nozzle_diameter = 0.8",
        "default_print_profile = N 0.2mm",
        "[print:N 0.8mm]",
        "layer_height = 0.2",
        `compatible_printers_condition = ${condition}`,
        "[filament:F]",
        "filament_type = PLA",
      ]);
    // Its print goes with the default it names, which is mended to that print: the copy saves the mended one.
    const named = bundle('default_print_profile == "N 0.2mm"');
    expect(named.printers[0].defaultPrint).toBe("N 0.8mm");
    expect(named.defaultMismatches).toEqual(["P"]);
    expect(catalogueProblems(named)).toContain("P takes other presets once its default print is mended");
    // One that goes with its nozzle still does.
    expect(bundle("nozzle_diameter[0] == 0.8").defaultMismatches).toEqual([]);
    // Nor one it wouldn't take by the default it named, which it would by the mended one.
    const gained = built([
      "[printer:P]",
      "printer_model = M5C",
      "nozzle_diameter = 0.8",
      "default_print_profile = N 0.2mm",
      "[print:N 0.8mm]",
      "layer_height = 0.2",
      "[print:PETG 0.8mm]",
      "layer_height = 0.2",
      'compatible_printers_condition = default_print_profile == "N 0.8mm"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(gained.printers[0].prints.map((p: { name: string }) => p.name)).toEqual(["N 0.8mm"]);
    expect(gained.defaultMismatches).toEqual(["P"]);
  });

  it("takes a blank default print for none", () => {
    const bundle = built([
      ...PRINTER,
      "default_print_profile =",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].defaultPrint).toBeNull();
  });

  it("reads a condition naming the printer's preset, as PrusaSlicer does", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_preset == "P"',
      "[print:Other]",
      "layer_height = 0.2",
      'compatible_printers_condition = printer_preset == "Q"',
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers[0].prints.map((print: { name: string }) => print.name)).toEqual(["N"]);
  });

  it("reads a filament's colour the bundle quotes", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PETG",
      'filament_colour = "#FFFFFFCF"',
    ]);
    expect(bundle.filaments.F.colour).toBe("#FFFFFFCF");
    expect({ ...bundle.configs.filament.common, ...bundle.configs.filament.presets.F }.filament_colour).toBe(
      "#FFFFFFCF",
    );
    // A quoted blank one is one blank colour, saved as one; a blank list stays none.
    const colourOf = (line: string) => {
      const b = built([...PRINTER, "[print:N]", "layer_height = 0.2", "[filament:F]", "filament_type = PLA", line]);
      return [b.filaments.F.colour, { ...b.configs.filament.common, ...b.configs.filament.presets.F }.filament_colour];
    };
    expect(colourOf('filament_colour = ""')).toEqual(["", '""']);
    expect(colourOf("filament_colour = ")).toEqual(["", ""]);
  });

  it("takes only a section named with its kind, a colon and a name for a preset", () => {
    // A bare [printer] is none, as the slicer reads presets by their "printer:" prefix; [vendor] is still read.
    const bundle = built([
      "[printer]",
      "printer_model = M5C",
      "nozzle_diameter = 0.4",
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.printers.map((p: { preset: string }) => p.preset)).toEqual(["P"]);
    expect(bundle.configVersion).toBe("1");
  });

  it("reads nothing of a section that isn't a preset's into the preset before it", () => {
    const bundle = built([
      ...PRINTER,
      "[print:N]",
      "layer_height = 0.2",
      "[quality_v2]",
      "layer_height = 0.28",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(
      bundle.printers[0].prints.map((p: { name: string; layerHeight: number }) => [p.name, p.layerHeight]),
    ).toEqual([["N", 0.2]]);
  });

  it("won't write a catalogue with a preset that inherits from itself", () => {
    const bundle = built([
      "[printer:A]",
      "inherits = B",
      "printer_model = M5C",
      "nozzle_diameter = 0.4",
      "[printer:B]",
      "inherits = A",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.cycles.length).toBeGreaterThan(0);
    expect(catalogueProblems(bundle)).toContain(`${bundle.cycles[0]} inherits from itself`);
    // A parent that isn't there is only missing, as the real bundle's is.
    const orphan = built([
      ...PRINTER,
      "inherits = *Gone*",
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect([orphan.cycles, orphan.missing]).toEqual([[], ["printer:*Gone*"]]);
  });

  it("offers no preset whose name starts with *, as the slicer drops those, but takes what others inherit from one", () => {
    const bundle = built([
      ...PRINTER,
      "[print:*Prototype]",
      "layer_height = 0.16",
      "infill_density = 30%",
      "[print:N]",
      "inherits = *Prototype",
      "layer_height = 0.2",
      "[filament:*Base]",
      "filament_type = PLA",
      "[filament:F]",
      "inherits = *Base",
    ]);
    expect(bundle.missing).toEqual([]);
    expect(bundle.printers[0].prints.map((p: { name: string; filaments: string[] }) => [p.name, p.filaments])).toEqual([
      ["N", ["F"]],
    ]);
    expect({ ...bundle.configs.print.common, ...bundle.configs.print.presets.N }).toMatchObject({
      infill_density: "30%",
    });
  });

  it("takes what a preset inherits from a parent it names in quotes", () => {
    const bundle = built([
      "[printer:*Base*]",
      "printer_model = M5C",
      "nozzle_diameter = 0.4",
      "start_gcode = G28",
      "[printer:P]",
      'inherits = "*Base*"',
      "[print:N]",
      "layer_height = 0.2",
      "[filament:F]",
      "filament_type = PLA",
    ]);
    expect(bundle.missing).toEqual([]);
    expect(bundle.printers.map((p: { preset: string }) => p.preset)).toEqual(["P"]);
    expect({ ...bundle.configs.printer.common, ...bundle.configs.printer.presets.P }).toMatchObject({
      start_gcode: "G28",
    });
    // Each name as the slicer reads it, its spaces kept, against sections named as its ini reader trims them.
    const spaced = (inherits: string) =>
      built([
        "[printer:*Base ]",
        "start_gcode = G28",
        "[printer:P]",
        "printer_model = M5C",
        "nozzle_diameter = 0.4",
        `inherits = ${inherits}`,
        "[print:N]",
        "layer_height = 0.2",
        "[filament:F]",
        "filament_type = PLA",
      ]);
    const kept = spaced('"*Base "');
    expect(kept.missing).toEqual(["printer:*Base "]);
    expect({ ...kept.configs.printer.common, ...kept.configs.printer.presets.P }).not.toHaveProperty("start_gcode");
    const bare = spaced("*Base");
    expect(bare.missing).toEqual([]);
    expect({ ...bare.configs.printer.common, ...bare.configs.printer.presets.P }).toMatchObject({ start_gcode: "G28" });
  });

  it("replaces the catalogue only with a whole new one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eufy-out-"));
    try {
      const file = path.join(dir, "catalogue.json");
      fs.writeFileSync(file, "old");
      writeWhole(file, "new");
      expect(fs.readFileSync(file, "utf8")).toBe("new");
      expect(fs.readdirSync(dir)).toEqual(["catalogue.json"]);
      // One it can't put in place (a folder in the way, EISDIR, or EPERM on Windows) leaves nothing of its own behind.
      const blocked = path.join(dir, "blocked");
      fs.mkdirSync(path.join(blocked, "inside"), { recursive: true });
      expect(() => writeWhole(blocked, "new")).toThrow(/EISDIR|EPERM|EACCES/);
      expect(fs.readdirSync(dir).toSorted()).toEqual(["blocked", "catalogue.json"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("picks the print for the filament at the nearest height, and the filament nearest its colour", () => {
    const pick = (wanted: Partial<Parameters<typeof chooseEufyPresets>[1]>) =>
      chooseEufyPresets(m5c(), { type: "PLA", name: "Generic PLA", colour: null, layerHeight: 0.2, ...wanted });

    expect(pick({ colour: "#FF0000" })).toEqual({
      printer: "AnkerMake M5C 0.4 mm Nozzle",
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      filament: "AnkerMake PLA+ Basic (Red)",
      layerHeight: 0.2,
      nearest: false,
    });
    expect(pick({ layerHeight: 0.12 }).print).toBe("Precision - M5C 0.4mm - PLA+ Basic");
    expect(pick({ layerHeight: 0.28 }).print).toBe("Fast - M5C 0.4mm - PLA+ Basic");
    // Halfway between two, the everyday one: 0.2 and 0.16 are as far from 0.18, whatever floating point makes of it.
    expect(pick({ layerHeight: 0.18 }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // A colour mistyped in eufyMake Studio's bundle (#0DODOD) is the black it means.
    expect(pick({ name: "PLA Glitter", colour: "#0D0D0D" }).filament).toBe("AnkerMake PLA+ Glitter (Black Glitter)");
    // No colour: the printer's own filament.
    expect(pick({}).filament).toBe("AnkerMake PLA+ Basic (White)");
    // A finish its name says has prints of its own, whatever their height.
    expect(pick({ name: "Bambu PLA Silk+", colour: "#FFD700" })).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Silk",
      filament: "AnkerMake PLA+ Silk (Silk Gold)",
    });
    expect(pick({ type: "PLA-CF" })).toMatchObject({ print: "Normal - M5C 0.4mm - PLA-CF", nearest: false });
    // A glass-filled PLA has none: the plain PLA's, which isn't its own.
    expect(pick({ type: "PLA-GF" })).toMatchObject({ print: "Normal - M5C 0.4mm - PLA+ Basic", nearest: true });
    expect(pick({ type: "", name: "Generic PLA-CF" }).print).toBe("Normal - M5C 0.4mm - PLA-CF");
    // No type: the material its name says, and the finish.
    expect(pick({ type: "", name: "Workshop PLA Silk", colour: "#FFD700" })).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Silk",
      filament: "AnkerMake PLA+ Silk (Silk Gold)",
    });
    // The first material its name says, which a later one doesn't change, with a plain PLA type too.
    expect(pick({ type: "", name: "Workshop PLA Silk for PLA-CF parts", colour: "#FFD700" })).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Silk",
      filament: "AnkerMake PLA+ Silk (Silk Gold)",
    });
    expect(pick({ type: "PLA", name: "Workshop PLA Silk for PLA-CF parts", colour: "#FFD700" })).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Silk",
      nearest: false,
    });
    expect(pick({ type: "PLA", name: "PLA for PLA-CF parts" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // Nor one it's only for, with no material before it: a plain PLA, on its own print.
    expect(pick({ type: "PLA", name: "Workshop spool for PLA-CF parts" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      nearest: false,
    });
    expect(pick({ type: "PLA", name: "Generic PLA-CF" }).print).toBe("Normal - M5C 0.4mm - PLA-CF");
    // A glass-filled one too, which has no print of its own, and another material's filled one.
    expect(pick({ type: "PLA", name: "Generic PLA-GF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      nearest: true,
    });
    expect(pick({ type: "PETG", name: "Generic PETG-CF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PETG",
      nearest: true,
    });
    expect(pick({ type: "PETG", name: "PETG for PETG-CF parts" }).nearest).toBe(false);
    // A plain nylon named for its carbon-filled kind is that, which has a print; named for it later, plain.
    expect(pick({ type: "PA", name: "Generic PA-CF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PA-CF",
      nearest: false,
    });
    expect(pick({ type: "PA", name: "PA for PA-CF parts" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // Any carbon-filled nylon it names first: a PA6-CF too.
    expect(pick({ type: "PA", name: "Generic PA6-CF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PA-CF",
      nearest: false,
    });
    expect(pick({ type: "PA", name: "PA for PA6-CF parts" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // A finish from what it is, not what it's for, in its name or its type.
    expect(pick({ type: "PLA", name: "Generic PLA for metal parts" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      nearest: false,
    });
    expect(pick({ type: "PLA (for silk trim)", name: "Generic PLA" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // The first finish its name says, not one it's for.
    expect(pick({ type: "PLA", name: "Workshop PLA Matte for silk trim" })).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Matte",
      nearest: false,
    });
    expect(pick({ type: "", name: "Bambu PETG HF" }).print).toBe("Normal - M5C 0.4mm - PETG");
    // Nylon only as its labels name it: "Pastel" isn't one.
    expect(pick({ type: "", name: "Pastel PETG" }).print).toBe("Normal - M5C 0.4mm - PETG");
    expect(pick({ type: "", name: "Generic PA6-CF" }).print).toBe("Normal - M5C 0.4mm - PA-CF");
    // AnkerMake's own filaments, named with their brand first, as eufyMake Studio's projects have them.
    expect(
      pick({ type: "AnkerMake PLA+ Silk", name: "AnkerMake PLA+ Silk (Silk Gold)", colour: "#FFD700" }),
    ).toMatchObject({
      print: "Fast - M5C 0.4mm - PLA+ Silk",
      filament: "AnkerMake PLA+ Silk (Silk Gold)",
    });
    // The type's finish over its name's.
    expect(pick({ type: "AnkerMake PLA+ Matte", name: "Matte PLA for silk trim" }).print).toBe(
      "Fast - M5C 0.4mm - PLA+ Matte",
    );
    // A Basic type is basic, whatever finish its name says.
    expect(pick({ type: "AnkerMake PLA+ Basic", name: "Basic PLA for silk trim" }).print).toBe(
      "Normal - M5C 0.4mm - PLA+ Basic",
    );
    // Nor a PLA whose type says more than PLA: a Matte named for PLA-CF parts is matte.
    expect(pick({ type: "AnkerMake PLA+ Matte", name: "Matte PLA for PLA-CF parts" }).print).toBe(
      "Fast - M5C 0.4mm - PLA+ Matte",
    );
    // Plain nylon has no preset, the carbon-filled ones the PA-CF.
    expect(pick({ type: "PA" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    expect(pick({ type: "PA6-CF" }).print).toBe("Normal - M5C 0.4mm - PA-CF");
    // A name saying PLA-CF doesn't make another material one.
    expect(pick({ type: "PETG", name: "PETG for PLA-CF parts" }).print).toBe("Normal - M5C 0.4mm - PETG");
    expect(pick({ type: "PETG (for PLA-CF parts)" }).print).toBe("Normal - M5C 0.4mm - PETG");
    // Nor one it has no print for: its everyday print, not the PLA-CF one.
    expect(pick({ type: "HIPS", name: "HIPS support for PLA-CF parts" }).print).toBe("Normal - M5C 0.4mm - PLA+ Basic");
    // White, not the clear one of the same colour.
    expect(pick({ type: "PETG", colour: "#FFFFFF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PETG",
      filament: "PETG (White)",
    });
    // A material it has no print for: its everyday one, which it says.
    expect(pick({ type: "TPU", layerHeight: 0.12 })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      filament: "AnkerMake PLA+ Basic (White)",
      nearest: true,
    });
    expect(pick({ type: "", name: "Generic PA" }).nearest).toBe(true);
    // Nor for one whose name says a material the printers have no print of, before one it's for.
    expect(pick({ type: "", name: "HIPS support for PLA-CF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      nearest: true,
    });
    expect(pick({ type: "", name: "Generic HIPS" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PLA+ Basic",
      nearest: true,
    });
    // Not for one naming no material.
    expect(pick({ type: "", name: "Mystery spool" }).nearest).toBe(false);
    // One near a material it has prints of goes on those, and says so too: an ASA isn't an ABS.
    expect(pick({ type: "ASA" })).toMatchObject({ print: "Normal - M5C 0.4mm - ABS", nearest: true });
    expect(pick({ type: "PCTG" })).toMatchObject({ print: "Normal - M5C 0.4mm - PETG", nearest: true });
    expect(pick({ type: "ABS" })).toMatchObject({ print: "Normal - M5C 0.4mm - ABS", nearest: false });
    // A filled one too: no PETG-CF print, so the plain PETG's, which isn't its own.
    expect(pick({ type: "PETG-CF" })).toMatchObject({ print: "Normal - M5C 0.4mm - PETG", nearest: true });
    expect(pick({ type: "ASA-GF" })).toMatchObject({ print: "Normal - M5C 0.4mm - ABS", nearest: true });
    // As its name says where it has no type, the filler kept.
    expect(pick({ type: "", name: "Generic PETG-CF" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PETG",
      nearest: true,
    });
    expect(pick({ type: "", name: "Generic PETG" })).toMatchObject({
      print: "Normal - M5C 0.4mm - PETG",
      nearest: false,
    });
    // A finish the nozzle has no print of goes on the plain PLA's, and says so; one it has doesn't.
    const m5c06 = eufyPrinter("ankermake-m5c", "0.6")!;
    expect(
      chooseEufyPresets(m5c06, { type: "AnkerMake PLA+ Matte", name: "", colour: null, layerHeight: 0.2 }),
    ).toMatchObject({ print: "Normal - M5C 0.6mm - PLA+ Basic", nearest: true });
    expect(pick({ type: "AnkerMake PLA+ Matte" }).nearest).toBe(false);
  });

  it("picks the print at the nearest height whatever order the printer lists them in", () => {
    // A millionth of a millimetre apart: each pair near alike, the outer two not, which would make the order a cycle
    // were near alike a tie.
    const print = (name: string, layerHeight: number, quality: string) => ({
      name,
      layerHeight,
      notes: ["F_PLA__Basic", quality],
      condition: "",
      filaments: ["AnkerMake PLA+ Basic (Black)"],
    });
    const prints = [print("A", 0.2, "P_FAST"), print("B", 0.2000008, "P_PRECISION"), print("C", 0.2000016, "P_NORMAL")];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    const picked = orders.map(
      (order) =>
        chooseEufyPresets(
          { ...m5c(), prints: order.map((i) => prints[i]) },
          { type: "PLA", name: "Generic PLA", colour: null, layerHeight: 0.2 },
        ).print,
    );
    expect(new Set(picked)).toEqual(new Set(["A"]));
  });

  it("won't put a print together with a filament it doesn't go with", () => {
    const choice = {
      printer: "AnkerMake M5C 0.4 mm Nozzle",
      print: "Normal - M5C 0.4mm - PETG",
      layerHeight: 0.2,
      nearest: false,
    };
    expect(() => eufyConfig({ ...choice, filament: "ABS (Black)" })).toThrow(/isn't for/);
    expect(eufyConfig({ ...choice, filament: "PETG (Black)" }).filament_settings_id).toBe('"PETG (Black)"');
  });

  it("puts the presets' names and how they go together in the configuration", () => {
    const config = eufyConfig(
      chooseEufyPresets(m5c(), { type: "PETG", name: "", colour: "#000000", layerHeight: 0.2 }),
    );
    expect(config).toMatchObject({
      printer_settings_id: "AnkerMake M5C 0.4 mm Nozzle",
      print_settings_id: "Normal - M5C 0.4mm - PETG",
      filament_settings_id: '"PETG (Black)"',
      printer_model: "M5C",
      nozzle_diameter: "0.4",
      bed_shape: "0x0,220x0,220x220,0x220",
    });
    expect(config.compatible_printers_condition_cummulative).toMatch(
      /^"printer_notes=~.*MACHINE_M5C_.*";".*F_PETG.*"$/,
    );
    expect(config.compatible_prints_condition_cummulative).toBe(
      '"notes=~/.*(PRINT_COMPATIBLE).*/ and notes=~/.*(PETG).*/"',
    );
    expect(() =>
      eufyConfig({ printer: "AnkerMake M5C 0.4 mm Nozzle", print: "Nope", filament: "PETG (Black)", layerHeight: 0.2 }),
    ).toThrow(/isn't for AnkerMake M5C/);
  });
});
