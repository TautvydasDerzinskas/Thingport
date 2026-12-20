// MyMiniFactory's bundle: this folder, providers/myminifactory/ at the repository's root (its manifest and links,
// which all three packages share), the app's frontend/src/providers/myminifactory/ and Grab's
// extension/src/providers/myminifactory/. Wired in by providers/registry.ts and providers/routes.ts here,
// frontend/src/providers/collectionTiles.ts in the app, and the tables in extension/src/providers/ in Grab.
//
// Outside them, and why:
// - settings: its API key is the Setting row myminifactory_api_key (apiKey.ts), an instance-wide one.
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.

import fs from "node:fs/promises";
import path from "node:path";
import type { LinkSigner, OfferedFile } from "../../import/siteFiles";
import { HttpError } from "../../utils/fileUtils";
import { maybeSleep } from "../../utils/concurrency";
import { firstAtEachPlace, joinFolders, siteFilePlace } from "../../utils/fileFolder";
import type { NewPlateInput } from "../../services/printCreation";
import { getMyminifactoryApiKey } from "./apiKey";
import type {
  ImportKit,
  ProviderLists,
  ResolvedModel,
  SourcedImport,
  ProviderTrending,
  ProviderDetails,
  InstanceHealth,
} from "../types";
import { MANIFESTS } from "../index.generated";
import {
  fetchMyminifactoryArchives,
  fetchMyminifactoryCollectionObjects,
  isMyminifactoryFileHost,
  listMyminifactoryLibraryFiles,
  MyminifactoryAuthError,
  type MyminifactoryLibraryFile,
  MyminifactoryRateLimitError,
  MyminifactorySessionExpiredError,
  parseMyminifactoryCollectionUrl,
  resolveMyminifactoryDownload,
  resolveMyminifactoryLibraryDownload,
  resolveMyminifactoryObject,
  fetchMyminifactoryPopular,
  checkMyminifactoryApiKey,
} from "./api";
import { getUserMyminifactoryCookie, markMyminifactoryCookieRejected } from "./session";
import { detailsOf } from "../details";

const SESSION_CODE = MANIFESTS.myminifactory.errorCodes.session;
const BLOCKED =
  "MyMiniFactory blocked the file download (rate limit or Cloudflare challenge). This usually clears after a while -- wait, then retry the same import.";
const MISSING = "This MyMiniFactory object could not be found, or isn't public.";
const CONNECT =
  "Connect your MyMiniFactory account in Configuration > Providers (or visit myminifactory.com with Thingport Grab), then import it again.";
/** Every model file is its own request; spaced out a little, as the site's own pages would be. */
const FILE_DELAY_MS = 500;

type MyminifactoryObject = ResolvedModel & { paid: boolean; archives: boolean };

/** One signed MyMiniFactory download, unpacked into model files when it's a zip, what else it holds offered as the
 *  site's other files (in `folder`, where its files go). */
async function downloadFile(
  url: string,
  kit: ImportKit,
  suggestedName?: string,
  folder: string | null = null,
): Promise<NewPlateInput[] | null> {
  const name = suggestedName ?? decodeURIComponent(new URL(url).pathname.split("/").pop() || "myminifactory-file");
  return kit.downloadSignedFile({ url, name }, isMyminifactoryFileHost, BLOCKED, { others: true, folder });
}

/** Whether a model can be made of `name` (K3): a mesh or laser file, a script, a zip of them, or, with none of those,
 *  a CAD or sliced file. */
const standsAlone = (kit: ImportKit) => (name: string) =>
  kit.isImportableFile(name) || kit.isOwnWithoutMesh(name) || path.extname(name).toLowerCase() === ".zip";

const isZipName = (name: string) => path.extname(name).toLowerCase() === ".zip";

/** A library listing's design: its mesh files, scripts and zips. */
const libraryDesign = (files: readonly MyminifactoryLibraryFile[], kit: ImportKit) =>
  files.filter((file) => kit.isImportableFile(file.name) || isZipName(file.name));

/** What else a library listing's model stands on (K3) when no mesh or laser file came of its design, a zip's included:
 *  its CAD and sliced files, as they are; of several at one place, the first. */
