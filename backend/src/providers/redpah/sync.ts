import { type SyncProblem, SyncHeldError } from "../syncProblem";
import type { ProviderSync } from "../types";
import { HttpError } from "../../utils/fileUtils";
import { REDPAH_LIKES_KEY, REDPAH_LIKES_MAX_PAGES, REDPAH_LIKES_NAME, RedpahAuthError, fetchRedpahLikes } from "./api";
import { getRedpahConnection, getUserRedpahAuth, markRedpahSessionRejected } from "./session";

const LIKES_DISCONNECTED: SyncProblem = {
  error: "Redpah isn't connected",
  reason: "Redpah shows likes to their owner only, and it isn't connected.",
  fix: "you open redpah.com with Thingport Grab, or connect it",
};
const EXPIRED: SyncProblem = {
  error: "Redpah sign-in ran out",
  reason: "Redpah turned your sign-in down.",
  fix: "you open redpah.com signed in with Thingport Grab, or connect it again",
};

// The likes are Redpah's only list, and need the sign-in.
const signInOnly = (externalId: string) => externalId === REDPAH_LIKES_KEY;

export const redpahSync: ProviderSync = {
  async fetchListing(sync) {
    const auth = await getUserRedpahAuth(sync.userId);
    if (!auth) throw new SyncHeldError(LIKES_DISCONNECTED);
    let likes;
    try {
      // All of them, not the import dialog's first 600, or likes past those would never be found.
      likes = await fetchRedpahLikes(auth, Number.POSITIVE_INFINITY);
    } catch (err) {
      if (!(err instanceof RedpahAuthError)) throw err;
      // Only the token this read used: one saved while it ran stays connected.
      await markRedpahSessionRejected(sync.userId, auth);
      throw new SyncHeldError(EXPIRED);
    }
    // Not the whole list: an error, which leaves the synced models as they are, rather than a list missing the rest.
    if (likes.partial) {
      throw new Error(
        `Couldn't read all of your Redpah likes: a page repeated, or there are more than ${REDPAH_LIKES_MAX_PAGES} pages`,
      );
    }
    return likes.entries.map((e) => e.productId);
  },
  async connectionProblem(sync) {
    const connection = await getRedpahConnection(sync.userId);
    return connection === "disconnected" ? LIKES_DISCONNECTED : connection === "expired" ? EXPIRED : null;
  },
  signInOnly,
  problems: [LIKES_DISCONNECTED, EXPIRED],
  // Its likes page names no user, so a sync reads whoever's sign-in Thingport has: there has to be one.
  async assertCanSync(userId, source) {
    if (signInOnly(source.externalId) && !(await getUserRedpahAuth(userId))) {
      throw new HttpError(
        400,
        "Redpah shows likes to their owner only: connect Redpah first, or visit it with Thingport Grab",
      );
    }
  },
  listName: (source) => (signInOnly(source.externalId) ? REDPAH_LIKES_NAME : null),
};
