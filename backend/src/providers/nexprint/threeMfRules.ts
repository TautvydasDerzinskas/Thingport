import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// What NexPrint takes as a print profile's 3MF: a project for one of Elegoo's printers, ElegooSlicer's layout (Bambu
// Studio's, which ElegooSlicer opens as its own). Another printer's project is made one for the Elegoo printer picked.
// Objects that print into each other are merged first: its slicer, as every Orca and Bambu one, prints each from the bed
// up, so a logo of its own inside a coin clashes with it.
export const nexprintThreeMfRules: ThreeMfRules = {
  slicer: "elegooslicer",
  brand: "elegoo",
  checks: ["sliced", "project", "nozzle", "overlapping-objects"],
};
