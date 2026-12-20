// Typed runtime messages between the content script/popup and the background. Replies use a
// `{ ok, data } | { ok: false, error }` envelope: `send` returns it, `request` throws on error.

import type { PrinterChoice } from "../adapter/plan.generated";
import type { PrinterRecipe } from "../adapter/printer.generated";
import type { AdaptPlacement, AdaptSettings } from "./adaptSettings";
import type { AdaptTarget } from "./adaptTargets";
import type { Print, QueueImportResult } from "./api";
import type { BubbleLook } from "./bubble";
import type { SeasonalIcon } from "./seasonalMark";
import type { OfflineFeature } from "./storage";
import { t, type Locale } from "./i18n";
import type { Provider } from "./urls";
import type { MANIFESTS, ProviderId, RegionId } from "../providers/index.generated";
import type { MakerworldProfileScope } from "../providers/makerworld/pageData";
import type { PuzzleChallenge } from "../providers/makerworld/pagePuzzle";

export type ExtensionState = {
  configured: boolean;
  disabled: boolean;
  /** "Add to the queue" is on offer: to admins anywhere, to everyone where the instance has `importQueue`. */
  canQueue: boolean;
  /** The instance gives everyone an import queue of their own. False on an older one, where only an admin starts it. */
  importQueue: boolean;
  /** The instance takes the import's "Include supporting files" switch, so the import panels show it. */
  supportingFiles: boolean;
  instanceUrl: string;
  email: string;
  /** Connected by approving Grab in Thingport, not with a saved password. */
  connectedByApproval: boolean;
  /** An approval tab is already open; reopening the popup must not start a second one. */
  pairing: boolean;
  /** Kept across Chrome's host-permission prompt, which dismisses an action popup. */
  pairingInstanceUrl: string;
  /** Work without a Thingport instance. */
  offlineFeatures: Record<OfflineFeature, boolean>;
  /** How the floating bubble on model pages looks and where it sits. */
  bubble: BubbleLook;
  /** The configured catalog, or the browser language resolved to a supported catalog. */
  locale: Locale;
  /** The language picked in the popup; null while it follows the browser. */
  localeChoice: Locale | null;
  /** Where Download adapted's copies go: beside the site's own button, or in the bubble. */
  adaptPlacement: AdaptPlacement;
};

/** One of the user's printers in their Thingport instance (Configuration → Printer there), as it describes it. */
export type ThingportPrinter = {
  id: string;
  brandName: string;
  model: string;
  nozzle: string;
  bed: { shape: "rectangle" | "circle" | "polygon"; x: number; y: number } | null;
  height: number | null;
  extruders: number;
};

/** The slicers and printers the user's Thingport instance has for them, which take the place of Grab's own once
 *  connected. */
export type ThingportAdapt = {
  slicers: string[];
  /** Null on an instance from before printers, which leaves Grab's own in use. */
  printers: ThingportPrinter[] | null;
  /** The printer each slicer's copies are made for; a slicer not listed asks which. */
  slicerPrinters: Record<string, string>;
  /** The slicers whose files the user wants as they are. */
  unadapted: string[];
  /** Set where the instance couldn't be asked now: this is what it said last, and this is why. */
  remembered?: string;
};

/** What Adapt 3MFs goes by: Grab's own settings, and the instance's once connected (`thingport` is null while not
 *  connected; `error` says why an instance that couldn't be asked wasn't, where it has never answered). `instanceUrl`
 *  is empty while not connected. */
export type AdaptView = {
  own: AdaptSettings;
  thingport: ThingportAdapt | { error: string } | null;
  instanceUrl: string;
};

/** What a model page offers: the copies Download adapted makes (shared/adaptTargets.ts), where its button goes, and
 *  the copy last made, which the button makes again. */
export type AdaptOffer = {
  targets: AdaptTarget[];
  placement: AdaptPlacement;
  lastKey: string | null;
  connected: boolean;
};

/** Whether the saved instance URL, email and password still sign in. */
export type Connection =
  | { connected: true }
  | {
      connected: false;
      reason: "credentials" | "unreachable";
      detail: string;
      /** "credentials" then means the connection was removed in Thingport, not a changed password. */
      byApproval?: boolean;
    };

