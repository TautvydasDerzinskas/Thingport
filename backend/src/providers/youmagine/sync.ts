import { HttpError } from "../../utils/fileUtils";
import { SyncHeldError, type SyncProblem } from "../syncProblem";
import type { ProviderSync } from "../types";
import { fetchYoumagineWishlist, YOUMAGINE_WISHLIST_KEY, YOUMAGINE_WISHLIST_NAME, YoumagineAuthError } from "./api";
import { getUserYoumagineSession, getYoumagineConnection, withYoumagineSession } from "./session";

const DISCONNECTED: SyncProblem = {
  error: "YouMagine isn't connected",
  reason: "YouMagine shows a wishlist to its owner only, and it isn't connected.",
  fix: "you open youmagine.com signed in with Thingport Grab, or connect it",
};
const EXPIRED: SyncProblem = {
  error: "YouMagine sign-in ran out",
  reason: "YouMagine turned your sign-in down.",
  fix: "you open youmagine.com signed in with Thingport Grab, or connect it again",
};

// The wishlist is YouMagine's only list, and needs the sign-in.
const signInOnly = (externalId: string) => externalId === YOUMAGINE_WISHLIST_KEY;

export const youmagineSync: ProviderSync = {
  fetchListing(sync) {
    return withYoumagineSession(sync.userId, async (session) => {
      if (!session) throw new SyncHeldError(DISCONNECTED);
      // All of them, not the import dialog's first few hundred, or designs past those would never be found. Paid ones
      // stay in: whether the user bought one shows only on its own page, which its import reads.
      return (await fetchYoumagineWishlist(session, Number.POSITIVE_INFINITY)).entries.map((entry) => entry.slug);
    });
  },
  async connectionProblem(sync) {
    const { state } = await getYoumagineConnection(sync.userId);
    return state === "disconnected" ? DISCONNECTED : state === "expired" ? EXPIRED : null;
  },
  signInOnly,
  rejected: {
    is: (err) => err instanceof YoumagineAuthError,
    // Marked already, by the read it turned down, and only while it was still the sign-in stored: a newer one saved
    // meanwhile isn't marked for it.
    mark: async () => undefined,
    problem: EXPIRED,
  },
  problems: [DISCONNECTED, EXPIRED],
  // Its wishlist page names no user, so a sync reads whoever's sign-in Thingport has: there has to be one.
  async assertCanSync(userId, source) {
    if (signInOnly(source.externalId) && !(await getUserYoumagineSession(userId))) {
      throw new HttpError(
        400,
        "YouMagine shows a wishlist to its owner only: connect YouMagine first, or visit it with Thingport Grab",
      );
    }
  },
  listName: (source) => (signInOnly(source.externalId) ? YOUMAGINE_WISHLIST_NAME : null),
};