const libraryStanding = (
  files: readonly MyminifactoryLibraryFile[],
  design: readonly MyminifactoryLibraryFile[],
  downloaded: readonly NewPlateInput[],
  kit: ImportKit,
) =>
  downloaded.some((input) => kit.isMeshFile(input.filename))
    ? []
    : firstAtEachPlace(
        files.filter((file) => !design.includes(file) && kit.isOwnWithoutMesh(file.name)),
        siteFilePlace,
      );

/** Library files offered as the site's other files, each one's signed link asked for only once it's planned. */
function libraryOffers(files: readonly MyminifactoryLibraryFile[], cookie: string): OfferedFile[] {
  const sign: LinkSigner = async (planned, { signal }) => {
    const links = new Map<OfferedFile, string>();
    for (const offer of planned) {
      const file = files.find((one) => one.path === offer.id);
      if (!file) continue;
      await maybeSleep(FILE_DELAY_MS);
      if (signal.aborted) break;
      try {
        const url = await resolveMyminifactoryLibraryDownload(file.path, cookie);
        if (url) links.set(offer, url);
      } catch (err) {
        // Turned away, or the sign-in run out: the import stops asking, and a run of restores stops on it. A file
        // MyMiniFactory doesn't hand over is left out, and the import shows it as not come.
        if (isRateLimit(err)) throw new HttpError(429, BLOCKED);
        if (err instanceof MyminifactorySessionExpiredError) throw new HttpError(401, err.message, SESSION_CODE);
      }
    }
    return links;
  };
  return files.map((file) => ({ name: file.name, url: sign, id: file.path, folder: file.folder ?? null }));
}

const FILE_FAILED = "MyMiniFactory didn't hand over one of this model's files. Try the import again in a while.";
const ARCHIVE_FAILED = "MyMiniFactory didn't hand over one of this model's archives. Try the import again in a while.";

/** A free object's archives, as anyone may download them from its page's Download button, each unpacked into its
 *  model files (each in a folder named after it when there are several). Null when they aren't for anyone: an
 *  archive the button sends to a sign-in, or archives Thingport can't open (RAR), which come from the user's library
 *  instead, where MyMiniFactory has unpacked them. Throws when one doesn't download, rather than make a model of the
 *  rest: a later import would find it and never fetch what's missing. */
async function downloadFreeArchives(objectId: string, kit: ImportKit): Promise<NewPlateInput[] | null> {
  const archives = await fetchMyminifactoryArchives(objectId);
  const zips = archives.filter((archive) => /\.zip$/i.test(archive.name));
  if (!zips.length || zips.length < archives.length) return null;
  const downloaded: NewPlateInput[] = [];
  const discard = () =>
    Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
  try {
    for (const archive of zips) {
      const download = await resolveMyminifactoryDownload(objectId, archive.id);
      if (download.kind !== "file") {
        await discard();
        return null;
      }
      await maybeSleep(FILE_DELAY_MS);
      const folder = zips.length > 1 ? archive.name.replace(/\.zip$/i, "") : null;
      // Null when it didn't download at all, as against a zip with nothing in it worth importing.
      const inputs = await kit.downloadSignedFile(
        { url: download.url, name: archive.name },
        isMyminifactoryFileHost,
        BLOCKED,
        { others: true, folder },
      );
      if (inputs === null) throw new HttpError(502, ARCHIVE_FAILED);
      downloaded.push(...inputs.map((input) => ({ ...input, folder: joinFolders(folder, input.folder) })));
    }
  } catch (err) {
    await discard();
    throw err;
  }
  // Anyone's to download and downloaded: what's in them is all there is, whether or not a model can be made of it.
  return downloaded;
}

/** Whether `err` says MyMiniFactory is turning requests away for now, which holds for the user's library too. */
const isRateLimit = (err: unknown) =>
  err instanceof MyminifactoryRateLimitError || (err instanceof HttpError && err.status === 429);