/** Providers whose signed-in user the extension tells the instance, for its Browse tab: those whose lists it finds by
 *  a username rather than a sign-in it holds. */
export type AccountProvider = {
  [K in ProviderId]: (typeof MANIFESTS)[K]["capabilities"]["ownLists"] extends "username" ? K : never;
}[ProviderId];

/** `wanted`: the private collections whose models the instance asked for. `likes`: whether to read
 *  every page of the user's likes this time. */
export type PrintablesPushPlan = { wanted: string[]; likes: boolean };

/** What Grab read on Printables with the user's own login: their collections, private ones
 *  included, their likes, and the models of the private collections the instance asked for. */
export type PrintablesPush = {
  user: { id: string; handle: string };
  collections?: { id: string; name: string; model_count: number; thumbnails: string[]; private: boolean }[];
  likes?: { model_count: number; thumbnails: string[]; ids: string[] };
  listings: Record<string, string[]>;
};

/** The signed-in account's recent imports, as the popup shows them. */
export type RecentImport = {
  printId: string;
  title: string | null;
  url: string;
  /** The provider's own picture, or Thingport's thumbnail as a data URL. */
  image: string | null;
  /** Where it was imported from; null for older entries. */
  provider: Provider | null;
};

/** A model page the user opened on a provider site (see background/recentlyViewed.ts). */
export type ViewedModel = {
  provider: Provider;
  url: string;
  title: string | null;
  /** The provider's own image URL, loaded straight from it. */
  image: string | null;
  viewedAt: number;
};

/** See providers/makerworld/downloadResolver.ts. */
/** `design` is absent when the page data couldn't be trusted to be this model's. */
export type ResolvedDownload = {
  downloadUrl: string;
  instanceId: string | null;
  design?: Record<string, unknown> | null;
};

/** One of a MakerOnline model's files, its link signed on a makeronline.com page; `profile_id` marks a print
 *  profile's 3MF. */
/** `extra`: one of the model's extras, which the instance keeps as a supporting file within its limit. */
export type MakeronlineSignedFile = { url: string; name: string; profile_id: string | null; extra?: boolean };

export type ImportSinglePayload = {
  url: string;
  entries?: string[];
  collectionId?: string | null;
  resolved?: ResolvedDownload | null;
  /** MakerOnline's files, signed by its own page (see providers/makeronline/background.ts). */
  files?: MakeronlineSignedFile[] | null;
  /** A Thingiverse Thing as the user's tab read it, for one the instance isn't shown (providers/thingiverse). */
  thing?: Record<string, unknown> | null;
  title?: string | null;
};

export type QueueImportPayload = {
  url: string;
  collectionId?: string | null;
  scope?: "url" | "designer" | "all";
  title?: string | null;
};

export type MakerworldJob = {
  tabId: number;
  originalUrl: string;
  collectionId: string | null;
  urls: string[];
  index: number;
  /** Models done, a model already in the library that lacked no profile among them: "imported" from before profiles. */
  imported: number;
  total: number;
  awaitingLoad: boolean;
  /** Wait before each model after the first, so a long run stays under MakerWorld's limits. */
  stepDelayMs: number;
  /** When the current model's step may start; its page counts down to it. */
  startAt: number;
  /** MakerWorld wants its puzzle solved: the run waits on this model, its page showing the puzzle, until it's solved or
   *  the user resumes it. */
  paused: boolean;
  /** The file the page got for the step it paused on, once the puzzle was solved: that step imports it rather than ask
   *  MakerWorld again. Used once, and only by that step. */
  handed?: { index: number; profile: number; runId?: string; download: ResolvedDownload } | null;
  /** The models imported so far, for the run's one notification. Missing on a run saved by an older version. */
  printIds?: string[];
  /** Tells this run's steps from those of an earlier run in the same tab. Missing on a run saved by an older version. */
  runId?: string;
  /** Which of each model's print profiles come in. Missing on a run saved by an older version: the page's own. */
  profileScope?: MakerworldProfileScope;
  /** The current model's profiles still to import, each a step of its own after the wait, once its page has said
   *  which it has and the library which it lacks. Null before that. */
  profiles?: { ids: string[]; done: number; total: number } | null;
};

