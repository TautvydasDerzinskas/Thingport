// A Printables sign-in, for publishing and for a model's files: the access token Thingport Grab sends whenever the
// browser's changes. It lasts about two hours, and only the browser can renew it (Printables renews by its own session,
// behind Cloudflare), so Grab renews it in the browser while Thingport wants one (printablesWanted): a publish run that
// finds none fresh waits for it, and an import without one fails, so that a retry a few minutes on has one.
import { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { readConnection, rejectConnection, writeConnection } from "../connections";
import manifest from "./manifest.generated";

const ID = manifest.id;
// Named before files needed it too; stored, so it keeps the name.
const SLOT = "publish";
/** A token this close to its end is as good as gone: a run could outlast it. */
const FRESH_MARGIN_MS = 10 * 60_000;
/** An import needs it for one call, for its files' links. */
const IMPORT_MARGIN_MS = 60_000;
/** How long after an import wanted it Grab is asked to renew it: a few of its checks, ten minutes apart. */
const IMPORT_WANT_MS = 30 * 60_000;
/** When each user's import last failed for want of it. Kept in memory: after a restart the next failure asks again. */
const importWantedAt = new Map<string, number>();

type Secret = { token?: string | null };

/** When a JWT access token runs out, from its own `exp`; null where it doesn't say. */
export function expiryOf(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Keeps the browser's sign-in as Grab hands it over; null forgets it. */
export async function setPrintablesSession(userId: string, token: string | null): Promise<boolean> {
  const trimmed = token?.trim() || null;
  await writeConnection<Secret>(userId, ID, { secret: trimmed ? { token: trimmed } : null, rejectedAt: null }, SLOT);
  if (trimmed) importWantedAt.delete(userId);
  return Boolean(trimmed);
}

/** Forgets the sign-in Grab sent, while it's still the one stored: one pasted in Thingport since stays. */
export async function clearPrintablesSessionIf(userId: string, token: string): Promise<void> {
  await prisma.providerConnection.updateMany({
    where: { userId, provider: ID, slot: SLOT, secret: { equals: { token } satisfies Secret } },
    data: { secret: Prisma.DbNull, rejectedAt: null },
  });
}

/** Marks the token Printables turned down, while it's still the one stored: one Grab has sent since stays good. */
export async function rejectPrintablesSession(userId: string, token: string): Promise<void> {
  await rejectConnection(userId, ID, SLOT, { token });
}

/** The user's Printables access token while it's still good for a while; null without one, or one about to run out. */
export async function printablesAccessToken(userId: string, marginMs = FRESH_MARGIN_MS): Promise<string | null> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  const token = connection?.secret?.token;
  if (!token || connection?.rejectedAt) return null;
  const until = expiryOf(token);
  return until && until - marginMs > Date.now() ? token : null;
}

/** The token an import's file links are asked with: one good for a minute more does. */
export async function printablesImportToken(userId: string): Promise<string | null> {
  return printablesAccessToken(userId, IMPORT_MARGIN_MS);
}

export async function printablesSignedIn(userId: string): Promise<boolean> {
  return Boolean(await printablesAccessToken(userId));
}

/** Where the sign-in stands, for Configuration → Providers: run out once its token has, until Grab sends a new one. */
export async function printablesConnectionState(userId: string): Promise<"connected" | "disconnected" | "expired"> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  if (!connection?.secret?.token) return "disconnected";
  return (await printablesAccessToken(userId)) ? "connected" : "expired";
}

/** An import of the user's failed for want of a sign-in: Grab renews it in the browser for the retry. */
export function notePrintablesImportWanted(userId: string): void {
  importWantedAt.set(userId, Date.now());
}

/** Whether Thingport wants a fresh sign-in of the user's, for a publish run waiting for one or an import that failed
 *  without one a little while ago: Grab, asking, renews it in the browser and sends it. */
export async function printablesWanted(userId: string): Promise<boolean> {
  const wantedAt = importWantedAt.get(userId);
  if (wantedAt && Date.now() - wantedAt < IMPORT_WANT_MS) return true;
  const waiting = await prisma.publishJob.count({
    where: { userId, provider: ID, status: { in: ["queued", "reviewing"] }, step: "sign-in" },
  });
  return waiting > 0;
}
