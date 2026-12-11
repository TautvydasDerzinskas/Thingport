// Every fetch to the Thingport instance goes through here, so auth (including silent re-login) and
// the instance URL live in one place. The host permission granted at setup bypasses CORS.

import type { LoginResult } from "../shared/api";
import type { Connection } from "../shared/messages";
import { STORAGE_KEYS, apiUrl, normalizeInstanceUrl } from "../shared/storage";
import { isMakerworldUrl } from "../shared/urls";
import { getStoredConfig, isConfigured, type ConfiguredConfig } from "./config";
import { getLiveMakerworldCookie, maybeSyncMakerworldCookie } from "../providers/makerworld/cookie";
import { backgroundText } from "./localize";
import { instanceErrorText, proxyErrorText, thingportDetail } from "./instanceErrors";

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

// The instance never asks the extension for a captcha (see captchaService.ts).
const CLIENT_HEADERS = { "X-Thingport-Client": "grab" };

type Credentials = Pick<ConfiguredConfig, "instanceUrl" | "email" | "password" | "connectionToken">;

/** The instance answered a call with an error status, its own message as the message, and its code for why where it
 *  gave one. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The instance turned the saved email/password down (401/403), as opposed to not answering. */
export class LoginRejectedError extends Error {
  /** The instance's own message, without advice added for where it's shown. */
  constructor(
    message: string,
    readonly detail = message,
  ) {
    super(message);
  }
}

// A JWT outlives a password change, so only signing in proves the saved password still works.
const CONNECTION_RECHECK_MS = 10 * 60 * 1000;

const isRedirect = (res: Response) => res.type === "opaqueredirect" || [301, 302, 303, 307, 308].includes(res.status);

// http:// origins a reverse proxy was seen upgrading to https:// on the same host, so later requests go there directly.
const httpsUpgrades = new Map<string, string>();

/** Where an http:// URL ends up, asked without anything secret; the https:// origin when that's all the redirect does.
 *  A browser only shows a redirect's target by following it, so this may GET other hosts too, without credentials,
 *  using nothing but the final URL. */
async function httpsUpgradeOf(url: URL, signal: RequestInit["signal"]): Promise<string | null> {
  if (url.protocol !== "http:") return null;
  const probe = await fetch(url.href, { method: "GET", redirect: "follow", credentials: "omit", signal }).catch(
    () => null,
  );
  await probe?.body?.cancel().catch(() => undefined);
  signal?.throwIfAborted();
  if (!probe?.redirected || !probe.url) return null;
  const final = new URL(probe.url);
  const same = final.protocol === "https:" && final.hostname === url.hostname && final.pathname === url.pathname;
  return same ? final.origin : null;
}

/** A provider session or Thingport token must not be replayed to a redirect target. The one redirect followed is a
 *  reverse proxy upgrading http:// to https:// on the same host and path, found out without the credentials. */
export async function fetchInstance(url: string, init: RequestInit): Promise<Response> {
  const target = new URL(url);
  const upgraded = httpsUpgrades.get(target.origin);
  if (upgraded) return fetchUpgraded(target, upgraded, init);
  // Browsers hide redirect targets behind opaqueredirect, even for same-origin redirects.
  const res = await fetch(url, { ...init, redirect: "manual" });
  if (!isRedirect(res)) return res;
  await res.body?.cancel().catch(() => undefined);
  init.signal?.throwIfAborted();
  const origin = await httpsUpgradeOf(target, init.signal);
  if (!origin) throw await redirectError();
  httpsUpgrades.set(target.origin, origin);
  return fetchUpgraded(target, origin, init);
}

function fetchUpgraded(target: URL, origin: string, init: RequestInit): Promise<Response> {
  init.signal?.throwIfAborted();
  const upgraded = new URL(origin);
  // Assign the path as data: resolving a leading // as a relative URL would replace the verified host.
  upgraded.pathname = target.pathname;
  upgraded.search = target.search;
  return fetchInstanceOnce(upgraded.href, init).catch(async (err: unknown) => {
    init.signal?.throwIfAborted();
    // The next request asks the configured address again, in case the upgrade is gone.
    httpsUpgrades.delete(target.origin);
    // Typically a connection made before Grab asked for the https:// origin as well: it may not reach it yet.
    if (err instanceof TypeError) {
      throw new Error(await backgroundText("thingportRedirectsTo", { origin }));
    }
    throw err;
  });
}

