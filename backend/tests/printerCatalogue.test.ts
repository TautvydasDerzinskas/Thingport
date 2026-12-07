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
import { Condition, optionValue, prusaBool, slicerFloats } from "../../scripts/printers/lib/condition.mjs";
import { alternatives, nameKey, splitConfig, stripBrand } from "../../scripts/printers/lib/identity.mjs";
import { mergeCatalogue } from "../../scripts/printers/lib/merge.mjs";
import { readOrcaProfiles } from "../../scripts/printers/lib/orca.mjs";
import { SLICER_TABLES } from "../../scripts/printers/lib/optionTypes.mjs";
import { readPrusaProfiles } from "../../scripts/printers/lib/prusa.mjs";
import { writeCatalogue } from "../../scripts/printers/lib/write.mjs";
import {
  droppedKeys,
  enumListValues,
  nullableKeys,
  optionTypes,
  printerDefaults,
  slicerTables,
  variantKeys,
} from "../../scripts/printers/option-types.mjs";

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
    // A number literal as the parsers' Boost Spirit reads one: a fraction scaled by at most 10^308 (`0.1e309` is
    // 1e308) and at least 10^-614, a whole number an int.
    expect(test("nozzle_diameter[0] <= 1e308 and 0.1e309 > 1 and num_extruders > 1e-614")).toBe(true);
    expect(test("nozzle_diameter[2147483647] == 0.4")).toBe(true);
    // A whole part's digits past 17, leading zeros counted, are counted into the scale: 1 and 17 zeros, then e308, is
    // past, and so is a 1 after 17 zeros; 1 and 16 zeros isn't.
    expect(test(`num_extruders < 1${"0".repeat(16)}e308`)).toBe(true);
    // Its value from the digits gathered: a 1 after 17 zeros is counted, not gathered, so the literal is 0.
    expect(test(`nozzle_diameter[0] == 4e-1 and 0.4e1 == 4 and ${"0".repeat(17)}1e0 == 0`)).toBe(true);
    for (const src of [
      "nozzle_diameter[0] <= 1e309",
      "num_extruders > 1e-615",
      "nozzle_diameter[2147483648] == 0.4",
      `num_extruders < 1${"0".repeat(17)}e308`,
      `num_extruders < ${"0".repeat(17)}1e308`,
    ])
      expect(() => test(src)).toThrow(/number out of range/);
    // And, or and not only take true or false values; a condition holds only where it comes to true.
    expect(() => test("num_extruders == 2 and -num_extruders")).toThrow(/isn't true or false/);
    expect(() => test("num_extruders == 1 or nozzle_diameter[0]")).toThrow(/isn't true or false/);
    expect(() => test("!num_extruders")).toThrow(/isn't true or false/);
    // A condition that comes to anything else is refused, as the slicers refuse it, the text "true" too.
    expect(() => test("num_extruders")).toThrow(/isn't true or false/);
    expect(() => test("+num_extruders")).toThrow(/isn't true or false/);
    expect(() => new Condition('"true"').test({})).toThrow(/isn't true or false/);
    expect(new Condition("false").test({})).toBe(false);
    // A number beside text is written as the slicers write it, to 6 significant digits.
    const text = (src: string) => new Condition(src).test({ h: 123.4567, small: 0.00001, big: 1234567.5, d: 0.4 });
    expect(text('h == "123.457" and h != "123.4567" and d == "0.4"')).toBe(true);
    expect(text('small == "1e-05" and big == "1.23457e+06"')).toBe(true);
    // True or false only equals, or not, another such; beside text it's "true" or "false"; beside a number, refused.
    const flags = (src: string) => new Condition(src).test({ relative: false, flavour: "marlin", n: 0 });
    expect(flags("relative == false and relative != true")).toBe(true);
    expect(flags('relative == "false"')).toBe(true);
    expect(() => flags("relative != 0")).toThrow(/can't compare/);
    expect(() => flags("relative < true")).toThrow(/equal or not/);
    expect(flags('flavour == "marlin" and n == 0')).toBe(true);
    // Past a list's end, its first value, and before its start in OrcaSlicer, which PrusaSlicer refuses; an empty one
    // has none.
    expect(test("nozzle_diameter[5] == 0.4")).toBe(true);
    expect(test("nozzle_diameter[-1] == 0.4")).toBe(true);
    expect(() => new Condition("nozzle_diameter[-1] == 0.4").test(env, { prusa: true })).toThrow(/negative index/);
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
    // OrcaSlicer reads a list of numbers without an index at its first item, and refuses any other list without one;
    // PrusaSlicer refuses every list without an index, and an index on a single value.
    const orca = {
      types: new Map([
        ["nozzle_diameter", "coFloats"],
        ["extruder_colour", "coStrings"],
      ]),
    };
    const lists = { nozzle_diameter: [0.4, 0.6], extruder_colour: ["#FF0000"], num_extruders: 2 };
    expect(new Condition("nozzle_diameter == 0.4 and num_extruders[1] == 2").test(lists, orca)).toBe(true);
    expect(() => new Condition('extruder_colour == "#FF0000"').test(lists, orca)).toThrow(/without an index/);
    const prusa = { ...orca, prusa: true };
    expect(new Condition("nozzle_diameter[0] == 0.4 and num_extruders == 2").test(lists, prusa)).toBe(true);
    expect(() => new Condition("nozzle_diameter == 0.4").test(lists, prusa)).toThrow(/without an index/);
    expect(() => new Condition("num_extruders[0] == 2").test(lists, prusa)).toThrow(/not a list/);
    // A whole number beside text is written whole: an integer option's, or one written without a point.
    const layers = { wrapping_detection_layers: 1000000 };
    const integers = { types: new Map([["wrapping_detection_layers", "coInt"]]) };
    const whole = (src: string) => new Condition(src).test(layers, integers);
    expect(whole('wrapping_detection_layers == "1000000" and -wrapping_detection_layers == "-1000000"')).toBe(true);
    expect(whole('wrapping_detection_layers == "1e+06"')).toBe(false);
    expect(new Condition('wrapping_detection_layers == "1e+06"').test(layers)).toBe(true);
    expect(new Condition('1000000 == "1000000" and 1000000.0 == "1e+06"').test({})).toBe(true);
    // A minus on text is refused even past an operand that decides the rest, as the slicers read every one; one on a
    // number there is fine. A plus passes any value on as it is.
    const fff = { printer_technology: "FFF", printer_notes: "MK4", num_extruders: 1 };
    const sla = 'printer_technology == "SLA"';
    expect(() => new Condition(`${sla} and -printer_notes > 0`).test(fff)).toThrow(/isn't a number/);
    expect(new Condition(`${sla} and -num_extruders < 0`).test(fff)).toBe(false);
    expect(new Condition('+printer_notes == "MK4"').test(fff)).toBe(true);
    // So is a pattern that isn't one, past an operand that decides the rest; one that compiles and doesn't match is fine.
    expect(() => new Condition("+num_extruders == 1 or printer_notes =~ /[/").test(fff)).toThrow(
      /Invalid regular expression/,
    );
    expect(new Condition("+num_extruders == 1 or printer_notes =~ /.*XL.*/").test(fff)).toBe(true);
    // A pattern matches only text: a number is refused, as both slicers refuse it.
    expect(() => new Condition("+num_extruders =~ /1/").test(fff)).toThrow(/only text/);
    expect(new Condition("printer_notes =~ /MK.*/ and printer_notes !~ /XL/").test(fff)).toBe(true);
  });

  it("reads a condition by the slicers' grammar and value types", () => {
    const env = { nozzle_diameter: [0.4, 0.6, 0.8], num_extruders: 1, printer_notes: 'say "hi"' };
    const prusa = {
      types: new Map([
        ["nozzle_diameter", "coFloats"],
        ["num_extruders", "coInt"],
        ["printer_notes", "coString"],
      ]),
      prusa: true,
    };
    const test = (src: string) => new Condition(src).test(env, prusa);
    // An index is an additive expression, and must come to a whole number by its type: a fraction is refused, signed or
    // not, though a setting of no known type (eufyMake's) may index by its value.
    expect(test("nozzle_diameter[1 + 1] == 0.8 and nozzle_diameter[num_extruders * 2 - 1] == 0.6")).toBe(true);
    expect(test("nozzle_diameter[+1] == 0.6")).toBe(true);
    expect(() => test("nozzle_diameter[+1.0] == 0.6")).toThrow(/whole number/);
    expect(() => test("nozzle_diameter[1 + 0.0] == 0.6")).toThrow(/whole number/);
    // A number with an exponent is a fraction, with a point or without.
    expect(test("nozzle_diameter[0] == 4e-1 and 1e5 == 100000 and 2.5E-1 == 0.25")).toBe(true);
    expect(() => test("nozzle_diameter[1e0] == 0.6")).toThrow(/whole number/);
    expect(new Condition("nozzle_diameter[num_extruders + 1] == 0.8").test(env)).toBe(true);
    // Arithmetic as the parser works it: two whole numbers make a whole one, a fraction makes a fraction, a plus beside
    // text joins them as text, and dividing by zero is refused.
    expect(test("1 + 2 * 3 == 7 and (1 + 2) * 3 == 9 and 7 / 2 == 3 and 7 % 4 == 3 and -7 / 2 == -3")).toBe(true);
    expect(test("7.0 / 2 == 3.5 and 7 / 2.0 == 3.5 and 1.5e1 == 15 and 2.5 % 1 == 0.5")).toBe(true);
    expect(test('"a" + 1 == "a1" and 1 + "a" == "1a" and "n" + num_extruders == "n1" and "d" + 0.5 == "d0.5"')).toBe(
      true,
    );
    expect(() => test('"a" - 1 == 0')).toThrow(/isn't a number/);
    expect(() => test("1 / 0 == 0")).toThrow(/division by zero/);
    expect(() => test("1 % 0 == 0")).toThrow(/division by zero/);
    // Comparisons chain, an order before an equality; <> is !=.
    expect(test("1 < 2 == true and 2 <> 3 and 1 == 1 == true")).toBe(true);
    // A choice reads only the branch it takes, on a true or false value.
    expect(test("num_extruders > 1 ? unknown_variable : nozzle_diameter[0] == 0.4")).toBe(true);
    expect(test("num_extruders == 1 ? true : unknown_variable")).toBe(true);
    expect(test("num_extruders == 1 ? false : true ? true : true")).toBe(false);
    expect(() => test("num_extruders ? true : false")).toThrow(/isn't true or false/);
    // Text takes only the escapes the parser knows; keywords are lower case; functions aren't read.
    expect(test(String.raw`printer_notes == "say \"hi\"" and "a\\b" + "\n" == "a\\b\n"`)).toBe(true);
    expect(() => test(String.raw`printer_notes == "a\tb"`)).toThrow(/invalid escape/);
    // Only where it's read, not in a choice not taken. PrusaSlicer 2.5's parser and Bambu Studio's keep text as written,
    // escapes and all, refusing none.
    expect(test(String.raw`num_extruders == 1 ? true : "a\tb" == "x"`)).toBe(true);
    for (const mode of [{ prusa25: true }, { bambu: true }]) {
      const read = (src: string) => new Condition(src).test(env, mode);
      expect([
        mode,
        read(String.raw`printer_notes == "say \"hi\""`),
        read(String.raw`"a\tb" == "a" + "\t" + "b"`),
      ]).toEqual([mode, false, true]);
    }
    expect(() => test("num_extruders == 1 AND true")).toThrow(/trailing tokens/);
    expect(() => test("TRUE")).toThrow(/unknown variable/);
    expect(() => test("size(nozzle_diameter) == 3")).toThrow(/isn't read here/);
    expect(() => test("min(1, 2) == 1")).toThrow(/bad token/);
  });

  it("reads a profile's list of numbers as the slicers do", () => {
    // Each item as far as it's a number, 0 where it isn't one; none after a trailing comma; "nil" not at all.
    expect(slicerFloats("0.4, abc,,0.6,")).toEqual([0.4, 0, 0, 0.6]);
    expect(slicerFloats("0.4mm,nil,+.5,1e1")).toEqual([0.4, null, 0.5, 10]);
    // An exponent with no digits fails the stream's read, 0; one after a whole exponent only ends the number.
    expect(slicerFloats("0.4e,1E+,4e5e,0.6")).toEqual([0, 0, 400000, 0.6]);
    // Empty, no items, though OrcaSlicer makes it one 0.
    expect(slicerFloats("")).toEqual([]);
    expect(slicerFloats("", { emptyIsZero: true })).toEqual([0]);
    // Whole numbers as far as they go.
    expect(slicerFloats("2, 0.8,x,", { integers: true })).toEqual([2, 0, 0]);
    // Past the type's range, its end, as the stream stores it.
    expect(slicerFloats("1e309,-1e309")).toEqual([Number.MAX_VALUE, -Number.MAX_VALUE]);
    expect(slicerFloats("3000000000,-3000000000", { integers: true })).toEqual([2 ** 31 - 1, -(2 ** 31)]);
  });

  it("reads a setting as the slicer reads its option's type", () => {
    const read = (type: string, text: string, slicer = "prusa", key = "k") => optionValue(type, key, text, slicer);
    // True or false only from 1 or 0; OrcaSlicer takes the first of a list.
    expect([read("coBool", "1"), read("coBool", "0"), read("coBool", "true")]).toEqual([true, false, undefined]);
    expect(read("coBool", "0, 1", "orca")).toBe(false);
    expect(read("coBools", "1,0,nil,")).toEqual([true, false, null]);
    expect(read("coBools", "1,yes")).toBeUndefined();
    // As PrusaSlicer loads a system bundle, substitutions on: a word is true where it's enabled or on, else false, or a
    // list's item its option's default where that's true; anything else is refused.
    expect([prusaBool("coBool", "On"), prusaBool("coBool", "true"), prusaBool("coBool", "")]).toEqual([
      true,
      false,
      undefined,
    ]);
    expect(prusaBool("coBools", "enabled,true,0,1,")).toEqual([true, false, false, true]);
    expect(prusaBool("coBools", "enabled,true,nil", true)).toEqual([true, true, null]);
    expect([prusaBool("coBools", "1,2"), prusaBool("coBools", "")]).toEqual([undefined, []]);
    // Numbers as far as they go; a scalar that isn't one is refused.
    expect([read("coInt", " 7.5"), read("coFloat", "0.2mm"), read("coPercent", "70%")]).toEqual([7, 0.2, 70]);
    expect(read("coFloat", "abc")).toBeUndefined();
    // As is one past its type's range, which fails the read, as far as the number goes too.
    expect([read("coFloat", "1e309"), read("coFloat", "-1e309mm"), read("coInt", "3000000000")]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect([read("coFloat", "1e308"), read("coInt", "2147483647")]).toEqual([1e308, 2147483647]);
    // An exponent with no digits fails the read, of a single number, a list's item or a point's coordinate alike.
    expect(read("coFloat", "0.4e")).toBeUndefined();
    expect(read("coInt", "4e")).toBe(4);
    expect(read("coFloatsOrPercents", "0.4e,60", "orca")).toEqual([0, 60]);
    expect(read("coPoints", "0.4ex5")).toEqual(["[0, 5]"]);
    expect(read("coPercents", "70%,80%")).toEqual([70, 80]);
    expect([read("coFloats", ""), read("coFloats", "", "orca")]).toEqual([[], [0]]);
    // A float-or-percent only as a plain number: a percent, or a width, is worked out from other settings.
    expect(read("coFloatOrPercent", "0.45")).toBe(0.45);
    expect(read("coFloatOrPercent", "110%")).toBeUndefined();
    expect(read("coFloatOrPercent", "0.45", "prusa", "extrusion_width")).toBeUndefined();
    expect(read("coFloatOrPercent", "0.45", "orca", "line_width")).toBeUndefined();
    expect(read("coFloatsOrPercents", "50,60%", "orca")).toEqual([50, null]);
    expect(read("coFloatsOrPercents", "50")).toBeUndefined();
    // Text stays text, unescaped; a list of it is split at semicolons, quoted or bare.
    expect(read("coString", "0.20")).toBe("0.20");
    expect(read("coString", String.raw`a\nb\"`)).toBe('a\nb"');
    expect(read("coString", "a\\")).toBeUndefined();
    expect(read("coStrings", String.raw`"a;b"; c ;"d\"e"`)).toEqual(["a;b", "c ", 'd"e']);
    expect([read("coStrings", ""), read("coStrings", "a;"), read("coStrings", "a; ")]).toEqual([[], ["a", ""], ["a"]]);
    expect(read("coStrings", '"a" b')).toBeUndefined();
    expect(read("coEnum", "corexy")).toBe("corexy");
    // Points as the slicers give a condition them: a list's item as "[x, y]", each coordinate as far as it's a number;
    // a single point as "x,y", from either way of writing it, unread where %lf would read a coordinate otherwise.
    expect(read("coPoints", "0x0,200.5x0, abc ,5,")).toEqual(["[0, 0]", "[200.5, 0]", "[0, 0]", "[5, 0]"]);
    expect([read("coPoints", ""), read("coPoints", "0x0;1x1"), read("coPoints", "0x0;1x1", "orca")]).toEqual([
      [],
      ["[0, 0]"],
      undefined,
    ]);
    expect([read("coPoint", "0.5,0.5"), read("coPoint", " 1 x 2 "), read("coPoint", "1e5,-2")]).toEqual([
      "0.5,0.5",
      "1,2",
      "100000,-2",
    ]);
    expect([read("coPoint", "0x0"), read("coPoint", "1x2x3"), read("coPoint", "1,abc")]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // PrusaSlicer's lists of enums: nothing a condition reads.
    expect(read("coEnums", "direct_drive")).toBeUndefined();
    // OrcaSlicer's, each item as the number its name stands for; a name the enum doesn't have is refused.
    const extruder = { "Direct Drive": 0, Bowden: 1 };
    expect(optionValue("coEnums", "extruder_type", "Bowden, Direct Drive,nil", "orca", extruder)).toEqual([1, 0, null]);
    expect(optionValue("coEnums", "extruder_type", "Bowden,direct", "orca", extruder)).toBeUndefined();
    expect(optionValue("coEnums", "extruder_type", "Bowden", "prusa", extruder)).toBeUndefined();
  });

  it("reads each option's type, and those that may be nil, from the slicer's own declarations", () => {
    const source = String.raw`
      void PrintConfigDef::init_fff_params() {
        def = this->add("plain", coBool);
        def = this->add("tight",coBool);
        def = this->add_nullable( "nullable" , coFloats );
        def = this->add("marked", coInts);
        def->nullable = true;
        def->set_default_value(new ConfigOptionIntsNullable { 0 });
        // def = this->add("commented", coBool);
        /* def = this->add("blocked", coBool); */
        def->tooltip = L("Not a declaration: add("quoted", coBool) // nor this");
        std::vector<AxisDefault> axes {
            { "x", { 500., 200. } },
            { "e", { 120., 120. } }
        };
        for (const AxisDefault &axis : axes)
            def = this->add("machine_max_jerk_" + axis.name, coFloats);
        for (const char* key : {"looped_a", "looped_b"}) {
            def = this->add(key, coString);
        }
        auto add_remap = [this](const char *key, const std::string &label) {
            auto def = this->add(key, coEnum);
        };
        add_remap("remap_x", "X");
        add_remap("remap_y", "Y");
        def = this->add(prefix + "support_head", coFloat);
        def = this->add_nullable(std::string("filament_") + opt_key, it_opt->second.type);
      }
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {
        def = this->add("legacy", coBool);
      }`.replace("void PrintConfigDef::init_fff_params()", "PrintConfigDef::PrintConfigDef() {}\n void init()");
    const types = optionTypes(source);
    expect(Object.fromEntries(types)).toEqual({
      plain: "coBool",
      tight: "coBool",
      nullable: "coFloats",
      marked: "coInts",
      machine_max_jerk_x: "coFloats",
      machine_max_jerk_e: "coFloats",
      looped_a: "coString",
      looped_b: "coString",
      remap_x: "coEnum",
      remap_y: "coEnum",
    });
    // Declared by add_nullable or marked so; the generated overrides aren't read at all.
    expect(nullableKeys(source).toSorted()).toEqual(["marked", "nullable"]);
    // The declared ones handle_legacy drops all the same, from the set it looks keys up in, in it (OrcaSlicer's) or
    // beside it (PrusaSlicer's); one it doesn't declare it drops anyway.
    const dropping = (body: string, outside = "") =>
      `PrintConfigDef::PrintConfigDef() { def = this->add("plain", coBool); def = this->add("kept", coBool); }
      ${outside}
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {
        ${body}
        if (gone.find(opt_key) != gone.end()) { opt_key = ""; return; }
      }`;
    expect(droppedKeys(dropping('static std::set<std::string> gone = { "plain", "undeclared" };'))).toEqual(["plain"]);
    expect(droppedKeys(dropping("", 'static std::set<std::string> gone = {\n "plain" };'))).toEqual(["plain"]);
    expect(() => droppedKeys(dropping(""))).toThrow(/ignore list not found/);
    // A declaration it can't read stops it, so a release's new kind isn't left out unnoticed.
    expect(() =>
      optionTypes("PrintConfigDef::PrintConfigDef() { add(key_for(1), coBool); } void PrintConfigDef::handle_legacy("),
    ).toThrow(/can't read the key/);
    // So does a loop over keys with an entry that isn't a key's literal, rather than leave that key out.
    expect(() =>
      optionTypes(
        'PrintConfigDef::PrintConfigDef() { for (const char* key : {"first_option", second_key}) { def = this->add(key, coBool); } } void PrintConfigDef::handle_legacy(',
      ),
    ).toThrow(/can't read the entry second_key/);
  });

  it("reads each printer option's default from the slicer's own declarations, as a preset file writes it", () => {
    const config = String.raw`
      static t_config_enum_values s_keys_map_GCodeFlavor { { "reprap", gcfRepRapSprinter }, { "marlinlegacy", gcfMarlinLegacy }, { "marlin", gcfMarlinLegacy } };
      static const t_config_enum_values s_keys_map_RemapAxis = { { "pos_x", int(RemapAxis::PosX) }, { "pos_y", int(RemapAxis::PosY) } };
      static t_config_enum_values s_keys_map_ZHopType = { { "Normal Lift", zhtNormal }, { "Slope Lift", zhtSlope } };
      PrintConfigDef::PrintConfigDef() {}
      void PrintConfigDef::init_fff_params() {
        def = this->add("gcode_flavor", coEnum);
        def->set_default_value(new ConfigOptionEnum<GCodeFlavor>(gcfMarlinLegacy));
        def = this->add("best_object_pos", coPoint);
        def->set_default_value(new ConfigOptionPoint(Vec2d(0.5, 0.5)));
        def = this->add("bed_shape", coPoints);
        def->set_default_value(new ConfigOptionPoints{ Vec2d(0, 0), Vec2d(200., 0) });
        def = this->add("start_gcode", coString);
        def->set_default_value(new ConfigOptionString("G28 ; home\n" "M117 \"Hi\""));
        def = this->add("extruder_colour", coStrings);
        def->set_default_value(new ConfigOptionStrings { "" });
        def = this->add("retract_before_wipe", coPercents);
        def->set_default_value(new ConfigOptionPercents { 100, });
        def = this->add("z_offset", coFloatOrPercent);
        def->set_default_value(new ConfigOptionFloatOrPercent(15, true));
        def = this->add("z_hop_types", coEnums);
        def->set_default_value(new ConfigOptionEnumsGeneric{ zhtSlope });
        def = this->add("wipe", coBools);
        def->set_default_value(new ConfigOptionBools { false, true });
        def = this->add("print_settings_id", coString);
        def->set_default_value(new ConfigOptionString(settings_id()));
        struct AxisDefault { std::string name; std::vector<double> max_feedrate; };
        std::vector<AxisDefault> axes { { "x", { 500., 200. } }, { "e", { 120., 120. } } };
        for (const AxisDefault &axis : axes) {
          def = this->add("machine_max_feedrate_" + axis.name, coFloats);
          def->set_default_value(new ConfigOptionFloats(axis.max_feedrate));
        }
        auto add_remap = [this](const char *key, const std::string &label, RemapAxis default_axis) {
          auto def = this->add(key, coEnum);
          def->set_default_value(new ConfigOptionEnum<RemapAxis>(default_axis));
        };
        add_remap("gcode_remap_x", L("X"), RemapAxis::PosX);
        add_remap("gcode_remap_y", L("Y"), RemapAxis::PosY);
      }
      void PrintConfigDef::init_extruder_option_keys() { m_extruder_option_keys = { "wipe", "retract_before_wipe", "extruder_colour" }; }
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {}`;
    const preset = (options: string) => `
      static std::vector<std::string> s_Preset_machine_limits_options { "machine_max_feedrate_x", "machine_max_feedrate_e" };
      static std::vector<std::string> s_Preset_printer_options { ${options} };`;
    const { defaults, extruderKeys } = printerDefaults(
      config,
      preset(
        '"gcode_flavor", "best_object_pos", "bed_shape", "start_gcode", "z_offset", "z_hop_types", "gcode_remap_x", "gcode_remap_y"',
      ),
    );
    // An enum's value is the name that sorts last of those it has.
    expect(Object.fromEntries(defaults)).toEqual({
      gcode_flavor: "marlinlegacy",
      best_object_pos: "0.5,0.5",
      bed_shape: "0x0,200x0",
      start_gcode: String.raw`G28 ; home\nM117 \"Hi\"`,
      z_offset: "15%",
      z_hop_types: "Slope Lift",
      gcode_remap_x: "pos_x",
      gcode_remap_y: "pos_y",
      machine_max_feedrate_x: "500,200",
      machine_max_feedrate_e: "120,120",
      wipe: "0,1",
      retract_before_wipe: "100%",
      extruder_colour: '""',
    });
    expect(extruderKeys).toEqual(["wipe", "retract_before_wipe", "extruder_colour"]);
    // A printer option it can't find or read stops it.
    expect(() => printerDefaults(config, preset('"gcode_flavor", "unknown"'))).toThrow(/doesn't declare: unknown/);
    expect(() => printerDefaults(config, preset('"print_settings_id"'))).toThrow(/print_settings_id: .*not a string/);
    // So does an entry of a list that isn't a key's literal, rather than leave that key out; a trailing comma doesn't.
    expect(() => printerDefaults(config, preset('"gcode_flavor", height_key'))).toThrow(
      /s_Preset_printer_options: can't read the entry height_key/,
    );
    expect(() => printerDefaults(config, preset('"gcode_flavor",, "bed_shape"'))).toThrow(
      /can't read the entry \(empty\)/,
    );
    expect([...printerDefaults(config, preset('"gcode_flavor", "bed_shape",')).defaults.keys()]).toContain("bed_shape");
  });

  it("names an enum's default by its number, an alias's as the slicer writes the value they share", async () => {
    const config = String.raw`
      static t_config_enum_values s_keys_map_Side { { "a", sFirst }, { "z", sAlias } };
      PrintConfigDef::PrintConfigDef() {}
      void PrintConfigDef::init_fff_params() {
        def = this->add("side", coEnum);
        def->set_default_value(new ConfigOptionEnum<Side>(sFirst));
        def = this->add("other_side", coEnum);
        def->set_default_value(new ConfigOptionEnum<Side>(sUnnamed));
      }
      void PrintConfigDef::init_extruder_option_keys() { m_extruder_option_keys = {}; }
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {}`;
    const preset = `
      static std::vector<std::string> s_Preset_machine_limits_options { };
      static std::vector<std::string> s_Preset_printer_options { "side", "other_side" };`;
    // sAlias and sUnnamed are sFirst's number, which the slicer writes as "z", its name that sorts last; one the keys
    // map doesn't name takes it too.
    const header = "enum Side { sFirst, sAlias = sFirst, sUnnamed = 0 };";
    expect(Object.fromEntries(printerDefaults(config, preset, [header]).defaults)).toEqual({
      side: "z",
      other_side: "z",
    });
    // A number written as C++ reads it, in hexadecimal or octal too (010 is 8, not 10).
    for (const numbers of [
      "sFirst = 0x0, sAlias = sFirst, sUnnamed = 00",
      "sFirst = 010, sAlias = sFirst, sUnnamed = 8u",
    ])
      expect(Object.fromEntries(printerDefaults(config, preset, [`enum Side { ${numbers} };`]).defaults)).toEqual({
        side: "z",
        other_side: "z",
      });
    // One it can't read leaves which names share a value unknown: refused, not named by a guess.
    expect(() =>
      printerDefaults(config, preset, ["enum Side { sFirst = 1 - 1, sAlias = sFirst, sUnnamed = 0 };"]),
    ).toThrow(/side: can't read the names of Side/);
    // So where a header PrintConfig.hpp includes defines the enum, as the tables are read from a slicer's files.
    const files: Record<string, string> = {
      "PrintConfig.cpp": config,
      "Preset.cpp": preset,
      "PrintConfig.hpp": '#include "Side.hpp"\nnamespace Slic3r {}',
      "Side.hpp": header,
    };
    const tables = await slicerTables(async (file: string) => files[file]);
    expect(Object.fromEntries(tables.defaults)).toEqual({ side: "z", other_side: "z" });
  });

  it("reads a fork's printer defaults: an enum a lambda is given, names and text given as constants, an empty list", () => {
    const header = `
      constexpr const char* FLOW_MODE_STANDARD  = "standard";
      constexpr const char* FLOW_MODE_HIGH_FLOW = "high_flow";`;
    const config = String.raw`
      static const t_config_enum_values s_keys_map_ExtruderType = { { "Direct Drive", etDirectDrive }, { "Bowden", etBowden } };
      static const t_config_enum_values s_keys_map_NozzleVolumeType = { { "Standard", nvtStandard }, { "High Flow", nvtHighFlow } };
      static const t_config_enum_values s_keys_map_FilamentVolumeType = {
        { FLOW_MODE_STANDARD, fvtStandard }, { FLOW_MODE_HIGH_FLOW, fvtHighFlow } };
      PrintConfigDef::PrintConfigDef() {
        auto init_extruder_enum = [this](const char *key, const t_config_enum_values *enum_map,
                                         std::initializer_list<const char *> values, int default_value) {
          ConfigOptionDef *enum_def = this->add(key, coEnums);
          enum_def->enum_keys_map = enum_map;
          enum_def->set_default_value(new ConfigOptionEnumsGeneric{default_value});
          return enum_def;
        };
        init_extruder_enum("extruder_type", &ConfigOptionEnum<ExtruderType>::get_enum_values(), {"Direct Drive"}, etBowden);
        init_extruder_enum("nozzle_volume_type", &ConfigOptionEnum<NozzleVolumeType>::get_enum_values(), {"Standard"}, nvtHighFlow);
        def = this->add("flow_type", coEnums);
        def->enum_keys_map = &ConfigOptionEnum<FilamentVolumeType>::get_enum_values();
        def->set_default_value(new ConfigOptionEnumsGeneric { fvtHighFlow });
        def = this->add("flow_support", coStrings);
        def->set_default_value(new ConfigOptionStrings{ FLOW_MODE_STANDARD });
        def = this->add("variant_diameters", coFloats);
        def->set_default_value(new ConfigOptionFloats{});
        const ProjectSchemaDefinition& project_schema = ProjectSchemaRegistry::definition();
        def = this->add(project_schema.config_key, coInt);
        def->set_default_value(new ConfigOptionInt(project_schema.current_version));
      }
      void PrintConfigDef::init_extruder_option_keys() { m_extruder_option_keys = { "extruder_type" }; }
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {}`;
    const preset = `
      static std::vector<std::string> s_Preset_machine_limits_options { };
      static std::vector<std::string> s_Preset_printer_options {
        "nozzle_volume_type", "flow_type", "flow_support", "variant_diameters" };`;
    // Each lambda call's enum is its own; a project's schema version isn't an option a preset holds; an empty list,
    // which a preset file can't write, is an empty array.
    expect(Object.fromEntries(printerDefaults(config, preset, [header]).defaults)).toEqual({
      extruder_type: "Bowden",
      nozzle_volume_type: "High Flow",
      flow_type: "high_flow",
      flow_support: "standard",
      variant_diameters: [],
    });
    // Without the header defining the names, that enum's are unread, and stop it.
    expect(() => printerDefaults(config, preset)).toThrow(/flow_type: can't read the names of FilamentVolumeType/);
    // Each lambda call's list of enums numbered by its own enum too, the names given as constants read.
    const numbers = `enum ExtruderType { etDirectDrive, etBowden }; enum NozzleVolumeType { nvtStandard, nvtHighFlow };
      enum FilamentVolumeType { fvtStandard, fvtHighFlow };`;
    expect(
      Object.fromEntries(
        [...enumListValues(config, [header, numbers])].map(([key, names]) => [key, Object.fromEntries(names)]),
      ),
    ).toEqual({
      extruder_type: { "Direct Drive": 0, Bowden: 1 },
      nozzle_volume_type: { Standard: 0, "High Flow": 1 },
      flow_type: { standard: 0, high_flow: 1 },
    });
  });

  it("reads which printer options OrcaSlicer sizes to the extruder variants", () => {
    const config = (printOnes: string) => `
      std::set<std::string> printer_options_with_variant_1 = { "retraction_length", "z_hop", "retraction_length" };
      std::set<std::string> printer_options_with_variant_2 = { "machine_max_speed_x" };
      std::set<std::string> filament_options_with_variant = { "filament_flow_ratio" };
      std::set<std::string> print_options_with_variant = { ${printOnes} };`;
    const printerKeys = ["retraction_length", "z_hop", "machine_max_speed_x"];
    // Each once, as a set holds it.
    expect(variantKeys(config('"outer_wall_speed"'), printerKeys)).toEqual({
      variant: ["retraction_length", "z_hop"],
      pair: ["machine_max_speed_x"],
    });
    // A printer option sized to a print's variants, which a printer preset hasn't got, stops it.
    expect(() => variantKeys(config('"z_hop"'), printerKeys)).toThrow(/print's or a filament's variants: z_hop/);
    // So does one in both printer sets, which would be sized twice over.
    const twice = config('"outer_wall_speed"').replace(
      '{ "machine_max_speed_x" }',
      '{ "machine_max_speed_x", "z_hop" }',
    );
    expect(() => variantKeys(twice, printerKeys)).toThrow(/extruder variants and to twice them: z_hop/);
  });

  it("reads the number each name of a list of enums stands for from the slicer's own enums", () => {
    const config = (keys: string) => String.raw`
      static const t_config_enum_values s_keys_map_ExtruderType = { { "Direct Drive", etDirectDrive }, { "Bowden", etBowden } };
      static t_config_enum_values s_keys_map_NozzleVolumeType { { "Standard", int(NozzleVolumeType::nvtStandard) }, { "Hybrid", nvtHybrid }, { "E3D", nvtE3D } };
      static t_config_enum_values s_keys_map_Hex { { "a", hexA }, { "b", hexB } };
      static t_config_enum_values s_keys_map_Shift { { "a", shA }, { "b", shB } };
      ${keys}
      PrintConfigDef::PrintConfigDef() {}
      void PrintConfigDef::init_fff_params() {
        def = this->add("extruder_type", coEnums);
        def->enum_keys_map = &ConfigOptionEnum<ExtruderType>::get_enum_values();
        def = this->add("nozzle_volume_type", coEnums);
        def->set_enum<NozzleVolumeType>({ "Standard", "Hybrid" });
        def = this->add("gcode_flavor", coEnum);
        def->enum_keys_map = &ConfigOptionEnum<Hex>::get_enum_values();
      }
      void PrintConfigDef::handle_legacy(t_config_option_key &opt_key, std::string &value) {}`;
    const headers = [
      String.raw`enum ExtruderType { etDirectDrive = 0, etBowden, etMax = etBowden };
      enum class NozzleVolumeType : unsigned char {
        nvtStandard, // the first
        nvtHybrid = 3,
        /* skipped */ nvtE3D = nvtStandard,
      };
      enum Hex { hexA = 0x1, hexB };
      enum Shift { shA = 1 << 0, shB };`,
      "enum Twice { twA }; enum Twice { twA };",
    ];
    // Given, an earlier value's, or one past the value before; only lists of enums.
    expect(Object.fromEntries(enumListValues(config(""), headers))).toEqual({
      extruder_type: [
        ["Direct Drive", 0],
        ["Bowden", 1],
      ],
      nozzle_volume_type: [
        ["Standard", 0],
        ["Hybrid", 3],
        ["E3D", 0],
      ],
    });
    // A number as C++ reads it, hexadecimal too. One it can't read (a shift), or can't tell from another of the name,
    // stops it where a list needs it.
    const list = (type: string) =>
      config("").replace(
        "void PrintConfigDef::handle_legacy",
        `def = this->add("${type.toLowerCase()}", coEnums); def->enum_keys_map = &ConfigOptionEnum<${type}>::get_enum_values();\nvoid PrintConfigDef::handle_legacy`,
      );
    expect(enumListValues(list("Hex"), headers).get("hex")).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    expect(() => enumListValues(list("Shift"), headers)).toThrow(/can't read the number of Shift::shA/);
    const twice = config('static const t_config_enum_values s_keys_map_Twice = { { "a", twA } };').replace(
      "void PrintConfigDef::handle_legacy",
      'def = this->add("twice", coEnums); def->enum_keys_map = &ConfigOptionEnum<Twice>::get_enum_values();\nvoid PrintConfigDef::handle_legacy',
    );
    expect(() => enumListValues(twice, headers)).toThrow(/twice: its enum Twice is defined twice/);
    // So does a keys map with an entry of another form, a name made by a call or a value worked out by a sum, rather
    // than being read without it or by the sum's last word.
    const made = config("").replace('{ "Bowden", etBowden }', '{ std::string("Bowden"), etBowden }');
    expect(() => enumListValues(made, headers)).toThrow(/extruder_type: can't read the names of ExtruderType/);
    const sum = config("").replace('{ "Hybrid", nvtHybrid }', '{ "Hybrid", nvtStandard + nvtHybrid }');
    expect(() => enumListValues(sum, headers)).toThrow(/nozzle_volume_type: can't read the names of NozzleVolumeType/);
  });

  it("reads an Orca printer's settings in a process's condition as the slicer reads them", () => {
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
      for (const [name, own] of [
        [
          "Acme One 0.4 nozzle",
          {
            nozzle_diameter: ["0.4"],
            min_layer_height: ["0.08"],
            max_layer_height: ["0.28"],
            single_extruder_multi_material: "0",
            printer_structure: "corexy",
            extruder_colour: ["#FF0000"],
            extruder_type: ["Bowden"],
            use_relative_e_distances: "0",
            default_print_profile: "0.20",
            support_chamber_temp_control: "0",
            retract_before_wipe: ["70%"],
            retraction_length: "0.8,0.8,",
          },
        ],
        ["Acme One odd nozzle", { nozzle_diameter: ["abc"] }],
        ["Acme One three nozzles", { nozzle_diameter: ["0.4", "", "0.6"] }],
        ["Acme One blank 1st", { nozzle_diameter: ["", "0.4"] }],
        ["Acme One HS", { printer_variant: "HS", nozzle_diameter: ["0.6"] }],
        ["Acme One nulled", { nozzle_diameter: null }],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          ...own,
        });
      for (const [name, condition] of [
        ["Fine", "nozzle_diameter[0] <= 0.5"],
        ["Unread", "nozzle_diameter[0] == 0"],
        ["Third", "nozzle_diameter[2] == 0.6 and nozzle_diameter[1] == 0 and num_extruders == 3"],
        ["Own layers", "min_layer_height[0] == 0.08 and max_layer_height[0] == 0.28"],
        ["Default layers", "min_layer_height[0] == 0.07 and max_layer_height[0] == 0"],
        [
          "Single",
          '!single_extruder_multi_material and printer_structure == "corexy" and extruder_colour[0] == "#FF0000"',
        ],
        ["Multi", "single_extruder_multi_material"],
        // A true-or-false setting compares as one, not as the 0 the profile saves.
        ["Absolute E", "use_relative_e_distances == false"],
        ["Chamber", "support_chamber_temp_control == false"],
        // Each setting as its option's type: text stays text, a percent is its number, a list ends at a trailing comma.
        ["Text", 'default_print_profile == "0.20"'],
        // A condition is read as text first, its escapes with it: a pattern of 0, an escaped dot, then 20.
        ["Escaped", "default_print_profile =~ /0\\\\.20/"],
        ["Lone backslash", 'default_print_profile == "0.20" \\'],
        ["Percent", "retract_before_wipe[0] < 100"],
        ["Trailing comma", "retraction_length[0] == 0.8 and retraction_length[2] == 0.8"],
        // An item of a list of enums is the number its name stands for; a list of them isn't read without an index.
        ["Bowden", "extruder_type[0] == 1"],
        ["Direct drive", "extruder_type[0] == 0"],
        ["Enum name", 'extruder_type[0] == "Bowden"'],
        ["Enum list", "extruder_type == 1"],
        // The preset's own name, and a true-or-false setting's default where the machine doesn't give it.
        ["Named", 'printer_preset == "Acme One odd nozzle"'],
        ["Relative E", "use_relative_e_distances"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      // A filament that sets its type to null keeps its parent's, as a machine set to a null nozzle keeps the default.
      write("Acme/filament/Acme PLA.json", { type: "filament", name: "Acme PLA", filament_type: ["PLA"] });
      write("Acme/filament/Acme PLA Silk.json", {
        type: "filament",
        name: "Acme PLA Silk",
        inherits: "Acme PLA",
        filament_type: null,
      });
      const read = readOrcaProfiles(dir, {});
      const { variants } = read.vendors[0].models[0];
      expect(read.problems).toContainEqual(expect.stringMatching(/condition of Lone backslash not read/));
      expect(read.filaments.products).toEqual({ "acme pla": "Acme PLA", "acme pla silk": "Acme PLA Silk" });
      const fits = variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name).toSorted()]);
      // A size that isn't a number, or is blank, is 0 in its place; any other setting the machine gives is read, and
      // one it doesn't give is the slicer's default: a retraction length of 0.8, read past its one item as its first.
      expect(Object.fromEntries(fits)).toEqual({
        "Acme One 0.4 nozzle": [
          "Absolute E",
          "Bowden",
          "Chamber",
          "Escaped",
          "Fine",
          "Own layers",
          "Percent",
          "Single",
          "Text",
          "Trailing comma",
        ],
        "Acme One odd nozzle": [
          "Default layers",
          "Direct drive",
          "Fine",
          "Multi",
          "Named",
          "Relative E",
          "Trailing comma",
          "Unread",
        ],
        "Acme One three nozzles": [
          "Default layers",
          "Direct drive",
          "Fine",
          "Multi",
          "Relative E",
          "Third",
          "Trailing comma",
        ],
        "Acme One blank 1st": [
          "Default layers",
          "Direct drive",
          "Fine",
          "Multi",
          "Relative E",
          "Trailing comma",
          "Unread",
        ],
        "Acme One HS": ["Default layers", "Direct drive", "Multi", "Relative E", "Trailing comma"],
        "Acme One nulled": ["Default layers", "Direct drive", "Fine", "Multi", "Relative E", "Trailing comma"],
      });
      // As many extruders as the conditions count, the nozzle named from the first size they read.
      // A size of 0, as an unreadable one reads, names no nozzle; a variant that names no size leaves it to the nozzle's.
      expect(variants.map((v: any) => [v.preset, v.extruders, v.nozzle])).toEqual([
        ["Acme One 0.4 nozzle", 1, "0.4"],
        ["Acme One blank 1st", 2, null],
        ["Acme One HS", 1, "0.6"],
        ["Acme One nulled", 1, "0.4"],
        ["Acme One odd nozzle", 1, null],
        ["Acme One three nozzles", 3, "0.4"],
      ]);
      // Listed under no size rather than one read off the preset's name: "blank 1st" isn't a 1 mm nozzle.
      const { printers } = mergeCatalogue([{ id: "orcaslicer", format: "orca", brand: "Acme" }], { orcaslicer: read });
      const presets = printers[0].slicers.orcaslicer[0].presets;
      expect(Object.keys(presets).toSorted()).toEqual(["0.4", "0.6", "?"]);
      expect(presets["?"].map((p: any) => p.name).toSorted()).toEqual(["Acme One blank 1st", "Acme One odd nozzle"]);
      // Nor does the name index give them one, so a project naming one is read with its own nozzle.
      const out = path.join(dir, "catalogue");
      writeCatalogue(out, { printers, sources: [], covers: new Set() });
      const { names } = JSON.parse(fs.readFileSync(path.join(out, "names.json"), "utf8"));
      expect(names["acme one blank 1st"]).toEqual([printers[0].id]);
      expect(names["acme one hs"]).toEqual([printers[0].id, "0.6"]);
      // A name listed under no size first and under a size later, for the same printer, takes that size.
      const later = structuredClone(printers);
      const { "?": unsized, ...sized } = later[0].slicers.orcaslicer[0].presets;
      later[0].slicers.orcaslicer[0].presets = {
        "?": unsized,
        ...sized,
        "0.6": [...sized["0.6"], { ...sized["0.6"][0], name: "Acme One blank 1st" }],
      };
      writeCatalogue(out, { printers: later, sources: [], covers: new Set() });
      const relisted = JSON.parse(fs.readFileSync(path.join(out, "names.json"), "utf8")).names;
      expect(relisted["acme one blank 1st"]).toEqual([printers[0].id, "0.6"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sizes an Orca machine's per-extruder lists as the slicer does when it loads it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-lists-"));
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
      for (const [name, own] of [
        // One extruder variant, the default's: a variant's list cut to one item, a machine limit to two, a list of nils
        // its default's.
        [
          "Acme One single",
          { retraction_length: ["0.8", "1.2"], machine_max_speed_x: ["500", "300", "200"], nozzle_type: ["nil"] },
        ],
        // Two variants keep two items.
        [
          "Acme One variants",
          {
            printer_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow"],
            retraction_length: ["0.8", "1.2"],
          },
        ],
        // Without single-extruder multi-material: a variant list per nozzle, each of two variants, so four, and the other
        // lists one per nozzle.
        [
          "Acme One nozzles",
          {
            single_extruder_multi_material: "0",
            nozzle_diameter: ["0.4", "0.6"],
            extruder_variant_list: ["Direct Drive Standard,Direct Drive High Flow"],
            min_layer_height: ["0.08", "0.1", "0.12"],
          },
        ],
        // The same with an empty variant list: nothing to rebuild the variants from, but one layer limit per nozzle.
        [
          "Acme One emptied",
          {
            single_extruder_multi_material: "0",
            nozzle_diameter: ["0.4"],
            extruder_variant_list: [],
            min_layer_height: ["0.07", "0.09"],
          },
        ],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          ...own,
        });
      for (const [name, condition] of [
        ["Second retraction", "retraction_length[1] == 1.2"],
        ["Machine limit", "machine_max_speed_x[2] == 500"],
        ["Nil", "nozzle_type[0] == 0"],
        ["Variants", 'printer_extruder_id[2] == 2 and printer_extruder_variant[1] == "Direct Drive High Flow"'],
        ["Layers", "min_layer_height[2] == 0.08"],
        ["Second layer", "min_layer_height[1] == 0.09"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const { variants } = readOrcaProfiles(dir, { id: "orcaslicer" }).vendors[0].models[0];
      const fits = variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name).toSorted()]);
      expect(Object.fromEntries(fits)).toEqual({
        "Acme One emptied": ["Machine limit", "Nil"],
        "Acme One nozzles": ["Layers", "Machine limit", "Nil", "Variants"],
        "Acme One single": ["Machine limit", "Nil"],
        "Acme One variants": ["Machine limit", "Nil", "Second retraction"],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pads an Orca base preset before one inherits it where the slicer does, and passes over a setting not in text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-bases-"));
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
      const twoVariants = ["Direct Drive Standard", "Direct Drive High Flow"];
      for (const [name, own] of [
        // A base of the default's one extruder variant, which the slicer pads to that one before a preset inherits it.
        [
          "Acme base",
          {
            instantiation: "false",
            retraction_length: ["0.8", "1.2"],
            nozzle_type: ["brass"],
            max_layer_height: ["0.28"],
          },
        ],
        // Two variants inheriting it: its one retraction length twice, a list of nils the base's first, and a number,
        // which the slicer passes over as no setting, leaving the base's.
        [
          "Acme One inherited",
          {
            inherits: "Acme base",
            printer_extruder_variant: twoVariants,
            nozzle_type: ["nil"],
            max_layer_height: 0.1,
          },
        ],
        // Its own two lengths are its own.
        [
          "Acme One own",
          { inherits: "Acme base", printer_extruder_variant: twoVariants, retraction_length: ["0.8", "1.2"] },
        ],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          ...own,
        });
      for (const [name, condition] of [
        ["Second retraction", "retraction_length[1] == 1.2"],
        // Any type but none: brass is 4 in OrcaSlicer, 3 in Creality Print.
        ["Nozzle type", "nozzle_type[0] != 0"],
        ["Tall layers", "max_layer_height[0] > 0.2"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const fits = (source: object) =>
        Object.fromEntries(
          readOrcaProfiles(dir, source).vendors[0].models[0].variants.map((v: any) => [
            v.preset,
            v.processes.map((p: any) => p.name).toSorted(),
          ]),
        );
      expect(fits({ id: "orcaslicer" })).toEqual({
        "Acme One inherited": ["Nozzle type", "Tall layers"],
        "Acme One own": ["Nozzle type", "Second retraction", "Tall layers"],
      });
      // A slicer keeping a base as written (Creality Print's) sizes the printer's lists alone, the nils from its defaults.
      expect(fits({ id: "crealityprintlink" })).toEqual({
        "Acme One inherited": ["Second retraction", "Tall layers"],
        "Acme One own": ["Nozzle type", "Second retraction", "Tall layers"],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a printer preset each slicer's own default for a setting it leaves out", () => {
    // Every source of OrcaSlicer's format has its own, with its option types, enum numbers, options that may be nil and
    // options sized to the nozzles.
    const { sources } = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "../../scripts/printers/sources.json"), "utf8"),
    );
    const orcaFormat = sources.filter((s: any) => s.format === "orca").map((s: any) => s.id);
    const tables = SLICER_TABLES as Record<string, any>;
    // A map of names for each list of enums it declares, an empty one where it declares none.
    const enumLists = (t: any) => [...t.options].filter(([, type]) => type === "coEnums").map(([key]) => key);
    const whole = (t: any) =>
      t?.options?.size > 0 &&
      Object.keys(t.printerDefaults ?? {}).length > 0 &&
      t.enumValues !== undefined &&
      enumLists(t).every((key) => Object.keys(t.enumValues[key] ?? {}).length > 0) &&
      Array.isArray(t.nullableKeys) &&
      Array.isArray(t.droppedKeys) &&
      t.extruderKeys?.length > 0;
    expect(orcaFormat.filter((id: string) => !whole(tables[id]))).toEqual([]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-defaults-"));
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
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
      });
      write("Acme/process/One material.json", {
        type: "process",
        name: "One material",
        instantiation: "true",
        compatible_printers_condition: "!single_extruder_multi_material",
      });
      const fits = (id: string) =>
        readOrcaProfiles(dir, { id }).vendors[0].models[0].variants[0].processes.map((p: any) => p.name);
      // Single-extruder multi-material is off by default in Bambu Studio and QIDI Studio, on in OrcaSlicer and Creality
      // Print.
      expect(fits("bambustudio")).toEqual(["One material"]);
      expect(fits("qidistudio")).toEqual(["One material"]);
      expect(fits("orcaslicer")).toEqual([]);
      expect(fits("crealityprintlink")).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads an empty list of nozzle sizes as each fork's own reader does, and a variant's and model's escapes as the slicer does", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-empty-"));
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
      const machine = (name: string, own: object) =>
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          ...own,
        });
      machine("Acme One empty", { nozzle_diameter: [] });
      machine("Acme One escaped", { printer_variant: "0\\.6", nozzle_diameter: ["0.4"] });
      // Its model named with an escape, which the slicer reads before it finds the model.
      machine("Acme One escaped model", { printer_model: "Acme\\ One", nozzle_diameter: ["0.4"] });
      for (const [name, condition] of [
        ["None", "num_extruders == 0"],
        ["One zero", "num_extruders == 1 and nozzle_diameter[0] == 0"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const variants = (id: string) => readOrcaProfiles(dir, { id }).vendors[0].models[0].variants;
      const empty = (id: string) => {
        const variant = variants(id).find((v: any) => v.preset === "Acme One empty");
        return [variant.processes.map((p: any) => p.name), variant.extruders];
      };
      // Bambu Studio's, QIDI Studio's, Creality Print's and Anycubic's readers leave it empty, no extruders to a
      // condition; OrcaSlicer's and the other forks' read it as one 0. The catalogue lists one either way.
      for (const id of ["bambustudio", "qidistudio", "crealityprintlink", "anycubicslicernext"])
        expect([id, ...empty(id)]).toEqual([id, ["None"], 1]);
      for (const id of ["orcaslicer", "elegooslicer", "orca-flashforge", "snapmaker-orca"])
        expect([id, ...empty(id)]).toEqual([id, ["One zero"], 1]);
      // 0\\.6 is 0.6 to the slicer, which names the nozzle, not the 0 before its backslash.
      expect(variants("orcaslicer").find((v: any) => v.preset === "Acme One escaped").nozzle).toBe("0.6");
      expect(variants("orcaslicer").map((v: any) => v.preset)).toContain("Acme One escaped model");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a printer list of empty text as naming none, and an Orca printer's extrusion mode, height, bed and defaults as its conditions do", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-blank-"));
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
      for (const [name, relative, height, bed] of [
        [
          "Acme One 0.4",
          "1,0",
          "250mm",
          {
            printable_area: "0x0,250mmx0,250mmx210,0x210",
            // A single text unescaped (`Blank\ list` is Blank list), a list of text at its semicolons.
            default_print_profile: "Blank\\ list",
            default_filament_profile: "Blank filament;Other",
          },
        ],
        // An exclusion holding a `;`, which OrcaSlicer refuses.
        ["Acme One absolute", "0", "high", { bed_exclude_area: "0x0,20x0,20x20;0x20" }],
        ["Acme One words", "true", "-5", { bed_exclude_area: ["0x0", "20mmx0", "20mmx20", "0x20"] }],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          use_relative_e_distances: relative,
          printable_height: height,
          ...bed,
        });
      // A list of printers given as empty text names none, as the slicer reads a list of text: its condition runs.
      const blank = { compatible_printers: "", compatible_printers_condition: "true" };
      write("Acme/process/Blank.json", { type: "process", name: "Blank list", instantiation: "true", ...blank });
      write("Acme/process/Relative.json", {
        type: "process",
        name: "Relative",
        instantiation: "true",
        compatible_printers_condition: "use_relative_e_distances",
      });
      write("Acme/process/Tall.json", {
        type: "process",
        name: "Tall",
        instantiation: "true",
        compatible_printers_condition: "printable_height == 250",
      });
      write("Acme/filament/Blank.json", {
        type: "filament",
        name: "Blank filament",
        instantiation: "true",
        filament_type: ["PLA"],
        ...blank,
      });
      const { variants } = readOrcaProfiles(dir, { id: "orcaslicer" }).vendors[0].models[0];
      // `1,0` is its first to the slicer, true, as in the catalogue; `true` it can't read, so none. `250mm` is 250 to
      // it, a height the catalogue gives too; `high` it can't read and -5 is no height, so neither has one.
      expect(variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name), v.relativeE, v.height])).toEqual([
        ["Acme One 0.4", ["Blank list", "Relative", "Tall"], true, 250],
        ["Acme One absolute", ["Blank list"], false, null],
        ["Acme One words", ["Blank list"], null, null],
      ]);
      expect([variants[0].defaultProcess, variants[0].defaultFilament]).toEqual(["Blank list", "Blank filament"]);
      expect([variants[1].defaultProcess, variants[1].defaultFilament]).toEqual([null, null]);
      // Its corners as the slicer reads them, `250mm` 250, not dropped; an exclusion it refuses is none.
      expect(variants[0].bed).toMatchObject({ shape: "rectangle", x: 250, y: 210 });
      expect(variants.map((v: any) => v.exclude)).toEqual([
        null,
        null,
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
        ],
      ]);
      expect(Object.values(variants[0].filaments.products)).toContain("Blank filament");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a fork's presets with its own option types and enum names, and a nested JSON list as the slicer does", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-forks-"));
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
      for (const [name, own] of [
        // Its nested lists made text as the slicer makes them: "1,2#3,4", read as 1, 2 and 4; "a"#"c", which a list of
        // strings can't be read from.
        [
          "Acme One standard",
          {
            nozzle_type: "brass",
            grab_length: [
              ["1", "2"],
              ["3", "4"],
            ],
            imex_mode_names: [["a"], ["c"]],
          },
        ],
        ["Acme One high flow", { nozzle_volume_type: ["high_flow"] }],
        ["Acme One fans", { fan_max_speed: ["7"] }],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          instantiation: "true",
          printer_model: "Acme One",
          ...own,
        });
      for (const [name, condition] of [
        ["Standard flow", "nozzle_volume_type[0] == 0"],
        ["High flow", "nozzle_volume_type[0] == 1"],
        ["Brass", 'nozzle_type == "brass"'],
        ["Third grab 4", "grab_length[2] == 4"],
        ["Third grab 3", "grab_length[2] == 3"],
        ["Mode a", 'imex_mode_names[0] == "a"'],
        ["Fan", "fan_max_speed[0] == 7"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const fits = (id: string) =>
        Object.fromEntries(
          readOrcaProfiles(dir, { id }).vendors[0].models[0].variants.map((v: any) => [
            v.preset,
            v.processes.map((p: any) => p.name).toSorted(),
          ]),
        );
      // Snapmaker Orca's flow types are "standard" (its default) and "high_flow", its nozzle type one name, not a list;
      // it passes over the options it doesn't have, these lists among them.
      expect(fits("snapmaker-orca")).toEqual({
        "Acme One fans": ["Standard flow"],
        "Acme One high flow": ["High flow"],
        "Acme One standard": ["Brass", "Standard flow"],
      });
      // OrcaSlicer has the lists, and makes text of them as it reads them.
      expect(fits("orcaslicer")).toEqual({
        "Acme One fans": [],
        "Acme One high flow": [],
        "Acme One standard": ["Third grab 4"],
      });
      // A fan speed is a filament's setting, which none of them keeps in a printer preset (remove_invalid_keys).
      expect(fits("bambustudio")["Acme One fans"]).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads an Orca printer as the slicer loads it: no process setting, no list it refuses, listed unless false", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-loaded-"));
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
      write("Acme/machine/Acme One base.json", {
        type: "machine",
        name: "Acme One base",
        instantiation: "false",
        printer_model: "Acme One",
        retraction_length: ["0.5"],
      });
      for (const [name, own] of [
        // A process's layer height, which a printer preset can't hold, and a list of text and a number, which the slicer
        // refuses, so the inherited one stays. It reads the file by key and stops there: a setting before it is read,
        // one after it isn't. A key it doesn't declare it passes over first, its list unread, so not where it stops.
        [
          "Acme One 0.4",
          {
            instantiation: "true",
            a_future_option: [1, "x"],
            layer_height: "0.2",
            retraction_length: ["0.8", 1.2],
            deretraction_speed: ["33"],
            z_hop: ["0.66"],
          },
        ],
        // Listed as the slicer compares: "False" isn't "false", and one stating nothing is listed unless it's named as
        // G-code, an included template.
        ["Acme One capital", { instantiation: "False" }],
        ["Acme One bare", {}],
        ["Acme One gcode", {}],
      ] as const)
        write(`Acme/machine/${name}.json`, {
          type: "machine",
          name,
          inherits: "Acme One base",
          printer_model: "Acme One",
          ...own,
        });
      for (const [name, condition] of [
        ["Layer", "layer_height == 0.2"],
        ["Inherited retraction", "retraction_length[0] == 0.5"],
        ["Own retraction", "retraction_length[0] == 0.8"],
        ["Read before", "deretraction_speed[0] == 33"],
        ["Read after", "z_hop[0] == 0.66"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      // Processes for Acme One 0.4 by a base. Where a refused list stops the slicer before inherits, a child has no
      // parent, nor an instantiation or name, so it's a base too; between instantiation and name, it would be listed
      // nameless: neither is listed.
      write("Acme/process/Base.json", {
        type: "process",
        name: "Base",
        instantiation: "false",
        compatible_printers: ["Acme One 0.4"],
      });
      for (const [name, own] of [
        ["Linked child", {}],
        ["Unlinked child", { brim_width: ["5", true] }],
        ["Nameless child", { line_width: ["0.4", true] }],
      ] as const)
        write(`Acme/process/${name}.json`, { type: "process", name, inherits: "Base", instantiation: "true", ...own });
      // Both ways of reading a machine: padded as OrcaSlicer pads each preset, and as Bambu Studio keeps a base.
      for (const id of ["orcaslicer", "bambustudio"]) {
        const read = readOrcaProfiles(dir, { id });
        const fits = read.vendors[0].models[0].variants.map((v: any) => [
          v.preset,
          v.processes.map((p: any) => p.name),
        ]);
        expect([id, Object.fromEntries(fits)]).toEqual([
          id,
          {
            "Acme One 0.4": ["Inherited retraction", "Linked child", "Read before"],
            "Acme One bare": ["Inherited retraction"],
            "Acme One capital": ["Inherited retraction"],
          },
        ]);
        // Where it stops reading the file, said.
        expect(read.problems.toSorted()).toEqual([
          `${path.join("Acme", "machine", "Acme One 0.4.json")}: retraction_length given as a list the slicer refuses, and reads no further`,
          `${path.join("Acme", "process", "Nameless child.json")}: line_width given as a list the slicer refuses, and reads no further`,
          `${path.join("Acme", "process", "Unlinked child.json")}: brim_width given as a list the slicer refuses, and reads no further`,
        ]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes over an Orca setting the slicer declares and drops, as it does: not applied, nor where it stops", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-dropped-"));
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
      // Elegoo Slicer declares silent_mode and tree_support_with_infill and drops both (handle_legacy's ignore list):
      // the one isn't applied, the other's refused list doesn't stop it. Bambu Studio applies silent_mode and doesn't
      // declare tree_support_with_infill, which it passes over too.
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        silent_mode: "1",
        tree_support_with_infill: ["0", 1],
        z_hop: ["0.66"],
      });
      for (const [name, condition] of [
        ["Hop", "z_hop[0] == 0.66"],
        ["Quiet", "silent_mode"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      for (const [id, processes] of [
        ["bambustudio", ["Hop", "Quiet"]],
        ["elegooslicer", ["Hop"]],
      ] as const) {
        const read = readOrcaProfiles(dir, { id });
        expect([id, read.vendors[0].models[0].variants[0].processes.map((p: any) => p.name)]).toEqual([id, processes]);
        expect([id, read.problems]).toEqual([id, []]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ranks an Orca printer whose nozzle size is the slicer's default after one that gives its own", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-inferred-"));
    const write = (file: string, json: object) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), JSON.stringify(json));
    };
    const catalogue = () => {
      const read = readOrcaProfiles(dir, { id: "orcaslicer" });
      const { printers } = mergeCatalogue([{ id: "orcaslicer", format: "orca", brand: "Acme" }], { orcaslicer: read });
      return { read, first: printers[0] };
    };
    try {
      write("Acme.json", {
        name: "Acme",
        machine_model_list: [{ name: "Acme One", sub_path: "machine/Acme One.json" }],
      });
      write("Acme/machine/Acme One.json", { type: "machine_model", name: "Acme One" });
      // Neither a variant nor a size: the slicer's 0.4 mm, which a printer giving its own comes before.
      write("Acme/machine/Acme One Basic.json", {
        type: "machine",
        name: "Acme One Basic",
        instantiation: "true",
        printer_model: "Acme One",
      });
      // Alone, it's still listed under that size.
      const alone = catalogue();
      expect(alone.read.vendors[0].models[0].variants[0]).toMatchObject({ nozzle: "0.4", nozzleInferred: true });
      expect(alone.first.slicers.orcaslicer[0].presets["0.4"].map((p: any) => p.name)).toEqual(["Acme One Basic"]);
      write("Acme/machine/Acme One Standard.json", {
        type: "machine",
        name: "Acme One Standard",
        instantiation: "true",
        printer_model: "Acme One",
        nozzle_diameter: ["0.4"],
        printable_area: ["0x0", "220x0", "220x220", "0x220"],
      });
      const { read, first } = catalogue();
      expect(
        read.vendors[0].models[0].variants.map((v: any) => [v.preset, v.nozzle, v.nozzleInferred ?? false]),
      ).toEqual([
        ["Acme One Basic", "0.4", true],
        ["Acme One Standard", "0.4", false],
      ]);
      expect(first.slicers.orcaslicer[0].presets["0.4"].map((p: any) => p.name)).toEqual([
        "Acme One Standard",
        "Acme One Basic",
      ]);
      expect(first.bed).toMatchObject({ shape: "rectangle", x: 220, y: 220 });
      // One stating another size gives the record's bed over it too, the slicer's 0.4 not counting as stated.
      fs.rmSync(path.join(dir, "Acme/machine/Acme One Standard.json"));
      write("Acme/machine/Acme One Big.json", {
        type: "machine",
        name: "Acme One Big",
        instantiation: "true",
        printer_model: "Acme One",
        nozzle_diameter: ["0.6"],
        printable_area: ["0x0", "300x0", "300x300", "0x300"],
      });
      const big = catalogue();
      expect(Object.keys(big.first.slicers.orcaslicer[0].presets).toSorted()).toEqual(["0.4", "0.6"]);
      expect(big.first.bed).toMatchObject({ shape: "rectangle", x: 300, y: 300 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a nil in a list of an option the slicer doesn't let be nil, and says so", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-nil-"));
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
      // grab_length may not be nil in either slicer, which fails the file: passed over, its default left.
      // nozzle_diameter may not be nil in OrcaSlicer, where the printer then has the default one nozzle; Bambu Studio
      // lets it be, as it lets nozzle_volume.
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        nozzle_diameter: ["0.4", "nil", "0.6"],
        grab_length: ["5", "nil"],
        nozzle_volume: ["12", "nil"],
      });
      for (const [name, condition] of [
        ["Third nozzle", "nozzle_diameter[2] == 0.6"],
        ["Grab", "grab_length[0] == 5"],
        ["Volume", "nozzle_volume[0] == 12"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const read = (id: string) => readOrcaProfiles(dir, { id });
      const fits = (r: any) => r.vendors[0].models[0].variants[0].processes.map((p: any) => p.name).toSorted();
      const file = path.join("Acme", "machine", "Acme One 0.4.json");
      const orca = read("orcaslicer");
      expect(fits(orca)).toEqual(["Volume"]);
      expect(orca.problems).toContain(
        `${file}: nozzle_diameter, grab_length given nil, which the slicer refuses, failing the file`,
      );
      const bambu = read("bambustudio");
      expect(fits(bambu)).toEqual(["Third nozzle", "Volume"]);
      expect(bambu.problems.filter((p: string) => p.includes("nil"))).toEqual([
        `${file}: grab_length given nil, which the slicer refuses, failing the file`,
      ]);
      // A child's refused one leaves its parent's; a nil after a "#" in the text the slicer makes of a list of lists is
      // no item of its own, and read.
      write("Acme/machine/Acme Base.json", {
        type: "machine",
        name: "Acme Base",
        instantiation: "false",
        printer_model: "Acme One",
        grab_length: ["5"],
        extruder_type: ["Bowden"],
      });
      write("Acme/machine/Acme One 0.6.json", {
        type: "machine",
        name: "Acme One 0.6",
        inherits: "Acme Base",
        instantiation: "true",
        printer_variant: "0.6",
        nozzle_diameter: ["0.6"],
        grab_length: ["7", "nil"],
        extruder_type: ["nil"],
      });
      // A list of enums too, which the slicer reads as the number each name stands for.
      write("Acme/process/Bowden.json", {
        type: "process",
        name: "Bowden",
        instantiation: "true",
        compatible_printers_condition: "extruder_type[0] == 1",
      });
      write("Acme/machine/Acme One 0.8.json", {
        type: "machine",
        name: "Acme One 0.8",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "0.8",
        nozzle_diameter: ["0.8"],
        grab_length: [
          ["5", "6"],
          ["nil", "8"],
        ],
      });
      const family = read("bambustudio");
      const variant = (preset: string) =>
        family.vendors[0].models[0].variants
          .find((v: any) => v.preset === preset)
          .processes.map((p: any) => p.name)
          .toSorted();
      expect(variant("Acme One 0.6")).toEqual(expect.arrayContaining(["Grab", "Bowden"]));
      expect(variant("Acme One 0.8")).toContain("Grab");
      expect(family.problems.filter((p: string) => p.includes("nil"))).toEqual([
        path.join("Acme", "machine", "Acme One 0.4.json") +
          ": grab_length given nil, which the slicer refuses, failing the file",
        path.join("Acme", "machine", "Acme One 0.6.json") +
          ": grab_length, extruder_type given nil, which the slicer refuses, failing the file",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a Bambu Studio or QIDI Studio printer's lists as written, where OrcaSlicer pads and sizes them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-kept-lists-"));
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
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        nozzle_diameter: ["0.4"],
        single_extruder_multi_material: "0",
        min_layer_height: ["0.08", "0.12"],
        retraction_length: ["0.8", "1.2"],
      });
      write("Acme/process/Second.json", {
        type: "process",
        name: "Second",
        instantiation: "true",
        compatible_printers_condition: "min_layer_height[1] == 0.12",
      });
      write("Acme/process/Variant.json", {
        type: "process",
        name: "Variant",
        instantiation: "true",
        compatible_printers_condition: "retraction_length[1] == 1.2",
      });
      const fits = (id: string) =>
        readOrcaProfiles(dir, { id }).vendors[0].models[0].variants[0].processes.map((p: any) => p.name);
      // One nozzle and one extruder variant: OrcaSlicer cuts each list to one item, its nozzles' and its variants', and
      // reads its first past the end; Bambu Studio and QIDI Studio cut neither.
      expect(fits("orcaslicer")).toEqual([]);
      for (const id of ["bambustudio", "qidistudio"]) expect([id, fits(id)]).toEqual([id, ["Second", "Variant"]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sizes a fork's lists as it does, Snapmaker Orca padding none, Creality Print by its own sizes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-fork-lists-"));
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
      // Single-extruder multi-material on: OrcaSlicer pads a machine limit to two per extruder variant, Snapmaker Orca
      // keeps all three.
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "0.4",
        nozzle_diameter: ["0.4"],
        single_extruder_multi_material: "1",
        machine_max_speed_x: ["500", "300", "200"],
      });
      // Off: Snapmaker Orca sizes z_hop_when_prime, one of its own extruder options, to the one nozzle.
      write("Acme/machine/Acme One 0.6.json", {
        type: "machine",
        name: "Acme One 0.6",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "0.6",
        nozzle_diameter: ["0.6"],
        single_extruder_multi_material: "0",
        z_hop_when_prime: ["1", "0"],
      });
      // Off, with a variant list per nozzle: OrcaSlicer rebuilds the variants from it, the third of the extruder's they
      // are of, Creality Print doesn't (extend_extruder_variant).
      write("Acme/machine/Acme One 0.8.json", {
        type: "machine",
        name: "Acme One 0.8",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "0.8",
        nozzle_diameter: ["0.8", "0.8"],
        single_extruder_multi_material: "0",
        extruder_variant_list: ["Direct Drive Standard,Direct Drive High Flow", "Direct Drive Standard"],
      });
      // Creality Print sizes them with single-extruder multi-material on too: one layer height limit per nozzle.
      write("Acme/machine/Acme One 1.0.json", {
        type: "machine",
        name: "Acme One 1.0",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "1.0",
        nozzle_diameter: ["1.0"],
        single_extruder_multi_material: "1",
        min_layer_height: ["0.08", "0.12"],
      });
      // As many nozzle variants as extruder variants: Creality Print keeps a layer height limit for each.
      write("Acme/machine/Acme One 1.2.json", {
        type: "machine",
        name: "Acme One 1.2",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "1.2",
        nozzle_diameter: ["1.2"],
        single_extruder_multi_material: "0",
        printer_extruder_variant: ["Direct Drive Standard", "Direct Drive High Flow"],
        printer_nozzle_variant: ["0", "1"],
        min_layer_height: ["0.08", "0.12"],
      });
      // No extruder variants: Creality Print gives a variant option one item, the others one per nozzle.
      write("Acme/machine/Acme One 1.4.json", {
        type: "machine",
        name: "Acme One 1.4",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "1.4",
        nozzle_diameter: ["1.4", "1.4"],
        single_extruder_multi_material: "0",
        printer_extruder_variant: [],
        retraction_length: ["1", "2"],
      });
      // Elegoo Slicer pads only its own variant options, which the junction deviation isn't: it keeps all three.
      write("Acme/machine/Acme One 1.6.json", {
        type: "machine",
        name: "Acme One 1.6",
        instantiation: "true",
        printer_model: "Acme One",
        printer_variant: "1.6",
        nozzle_diameter: ["1.6"],
        single_extruder_multi_material: "1",
        machine_max_junction_deviation: ["0.01", "0.02", "0.03"],
      });
      for (const [name, condition] of [
        ["Third speed", "machine_max_speed_x[2] == 200"],
        ["Prime", "z_hop_when_prime[1]"],
        ["Rebuilt", "printer_extruder_id[2] == 2"],
        ["Second limit", "min_layer_height[1] == 0.12"],
        ["Second retraction", "retraction_length[1] == 2"],
        ["One retraction", "retraction_length[1] == 1"],
        ["Third deviation", "machine_max_junction_deviation[2] == 0.03"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const fits = (id: string, preset: string) =>
        readOrcaProfiles(dir, { id })
          .vendors[0].models[0].variants.find((v: any) => v.preset === preset)
          .processes.map((p: any) => p.name);
      expect(fits("orcaslicer", "Acme One 0.4")).not.toContain("Third speed");
      expect(fits("snapmaker-orca", "Acme One 0.4")).toContain("Third speed");
      // One item, which an index past it reads.
      expect(fits("snapmaker-orca", "Acme One 0.6")).toContain("Prime");
      expect(fits("orcaslicer", "Acme One 0.8")).toContain("Rebuilt");
      expect(fits("crealityprintlink", "Acme One 0.8")).not.toContain("Rebuilt");
      expect(fits("snapmaker-orca", "Acme One 1.0")).toContain("Second limit");
      expect(fits("crealityprintlink", "Acme One 1.0")).not.toContain("Second limit");
      expect(fits("orcaslicer", "Acme One 1.2")).not.toContain("Second limit");
      expect(fits("crealityprintlink", "Acme One 1.2")).toContain("Second limit");
      expect(fits("snapmaker-orca", "Acme One 1.4")).toContain("Second retraction");
      expect(fits("crealityprintlink", "Acme One 1.4")).not.toContain("Second retraction");
      // One item, read past: none would be refused.
      expect(fits("crealityprintlink", "Acme One 1.4")).toContain("One retraction");
      expect(fits("orcaslicer", "Acme One 1.6")).not.toContain("Third deviation");
      expect(fits("elegooslicer", "Acme One 1.6")).toContain("Third deviation");
      // A source with no tables of its own is read as OrcaSlicer, its loading too.
      expect(fits("newfork", "Acme One 0.4")).not.toContain("Third speed");
      expect(fits("newfork", "Acme One 0.8")).toContain("Rebuilt");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a condition by each slicer's own parser, Bambu Studio's refusing an index on a single value and both choices", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-parsers-"));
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
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        printable_height: "250",
      });
      for (const [name, condition] of [
        ["Indexed height", "printable_height[0] == 250"],
        ["Height", "printable_height == 250"],
        ["Choice", "true ? true : (1 / 0 == 0)"],
        ["Plain choice", "true ? true : false"],
      ])
        write(`Acme/process/${name}.json`, {
          type: "process",
          name,
          instantiation: "true",
          compatible_printers_condition: condition,
        });
      const fits = (id: string) =>
        readOrcaProfiles(dir, { id })
          .vendors[0].models[0].variants[0].processes.map((p: any) => p.name)
          .toSorted();
      // OrcaSlicer's parser reads past an index on a single value and skips the choice not taken; Bambu Studio's, which
      // Creality Print and QIDI Studio have too, refuses the one and works out the other, dividing by 0.
      expect(fits("orcaslicer")).toEqual(["Choice", "Height", "Indexed height", "Plain choice"]);
      for (const id of ["bambustudio", "crealityprintlink", "qidistudio"])
        expect([id, fits(id)]).toEqual([id, ["Height", "Plain choice"]]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a condition given as a JSON list as the one text the slicer makes of it, and an included preset as unread", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orca-list-conditions-"));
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
      write("Acme/machine/Acme One 0.4.json", {
        type: "machine",
        name: "Acme One 0.4",
        instantiation: "true",
        printer_model: "Acme One",
        printer_notes: "MK4",
      });
      // Its items joined with commas: 'printer_notes == "MK4",false', which no slicer reads, not its first alone.
      const listed = ['printer_notes == "MK4"', "false"];
      const plain = 'printer_notes == "MK4"';
      for (const [kind, extra] of [
        ["process", {}],
        ["filament", { filament_type: ["PLA"] }],
      ] as const)
        for (const [name, condition] of [
          [`Listed ${kind}`, listed],
          [`Plain ${kind}`, plain],
        ])
          write(`Acme/${kind}/${name}.json`, {
            type: kind,
            name,
            instantiation: "true",
            compatible_printers_condition: condition,
            ...extra,
          });
      write("Acme/process/Included.json", {
        type: "process",
        name: "Included",
        instantiation: "true",
        includes: ["Plain process"],
      });
      // One the slicer stops reading before its includes doesn't layer them: none said.
      write("Acme/process/Stopped.json", {
        type: "process",
        name: "Stopped",
        instantiation: "true",
        brim_width: ["5", true],
        includes: ["Plain process"],
      });
      write("Acme/filament/Included.json", {
        type: "filament",
        name: "Included filament",
        instantiation: "true",
        filament_type: ["PLA"],
        includes: ["Plain filament"],
      });
      // A list making empty text, which restricts nothing: a filament for every printer, and a process as one with no
      // condition (listed for none), neither unread.
      write("Acme/filament/Empty.json", {
        type: "filament",
        name: "Empty filament",
        instantiation: "true",
        filament_type: ["PLA"],
        compatible_printers_condition: [],
      });
      write("Acme/process/Empty.json", {
        type: "process",
        name: "Empty process",
        instantiation: "true",
        compatible_printers_condition: [],
      });
      // Its printers in a list of mixed items, which the slicer refuses, and reads no further: not the inherits,
      // instantiation or name sorting after it, so a base it lists nowhere (found by its name in the vendor's index),
      // whose printers and condition stay unread for one inheriting it.
      for (const [kind, name] of [
        ["filament", "Refused printers"],
        ["process", "Refused process printers"],
      ] as const)
        write(`Acme/${kind}/${name}.json`, {
          type: kind,
          name,
          instantiation: "true",
          compatible_printers: ["Acme One 0.4", true],
          compatible_printers_condition: [],
        });
      // Inheriting that, both given again as empty lists, which restrict nothing: for every printer. Only the
      // condition given again: the printers still unread.
      write("Acme/filament/Cleared.json", {
        type: "filament",
        name: "Cleared filament",
        inherits: "Refused printers",
        instantiation: "true",
        filament_type: ["PLA"],
        compatible_printers: [],
        compatible_printers_condition: [],
      });
      write("Acme/filament/Condition cleared.json", {
        type: "filament",
        name: "Condition cleared",
        inherits: "Refused printers",
        instantiation: "true",
        filament_type: ["PLA"],
        compatible_printers_condition: [],
      });
      // Its condition in a list of mixed items, which the slicer refuses: a base too.
      write("Acme/filament/Refused.json", {
        type: "filament",
        name: "Refused filament",
        instantiation: "true",
        filament_type: ["PLA"],
        compatible_printers_condition: ["false", true],
      });
      // Inheriting printers in a list the slicer refuses, with a condition every printer meets: the condition doesn't
      // stand in for the list, so it's for no printer either, but unread.
      for (const [kind, extra] of [
        ["process", { inherits: "Refused process printers" }],
        ["filament", { inherits: "Refused printers", filament_type: ["PLA"] }],
      ] as const)
        write(`Acme/${kind}/Refused over a condition.json`, {
          type: kind,
          name: `Refused ${kind} over a condition`,
          instantiation: "true",
          compatible_printers_condition: "true",
          ...extra,
        });
      // Its printers in a list of lists, as the text the slicer makes of it: one list's `"A";"B"` its items, two lists'
      // `"A"#"B"` refused, so unread, not for both.
      for (const [kind, extra] of [
        ["process", {}],
        ["filament", { filament_type: ["PLA"] }],
      ] as const)
        for (const [name, printers] of [
          [`One list ${kind}`, [["Acme One 0.4", "Acme One 0.6"]]],
          [`Two lists ${kind}`, [["Acme One 0.4"], ["Acme One 0.6"]]],
        ] as const)
          write(`Acme/${kind}/${name}.json`, {
            type: kind,
            name,
            instantiation: "true",
            compatible_printers: printers,
            ...extra,
          });
      const read = (id: string) => readOrcaProfiles(dir, { id });
      const orca = read("orcaslicer");
      const variant = orca.vendors[0].models[0].variants[0];
      expect(variant.processes.map((p: any) => p.name)).toEqual(["One list process", "Plain process"]);
      expect(orca.problems.filter((p: string) => p.includes("Empty"))).toEqual([]);
      expect(Object.values(variant.filaments.products).toSorted()).toEqual(["One list filament", "Plain filament"]);
      expect(Object.values(orca.filaments.products).toSorted()).toEqual([
        "Cleared filament",
        "Empty filament",
        "Included filament",
      ]);
      for (const name of ["Condition cleared", "Refused filament over a condition", "Two lists filament"])
        expect(orca.problems).toContain(
          `Acme: printers of filament ${name} not read: given in a list the slicer refuses`,
        );
      // The bases aren't listed, so no printers of theirs are unread; where the slicer stopped is said.
      expect(
        orca.problems.filter((p: string) => /Refused (filament|printers|process printers) not read/.test(p)),
      ).toEqual([]);
      expect(orca.problems).toContain(
        `${path.join("Acme", "filament", "Refused.json")}: compatible_printers_condition given as a list the slicer refuses, and reads no further`,
      );
      for (const name of ["Refused process over a condition", "Two lists process"])
        expect(orca.problems).toContain(
          `Acme: printers of process ${name} not read: given in a list the slicer refuses`,
        );
      expect(orca.problems.filter((p: string) => p.includes("Listed")).length).toBe(2);
      // OrcaSlicer layers an included preset over its parent, which the reader doesn't: it says so. The forks pass
      // the key over, as it does.
      expect(orca.problems.filter((p: string) => p.includes("includes")).toSorted()).toEqual([
        `${path.join("Acme", "filament", "Included.json")}: includes ["Plain filament"], which the reader doesn't apply`,
        `${path.join("Acme", "process", "Included.json")}: includes ["Plain process"], which the reader doesn't apply`,
      ]);
      expect(read("bambustudio").problems.filter((p: string) => p.includes("includes"))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a PrusaSlicer printer's settings in a print's condition as the slicer reads them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prusa-profiles-"));
    try {
      fs.mkdirSync(path.join(dir, "resources", "profiles"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "resources", "profiles", "Acme.ini"),
        `[vendor]
name = Acme

[printer_model:ONE]
name = Acme One
technology = FFF

[printer:Acme One own]
printer_model = ONE
nozzle_diameter = 0.4mm,abc,,0.6
min_layer_height = 0.08,0.08,0.08,0.08
max_layer_height = 0.28
max_print_height = 210mm
use_relative_e_distances = 1
retract_length = 0.8,0.8,0.8,0.8,
default_print_profile = 0.20
retract_before_wipe = 70%
retract_lift = 0.2,0.4
printer_notes = MK4\\nHF

[printer:Acme One default]
printer_model = ONE
retract_speed = 30,50
retract_lift_above =

[print:Own]
compatible_printers_condition = min_layer_height[0] == 0.08 and max_layer_height[0] == 0.28 and nozzle_diameter[1] == 0 and nozzle_diameter[3] == 0.6 and num_extruders == 4

[print:Default]
compatible_printers_condition = min_layer_height[0] == 0.07 and max_layer_height[0] == 0 and nozzle_diameter[0] == 0.4 and num_extruders == 1

[print:Own settings]
compatible_printers_condition = use_relative_e_distances == true and max_print_height == 210 and retract_length[3] == 0.8

[print:Default settings]
compatible_printers_condition = printer_technology == "FFF" and use_relative_e_distances == false and max_print_height == 200

[print:Text]
compatible_printers_condition = default_print_profile == "0.20"

[print:Percent]
compatible_printers_condition = retract_before_wipe[0] < 100

[print:Named]
compatible_printers_condition = printer_preset == "Acme One default"

[print:Grown]
compatible_printers_condition = retract_lift[3] == 0.2

[print:Notes]
compatible_printers_condition = printer_notes == "MK4\\n" + "HF"

[print:Escaped notes]
compatible_printers_condition = printer_notes == "MK4\\\\nHF"

[print:Lone backslash]
compatible_printers_condition = printer_notes =~ /MK4/ \\

[print:Quoted true]
compatible_printers_condition = \\"true\\"

[print:Bare true]
compatible_printers_condition = true

[print:Bed]
compatible_printers_condition = bed_shape[1] == "[200, 0]"

[print:Exponent]
compatible_printers_condition = nozzle_diameter[0] == 4e-1

[print:Cut]
compatible_printers_condition = retract_speed[1] == 30

[print:Emptied]
compatible_printers_condition = retract_lift_above[0] == 0
`,
      );
      const read = readPrusaProfiles(dir);
      const { variants } = read.vendors[0].models[0];
      // A setting the printer doesn't give is the slicer's default (no retraction before a wipe), and each list is one
      // item per nozzle, as the slicer makes it: grown with its first item, cut, or its default's where it's empty.
      // Text is unescaped, a condition as text too before it's read, and a point given as "[x, y]".
      const fits = variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name).toSorted()]);
      expect(Object.fromEntries(fits)).toEqual({
        "Acme One own": [
          "Bare true",
          "Bed",
          "Emptied",
          "Escaped notes",
          "Exponent",
          "Grown",
          "Notes",
          "Own",
          "Own settings",
          "Percent",
          "Text",
        ],
        "Acme One default": [
          "Bare true",
          "Bed",
          "Cut",
          "Default",
          "Default settings",
          "Emptied",
          "Exponent",
          "Named",
          "Percent",
        ],
      });
      // As many extruders as the conditions count, the nozzle named from the size they read, and the height as they
      // read it (210mm is 210), the slicer's default where the printer gives none.
      expect(variants.map((v: any) => [v.extruders, v.nozzle, v.height])).toEqual([
        [4, "0.4", 210],
        [1, "0.4", 200],
      ]);
      // One ending in a lone backslash, which the slicer won't load, is reported.
      expect(read.problems).toEqual([expect.stringMatching(/condition of Lone backslash not read/)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a PrusaSlicer printer the height and bed its conditions read, no height for a blank one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prusa-heights-"));
    try {
      fs.mkdirSync(path.join(dir, "resources", "profiles"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "resources", "profiles", "Acme.ini"),
        `[vendor]
name = Acme

[printer_model:ONE]
name = Acme One
technology = FFF

[printer:Acme One blank]
printer_model = ONE
max_print_height =
use_relative_e_distances = enabled

[printer:Acme One left out]
printer_model = ONE
bed_shape = 0x0,250mmx0,250mmx210,0x210
use_relative_e_distances = true

[print:Default height]
compatible_printers_condition = max_print_height == 200

[print:Wide bed]
compatible_printers_condition = bed_shape[1] == "[250, 0]"

[print:Relative]
compatible_printers_condition = printer_technology == "FFF" and use_relative_e_distances
`,
      );
      const { variants } = readPrusaProfiles(dir).vendors[0].models[0];
      // Left out, the default, which its conditions read; blank, none, as a condition reading it is refused. The bed's
      // corners as they read them too (250mm is 250).
      // A true-or-false word as a system bundle loads it: enabled is true, true isn't, in the catalogue too.
      expect(variants.map((v: any) => [v.preset, v.height, v.processes.map((p: any) => p.name)])).toEqual([
        ["Acme One blank", null, ["Relative"]],
        ["Acme One left out", 200, ["Default height", "Wide bed"]],
      ]);
      expect(variants.map((v: any) => v.relativeE)).toEqual([true, false]);
      expect(variants[1].bed).toMatchObject({ shape: "rectangle", x: 250, y: 210 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("files a PrusaSlicer printer under the size its variant names, else its nozzle's, and reads only printer settings", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prusa-variants-"));
    try {
      fs.mkdirSync(path.join(dir, "resources", "profiles"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "resources", "profiles", "Acme.ini"),
        `[vendor]
name = Acme

[printer_model:ONE]
name = Acme One
technology = FFF

[printer:Acme One HS]
printer_model = ONE
printer_variant = HS
nozzle_diameter = 0.6
layer_height = 0.2

[printer:Acme One HF]
printer_model = ONE
printer_variant = HF0.4
nozzle_diameter = 0.4

[printer:Acme One negative]
printer_model = ONE
nozzle_diameter = -0.4mm
bed_shape = garbage

[printer:Acme One overflow]
printer_model = ONE
nozzle_diameter = 0.4
bed_shape = 0x0,200x0,200x200,0x200,1e309x210
max_print_height = -1mm

[printer:Acme One huge]
printer_model = ONE
nozzle_diameter = 1e309

[printer:Acme One escaped]
printer_model = ONE
printer_variant = 0\\.6
nozzle_diameter = 0.4
default_print_profile = Fine\\ PLA

[print:Layer]
compatible_printers_condition = layer_height == 0.2

[print:Any]
compatible_printers_condition = true
`,
      );
      const { variants } = readPrusaProfiles(dir).vendors[0].models[0];
      // A print setting in a printer's section is one the slicer removes from it, so a condition can't read it. A
      // size below nothing names none.
      expect(variants.map((v: any) => [v.preset, v.nozzle, v.processes.map((p: any) => p.name)])).toEqual([
        ["Acme One HS", "0.6", ["Any"]],
        ["Acme One HF", "HF0.4", ["Any"]],
        ["Acme One negative", null, ["Any"]],
        ["Acme One overflow", "0.4", ["Any"]],
        // A size past a double's range, which conditions read as its end, 1.797…e308: no size.
        ["Acme One huge", null, ["Any"]],
        // Its variant as conditions read it, 0.6, not the 0.4 of its nozzle.
        ["Acme One escaped", "0.6", ["Any"]],
      ]);
      // Its default print's name as the slicer reads it.
      expect(variants[5].defaultProcess).toBe("Fine PLA");
      // A bed it can't read, one point at 0,0, of no size: none.
      expect(variants[2].bed).toBeNull();
      // A corner past a double's range, which conditions read as its end, isn't one of the bed; a height below
      // nothing isn't one.
      expect(variants[3].bed).toEqual({ shape: "rectangle", x: 200, y: 200, origin: [0, 0] });
      expect(variants[3].height).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives a PrusaSlicer condition no extruders for a printer without nozzle sizes, which has one all the same", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prusa-nozzles-"));
    try {
      fs.mkdirSync(path.join(dir, "resources", "profiles"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "resources", "profiles", "Acme.ini"),
        `[vendor]
name = Acme

[printer_model:ONE]
name = Acme One
technology = FFF

[printer:Acme One sizeless]
printer_model = ONE
nozzle_diameter =

[print:None]
compatible_printers_condition = num_extruders == 0

[print:One]
compatible_printers_condition = num_extruders == 1
`,
      );
      const { variants } = readPrusaProfiles(dir).vendors[0].models[0];
      expect(variants.map((v: any) => [v.preset, v.processes.map((p: any) => p.name), v.extruders])).toEqual([
        ["Acme One sizeless", ["None"], 1],
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes over a nil PrusaSlicer refuses in a printer's setting, and says so", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prusa-nil-"));
    try {
      fs.mkdirSync(path.join(dir, "resources", "profiles"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "resources", "profiles", "Acme.ini"),
        `[vendor]
name = Acme

[printer_model:ONE]
name = Acme One
technology = FFF

[printer:*common*]
nozzle_diameter = 0.5

[printer:Acme One]
inherits = *common*
printer_model = ONE
nozzle_diameter = 0.4,nil,0.6

[print:Third nozzle]
compatible_printers_condition = nozzle_diameter[2] == 0.6

[print:Its parent's]
compatible_printers_condition = num_extruders == 1 and nozzle_diameter[0] == 0.5
`,
      );
      const read = readPrusaProfiles(dir);
      // Its nozzle sizes passed over: its parent's, one.
      expect(
        read.vendors[0].models[0].variants.map((v: any) => [v.processes.map((p: any) => p.name), v.extruders]),
      ).toEqual([[["Its parent's"], 1]]);
      expect(read.problems).toContain("Acme.ini: printer Acme One gives nozzle_diameter nil, which fails the bundle");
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
