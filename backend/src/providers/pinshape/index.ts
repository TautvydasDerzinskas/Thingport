// Pinshape's bundle: this folder, providers/pinshape/ at the repository's root (its manifest and links, which all
// three packages share), the app's frontend/src/providers/pinshape/ and Grab's extension/src/providers/pinshape/.
// Wired in by providers/registry.ts here, frontend/src/providers/collectionTiles.ts in the app, and the tables in
// extension/src/providers/ in Grab.
//
// Outside them, and why:
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.
// - How its likes are named after whose they are, by its profile addresses (`/users/<id>-<name>`), in
//   syncLikesUsername (providers/names.ts), which reads every provider's.

import fs from "node:fs/promises";
import { z } from "zod";
import type { LinkSigner, OfferedFile } from "../../import/siteFiles";
import { CLOUDFLARE_BLOCKED_CODE } from "../../services/flaresolverr";
import type { NewPlateInput } from "../../services/printCreation";
import { firstAtEachPlace, siteFilePlace } from "../../utils/fileFolder";
import { HttpError } from "../../utils/fileUtils";
import { MANIFESTS } from "../index.generated";
import { detailsOf } from "../details";
import type {
  ImportKit,
  ProviderDetails,
  ProviderList,
  ProviderLists,
  ProviderTrending,
  SourcedImport,
} from "../types";
import {
  fetchPinshapeCollection,
  fetchPinshapeLikes,
  fetchPinshapePopular,
  isPinshapeFileHost,
  parsePinshapeCollectionUrl,
  parsePinshapeLikesUrl,
  PinshapeAuthError,
  PinshapeBlockedError,
  pinshapeLikesName,
  type PinshapeFile,
  type PinshapeListing,
  type PinshapeModelResolution,
  PinshapeRateLimitError,
  resolvePinshapeDownload,
  resolvePinshapeModel,
} from "./api";
import { getUserPinshapeCookie, markPinshapeSessionRejected, PINSHAPE_CONNECT } from "./session";

const SESSION_CODE = MANIFESTS.pinshape.errorCodes.session;
const FILE_FAILED = "Pinshape didn't hand over one of this model's files. Try the import again in a while.";
const BLOCKED =
  "Pinshape blocked the file download (rate limit). This usually clears after a while -- wait, then retry the same import.";

/** Pinshape's errors as the HttpErrors an import reports; a rejected sign-in is remembered, so the app can say so. */
async function pinshapeFailure(userId: string, err: unknown): Promise<unknown> {
  if (err instanceof PinshapeAuthError) {
    await markPinshapeSessionRejected(userId);
    // 400, not 401: the frontend treats any 401 as an expired Thingport session.
    return new HttpError(400, err.message, SESSION_CODE);
  }
  if (err instanceof PinshapeRateLimitError) return new HttpError(429, err.message);
  // Its own code, so a sync waits rather than failing the model.
  if (err instanceof PinshapeBlockedError) return new HttpError(403, err.message, CLOUDFLARE_BLOCKED_CODE);
  return err;
}

const isZip = (file: PinshapeFile) => /\.zip$/i.test(file.name);

/** The design: its mesh files and scripts, and zips of them. */
const designOf = (files: readonly PinshapeFile[], kit: Pick<ImportKit, "isImportableFile">) =>
  files.filter((file) => kit.isImportableFile(file.name) || isZip(file));

/** What else the model stands on (K3) when no mesh or laser file came of its design, a zip's included: its CAD and
 *  sliced files, as they are; of several at one place, the first. */
const standingOf = (
  files: readonly PinshapeFile[],
  design: readonly PinshapeFile[],
  downloaded: readonly NewPlateInput[],
  kit: Pick<ImportKit, "isMeshFile" | "isOwnWithoutMesh">,
) =>
  downloaded.some((input) => kit.isMeshFile(input.filename))
    ? []
    : firstAtEachPlace(
        files.filter((file) => !design.includes(file) && kit.isOwnWithoutMesh(file.name)),
        siteFilePlace,
      );

/** `files` offered as a site's other files, each one's signed link asked for only once the import plans to keep it. */
function offersOf(files: readonly PinshapeFile[], cookie: string): OfferedFile[] {
  const sign: LinkSigner = async (planned, { signal }) => {
    const links = new Map<OfferedFile, string>();
    for (const offer of planned) {
      if (signal.aborted) break;
      const file = files.find((one) => one.path === offer.id);
      if (!file) continue;
      try {
        links.set(offer, await resolvePinshapeDownload(file.path, cookie));
      } catch (err) {
        // Turned away for coming too often: none of the rest is asked for.
        if (err instanceof PinshapeRateLimitError) throw new HttpError(429, err.message);
        // A sign-in turned down, or a block: a restore of many models stops on it, and an import goes on without the
        // files. Nothing is remembered here, as a signer changes no state.
        if (err instanceof PinshapeAuthError) throw new HttpError(400, err.message, SESSION_CODE);
        if (err instanceof PinshapeBlockedError) throw new HttpError(403, err.message, CLOUDFLARE_BLOCKED_CODE);
        // A file Pinshape doesn't hand over is left out; the import shows it as not come.
      }
    }
    return links;
  };
  return files.map((file) => ({ name: file.name, url: sign, id: file.path }));
}

/** A model's details are anyone's to read, from its page; its files need the user's sign-in, each file's download
 *  link redirecting to a signed link to it. Its files one by one, or the zip of them all where it lists none. */
