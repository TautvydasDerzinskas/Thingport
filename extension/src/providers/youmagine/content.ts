// What a YouMagine design's page shows the signed-in user: a download link per file, for a design that's free or
// theirs, or a link to buy its files in place of each.

import { parseYoumagineModelUrl } from "./urls.generated";

/** The button behind the user's picture, which only a signed-in user's pages have. A visitor gets a session cookie
 *  too, and sending that on would replace a working sign-in with one that isn't. */
export function youmagineSignedIn(): boolean {
  return Boolean(document.getElementById("user-menu-button"));
}

/** A sold design the user hasn't bought: their page's files table links each file's purchase rather than its
 *  download. A visitor's page links neither, so one that isn't signed in never blocks. */
export function isUnboughtYoumagineModel(url: string): boolean {
  if (!parseYoumagineModelUrl(url) || !youmagineSignedIn()) return false;
  const links = [...document.querySelectorAll<HTMLAnchorElement>("#files a[href]")].map(
    (link) => link.getAttribute("href") ?? "",
  );
  const download = links.some((href) => /^\/designs\/[^/]+\/download\//.test(href));
  const purchase = links.some((href) => /^\/designs\/[^/?#]+\/?$/.test(href));
  return !download && purchase;
}
