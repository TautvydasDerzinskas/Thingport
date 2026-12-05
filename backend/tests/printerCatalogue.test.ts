import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  brandPrinters,
  printer,
  printerBrands,
  printerCoverFile,
  printerForName,
  printerSummaries,
  printersForBambuCode,
} from "../src/printers/catalogue";
// The generator's own parts (scripts/printers), which the committed catalogue is made with.
import { Condition } from "../../scripts/printers/lib/condition.mjs";
import { alternatives, nameKey, splitConfig, stripBrand } from "../../scripts/printers/lib/identity.mjs";
import { readOrcaProfiles } from "../../scripts/printers/lib/orca.mjs";

const DIR = path.resolve(__dirname, "../assets/printers");

describe("the committed printer catalogue", () => {
  it("lists each printer once, under a brand it has, with a bed, nozzles and extruders that make sense", () => {
    const printers = printerSummaries();
    expect(printers.length).toBeGreaterThan(900);
    expect(new Set(printers.map((p) => p.id)).size).toBe(printers.length);
    const brands = new Map(printerBrands().map((b) => [b.id, b]));
    const wrong = printers.filter(
      (p) =>
        !brands.has(p.brand) ||
        !p.id.startsWith(`${p.brand}-`) ||
        (p.bed && !(p.bed.x > 0 && p.bed.y > 0)) ||
        !(p.height === null || p.height > 0) ||
        !p.nozzles.length ||
        p.nozzles.some((n) => !(Number(n) > 0 && Number(n) < 10)) ||
        !(p.extruders >= 1),
    );
    expect(wrong.map((p) => p.id)).toEqual([]);
    const miscounted = [...brands.values()].filter(
      (b) => printers.filter((p) => p.brand === b.id).length !== b.printers,
    );
    expect(miscounted.map((b) => b.id)).toEqual([]);
  });

  it("has every brand's printers in full in that brand's file, and a picture for those that say so", () => {
    const covers = new Set(fs.readdirSync(path.join(DIR, "covers")));
    const pictured = new Set<string>();
    const wrong: string[] = [];
    for (const b of printerBrands()) {
      const full = brandPrinters(b.id);
      const listed = printerSummaries().filter((p) => p.brand === b.id);
      if (
        full
          .map((p) => p.id)
          .toSorted()
          .join() !==
        listed
          .map((p) => p.id)
          .toSorted()
          .join()
      )
        wrong.push(`brand ${b.id}`);
      for (const p of full) {
        if (!Object.keys(p.slicers).length) wrong.push(`${p.id} has no slicer`);
        if (p.cover) pictured.add(`${p.id}.webp`);
      }
    }
    expect(wrong).toEqual([]);
    expect([...covers].toSorted()).toEqual([...pictured].toSorted());
  });

  it("knows every name it lists as one of its printers", () => {
    const { names } = JSON.parse(fs.readFileSync(path.join(DIR, "names.json"), "utf8")) as {
      names: Record<string, [string, string?]>;
    };
    const ids = new Set(printerSummaries().map((p) => p.id));
    expect(Object.entries(names).filter(([, [id]]) => !ids.has(id))).toEqual([]);
  });
});

