import { readConnection, writeConnection } from "../connections";
import manifest from "./manifest.generated";
import { LIKES_ID_PREFIX } from "../index.generated";
import { thingiverseLikesUrl } from "./urls.generated";
import { thingiverseReadToken } from "./token";
import type { ProviderCollectionCard } from "../../services/providerCollectionCard";
import { HttpError } from "../../utils/fileUtils";
import type { ProviderBrowse } from "../types";
import {
  fetchThingiverseCollectionCard,
  fetchThingiverseLikesSummary,
  listThingiverseUserCollections,
  resolveThingiverseUser,
  ThingiverseAuthError,
  ThingiverseRateLimitError,
} from "./api";

async function requireToken(userId: string): Promise<string> {
  const found = await thingiverseReadToken(userId);
  if (!found) throw new HttpError(409, "Thingiverse isn't connected for you on this Thingport instance yet");
  return found.token;
}

/** A user's likes, which anyone can see, as one more collection to sync with. */
async function likesCard(username: string, token: string): Promise<ProviderCollectionCard | null> {
  const likes = await fetchThingiverseLikesSummary(username, token);
  if (!likes) return null;
  return {
    id: `${LIKES_ID_PREFIX}${likes.username.toLowerCase()}`,
    name: "Liked models",
    url: thingiverseLikesUrl(likes.username),
    modelCount: likes.count,
    thumbnails: likes.thumbnails,
    private: false,
    owner: likes.username,
  };
}

export const thingiverseBrowse: ProviderBrowse = {
  async account(userId) {
    const [user, token] = await Promise.all([readConnection(userId, manifest.id), thingiverseReadToken(userId)]);
    return { connected: Boolean(token), account: user?.accountName ?? null };
  },
  async setAccount(userId, value) {
    const token = value ? await requireToken(userId) : null;
    const user = token ? await resolveThingiverseUser(value!, token) : null;
    if (value && !user) throw new HttpError(404, `Thingiverse has no user "${value}"`);
    await writeConnection(userId, manifest.id, { accountName: user?.username ?? null });
  },
  async cards(userId) {
    const token = await requireToken(userId);
    const username = (await readConnection(userId, manifest.id))?.accountName;
    if (!username) throw new HttpError(409, "Tell Thingport your Thingiverse username first");
    // Its likes sync like a collection; a failed count costs only them.
    const [likes, collections] = await Promise.all([
      likesCard(username, token).catch(() => null),
      listThingiverseUserCollections(username, token),
    ]);
    return [...(likes ? [likes] : []), ...collections];
  },
  async card(userId, source) {
    const token = await requireToken(userId);
    return source.likesOf ? likesCard(source.likesOf, token) : fetchThingiverseCollectionCard(source.externalId, token);
  },
  httpError(err) {
    if (err instanceof ThingiverseRateLimitError) return new HttpError(429, err.message);
    if (err instanceof ThingiverseAuthError) return new HttpError(400, err.message);
  },
};
