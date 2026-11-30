import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// What NexPrint takes as a print profile's 3MF: a project for one of Elegoo's printers, ElegooSlicer's layout (Bambu
// Studio's, which ElegooSlicer opens as its own). Another printer's project is made one for the Elegoo printer picked.
export const nexprintThreeMfRules: ThreeMfRules = {
  slicer: "elegooslicer",
  brand: "elegoo",
  checks: ["sliced", "project", "nozzle"],
};