describe("finding a printer", () => {
  it("by the name a slicer gives its preset, its model or a Cura definition, whatever the case", () => {
    expect(printerForName("Bambu Lab P1S 0.4 nozzle")).toMatchObject({
      printer: { id: "bambulab-p1s" },
      nozzle: "0.4",
    });
    expect(printerForName("bambu lab p1s")?.printer.id).toBe("bambulab-p1s");
    expect(printerForName("Original Prusa MK4S HF0.4 nozzle")).toMatchObject({
      printer: { id: "prusaresearch-mk4s" },
      nozzle: "HF0.4",
    });
    expect(printerForName("ultimaker_s5")?.printer.id).toBe("ultimaker-s5");
    expect(printerForName("My own printer")).toBeNull();
    expect(printerForName("constructor")).toBeNull();
    expect(printerForName("")).toBeNull();
  });

  it("by the model code Bambu Lab's cloud lists a bound printer under", () => {
    expect(printersForBambuCode("C12").map((p) => p.id)).toEqual(["bambulab-p1s"]);
    expect(printersForBambuCode("nope")).toEqual([]);
  });

  it("in full, with each slicer's presets for it", () => {
    const p1s = printer("bambulab-p1s")!;
    expect(p1s).toMatchObject({ brand: "bambulab", model: "P1S", height: 250, codes: { bambu: "C12" } });
    expect(p1s.bed).toMatchObject({ shape: "rectangle", x: 256, y: 256 });
    const studio = p1s.slicers.bambustudio[0].presets!["0.4"][0];
    expect(studio.name).toBe("Bambu Lab P1S 0.4 nozzle");
    expect(studio.processes.some((p) => p.name === studio.defaultProcess)).toBe(true);
    // Other makers' slicers ship Bambu Lab's printers too, under the same preset names.
    expect(Object.keys(p1s.slicers)).toEqual(
      expect.arrayContaining(["bambustudio", "orcaslicer", "crealityprintlink"]),
    );
    expect(p1s.slicers.crealityprintlink[0].presets!["0.4"][0].name).toBe("Bambu Lab P1S 0.4 nozzle");
    expect(printerCoverFile("bambulab-p1s")).toMatch(/covers[/\\]bambulab-p1s\.webp$/);
    expect(printer("nope")).toBeNull();
  });
});

