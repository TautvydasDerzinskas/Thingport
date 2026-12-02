import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// Snapmaker Space takes Snapmaker Orca projects for the Snapmaker U1 only, its upload page refusing a 3MF for any other
// printer: another project is made one for the U1. Its review slices each one, and turns down what Snapmaker Orca
// finds clashing, as MakerWorld's check does: objects printing into each other, a wipe tower on an object.
export const snapmakerThreeMfRules: ThreeMfRules = {
  slicer: "snapmaker-orca",
  brand: "snapmaker",
  printers: ["snapmaker-u1"],
  checks: ["sliced", "project", "nozzle", "overlapping-objects", "wipe-tower", "off-bed"],
};
