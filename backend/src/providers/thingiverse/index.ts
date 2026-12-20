// Thingiverse's bundle: this folder, providers/thingiverse/ at the repository's root (its manifest and links, which
// all three packages share), the app's frontend/src/providers/thingiverse/ and Grab's
// extension/src/providers/thingiverse/. Wired in by providers/registry.ts and providers/routes.ts here,
// frontend/src/providers/collectionTiles.ts and accountDialogs.ts in the app, and the tables in extension/src/providers/
// in Grab.
//
// Outside them, and why:
// - settings: its App Token is the Setting row thingiverse_access_token (token.ts), an instance-wide one. Each user's
//   own sign-in is the generic connection of its "publish" slot (account.ts).
// - Grab: its offline features (dark mode, hidden ads) are switched in the popup (popup/dom.ts, popup/index.ts) and
//   kept in shared/storage.ts with the others; scripts/build.ts builds providers/thingiverse/index.ts as an entry of
//   its own, run before the page paints.
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.

import fs from "node:fs/promises";
import { firstAtEachPlace, siteFilePlace } from "../../utils/fileFolder";
import { HttpError } from "../../utils/fileUtils";
import { mapWithConcurrency } from "../../utils/concurrency";
import { isOpenedArchiveName } from "../../utils/archiveReader";
import { normalizeFileName } from "../../files/names";
import type { NewPlateInput } from "../../services/printCreation";
import type { ImportRequestBody } from "../../services/importService";
import type {
  ImportKit,
  ProviderLists,
  ResolvedModel,
  SourcedImport,
  ProviderTrending,
  ProviderDetails,
  InstanceHealth,
} from "../types";
import {
  getThingiverseAccessToken,
  readingThingiverse,
  thingiverseReadToken,
  thingiverseRefusal,
  type ThingiverseRead,
} from "./token";
import { thingiverseUserToken } from "./account";
import { likesCollectionName } from "../names";
import {
  fetchThingiverseCollectionThings,
  fetchThingiverseCollectionTitle,
  fetchThingiverseUserLikes,
  parseThingiverseCollectionUrl,
  parseThingiverseLikesUrl,
  resolveThingiverseThing,
  resolveThingiverseThingFromPage,
  ThingiverseAuthError,
  ThingiverseNsfwError,
  ThingiverseRateLimitError,
  type ThingiversePlateFile,
  type ThingiverseThingResolution,
  fetchThingiversePopular,
  checkThingiverseAccessToken,
} from "./api";
import manifest from "./manifest.generated";
import { detailsOf } from "../details";

const DOWNLOAD_CONCURRENCY = 2;
const NSFW_CODE = manifest.errorCodes.needsGrab;

type Thing = ResolvedModel & { plateFiles: ThingiversePlateFile[] };
/** What an import reads with, and whose it is, for the user's own sign-in an NSFW Thing may need. */
type ThingiverseImportAuth = ThingiverseRead & { userId: string };

/** The instance's App Token, else the user's own sign-in. */
async function requireToken(userId: string): Promise<ThingiverseRead> {
  const found = await thingiverseReadToken(userId);
  if (!found) {
    throw new HttpError(
      503,
      "Thingiverse isn't set up for you yet -- connect your Thingiverse account in Configuration > Providers, or ask an admin to add an App Token in Administration > Providers.",
    );
  }
  return found;
}

/** The Thing, read as the account its token is. One marked NSFW shows only to a signed-in account with NSFW content
 *  turned on, which the App Token never is: then it's what Grab read in the user's own tab, else the user's own
 *  sign-in, where they have one. */
async function readThing(
  thingId: string,
  auth: ThingiverseImportAuth,
  body?: ImportRequestBody,
): Promise<ThingiverseThingResolution | null> {
  try {
    return await resolveThingiverseThing(thingId, auth.token);
  } catch (err) {
    if (!(err instanceof ThingiverseNsfwError)) throw err;
    const fromPage = body?.thingiverse_thing
      ? await resolveThingiverseThingFromPage(thingId, body.thingiverse_thing, auth.token)
      : null;
    if (fromPage) return fromPage;
    const own = auth.own ? null : await thingiverseUserToken(auth.userId);
    if (!own) throw err;
    return readingThingiverse(auth.userId, { token: own, own: true }, (token) =>
      resolveThingiverseThing(thingId, token),
    );
  }
}

/** Every Thing File that isn't a model file or a script, an archive of the design included: a restore keeps only those
 *  its model kept, by where each was. */
