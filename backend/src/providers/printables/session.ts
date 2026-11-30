// A Printables sign-in for publishing: the access token Thingport Grab sends whenever the browser's changes. It lasts
// about two hours, and only the browser can renew it (Printables renews by its own session, behind Cloudflare), so a
// run that finds none fresh waits for Grab, which renews it in the browser while a run is waiting (printablesWanted).
import { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { readConnection, rejectConnection, writeConnection } from "../connections";
import manifest from "./manifest.generated";

const ID = manifest.id;
// Its own slot: imports need no sign-in, publishing does.
const SLOT = "publish";
/** A token this close to its end is as good as gone: a run could outlast it. */
const FRESH_MARGIN_MS = 10 * 60_000;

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
export async function printablesAccessToken(userId: string): Promise<string | null> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  const token = connection?.secret?.token;
  if (!token || connection?.rejectedAt) return null;
  const until = expiryOf(token);
  return until && until - FRESH_MARGIN_MS > Date.now() ? token : null;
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

/** Whether a run of the user's is waiting for a fresh sign-in: Grab, asking, renews it in the browser and sends it. */
export async function printablesWanted(userId: string): Promise<boolean> {
  const waiting = await prisma.publishJob.count({
    where: { userId, provider: ID, status: { in: ["queued", "reviewing"] }, step: "sign-in" },
  });
  return waiting > 0;
}