export type MakerworldJobError = { message: string; imported: number; total: number };

/** RESOLVE_MAKERWORLD_*'s error for a CAPTCHA, in English whatever the language: a reply carries nothing but words, and
 *  the guided run tells a CAPTCHA, which pauses it, from the rest by them. */
export const MAKERWORLD_CAPTCHA_REPLY = "MakerWorld wants its CAPTCHA puzzle solved.";

/** IMPORT_SINGLE's error for a job that stopped without finishing. A reply carries nothing but words, so the panel goes
 *  by these to show it as paused rather than failed. */
export const IMPORT_PAUSED = "This import was paused before it finished.";

export type ApiCallPayload = { method: string; path: string; body?: unknown };

/** Every message the background answers, providers' own among them (providers/background.ts): one type, so a page's
 *  `request` checks its payload whichever module handles it. */
export type BackgroundMessages = {
  GET_STATE: { payload: void; result: ExtensionState };
  SAVE_CONFIG: { payload: { instanceUrl: string; email: string; password: string }; result: null };
  SET_DISABLED: { payload: { disabled: boolean }; result: null };
  /** Forgets the Thingport connection. `approvalKept`: still listed in the user's Thingport profile. */
  DISCONNECT: { payload: void; result: { approvalKept: boolean } };
  SET_OFFLINE_FEATURE: { payload: { feature: OfflineFeature; enabled: boolean }; result: null };
  /** Changes the floating bubble's style, its place, or both. */
  SET_BUBBLE: { payload: Partial<BubbleLook>; result: null };
  /** Changes the extension's language; null follows the browser's. */
  SET_LOCALE: { payload: { locale: Locale | null }; result: null };
  /** Adapt 3MFs' settings, the Thingport instance's slicers and printers among them once connected. */
  GET_ADAPT_SETTINGS: { payload: void; result: AdaptView };
  /** Changes Grab's own Adapt 3MFs settings, and gives them back as stored. */
  SET_ADAPT_SETTINGS: { payload: Partial<AdaptSettings>; result: AdaptSettings };
  /** On a model page: the copies Download adapted makes, and where its button goes. */
  GET_ADAPT_OFFER: { payload: void; result: AdaptOffer };
  /** The copy last made, which the button then makes by default. */
  SET_ADAPT_LAST: { payload: { key: string }; result: null };
  /** What a copy for a printer names in a slicer, from Grab's printer catalogue; null where it has nothing for them. */
  GET_PRINTER_RECIPE: {
    payload: { slicer: string; printerId: string; nozzle: string };
    result: { choice: PrinterChoice; recipe: PrinterRecipe } | null;
  };
  /** Opens the popup at Adapt 3MFs' settings, or the same page in a tab where the browser won't open the popup. */
  OPEN_ADAPT_SETTINGS: { payload: void; result: "popup" | "tab" };
  /** Whether the instance at this address can pair by approval; null when it can't be asked. */
  PROBE_PAIRING: { payload: { instanceUrl: string }; result: boolean | null };
  /** Continues the pairing intent saved before the browser's host-permission prompt. */
  RESUME_PAIRING: { payload: void; result: null };
  GET_RECENT_IMPORTS: { payload: void; result: RecentImport[] };
  /** Today's edition of the icon, for the floating icon; null on an ordinary day. */
  GET_SEASONAL_ICON: { payload: void; result: SeasonalIcon | null };
  /** The provider is read from the address. */
  RECORD_VIEWED_MODEL: { payload: Pick<ViewedModel, "url" | "title" | "image">; result: null };
  GET_RECENTLY_VIEWED: { payload: void; result: ViewedModel[] };
  CLEAR_RECENTLY_VIEWED: { payload: void; result: null };
  CHECK_CONNECTION: { payload: void; result: Connection };
  /** Printables' session token, which the page itself can't read. Null when signed out. */
  GET_PRINTABLES_TOKEN: { payload: void; result: string | null };
  /** The token Thingiverse sent the browser back with, from a sign-in the user started in Thingport with their own
   *  app: handed to the instance, which takes it only for that sign-in, then the tab closes. */
  SAVE_THINGIVERSE_SIGN_IN: { payload: { token: string; state: string }; result: { account: string | null } };
  /** Who the user is signed in as on a provider, read from its pages. */
  REPORT_PROVIDER_ACCOUNT: { payload: { provider: AccountProvider; value: string }; result: null };
  /** On a provider's page: send its sign-in on, if it changed. Says who's signed in there, where its cookies tell.
   *  `region`: the provider's site the page is on, where it has several with accounts of their own. */
  SYNC_PROVIDER_SESSION: {
    payload: { provider: Provider; region?: RegionId | null };
    result: { userId: string | null };
  };
  /** On a MakerOnline model page: get its files signed there, then import it. */
  IMPORT_MAKERONLINE_MODEL: {
    payload: { url: string; scope: "url" | "designer" | "all"; collectionId: string | null; title: string | null };
    result: Print | null;
  };
  /** On any MakerOnline page: import what waits on the instance for Grab. How many came in. */
  RUN_MAKERONLINE_WAITING: { payload: void; result: number };
  /** On a MakerOnline model page, for Download adapted: one 3MF's link, signed in the page as its own Download does.
   *  `fileType` 2 is a print profile, `id` its id; 1 is a model file, `id` the model's. */
  SIGN_MAKERONLINE_FILE: { payload: { key: string; fileType: 1 | 2; id: number; name: string }; result: string };
  /** On a MakerOnline model page: keep the print profile and model file it picks on <html> (providers/makeronline/
   *  pick.ts) as they change. False while the page's store isn't there yet. */
  WATCH_MAKERONLINE_PICK: { payload: void; result: boolean };
  /** On an OwlCAD model page: export it in OwlCAD's editor, then import it. A library part needs no export, and is
   *  imported as any link is. */
  IMPORT_OWLCAD_MODEL: {
    payload: { url: string; collectionId: string | null; title: string | null };
    result: Print | null;
  };
  /** On any OwlCAD page: export and import the CAD projects waiting on the instance. How many came in. */
  RUN_OWLCAD_WAITING: { payload: void; result: number };
  /** What to read on Printables now, or null when it isn't time to read anything. */
  /** `now`: skip the hourly wait, e.g. right after a private collection's sync was turned on. */
  PRINTABLES_PUSH_DUE: { payload: { now?: boolean }; result: PrintablesPushPlan | null };
  PUSH_PRINTABLES: { payload: PrintablesPush; result: null };
  OPEN_SETUP: { payload: void; result: "popup" | "tab" };
  SET_TAB_ICON_STATE: { payload: { active: boolean }; result: null };
  /** From a provider's page: this tab is on that provider's site (see background/providerTab.ts). */
  NOTE_PROVIDER_TAB: { payload: { provider: Provider }; result: null };
  /** The provider whose site a tab is on, as its page reported; the popup asks for the active tab's. */
  GET_TAB_PROVIDER: { payload: { tabId: number }; result: Provider | null };
  API_CALL: { payload: ApiCallPayload; result: unknown };
  IMPORT_SINGLE: { payload: ImportSinglePayload; result: Print | null };
  /** IMPORT_SINGLE for a Thingiverse Thing, which an NSFW one needs read in the sender's tab. */
  IMPORT_THINGIVERSE_THING: { payload: ImportSinglePayload; result: Print | null };
  QUEUE_IMPORT: { payload: QueueImportPayload; result: QueueImportResult };
  START_MAKERWORLD_COLLECTION_JOB: {
    payload: {
      urls: string[];
      collectionId: string | null;
      originalUrl: string;
      stepDelayMs: number;
      profileScope: MakerworldProfileScope;
    };
    result: null;
  };
  ABORT_MAKERWORLD_COLLECTION_JOB: { payload: void; result: null };
  /** `resolved`: the paused step's file, which the page got with the puzzle's answer. Without it the page is loaded
   *  again and the step asks anew. */
  /** `step`: the step the page resumes (makerworldStepKey); one the run has moved on from is ignored. */
  RESUME_MAKERWORLD_JOB: { payload: { resolved?: ResolvedDownload | null; step?: string }; result: null };
  /** Opens MakerWorld's own puzzle in the page that asks, for a request MakerWorld refused; true when it opened. The
   *  answer comes to the page itself, on `eventName`. */
  SHOW_MAKERWORLD_PUZZLE: { payload: { challenge: PuzzleChallenge; eventName: string }; result: boolean };
  MAKERWORLD_JOB_STEP_DUE: { payload: void; result: null };
  FORCE_ADVANCE_MAKERWORLD_JOB: { payload: void; result: null };
  ARM_DOWNLOAD_CAPTURE: { payload: void; result: null };
  AWAIT_DOWNLOAD_CAPTURE: { payload: void; result: string | null };
  DISARM_DOWNLOAD_CAPTURE: { payload: void; result: null };
  GET_MAKERWORLD_JOB: { payload: void; result: { job: MakerworldJob | null; error: MakerworldJobError | null } };
};

