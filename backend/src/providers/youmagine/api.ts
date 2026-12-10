import * as cheerio from "cheerio";
import { IMPORT_TIMEOUT_SECONDS } from "../../config";
import { absoluteHttpUrl, htmlToMarkdown } from "../../services/descriptionMarkdown";
import { noteImportActivity } from "../../services/importActivity";
import type { ImportedAuthorInfo, ImportedPageMetadata } from "../../services/importResolvers";
import type { ProviderCollectionCard } from "../../services/providerCollectionCard";
import type { TrendingModel } from "../../services/trendingModel";
import { mapWithConcurrency, sleep } from "../../utils/concurrency";
import { assertCredentialDestination } from "../credentialRequest";
import manifest from "./manifest.generated";
import { youmagineLicenseIn } from "./license";
import { YOUMAGINE_SITE_CATEGORIES } from "./siteCategories";
import {
  isYoumagineWishlistUrl,
  parseYoumagineModelUrl,
  urls,
  YOUMAGINE_WISHLIST_KEY,
  YOUMAGINE_WISHLIST_URL,
  youmagineModelUrl,
} from "./urls.generated";
export {
  isYoumagineWishlistUrl,
  parseYoumagineModelUrl,
  YOUMAGINE_WISHLIST_KEY,
  YOUMAGINE_WISHLIST_URL,
  youmagineModelUrl,
};

// YouMagine is a Rails site with no API: its pages are rendered on the server (Turbo), so this reads them. A design's
// page is anyone's to read; its files, the free ones' too, and the wishlist need the user's sign-in. A signed-in user's
// copy of a design's page lists a download link for each of its files they may have, which redirects to the file on
// the site's storage, unsigned. The sign-in is Rails' cookie-stored session, which it issues anew with every answer.
// Its redirects are its answers: /users/sign_in for a page that needs a sign-in it hasn't got or won't take. No bot
// check stands in the way: Node's own fetch gets everything.
const SITE_ORIGIN = manifest.site;
const PROVIDER = manifest.id;
const TIMEOUT_MS = IMPORT_TIMEOUT_SECONDS * 1000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_WAIT_MS = 2000;
const { session: SESSION_COOKIE } = manifest.sessionCookies;

const LISTING_MAX_ENTRIES = 600;
// Past these there are surely no more.
const MAX_LIST_PAGES = 50;
const CARD_THUMBNAILS = 4;

export class YoumagineAuthError extends Error {
  constructor() {
    super(
      "YouMagine didn't accept your sign-in; it may have expired. Visit youmagine.com signed in with Thingport Grab, " +
        "or connect it again in Configuration > Providers.",
    );
    this.name = "YoumagineAuthError";
  }
}

export class YoumagineRateLimitError extends Error {
  constructor() {
    super("YouMagine rate-limited Thingport. Wait a while, then try again.");
    this.name = "YoumagineRateLimitError";
  }
}

/** A sign-in as Thingport keeps it: the session cookie's value. The site answers every request with a new one, which
 *  `request` puts in its place, so a run of requests carries what the last answer gave. */
export type YoumagineSession = { session: string };

type Answer = { status: number; location: string | null; body: string };

/** The session cookie the site set, where it set one: its value, or null. */
export function renewedYoumagineSession(headers: Headers): string | null {
  const cookies =
    typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") ?? ""];
  for (const cookie of cookies) {
    const value = cookie.match(new RegExp(`(?:^|[;,]\\s*)${SESSION_COOKIE}=([^;]*)`))?.[1];
    if (value) return value;
  }
  return null;
}

