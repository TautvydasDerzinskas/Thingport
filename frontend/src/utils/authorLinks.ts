import { isWebAddress, withScheme } from "./webAddress";

/** The links shown beside the profile link: web addresses only, one a site gave without its scheme taken as https as
 *  the editor does, and not the profile page again, however its host is cased. An import's links are the site's, not
 *  checked like an edit's. */
export function otherAuthorLinks(links: string[], profileUrl: string | null): string[] {
  return links.map(withScheme).filter((link) => isWebAddress(link) && !isProfileLink(link, profileUrl));
}

/** Whether `link` is the profile page itself, however it's written: without its scheme, or its host cased otherwise. */
export function isProfileLink(link: string, profileUrl: string | null): boolean {
  if (!profileUrl || !isWebAddress(profileUrl)) return false;
  const address = withScheme(link);
  return isWebAddress(address) && new URL(address).href === new URL(profileUrl).href;
}
