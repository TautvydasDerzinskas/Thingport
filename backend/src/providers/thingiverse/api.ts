import { browserCredentialRequest, assertCredentialDestination } from "../credentialRequest";
import { IMPORT_TIMEOUT_SECONDS } from "../../config";
import type { ImportedAuthorInfo, ImportedPageMetadata } from "../../services/importResolvers";
import { cleanThingiverseMarkdown } from "./markdown";
import { thingiverseLicenseFrom } from "./license";
import type { ProviderCollectionCard } from "../../services/providerCollectionCard";
import {
  isCloudflareChallenge,
  looksLikeCloudflareBlock,
  fetchViaFlaresolverr,
  extractJsonFromBrowserBody,
} from "../../services/flaresolverr";
import { asCount, asRecord, asText, recordsOf, webImage, type TrendingModel } from "../../services/trendingModel";
import {
  parseThingiverseCollectionUrl,
  parseThingiverseLikesUrl,
  parseThingiverseThingUrl,
  thingiverseCollectionUrl,
  thingiverseThingUrl,
  urls,
} from "./urls.generated";
import manifest from "./manifest.generated";
export { parseThingiverseCollectionUrl, parseThingiverseLikesUrl, parseThingiverseThingUrl };

// The official API needs an App Token (not a session cookie). It's still behind Cloudflare
// and returns a sticky 429 challenge after a few rapid requests, hence ThingiverseRateLimitError.
// A configured, enabled solver can retry challenged API reads with the token.
const THINGIVERSE_API_BASE = manifest.endpoints.api;
const API_TIMEOUT_MS = IMPORT_TIMEOUT_SECONDS * 1000;
const THINGIVERSE_PROVIDER = manifest.id;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export class ThingiverseAuthError extends Error {
  constructor() {
    super(
      "The Thingiverse App Token configured for this instance was rejected. Ask an admin to " +
        "update it in Administration > Providers (a new one can be generated at thingiverse.com/apps/create).",
    );
    this.name = "ThingiverseAuthError";
  }
}

/** Thingiverse shows a Thing marked NSFW only to a signed-in account with NSFW content turned on. `signedOut`: it was
 *  read as nobody, as the App Token is; `hidden`: the account it was read as has NSFW content turned off. Neither says
 *  anything of whether the token is good. */
export class ThingiverseNsfwError extends Error {
  constructor(readonly reason: "signedOut" | "hidden") {
    super(
      reason === "hidden"
        ? "This Thing is marked NSFW on Thingiverse, and your Thingiverse account has NSFW content turned off. Turn " +
            "it on in your account's settings on thingiverse.com, then import it again."
        : "This Thing is marked NSFW on Thingiverse, which shows it only to a signed-in account with NSFW content " +
            "turned on. Open it on thingiverse.com while signed in, and import it there with Thingport Grab.",
    );
    this.name = "ThingiverseNsfwError";
  }
}

/** The refusal of an NSFW Thing, which Thingiverse answers with 403 and an `error` (or a solver hands back with 200). */
function nsfwRefusal(data: unknown): ThingiverseNsfwError | null {
  const error = isRecord(data) && typeof data.error === "string" ? data.error : "";
  if (!/marked as NSFW/i.test(error)) return null;
  return new ThingiverseNsfwError(/not logged in/i.test(error) ? "signedOut" : "hidden");
}

/** Cloudflare's challenge is distinct from a rejected token; retry after waiting. */
export class ThingiverseRateLimitError extends Error {
  constructor() {
    super(
      "Thingiverse blocked this request with a rate-limit challenge (Cloudflare). This usually " +
        "clears after a while -- wait, then try again.",
    );
    this.name = "ThingiverseRateLimitError";
  }
}

