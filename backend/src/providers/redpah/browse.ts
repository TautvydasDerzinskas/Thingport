import { HttpError } from "../../utils/fileUtils";
import type { ProviderBrowse } from "../types";
import { REDPAH_LIKES_KEY, RedpahAuthError, redpahLikesCard } from "./api";
import { getRedpahAccountName, getRedpahConnection, getUserRedpahAuth } from "./session";

const CONNECT = "Connect Redpah in Configuration > Providers, or visit it with Thingport Grab";

export const redpahBrowse: ProviderBrowse = {
  async account(userId) {
    const connected = (await getRedpahConnection(userId)) === "connected";
    return { connected, account: connected ? await getRedpahAccountName(userId) : null };
  },
  linkedThrough: "sign-in",
  // The user's likes, read with their sign-in: Redpah has no collections.
  async cards(userId) {
    const auth = await getUserRedpahAuth(userId);
    if (!auth) throw new HttpError(409, CONNECT);
    return [await redpahLikesCard(auth)];
  },
  async card(userId, source) {
    if (source.externalId !== REDPAH_LIKES_KEY) return null;
    // Without a sign-in it's not that the likes are gone: the user is asked to connect, as the Browse tab asks.
    const auth = await getUserRedpahAuth(userId);
    if (!auth) throw new HttpError(409, CONNECT);
    return redpahLikesCard(auth);
  },
  httpError: (err) => (err instanceof RedpahAuthError ? new HttpError(400, err.message) : undefined),
};
