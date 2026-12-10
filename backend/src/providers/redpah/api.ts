import { IMPORT_TIMEOUT_SECONDS } from "../../config";
import { htmlToMarkdown, markdownFromDescription } from "../../services/descriptionMarkdown";
import type { ImportedAuthorInfo, ImportedPageMetadata } from "../../services/importResolvers";
import type { ProviderCollectionCard } from "../../services/providerCollectionCard";
import { asCount, asRecord, asText, recordsOf, webImage, type TrendingModel } from "../../services/trendingModel";
import { HttpError } from "../../utils/fileUtils";
import { decodeHtmlEntities } from "../../utils/htmlEntities";
import { credentialRequest } from "../credentialRequest";
import { redpahLicenseFrom } from "./license";
import manifest from "./manifest.generated";
import {
  isRedpahLikesUrl,
  parseRedpahModelUrl,
  REDPAH_LIKES_KEY,
  REDPAH_LIKES_URL,
  redpahModelUrl,
  redpahProfileUrl,
} from "./urls.generated";
export { isRedpahLikesUrl, parseRedpahModelUrl, REDPAH_LIKES_KEY, REDPAH_LIKES_URL, redpahModelUrl };

// Redpah's site is a single-page app over a Laravel JSON API, the one its pages call: plain HTTP statuses, `{data}`
// for a model or a page of them (with Laravel's `meta` for paging), `{message}` for an error. A model's details and a
// free model's files answer anyone; the user's likes, and a paid model's files once they bought it, need their
// Sanctum token as a Bearer token, which a 401 turns down. A file's download call answers a link to it on S3, signed for
// half an hour.
const API_BASE = manifest.endpoints.api;
const API_TIMEOUT_MS = IMPORT_TIMEOUT_SECONDS * 1000;
const PROVIDER = manifest.id;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

/** The user's Sanctum token, as the site sends it. */
export type RedpahAuth = { token: string };

export class RedpahAuthError extends Error {
  constructor() {
    super(
      "Redpah didn't accept your sign-in; it may have been signed out. Visit redpah.com signed in with Thingport Grab, " +
        "or connect it again in Configuration > Providers.",
    );
    this.name = "RedpahAuthError";
  }
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function httpLink(value: unknown): string | null {
  const text = str(value);
  return text && /^https?:\/\/\S+$/i.test(text) ? text : null;
}

/** The site's ids are positive whole numbers. */
function numericId(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

/** Names come HTML-escaped (`1/4&quot; bolt`). */
function plainName(value: unknown): string | null {
  const text = str(value);
  return text && decodeHtmlEntities(text).trim();
}

async function call(path: string, auth: RedpahAuth | null): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await credentialRequest("redpah-api", `${API_BASE}/${path}`, {
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        ...(auth ? { Authorization: `Bearer ${auth.token}` } : {}),
      },
      signal: controller.signal,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    clearTimeout(timeout);
  }
}

/** One call's answer, or the error that says why there is none. A 401 turns down the sign-in it was sent with. */
async function fetchApi(
  path: string,
  auth: RedpahAuth | null,
  what: string,
): Promise<{ status: number; json: unknown }> {
  const res = await call(path, auth);
  if (res.status === 401 && auth) throw new RedpahAuthError();
  if (res.status === 429) throw new HttpError(429, "Redpah rate-limited this request. Wait a bit and try again.");
  if (res.status >= 500) throw new Error(`Couldn't read ${what} on Redpah (HTTP ${res.status})`);
  return res;
}

/** Who a sign-in belongs to, or "rejected"/"unreachable". */
export async function checkRedpahAuth(
  auth: RedpahAuth,
): Promise<{ userId: string; name: string | null } | "rejected" | "unreachable"> {
  try {
    const { status, json } = await call("me", auth);
    if (status === 401) return "rejected";
    const user = asRecord(json);
    const userId = user && numericId(user.id);
    if (status !== 200 || !userId) return "unreachable";
    return { userId, name: str(user.name) };
  } catch {
    return "unreachable";
  }
}

/** One of a model's files: its id, its name and its size in bytes, where the site says. */
export type RedpahFile = { id: string; name: string; size: number | null };

export type RedpahModelResolution = {
  meta: Partial<ImportedPageMetadata>;
  galleryImages: { url: string; filename: string }[];
  productId: string;
  /** Its price in cents; 0 for a free model. */
  price: number;
  /** The user bought it, as the site answers for the sign-in it was read with. */
  purchased: boolean;
  files: RedpahFile[];
};

/** A price as the site shows it, in dollars. */
export function redpahPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function authorOf(user: unknown): ImportedAuthorInfo | null {
  const record = asRecord(user);
  const userId = record && numericId(record.id);
  const name = record && plainName(record.name);
  if (!record || !userId || !name) return null;
  const handle = str(record.slug);
  const website = httpLink(record.website);
  const twitter = str(record.twitter)?.replace(/^@/, "");
  const links = [
    redpahProfileUrl(userId, handle),
    ...(website ? [website] : []),
    ...(twitter && /^\w{1,15}$/.test(twitter) ? [`https://twitter.com/${twitter}`] : []),
  ];
  // An empty editor leaves `<p><br /></p>` behind.
  const bio = str(record.profile_text) && htmlToMarkdown(String(record.profile_text));
  return {
    provider: PROVIDER,
    externalId: userId,
    name,
    handle,
    bio: bio || null,
    bioTranslated: null,
    links,
    avatarUrl: null,
    backgroundUrl: null,
  };
}

/** A picture's link, the largest the site keeps of it. */
function imageUrl(image: Record<string, unknown>): string | null {
  const urls = asRecord(image.urls);
  return urls ? (webImage(urls.original) ?? webImage(urls.large) ?? webImage(urls.small)) : null;
}

/** A model's pictures, in its own order. */
function imagesOf(model: Record<string, unknown>): string[] {
  const images = recordsOf(model.images).toSorted((a, b) => (asCount(a.order) ?? 0) - (asCount(b.order) ?? 0));
  return [...new Set(images.flatMap((image) => imageUrl(image) ?? []))];
}

function fileName(url: string, fallback: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || fallback;
  } catch {
    return fallback;
  }
}