export type ContentMessages = {
  RESOLVE_MAKERWORLD_DOWNLOAD_URL: { payload: void; result: ResolvedDownload | null };
  /** The page's print profiles a scope brings, its selected one first. Null when the page can't say. */
  READ_MAKERWORLD_PROFILES: { payload: { scope: MakerworldProfileScope }; result: string[] | null };
  /** Selects the profile on the page and downloads it with the page's own button. */
  RESOLVE_MAKERWORLD_PROFILE_DOWNLOAD: { payload: { instanceId: string }; result: ResolvedDownload | null };
  /** The guided import paused on this page; it re-renders. */
  MAKERWORLD_JOB_UPDATED: { payload: void; result: null };
};

type AnyMessages = Record<string, { payload: unknown; result: unknown }>;
export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };
type Envelope<M extends AnyMessages, K extends keyof M> = { type: K; payload: M[K]["payload"] };
type PayloadArgs<P> = [P] extends [void] ? [] : [P];

export type BackgroundType = keyof BackgroundMessages;
export type BackgroundResult<K extends BackgroundType> = BackgroundMessages[K]["result"];

export function send<K extends BackgroundType>(
  type: K,
  ...payload: PayloadArgs<BackgroundMessages[K]["payload"]>
): Promise<Reply<BackgroundResult<K>>> {
  const message: Envelope<BackgroundMessages, K> = { type, payload: payload[0] as BackgroundMessages[K]["payload"] };
  return chrome.runtime.sendMessage(message);
}