export const pinshapeImport: SourcedImport<string, PinshapeModelResolution> = {
  async requireAuth(userId) {
    const cookie = await getUserPinshapeCookie(userId);
    if (!cookie) throw new HttpError(400, PINSHAPE_CONNECT, SESSION_CODE);
    return cookie;
  },
  resolveModel: (modelId) => resolvePinshapeModel(modelId),
  mapError: pinshapeFailure,
  missingMessage: "This Pinshape model could not be found, or isn't public.",
  noFilesMessage: "This Pinshape model has no files Thingport can import.",
  async downloadModel(_target, resolved, cookie, _requested, kit) {
    if (!resolved.files.length && !resolved.zipPath && resolved.price) {
      throw new HttpError(403, `This is a paid Pinshape model (${resolved.price}): Thingport can't download it.`);
    }
    // Where it lists no files, the zip of them all, whose other files are offered from it.
    const listed = resolved.files.length || !resolved.zipPath;
    const design: PinshapeFile[] = listed
      ? designOf(resolved.files, kit)
      : [{ name: `pinshape-${resolved.modelId}.zip`, path: resolved.zipPath! }];
    const downloaded: NewPlateInput[] = [];
    // A design file that didn't come: with no mesh among those that did, what the model stands on is unknown.
    let failed = false;
    const fetchEach = async (files: readonly PinshapeFile[]) => {
      for (const file of files) {
        const url = await resolvePinshapeDownload(file.path, cookie);
        if (!kit.isImportableFile(file.name) && !isZip(file)) {
          // A CAD or sliced file of a design with no mesh, as it is. One that doesn't come fails the import, rather
          // than leave the model in the library without what it stands on, looking whole.
          const got = await kit.downloadFile(url, file.name);
          if (got && "rateLimited" in got) throw new HttpError(429, BLOCKED);
          if (!got) throw new HttpError(502, FILE_FAILED);
          // Remembered by where it was on the site, as a restore's offer names it.
          downloaded.push({ ...got.input, importedFrom: siteFilePlace(file) });
          continue;
        }
        const inputs = await kit.downloadSignedFile({ url, name: file.name }, isPinshapeFileHost, BLOCKED, {
          others: !listed,
        });
        if (inputs) downloaded.push(...inputs);
        else failed = true;
      }
    };
    let own = design;
    try {
      await fetchEach(design);
      // Rather than a sliced file gone and the model kept as its CAD alone, looking whole.
      if (failed && !downloaded.some((input) => kit.isMeshFile(input.filename))) throw new HttpError(502, FILE_FAILED);
      if (listed) {
        const standing = standingOf(resolved.files, design, downloaded, kit);
        await fetchEach(standing);
        own = [...design, ...standing];
      }
    } catch (err) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw err;
    }
    if (listed) {
      const kept = new Set(own);
      kit.offerFiles(
        offersOf(
          resolved.files.filter((file) => !kept.has(file)),
          cookie,
        ),
      );
    }
    return downloaded;
  },
  // A model whose page lists no files came as a zip, which is downloaded again.
  listSiteFiles: (resolved, kit, cookie) =>
    resolved.files.length
      ? offersOf(
          resolved.files.filter((file) => !kit.isImportableFile(file.name) && !isZip(file)),
          cookie,
        )
      : null,
};

export const pinshapeTrending: ProviderTrending = { fetch: (_userId, limit) => fetchPinshapePopular(limit) };

/** A collection, or someone's likes, from a Pinshape link; anyone's to read. A collection's first `maxItems`. */
async function listOf(url: string, maxItems?: number): Promise<ProviderList & { title: string }> {
  const likes = parsePinshapeLikesUrl(url);
  const collection = likes ? null : parsePinshapeCollectionUrl(url);
  if (!likes && !collection) throw new HttpError(400, "Not a link to a Pinshape collection or someone's likes");
  try {
    let title: string;
    let listing: PinshapeListing;
    if (likes) {
      const found = await fetchPinshapeLikes(likes.userId, likes.name);
      if (!found) throw new HttpError(404, "There's no such Pinshape user.");
      title = pinshapeLikesName(found.owner);
      listing = found;
    } else {
      const found = await fetchPinshapeCollection(collection!.collectionId, maxItems);
      if (!found) throw new HttpError(404, "That collection can't be found. It may have been deleted.");
      title = found.info.name;
      listing = found;
    }
    return {
      title,
      total: listing.total,
      truncated: listing.truncated,
      entries: listing.entries.map((e) => ({ externalId: e.modelId, title: e.title, cover: e.cover })),
    };
  } catch (err) {
    if (err instanceof PinshapeRateLimitError) throw new HttpError(429, err.message);
    if (err instanceof PinshapeBlockedError) throw new HttpError(503, err.message);
    throw err;
  }
}

export const pinshapeLists: ProviderLists = {
  async read(_userId, url) {
    const list = await listOf(url);
    if (!list.entries.length) throw new HttpError(400, `"${list.title}" has no models Thingport can import`);
    return list;
  },
  modelIds: z
    .array(z.string().regex(/^\d{1,12}$/))
    .min(1)
    .max(1000),
  async start(userId, url) {
    // Only its title: the first page has it.
    const { title } = await listOf(url, 1);
    return {
      batch: {
        // Each model's import reads the sign-in itself.
        async ready() {
          if (!(await getUserPinshapeCookie(userId))) throw new HttpError(503, PINSHAPE_CONNECT);
        },
        title: async () => title,
      },
    };
  },
};

/** Its models' details, read without a sign-in, which only their files need. */
export const pinshapeDetails: ProviderDetails = {
  read: async (_userId, modelId) => detailsOf(await resolvePinshapeModel(modelId)),
  missingMessage: pinshapeImport.missingMessage,
  mapError: pinshapeFailure,
};
