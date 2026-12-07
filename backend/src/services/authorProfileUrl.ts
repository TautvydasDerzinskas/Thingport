import { isProviderId, URLS, type ProviderUrls } from "../providers/index.generated";

// An id goes into the page's path as it is: one that isn't a single plain segment ("1/../models", from an import's
// untyped record) would build the address of another page.
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** A creator's page on the site they were imported from: the one their provider builds from their id where it does,
 *  else the first of their links that is a creator's page there. Links elsewhere (a shop, a portfolio) are never
 *  taken for it, nor are pages the site's links say are a model or a list (a collection, liked models). A link a site
 *  gave without its scheme is read, and returned, as the https address the page shows it as. */
export function authorProfileUrl(author: { provider: string; externalId: string; links: string[] }): string | null {
  if (!isProviderId(author.provider)) return null;
  const urls = URLS[author.provider];
  const fromId = PLAIN_SEGMENT.test(author.externalId) ? urls.authorUrl?.(author.externalId) : undefined;
  if (fromId) return fromId;
  return author.links.map(withScheme).find((link) => isProfilePage(link, urls)) ?? null;
}

// As the web app's withScheme reads one, so the page leaves this address out of the other links.
function withScheme(link: string): string {
  const trimmed = link.trim();
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

// A link the site's parsers can't read (an admin's "@%") is passed over, not let fail the page.
function isProfilePage(link: string, urls: ProviderUrls): boolean {
  try {
    if (!/^https?:\/\//i.test(link) || !urls.isHost(new URL(link).hostname)) return false;
    if (urls.isAuthorUrl) return urls.isAuthorUrl(link);
    // The site's home page is nobody's.
    if (new URL(link).pathname === "/") return false;
    return !urls.parseModel(link) && !urls.parseList(link);
  } catch {
    return false;
  }
}
