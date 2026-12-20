// YouMagine's bundle: this folder, providers/youmagine/ at the repository's root (its manifest and links, which all
// three packages share), the app's frontend/src/providers/youmagine/ and Grab's extension/src/providers/youmagine/.
// Wired in by providers/registry.ts here, frontend/src/providers/collectionTiles.ts in the app, and the tables in
// extension/src/providers/ in Grab.
//
// Outside them, and why:
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.
// - Its category names, in frontend/src/components/categoryMapping/providerCategories.json with every provider's.
// - Its Premium Content License, in services/licenseCatalog.ts with every site's own licence.

import fs from "node:fs/promises";
import { z } from "zod";
import { isJunk, normalizeFileName } from "../../files/names";
import type { LinkSigner, OfferedFile } from "../../import/siteFiles";
import type { NewPlateInput } from "../../services/printCreation";
import { firstAtEachPlace } from "../../utils/fileFolder";
import { HttpError } from "../../utils/fileUtils";
import { detailsOf } from "../details";
import { MANIFESTS } from "../index.generated";
import type {
  ImportKit,
  ProviderDetails,
  ProviderList,
  ProviderLists,
  ProviderTrending,
  SourcedImport,
} from "../types";
import {
  fetchYoumagineFeatured,
  fetchYoumagineWishlist,
  isYoumagineFileHost,
  isYoumagineWishlistUrl,
  resolveYoumagineDownload,
  resolveYoumagineModel,
  withoutUploadNumber,
  YOUMAGINE_WISHLIST_NAME,
  YoumagineAuthError,
  type YoumagineFile,
  type YoumagineModelResolution,
  YoumagineRateLimitError,
  type YoumagineSession,
} from "./api";
import {
  getUserYoumagineSession,
  keepRenewedYoumagineSession,
  YOUMAGINE_CONNECT,
  youmagineRejection,
  withYoumagineSession,
} from "./session";

const SESSION_CODE = MANIFESTS.youmagine.errorCodes.session;
const RATE_LIMITED = "YouMagine rate-limited Thingport. Wait a while, then try again.";
const FILE_FAILED = "YouMagine didn't hand over one of this design's files. Try the import again in a while.";
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;

/** YouMagine's errors as the HttpErrors an import reports. A rejected sign-in was remembered where it was turned down
 *  (`youmagineRejection`), so the app can say so. */
async function youmagineFailure(_userId: string, err: unknown): Promise<unknown> {
  if (err instanceof YoumagineAuthError) {
    // 400, not 401: the frontend treats any 401 as an expired Thingport session.
    return new HttpError(400, err.message, SESSION_CODE);
  }
  if (err instanceof YoumagineRateLimitError) return new HttpError(429, err.message);
  return err;
}

function paidRefusal(price: string): HttpError {
  return new HttpError(
    403,
    `This is a paid YouMagine design (${price}) you haven't bought: Thingport imports the ones you own. Buy it on ` +
      "youmagine.com first.",
  );
}

// `models.zip.` is a zip too, as isImportableFile reads names.
const isZip = (file: YoumagineFile) => /\.zip$/i.test(normalizeFileName(file.name));

/** A file's name as Thingport keeps it: normalised, without the upload number some older ones start with. */
const keptName = (file: YoumagineFile) => withoutUploadNumber(normalizeFileName(file.name));

/** The design: its model files and scripts, and zips of them. What a computer left beside them (`._models.zip`, a Mac's)
 *  never is: it isn't a zip, and unpacking it would fail the import. */
const designOf = (files: readonly YoumagineFile[], kit: Pick<ImportKit, "isImportableFile">) =>
  files.filter((file) => !isJunk(file.name) && (kit.isImportableFile(file.name) || isZip(file)));

/** What else the model stands on (K3) when no mesh or laser file came of its design, a zip's included: its CAD and
 *  sliced files, as they are; of several by one name, the first. */
