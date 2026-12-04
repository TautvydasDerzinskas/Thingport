// GENERATED from providers/youmagine/urls.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
import { hostIsSite } from "../_lib/hosts.generated";
import type { ListLink, ModelLink, ProviderUrls } from "../_lib/types.generated";
import manifest from "./manifest.generated";

const SITE_ORIGIN = manifest.site;

function isHost(hostname: string): boolean {
  return hostIsSite(hostname, manifest.hosts[0]);
}

function parseUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return isHost(parsed.hostname) ? parsed : null;
  } catch {
    return null;
  }
}

// A design's page is `/designs/<slug>`: a UUID for the newer ones, its name in words for older ones. Every other link
// names it by that slug too (`/builds/new?slug=…`), and the site resolves it by nothing else, so the slug is what
// Thingport keeps. Its pages beside the designs share the prefix.
const MODEL_PATH = /^\/designs\/([a-z0-9][a-z0-9-]{0,199})\/?$/i;
const NOT_DESIGNS = new Set(["new", "creations", "other", "search"]);
const WISHLIST_PATH = /^\/wishlists\/?$/;

export function parseYoumagineModelUrl(url: string): { slug: string } | null {
  const slug = parseUrl(url)?.pathname.match(MODEL_PATH)?.[1]?.toLowerCase();
  return slug && !NOT_DESIGNS.has(slug) ? { slug } : null;
}

export function youmagineModelUrl(slug: string): string {
  return `${SITE_ORIGIN}/designs/${slug}`;
}

/** The page of the designs on the user's wishlist, their own to see. */
export function isYoumagineWishlistUrl(url: string): boolean {
  return WISHLIST_PATH.test(parseUrl(url)?.pathname ?? "");
}

export const YOUMAGINE_WISHLIST_URL = `${SITE_ORIGIN}/wishlists`;
/** What a sync keeps the wishlist by; the page names no user, so there's one per Thingport user. */
export const YOUMAGINE_WISHLIST_KEY = "wishlist";

export const urls: ProviderUrls = {
  isHost,
  parseModel(url): ModelLink | null {
    const model = parseYoumagineModelUrl(url);
    return model && { externalId: model.slug, requestedProfileId: null };
  },
  parseList(url): ListLink | null {
    return isYoumagineWishlistUrl(url)
      ? { kind: "bookmarks", externalId: YOUMAGINE_WISHLIST_KEY, url: YOUMAGINE_WISHLIST_URL }
      : null;
  },
  modelUrl: (slug) => youmagineModelUrl(slug),
};
