// The user's Redpah sign-in, which reads their likes and downloads the paid models they bought: a Laravel Sanctum
// token the site keeps in page storage as `redpah_auth_token`, not in a cookie. So Grab reads it from an open redpah.com
// tab, as the site does. Signing out there removes it, and revokes it on the site.

import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";

const { redpah } = MANIFESTS;

/** Runs in the page, so it must stand on its own. */
function readToken(): string | null {
  try {
    return localStorage.getItem("redpah_auth_token");
  } catch {
    return null;
  }
}

const TOKEN = /^\d{1,12}\|[A-Za-z0-9]{20,120}$/;

export const redpahSession: SessionSource = {
  async read() {
    const tabs = await chrome.tabs.query({ url: [...redpah.extension.origins] }).catch(() => []);
    let readAny = false;
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      try {
        const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readToken });
        readAny = true;
        const token = result?.result as string | null | undefined;
        if (typeof token === "string" && TOKEN.test(token)) return { value: token, body: { token }, userId: null };
      } catch {} // A tab still loading, or one Grab may not reach: another may answer.
    }
    // Signed out only when a tab said so; with none to ask, nothing is known.
    return readAny ? null : undefined;
  },
  signedOut: { token: null },
};
