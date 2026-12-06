import { describe, expect, it } from "vitest";
import type { PrintProfile } from "../../api/prints";
import type { ProfileEntry } from "./PrintProfiles/entries";
import { filamentChipLabel, profileFilaments, recentFilaments, sameFilament } from "./printRecordFilaments";

const entry = (filaments: PrintProfile["filaments"] | null): ProfileEntry =>
  ({ profile: filaments ? ({ filaments } as PrintProfile) : null }) as ProfileEntry;

it("offers each profile filament once, by material and colour, the designer's profile first", () => {
  const found = profileFilaments([
    entry([
      { type: "PLA", color: "#1E1E1EFF", grams: 12 },
      { type: "PLA", color: "#F2F2F2", grams: 3 },
      { type: null, color: "#FF0000", grams: 1 },
    ]),
    entry(null),
    entry([
      { type: "pla", color: "#1e1e1e", grams: 40 },
      { type: "PETG", color: null, grams: 5 },
      { type: "PLA", color: "red", grams: 5 },
    ]),
  ]);
  expect(found).toEqual([
    { name: "PLA", color: "#1e1e1e" },
    { name: "PLA", color: "#f2f2f2" },
    { name: "PETG", color: null },
    { name: "PLA", color: null },
  ]);
  expect(profileFilaments(null)).toEqual([]);
});

it("leaves out recent filaments the profiles already offer, and blank ones", () => {
  const fromProfiles = [{ name: "PLA", color: "#1e1e1e" }];
  expect(
    recentFilaments(
      [
        { name: "pla", color: "#1E1E1E" },
        { name: "Prusament PETG", color: "#3B3F46" },
        { name: " ", color: null },
      ],
      fromProfiles,
    ),
  ).toEqual([{ name: "Prusament PETG", color: "#3b3f46" }]);
  expect(sameFilament({ name: "PLA", color: null }, { name: "pla", color: null })).toBe(true);
  expect(sameFilament({ name: "PLA", color: "#000000" }, { name: "PLA", color: null })).toBe(false);
});

describe("filamentChipLabel", () => {
  const withColor = (name: string, color: string) => `${name}, colour ${color}`;

  it("names the colour too, so two chips of one material can be told apart", () => {
    expect(filamentChipLabel({ name: "PLA", color: "#1e1e1e" }, withColor)).toBe("PLA, colour #1E1E1E");
    expect(filamentChipLabel({ name: "PLA", color: "#ffffff" }, withColor)).toBe("PLA, colour #FFFFFF");
    expect(filamentChipLabel({ name: "PETG", color: null }, withColor)).toBe("PETG");
  });
});
