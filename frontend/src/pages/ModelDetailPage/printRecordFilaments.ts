import type { RecentPrintRecords } from "../../api/prints";
import type { ProfileEntry } from "./PrintProfiles/entries";

/** A filament to offer in the record dialog: its name, and "#rrggbb" where known. */
export type FilamentSuggestion = { name: string; color: string | null };

const MAX = 6;

function hex(color: string | null | undefined): string | null {
  const match = color?.match(/^#[0-9a-f]{6}/i);
  return match ? match[0].toLowerCase() : null;
}

const keyOf = (filament: FilamentSuggestion) => `${filament.name.toLowerCase()}|${filament.color ?? ""}`;

/** Each filament the model's print profiles use, once, the designer's profile first. */
export function profileFilaments(entries: readonly ProfileEntry[] | null | undefined): FilamentSuggestion[] {
  const seen = new Set<string>();
  const found: FilamentSuggestion[] = [];
  for (const entry of entries ?? []) {
    for (const filament of entry.profile?.filaments ?? []) {
      const name = filament.type?.trim();
      if (!name) continue;
      const suggestion = { name, color: hex(filament.color) };
      if (seen.has(keyOf(suggestion))) continue;
      seen.add(keyOf(suggestion));
      found.push(suggestion);
    }
  }
  return found.slice(0, MAX);
}

/** The filaments of their latest records, less the ones the profiles already offer. */
export function recentFilaments(
  recent: RecentPrintRecords["filaments"],
  fromProfiles: readonly FilamentSuggestion[],
): FilamentSuggestion[] {
  const offered = new Set(fromProfiles.map(keyOf));
  return recent
    .map((filament) => ({ name: filament.name, color: hex(filament.color) }))
    .filter((filament) => filament.name.trim() && !offered.has(keyOf(filament)))
    .slice(0, MAX);
}

export const sameFilament = (a: FilamentSuggestion, b: FilamentSuggestion) => keyOf(a) === keyOf(b);

/** A chip's name for screen readers: with its colour, as two chips can share a material ("PLA, colour #1E1E1E"). */
export function filamentChipLabel(
  filament: FilamentSuggestion,
  withColor: (name: string, color: string) => string,
): string {
  return filament.color ? withColor(filament.name, filament.color.toUpperCase()) : filament.name;
}
