import type { Author } from "../api/prints";
import { isProviderId, URLS, type ProviderUrls } from "../providers/index.generated";
import { isWebAddress, withScheme } from "./webAddress";

/** A creator's page on the site they were imported from: the one their provider builds from their id where it does,
 *  else the first of their links that is a creator's page there. Links elsewhere (a shop, a portfolio) are never taken
 *  for it, nor are pages the site's links say are a model or a list (a collection, liked models). A link stored without its scheme is
 *  read, and returned, as the https address it's shown as. */
export function authorProfileUrl(author: Pick<Author, "provider" | "external_id" | "links">): string | null {
  if (!isProviderId(author.provider)) return null;
  const urls = URLS[author.provider];
  const fromId = urls.authorUrl?.(author.external_id);
  if (fromId) return fromId;
  return author.links.map(withScheme).find((link) => isWebAddress(link) && isProfilePage(link, urls)) ?? null;
}

/** The links shown beside the profile link: web addresses only, one a site gave without its scheme taken as https as
 *  the editor does, and not the profile page again. An import's links are the site's, not checked like an edit's. */
export function otherAuthorLinks(links: string[], profileUrl: string | null): string[] {
  return links.map(withScheme).filter((link) => isWebAddress(link) && link !== profileUrl);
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
