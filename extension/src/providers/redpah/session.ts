// The user's Redpah sign-in, which reads their likes and downloads the paid models they bought: a Laravel Sanctum
// token the site keeps in page storage as `redpah_auth_token`, not in a cookie. So Grab reads it from an open redpah.com
// tab, as the site does. Signing out there removes it, and revokes it on the site.

import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";

const { redpah } = MANIFESTS;

/** Runs in the page, so it must stand on its own. False when the page's storage can't be read: that says nothing about
 *  the sign-in either way. */
function readToken(): string | null | false {
  try {
    return localStorage.getItem("redpah_auth_token");
  } catch {
    return false;
  }
}

const TOKEN = /^\d{1,12}\|[A-Za-z0-9]{20,120}$/;

/** The site itself, whose storage holds the sign-in: a subdomain page keeps its own, so its lack of one says nothing. */
function onSite(url: string | undefined): boolean {
  try {
    return new URL(url ?? "").hostname === "redpah.com";
  } catch {
    return false;
  }
}

export const redpahSession: SessionSource = {
  async read() {
    const tabs = await chrome.tabs.query({ url: [...redpah.extension.origins] }).catch(() => []);
    let siteAnswered = false;
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readToken });
        const token = result?.result as string | null | false | undefined;
        if (typeof token === "string" && TOKEN.test(token)) return { value: token, body: { token }, userId: null };
        // Only the site's storage, read, says signed out: no token there, or something that isn't one.
        if (token === null || typeof token === "string") siteAnswered ||= onSite(tab.url);
      } catch {} // A tab still loading, or one Grab may not reach: another may answer.
    }
    // Signed out only when a redpah.com tab said so; with none of those to ask, nothing is known.
    return siteAnswered ? null : undefined;
  },
  signedOut: { token: null },
};
