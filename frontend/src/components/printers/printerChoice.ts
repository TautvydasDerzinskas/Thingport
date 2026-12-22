import type { PrinterCatalogue, PrinterSummary, UserPrinter } from "../../api/printers";

/** A printer a print record names: one of the catalogue's (`id`), or a name typed in (`id` null). */
export type PrinterChoice = { id: string | null; name: string };

/** One printer in the picker. `group` is the brand's name, or MINE for the user's own. */
export type PrinterOption = { printer: PrinterSummary; name: string; group: string; nozzle: string | null };

export const MINE = "\u0000mine";

/** The user's printers first, in their order, then every other catalogue printer by brand and model. */
export function printerOptions(catalogue: PrinterCatalogue | null, mine: UserPrinter[]): PrinterOption[] {
  const own = mine.map((p) => ({
    printer: p.printer,
    name: `${p.brandName} ${p.printer.model}`,
    group: MINE,
    nozzle: p.nozzle,
  }));
  const ownIds = new Set(mine.map((p) => p.printer.id));
  const brandNames = new Map(catalogue?.brands.map((brand) => [brand.id, brand.name]) ?? []);
  const rest = (catalogue?.printers ?? [])
    .filter((printer) => !ownIds.has(printer.id))
    .map((printer) => {
      const brand = brandNames.get(printer.brand) ?? printer.brand;
      return { printer, name: `${brand} ${printer.model}`, group: brand, nozzle: null };
    })
    .toSorted((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return [...own, ...rest];
}

/** Every word typed is somewhere in the name, in any order. */
export function matchesPrinter(name: string, query: string): boolean {
  const lower = name.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => lower.includes(word));
}

/** The printer of their latest record that's still one of theirs, else their first; null when they have none. */
export function preselectPrinter(mine: UserPrinter[], recentIds: string[]): PrinterChoice | null {
  const pick = recentIds.map((id) => mine.find((p) => p.printer.id === id)).find(Boolean) ?? mine[0];
  return pick ? { id: pick.printer.id, name: `${pick.brandName} ${pick.printer.model}` } : null;
}

/** The picker's text after an input change. MUI resets the field when its value changes, as from a picked printer
 *  to the name typed over it; a reset to that text without its spaces keeps the spaces typed. */
export function nextPrinterInput(current: string, text: string, reason: string): string {
  return reason === "reset" && text === current.trim() ? current : text;
}

/** The longest printer or filament name a print record keeps, as the server checks it. */
export const RECORD_TEXT_MAX = 200;

/** Whether `text`, trimmed as the server trims it, fits a record's printer or filament. */
export function fitsRecordText(text: string): boolean {
  return text.trim().length <= RECORD_TEXT_MAX;
}

/** The longest tag and the most tags a print record keeps, as the server checks them. */
export const RECORD_TAG_MAX = 100;
export const RECORD_TAGS_MAX = 50;

/** Why the server would refuse a record's `tags`, a too long tag first, or null when it takes them. */
export function recordTagsProblem(tags: string[]): "tooLong" | "tooMany" | null {
  if (tags.some((tag) => tag.length > RECORD_TAG_MAX)) return "tooLong";
  if (tags.length > RECORD_TAGS_MAX) return "tooMany";
  return null;
}
