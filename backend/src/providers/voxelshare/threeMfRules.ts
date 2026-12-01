import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// VoxelShare takes Flash Studio projects (OrcaSlicer's kind of Bambu project) for one of Flashforge's printers: another
// printer's project is made one for the Flashforge printer picked.
export const voxelshareThreeMfRules: ThreeMfRules = {
  slicer: "orca-flashforge",
  brand: "flashforge",
  checks: ["sliced", "project", "nozzle"],
};
