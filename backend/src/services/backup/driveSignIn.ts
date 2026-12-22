import crypto from "node:crypto";
import { BackupError } from "./errors";
import { send, textOf, unreachable } from "./http";

// Signing in to Google with a client the admin made in a Google project of their own. An instance on a home network has
// no address Google would send anyone back to, so the client is a "Desktop app", whose sign-in ends at http://localhost:
// nothing answers there, and the admin gives Thingport the address the browser was left at, with the code in it.

/** Only files this client made: Google asks for no review of an app that wants no more. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const REDIRECT = "http://localhost";
/** How long a sign-in begun may take: time to go through Google's pages, and to try again. */
const PENDING_MS = 60 * 60_000;
const PENDING_MAX = 20;
const REQUEST_MS = 30_000;

/** Google's addresses; a test puts its own here. */
export const google = {
  signIn: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  api: "https://www.googleapis.com",
};

export type DriveClient = { clientId: string; clientSecret: string };
export type DriveSignIn = DriveClient & { refreshToken: string };

type Pending = DriveClient & {
  state: string;
  verifier: string;
  until: number;
  done: { code: string; token: string } | null;
};
const pending = new Map<string, Pending>();

/** Begins a sign-in: the page to open at Google, and the id to end it with. */
export function beginSignIn(client: DriveClient): { id: string; url: string } {
  for (const [id, one] of pending) if (one.until < Date.now() || pending.size >= PENDING_MAX) pending.delete(id);
  const id = crypto.randomUUID();
  const verifier = crypto.randomBytes(48).toString("base64url");
  const state = crypto.randomBytes(24).toString("base64url");
  pending.set(id, { ...client, state, verifier, until: Date.now() + PENDING_MS, done: null });
  const url = new URL(google.signIn);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: DRIVE_SCOPE,
    state,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    // Else signing in again may bring no refresh token.
    prompt: "consent",
  }).toString();
  return { id, url: url.toString() };
}

/** Ends a sign-in with the address the browser was left at. May be asked again with the same one, as a code is good only
 *  once and what follows it may fail. */
export async function endSignIn(id: string, address: string, signal: AbortSignal): Promise<DriveSignIn> {
  const one = pending.get(id);
  if (!one || one.until < Date.now()) throw new BackupError("drive_expired", "The sign-in was begun too long ago.");
  // Browsers leave out the scheme when they show it.
  const text = /^https?:\/\//i.test(address) ? address : `http://${address}`;
  const query = URL.canParse(text) ? new URL(text).searchParams : new URLSearchParams();
  const code = query.get("code");
  if (query.get("state") !== one.state || (!code && !query.has("error"))) {
    throw new BackupError("drive_address", "It isn't the address this sign-in ended at.");
  }
  if (!code) throw new BackupError("drive_refused", `Google said ${query.get("error")}.`);
  const { clientId, clientSecret } = one;
  if (one.done?.code !== code) {
    const { answer } = await askToken(
      { clientId, clientSecret },
      { grant_type: "authorization_code", code, code_verifier: one.verifier, redirect_uri: REDIRECT },
      signal,
      "drive_expired",
    );
    // What was asked for can be unticked.
    if (
      !String(answer.scope ?? "")
        .split(" ")
        .includes(DRIVE_SCOPE) ||
      typeof answer.refresh_token !== "string"
    ) {
      throw new BackupError("drive_refused", "Access to Google Drive wasn't allowed.");
    }
    one.done = { code, token: answer.refresh_token };
  }
  return { clientId, clientSecret, refreshToken: one.done.token };
}

async function askToken(
  { clientId, clientSecret }: DriveClient,
  form: Record<string, string>,
  signal: AbortSignal,
  invalid: "drive_expired" | "drive_signed_out",
): Promise<{ token: string; seconds: number; answer: Record<string, unknown> }> {
  let status: number;
  let answer: Record<string, unknown>;
  try {
    const res = await send(
      new URL(google.token),
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: Buffer.from(
          new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...form }).toString(),
        ),
      },
      AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
    );
    status = res.status;
    answer = parsed(await textOf(res));
  } catch (err) {
    signal.throwIfAborted();
    throw unreachable(err);
  }
  if (status === 200 && typeof answer.access_token === "string") {
    return { token: answer.access_token, seconds: Number(answer.expires_in) || 3600, answer };
  }
  const code = String(answer.error ?? "");
  const said = [`HTTP ${status}`, code, answer.error_description].filter(Boolean).join(": ").slice(0, 500);
  if (code === "invalid_grant") throw new BackupError(invalid, said);
  if (["invalid_client", "unauthorized_client", "deleted_client", "redirect_uri_mismatch"].includes(code)) {
    throw new BackupError("drive_project", said);
  }
  throw new BackupError(status >= 500 || status === 429 ? "place_unreachable" : "place_failed", said);
}

export function parsed(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// By refresh token: a place is opened anew for each thing done there.
const tokens = new Map<string, { token: Promise<string>; until: number }>();

/** A token for Drive's API, good for an hour; `not` is one Drive has just refused. */
export async function accessToken(signIn: DriveSignIn, signal: AbortSignal, not?: string): Promise<string> {
  const { refreshToken } = signIn;
  const held = tokens.get(refreshToken);
  if (held && held.until > Date.now()) {
    const token = await held.token.catch(() => null);
    if (token && token !== not) return token;
  }
  signal.throwIfAborted();
  if (tokens.get(refreshToken) !== held) return accessToken(signIn, signal, not);
  // Not on the asker's signal: others wait for it too.
  const asked = askToken(
    signIn,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    AbortSignal.timeout(REQUEST_MS),
    "drive_signed_out",
  );
  const mine = { token: asked.then(({ token }) => token), until: Date.now() + REQUEST_MS };
  // Thrown below; nobody else may be waiting for it, and a rejection nobody takes ends the process.
  mine.token.catch(() => undefined);
  tokens.set(refreshToken, mine);
  try {
    const { token, seconds } = await asked;
    mine.until = Date.now() + Math.max(0, seconds - 120) * 1000;
    return token;
  } catch (err) {
    if (tokens.get(refreshToken) === mine) tokens.delete(refreshToken);
    throw err;
  }
}
