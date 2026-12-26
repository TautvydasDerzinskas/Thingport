// Connecting to Thingport by approval instead of a saved password, for people who sign in through single sign-on.
// Grab opens Thingport's approval page with the hash of a secret it keeps; once the user approves, the page puts a
// code in its #fragment. Grab sees that on the tab (it has the instance's host permission), trades the code and
// the secret for a connection token, and closes the tab. The code is worthless without the secret.
//
// Chrome, Edge and Firefox report the fragment through tabs.onUpdated. Safari doesn't (27.2 sends no update for a
// fragment-only change), so while a pairing waits Grab also looks at the tab itself (watchPendingPairing).

import type { LoginResult } from "../shared/api";
import {
  STORAGE_KEYS,
  apiUrl,
  normalizeInstanceUrl,
  pairingFresh,
  type PairingIntent,
  type PendingPairing,
} from "../shared/storage";
import { fetchInstance, storeApprovedConnection } from "./api";
import { getStoredConfig } from "./config";
import { carryAdaptPicks } from "./adaptSettings";
import { backgroundText } from "./localize";
import { instanceErrorText } from "./instanceErrors";

let resuming: Promise<null> | null = null;
let rerunRequested = false;
let rerunRetries = false;
const claimingTabs = new Set<number>();

// Looks at the approval tab every WATCH_MS while the background is awake, and on the alarm once the browser stops
// it. A page that doesn't answer the script reading its address (still navigating, say) is given READ_TIMEOUT_MS.
export const PAIRING_ALARM = "pairing-watch";
const WATCH_MS = 2000;
const READ_TIMEOUT_MS = 3000;
let watchTimer: ReturnType<typeof setTimeout> | undefined;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** e.g. "Chrome on macOS", so the user can tell their browsers apart in Thingport. */
export function browserName(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : // Every Chromium browser's agent says Safari too, so only once those are ruled out.
            /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /iPhone|iPod/.test(ua)
    ? "iOS"
    : /iPad/.test(ua)
      ? "iPadOS"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Android/.test(ua)
              ? "Android"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  return os ? `${browser} on ${os}` : browser;
}

export async function startPairing(rawInstanceUrl: string): Promise<null> {
  const instanceUrl = normalizeInstanceUrl(rawInstanceUrl);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const page = new URL(`${instanceUrl}/connect-grab`);
  page.searchParams.set("challenge", challenge);
  page.searchParams.set("name", browserName());
  // The pending secret must be durable before the approval page can answer.
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  if (tab.id == null) throw new Error(await backgroundText("couldNotOpenThingportTab"));
  const pending: PendingPairing = { instanceUrl, verifier, tabId: tab.id, startedAt: Date.now() };
  await chrome.storage.local.set({ [STORAGE_KEYS.pendingPairing]: pending });
  try {
    await chrome.tabs.update(tab.id, { url: page.href, active: true });
  } catch (error) {
    await chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
    await chrome.tabs.remove(tab.id).catch(() => undefined);
    throw error;
  }
  void watchPendingPairing();
  return null;
}

/** Resumes after Chrome's permission prompt, even when that prompt destroyed the popup that started it. `retry` is
 *  for the popup's pair button only: it may try again an intent whose tab couldn't be opened, where a browser event
 *  may not, since putting that intent back is itself a storage event. */
export function resumePairingIntent(retry = false): Promise<null> {
  if (resuming) {
    // A permission event can arrive after the active attempt read the old permission state.
    rerunRequested = true;
    rerunRetries ||= retry;
    return resuming;
  }
  resuming = (async () => {
    let retrying = retry;
    // The last attempt that tried a tab decides the answer; a failed one doesn't cost a newer request its pass.
    let failure: { error: unknown } | null = null;
    do {
      rerunRequested = false;
      try {
        if (await attemptPairingIntentResume(retrying)) failure = null;
      } catch (error) {
        failure = { error };
      }
      retrying = rerunRetries;
      rerunRetries = false;
    } while (rerunRequested);
    if (failure) throw failure.error;
    return null;
  })().finally(() => {
    resuming = null;
    rerunRequested = false;
    rerunRetries = false;
  });
  return resuming;
}

/** For chrome.storage.onChanged: the popup saved a new intent before its permission prompt. One put back after a
 *  failure is this module's own write, not a request. */
export function onPairingStorageChanged(changes: Record<string, chrome.storage.StorageChange>, area: string): void {
  const intent = changes[STORAGE_KEYS.pairingIntent]?.newValue as PairingIntent | undefined;
  if (area === "local" && intent && !intent.failed) void resumePairingIntent().catch(() => undefined);
}

async function storedIntent(): Promise<PairingIntent | undefined> {
  return (await getStoredConfig()).pairingIntent;
}

/** True once it has tried to open the approval tab. */
async function attemptPairingIntentResume(retry: boolean): Promise<boolean> {
  const config = await getStoredConfig();
  const intent = config.pairingIntent;
  if (!intent) return false;
  if (!pairingFresh(intent)) {
    await chrome.storage.local.remove(STORAGE_KEYS.pairingIntent);
    return false;
  }
  if (intent.failed && !retry) return false;
  if (pairingFresh(config.pendingPairing)) {
    await chrome.storage.local.remove(STORAGE_KEYS.pairingIntent);
    return false;
  }
  const origin = new URL(normalizeInstanceUrl(intent.instanceUrl)).origin;
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) return false;
  // An address the popup saved during that check is newer: its own storage event resumes it.
  const current = await storedIntent();
  if (current?.startedAt !== intent.startedAt || current.instanceUrl !== intent.instanceUrl) return false;
  // Consume before opening the tab: permission and storage events can both ask to resume.
  await chrome.storage.local.remove(STORAGE_KEYS.pairingIntent);
  try {
    await startPairing(intent.instanceUrl);
    return true;
  } catch (error) {
    // Keep the address for a retry instead of dropping the user's input on another transient browser failure, unless
    // the popup has saved a newer one meanwhile.
    if (!(await storedIntent())) {
      await chrome.storage.local.set({ [STORAGE_KEYS.pairingIntent]: { ...intent, failed: true } });
    }
    throw error;
  }
}