const standingOf = (
  files: readonly YoumagineFile[],
  design: readonly YoumagineFile[],
  downloaded: readonly NewPlateInput[],
  kit: Pick<ImportKit, "isMeshFile" | "isOwnWithoutMesh">,
) =>
  downloaded.some((input) => kit.isMeshFile(input.filename))
    ? []
    : firstAtEachPlace(
        files.filter((file) => !design.includes(file) && !isJunk(file.name) && kit.isOwnWithoutMesh(file.name)),
        keptName,
      );

/** `files` offered as the design's other files, each one's download link asked for only once the import plans to keep
 *  it. Only the user's own copy of the page lists the links, so where `files` came from another (a restore's), it's
 *  read again with their sign-in first. A file is asked for by its name as the page lists it: of several by one name,
 *  only the first is kept. Whatever newer session YouMagine answers with is kept too. */
function offersOf(
  userId: string,
  slug: string,
  files: readonly YoumagineFile[],
  session: YoumagineSession,
): OfferedFile[] {
  const sign: LinkSigner = async (planned, { signal }) => {
    const links = new Map<OfferedFile, string>();
    const used = session.session;
    try {
      let listed = files;
      if (planned.some((offer) => !files.find((file) => file.name === offer.id)?.download)) {
        const page = await resolveYoumagineModel(slug, session);
        if (page && !page.signedIn) throw new YoumagineAuthError();
        listed = page?.files ?? [];
      }
      for (const offer of planned) {
        if (signal.aborted) break;
        const file = listed.find((one) => one.name === offer.id && one.download);
        if (!file) continue;
        try {
          links.set(offer, await resolveYoumagineDownload(file.download!, session));
        } catch (err) {
          // Turned away for coming too often, or the sign-in turned down: none of the rest is asked for.
          if (err instanceof YoumagineRateLimitError || err instanceof YoumagineAuthError) throw err;
          // A file YouMagine doesn't hand over is left out; the import shows it as not come.
        }
      }
      return links;
    } catch (err) {
      // Turned away: the import stops asking, and a run of restores stops on it. A sign-in turned down leaves the rest
      // out and isn't remembered as such: an import that keeps nothing beside its model mustn't log the user out of
      // YouMagine.
      if (err instanceof YoumagineRateLimitError) throw new HttpError(429, err.message);
      if (err instanceof YoumagineAuthError) throw new HttpError(401, err.message, SESSION_CODE);
      throw err;
    } finally {
      await keepRenewedYoumagineSession(userId, used, session).catch(() => undefined);
    }
  };
  return files.map((file) => ({ name: keptName(file), url: sign, id: file.name, size: file.size }));
}

/** A design's details are anyone's to read; its files go to a signed-in user, a free design's to anyone and a sold
 *  one's to its buyers, each file as its designer uploaded it, a zip unpacked. Only the user's own copy of its page
 *  lists the download links, so it's read again with their sign-in. */
