import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// Snapmaker Space takes Snapmaker Orca projects for the Snapmaker U1 only, its upload page refusing a 3MF for any other
// printer: another project is made one for the U1.
export const snapmakerThreeMfRules: ThreeMfRules = {
  slicer: "snapmaker-orca",
  brand: "snapmaker",
  printers: ["snapmaker-u1"],
  checks: ["sliced", "project", "nozzle"],
};