async function claim(pending: PendingPairing, code: string): Promise<void> {
  const res = await fetchInstance(apiUrl(pending.instanceUrl, "/grab/pairings/claim"), {
    method: "POST",
    headers: { "X-Thingport-Client": "grab", "Content-Type": "application/json" },
    body: JSON.stringify({ code, verifier: pending.verifier }),
  });
  if (!res.ok) throw new Error(await instanceErrorText(res));
  const data = (await res.json()) as LoginResult & { connection_token: string };
  await storeApprovedConnection(pending.instanceUrl, data.connection_token, data);
}

/** Watches the approval tab: a code in its #fragment finishes the connection, a cancel drops it. */
export async function onPairingTabUrl(tabId: number, url: string | undefined): Promise<void> {
  if (!url) return;
  if (claimingTabs.has(tabId)) return;
  const { pendingPairing: pending } = await getStoredConfig();
  if (!pending || pending.tabId !== tabId) return;
  if (!pairingFresh(pending)) {
    await chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
    return;
  }
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return;
  }
  // Only the instance's own approval page; signing in on the way passes through other pages and sites.
  if (page.origin !== new URL(pending.instanceUrl).origin || page.pathname !== "/connect-grab") return;
  const fragment = new URLSearchParams(page.hash.slice(1));
  if (fragment.get("grab_cancelled")) {
    await chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
    return;
  }
  const code = fragment.get("grab_code");
  if (!code || claimingTabs.has(tabId)) return;
  // Chrome can report the same fragment through both its URL and completed-load updates. Claim ownership before
  // the first await so two handlers that already read the same pending value cannot both exchange the code.
  claimingTabs.add(tabId);
  try {
    // Kept until then, so the popup still shows a pairing under way and can't start another: storing the connection
    // forgets it.
    await claim(pending, code);
    void carryAdaptPicks();
    await chrome.tabs.remove(tabId).catch(() => undefined);
  } catch (err) {
    await forgetPairing(pending).catch(() => undefined);
    const error = new URL(`${pending.instanceUrl}/connect-grab`);
    error.searchParams.set("error", err instanceof Error ? err.message : String(err));
    await chrome.tabs.update(tabId, { url: error.href }).catch(() => undefined);
  } finally {
    claimingTabs.delete(tabId);
  }
}

/** This pairing only: its tab may have been closed during the claim, and another one started since. */
async function forgetPairing(pending: PendingPairing): Promise<void> {
  const { pendingPairing: current } = await getStoredConfig();
  if (current?.verifier === pending.verifier) await chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
}

export async function onPairingTabClosed(tabId: number): Promise<void> {
  const { pendingPairing: pending } = await getStoredConfig();
  if (pending?.tabId === tabId) await chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
}

/** Looks at a waiting pairing's tab, for browsers that don't report its #fragment (Safari), and keeps looking until
 *  the pairing ends: run on each wake of the background, then by its own timer and PAIRING_ALARM. Where the browser
 *  does report it, onPairingTabUrl's guard keeps the code claimed once. */
export async function watchPendingPairing(): Promise<void> {
  clearTimeout(watchTimer);
  watchTimer = undefined;
  const { pendingPairing: pending } = await getStoredConfig();
  if (!pairingFresh(pending)) {
    await chrome.alarms.clear(PAIRING_ALARM);
    return;
  }
  // Created again on every look, so it fires only once the timer has stopped with the background.
  await chrome.alarms.create(PAIRING_ALARM, { periodInMinutes: 0.5 });
  const url = await approvalTabUrl(pending);
  if (url) await onPairingTabUrl(pending.tabId, url);
  // One timer however many looks ran at once.
  watchTimer ??= setTimeout(() => void watchPendingPairing().catch(() => undefined), WATCH_MS);
}

/** The approval tab's address, #fragment included. Safari may report it without the fragment, or not at all, so then
 *  the page is asked, and answers only if it is the instance's approval page: no other page's address is read
 *  (PRIVACY.md). A tab the browser says is on another site, which a stale tab id may point at, isn't asked. */
async function approvalTabUrl({ tabId, instanceUrl }: PendingPairing): Promise<string | undefined> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.status !== "complete") return undefined;
  const origin = new URL(instanceUrl).origin;
  if (tab.url && new URL(tab.url).origin !== origin) return undefined;
  if (tab.url?.includes("#")) return tab.url;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const [read] = await Promise.race([
      chrome.scripting.executeScript({
        target: { tabId },
        func: (instanceOrigin: string) =>
          location.origin === instanceOrigin && location.pathname === "/connect-grab" ? location.href : null,
        args: [origin],
      }),
      new Promise<never>((_, reject) => (timeout = setTimeout(() => reject(new Error("no answer")), READ_TIMEOUT_MS))),
    ]);
    return typeof read?.result === "string" ? read.result : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}
