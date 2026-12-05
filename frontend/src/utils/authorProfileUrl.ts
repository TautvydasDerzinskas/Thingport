import type { Author } from "../api/prints";
import { isProviderId, URLS } from "../providers/index.generated";

/** A creator's page on the site they were imported from: the one their provider builds from their id where it does,
 *  else the first of their links on that site. Links elsewhere (a shop, a portfolio) are never taken for it. */
export function authorProfileUrl(author: Pick<Author, "provider" | "external_id" | "links">): string | null {
  if (!isProviderId(author.provider)) return null;
  const urls = URLS[author.provider];
  const fromId = urls.authorUrl?.(author.external_id);
  if (fromId) return fromId;
  return author.links.find((link) => isOnSite(link, urls.isHost)) ?? null;
}

function isOnSite(link: string, isHost: (hostname: string) => boolean): boolean {
  try {
    return isHost(new URL(link).hostname);
  } catch {
    return false;
  }
}
