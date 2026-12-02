import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// eufyMake takes a print file only as eufyMake Studio's own project (PrusaSlicer's layout), for its AnkerMake printers:
// the project is checked as OrcaSlicer's for the printer, which has their beds, and the copy made from that.
export const eufymakeThreeMfRules: ThreeMfRules = {
  slicer: "eufystudio3d",
  checkAs: "orcaslicer",
  brand: "ankermake",
  printers: ["ankermake-m5", "ankermake-m5c"],
  nozzles: ["0.2", "0.4", "0.6", "0.8"],
  checks: ["sliced", "project", "overlapping-objects", "off-bed"],
};
