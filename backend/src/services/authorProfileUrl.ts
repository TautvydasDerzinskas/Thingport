import { isProviderId, URLS } from "../providers/index.generated";

/** A creator's page on the site they were imported from: the one their provider builds from their id where it does,
 *  else the first of their links that is a creator's page there. Links elsewhere (a shop, a portfolio) are never
 *  taken for it. */
export function authorProfileUrl(author: { provider: string; externalId: string; links: string[] }): string | null {
  if (!isProviderId(author.provider)) return null;
  const urls = URLS[author.provider];
  const fromId = urls.authorUrl?.(author.externalId);
  if (fromId) return fromId;
  const isProfile = urls.isAuthorUrl ?? ((link: string) => isOnSite(link, urls.isHost));
  return author.links.find(isProfile) ?? null;
}

function isOnSite(link: string, isHost: (hostname: string) => boolean): boolean {
  try {
    return isHost(new URL(link).hostname);
  } catch {
    return false;
  }
}