describe("the catalogue generator", () => {
  it("reads PrusaSlicer's compatible_printers_condition without eval", () => {
    const env = {
      printer_notes: "PRINTER_VENDOR_PRUSA3D PRINTER_MODEL_MK4S",
      printer_model: "MK4S",
      nozzle_diameter: [0.4],
      nozzle_high_flow: [false],
      num_extruders: 1,
    };
    expect(new Condition("printer_notes=~/.*PRINTER_MODEL_MK4S.*/ and nozzle_diameter[0]==0.4").test(env)).toBe(true);
    expect(new Condition("nozzle_diameter[0]==0.6 or nozzle_high_flow[0]").test(env)).toBe(false);
    expect(new Condition('printer_model=="MK4S" and ! (num_extruders > 1)').test(env)).toBe(true);
    expect(() => new Condition("unknown_variable == 1").test(env)).toThrow(/unknown variable/);
    expect(() => new Condition("nozzle_diameter[0] ==")).toThrow(/unexpected/);
  });

  it("reads a condition as the slicers' own parser does", () => {
    const env = { nozzle_diameter: [0.4, 0.6], bed_shape: [], num_extruders: 1 };
    const test = (src: string) => new Condition(src).test(env);
    // Signs, before a number or a variable.
    expect(test("-num_extruders < 0 and +num_extruders == 1 and -(0.4) == -nozzle_diameter[0]")).toBe(true);
    // Numbers are equal within 1e-8, and order strictly.
    expect(test("num_extruders == 1.000000001")).toBe(true);
    expect(test("num_extruders == 1.0000001")).toBe(false);
    expect(test("num_extruders < 1.000000001 and num_extruders > 0.999999999")).toBe(true);
    expect(test("num_extruders <= 1 and num_extruders >= 1 and !(num_extruders < 1)")).toBe(true);
    // Past a list's end or before its start, its first value; an empty one has none.
    expect(test("nozzle_diameter[5] == 0.4")).toBe(true);
    expect(test("nozzle_diameter[-1] == 0.4")).toBe(true);
    expect(() => test("bed_shape[0] == 0")).toThrow(/empty vector/);
    // A value the slicer won't read (null) is none, even to a test it would fail.
    expect(() => new Condition("nozzle_diameter[1] != 0.6").test({ nozzle_diameter: [0.4, null] })).toThrow(
      /isn't readable/,
    );
    // A regex ends with its slash. An index is any expression that comes to a whole number.
    expect(() => new Condition("printer_notes =~ /.*MK4.*")).toThrow(/unterminated regex/);
    expect(test("nozzle_diameter[num_extruders] == 0.6 and nozzle_diameter[(num_extruders)] == 0.6")).toBe(true);
    expect(() => test("nozzle_diameter[0.5] == 0.4")).toThrow(/whole number/);
    expect(() => test("nozzle_diameter[nozzle_diameter[0]] == 0.4")).toThrow(/whole number/);
    // A single value reads as a list of one, its index read all the same.
    expect(test("num_extruders[0] == 1 and num_extruders[3] == 1")).toBe(true);
    expect(() => test("num_extruders[0.5] == 1")).toThrow(/whole number/);
    expect(() =>
      new Condition("num_extruders[-printer_notes] == 2").test({ num_extruders: 1, printer_notes: "MK4" }),
    ).toThrow(/isn't a number/);
    // A sign on text is refused even past an operand that decides the rest, as the slicers read every one; one on a
    // number there is fine.
    const fff = { printer_technology: "FFF", printer_notes: "MK4", num_extruders: 1 };
    const sla = 'printer_technology == "SLA"';
    expect(() => new Condition(`${sla} and -printer_notes > 0`).test(fff)).toThrow(/isn't a number/);
    expect(() => new Condition(`!(${sla}) or +printer_notes > 0`).test(fff)).toThrow(/isn't a number/);
    expect(new Condition(`${sla} and -num_extruders < 0`).test(fff)).toBe(false);
    // So is a pattern that isn't one, past an operand that decides the rest; one that compiles and doesn't match is fine.
    expect(() => new Condition("+num_extruders == 1 or printer_notes =~ /[/").test(fff)).toThrow(
      /Invalid regular expression/,
    );
    expect(new Condition("+num_extruders == 1 or printer_notes =~ /.*XL.*/").test(fff)).toBe(true);
  });

  it("reads an Orca printer's own settings in a process's condition, a nozzle size that isn't a number as none", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-profiles-"));
    const write = (file: string, json: object) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), JSON.stringify(json));
    };
    try {
      write("Acme.json", {
        name: "Acme",
        machine_model_list: [{ name: "Acme One", sub_path: "machine/Acme One.json" }],
      });
      write("Acme/machine/Acme One.json", { type: "machine_model", name: "Acme One" });
      for (const [name, sizes] of [
        ["Acme One 0.4 nozzle", ["0.4"]],
        ["Acme One odd nozzle", ["abc"]],
        ["Acme One three nozzles", ["0.4", "abc", "0.6"]],
      ])
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          nozzle_diameter: sizes,
          // Read beside the nozzle sizes, as the slicer reads the machine's own.
          ...(name === "Acme One 0.4 nozzle" ? { min_layer_height: ["0.07"], max_layer_height: ["0.28"] } : {}),
        });
      for (const [name, condition] of [
        ["Fine", "nozzle_diameter[0] <= 0.5"],
        ["Second", "nozzle_diameter[1] == 0.6"],
        ["Third", "nozzle_diameter[2] == 0.6"],
        ["Layers", 'printer_technology == "FFF" or min_layer_height[0] > 0 and max_layer_height[0] < 0.3'],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const { variants } = readOrcaProfiles(dir, {}).vendors[0].models[0];
      const fits = variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name).toSorted()]);
      // The sizes after one that isn't a number keep their places.
      expect(Object.fromEntries(fits)).toEqual({
        "Acme One 0.4 nozzle": ["Fine", "Layers"],
        "Acme One odd nozzle": [],
        "Acme One three nozzles": ["Fine", "Third"],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the same printer alike whatever the slicer calls it", () => {
    expect(nameKey("Ender-3 V2")).toBe("ender3v2");
    expect(nameKey("4Max Pro 2.0")).toBe(nameKey("4Max Pro 2"));
    expect(stripBrand("Bambu Lab P1S", "Bambu Lab")).toBe("P1S");
    expect(stripBrand("Original Prusa MK4S", "Prusa Research")).toBe("MK4S");
    expect(splitConfig("MK4S MMU3")).toMatchObject({ model: "MK4S", labels: ["MMU3"], multiMaterial: ["Prusa MMU3"] });
    expect(splitConfig("H2D Combo")).toMatchObject({ model: "H2D", labels: ["Combo"] });
    expect(alternatives("MK3S & MK3S+")).toEqual(["MK3S", "MK3S+"]);
    expect(alternatives("CORE One & One+")).toEqual(["CORE One", "CORE One+"]);
  });
});
