import {
  connectionState,
  readConnection,
  rejectConnection,
  usableSecret,
  writeConnection,
  type ConnectionState,
} from "../connections";
import type { RedpahAuth } from "./api";
import manifest from "./manifest.generated";

// Per-user: the Redpah sign-in, which only the user's likes and the paid models they bought need. It's a Laravel
// Sanctum token (`<id>|<random>`) that the site keeps in its pages' storage as `redpah_auth_token`, not in a cookie, and
// sends as a Bearer token. Thingport Grab reads it from an open redpah.com tab and sends each new one on. Signing out
// on the site revokes it.

const ID = manifest.id;
type Secret = RedpahAuth;

const TOKEN = /\b(\d{1,12}\|[A-Za-z0-9]{20,120})\b/;

/** The token in what was pasted: the bare value, as the site's storage shows it, quoted or not, or with its name or
 *  `Bearer` in front, as a pasted storage row or request header has it. Null when there's none. */
export function normalizeRedpahToken(raw: string | null | undefined): string | null {
  return (raw ?? "").match(TOKEN)?.[1] ?? null;
}

/** The user's sign-in until Redpah turns it down; null without one. */
export async function getUserRedpahAuth(userId: string): Promise<RedpahAuth | null> {
  const secret = usableSecret(await readConnection<Secret>(userId, ID));
  return secret && { token: secret.token };
}

/** A new sign-in clears an earlier rejection. Who it was is kept on disconnect. */
export async function setUserRedpahSession(
  userId: string,
  token: string | null,
  account: { id: string; name: string | null } | null = null,
): Promise<boolean> {
  await writeConnection<Secret>(userId, ID, {
    secret: token ? { token } : null,
    expiresAt: null,
    rejectedAt: null,
    ...(account ? { accountId: account.id, accountName: account.name } : {}),
  });
  return Boolean(token);
}

/** Only while the token Redpah turned down is still the one stored, so one sent since stays good. */
export async function markRedpahSessionRejected(userId: string, auth?: RedpahAuth): Promise<void> {
  await rejectConnection(userId, ID, "default", auth ? { token: auth.token } : undefined);
}

export async function getRedpahConnection(userId: string): Promise<ConnectionState> {
  return connectionState(await readConnection(userId, ID));
}

export async function getRedpahAccountName(userId: string): Promise<string | null> {
  return (await readConnection(userId, ID))?.accountName ?? null;
}

/** Shown wherever reading the user's likes, or a model they bought, needs a sign-in they haven't given. */
export const REDPAH_CONNECT =
  "Redpah shows likes and bought models to their owner only: visit redpah.com signed in with Thingport Grab, " +
  "or connect it in Configuration > Providers.";