async function fetchInstanceOnce(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...init, redirect: "manual" });
  if (!isRedirect(res)) return res;
  await res.body?.cancel().catch(() => undefined);
  throw await redirectError();
}

const redirectError = async () => new Error(await backgroundText("thingportCredentialRedirect"));

/** Mirrored on the toolbar icon, so a broken connection shows before the user reaches a provider. */
function setConnectionBadge(connected: boolean): void {
  void chrome.action.setBadgeText({ text: connected ? "" : "!" }).catch(() => undefined);
  if (!connected) void chrome.action.setBadgeBackgroundColor({ color: "#d32f2f" }).catch(() => undefined);
}

const HEALTH_TIMEOUT_MS = 4000;

type HealthFlags = { importQueue: boolean; supportingFiles: boolean };

/** What the instance's public health check says. Null when there's nothing to go by: no answer, or not one from a
 *  running Thingport (an error, a proxy's page), which is no sign of what the instance can do. */
async function askHealthFlags(instanceUrl: string): Promise<HealthFlags | null> {
  try {
    const res = await fetch(apiUrl(instanceUrl, "/health"), { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const health = (await res.json()) as { import_queue?: boolean; import_supporting_files?: boolean } | null;
    return health
      ? { importQueue: health.import_queue === true, supportingFiles: health.import_supporting_files === true }
      : null;
  } catch {
    return null;
  }
}

/** Whether the instance can approve Grab instead of taking a password. Null when it can't be asked: unreachable, or
 *  an address still being typed. Its health check answers any origin, so this works before access is granted. */
export async function probePairing(rawInstanceUrl: string): Promise<boolean | null> {
  try {
    const res = await fetch(apiUrl(normalizeInstanceUrl(rawInstanceUrl), "/health"), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    // An error, say a proxy's with a JSON body of its own, says nothing of what the instance can do.
    if (!res.ok) return null;
    const health = (await res.json()) as { grab_pairing?: boolean } | null;
    return health ? health.grab_pairing === true : null;
  } catch {
    return null;
  }
}

let latestLearning = 0;

/** Learns what the instance's health check says it offers: an import queue for everyone, and the import's "Include
 *  supporting files" switch. An answer without a flag means an older instance. No answer keeps what's known, unless
 *  `knownFor` says that was about another instance. Only the latest call writes, so a late answer from an instance
 *  since left can't overwrite this one's; the stored URL can't tell, as a sign-in gets here before it's saved. Never
 *  throws: a sign-in can't fail over this. */
export async function learnHealthFlags(instanceUrl: string, knownFor: string | undefined): Promise<void> {
  const learning = ++latestLearning;
  const answer = await askHealthFlags(instanceUrl);
  try {
    const stored = await getStoredConfig();
    if (learning !== latestLearning) return;
    for (const key of ["importQueue", "supportingFiles"] as const) {
      const value = answer ? answer[key] : knownFor === instanceUrl ? stored[key] : undefined;
      // A config key, like isAdmin: rewriting it re-initializes every open provider tab.
      if (value === stored[key]) continue;
      await (value === undefined
        ? chrome.storage.local.remove(STORAGE_KEYS[key])
        : chrome.storage.local.set({ [key]: value }));
    }
  } catch {}
}

/** The import's "Include supporting files" switch, for an instance that takes it: the last choice made in a panel, or
 *  on. Nothing for an older one, whose limit decides as it always has. */
export async function supportingFilesField(): Promise<{ include_supporting_files?: boolean }> {
  const { supportingFiles, includeSupportingFiles } = await getStoredConfig();
  return supportingFiles ? { include_supporting_files: includeSupportingFiles ?? true } : {};
}

/** Also called once on a 401, so a password change doesn't require reopening the popup. A connection made by
 *  approval trades its token for a session instead. */
export async function loginAndStoreToken(credentials: Credentials): Promise<string> {
  const res = await fetchInstance(
    apiUrl(credentials.instanceUrl, credentials.connectionToken ? "/grab/session" : "/login"),
    {
      method: "POST",
      headers: { ...CLIENT_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(
        credentials.connectionToken
          ? { connection_token: credentials.connectionToken }
          : { email: credentials.email, password: credentials.password },
      ),
    },
  );
  if (!res.ok) {
    const detail = await thingportDetail(res);
    // Only Thingport's own refusal is about the credentials: a sign-in page in front of it turns everyone away.
    if (detail && (res.status === 401 || res.status === 403)) throw new LoginRejectedError(detail);
    throw new Error(detail ?? (await proxyErrorText(res.status)));
  }
  const data = (await res.json()) as LoginResult;
  const tokenExpiresAt = Date.now() + data.expires_in * 1000;
  const isAdmin = data.user?.role === "ADMIN";
  // isAdmin is a config key: rewriting it re-initializes every open provider tab.
  const stored = await getStoredConfig();
  await chrome.storage.local.set({
    token: data.token,
    tokenExpiresAt,
    loginVerifiedAt: Date.now(),
    ...(stored.isAdmin === isAdmin ? {} : { isAdmin }),
  });
  setConnectionBadge(true);
  await learnHealthFlags(credentials.instanceUrl, stored.instanceUrl);
  return data.token;
}

/** Stores what a connection by approval was given, replacing any saved password. */
export async function storeApprovedConnection(
  instanceUrl: string,
  connectionToken: string,
  data: LoginResult,
): Promise<void> {
  const { instanceUrl: knownFor } = await getStoredConfig();
  await chrome.storage.local.set({
    instanceUrl,
    email: data.user?.email ?? "",
    connectionToken,
    token: data.token,
    tokenExpiresAt: Date.now() + data.expires_in * 1000,
    loginVerifiedAt: Date.now(),
    isAdmin: data.user?.role === "ADMIN",
    disabled: false,
  });
  await chrome.storage.local.remove([STORAGE_KEYS.password, STORAGE_KEYS.pendingPairing]);
  setConnectionBadge(true);
  await learnHealthFlags(instanceUrl, knownFor);
}

// Shared, so a burst of calls with an expired token signs in once rather than once per call.
let pendingLogin: Promise<string> | null = null;

export async function ensureToken(config: ConfiguredConfig, { forceRefresh = false } = {}): Promise<string> {
  if (
    !forceRefresh &&
    config.token &&
    config.tokenExpiresAt &&
    config.tokenExpiresAt - Date.now() > TOKEN_REFRESH_MARGIN_MS
  ) {
    return config.token;
  }
  pendingLogin ??= loginAndStoreToken(config)
    .catch(async (err: unknown) => {
      void chrome.storage.local.remove(STORAGE_KEYS.loginVerifiedAt);
      setConnectionBadge(false);
      // A silent re-login has no form to show the error next to, so say where to fix it.
      if (err instanceof LoginRejectedError) {
        throw new LoginRejectedError(
          await backgroundText(config.connectionToken ? "reloginApprovalRejected" : "reloginCredentialsRejected", {
            detail: err.message,
          }),
          err.detail,
        );
      }
      throw err;
    })
    .finally(() => {
      pendingLogin = null;
    });
  return pendingLogin;
}

/** Signs in at most every few minutes; a failed check isn't remembered, so the next one retries. */
export async function checkConnection(): Promise<Connection> {
  const config = await getStoredConfig();
  if (!isConfigured(config) || config.disabled) {
    setConnectionBadge(true);
    return { connected: true };
  }
  // Credentials only change through saveConfig, which signs in and so resets this.
  if (config.loginVerifiedAt && Date.now() - config.loginVerifiedAt < CONNECTION_RECHECK_MS) return { connected: true };
  try {
    await ensureToken(config, { forceRefresh: true });
    return { connected: true };
  } catch (err) {
    const detail = err instanceof LoginRejectedError ? err.detail : err instanceof Error ? err.message : String(err);
    return {
      connected: false,
      reason: err instanceof LoginRejectedError ? "credentials" : "unreachable",
      detail,
      byApproval: Boolean(config.connectionToken),
    };
  }
}

export async function requireConfig(): Promise<ConfiguredConfig> {
  const config = await getStoredConfig();
  if (!isConfigured(config)) throw new Error(await backgroundText("grabNotConfigured"));
  if (config.disabled) throw new Error(await backgroundText("grabDisabled"));
  return config;
}

/** `path` is after `/api`. MakerWorld `/import*` calls get the live browser cookie attached unless
 *  the caller set one. `account`: the connection to ask as, with the token it held when it was read, rather than
 *  whichever is stored when the request goes. It's never signed in again, as that would store its token over another
 *  account's, so an expired one fails. */
export async function apiCall<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  account?: ConfiguredConfig,
): Promise<T> {
  const config = account ?? (await requireConfig());

  let finalBody = body as Record<string, unknown> | undefined;
  // The browser's own MakerWorld cookie, on any import of a MakerWorld link: the backend imports MakerWorld's models by
  // the shared link import (its LINK_PROVIDER), which reads the cookie from the request. Here, as every call to the
  // instance passes through, rather than in providers/makerworld/.
  if (
    path.startsWith("/import") &&
    finalBody &&
    !finalBody.makerworld_cookie &&
    isMakerworldUrl(finalBody.url as string)
  ) {
    const liveCookie = await getLiveMakerworldCookie();
    if (liveCookie) {
      finalBody = { ...finalBody, makerworld_cookie: liveCookie };
      void maybeSyncMakerworldCookie(config, liveCookie);
    }
  }

  const doFetch = (token: string) =>
    fetchInstance(apiUrl(config.instanceUrl, path), {
      method,
      headers: {
        ...CLIENT_HEADERS,
        Authorization: `Bearer ${token}`,
        ...(finalBody ? { "Content-Type": "application/json" } : {}),
      },
      body: finalBody ? JSON.stringify(finalBody) : undefined,
    });

  if (account && !account.token) throw new ApiError(await backgroundText("accountNotSignedIn"), 401);
  let res = await doFetch(account ? account.token! : await ensureToken(config));
  if (res.status === 401 && !account) res = await doFetch(await ensureToken(config, { forceRefresh: true }));
  if (!res.ok) throw new ApiError(await instanceErrorText(res), res.status);
  if (res.status === 204) return null as T;
  return (await res.json()) as T;
}

export async function apiFetchBlob(config: ConfiguredConfig, path: string): Promise<Blob | null> {
  const res = await fetchInstance(apiUrl(config.instanceUrl, path), {
    headers: { ...CLIENT_HEADERS, Authorization: `Bearer ${await ensureToken(config)}` },
  });
  return res.ok ? res.blob() : null;
}

// Everything tied to the connection or the account it signs in as. Offline features and recently viewed models stay; recent imports are kept per account, so they come back on reconnecting.
const CONNECTION_KEYS = [
  STORAGE_KEYS.instanceUrl,
  STORAGE_KEYS.email,
  STORAGE_KEYS.password,
  STORAGE_KEYS.connectionToken,
  STORAGE_KEYS.pendingPairing,
  STORAGE_KEYS.disabled,
  STORAGE_KEYS.isAdmin,
  STORAGE_KEYS.importQueue,
  STORAGE_KEYS.supportingFiles,
  STORAGE_KEYS.token,
  STORAGE_KEYS.tokenExpiresAt,
  STORAGE_KEYS.loginVerifiedAt,
  STORAGE_KEYS.lastSyncedMakerworldCookie,
  STORAGE_KEYS.lastSyncedSessions,
  STORAGE_KEYS.lastSentProviderAccounts,
  STORAGE_KEYS.lastPrintablesPushAt,
  STORAGE_KEYS.lastPrintablesLikesAt,
  STORAGE_KEYS.printablesPlanHandedOutAt,
];

/** Tells the instance, as far as it answers, then forgets the connection here. `approvalKept`: a connection made by
 *  approval the instance didn't remove (it's older, or didn't answer), still listed in the user's Thingport profile. */
export async function disconnect(): Promise<{ approvalKept: boolean }> {
  const config = await getStoredConfig();
  let approvalKept = false;
  if (config.instanceUrl) {
    const post = (path: string, init: RequestInit = {}) =>
      fetchInstance(apiUrl(config.instanceUrl!, path), {
        method: "POST",
        ...init,
        headers: { ...CLIENT_HEADERS, "Content-Type": "application/json", ...init.headers },
        signal: AbortSignal.timeout(5000),
      });
    if (config.connectionToken) {
      const res = await post("/grab/disconnect", {
        body: JSON.stringify({ connection_token: config.connectionToken }),
      }).catch(() => null);
      approvalKept = !res?.ok;
    }
    // Ends this session on the instance; it would run out by itself anyway.
    if (config.token) await post("/logout", { headers: { Authorization: `Bearer ${config.token}` } }).catch(() => null);
  }
  await chrome.storage.local.remove(CONNECTION_KEYS);
  setConnectionBadge(true);
  return { approvalKept };
}
