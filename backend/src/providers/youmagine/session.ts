import type { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { HttpError } from "../../utils/fileUtils";
import {
  connectionState,
  readConnection,
  replaceConnection,
  usableSecret,
  writeConnection,
  type ConnectionState,
} from "../connections";
import { YoumagineAuthError, type YoumagineAccount, type YoumagineSession } from "./api";
import manifest from "./manifest.generated";

// Per-user: the YouMagine sign-in, which its files and the wishlist need. It's Rails' session, kept whole in its cookie
// and issued anew with every answer; no remember-me cookie sits beside it. An older copy keeps working, even after
// half an hour unused, and signing out doesn't end it, yet Thingport keeps the newest one it was given, as a browser
// would, in case the site starts ending the old ones. Thingport Grab
// reads it from a signed-in youmagine.com page and sends each new one; a pasted Cookie header, or the cookie's bare
// value, works too. Who it is (accountId) is their handle, which their own page on the site is at.

const ID = manifest.id;
const { session: SESSION_COOKIE } = manifest.sessionCookies;
const ROW = (userId: string) => ({ userId, provider: ID, slot: "default" });
// Rails' encrypted cookie, percent-encoded: its data, IV and tag, each base64, joined by "--". Kept as written: its
// case matters.
const VALUE = String.raw`[A-Za-z0-9%+/=]{16,8000}--[A-Za-z0-9%+/=]{8,200}--[A-Za-z0-9%+/=]{8,200}`;
const SESSION = new RegExp(String.raw`(?:^|[;\s])${SESSION_COOKIE}=(${VALUE})(?=;|\s|$)`);
const BARE = new RegExp(`^${VALUE}$`);

/** The sign-in in a Cookie header, a signed-in request's copied headers, or the cookie's bare value; null when there's
 *  none. A visitor gets a session cookie too, so only checking it tells whether it signs anyone in. */
export function normalizeYoumagineSession(raw: string | null | undefined): YoumagineSession | null {
  const text = (raw ?? "").trim();
  const session = BARE.test(text) ? text : text.match(SESSION)?.[1];
  return session ? { session } : null;
}

/** The user's sign-in, until YouMagine turns it down; null without one. */
export async function getUserYoumagineSession(userId: string): Promise<YoumagineSession | null> {
  return usableSecret(await readConnection<YoumagineSession>(userId, ID));
}

/** A new sign-in clears an earlier rejection. Who it is, where a check said so, is kept on disconnect; one that was
 *  never checked forgets the last one's, as it may be someone else's. */
function sessionFields(session: YoumagineSession | null, account: YoumagineAccount | null) {
  return {
    secret: session,
    expiresAt: null,
    rejectedAt: null,
    ...(account
      ? { accountId: account.handle, accountName: account.name ?? account.handle }
      : session
        ? { accountId: null, accountName: null }
        : {}),
  };
}

export async function setUserYoumagineSession(
  userId: string,
  session: YoumagineSession | null,
  account: YoumagineAccount | null = null,
): Promise<boolean> {
  await writeConnection<YoumagineSession>(userId, ID, sessionFields(session, account));
  return Boolean(session);
}

/** The connection as it's stored now, to hand back to replaceUserYoumagineSession. */
export const readYoumagineConnection = (userId: string) => readConnection<YoumagineSession>(userId, ID);

/** setUserYoumagineSession's write, made only while the connection is still as `read` found it: false, writing
 *  nothing, when a disconnect or another sign-in was saved meanwhile, which then wins. */
export async function replaceUserYoumagineSession(
  userId: string,
  session: YoumagineSession | null,
  account: YoumagineAccount | null,
  read: { updatedAt: Date } | null,
): Promise<boolean> {
  return replaceConnection<YoumagineSession>(userId, ID, sessionFields(session, account), read);
}

/** The newer session the site answered `used` with, kept in its place -- only while `used` is still the one stored,
 *  so a disconnect or a sign-in Grab sent meanwhile wins. */
export async function keepRenewedYoumagineSession(
  userId: string,
  used: string,
  session: YoumagineSession,
): Promise<void> {
  if (session.session === used) return;
  await prisma.providerConnection.updateMany({
    where: { ...ROW(userId), rejectedAt: null, secret: { path: ["session"], equals: used } },
    data: { secret: { session: session.session } as Prisma.InputJsonValue },
  });
}

/** Marks the sign-in `used` turned down, only while it's still the one stored; whether it was. */
export async function markYoumagineSessionRejected(userId: string, used: string): Promise<boolean> {
  const { count } = await prisma.providerConnection.updateMany({
    where: { ...ROW(userId), secret: { path: ["session"], equals: used } },
    data: { rejectedAt: new Date() },
  });
  return count > 0;
}

/** `err`, a turned-down sign-in among them, as what to report. That sign-in is marked rejected, unless another was
 *  saved meanwhile: that one isn't the one turned down, so it stays connected, and a 409 says to try again instead. */
export async function youmagineRejection(userId: string, used: string, err: unknown): Promise<unknown> {
  if (!(err instanceof YoumagineAuthError) || (await markYoumagineSessionRejected(userId, used))) return err;
  return new HttpError(
    409,
    "YouMagine turned down the sign-in this started with, which has been replaced since. Try again.",
  );
}

/** `read` run with the user's sign-in, null without one, and whatever newer session YouMagine answered with kept
 *  after, failed or not. A sign-in it turns down is remembered as such (`youmagineRejection`). */
export async function withYoumagineSession<T>(
  userId: string,
  read: (session: YoumagineSession | null) => Promise<T>,
): Promise<T> {
  const session = await getUserYoumagineSession(userId);
  const used = session?.session;
  try {
    return await read(session);
  } catch (err) {
    throw used ? await youmagineRejection(userId, used, err) : err;
  } finally {
    if (session && used) await keepRenewedYoumagineSession(userId, used, session).catch(() => undefined);
  }
}

export async function getYoumagineConnection(
  userId: string,
): Promise<{ state: ConnectionState; account: YoumagineAccount | null }> {
  const connection = await readConnection(userId, ID);
  const handle = connection?.accountId ?? null;
  return {
    state: connectionState(connection),
    account: handle ? { handle, name: connection?.accountName ?? null } : null,
  };
}

/** Shown wherever an import needs the user's sign-in, and there's none. */
export const YOUMAGINE_CONNECT =
  "YouMagine gives its files to signed-in users only, the free designs included: visit youmagine.com signed in with " +
  "Thingport Grab, or connect it in Configuration > Providers.";