/** The metadata mapping, apart from the fetch so it can be tested on its own. */
export function redpahMetaFromDetail(model: Record<string, unknown>): RedpahModelResolution | null {
  const productId = numericId(model.id);
  if (!productId) return null;
  const meta: Partial<ImportedPageMetadata> = {};
  const title = plainName(model.name);
  if (title) meta.title = title;
  const description = str(model.description) && markdownFromDescription(String(model.description));
  if (description) meta.description = description;
  const images = imagesOf(model);
  if (images[0]) meta.previewImageUrl = images[0];
  const author = authorOf(model.user);
  if (author) {
    meta.author = author;
    meta.creator = author.name;
  }
  const categoryId = asRecord(model.category)?.id;
  if (typeof categoryId === "number" && Number.isSafeInteger(categoryId) && categoryId > 0) {
    meta.siteCategoryIds = [categoryId];
    meta.categorySite = PROVIDER;
  }
  meta.license = redpahLicenseFrom(model.license);
  const files = recordsOf(model.files).flatMap((file) => {
    const id = numericId(file.id);
    const name = str(file.original_filename);
    return id && name ? [{ id, name, size: asCount(file.filesize) }] : [];
  });
  return {
    meta,
    galleryImages: images.map((url, index) => ({ url, filename: fileName(url, `image-${index}.jpg`) })),
    productId,
    price: asCount(model.price) ?? 0,
    purchased: model.purchased === true,
    files,
  };
}

/** The model's details as the site answers them, read with the user's sign-in where there is one, so they say whether
 *  the user bought it. Null for a model it doesn't have, or took down. */
export async function fetchRedpahModel(
  productId: string,
  auth: RedpahAuth | null = null,
): Promise<Record<string, unknown> | null> {
  const { status, json } = await fetchApi(`product/${productId}`, auth, "this model");
  if (status === 404) return null;
  const model = asRecord(asRecord(json)?.data);
  if (status !== 200 || !model) throw new Error(`Couldn't read this model on Redpah (HTTP ${status})`);
  return model.deleted === true ? null : model;
}

export async function resolveRedpahModel(
  productId: string,
  auth: RedpahAuth | null = null,
): Promise<RedpahModelResolution | null> {
  const model = await fetchRedpahModel(productId, auth);
  return model ? redpahMetaFromDetail(model) : null;
}

/** A file's download link, signed for half an hour; "refused" when the site won't give it to this user: a paid model
 *  they haven't bought, or a free one only signed-in users may have. */
export async function redpahDownloadUrl(
  productId: string,
  fileId: string,
  auth: RedpahAuth | null,
): Promise<string | "refused"> {
  const { status, json } = await fetchApi(`product/${productId}/files/${fileId}/download`, auth, "this file");
  if (status === 403) return "refused";
  const url = httpLink(asRecord(json)?.download_url);
  if (status !== 200 || !url) throw new Error(`Redpah didn't hand over this file (HTTP ${status})`);
  return url;
}

/** Its files and pictures are kept on S3, in its own bucket. */
export function isRedpahFileHost(hostname: string): boolean {
  return hostname.toLowerCase() === "s3.amazonaws.com";
}

export const REDPAH_LIKES_NAME = "Redpah likes";