export async function request<K extends BackgroundType>(
  type: K,
  ...payload: PayloadArgs<BackgroundMessages[K]["payload"]>
): Promise<BackgroundResult<K>> {
  const reply = await send(type, ...payload);
  if (!reply) throw new Error(t("backgroundUnavailable"));
  if (!reply.ok) throw new Error(reply.error);
  return reply.data;
}

export async function sendToTab<K extends keyof ContentMessages>(
  tabId: number,
  type: K,
  ...payload: PayloadArgs<ContentMessages[K]["payload"]>
): Promise<Reply<ContentMessages[K]["result"]> | undefined> {
  return chrome.tabs.sendMessage(tabId, { type, payload: payload[0] });
}

type Handler<M extends AnyMessages, K extends keyof M> = (
  payload: M[K]["payload"],
  sender: chrome.runtime.MessageSender,
) => Promise<M[K]["result"]> | M[K]["result"];
export type Handlers<M extends AnyMessages> = { [K in keyof M]: Handler<M, K> };

/** The tab a message came from, for an action only a page can ask for. */
export function senderTabId(sender: chrome.runtime.MessageSender): number {
  if (!sender.tab?.id) throw new Error("This action is only available from a page");
  return sender.tab.id;
}

/** Message types not in `handlers` are left for other listeners. */
export function listen<M extends AnyMessages>(handlers: Partial<Handlers<M>>): void {
  chrome.runtime.onMessage.addListener((message: { type?: string; payload?: unknown }, sender, sendResponse) => {
    const handler = message && typeof message.type === "string" ? handlers[message.type as keyof M] : undefined;
    if (!handler) return undefined;
    Promise.resolve()
      .then(() => handler(message.payload as never, sender))
      .then(
        (data) => sendResponse({ ok: true, data }),
        (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    return true; // keep the channel open for the async sendResponse above
  });
}
