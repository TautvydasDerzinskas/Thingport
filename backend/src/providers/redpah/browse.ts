import { HttpError } from "../../utils/fileUtils";
import type { ProviderBrowse } from "../types";
import { REDPAH_LIKES_KEY, RedpahAuthError, redpahLikesCard } from "./api";
import { getRedpahAccountName, getRedpahConnection, getUserRedpahAuth } from "./session";

export const redpahBrowse: ProviderBrowse = {
  async account(userId) {
    const connected = (await getRedpahConnection(userId)) === "connected";
    return { connected, account: connected ? await getRedpahAccountName(userId) : null };
  },
  linkedThrough: "sign-in",
  // The user's likes, read with their sign-in: Redpah has no collections.
  async cards(userId) {
    const auth = await getUserRedpahAuth(userId);
    if (!auth) throw new HttpError(409, "Connect Redpah in Configuration > Providers, or visit it with Thingport Grab");
    return [await redpahLikesCard(auth)];
  },
  async card(userId, source) {
    const auth = source.externalId === REDPAH_LIKES_KEY ? await getUserRedpahAuth(userId) : null;
    return auth ? redpahLikesCard(auth) : null;
  },
  httpError: (err) => (err instanceof RedpahAuthError ? new HttpError(400, err.message) : undefined),
};
