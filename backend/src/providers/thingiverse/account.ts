// Each user's own Thingiverse sign-in: a token from their own Thingiverse app, which publishing needs and imports fall
// back to while an admin has set no App Token (token.ts). The site's own token is refused by the official API and its
// private one turns away every server, so it's OAuth: Thingport sends the user to allow their app, by its Client ID,
// and Thingiverse sends the browser to the app's Callback URL, thingiverse.com itself, with the token in the address's
// fragment. Thingport Grab lifts it from there, or the user pastes that address.
import crypto from "node:crypto";
import { z } from "zod";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import { readConnection, rejectConnectionHolding, replaceConnection, writeConnection } from "../connections";
import type { ConnectionSlot } from "../types";
import { fetchThingiverseMe, ThingiverseAuthError } from "./api";
import manifest from "./manifest.generated";
import { THINGIVERSE_STATE_PREFIX, thingiverseAuthorizeUrl, thingiverseSignInFrom } from "./urls.generated";

const ID = manifest.id;
const SLOT = "publish";
/** How long a started sign-in waits for Thingiverse's answer. */
const PENDING_MS = 30 * 60_000;
const CLIENT_ID = /^[\w-]{6,100}$/;
const CHANGED = "Your Thingiverse sign-in changed meanwhile, in another tab or window. Try again.";

/** `pending`: a sign-in started and not answered yet, which a token Grab lifts has to answer. */
type Secret = {
  token?: string | null;
  clientId?: string | null;
  pending?: { state: string; clientId: string; at: number } | null;
};

const schema = z.object({
  /** Starts a sign-in with the user's own app: answers the page to allow it at. */
  client_id: z.string().max(200).optional(),
  /** The token, or the whole address Thingiverse sent the browser to; null forgets the sign-in. */
  token: z.string().max(4000).nullable().optional(),
  /** What Grab lifted from that address: the token and the sign-in it answers. */
  access_token: z.string().max(600).optional(),
  state: z.string().max(200).optional(),
  verify: z.boolean().optional(),
});

/** The user's token while Thingiverse hasn't turned it down, and whose account it is; null without one. */
export async function thingiverseUserAccount(
  userId: string,
): Promise<{ token: string; account: string | null } | null> {
  const connection = await readConnection<Secret>(userId, ID, SLOT);
  const token = connection?.secret?.token;
  return token && !connection.rejectedAt ? { token, account: connection.accountName } : null;
}

/** The user's token while Thingiverse hasn't turned it down; null without one. */
export async function thingiverseUserToken(userId: string): Promise<string | null> {
  return (await thingiverseUserAccount(userId))?.token ?? null;
}

/** Marks the token Thingiverse turned down, while it's still the one stored: compared in the statement that marks it,
 *  so a sign-in saved since stays good, and one started since doesn't keep it from being marked. */
export async function rejectThingiverseUserToken(userId: string, token: string): Promise<void> {
  await rejectConnectionHolding(userId, ID, SLOT, "token", token);
}

async function start(userId: string, clientId: string): Promise<{ authorize_url: string }> {
  if (!CLIENT_ID.test(clientId)) {
    throw new HttpError(
      422,
      "That doesn't look like a Client ID: copy it from your app at thingiverse.com/developers.",
    );
  }
  const state = `${THINGIVERSE_STATE_PREFIX}${crypto.randomBytes(16).toString("hex")}`;
  // Added to the sign-in as it is when written, so one saved or forgotten meanwhile isn't undone.
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = await readConnection<Secret>(userId, ID, SLOT);
    // A sign-in that works stays in use until the new one is answered.
    const secret: Secret = { ...stored?.secret, pending: { state, clientId, at: Date.now() } };
    if (await replaceConnection<Secret>(userId, ID, { secret }, stored, SLOT)) {
      return { authorize_url: thingiverseAuthorizeUrl(clientId, state) };
    }
  }
  throw new HttpError(409, CHANGED);
}

/** Keeps the token once Thingiverse says whose it is: a token it turns down, or can't be asked about, isn't kept, and
 *  nor is one whose sign-in was written while Thingiverse was asked (`read`, as it was before), which is left as it is. */
async function finish(userId: string, token: string, clientId: string | null, read: { updatedAt: Date } | null) {
  let username: string;
  try {
    ({ username } = await fetchThingiverseMe(token));
  } catch (err) {
    if (err instanceof ThingiverseAuthError) {
      throw new HttpError(422, "Thingiverse didn't accept this sign-in. Allow Thingport on Thingiverse again.");
    }
    throw new HttpError(503, "Couldn't reach Thingiverse to check this sign-in. Try again in a moment.");
  }
  const kept = await replaceConnection<Secret>(
    userId,
    ID,
    { secret: { token, clientId, pending: null }, rejectedAt: null, accountName: username },
    read,
    SLOT,
  );
  if (!kept) throw new HttpError(409, CHANGED);
  return { configured: true, account: username };
}

export const thingiverseAccountConnection: ConnectionSlot = {
  async status(userId) {
    const connection = await readConnection<Secret>(userId, ID, SLOT);
    const started = connection?.secret?.pending;
    // The app's sign-in dialog waits on it for Grab's answer, and tells one left unanswered from one answered.
    const pending = Boolean(started && Date.now() - started.at < PENDING_MS);
    const timedOut = Boolean(started) && !pending;
    if (!connection?.secret?.token) return { status: "disconnected", account: null, pending, timedOut };
    const status = connection.rejectedAt ? "expired" : "connected";
    return { status, account: connection.accountName, pending, timedOut };
  },
  async save(userId, raw) {
    const body = parseBody(schema, raw);
    if (body.client_id !== undefined) return start(userId, body.client_id.trim());
    const connection = await readConnection<Secret>(userId, ID, SLOT);
    const pending = connection?.secret?.pending;
    if (body.access_token !== undefined) {
      // Grab's: only a sign-in this user started here, so nobody else's account can be slipped in.
      const answers = pending && body.state === pending.state && Date.now() - pending.at < PENDING_MS;
      if (!answers) throw new HttpError(422, "This Thingiverse sign-in wasn't started in Thingport.");
      const signIn = thingiverseSignInFrom(body.access_token);
      if (!signIn) throw new HttpError(422, "That isn't a Thingiverse token.");
      return finish(userId, signIn.token, pending.clientId, connection);
    }
    if (body.token) {
      // Pasted by the user, who saw where it came from.
      const signIn = thingiverseSignInFrom(body.token);
      if (!signIn) {
        throw new HttpError(
          422,
          "There's no Thingiverse token in that: paste the whole address of the page Thingiverse sent you to.",
        );
      }
      return finish(userId, signIn.token, pending?.clientId ?? connection?.secret?.clientId ?? null, connection);
    }
    await writeConnection<Secret>(userId, ID, { secret: null, rejectedAt: null }, SLOT);
    return { configured: false };
  },
};
