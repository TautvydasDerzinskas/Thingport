import { z } from "zod";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import type { ConnectionSlot } from "../types";
import { checkYoumagineAuth, type YoumagineAccount } from "./api";
import {
  getYoumagineConnection,
  normalizeYoumagineSession,
  readYoumagineConnection,
  replaceUserYoumagineSession,
} from "./session";

const CHANGED = "Your YouMagine sign-in changed while this one was checked. Try again.";

const schema = z.object({
  session: z.string().max(20_000).nullable(),
  verify: z.boolean().optional(),
});

/** Each user's sign-in, which Thingport Grab sends whenever the browser's changes. */
export const youmagineConnection: ConnectionSlot = {
  async status(userId) {
    const { state, account } = await getYoumagineConnection(userId);
    return { status: state, account: account?.name ?? account?.handle ?? null };
  },
  async save(userId, raw) {
    const body = parseBody(schema, raw);
    const session = normalizeYoumagineSession(body.session);
    if ((body.session ?? "").trim() && !session) {
      throw new HttpError(
        422,
        "That doesn't look like a YouMagine sign-in: paste the Cookie header of a signed-in youmagine.com request, " +
          "with its youmagine_com_session_01 cookie in it, or that cookie's value.",
      );
    }
    // As it was before the check, which takes a moment: a disconnect or another sign-in saved meanwhile wins.
    const read = await readYoumagineConnection(userId);
    let account: YoumagineAccount | null = null;
    if (session) {
      // Who it is, to show beside the connection; asked whether or not it's to be verified, as Grab sends a new one
      // only when it changes. Only a check asked for can turn it down. The check renews the session, and the renewed
      // one is what's saved.
      const check = await checkYoumagineAuth(session);
      if (body.verify && check === "rejected") {
        throw new HttpError(
          422,
          "YouMagine didn't accept this sign-in -- it may have expired. Copy it again from a signed-in youmagine.com " +
            "tab and try again.",
        );
      }
      // 503, not 422: nothing is known to be wrong with the sign-in.
      if (body.verify && check === "unreachable")
        throw new HttpError(503, "Couldn't reach YouMagine to check this sign-in. Try again in a moment.");
      if (typeof check === "object") account = check;
    }
    // Written meanwhile, so this one wasn't stored: a 409 says so, and Grab sends it again from the next page.
    if (!(await replaceUserYoumagineSession(userId, session, account, read))) throw new HttpError(409, CHANGED);
    return { configured: Boolean(session) };
  },
};