function otherThingFiles(thing: Thing, kit: Pick<ImportKit, "isImportableFile">): ThingiversePlateFile[] {
  return thing.plateFiles.filter((file) => !kit.isImportableFile(file.name));
}

/** Every model file bundled with the Thing becomes its own plate on one print. Read and downloaded with the
 *  instance's App Token, which an admin sets, else the user's own sign-in. */
export const thingiverseImport: SourcedImport<ThingiverseImportAuth, Thing> = {
  requireAuth: async (userId) => ({ ...(await requireToken(userId)), userId }),
  async resolveModel(thingId, auth, body) {
    const resolved = await readThing(thingId, auth, body);
    return (
      resolved && {
        meta: resolved.meta,
        plateFiles: resolved.plateFiles,
        galleryImages: resolved.galleryImages.map((img) => ({ url: img.url, filename: img.name })),
      }
    );
  },
  async mapError(userId, err, auth) {
    if (err instanceof ThingiverseRateLimitError) return new HttpError(429, err.message);
    // 403, which a batch counts as unavailable: no token is at fault.
    if (err instanceof ThingiverseNsfwError) return new HttpError(403, err.message, NSFW_CODE);
    // What the import was read with, not what's stored now.
    if (err instanceof ThingiverseAuthError)
      return auth ? thingiverseRefusal(userId, auth, err) : new HttpError(400, err.message);
    return err;
  },
  missingMessage: "This Thingiverse Thing could not be found, or isn't accessible.",
  noFilesMessage: "None of this Thing's files could be downloaded.",
  nameHint: (thingId) => `thing-${thingId}`,
  listSiteFiles: otherThingFiles,
  async downloadModel(_target, thing, _token, _requested, kit) {
    // Scripts too, not only what becomes a plate: a customizable Thing publishes its .scad as an ordinary
    // Thing File, and createPrint files it beside the model so it can be generated again.
    const modelFiles = thing.plateFiles.filter((file) => kit.isImportableFile(file.name));
    const others = otherThingFiles(thing, kit);
    // An archive holds the design when no file beside it does (D4-H): opened for its model files, not kept whole.
    const wrapping = modelFiles.length
      ? []
      : others.filter((file) => isOpenedArchiveName(normalizeFileName(file.name)));
    const results = await mapWithConcurrency(modelFiles, DOWNLOAD_CONCURRENCY, (file) =>
      kit.downloadFile(file.url, file.name),
    );
    const downloaded = results
      .filter((result): result is { input: NewPlateInput } => result !== null && "input" in result)
      .map((result) => result.input);
    const opened = new Set<string>();
    let blocked = results.some((result) => result !== null && "rateLimited" in result);
    let failed = results.includes(null);
    for (const archive of wrapping) {
      if (blocked) break;
      let inside: NewPlateInput[] | null = null;
      try {
        inside = await kit.downloadSignedFile(archive, isThingiverseFileHost, THINGIVERSE_BLOCKED);
        if (!inside) failed = true;
      } catch (err) {
        // Turned away for coming too often: like a model file, that fails the import only if no mesh came.
        if (err instanceof HttpError && err.status === 429) blocked = true;
        // A disk's error, or any other refusal, stops the import, letting go of what came; one that isn't the
        // archive it's named like is kept as a file instead, like any other.
        else if (err instanceof HttpError || typeof (err as NodeJS.ErrnoException).code === "string") {
          await Promise.all(
            downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)),
          );
          throw err;
        }
      }
      if (inside?.length) {
        downloaded.push(...inside);
        opened.add(archive.url);
      }
    }
    const meshed = downloaded.some((input) => kit.isMeshFile(input.filename));
    // With no mesh or laser file among what came, one of the design's that didn't may have been it, or a sliced file
    // the model stands on: rather than keep the rest as all there is, looking whole, the import fails.
    if (!meshed && (failed || blocked)) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw blocked ? new HttpError(429, THINGIVERSE_BLOCKED) : new HttpError(502, THINGIVERSE_FILE_FAILED);
    }
    // With no mesh or laser file among what came, its CAD and sliced files are the model's own too (K3), as they are.
    const standing = meshed
      ? []
      : firstAtEachPlace(
          others.filter((file) => !opened.has(file.url) && kit.isOwnWithoutMesh(file.name)),
          siteFilePlace,
        );
    for (const file of standing) {
      const got = await kit.downloadFile(file.url, file.name);
      // One that doesn't come fails the import, rather than leave the model in the library without what it stands on,
      // looking whole.
      if (!got || "rateLimited" in got) {
        await Promise.all(
          downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)),
        );
        throw got ? new HttpError(429, THINGIVERSE_BLOCKED) : new HttpError(502, THINGIVERSE_FILE_FAILED);
      }
      // Remembered by where it was on the site, as a restore's offer names it.
      downloaded.push({ ...got.input, importedFrom: siteFilePlace(file) });
    }
    // The rest -- instructions, pictures, archives of something else -- for the import to keep within its limit,
    // unless Thingiverse has just turned a request away for coming too often.
    if (!blocked) kit.offerFiles(others.filter((file) => !opened.has(file.url) && !standing.includes(file)));
    return downloaded;
  },
};