export type RedpahModelSummary = { productId: string; title: string; cover: string | null };
/** `partial`: it stopped before the last page for a reason other than `maxItems`: at REDPAH_LIKES_MAX_PAGES, or at a
 *  page that added nothing new (the list moved while it was read, or the site ignored the page number). So it isn't
 *  the whole list. */
export type RedpahListing = { entries: RedpahModelSummary[]; total: number; truncated: boolean; partial: boolean };

const LISTING_MAX_ENTRIES = 600;
const CARD_THUMBNAILS = 4;
// More than its likes would ever need: a page past the last answers an empty one, but this stops a site that ignores
// the page number from going round forever.
export const REDPAH_LIKES_MAX_PAGES = 200;

/** A model as a list shows it, its smallest picture for the cover. */
function summaryOf(model: Record<string, unknown>): RedpahModelSummary | null {
  const productId = numericId(model.id);
  if (!productId) return null;
  const first = recordsOf(model.images).toSorted((a, b) => (asCount(a.order) ?? 0) - (asCount(b.order) ?? 0))[0];
  const urls = first ? asRecord(first.urls) : null;
  const cover = urls ? (webImage(urls.thumbnail) ?? webImage(urls.small) ?? imageUrl(first)) : null;
  return { productId, title: plainName(model.name) ?? `Model ${productId}`, cover };
}

/** The user's liked models, the latest first, as the site lists them. */
export async function fetchRedpahLikes(
  auth: RedpahAuth,
  maxItems: number = LISTING_MAX_ENTRIES,
): Promise<RedpahListing> {
  const entries: RedpahModelSummary[] = [];
  const seen = new Set<string>();
  let total = 0;
  let complete = false;
  for (let page = 1; page <= REDPAH_LIKES_MAX_PAGES && entries.length < maxItems; page++) {
    const { status, json } = await fetchApi(`me/favorites?page=${page}`, auth, "your likes");
    const body = asRecord(json);
    if (status !== 200 || !body || !Array.isArray(body.data)) {
      throw new Error(`Couldn't read your likes on Redpah (HTTP ${status})`);
    }
    const meta = asRecord(body.meta);
    total = asCount(meta?.total) ?? total;
    const before = entries.length;
    for (const model of recordsOf(body.data)) {
      const summary = summaryOf(model);
      if (!summary || seen.has(summary.productId)) continue;
      seen.add(summary.productId);
      entries.push(summary);
      if (entries.length >= maxItems) break;
    }
    const lastPage = asCount(meta?.last_page) ?? page;
    if (page >= lastPage) {
      complete = true;
      break;
    }
    if (entries.length === before) break;
  }
  return {
    entries,
    total: Math.max(total, entries.length),
    truncated: entries.length < total,
    partial: !complete && entries.length < maxItems,
  };
}

/** The user's likes, the only list of theirs Redpah has, as the sync dialog's Browse tab shows it. */
export async function redpahLikesCard(auth: RedpahAuth): Promise<ProviderCollectionCard> {
  const likes = await fetchRedpahLikes(auth, CARD_THUMBNAILS);
  return {
    id: REDPAH_LIKES_KEY,
    name: REDPAH_LIKES_NAME,
    url: REDPAH_LIKES_URL,
    modelCount: likes.total,
    thumbnails: likes.entries.flatMap((entry) => (entry.cover ? [entry.cover] : [])),
    private: true,
    owner: null,
  };
}

/** Its free models, those most often taken first: the site's own "Most Purchased" sort with its Free filter, as the
 *  home page's are. Public; no sign-in. Its pages hold 15. */
export async function fetchRedpahPopular(limit: number): Promise<TrendingModel[]> {
  const models: TrendingModel[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 3 && models.length < limit; page++) {
    const path = `products?sort=most_purchased&price=free&page=${page}`;
    const { status, json } = await fetchApi(path, null, "its models");
    const body = asRecord(json);
    if (status !== 200 || !body) throw new Error(`Couldn't read Redpah's models (HTTP ${status})`);
    const listed = recordsOf(body.data);
    for (const model of listed) {
      const summary = summaryOf(model);
      if (!summary || model.deleted === true || seen.has(summary.productId)) continue;
      seen.add(summary.productId);
      models.push({
        id: summary.productId,
        title: summary.title,
        url: redpahModelUrl(summary.productId, str(model.slug)),
        image: summary.cover,
        likes: asCount(model.likes),
        author: asText(asRecord(model.user)?.name),
        paid: (asCount(model.price) ?? 0) > 0,
      });
    }
    if (page >= (asCount(asRecord(body.meta)?.last_page) ?? page) || !listed.length) break;
  }
  return models.slice(0, limit);
}
