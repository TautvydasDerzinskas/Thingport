import { HttpError } from "../../utils/fileUtils";
import type { ProviderBrowse } from "../types";
import { YOUMAGINE_WISHLIST_KEY, YoumagineAuthError, YoumagineRateLimitError, youmagineWishlistCard } from "./api";
import { getYoumagineConnection, withYoumagineSession } from "./session";

const CONNECT = "Connect YouMagine in Configuration > Providers, or visit it with Thingport Grab";

export const youmagineBrowse: ProviderBrowse = {
  async account(userId) {
    const { state, account } = await getYoumagineConnection(userId);
    return { connected: state === "connected", account: account?.name ?? account?.handle ?? null };
  },
  linkedThrough: "sign-in",
  // The user's wishlist, read with their sign-in: YouMagine has no collections, and its likes can't be read.
  cards(userId) {
    return withYoumagineSession(userId, async (session) => {
      if (!session) throw new HttpError(409, CONNECT);
      return [await youmagineWishlistCard(session)];
    });
  },
  async card(userId, source) {
    if (source.externalId !== YOUMAGINE_WISHLIST_KEY) return null;
    // Without a sign-in it's not that the wishlist is gone: the user is asked to connect, as the listing asks.
    return withYoumagineSession(userId, async (session) => {
      if (!session) throw new HttpError(409, CONNECT);
      return youmagineWishlistCard(session);
    });
  },
  httpError(err) {
    if (err instanceof YoumagineAuthError) return new HttpError(400, err.message);
    if (err instanceof YoumagineRateLimitError) return new HttpError(429, err.message);
  },
};
