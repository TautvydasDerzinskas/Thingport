// Each user's own Thingiverse sign-in, which Thingport starts and Thingiverse ends on its own pages (signIn.ts).

import type { BackgroundMessages, Handlers } from "../../shared/messages";
import { apiCall } from "../../background/api";
import { MANIFESTS } from "../index.generated";
import { THINGIVERSE_CALLBACK_URL } from "./urls.generated";

/** Whether the tab is still on the page Thingiverse sent it to, its address's fragment aside: not one the user has gone
 *  on to while the sign-in was saved. */
async function stillOnCallback(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return false;
  const url = new URL(tab.url);
  return `${url.origin}${url.pathname}` === THINGIVERSE_CALLBACK_URL;
}

export const thingiverseHandlers: Partial<Handlers<BackgroundMessages>> = {
  async SAVE_THINGIVERSE_SIGN_IN({ token, state }, sender) {
    const saved = await apiCall<{ account?: string | null }>(
      "PATCH",
      `/providers/${MANIFESTS.thingiverse.id}/connection/publish`,
      { access_token: token, state },
    );
    // Opened by Thingport for this alone: closing it leaves the user on Thingport's page, which shows it connected.
    // Where the instance turned it down, the tab stays, its address there to paste, as does one gone on elsewhere.
    const tabId = sender.tab?.id;
    if (tabId !== undefined && (await stillOnCallback(tabId))) await chrome.tabs.remove(tabId).catch(() => undefined);
    return { account: saved.account ?? null };
  },
};