/** As the user, from their MyMiniFactory library: what Thingport can't download anonymously. */
async function downloadFromLibrary(
  userId: string,
  objectId: string,
  paid: boolean,
  kit: ImportKit,
): Promise<NewPlateInput[]> {
  const cookie = await getUserMyminifactoryCookie(userId);
  if (!cookie) {
    throw new HttpError(
      403,
      paid
        ? `This is a paid MyMiniFactory model, so it downloads only from the account that bought it. ${CONNECT}`
        : `This MyMiniFactory model downloads only when signed in. ${CONNECT}`,
    );
  }
  const downloaded: NewPlateInput[] = [];
  try {
    const files = await listMyminifactoryLibraryFiles(objectId, cookie, standsAlone(kit));
    if (!files) {
      throw new HttpError(
        403,
        paid
          ? "This paid MyMiniFactory model isn't in your library: buy it on MyMiniFactory first, with the account connected to Thingport."
          : "MyMiniFactory doesn't let your account download this model.",
      );
    }
    // A design file that didn't come: with no mesh among those that did, what the model stands on is unknown.
    let failed = false;
    // Scripts come too, so a model published with the .scad it was generated from arrives generative.
    const fetchEach = async (each: readonly MyminifactoryLibraryFile[]) => {
      for (const file of each) {
        await maybeSleep(FILE_DELAY_MS);
        const url = await resolveMyminifactoryLibraryDownload(file.path, cookie);
        if (!kit.isImportableFile(file.name) && !isZipName(file.name)) {
          // A CAD or sliced file of a design with no mesh, as it is. One that doesn't come fails the import, rather
          // than leave the model in the library without what it stands on, looking whole.
          const got = url ? await kit.downloadFile(url, file.name) : null;
          if (got && "rateLimited" in got) throw new HttpError(429, BLOCKED);
          if (!got) throw new HttpError(502, FILE_FAILED);
          // Remembered by where it was on the site, as a restore's offer names it.
          downloaded.push({ ...got.input, folder: file.folder ?? null, importedFrom: siteFilePlace(file) });
          continue;
        }
        const inputs = url ? await downloadFile(url, kit, file.name, file.folder ?? null) : null;
        if (!inputs) {
          failed = true;
          continue;
        }
        downloaded.push(...inputs.map((input) => ({ ...input, folder: joinFolders(file.folder, input.folder) })));
      }
    };
    const design = libraryDesign(files, kit);
    await fetchEach(design);
    // Rather than a sliced file gone and the model kept as its CAD alone, looking whole.
    if (failed && !downloaded.some((input) => kit.isMeshFile(input.filename))) throw new HttpError(502, FILE_FAILED);
    const standing = libraryStanding(files, design, downloaded, kit);
    await fetchEach(standing);
    const own = [...design, ...standing];
    if (!downloaded.length && files.length) {
      throw new HttpError(
        400,
        !own.length
          ? "This model's files are in an archive Thingport can't open (such as RAR), and MyMiniFactory hasn't unpacked it."
          : "Couldn't download this model's files from your MyMiniFactory library. Try again later.",
      );
    }
    // Its other files -- instructions, renders, the parts no slicer takes -- for the import to keep within its limit.
    const kept = new Set(own);
    kit.offerFiles(
      libraryOffers(
        files.filter((file) => !kept.has(file)),
        cookie,
      ),
    );
    return downloaded;
  } catch (err) {
    await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    if (err instanceof MyminifactorySessionExpiredError) {
      await markMyminifactoryCookieRejected(userId);
      throw new HttpError(400, err.message, SESSION_CODE);
    }
    throw err;
  }
}

/** Metadata from the API (the instance's key). Files from /download when anyone may have them: one file, or a zip
 *  whose model files each become a plate; else, paid and login-only ones, from the user's own library. */
async function requireApiKey(): Promise<string> {
  const apiKey = await getMyminifactoryApiKey();
  if (!apiKey) {
    throw new HttpError(
      503,
      "MyMiniFactory import isn't configured for this instance yet -- ask an admin to add an API key in Administration > Providers.",
    );
  }
  return apiKey;
}