async function request(path: string, session: YoumagineSession | null, accept: string): Promise<Answer> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const url = `${SITE_ORIGIN}${path}`;
    if (session) assertCredentialDestination("youmagine-session", url);
    const res = await fetch(url, {
      headers: {
        Accept: accept,
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": USER_AGENT,
        ...(session ? { Cookie: `${SESSION_COOKIE}=${session.session}` } : {}),
      },
      // Its redirects are its answers (see above), so they're read rather than followed.
      redirect: "manual",
      signal: controller.signal,
    });
    noteImportActivity();
    if (session) {
      const renewed = renewedYoumagineSession(res.headers);
      if (renewed) session.session = renewed;
    }
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  } finally {
    clearTimeout(timeout);
  }
}

/** One page. Too many at once are waited out a couple of times, then refused. */
async function get(path: string, session: YoumagineSession | null = null, accept = HTML): Promise<Answer> {
  let res = await request(path, session, accept);
  for (let retry = 1; retry <= RATE_LIMIT_RETRIES && res.status === 429; retry++) {
    await sleep(RATE_LIMIT_WAIT_MS * retry);
    res = await request(path, session, accept);
  }
  if (res.status === 429) throw new YoumagineRateLimitError();
  return res;
}

function redirectedTo(res: Answer): URL | null {
  if (res.status < 300 || res.status >= 400 || !res.location) return null;
  try {
    return new URL(res.location, SITE_ORIGIN);
  } catch {
    return null;
  }
}

/** Where it sends anyone without a sign-in it takes, from a page that needs one. */
const toSignIn = (url: URL | null) => !!url && urls.isHost(url.hostname) && url.pathname.startsWith("/users/sign_in");

function failure(what: string, res: Answer): Error {
  return new Error(`Couldn't read ${what} on YouMagine (HTTP ${res.status})`);
}

function clean(value: string | null | undefined): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text || null;
}

function unique<T>(items: (T | null | undefined)[]): T[] {
  return [...new Set(items.filter((item): item is T => item != null))];
}

/** A link on its pages as the path it is on the site, or null for one elsewhere. */
function sitePath(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, SITE_ORIGIN);
    return urls.isHost(url.hostname) ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

/** A picture its pages link, most of them by a path on the site that redirects to its storage. */
const picture = (src: string | undefined) => {
  if (!src) return null;
  try {
    return absoluteHttpUrl(new URL(src, SITE_ORIGIN).href);
  } catch {
    return null;
  }
};

/** A picture's name: the last part of its address, which its links keep as uploaded. */
function pictureName(url: string, fallback: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || fallback;
  } catch {
    return fallback;
  }
}

const VIDEO = /\.(mp4|mov|m4v|webm|avi|wmv|flv|3gp|mpe?g)$/i;

/** A selection of its pages' elements, as cheerio hands one back. */
type Selection = ReturnType<cheerio.CheerioAPI>;

/** What a price shows when the design is sold, or null when it's free or a giveaway. On sale it shows the new price
 *  before the old one, struck through: a design page in a price tag, a card as a line-through span. */
function priceIn(box: Selection): string | null {
  const sale = clean(box.find(".ym-price-tag .price").first().text());
  if (sale) return sale;
  const text = clean(box.clone().find(".y-striked-price, .line-through").remove().end().text());
  return text && /\d/.test(text) && !/^(free|giveaway)\b/i.test(text) ? text : null;
}

/** Whether the page is a signed-in user's: only theirs has the menu behind their picture. */
function signedInOn($: cheerio.CheerioAPI): boolean {
  return $("#user-menu-button").length > 0;
}

// ---- Designs ----

/** One of the files a design lists, as its designer uploaded it: a model, a zip of several, or one of its other files
 *  (a readme, a STEP file). `download` is the link a signed-in user who may have it gets; null where the page offers it
 *  for sale, or asks to sign in. `size` as its table writes it, in bytes; null where it doesn't read as one. */
export type YoumagineFile = { name: string; download: string | null; size: number | null };

export type YoumagineModelResolution = {
  meta: Partial<ImportedPageMetadata>;
  galleryImages: { url: string; filename: string }[];
  slug: string;
  /** What its price says when the design is sold; null for a free one or a giveaway. */
  price: string | null;
  files: YoumagineFile[];
  /** Whether the page was a signed-in user's: only theirs lists the download links. */
  signedIn: boolean;
};

