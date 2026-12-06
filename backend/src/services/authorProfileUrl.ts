import { isProviderId, URLS, type ProviderUrls } from "../providers/index.generated";

/** A creator's page on the site they were imported from: the one their provider builds from their id where it does,
 *  else the first of their links that is a creator's page there. Links elsewhere (a shop, a portfolio) are never
 *  taken for it, nor are pages the site's links say are a model or a list (a collection, liked models). */
export function authorProfileUrl(author: { provider: string; externalId: string; links: string[] }): string | null {
  if (!isProviderId(author.provider)) return null;
  const urls = URLS[author.provider];
  const fromId = urls.authorUrl?.(author.externalId);
  if (fromId) return fromId;
  return author.links.find((link) => isProfilePage(link, urls)) ?? null;
}

// A link the site's parsers can't read (an admin's "@%") is passed over, not let fail the page.
function isProfilePage(link: string, urls: ProviderUrls): boolean {
  try {
    if (!urls.isHost(new URL(link).hostname)) return false;
    if (urls.isAuthorUrl) return urls.isAuthorUrl(link);
    return !urls.parseModel(link) && !urls.parseList(link);
  } catch {
    return false;
  }
}
