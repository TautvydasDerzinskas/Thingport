import type * as cheerio from "cheerio";
import type { ProviderLicense } from "../../services/licenseCatalog";

// A design's page shows its licence as a badge picture named by the site's code for it
// (`/assets/ccbyncsa-<hash>.svg`), the code its upload form offers it by. The Creative Commons ones carry no version;
// its badges are the 4.0 ones. "commercial" is its Premium Content License, which its store's designs are sold under.
// Older designs, from before the site took the codes it has now, may carry one it no longer offers.
export const YOUMAGINE_LICENSE_CODES: Record<string, string> = {
  ccby: "CC-BY-4.0",
  ccbysa: "CC-BY-SA-4.0",
  ccbync: "CC-BY-NC-4.0",
  ccbyncsa: "CC-BY-NC-SA-4.0",
  ccbynd: "CC-BY-ND-4.0",
  ccbyncnd: "CC-BY-NC-ND-4.0",
  cc0: "CC0-1.0",
  gplv3: "GPL-3.0",
  lgpl: "LGPL-3.0",
  bsd: "BSD-2-Clause",
  commercial: "youmagine-premium",
};

/** A licence by the site's code for it; null for none. One Thingport doesn't know is kept by its code. */
export function youmagineLicense(code: string | null): ProviderLicense | null {
  const raw = (code ?? "").trim().toLowerCase();
  if (!raw) return null;
  const id = YOUMAGINE_LICENSE_CODES[raw] ?? null;
  return id ? { id, raw } : { id: null, raw, label: raw };
}

/** The code a badge's picture is named by: `/assets/<code>-<64-hex digest>.svg`. */
export function youmagineLicenseCode(src: string | undefined): string | null {
  const name = (src ?? "").split(/[?#]/)[0].split("/").pop() ?? "";
  return name.match(/^([a-z0-9]+)-[0-9a-f]{16,}\.svg$/i)?.[1]?.toLowerCase() ?? null;
}

/** The licence badge on a design's page; null for a page without one. */
export function youmagineLicenseIn($: cheerio.CheerioAPI): ProviderLicense | null {
  const badge = $(".y-purchase-card .y-purchase-section img")
    .toArray()
    .map((el) => youmagineLicenseCode($(el).attr("src")))
    .find(Boolean);
  return youmagineLicense(badge ?? null);
}
