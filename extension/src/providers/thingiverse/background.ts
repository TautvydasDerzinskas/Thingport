// Each user's own Thingiverse sign-in, which Thingport starts and Thingiverse ends on its own pages (signIn.ts).

import type { BackgroundMessages, Handlers } from "../../shared/messages";
import { apiCall } from "../../background/api";
import { MANIFESTS } from "../index.generated";

export const thingiverseHandlers: Partial<Handlers<BackgroundMessages>> = {
  async SAVE_THINGIVERSE_SIGN_IN({ token, state }, sender) {
    const saved = await apiCall<{ account?: string | null }>(
      "PATCH",
      `/providers/${MANIFESTS.thingiverse.id}/connection/publish`,
      { access_token: token, state },
    );
    // Opened by Thingport for this alone: closing it leaves the user on Thingport's page, which shows it connected.
    // Where the instance turned it down, the tab stays, its address there to paste.
    if (sender.tab?.id !== undefined) await chrome.tabs.remove(sender.tab.id).catch(() => undefined);
    return { account: saved.account ?? null };
  },
};
