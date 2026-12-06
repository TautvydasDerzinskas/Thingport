import { z } from "zod";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import type { ConnectionSlot } from "../types";
import { checkRedpahAuth } from "./api";
import {
  clearRedpahSessionIf,
  getRedpahAccountName,
  getRedpahConnection,
  normalizeRedpahToken,
  setUserRedpahSession,
} from "./session";

const schema = z.object({ token: z.string().max(10_000).nullable(), verify: z.boolean().optional() });

/** Each user's sign-in, which Thingport Grab sends whenever the browser's changes. */
export const redpahConnection: ConnectionSlot = {
  status: async (userId) => ({
    status: await getRedpahConnection(userId),
    account: await getRedpahAccountName(userId),
  }),
  async save(userId, raw) {
    const body = parseBody(schema, raw);
    const token = normalizeRedpahToken(body.token);
    if ((body.token ?? "").trim() && !token) {
      throw new HttpError(
        422,
        "That doesn't look like a Redpah sign-in: copy the redpah_auth_token value from the site's local storage, " +
          "a number, a | and a long run of letters and digits, and paste it as it comes.",
      );
    }
    let account: { id: string; name: string | null } | null = null;
    if (body.verify && token) {
      const check = await checkRedpahAuth({ token });
      if (check === "rejected") {
        throw new HttpError(
          422,
          "Redpah didn't accept this sign-in -- signing out on the site ends it. Copy it again from a signed-in " +
            "redpah.com tab and try again.",
        );
      }
      // 503, not 422: nothing is known to be wrong with the sign-in.
      if (check === "unreachable") {
        throw new HttpError(503, "Couldn't reach Redpah to check this sign-in. Try again in a moment.");
      }
      account = { id: check.userId, name: check.name };
    }
    return { configured: await setUserRedpahSession(userId, token, account) };
  },
  // Grab saw the browser sign out: the token it sent goes, while it's still the one stored. One pasted in Thingport
  // since is someone's own choice, and stays.
  async signOut(userId, lastSent) {
    const sent = normalizeRedpahToken(lastSent);
    if (sent) await clearRedpahSessionIf(userId, sent);
    return { configured: (await getRedpahConnection(userId)) !== "disconnected" };
  },
};
