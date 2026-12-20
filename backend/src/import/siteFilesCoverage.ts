import type { ProviderId } from "../providers/index.generated";

// How each provider's imports treat a site's other files (import/siteFiles.ts). Keyed by every provider, so a new
// one doesn't build until it says: it offers them, it doesn't yet, or why there's nothing to offer.

export type SiteFilesStance = "offers" | "not-yet" | { none: string };

export const SITE_FILES_COVERAGE: Record<ProviderId, SiteFilesStance> = {
  thingiverse: "offers",
  // The zip sites: what their zips hold beside the design.
  makerworld: "offers",
  cults3d: "offers",
  toymakr3d: "offers",
  pixup3d: "offers",
  fab365: "offers",
  // The sites that list a design's files one by one.
  printables: "offers",
  thangs: "offers",
  makerables: "offers",
  pinshape: "offers",
  myminifactory: "offers",
  cgtrader: "offers",
  grabcad: "offers",
  threedexport: "offers",
  youmagine: "offers",
  redpah: "offers",
  // The print-profile sites: what a profile, or a design's files without one, bring beyond its first file.
  nexprint: "offers",
  crealitycloud: "offers",
  eufymake: "offers",
  snapmaker: "offers",
  voxelshare: "offers",
  qidimaker: "offers",
  // Its files come only by links Grab signs: a Grab that takes the switch signs the extras too (Q11).
  makeronline: "offers",
  meshy: {
    none: "Meshy lists no attachments: another format is a conversion counted against the user's monthly downloads, and texture maps come only with the user's own generations.",
  },
  owlcad: {
    none: "OwlCAD lists no attachments: a library part is one GLB, and a CAD project only a script its own editor reads.",
  },
};

/** The catalogue sites, whose models list one design in many formats: only their documents and pictures are kept
 *  (the kind table's fromCatalogue), never the design again in another format. */
export const SITE_FILES_CATALOGUE: ReadonlySet<string> = new Set<ProviderId>(["cgtrader", "grabcad", "threedexport"]);

/** How a model's site files come back once they're gone (services/siteFilesRestore.ts), for each provider that offers
 *  them: "listed" asks the site for those files alone (SourcedImport.listSiteFiles); "zip" downloads the zip that held
 *  them again, which a site may count against the day's downloads, so it's done for one model at a time; "grab" waits
 *  for Thingport Grab's next visit to the site, which signs their links. */
export const SITE_FILES_RESTORE: Partial<Record<ProviderId, "listed" | "zip" | "grab">> = {
  thingiverse: "listed",
  printables: "listed",
  makerables: "listed",
  pinshape: "listed",
  youmagine: "listed",
  redpah: "listed",
  cgtrader: "listed",
  grabcad: "listed",
  makerworld: "zip",
  cults3d: "zip",
  toymakr3d: "zip",
  pixup3d: "zip",
  fab365: "zip",
  thangs: "zip",
  myminifactory: "zip",
  threedexport: "zip",
  // A profile's other files come with it again, and a model's own with its files.
  nexprint: "zip",
  crealitycloud: "zip",
  eufymake: "zip",
  snapmaker: "zip",
  voxelshare: "zip",
  qidimaker: "zip",
  makeronline: "grab",
};

/** Sites whose print profiles bring other files beside their plate, so a restore asks each of a model's profiles in
 *  turn. The rest repeat the model in each profile (Q5): only its first is asked. */
export const SITE_FILES_FROM_PROFILES: ReadonlySet<string> = new Set<ProviderId>([
  "nexprint",
  "crealitycloud",
  "snapmaker",
]);