/** Its category and subcategories, as the ids of the ones Thingport knows, most specific first. Its page names the
 *  category in words and links each subcategory by name, under the category's own page (`/categories/<slug>`). */
function categoryIdsIn($: cheerio.CheerioAPI, header: Selection): number[] {
  const chips = header
    .find('a[href*="/categories/"]')
    .toArray()
    .flatMap((el) => {
      const path = sitePath($(el).attr("href"));
      if (!path) return [];
      const url = new URL(path, SITE_ORIGIN);
      const slug = url.pathname.match(/^\/categories\/([a-z0-9-]+)\/?$/)?.[1];
      return slug ? [{ slug, names: url.searchParams.getAll("subcategories[]") }] : [];
    });
  const label = clean(header.find("span.uppercase").first().text())?.toLowerCase();
  const top = YOUMAGINE_SITE_CATEGORIES.find(
    (category) =>
      category.parent === null &&
      (chips.some((chip) => chip.slug === category.slug) || category.name.toLowerCase() === label),
  );
  if (!top) return [];
  const names = new Set(chips.flatMap((chip) => chip.names.map((name) => name.trim().toLowerCase())));
  const subs = YOUMAGINE_SITE_CATEGORIES.filter(
    (category) => category.parent === top.id && names.has(category.name.toLowerCase()),
  ).map((category) => category.id);
  return [...subs, top.id];
}

const BYTES_PER: Record<string, number> = { byte: 1, bytes: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };

/** A size as a file table writes it ("826 Bytes", "92.8 KB", "11.5 MB"), in bytes; null when it reads otherwise. */
export function youmagineSizeBytes(text: string | null | undefined): number | null {
  const match = text?.trim().match(/^(\d+(?:\.\d+)?)\s*(bytes?|kb|mb|gb)$/i);
  return match ? Math.round(Number(match[1]) * BYTES_PER[match[2].toLowerCase()]) : null;
}

/** Its "Files and Archives" table (its models and zips) and its "Other files" one (the rest): each file the designer
 *  uploaded, with its download link where there is one, and its size. */
function filesIn($: cheerio.CheerioAPI, slug: string): YoumagineFile[] {
  return $("h3")
    .filter((_, el) => /^(files and archives|other files)\b/i.test(clean($(el).text()) ?? ""))
    .toArray()
    .flatMap((heading) => $(heading).closest("div").nextAll("table").first().find("tbody tr").toArray())
    .flatMap((el) => {
      const row = $(el);
      const cells = row.find("td");
      const name = clean(cells.first().find("span").first().text());
      if (!name) return [];
      const href = row
        .find("a[href]")
        .toArray()
        .map((a) => sitePath($(a).attr("href")))
        .find((path) => path?.startsWith(`/designs/${slug}/download/`));
      return [{ name, download: href ?? null, size: youmagineSizeBytes(clean(cells.eq(1).text())) }];
    });
}

/** A design's page as Thingport keeps it; null when it isn't one. Apart from the fetch, so it can be tested on its
 *  own. */
