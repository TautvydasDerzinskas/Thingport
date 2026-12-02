import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// VoxelShare takes Flash Studio projects (OrcaSlicer's kind of Bambu project) for one of Flashforge's printers: another
// printer's project is made one for the Flashforge printer picked.
// Objects that print into each other are merged first: its slicer, as every Orca and Bambu one, prints each from the bed
// up, so a logo of its own inside a coin clashes with it.
export const voxelshareThreeMfRules: ThreeMfRules = {
  slicer: "orca-flashforge",
  brand: "flashforge",
  checks: ["sliced", "project", "nozzle", "overlapping-objects"],
};