const THINGIVERSE_FILE_FAILED =
  "Thingiverse didn't hand over one of this Thing's files. Try the import again in a while.";
const THINGIVERSE_BLOCKED =
  "Thingiverse blocked a file download with a rate-limit challenge (Cloudflare). This usually clears after a while -- wait, then retry the same import.";

/** Thingiverse's files are on its CDN. */
function isThingiverseFileHost(hostname: string): boolean {
  return hostname === "cdn.thingiverse.com";
}

/** Read with the instance's App Token, else the user's own sign-in. */
export const thingiverseTrending: ProviderTrending = {
  async fetch(userId, limit) {
    const found = await thingiverseReadToken(userId);
    if (!found) return "thingiverseToken";
    return readingThingiverse(userId, found, (token) => fetchThingiversePopular(limit, token));
  },
  // Kept for everyone, but a user with neither is asked to connect.
  setup: async (userId) => ((await thingiverseReadToken(userId)) ? null : "thingiverseToken"),
};

/** Anyone's Likes, or a collection, read with the instance's App Token, else the user's own sign-in. */
export const thingiverseLists: ProviderLists = {
  async read(userId, url) {
    const likes = parseThingiverseLikesUrl(url);
    const collection = likes ? null : parseThingiverseCollectionUrl(url);
    if (!likes && !collection) throw new HttpError(400, "Not a Thingiverse Likes or Collection URL");
    const [title, listing] = await readingThingiverse(userId, await requireToken(userId), async (accessToken) =>
      likes
        ? ([
            `${likes.username}'s Thingiverse Likes`,
            await fetchThingiverseUserLikes(likes.username, accessToken),
          ] as const)
        : Promise.all([
            fetchThingiverseCollectionTitle(collection!.collectionId, accessToken),
            fetchThingiverseCollectionThings(collection!.collectionId, accessToken),
          ]),
    );
    if (!listing.entries.length) {
      throw new HttpError(
        400,
        likes
          ? "Could not load this user's likes -- check the username and try again"
          : "Could not load this collection's models",
      );
    }
    return {
      title,
      total: listing.entries.length,
      truncated: listing.truncated,
      entries: listing.entries.map((e) => ({ externalId: e.thingId, title: e.title, cover: e.cover })),
    };
  },
  async start(userId, url) {
    const likes = parseThingiverseLikesUrl(url);
    if (likes) {
      return {
        batch: {
          ready: async () => void (await requireToken(userId)),
          title: async () => likesCollectionName(likes.username, manifest.id),
          label: () => `@${likes.username}'s Likes`,
        },
      };
    }
    const collection = parseThingiverseCollectionUrl(url);
    if (!collection) throw new HttpError(400, "Not a Thingiverse Likes or Collection URL");
    const { collectionId } = collection;
    return {
      batch: {
        ready: async () => void (await requireToken(userId)),
        title: async () =>
          (await readingThingiverse(userId, await requireToken(userId), (token) =>
            fetchThingiverseCollectionTitle(collectionId, token),
          )) ?? `Thingiverse Collection ${collectionId}`,
      },
    };
  },
  rateLimitText:
    "blocked by Thingiverse's rate-limit protection (too many requests at once) — wait a while, then retry",
  authText: "failed because Thingiverse turned down the sign-in it was read with",
  unavailableText:
    "unavailable (deleted, private, or marked NSFW: import those with Thingport Grab on thingiverse.com)",
};

/** Read as its imports are. */
export const thingiverseDetails: ProviderDetails = {
  async read(userId, thingId) {
    const found = await thingiverseImport.requireAuth(userId, thingId);
    try {
      return detailsOf(await thingiverseImport.resolveModel(thingId, found));
    } catch (err) {
      throw await thingiverseImport.mapError(userId, err, found);
    }
  },
  missingMessage: thingiverseImport.missingMessage,
};

/** The instance's App Token, tested against the API. */
export async function thingiverseInstanceHealth(): Promise<InstanceHealth> {
  const token = await getThingiverseAccessToken();
  return token ? checkThingiverseAccessToken(token) : "not_configured";
}
