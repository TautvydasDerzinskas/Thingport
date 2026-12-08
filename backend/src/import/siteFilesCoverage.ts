import type { ProviderId } from "../providers/index.generated";

// How each provider's imports treat a site's other files (import/siteFiles.ts). Keyed by every provider, so a new
// one doesn't build until it says: it offers them, it doesn't yet, or why there's nothing to offer.

export type SiteFilesStance = "offers" | "not-yet" | { none: string };

export const SITE_FILES_COVERAGE: Record<ProviderId, SiteFilesStance> = {
  thingiverse: "offers",
  // The zip sites: what their zips hold beside the design.
  makerworld: "not-yet",
  cults3d: "not-yet",
  toymakr3d: "not-yet",
  pixup3d: "not-yet",
  fab365: "not-yet",
  // The sites that list a design's files one by one.
  printables: "not-yet",
  thangs: "not-yet",
  makerables: "not-yet",
  pinshape: "not-yet",
  myminifactory: "not-yet",
  cgtrader: "not-yet",
  grabcad: "not-yet",
  threedexport: "not-yet",
  youmagine: "not-yet",
  redpah: "not-yet",
  // The print-profile sites: what a profile, or a design's zip without one, brings beyond its first file.
  nexprint: "not-yet",
  crealitycloud: "not-yet",
  eufymake: "not-yet",
  snapmaker: "not-yet",
  voxelshare: "not-yet",
  qidimaker: "not-yet",
  makeronline: "not-yet",
  meshy: {
    none: "Meshy lists no attachments: another format is a conversion counted against the user's monthly downloads, and texture maps come only with the user's own generations.",
  },
  owlcad: {
    none: "OwlCAD lists no attachments: a library part is one GLB, and a CAD project only a script its own editor reads.",
  },
};