export const youmagineImport: SourcedImport<YoumagineSession, YoumagineModelResolution> = {
  async requireAuth(userId) {
    const session = await getUserYoumagineSession(userId);
    if (!session) throw new HttpError(400, YOUMAGINE_CONNECT, SESSION_CODE);
    return session;
  },
  resolveModel: (slug) => resolveYoumagineModel(slug),
  mapError: youmagineFailure,
  missingMessage: "This YouMagine design could not be found. It may have been taken down.",
  noFilesMessage: "This YouMagine design has no files Thingport can import.",
  async downloadModel({ userId }, resolved, session, _requested, kit) {
    const used = session.session;
    const downloaded: NewPlateInput[] = [];
    try {
      const page = await resolveYoumagineModel(resolved.slug, session);
      if (!page) return [];
      // A page that isn't a signed-in user's lists no downloads at all: the sign-in didn't take.
      if (!page.signedIn) throw new YoumagineAuthError();
      const fetchEach = async (files: readonly YoumagineFile[]) => {
        for (const file of files) {
          const url = await resolveYoumagineDownload(file.download!, session);
          const name = keptName(file);
          if (!kit.isImportableFile(file.name) && !isZip(file)) {
            // A CAD or sliced file of a design with no model file, as it is.
            const got = await kit.downloadFile(url, name);
            if (got && "rateLimited" in got) throw new HttpError(429, RATE_LIMITED);
            if (!got) throw new HttpError(502, FILE_FAILED);
            downloaded.push(got.input);
            continue;
          }
          // Null when it didn't download at all, as against a zip with nothing in it worth importing: one missing file
          // fails the import, rather than leave the design in the library without it, looking whole.
          const got = await kit.downloadSignedFile({ url, name }, isYoumagineFileHost, RATE_LIMITED);
          if (got === null) throw new HttpError(502, FILE_FAILED);
          downloaded.push(...got);
        }
      };
      const design = designOf(page.files, kit);
      const wanted = design.filter((file) => file.download);
      await fetchEach(wanted);
      const standing = standingOf(page.files, design, downloaded, kit).filter((file) => file.download);
      await fetchEach(standing);
      if (!wanted.length && !standing.length) {
        // A sold design's page offers its files for sale until it's bought, in place of each download.
        if (page.price && page.files.some((file) => !file.download)) throw paidRefusal(page.price);
        return [];
      }
      const kept = new Set([...design, ...standing]);
      kit.offerFiles(
        offersOf(
          userId,
          resolved.slug,
          page.files.filter((file) => file.download && !kept.has(file) && !isJunk(file.name)),
          session,
        ),
      );
      return downloaded;
    } catch (err) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw await youmagineRejection(userId, used, err);
    } finally {
      await keepRenewedYoumagineSession(userId, used, session).catch(() => undefined);
    }
  },
  listSiteFiles: (resolved, kit, session, { userId }) =>
    offersOf(
      userId,
      resolved.slug,
      resolved.files.filter((file) => !isJunk(file.name) && !kit.isImportableFile(file.name) && !isZip(file)),
      session,
    ),
};

export const youmagineTrending: ProviderTrending = { fetch: (_userId, limit) => fetchYoumagineFeatured(limit) };

/** The designs on the user's wishlist, the only list of theirs YouMagine shows Thingport. */
async function wishlistOf(userId: string, url: string): Promise<ProviderList & { title: string }> {
  if (!isYoumagineWishlistUrl(url)) throw new HttpError(400, "Not a link to your YouMagine wishlist");
  try {
    const wishlist = await withYoumagineSession(userId, async (session) => {
      if (!session) throw new HttpError(400, YOUMAGINE_CONNECT, SESSION_CODE);
      return fetchYoumagineWishlist(session);
    });
    return {
      title: YOUMAGINE_WISHLIST_NAME,
      total: wishlist.total,
      truncated: wishlist.truncated,
      entries: wishlist.entries.map((entry) => ({ externalId: entry.slug, title: entry.title, cover: entry.cover })),
    };
  } catch (err) {
    throw await youmagineFailure(userId, err);
  }
}

export const youmagineLists: ProviderLists = {
  async read(userId, url) {
    const list = await wishlistOf(userId, url);
    if (!list.entries.length) throw new HttpError(400, "Your YouMagine wishlist is empty");
    return list;
  },
  modelIds: z.array(z.string().regex(SLUG)).min(1).max(1000),
  async start(userId, url) {
    const { title } = await wishlistOf(userId, url);
    return {
      batch: {
        // Each design's import reads the sign-in itself, which has to still be there when the job runs.
        async ready() {
          if (!(await getUserYoumagineSession(userId))) throw new HttpError(503, YOUMAGINE_CONNECT);
        },
        title: async () => title,
      },
    };
  },
};

/** Its designs' details, read without a sign-in, which only their files need. */
export const youmagineDetails: ProviderDetails = {
  read: async (_userId, slug) => detailsOf(await resolveYoumagineModel(slug)),
  missingMessage: youmagineImport.missingMessage,
  mapError: youmagineFailure,
};