export function youmagineModelFromPage(html: string, slug: string): YoumagineModelResolution | null {
  const $ = cheerio.load(html);
  const header = $(".y-product-page-header").first();
  const title = clean(header.find("h1.y-product-page-title").first().text());
  if (!title) return null;
  const meta: Partial<ImportedPageMetadata> = { title };

  // "About this design", then its "Technical information" under a heading of its own: the designer's printing notes.
  const overview = $("#overview");
  const [description, technical] = ["About this design", "Technical information"].map((heading) => {
    const section = overview
      .find("h2, h3")
      .filter((_, el) => clean($(el).text())?.toLowerCase() === heading.toLowerCase())
      .first()
      .parent();
    const text = section.find(".ym-design-desc .trix-content").first().html();
    return text ? htmlToMarkdown(text) : null;
  });
  const notes = [description, technical && `## Technical information\n\n${technical}`].filter(Boolean);
  if (notes.length) meta.description = notes.join("\n\n");

  const tags = unique(
    overview
      .find('a[href^="/designs?tag="]')
      .toArray()
      .map((el) => clean($(el).text())),
  );
  if (tags.length) meta.tags = tags;
  meta.license = youmagineLicenseIn($);

  // The gallery in its own order, by the full picture each thumbnail opens. Its pictures only: a design's gallery
  // can hold a video too, which is no picture of it.
  const gallery = $(".y-gallery-container").first();
  const thumbnails = gallery.find("img.y-gallery-thumbnail[data-yslider-url]");
  const sources = (thumbnails.length ? thumbnails : gallery.find("img[data-yslider-url]").first())
    .toArray()
    .map((el) => picture($(el).attr("data-yslider-url")))
    .filter((url): url is string => !!url && !VIDEO.test(pictureName(url, "")));
  const images = unique(sources);
  if (images[0]) meta.previewImageUrl = images[0];

  // "By <name>", linking to their page, which is their handle.
  const by = header.find("a.y-creator-name-inline").first();
  const name = clean(by.text());
  const handle = sitePath(by.attr("href"))?.match(/^\/([^/?#]+)\/?$/)?.[1];
  if (name && handle) {
    const author: ImportedAuthorInfo = {
      provider: PROVIDER,
      externalId: handle,
      name,
      handle,
      bio: null,
      bioTranslated: null,
      links: [`${SITE_ORIGIN}/${handle}`],
      avatarUrl: picture(header.find("img.y-creator-avatar-small").first().attr("src")),
      backgroundUrl: null,
    };
    meta.author = author;
    meta.creator = name;
  }

  const categories = categoryIdsIn($, header);
  if (categories.length) {
    meta.siteCategoryIds = categories;
    meta.categorySite = PROVIDER;
  }

  return {
    meta,
    galleryImages: images.map((url, index) => ({ url, filename: pictureName(url, `image-${index}.jpg`) })),
    slug,
    price: priceIn($(".y-purchase-card .y-purchase-section").first()),
    files: filesIn($, slug),
    signedIn: signedInOn($),
  };
}

/** A design's page by its slug, as the user where `session` is given; null for one the site hasn't got. */
export async function fetchYoumagineModelPage(
  slug: string,
  session: YoumagineSession | null = null,
): Promise<string | null> {
  const res = await get(`/designs/${encodeURIComponent(slug)}`, session);
  // A design that's gone redirects to the home page; one there never was is a 404.
  if (res.status === 404 || (redirectedTo(res) && !toSignIn(redirectedTo(res)))) return null;
  if (toSignIn(redirectedTo(res))) throw new YoumagineAuthError();
  if (res.status !== 200) throw failure("this design", res);
  return res.body;
}

/** A design by its slug, as anyone sees it, or as the user where `session` is given. Null for one the site hasn't
 *  got. */
export async function resolveYoumagineModel(
  slug: string,
  session: YoumagineSession | null = null,
): Promise<YoumagineModelResolution | null> {
  const html = await fetchYoumagineModelPage(slug, session);
  return html === null ? null : youmagineModelFromPage(html, slug);
}

/** Where a download link sends a signed-in user who may have the file: the file on the site's storage. */
export async function resolveYoumagineDownload(path: string, session: YoumagineSession): Promise<string> {
  const res = await get(path, session, "*/*");
  const to = redirectedTo(res);
  if (to && isYoumagineFileHost(to.hostname)) return to.href;
  if (toSignIn(to)) throw new YoumagineAuthError();
  throw new Error(`YouMagine didn't hand over the file (HTTP ${res.status})`);
}

/** Its files are on its storage, public to anyone with their address. */
export function isYoumagineFileHost(hostname: string): boolean {
  return hostname.toLowerCase() === new URL(manifest.endpoints.files).hostname;
}

/** A file's name without the upload number some of its older ones start with (`606eab52836de_part.zip`). */
export function withoutUploadNumber(name: string): string {
  return name.replace(/^[0-9a-f]{13}_(?=.)/, "");
}

// ---- Listings ----

export type YoumagineModelSummary = {
  slug: string;
  title: string;
  cover: string | null;
  author: string | null;
  price: string | null;
};

export type YoumagineListing = { entries: YoumagineModelSummary[]; total: number; truncated: boolean };

/** The design cards of a listing, in its order. Every listing on the site draws them alike. */
function cardsIn($: cheerio.CheerioAPI, within?: Selection): YoumagineModelSummary[] {
  const seen = new Set<string>();
  return (within ?? $.root())
    .find(".y-card")
    .toArray()
    .flatMap((el) => {
      const card = $(el);
      const link = card.find("a.y-card-title-link").first();
      const path = sitePath(link.attr("href"));
      const slug = path ? parseYoumagineModelUrl(new URL(path, SITE_ORIGIN).href)?.slug : null;
      if (!slug || seen.has(slug)) return [];
      seen.add(slug);
      return [
        {
          slug,
          title: clean(card.find(".y-card-title").first().text()) ?? slug,
          cover: picture(card.find(".y-card-image-zoom img").first().attr("src")),
          author: clean(card.find(".y-card-creator-name").first().text()),
          price: priceIn(card.find(".y-card-price-wrapper").first()),
        },
      ];
    });
}

/** How many pages a listing has, by the last one its pager links. */
function pageCount($: cheerio.CheerioAPI): number {
  const pages = $("nav.pagy a[href]")
    .toArray()
    .map((el) => Number(sitePath($(el).attr("href"))?.match(/[?&]page=(\d+)/)?.[1] ?? 1));
  return Math.max(1, ...pages.filter(Number.isFinite));
}

// ---- Wishlist ----
// The user's likes can't be read: their page lists none of them (2026-12-04), so the wishlist is the list Thingport
// reads.

/** A page of the user's wishlist: its cards, and how many pages of them there are. Apart from the fetch, so it can be
 *  tested on its own. */
export function youmagineWishlistFromPage(html: string): { entries: YoumagineModelSummary[]; pages: number } {
  const $ = cheerio.load(html);
  // Its dashboard's sections, where the cards are: the rest of the page is its menus.
  const sections = $(".yt-profile__section");
  return { entries: cardsIn($, sections.length ? sections : undefined), pages: pageCount($) };
}

async function wishlistPage(
  session: YoumagineSession,
  page: number,
): Promise<{ entries: YoumagineModelSummary[]; pages: number }> {
  const res = await get(`/wishlists${page > 1 ? `?page=${page}` : ""}`, session);
  if (toSignIn(redirectedTo(res))) throw new YoumagineAuthError();
  if (res.status !== 200) throw failure("your wishlist", res);
  return youmagineWishlistFromPage(res.body);
}

/** The designs on the user's wishlist, their own to see. Up to `maxItems` of them, in the page's order. */
export async function fetchYoumagineWishlist(
  session: YoumagineSession,
  maxItems: number = LISTING_MAX_ENTRIES,
): Promise<YoumagineListing> {
  const first = await wishlistPage(session, 1);
  const capped = first.pages > MAX_LIST_PAGES;
  // Read whole, as a sync reads it, one with pages past those Thingport reads throws rather than pass for complete.
  if (capped && maxItems === Number.POSITIVE_INFINITY) {
    throw new Error(
      `Your YouMagine wishlist runs past the ${MAX_LIST_PAGES} pages Thingport reads of it, so a sync can't tell ` +
        "what's new in it.",
    );
  }
  // One after another: each answer renews the sign-in, and the newest is the one kept.
  const rest = await mapWithConcurrency(
    Array.from({ length: Math.min(first.pages, MAX_LIST_PAGES) - 1 }, (_, i) => i + 2),
    1,
    async (page) => (await wishlistPage(session, page)).entries,
  );
  const seen = new Set<string>();
  const found = [first.entries, ...rest]
    .flat()
    .filter((entry) => !seen.has(entry.slug) && Boolean(seen.add(entry.slug)));
  // `total` is all there are once every page is read; past the pages read, only that there are more is known.
  return { entries: found.slice(0, maxItems), total: found.length, truncated: capped || found.length > maxItems };
}

/** The name the wishlist is kept under; the page names no user, so it's the site's own word for it. */
export const YOUMAGINE_WISHLIST_NAME = "YouMagine wishlist";

/** The user's wishlist, as the sync dialog's Browse tab shows it. */
export async function youmagineWishlistCard(session: YoumagineSession): Promise<ProviderCollectionCard> {
  const wishlist = await fetchYoumagineWishlist(session, LISTING_MAX_ENTRIES);
  return {
    id: YOUMAGINE_WISHLIST_KEY,
    name: YOUMAGINE_WISHLIST_NAME,
    url: YOUMAGINE_WISHLIST_URL,
    modelCount: wishlist.total,
    thumbnails: wishlist.entries.slice(0, CARD_THUMBNAILS).flatMap((entry) => entry.cover ?? []),
    private: true,
    owner: null,
  };
}

// ---- Trending ----

/** The home page's "Featured designs", hand-picked by its team. Apart from the fetch, so it can be tested on its
 *  own. */
export function youmagineFeaturedFromPage(html: string): YoumagineModelSummary[] {
  const $ = cheerio.load(html);
  const section = $(".yt-index__section")
    .filter((_, el) => /^featured designs$/i.test(clean($(el).find(".yt-section-title").first().text()) ?? ""))
    .first();
  return section.length ? cardsIn($, section) : [];
}

/** Its featured designs. Public; no sign-in. */
export async function fetchYoumagineFeatured(limit: number): Promise<TrendingModel[]> {
  const res = await get("/");
  if (res.status !== 200) throw failure("its featured designs", res);
  return youmagineFeaturedFromPage(res.body)
    .slice(0, limit)
    .map((model) => ({
      id: model.slug,
      title: model.title,
      url: youmagineModelUrl(model.slug),
      image: model.cover,
      likes: null,
      author: model.author,
      paid: model.price !== null,
    }));
}

// ---- Sign-in ----

export type YoumagineAccount = { handle: string; name: string | null };

/** Who's signed in, from their profile settings page: their handle, as their own page's address writes it, and the
 *  name it shows. */
export function youmagineSignedInUser(html: string): YoumagineAccount | null {
  const $ = cheerio.load(html);
  if (!signedInOn($)) return null;
  const own = $("a.y-nav-user-menu-item")
    .filter((_, el) => /^my profile$/i.test(clean($(el).text()) ?? ""))
    .first();
  const handle = sitePath(own.attr("href"))?.match(/^\/([^/?#]+)\/?$/)?.[1];
  if (!handle) return null;
  const name = $(`h2 a[href="/${handle}"]`)
    .toArray()
    .map((el) => clean($(el).text()))
    .find(Boolean);
  return { handle, name: name ?? handle };
}

/** Who a sign-in belongs to, or "rejected"/"unreachable". Its profile settings send anyone else to sign in. */
export async function checkYoumagineAuth(
  session: YoumagineSession,
): Promise<YoumagineAccount | "rejected" | "unreachable"> {
  try {
    const res = await get("/profile", session);
    const to = redirectedTo(res);
    if (to) return toSignIn(to) ? "rejected" : "unreachable";
    if (res.status !== 200) return "unreachable";
    return youmagineSignedInUser(res.body) ?? "rejected";
  } catch {
    return "unreachable";
  }
}
