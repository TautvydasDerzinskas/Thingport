import { expect, it } from "vitest";
import type { PrinterCatalogue, PrinterSummary, UserPrinter } from "../../api/printers";
import {
  fitsRecordText,
  matchesPrinter,
  MINE,
  nextPrinterInput,
  preselectPrinter,
  printerOptions,
  RECORD_TAG_MAX,
  RECORD_TAGS_MAX,
  RECORD_TEXT_MAX,
  recordTagsProblem,
} from "./printerChoice";

const summary = (id: string, brand: string, model: string): PrinterSummary => ({
  id,
  brand,
  model,
  bed: null,
  height: null,
  nozzles: ["0.4"],
  extruders: 1,
});
const catalogue: PrinterCatalogue = {
  brands: [
    { id: "prusa", name: "Prusa", printers: 2 },
    { id: "bambulab", name: "Bambu Lab", printers: 3 },
  ],
  printers: [
    summary("prusa-mk4s", "prusa", "MK4S"),
    summary("bambulab-x1c", "bambulab", "X1 Carbon"),
    summary("prusa-core-one", "prusa", "Core One"),
    summary("bambulab-p1s", "bambulab", "P1S"),
    summary("bambulab-a1", "bambulab", "A1"),
  ],
};
const mine = (id: string, brandName: string, model: string, brand = id.split("-")[0]): UserPrinter => ({
  printer: summary(id, brand, model),
  brandName,
  nozzle: "0.6",
  presets: {},
});

it("lists the user's printers first, in their order, then the rest by brand and model, each once", () => {
  const options = printerOptions(catalogue, [
    mine("prusa-mk4s", "Prusa", "MK4S"),
    mine("bambulab-p1s", "Bambu Lab", "P1S"),
  ]);
  expect(options.map((option) => [option.group === MINE ? "mine" : option.group, option.name, option.nozzle])).toEqual([
    ["mine", "Prusa MK4S", "0.6"],
    ["mine", "Bambu Lab P1S", "0.6"],
    ["Bambu Lab", "Bambu Lab A1", null],
    ["Bambu Lab", "Bambu Lab X1 Carbon", null],
    ["Prusa", "Prusa Core One", null],
  ]);
});

it("still offers the user's printers before the catalogue has loaded", () => {
  expect(printerOptions(null, [mine("bambulab-p1s", "Bambu Lab", "P1S")]).map((option) => option.name)).toEqual([
    "Bambu Lab P1S",
  ]);
});

it("finds a printer by every word typed, in any order and case", () => {
  expect(matchesPrinter("Bambu Lab X1 Carbon", "carbon bambu")).toBe(true);
  expect(matchesPrinter("Bambu Lab X1 Carbon", "  ")).toBe(true);
  expect(matchesPrinter("Bambu Lab X1 Carbon", "prusa")).toBe(false);
});

it("preselects the printer of the latest record that's still theirs, else their first, else none", () => {
  const own = [mine("prusa-mk4s", "Prusa", "MK4S"), mine("bambulab-p1s", "Bambu Lab", "P1S")];
  expect(preselectPrinter(own, ["bambulab-a1", "bambulab-p1s", "prusa-mk4s"])).toEqual({
    id: "bambulab-p1s",
    name: "Bambu Lab P1S",
  });
  expect(preselectPrinter(own, ["bambulab-a1"])).toEqual({ id: "prusa-mk4s", name: "Prusa MK4S" });
  expect(preselectPrinter([], ["bambulab-p1s"])).toBeNull();
});

it("fits a printer or filament name the server keeps, trimmed as it trims", () => {
  expect(fitsRecordText("x".repeat(RECORD_TEXT_MAX))).toBe(true);
  expect(fitsRecordText(` ${"x".repeat(RECORD_TEXT_MAX)} `)).toBe(true);
  expect(fitsRecordText("x".repeat(RECORD_TEXT_MAX + 1))).toBe(false);
});

it("finds the tags of a record the server refuses, by length first and then by count", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => `tag ${i}`);
  expect(recordTagsProblem([])).toBeNull();
  expect(recordTagsProblem(["x".repeat(RECORD_TAG_MAX), ...many(RECORD_TAGS_MAX - 1)])).toBeNull();
  expect(recordTagsProblem(["x".repeat(RECORD_TAG_MAX + 1)])).toBe("tooLong");
  expect(recordTagsProblem(many(RECORD_TAGS_MAX + 1))).toBe("tooMany");
  expect(recordTagsProblem(["x".repeat(RECORD_TAG_MAX + 1), ...many(RECORD_TAGS_MAX)])).toBe("tooLong");
});

it("keeps the spaces typed when the field is reset to the same name, and takes any other reset or typing", () => {
  // A space typed after a picked printer turns the value into the trimmed name, and MUI resets the field to it.
  expect(nextPrinterInput("Bambu Lab P1S ", "Bambu Lab P1S", "reset")).toBe("Bambu Lab P1S ");
  expect(nextPrinterInput("bambu p1s", "Bambu Lab P1S", "reset")).toBe("Bambu Lab P1S");
  expect(nextPrinterInput("Bambu Lab P1S ", "", "clear")).toBe("");
  expect(nextPrinterInput("Bambu Lab P1S", "Bambu Lab P1S ", "input")).toBe("Bambu Lab P1S ");
});
