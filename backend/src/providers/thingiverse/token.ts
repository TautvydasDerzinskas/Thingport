import { prisma } from "../../db";
import { HttpError } from "../../utils/fileUtils";
import { rejectThingiverseUserToken, thingiverseUserToken } from "./account";
import { ThingiverseAuthError } from "./api";

const THINGIVERSE_ACCESS_TOKEN_KEY = "thingiverse_access_token";

// Instance-wide: the token belongs to whichever Thingiverse account registered the app.
export async function getThingiverseAccessToken(): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: THINGIVERSE_ACCESS_TOKEN_KEY } });
  const value = row?.value;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function setThingiverseAccessToken(value: string | null): Promise<void> {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    await prisma.setting.deleteMany({ where: { key: THINGIVERSE_ACCESS_TOKEN_KEY } });
    return;
  }
  await prisma.setting.upsert({
    where: { key: THINGIVERSE_ACCESS_TOKEN_KEY },
    create: { key: THINGIVERSE_ACCESS_TOKEN_KEY, value: trimmed },
    update: { value: trimmed },
  });
}

/** A token a read goes with, and whether it's the user's own sign-in (account.ts) rather than the App Token. */
export type ThingiverseRead = { token: string; own: boolean };

/** What a user's reads go with: the instance's App Token, else their own sign-in. */
export async function thingiverseReadToken(userId: string): Promise<ThingiverseRead | null> {
  const instance = await getThingiverseAccessToken();
  if (instance) return { token: instance, own: false };
  const own = await thingiverseUserToken(userId);
  return own ? { token: own, own: true } : null;
}

/** `read` with the token thingiverseReadToken gave, its refusal as thingiverseRefusal says. */
export async function readingThingiverse<T>(
  userId: string,
  found: ThingiverseRead,
  read: (token: string) => Promise<T>,
): Promise<T> {
  try {
    return await read(found.token);
  } catch (err) {
    throw err instanceof ThingiverseAuthError ? await thingiverseRefusal(userId, found, err) : err;
  }
}

/** Thingiverse turning down the user's own sign-in marks that one turned down, not one saved since, and tells them to
 *  connect again; the App Token's refusal keeps its words. Which it was is what the read went with, not what's set now. */
export async function thingiverseRefusal(
  userId: string,
  found: ThingiverseRead,
  err: ThingiverseAuthError,
): Promise<HttpError> {
  // 400, not 401: see tryMakerworldCloudApi.
  if (!found.own) return new HttpError(400, err.message);
  await rejectThingiverseUserToken(userId, found.token);
  return new HttpError(
    400,
    "Thingiverse turned down your Thingiverse sign-in -- connect your account again in Configuration > Providers.",
  );
}
