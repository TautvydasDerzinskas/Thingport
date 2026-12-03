import { readingThingiverse, thingiverseReadToken } from "./token";
import { syncLikesUsername } from "../names";
import type { SyncProblem } from "../syncProblem";
import type { ProviderSync } from "../types";
import {
  checkThingiverseCollection,
  checkThingiverseUser,
  fetchThingiverseCollectionThings,
  fetchThingiverseUserLikes,
} from "./api";

// `error` is kept on held syncs, so it stays as it was.
const DISCONNECTED: SyncProblem = {
  error: "Thingiverse isn't connected on this Thingport instance",
  reason: "Thingiverse isn't connected for you on this Thingport instance.",
  fix: "you connect your Thingiverse account, or an admin adds an App Token",
};

export const thingiverseSync: ProviderSync = {
  async fetchListing(sync) {
    const found = await thingiverseReadToken(sync.userId);
    if (!found) throw new Error(DISCONNECTED.error);
    return readingThingiverse(sync.userId, found.token, async (token) => {
      const likesOf = syncLikesUsername(sync);
      if (likesOf) {
        if (!(await checkThingiverseUser(likesOf, token))) return null;
        const { entries } = await fetchThingiverseUserLikes(likesOf, token);
        return entries.map((e) => e.thingId);
      }
      if (!(await checkThingiverseCollection(sync.externalId, token))) return null;
      const { entries } = await fetchThingiverseCollectionThings(sync.externalId, token);
      return entries.map((e) => e.thingId);
    });
  },
  async connectionProblem(sync) {
    return (await thingiverseReadToken(sync.userId)) ? null : DISCONNECTED;
  },
  problems: [DISCONNECTED],
};