export const myminifactoryImport: SourcedImport<string, MyminifactoryObject> = {
  requireAuth: () => requireApiKey(),
  resolveModel: (objectId, apiKey) => resolveMyminifactoryObject(objectId, apiKey),
  async mapError(_userId, err) {
    if (err instanceof MyminifactoryRateLimitError) return new HttpError(429, err.message);
    // 400, not 401: see tryMakerworldCloudApi.
    if (err instanceof MyminifactoryAuthError) return new HttpError(400, err.message);
    return err;
  },
  missingMessage: MISSING,
  noFilesMessage: "This MyMiniFactory object has no model files Thingport can import.",
  async downloadModel({ userId, externalId }, object, _apiKey, _requested, kit) {
    // A free model's archives are anyone's to download, as its page offers them; paid models, and free ones whose
    // archives aren't, download as the user, from their library.
    if (!object.paid && object.archives) {
      let free: NewPlateInput[] | null;
      try {
        free = await downloadFreeArchives(externalId, kit);
      } catch (err) {
        // The library may have them where the page didn't answer, for someone signed in; without a sign-in, what
        // went wrong is the answer, not a request to sign in.
        if (isRateLimit(err) || !(await getUserMyminifactoryCookie(userId))) throw err;
        free = null;
      }
      return free ?? downloadFromLibrary(userId, externalId, false, kit);
    }
    const anonymous = object.paid ? null : await resolveMyminifactoryDownload(externalId);
    if (anonymous?.kind === "missing") throw new HttpError(404, MISSING);
    return anonymous?.kind === "file"
      ? ((await downloadFile(anonymous.url, kit)) ?? [])
      : downloadFromLibrary(userId, externalId, object.paid, kit);
  },
};

/** Read with the instance's API key. */
export const myminifactoryTrending: ProviderTrending = {
  async fetch(_userId, limit) {
    const key = await getMyminifactoryApiKey();
    return key ? fetchMyminifactoryPopular(limit, key) : "myminifactoryKey";
  },
};

function collectionOf(url: string): { username: string; slug: string } {
  const parsed = parseMyminifactoryCollectionUrl(url);
  if (!parsed) throw new HttpError(400, "Not a MyMiniFactory collection URL");
  return parsed;
}

/** Collections, read with the instance's API key; their paid models are left out. */
export const myminifactoryLists: ProviderLists = {
  async read(_userId, url) {
    const { username, slug } = collectionOf(url);
    const apiKey = await requireApiKey();
    let listing: Awaited<ReturnType<typeof fetchMyminifactoryCollectionObjects>>;
    try {
      listing = await fetchMyminifactoryCollectionObjects(username, slug, apiKey);
    } catch (err) {
      if (err instanceof MyminifactoryRateLimitError) throw new HttpError(429, err.message);
      // 400, not 401: the frontend treats any 401 as an expired Thingport session.
      if (err instanceof MyminifactoryAuthError) throw new HttpError(400, err.message);
      throw err;
    }
    if (listing && !listing.entries.length && listing.paid) {
      throw new HttpError(
        400,
        "Every model in this collection is paid, and Thingport can import MyMiniFactory's free models only.",
      );
    }
    if (!listing?.entries.length) throw new HttpError(400, "Could not load this collection's models");
    return {
      title: listing.title,
      total: listing.entries.length,
      truncated: listing.truncated,
      entries: listing.entries.map((e) => ({ externalId: e.objectId, title: e.title, cover: e.cover })),
    };
  },
  async start(_userId, url) {
    const { username, slug } = collectionOf(url);
    return {
      batch: {
        ready: async () => void (await requireApiKey()),
        title: async () =>
          (await fetchMyminifactoryCollectionObjects(username, slug, await requireApiKey(), 1).catch(() => null))
            ?.title ?? `MyMiniFactory Collection ${slug}`,
      },
    };
  },
  rateLimitText: "blocked by MyMiniFactory's rate-limit protection — wait a while, then retry",
  authText: "failed because the configured API key was rejected",
};

/** Read with the instance's API key, as its imports are. */
export const myminifactoryDetails: ProviderDetails = {
  read: async (_userId, objectId) => detailsOf(await resolveMyminifactoryObject(objectId, await requireApiKey())),
  missingMessage: MISSING,
  mapError: myminifactoryImport.mapError,
};

/** The instance's API key, tested against the API. */
export async function myminifactoryInstanceHealth(): Promise<InstanceHealth> {
  const apiKey = await getMyminifactoryApiKey();
  return apiKey ? checkMyminifactoryApiKey(apiKey) : "not_configured";
}
