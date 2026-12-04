import { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { HttpError } from "../../utils/fileUtils";
import {
  connectionState,
  readConnection,
  rejectConnection,
  replaceConnection,
  usableSecret,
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

/** `account`: who Redpah just said the token is, so it was checked. A new token, or one Redpah just accepted, clears an
 *  earlier rejection; the same one sent again unchecked (Grab re-sends it after switching instances) stays turned down.
 *  A new unchecked token is nobody known yet; who it was is kept on disconnect. */
export async function setUserRedpahSession(
  userId: string,
  token: string | null,
  account: { id: string; name: string | null } | null = null,
): Promise<boolean> {
  // Read and written as one: a save landing between the two wins, and this one is worked out again from it, so a stale
  // resend never pairs one sign-in's token with another's account.
  for (let tries = 1; ; tries++) {
    const read = await readConnection<Secret>(userId, ID);
    const changed = token !== (read?.secret?.token ?? null);
    const fields = {
      secret: token ? { token } : null,
      expiresAt: null,
      ...(account || changed ? { rejectedAt: null } : {}),
      ...(account
        ? { accountId: account.id, accountName: account.name }
        : token && changed
          ? { accountId: null, accountName: null }
          : {}),
    };
    if (await replaceConnection<Secret>(userId, ID, fields, read)) return Boolean(token);
    if (tries >= 5) throw new HttpError(409, "Another Redpah sign-in was being saved at the same time. Try again.");
  }
}

/** Only while the token Redpah turned down is still the one stored, so one sent since stays good. */
/** Forgets the stored token only while it's still `token`, in one statement, so one saved since stays. */
export async function clearRedpahSessionIf(userId: string, token: string): Promise<void> {
  await prisma.providerConnection.updateMany({
    where: { userId, provider: ID, slot: "default", secret: { equals: { token } satisfies Secret } },
    data: { secret: Prisma.DbNull, expiresAt: null, rejectedAt: null },
  });
}

export async function markRedpahSessionRejected(userId: string, auth?: RedpahAuth): Promise<void> {
  await rejectConnection(userId, ID, "default", auth ? { token: auth.token } : undefined);
}

export async function getRedpahConnection(userId: string): Promise<ConnectionState> {
  return connectionState(await readConnection(userId, ID));
}

/** Whose sign-in is stored; null once disconnected, though who it was is kept. */
export async function getRedpahAccountName(userId: string): Promise<string | null> {
  const connection = await readConnection(userId, ID);
  return connection?.secret ? connection.accountName : null;
}

/** Shown wherever reading the user's likes, or a model they bought, needs a sign-in they haven't given. */
export const REDPAH_CONNECT =
  "Redpah shows likes and bought models to their owner only: visit redpah.com signed in with Thingport Grab, " +
  "or connect it in Configuration > Providers.";
