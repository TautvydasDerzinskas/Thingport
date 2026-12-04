// The user's Redpah sign-in, which reads their likes and downloads the paid models they bought: a Laravel Sanctum
// token the site keeps in page storage as `redpah_auth_token`, not in a cookie. So Grab reads it from an open redpah.com
// tab, as the site does. Signing out there removes it, and revokes it on the site.

import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";

const { redpah } = MANIFESTS;

/** Runs in the page, so it must stand on its own. The page's own host comes with the token: the tab may have moved on
 *  since it was found. False when the page's storage can't be read, which says nothing about the sign-in. */
function readToken(): { host: string; token: string | null } | false {
  try {
    return { host: location.hostname, token: localStorage.getItem("redpah_auth_token") };
  } catch {
    return false;
  }
}

const TOKEN = /^\d{1,12}\|[A-Za-z0-9]{20,120}$/;

export const redpahSession: SessionSource = {
  async read() {
    const tabs = await chrome.tabs.query({ url: [...redpah.extension.origins] }).catch(() => []);
    let siteAnswered = false;
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readToken });
        const answer = result?.result as ReturnType<typeof readToken> | undefined;
        if (!answer) continue;
        const { host, token } = answer;
        if (typeof token === "string" && TOKEN.test(token)) return { value: token, body: { token }, userId: null };
        // Only the site's own storage, read, says signed out: no token there, or something that isn't one. A subdomain
        // page keeps storage of its own, so its lack of one says nothing.
        if (host === "redpah.com") siteAnswered = true;
      } catch {} // A tab still loading, or one Grab may not reach: another may answer.
    }
    // Signed out only when a redpah.com tab said so; with none of those to ask, nothing is known.
    return siteAnswered ? null : undefined;
  },
  signedOut: { token: null },
};
