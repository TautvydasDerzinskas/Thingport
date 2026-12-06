import { isWebAddress, withScheme } from "./webAddress";

/** The links shown beside the profile link: web addresses only, one a site gave without its scheme taken as https as
 *  the editor does, and not the profile page again, however its host is cased. An import's links are the site's, not
 *  checked like an edit's. */
export function otherAuthorLinks(links: string[], profileUrl: string | null): string[] {
  const profile = profileUrl && isWebAddress(profileUrl) ? new URL(profileUrl).href : null;
  return links.map(withScheme).filter((link) => isWebAddress(link) && new URL(link).href !== profile);
}
