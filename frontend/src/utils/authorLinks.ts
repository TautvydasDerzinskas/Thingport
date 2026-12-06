import { isWebAddress, withScheme } from "./webAddress";

/** The links shown beside the profile link: web addresses only, one a site gave without its scheme taken as https as
 *  the editor does, and not the profile page again. An import's links are the site's, not checked like an edit's. */
export function otherAuthorLinks(links: string[], profileUrl: string | null): string[] {
  return links.map(withScheme).filter((link) => isWebAddress(link) && link !== profileUrl);
}
