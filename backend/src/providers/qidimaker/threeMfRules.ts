import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// QIDI Maker takes QIDI Studio projects for one of QIDI's printers: another project is made one for the printer picked,
// under QIDI Studio's own tag, which its slicer profile carries.
// Objects that print into each other are merged first: its slicer, as every Orca and Bambu one, prints each from the bed
// up, so a logo of its own inside a coin clashes with it.
export const qidimakerThreeMfRules: ThreeMfRules = {
  slicer: "qidistudio",
  brand: "qidi",
  checks: ["sliced", "project", "nozzle", "overlapping-objects"],
};
