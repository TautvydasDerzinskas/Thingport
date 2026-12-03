import { rejectThingiverseUserToken } from "./account";
import { thingiverseReadToken } from "./token";
import { syncLikesUsername } from "../names";
import type { SyncProblem } from "../syncProblem";
import type { ProviderSync } from "../types";
import {
  checkThingiverseCollection,
  checkThingiverseUser,
  fetchThingiverseCollectionThings,
  fetchThingiverseUserLikes,
  ThingiverseAuthError,
} from "./api";

// `error` is kept on held syncs, so it stays as it was.
const DISCONNECTED: SyncProblem = {
  error: "Thingiverse isn't connected on this Thingport instance",
  reason: "Thingiverse isn't connected for you on this Thingport instance.",
  fix: "you connect your Thingiverse account, or an admin adds an App Token",
};

const REFUSED: SyncProblem = {
  error: "Thingiverse turned down your Thingiverse sign-in",
  reason: "Thingiverse turned down your Thingiverse sign-in.",
  fix: "you connect your Thingiverse account again",
};

/** The user's own sign-in turned down mid-check, already marked so with the token it was read with. */
class OwnSignInRefused extends Error {}

export const thingiverseSync: ProviderSync = {
  async fetchListing(sync) {
    const found = await thingiverseReadToken(sync.userId);
    if (!found) throw new Error(DISCONNECTED.error);
    const { token } = found;
    try {
      const likesOf = syncLikesUsername(sync);
      if (likesOf) {
        if (!(await checkThingiverseUser(likesOf, token))) return null;
        const { entries } = await fetchThingiverseUserLikes(likesOf, token);
        return entries.map((e) => e.thingId);
      }
      if (!(await checkThingiverseCollection(sync.externalId, token))) return null;
      const { entries } = await fetchThingiverseCollectionThings(sync.externalId, token);
      return entries.map((e) => e.thingId);
    } catch (err) {
      // The App Token's refusal is an admin's to fix, and stays an error.
      if (!(err instanceof ThingiverseAuthError) || !found.own) throw err;
      await rejectThingiverseUserToken(sync.userId, token);
      throw new OwnSignInRefused(REFUSED.error);
    }
  },
  async connectionProblem(sync) {
    return (await thingiverseReadToken(sync.userId)) ? null : DISCONNECTED;
  },
  rejected: {
    is: (err) => err instanceof OwnSignInRefused,
    // Marked in fetchListing, with the token it was read with rather than whichever is stored now.
    mark: async () => undefined,
    problem: REFUSED,
  },
  problems: [DISCONNECTED, REFUSED],
};
