import type { Author } from "../api/prints";
import { isProviderId, URLS } from "../providers/index.generated";
import { isHttpAddress, withScheme } from "./webAddress";

// An id goes into the page's path as it is, so only one plain segment is built from, as on the server.
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** The author's page on the site: the server's, whose null means it found none. An older backend sends none, and it's
 *  worked out as the page did before: the one their provider builds from their id, else the first of their links that
 *  is a web address. */
export function authorProfileUrl(author: Pick<Author, "provider" | "external_id" | "links" | "profile_url">) {
  if (author.profile_url !== undefined) return author.profile_url;
  const urls = isProviderId(author.provider) ? URLS[author.provider] : undefined;
  const fromId = urls && PLAIN_SEGMENT.test(author.external_id) ? urls.authorUrl?.(author.external_id) : undefined;
  return fromId ?? author.links.map(withScheme).find(isHttpAddress) ?? null;
}

/** The links shown beside the profile link: web addresses only, one a site gave without its scheme taken as https as
 *  the editor does, and not the profile page again, however its host is cased. An import's links are the site's, not
 *  checked like an edit's. */
export function otherAuthorLinks(links: string[], profileUrl: string | null): string[] {
  return links.map(withScheme).filter((link) => isHttpAddress(link) && !isProfileLink(link, profileUrl));
}

/** Whether `link` is the profile page itself, however it's written: without its scheme, or its host cased otherwise. */
export function isProfileLink(link: string, profileUrl: string | null): boolean {
  if (!profileUrl || !isHttpAddress(profileUrl)) return false;
  const address = withScheme(link);
  return isHttpAddress(address) && new URL(address).href === new URL(profileUrl).href;
}
