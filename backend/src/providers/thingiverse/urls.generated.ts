// GENERATED from providers/thingiverse/urls.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
import { hostIsSite } from "../_lib/hosts.generated";
import { LIKES_ID_PREFIX } from "../_lib/lists.generated";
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

export function parseThingiverseThingUrl(url: string): { thingId: string } | null {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const m1 = parsed.pathname.match(/thing:(\d+)/i);
  if (m1) return { thingId: m1[1] };
  const m2 = parsed.pathname.match(/\/things\/(\d+)/i);
  return m2 ? { thingId: m2[1] } : null;
}

export function parseThingiverseLikesUrl(url: string): { username: string } | null {
  const m = parseUrl(url)?.pathname.match(/^\/([^/]+)\/likes\/?$/i);
  return m ? { username: m[1] } : null;
}

/** The username in the URL is cosmetic; only the collection id is needed. */
export function parseThingiverseCollectionUrl(url: string): { collectionId: string } | null {
  const m = parseUrl(url)?.pathname.match(/\/collections\/(\d+)/i);
  return m ? { collectionId: m[1] } : null;
}

export function thingiverseThingUrl(thingId: string): string {
  return `${SITE_ORIGIN}/thing:${thingId}`;
}

/** Under its owner's name where it's known, as the site links it; the name is cosmetic. */
export function thingiverseCollectionUrl(collectionId: string, owner?: string | null): string {
  return `${SITE_ORIGIN}/${owner ? `${encodeURIComponent(owner)}/` : ""}collections/${collectionId}`;
}

export function thingiverseLikesUrl(username: string): string {
  return `${SITE_ORIGIN}/${encodeURIComponent(username)}/likes`;
}

/** Where Thingiverse sends the browser once a user allows Thingport: their own app's Callback URL, which has to be
 *  exactly this. The token comes in the address's fragment, which Grab or the user hands to Thingport. */
export const THINGIVERSE_CALLBACK_URL = `${SITE_ORIGIN}/`;
/** Begins the `state` of every sign-in Thingport starts, so Grab takes a token only from one of those. */
export const THINGIVERSE_STATE_PREFIX = "thingport.";

const TOKEN = /^[\w.~-]{16,512}$/;

/** The page that asks the user to allow their own app (by its Client ID), on its implicit grant. */
export function thingiverseAuthorizeUrl(clientId: string, state: string): string {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: THINGIVERSE_CALLBACK_URL,
    response_type: "token",
    state,
  });
  return `${SITE_ORIGIN}/login/oauth/authorize?${query}`;
}

/** The token, and the sign-in it answers, from the address Thingiverse sent the browser to
 *  (`…/#redirect_uri=…&state=…&access_token=…`), or a token given alone; null for neither. */
export function thingiverseSignInFrom(text: string): { token: string; state: string | null } | null {
  const value = text.trim();
  if (!value.includes("access_token=")) return TOKEN.test(value) ? { token: value, state: null } : null;
  const hash = value.indexOf("#");
  const address = hash >= 0 ? value.slice(0, hash) : value;
  const query = address.indexOf("?");
  // The fragment, where Thingiverse puts it, then the query; text that's neither is read whole.
  const parts = hash < 0 && query < 0 ? [value] : [];
  if (hash >= 0) parts.push(value.slice(hash + 1));
  if (query >= 0) parts.push(address.slice(query + 1));
  const params = parts.map((part) => new URLSearchParams(part)).find((found) => found.has("access_token"));
  const token = params?.get("access_token") ?? "";
  return params && TOKEN.test(token) ? { token, state: params.get("state") } : null;
}

export const urls: ProviderUrls = {
  isHost,
  parseModel(url): ModelLink | null {
    const thing = parseThingiverseThingUrl(url);
    return thing && { externalId: thing.thingId, requestedProfileId: null };
  },
  parseList(url): ListLink | null {
    const collection = parseThingiverseCollectionUrl(url);
    if (collection) {
      const id = collection.collectionId;
      return { kind: "collection", externalId: id, url: thingiverseCollectionUrl(id) };
    }
    const likes = parseThingiverseLikesUrl(url);
    if (!likes) return null;
    // Thingiverse usernames aren't case-sensitive, so one user's Likes sync once however they're typed.
    return {
      kind: "likes",
      externalId: `${LIKES_ID_PREFIX}${likes.username.toLowerCase()}`,
      url: thingiverseLikesUrl(likes.username),
      likesOf: likes.username,
    };
  },
  modelUrl: thingiverseThingUrl,
};
