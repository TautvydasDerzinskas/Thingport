// Each user's own Thingiverse sign-in, which Thingport starts and Thingiverse ends on its own pages (signIn.ts), and
// importing a Thing the instance isn't shown: one marked NSFW, which Grab reads in the user's tab (thingInPage.ts).

import type { Print } from "../../shared/api";
import { type BackgroundMessages, type Handlers, type ImportSinglePayload, senderTabId } from "../../shared/messages";
import { ApiError, apiCall } from "../../background/api";
import { importSingle } from "../../background/importJobs";
import { backgroundText } from "../../background/localize";
import { MANIFESTS } from "../index.generated";
import { readThingInPage, type ThingAnswer } from "./thingInPage";
import { parseThingiverseThingUrl, THINGIVERSE_CALLBACK_URL } from "./urls.generated";

const NSFW_CODE = MANIFESTS.thingiverse.errorCodes.needsGrab;
/** Where thingiverse.com's pages keep their sign-in. */
const TOKEN_KEY = "tv_access_token";

/** The Thing in an answer from thingiverse.com's own API, or why there's none, in words the user can act on. */
export async function thingFromAnswer(answer: ThingAnswer | undefined): Promise<Record<string, unknown>> {
  if (!answer) throw new Error(await backgroundText("thingiverseCouldNotRead", { detail: "no answer" }));
  if ("failed" in answer) throw new Error(await backgroundText("thingiverseCouldNotRead", { detail: answer.failed }));
  const { status, data, signedIn } = answer;
  const record = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  if (status >= 200 && status < 300 && record?.id != null) return record;
  const error = typeof record?.error === "string" ? record.error : "";
  if (/marked as NSFW/i.test(error)) {
    throw new Error(
      await backgroundText(/not logged in/i.test(error) ? "thingiverseNsfwSignIn" : "thingiverseNsfwHidden"),
    );
  }
  // The site renews its sign-in itself, on its next load.
  if (status === 401)
    throw new Error(await backgroundText(signedIn ? "thingiverseSignInExpired" : "thingiverseNsfwSignIn"));
  throw new Error(await backgroundText("thingiverseCouldNotRead", { detail: error || `HTTP ${status}` }));
}

/** The Thing `url` names, read in `tabId`, a thingiverse.com tab. */
async function readThingInTab(tabId: number, url: string): Promise<Record<string, unknown>> {
  const parsed = parseThingiverseThingUrl(url);
  if (!parsed) throw new Error(await backgroundText("thingiverseCouldNotRead", { detail: url }));
  const api = MANIFESTS.thingiverse.endpoints.site;
  let answer: ThingAnswer | undefined;
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: readThingInPage,
      args: [api, parsed.thingId, TOKEN_KEY, new URL(api).hostname],
    });
    answer = frame?.result as ThingAnswer | undefined;
  } catch (err) {
    answer = { failed: err instanceof Error ? err.message : String(err) };
  }
  return thingFromAnswer(answer);
}

/** A Thing's import, as any other's; one the instance answers is marked NSFW, which it isn't shown, again with the
 *  Thing as the user's tab reads it. An older instance never answers so, and its own message stands. */
export async function importThingiverseThing(tabId: number, payload: ImportSinglePayload): Promise<Print | null> {
  try {
    return await importSingle(payload);
  } catch (err) {
    if (!(err instanceof ApiError) || !NSFW_CODE || err.code !== NSFW_CODE) throw err;
    return importSingle({ ...payload, thing: await readThingInTab(tabId, payload.url) });
  }
}

/** Whether the tab is still on the page Thingiverse sent it to, its address's fragment aside: not one the user has gone
 *  on to while the sign-in was saved. */
async function stillOnCallback(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return false;
  const url = new URL(tab.url);
  return `${url.origin}${url.pathname}` === THINGIVERSE_CALLBACK_URL;
}

export const thingiverseHandlers: Partial<Handlers<BackgroundMessages>> = {
  IMPORT_THINGIVERSE_THING: (payload, sender) => importThingiverseThing(senderTabId(sender), payload),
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