async function rawApiFetch(url: string): Promise<Response> {
  return browserCredentialRequest("thingiverse-api", url, {
    headers: { Accept: "application/json" },
    timeoutMs: API_TIMEOUT_MS,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

async function fetchThingiverseApiJson(path: string, accessToken: string): Promise<unknown> {
  const { ok, data } = await fetchThingiverseApi(path, accessToken);
  return ok ? data : null;
}

async function fetchThingiverseApi(
  path: string,
  accessToken: string,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const url = `${THINGIVERSE_API_BASE}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(accessToken)}`;
  assertCredentialDestination("thingiverse-api", url);

  // Try the guarded direct transport first, including when a page proxy cache is warm.
  const res = await rawApiFetch(url);

  const challenged = res.status === 429 || isCloudflareChallenge(res.headers);
  let data: unknown = null;
  if (!challenged) {
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  // Cloudflare can send an HTML 403 without cf-mitigated. Its server header alone
  // is not enough: ordinary JSON API denials carry that header too.
  if (challenged || (res.status === 403 && data === null && looksLikeCloudflareBlock(res.headers))) {
    await res.body?.cancel().catch(() => undefined);
    const solved = await fetchViaFlaresolverr(url);
    if (!solved || solved.status === 429) throw new ThingiverseRateLimitError();
    data = extractJsonFromBrowserBody(solved.body);
    const nsfw = nsfwRefusal(data);
    if (nsfw) throw nsfw;
    if (solved.status === 401 || (solved.status === 403 && data !== null)) throw new ThingiverseAuthError();
    // Missing resources and upstream outages can be HTML too; only an otherwise
    // successful solve or another 403 without API JSON still looks like a challenge.
    if (data === null && (solved.status === 403 || (solved.status >= 200 && solved.status < 300))) {
      throw new ThingiverseRateLimitError();
    }
    return { ok: solved.status >= 200 && solved.status < 300, status: solved.status, data };
  }
  const nsfw = nsfwRefusal(data);
  if (nsfw) throw nsfw;
  // An HTML denial says nothing about whether the App Token is valid.
  if (res.status === 403 && data === null) throw new ThingiverseRateLimitError();
  if (res.status === 401 || (res.status === 403 && data !== null)) throw new ThingiverseAuthError();
  return { ok: res.ok, status: res.status, data };
}

/** A Thing as the API gives it, and nothing else of it: null for one it doesn't have; any other refusal is thrown. */
export async function fetchThingiverseThing(
  thingId: string,
  accessToken: string,
): Promise<Record<string, unknown> | null> {
  const { ok, status, data } = await fetchThingiverseApi(`/things/${encodeURIComponent(thingId)}`, accessToken);
  if (status === 404) return null;
  if (!ok || !isRecord(data)) throw new Error(`Thingiverse answered HTTP ${status}`);
  return data;
}

/** Checks /users/me. A rate-limit counts as invalid, since the token can't be confirmed. */
export async function verifyThingiverseAccessToken(accessToken: string): Promise<boolean> {
  try {
    const data = await fetchThingiverseApiJson("/users/me", accessToken);
    return isRecord(data);
  } catch {
    return false;
  }
}

/** Who a token signs in as: their username. Throws ThingiverseAuthError for one it turns down, and the rate-limit
 *  error or a plain one where it can't tell. */
export async function fetchThingiverseMe(accessToken: string): Promise<{ username: string }> {
  const { ok, status, data } = await fetchThingiverseApi("/users/me", accessToken);
  const username = ok && isRecord(data) ? asText(data.name) : null;
  if (!username) throw new Error(`Thingiverse answered HTTP ${status}`);
  return { username };
}

/** Like verifyThingiverseAccessToken, but tells a rejected token from Cloudflare's block and an unreachable API. */
export async function checkThingiverseAccessToken(
  accessToken: string,
): Promise<"ok" | "rejected" | "blocked" | "unreachable"> {
  try {
    const { ok, data } = await fetchThingiverseApi("/users/me", accessToken);
    return ok && isRecord(data) ? "ok" : "unreachable";
  } catch (err) {
    if (err instanceof ThingiverseAuthError) return "rejected";
    if (err instanceof ThingiverseRateLimitError) return "blocked";
    return "unreachable";
  }
}

export type ThingiversePlateFile = { name: string; url: string; size?: number };
export type ThingiverseGalleryImage = { name: string; url: string };

export type ThingiverseThingResolution = {
  meta: Partial<ImportedPageMetadata>;
  /** Every file in `zip_data.files`, including non-model files (callers filter). Public CDN URLs. */
  plateFiles: ThingiversePlateFile[];
  /** From `zip_data.images`. */
  galleryImages: ThingiverseGalleryImage[];
};

/** A picture or file's link as it's kept: any for the API's own answer, only Thingiverse's CDN for a Thing a client
 *  hands over (`cdnOnly`), so nothing it says sends the server anywhere else. */
type AssetUrl = (value: unknown) => string | null;

const CDN_PREFIX = `${manifest.endpoints.files}/`;

function assetUrls(cdnOnly: boolean): AssetUrl {
  return (value) => {
    const url = typeof value === "string" ? value.trim() : "";
    return url && (!cdnOnly || url.startsWith(CDN_PREFIX)) ? url : null;
  };
}

function extractCreatorAuthor(
  creator: Record<string, unknown>,
  asset: AssetUrl,
): {
  creator: string | null;
  author: ImportedAuthorInfo | null;
} {
  const name = typeof creator.name === "string" && creator.name.trim() ? creator.name.trim() : null;
  const externalId = creator.id != null ? String(creator.id) : null;
  if (!externalId) return { creator: name, author: null };
  const publicUrl =
    typeof creator.public_url === "string" && creator.public_url.trim() ? creator.public_url.trim() : null;
  const author: ImportedAuthorInfo = {
    provider: THINGIVERSE_PROVIDER,
    externalId,
    name,
    handle: name,
    bio: null,
    bioTranslated: null,
    links: publicUrl ? [publicUrl] : [],
    avatarUrl: asset(creator.thumbnail),
    backgroundUrl: asset(creator.cover),
  };
  return { creator: name, author };
}

/** The Thing's description, with its separate instructions section (when it has one) appended. */
function thingiverseDescription(detail: Record<string, unknown>): string | null {
  const description = typeof detail.description === "string" ? cleanThingiverseMarkdown(detail.description) : null;
  const instructions = typeof detail.instructions === "string" ? cleanThingiverseMarkdown(detail.instructions) : null;
  if (!instructions) return description;
  return [description, `## Instructions\n\n${instructions}`].filter(Boolean).join("\n\n");
}

/** Null for a Thing that doesn't exist or isn't accessible; throws ThingiverseAuthError for a rejected token and
 *  ThingiverseNsfwError for an NSFW Thing the token's account doesn't see. */
export async function resolveThingiverseThing(
  thingId: string,
  accessToken: string,
): Promise<ThingiverseThingResolution | null> {
  const detail = await fetchThingiverseApiJson(`/things/${thingId}`, accessToken);
  return isRecord(detail) ? thingiverseThingFrom(thingId, detail, accessToken, assetUrls(false)) : null;
}

/** The Thing as Thingport Grab read it from thingiverse.com's own API in the user's tab, for one the official API
 *  won't show (an NSFW one): the same answer as the official API's. Null for one that isn't the Thing `thingId` names.
 *  Its categories are still asked of the official API, which gives them for any Thing. */
export async function resolveThingiverseThingFromPage(
  thingId: string,
  detail: unknown,
  accessToken: string,
): Promise<ThingiverseThingResolution | null> {
  if (!isRecord(detail) || String(detail.id) !== thingId) return null;
  const resolved = await thingiverseThingFrom(thingId, detail, accessToken, assetUrls(true));
  // Client-supplied, so its author may create their record but never rewrites one, as MakerWorld's from Grab.
  if (resolved.meta.author) resolved.meta.author = { ...resolved.meta.author, unverified: true };
  return resolved;
}

async function thingiverseThingFrom(
  thingId: string,
  detail: Record<string, unknown>,
  accessToken: string,
  asset: AssetUrl,
): Promise<ThingiverseThingResolution> {
  const meta: Partial<ImportedPageMetadata> = {};
  if (typeof detail.name === "string" && detail.name.trim()) meta.title = detail.name.trim();
  const description = thingiverseDescription(detail);
  if (description) meta.description = description;
  if (Array.isArray(detail.tags)) {
    const tags = detail.tags
      .map((t) => (isRecord(t) && typeof t.name === "string" ? t.name.trim() : null))
      .filter((t): t is string => Boolean(t));
    if (tags.length) meta.tags = tags;
  }
  const defaultImage = isRecord(detail.default_image) ? detail.default_image : null;
  const previewImageUrl = asset(defaultImage?.url) ?? asset(detail.thumbnail);
  if (previewImageUrl) meta.previewImageUrl = previewImageUrl;

  if (isRecord(detail.creator)) {
    const { creator, author } = extractCreatorAuthor(detail.creator, asset);
    if (creator) meta.creator = creator;
    if (author) meta.author = author;
  }
  const license = thingiverseLicenseFrom(detail);
  if (license !== undefined) meta.license = license;

  // Best-effort: categories aren't inlined on the Thing resource.
  const categoriesUrl = typeof detail.categories_url === "string" ? detail.categories_url : null;
  if (categoriesUrl) {
    try {
      const categories = await fetchThingiverseApiJson(`/things/${thingId}/categories`, accessToken);
      if (Array.isArray(categories)) {
        const ids = categories
          .map((c) => (isRecord(c) && typeof c.id === "number" ? c.id : null))
          .filter((id): id is number => id !== null);
        if (ids.length) {
          meta.siteCategoryIds = ids;
          meta.categorySite = THINGIVERSE_PROVIDER;
        }
      }
    } catch {}
  }

  const zipData = isRecord(detail.zip_data) ? detail.zip_data : null;
  const namedLinks = (list: unknown): { name: string; url: string; size?: number }[] =>
    (Array.isArray(list) ? list : []).flatMap((f) => {
      const url = isRecord(f) && typeof f.name === "string" ? asset(f.url) : null;
      if (!url) return [];
      // The size it lists, when it does, so a file over the limit on a site's files is never asked for.
      const size = isRecord(f) && typeof f.size === "number" && Number.isFinite(f.size) ? f.size : undefined;
      return [{ name: (f as { name: string }).name, url, ...(size === undefined ? {} : { size }) }];
    });
  const plateFiles: ThingiversePlateFile[] = namedLinks(zipData?.files);
  const galleryImages: ThingiverseGalleryImage[] = namedLinks(zipData?.images);

  return { meta, plateFiles, galleryImages };
}

export type ThingiverseThingSummary = { thingId: string; title: string; cover: string | null };

const LISTING_PAGE_SIZE = 30;
const LISTING_MAX_ENTRIES = 300;

/** Pages through any endpoint returning a JSON array of Thing summaries. maxItems is a safety cap,
 * not a UX limit. */
async function paginateThingiverseThings(
  pathForPage: (page: number) => string,
  accessToken: string,
  maxItems: number,
): Promise<{ entries: ThingiverseThingSummary[]; truncated: boolean }> {
  const entries: ThingiverseThingSummary[] = [];
  let page = 1;
  for (;;) {
    const data = await fetchThingiverseApiJson(pathForPage(page), accessToken);
    if (!Array.isArray(data) || !data.length) break;
    for (const item of data) {
      if (!isRecord(item) || item.id == null) continue;
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : `Thing ${item.id}`;
      const cover =
        (typeof item.thumbnail === "string" && item.thumbnail.trim() && item.thumbnail) ||
        (typeof item.preview_image === "string" && item.preview_image.trim() && item.preview_image) ||
        null;
      entries.push({ thingId: String(item.id), title: name, cover });
      if (entries.length >= maxItems) break;
    }
    if (data.length < LISTING_PAGE_SIZE || entries.length >= maxItems) break;
    page += 1;
  }
  return { entries, truncated: entries.length >= maxItems };
}

export async function fetchThingiverseUserLikes(
  username: string,
  accessToken: string,
  maxItems: number = LISTING_MAX_ENTRIES,
): Promise<{ entries: ThingiverseThingSummary[]; truncated: boolean }> {
  return paginateThingiverseThings(
    (page) => `/users/${encodeURIComponent(username)}/likes?page=${page}&per_page=${LISTING_PAGE_SIZE}`,
    accessToken,
    maxItems,
  );
}

export async function fetchThingiverseCollectionThings(
  collectionId: string,
  accessToken: string,
  maxItems: number = LISTING_MAX_ENTRIES,
): Promise<{ entries: ThingiverseThingSummary[]; truncated: boolean }> {
  return paginateThingiverseThings(
    (page) => `/collections/${encodeURIComponent(collectionId)}/things?page=${page}&per_page=${LISTING_PAGE_SIZE}`,
    accessToken,
    maxItems,
  );
}

export async function fetchThingiverseCollectionTitle(
  collectionId: string,
  accessToken: string,
): Promise<string | null> {
  const data = await fetchThingiverseApiJson(`/collections/${encodeURIComponent(collectionId)}`, accessToken);
  return isRecord(data) && typeof data.name === "string" && data.name.trim() ? data.name.trim() : null;
}

/** For a sync: null when Thingiverse answers 404 for the collection. Throws on any other failure,
 * so an outage is never taken for a deleted collection. */
export async function checkThingiverseCollection(
  collectionId: string,
  accessToken: string,
): Promise<{ title: string | null } | null> {
  const { ok, status, data } = await fetchThingiverseApi(
    `/collections/${encodeURIComponent(collectionId)}`,
    accessToken,
  );
  if (status === 404) return null;
  if (!ok || !isRecord(data)) throw new Error(`Couldn't read the Thingiverse collection (HTTP ${status})`);
  return { title: typeof data.name === "string" && data.name.trim() ? data.name.trim() : null };
}

/** For a Likes sync: null when Thingiverse answers 404 for the user. Throws on any other failure,
 * so an outage is never taken for a deleted account. */
export async function checkThingiverseUser(username: string, accessToken: string): Promise<boolean> {
  return (await fetchThingiverseUser(username, accessToken)) !== null;
}

/** A user's profile as the API gives it; null when there's no such user. */
export async function fetchThingiverseUser(
  username: string,
  accessToken: string,
): Promise<Record<string, unknown> | null> {
  const { ok, status, data } = await fetchThingiverseApi(`/users/${encodeURIComponent(username)}`, accessToken);
  if (status === 404) return null;
  if (!ok || !isRecord(data)) throw new Error(`Couldn't read the Thingiverse user (HTTP ${status})`);
  return data;
}

const LIKES_SAMPLE = 3;

/** How many models a user likes, and a few of them, for showing their likes as a collection. Null
 *  when there's no such user. */
export async function fetchThingiverseLikesSummary(
  username: string,
  accessToken: string,
): Promise<{ username: string; count: number; thumbnails: string[] } | null> {
  const user = await fetchThingiverseUser(username, accessToken);
  if (!user) return null;
  const name = typeof user.name === "string" && user.name ? user.name : username;
  const count = Number(user.like_count) || 0;
  const { entries } = count ? await fetchThingiverseUserLikes(name, accessToken, LIKES_SAMPLE) : { entries: [] };
  return { username: name, count, thumbnails: entries.flatMap((entry) => (entry.cover ? [entry.cover] : [])) };
}

/** A profile link or a username. Null when Thingiverse knows no such user. */
export async function resolveThingiverseUser(input: string, accessToken: string): Promise<{ username: string } | null> {
  let value = input.trim();
  try {
    const url = new URL(value);
    if (!urls.isHost(url.hostname)) return null;
    value = url.pathname.split("/").find(Boolean) ?? "";
  } catch {
    // Not a link.
  }
  value = value.replace(/^@/, "");
  if (!value || !/^[\w.-]+$/.test(value)) return null;
  const user = await fetchThingiverseUser(value, accessToken);
  if (!user) return null;
  return { username: typeof user.name === "string" && user.name.trim() ? user.name.trim() : value };
}

function thingiverseCollectionCard(value: unknown): ProviderCollectionCard | null {
  if (!isRecord(value) || value.id == null) return null;
  const id = String(value.id);
  const owner = isRecord(value.creator) && typeof value.creator.name === "string" ? value.creator.name : null;
  // A collection carries up to four model images as thumbnail, thumbnail_1, ...
  const thumbnails = ["thumbnail", "thumbnail_1", "thumbnail_2", "thumbnail_3"].flatMap((key) => {
    const url = value[key];
    return typeof url === "string" && /^https?:\/\//.test(url) ? [url] : [];
  });
  return {
    id,
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : `Collection ${id}`,
    url: thingiverseCollectionUrl(id, owner),
    modelCount: typeof value.count === "number" ? value.count : Number(value.count) || 0,
    thumbnails: [...new Set(thumbnails)],
    private: value.is_private === true || value.is_private === 1,
    owner,
  };
}

export async function listThingiverseUserCollections(
  username: string,
  accessToken: string,
): Promise<ProviderCollectionCard[]> {
  const { ok, status, data } = await fetchThingiverseApi(
    `/users/${encodeURIComponent(username)}/collections`,
    accessToken,
  );
  if (!ok || !Array.isArray(data)) throw new Error(`Couldn't load the Thingiverse collections (HTTP ${status})`);
  return data.flatMap((item) => {
    const card = thingiverseCollectionCard(item);
    return card ? [card] : [];
  });
}

export async function fetchThingiverseCollectionCard(
  collectionId: string,
  accessToken: string,
): Promise<ProviderCollectionCard | null> {
  const { ok, status, data } = await fetchThingiverseApi(
    `/collections/${encodeURIComponent(collectionId)}`,
    accessToken,
  );
  if (status === 404) return null;
  if (!ok) throw new Error(`Couldn't read the Thingiverse collection (HTTP ${status})`);
  return thingiverseCollectionCard(data);
}

/** Thingiverse's popular things. Needs the instance's App Token, as every Thingiverse call does. */
export async function fetchThingiversePopular(limit: number, accessToken: string): Promise<TrendingModel[]> {
  const data = await fetchThingiverseApiJson(`/popular?per_page=${limit}`, accessToken);
  if (data === null) throw new Error("Thingiverse didn't answer");
  return recordsOf(data).flatMap((thing) => {
    const id = asText(thing.id);
    if (!id) return [];
    return [
      {
        id,
        title: asText(thing.name) ?? id,
        url: asText(thing.public_url) ?? thingiverseThingUrl(id),
        image: webImage(thing.preview_image) ?? webImage(thing.thumbnail),
        likes: asCount(thing.like_count),
        author: asText(asRecord(thing.creator)?.name),
        paid: false,
      },
    ];
  });
}
