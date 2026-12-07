import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// MakerOnline takes Anycubic Slicer Next projects for Anycubic printers, its upload page refusing a 3MF whose printer
// isn't one: another project is made one for the Anycubic printer picked. Its servers slice each profile as it's
// uploaded and fail a file they can't, so it gets the checks MakerWorld's does: objects printing into each other, a wipe
// tower on an object.
export const makeronlineThreeMfRules: ThreeMfRules = {
  slicer: "anycubicslicernext",
  brand: "anycubic",
  // The Anycubic printers Anycubic Slicer Next has presets for, which its servers slice with: a copy for another
  // couldn't be made.
  printers: [
    "anycubic-4maxpro",
    "anycubic-4maxpro2",
    "anycubic-chiron",
    "anycubic-i3megas",
    "anycubic-kobra",
    "anycubic-kobra2",
    "anycubic-kobra2max",
    "anycubic-kobra2neo",
    "anycubic-kobra2plus",
    "anycubic-kobra2pro",
    "anycubic-kobra3",
    "anycubic-kobramax",
    "anycubic-kobraplus",
    "anycubic-kobras1",
    "anycubic-vyper",
  ],
  checks: ["sliced", "project", "nozzle", "overlapping-objects", "wipe-tower", "off-bed"],
};
