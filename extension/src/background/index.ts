// Background entry point (service worker in Chrome/Edge, event page in Firefox). Owns config, auth
// and every request to the Thingport instance.

import { listen, senderTabId, type BackgroundMessages } from "../shared/messages";
import { LEGACY_SESSION_KEYS, STORAGE_KEYS } from "../shared/storage";
import {
  carryAdaptPicks,
  getAdaptOffer,
  getAdaptView,
  openAdaptSettings,
  printerRecipeFor,
  setAdaptLast,
  setAdaptSettings,
} from "./adaptSettings";
import { apiCall, checkConnection, disconnect, probePairing } from "./api";
import { getState, saveConfig, setBubble, setDisabled, setLocale, setOfflineFeature } from "./config";
import { armDownloadCapture, awaitDownloadCapture, disarmDownloadCapture } from "./downloadCapture";
import { importSingle, queueImport } from "./importJobs";
import {
  onProviderAlarm,
  onProvidersWake,
  onProviderTabClosed,
  onProviderTabLoaded,
  PROVIDER_HANDLERS,
} from "../providers/background";
import { reportProviderAccount } from "./providerAccounts";
import { getRecentImports } from "./recentImports";
import { seasonalIcon } from "../shared/seasonalIcon";
import { clearRecentlyViewed, getRecentlyViewed, recordViewedModel } from "./recentlyViewed";
import { syncSession } from "./sessionSync";
import {
  PAIRING_ALARM,
  onPairingStorageChanged,
  onPairingTabClosed,
  onPairingTabUrl,
  resumePairingIntent,
  watchPendingPairing,
} from "./pairing";
import { openSetup } from "./setup";
import {
  forgetProviderTab,
  forgetProviderTabs,
  getTabProvider,
  noteProviderTab,
  onProviderTabUrl,
} from "./providerTab";
import { setTabIconState } from "./tabIcon";
import { injectIntoOpenTabs, OPTIONAL_SITES, siteEnabled, syncSiteScripts } from "../shared/optionalSites";

listen<BackgroundMessages>({
  GET_STATE: () => getState(),
  SAVE_CONFIG: async (payload) => {
    await saveConfig(payload);
    void carryAdaptPicks();
    return null;
  },
  SET_DISABLED: ({ disabled }) => setDisabled(disabled),
  DISCONNECT: () => disconnect(),
  SET_OFFLINE_FEATURE: ({ feature, enabled }) => setOfflineFeature(feature, enabled),
  SET_BUBBLE: (pick) => setBubble(pick),
  SET_LOCALE: ({ locale }) => setLocale(locale),
  GET_ADAPT_SETTINGS: () => getAdaptView(),
  SET_ADAPT_SETTINGS: (change) => setAdaptSettings(change),
  GET_ADAPT_OFFER: () => getAdaptOffer(),
  SET_ADAPT_LAST: ({ key }) => setAdaptLast(key),
  GET_PRINTER_RECIPE: ({ slicer, printerId, nozzle }) => printerRecipeFor(slicer, printerId, nozzle),
  OPEN_ADAPT_SETTINGS: () => openAdaptSettings(),
  RESUME_PAIRING: () => resumePairingIntent(true),
  PROBE_PAIRING: ({ instanceUrl }) => probePairing(instanceUrl),
  GET_RECENT_IMPORTS: () => getRecentImports(),
  GET_SEASONAL_ICON: () => seasonalIcon(),
  RECORD_VIEWED_MODEL: (model) => recordViewedModel(model),
  GET_RECENTLY_VIEWED: () => getRecentlyViewed(),
  CLEAR_RECENTLY_VIEWED: () => clearRecentlyViewed(),
  CHECK_CONNECTION: () => checkConnection(),
  REPORT_PROVIDER_ACCOUNT: ({ provider, value }) => reportProviderAccount(provider, value),
  SYNC_PROVIDER_SESSION: ({ provider, region }) => syncSession(provider, region ?? null),
  OPEN_SETUP: (_payload, sender) => openSetup(sender.tab?.id),
  SET_TAB_ICON_STATE: ({ active }, sender) => setTabIconState(senderTabId(sender), active),
  NOTE_PROVIDER_TAB: ({ provider }, sender) => noteProviderTab(provider, senderTabId(sender)),
  GET_TAB_PROVIDER: ({ tabId }) => getTabProvider(tabId),
  API_CALL: ({ method, path, body }) => apiCall(method, path, body),
  IMPORT_SINGLE: (payload) => importSingle(payload),
  QUEUE_IMPORT: (payload) => queueImport(payload),
  ARM_DOWNLOAD_CAPTURE: () => armDownloadCapture(),
  AWAIT_DOWNLOAD_CAPTURE: () => awaitDownloadCapture(),
  DISARM_DOWNLOAD_CAPTURE: () => disarmDownloadCapture(),
  ...PROVIDER_HANDLERS,
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // The approval tab's #fragment changing is how Thingport hands back the code; the url is visible because the
  // instance's host permission was granted first.
  void onPairingTabUrl(tabId, changeInfo.url ?? (changeInfo.status === "complete" ? tab.url : undefined));
  // Per-tab icon overrides persist, so reset on every new navigation; the content script re-asserts it. The tab's
  // provider note goes by the new address instead: a site's own links fire this without loading a document, so no
  // content script runs afterwards to report the site again (see providerTab.ts).
  if (changeInfo.status === "loading") {
    void setTabIconState(tabId, false);
    void onProviderTabUrl(tabId, changeInfo.url);
  }
  if (changeInfo.status === "complete") onProviderTabLoaded(tabId);
});

// Before the user reaches a provider page, so the toolbar badge already shows a broken connection.
chrome.runtime.onStartup.addListener(() => {
  void checkConnection();
  void forgetProviderTabs();
  // Tab ids start over with the browser, so an approval tab from the last session can't be finished or told apart.
  void chrome.storage.local.remove(STORAGE_KEYS.pendingPairing);
});
chrome.runtime.onInstalled.addListener(() => {
  void checkConnection();
  void chrome.storage.local.remove(LEGACY_SESSION_KEYS);
});

// Optional sites: on every wake (a Firefox event page loses its registrations with the browser session), and
// whenever access is granted or taken back, from the popup or the browser's own settings. Tabs already open on a
// site get Grab straight away; it doesn't run twice in one.
void syncSiteScripts();
chrome.permissions.onAdded.addListener(() => {
  void resumePairingIntent().catch(() => undefined);
  void syncSiteScripts().then(async () => {
    for (const site of OPTIONAL_SITES) if (await siteEnabled(site)) await injectIntoOpenTabs(site);
  });
  onProvidersWake();
});

// The popup starts the durable write and permission request together to preserve the user gesture. Whichever
// browser event arrives second resumes the intent; the pairing module serializes the two attempts.
chrome.storage.onChanged.addListener(onPairingStorageChanged);
chrome.permissions.onRemoved.addListener(() => {
  void syncSiteScripts();
  onProvidersWake();
});

onProvidersWake();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === PAIRING_ALARM) void watchPendingPairing().catch(() => undefined);
  else onProviderAlarm(alarm.name);
});
// A pairing still waiting when the background wakes (Safari stops it while the user approves): look at its tab again.
void watchPendingPairing().catch(() => undefined);

chrome.tabs.onRemoved.addListener((tabId) => {
  onProviderTabClosed(tabId);
  void onPairingTabClosed(tabId);
  void forgetProviderTab(tabId);
});
