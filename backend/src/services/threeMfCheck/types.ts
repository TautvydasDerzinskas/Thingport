// What a site needs of a 3MF before it takes it as a print profile, and what Thingport changes in the copy it uploads
// for it. A provider names what its site needs (ProviderBackend.publishThreeMf); check.ts finds what a file lacks.

/** The checks there are, each finding one or more problems. `sliced` and `project` run whatever a site lists, as the
 *  others read the file as its slicer's project. */
export type ThreeMfCheckId = "sliced" | "project" | "nozzle" | "overlapping-objects" | "wipe-tower" | "off-bed";

export type ThreeMfRules = {
  /** The slicer the site opens uploads in (an adapter/slicers/ profile id). One reading Bambu Studio's layout
   *  (`reads: "bambu"`) gets the checked project as its copy. For one reading PrusaSlicer's (eufyMake Studio), the
   *  check reads the project as `checkAs`'s, and the copy is then written as the slicer's own, a plate at a time, with
   *  every setting of its presets (prusaCopy.ts): Thingport has those for eufyMake Studio alone. */
  slicer: string;
  /** For a slicer reading PrusaSlicer's layout: a slicer reading Bambu Studio's that has the brand's printers, whose
   *  project for the printer the checks read. */
  checkAs?: string;
  /** The printer catalogue's brand whose printers its print profiles are for. */
  brand: string;
  /** Of the brand's printers, the only ones it takes print profiles for, by catalogue id (Snapmaker Space takes the
   *  U1's alone); every one of them where absent. A file for another waits for one of these to be picked. */
  printers?: readonly string[];
  /** The nozzles it takes print profiles for, in mm as the catalogue names them (eufyMake Studio has presets for 0.2,
   *  0.4, 0.6 and 0.8 mm, not the 0.25 the catalogue gives AnkerMake's printers); every one where absent. */
  nozzles?: readonly string[];
  /** For a slicer that asks for a printer when it opens another app's project (Creality Print), the Application its
   *  own projects carry: the copy is then made for the printer picked, under this tag, as the site reads only its
   *  slicer's own projects well. Opening a file in that slicer is left as it is. */
  ownTag?: string;
  checks: readonly ThreeMfCheckId[];
};

export type ThreeMfProblem =
  /** Not a 3MF Thingport can read: not a zip, or no model in it. */
  | "unreadable"
  /** It carries G-code: a print, not a project. */
  | "sliced"
  /** A plain 3MF or a Cura project, with no slicer settings to publish. */
  | "not-a-project"
  /** Another slicer's project (PrusaSlicer's). */
  | "other-slicer"
  /** The slicer's own layout written by another app (OrcaSlicer), whose settings the slicer doesn't load. */
  | "other-app"
  /** Made for a printer the site takes no profiles for (not of the brand, or not one it names), or one the catalogue
   *  doesn't know. */
  | "other-printer"
  /** On the user's own printer preset, not the slicer's for that printer. */
  | "custom-printer"
  /** Doesn't name its nozzle (`printer_variant`, `nozzle_diameter`), which the site reads its printer by and the
   *  slicer's command line needs to run at all. */
  | "no-nozzle"
  /** Objects whose solids overlap, which the slicer prints into each other. */
  | "overlapping-objects"
  /** Several filaments, for a printer that prints one. */
  | "several-filaments"
  /** Several plates, for a slicer with one bed. */
  | "several-plates"
  /** Several filaments and no wipe tower position: the slicer's default is past the back of most beds. */
  | "no-tower-position"
  /** The wipe tower would print into an object or past the bed's edge. */
  | "tower-in-the-way"
  /** Objects past the bed's edge or height, or on an area of it nothing may print on. */
  | "off-bed"
  /** A material or finish the site's slicer has no print preset of on the printer (ASA, plain nylon, a matte PLA on a
   *  nozzle without one). */
  | "no-material-preset"
  /** Settings for some heights of an object (layer ranges), which the site's slicer's layout doesn't keep. */
  | "height-ranges";

export type ThreeMfFix =
  /** The project written as the slicer's, for the printer. */
  | "convert"
  /** The slicer named as the app that wrote it, and its settings by the slicer's names. */
  | "retag"
  /** The slicer's presets for the printer named, with the designer's changes kept on them. */
  | "retarget"
  /** The printer's nozzle named. */
  | "set-nozzle"
  /** One object, with a part for each, as the slicer keeps a multi-colour model. */
  | "merge-objects"
  /** The tower moved where it keeps clear of the plate's objects. */
  | "place-tower"
  /** Every part printed in the filament most of the model is in: its colours are lost. */
  | "one-filament"
  /** Each plate sent as a project of its own. */
  | "split-plates"
  /** The nearest print and filament presets the printer has in place of the material's own (ABS's for an ASA, else its
   *  everyday ones): its settings are lost. */
  | "nearest-preset"
  /** The layer ranges' settings left out: the objects print with their own at every height. */
  | "drop-height-ranges";

export type ThreeMfIssue = {
  check: ThreeMfCheckId;
  problem: ThreeMfProblem;
  /** 1-based, as the slicer numbers plates; null for the whole file. */
  plate: number | null;
  /** The objects it's about, by name. */
  objects?: string[];
  /** What the copy changes; null where Thingport can't, and the designer has to in the slicer. */
  fix: ThreeMfFix | null;
};

/** One of the catalogue's printers, with a nozzle it has ("0.4"). */
export type ThreeMfPrinter = { id: string; nozzle: string };

export type ThreeMfCheckResult = {
  /** The printer the copy is for, null while one has to be picked. */
  printer: ThreeMfPrinter | null;
  /** The file isn't for one of the brand's printers: the rest is checked once one is picked. */
  needsPrinter: boolean;
  issues: ThreeMfIssue[];
  /** For a slicer reading PrusaSlicer's layout, which has one bed: the plates with something on them, by number, each
   *  sent as a copy of its own (ThreeMfCheckOptions.plate). */
  plates?: number[];
};

export type ThreeMfCheckOptions = {
  /** The printer to publish it for; absent, the file's own where it's one of the brand's. */
  printer?: ThreeMfPrinter | null;
  /** For a slicer reading PrusaSlicer's layout: the plate the copy is of, by number; the first with something on it
   *  where absent. */
  plate?: number;
};
