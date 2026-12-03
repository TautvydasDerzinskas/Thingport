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

/** What a user's reads go with: the instance's App Token, else their own sign-in (account.ts). `own` says which. */
export async function thingiverseReadToken(userId: string): Promise<{ token: string; own: boolean } | null> {
  const instance = await getThingiverseAccessToken();
  if (instance) return { token: instance, own: false };
  const own = await thingiverseUserToken(userId);
  return own ? { token: own, own: true } : null;
}

/** `read` with `token`, one thingiverseReadToken gave. Thingiverse turning down the user's own sign-in marks that one
 *  turned down, not one saved since, and tells them to connect again; the App Token's refusal keeps its words. */
export async function readingThingiverse<T>(
  userId: string,
  token: string,
  read: (token: string) => Promise<T>,
): Promise<T> {
  try {
    return await read(token);
  } catch (err) {
    throw err instanceof ThingiverseAuthError ? await thingiverseRefusal(userId, token, err) : err;
  }
}

export async function thingiverseRefusal(userId: string, token: string, err: ThingiverseAuthError): Promise<HttpError> {
  const stored = await rejectThingiverseUserToken(userId, token);
  // 400, not 401: see tryMakerworldCloudApi.
  if (!stored && token === (await getThingiverseAccessToken())) return new HttpError(400, err.message);
  return new HttpError(
    400,
    "Thingiverse turned down your Thingiverse sign-in -- connect your account again in Configuration > Providers.",
  );
}
