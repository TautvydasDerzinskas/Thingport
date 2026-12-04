// GENERATED from providers/redpah/urls.ts by scripts/sync-providers.mjs. Don't edit it here:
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

// A model's page is `/product/<id>/<slug>`, the slug optional: the site reads the model by its number alone.
const MODEL_PATH = /^\/product\/(\d{1,12})(?:\/[^/]*)?\/?$/;
const LIKES_PATH = /^\/account\/favorites\/?$/;

export function parseRedpahModelUrl(url: string): { productId: string } | null {
  const id = parseUrl(url)?.pathname.match(MODEL_PATH)?.[1];
  return id ? { productId: String(Number(id)) } : null;
}

export function redpahModelUrl(productId: string, slug?: string | null): string {
  return `${SITE_ORIGIN}/product/${productId}${slug ? `/${encodeURIComponent(slug)}` : ""}`;
}

/** A designer's page, `/profile/<id>/<slug>`. */
export function redpahProfileUrl(userId: string, slug?: string | null): string {
  return `${SITE_ORIGIN}/profile/${userId}${slug ? `/${encodeURIComponent(slug)}` : ""}`;
}

/** The signed-in user's liked models, which the site calls Likes; the page names no user. */
export function isRedpahLikesUrl(url: string): boolean {
  return LIKES_PATH.test(parseUrl(url)?.pathname ?? "");
}

export const REDPAH_LIKES_URL = `${SITE_ORIGIN}/account/favorites`;
/** The id a sync keeps for the user's likes; the page names no user, so there's one per Thingport user. */
export const REDPAH_LIKES_KEY = "likes";

export const urls: ProviderUrls = {
  isHost,
  parseModel(url): ModelLink | null {
    const model = parseRedpahModelUrl(url);
    return model && { externalId: model.productId, requestedProfileId: null };
  },
  parseList(url): ListLink | null {
    return isRedpahLikesUrl(url) ? { kind: "likes", externalId: REDPAH_LIKES_KEY, url: REDPAH_LIKES_URL } : null;
  },
  modelUrl: (productId) => redpahModelUrl(productId),
};
