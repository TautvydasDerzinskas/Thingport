import type { ThreeMfRules } from "../../services/threeMfCheck/types";

// What Creality Cloud takes as a print profile's 3MF. Its servers slice each profile on upload, and read only Creality
// Print's own projects well: another app's, a Bambu Studio project say, goes up but isn't read (no print time, its
// plates unseen). So the profile is a Creality Print project for one of Creality's printers, made for the one picked
// under Creality Print's own Application, as Creality Print writes it.
export const crealitycloudThreeMfRules: ThreeMfRules = {
  slicer: "crealityprintlink",
  brand: "creality",
  ownTag: "Creality_Print V7.3.0.6149 Release",
  checks: ["sliced", "project", "nozzle"],
};
