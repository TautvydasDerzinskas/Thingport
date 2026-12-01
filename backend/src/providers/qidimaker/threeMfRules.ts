import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// QIDI Maker takes QIDI Studio projects for one of QIDI's printers: another project is made one for the printer picked,
// under QIDI Studio's own tag, which its slicer profile carries.
export const qidimakerThreeMfRules: ThreeMfRules = {
  slicer: "qidistudio",
  brand: "qidi",
  checks: ["sliced", "project", "nozzle"],
};
