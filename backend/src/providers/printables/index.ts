// Printables's bundle: this folder, providers/printables/ at the repository's root (its manifest and links, which all
// three packages share), the app's frontend/src/providers/printables/ and Grab's extension/src/providers/printables/.
// Wired in by providers/registry.ts and providers/routes.ts here, frontend/src/providers/collectionTiles.ts in the
// app, and the tables in extension/src/providers/ in Grab.
//
// Outside them, and why:
// - prisma/schema.prisma: its ProviderListing rows, a model of their own there, as the schema is one file.
// - Grab: content/panels/batch.ts reads a private collection as its owner within every provider's batch panel;
//   shared/urls.ts leaves its likes pages to the push (content.ts), and shared/storage.ts keeps its push's keys with
//   the others.
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.

import fs from "node:fs/promises";
import { firstAtEachPlace, siteFilePlace } from "../../utils/fileFolder";
import { HttpError } from "../../utils/fileUtils";
import type { LinkSigner, OfferedFile } from "../../import/siteFiles";
import type { NewPlateInput } from "../../services/printCreation";
import type {
  ImportKit,
  ImportTarget,
  ProviderLists,
  ResolvedModel,
  SourcedImport,
  ProviderTrending,
  ProviderDetails,
} from "../types";
import {
  fetchPrintablesCollectionEntries,
  fetchPrintablesCollectionTitle,
  parsePrintablesCollectionUrl,
  printablesFileKey,
  PrintablesTokenRejectedError,
  resolvePrintablesDownloadLinks,
  resolvePrintablesModel,
  type PrintablesPlateFile,
  fetchPrintablesTrending,
} from "./api";
import { notePrintablesImportWanted, printablesImportToken, rejectPrintablesSession } from "./session";
import manifest from "./manifest.generated";
import { detailsOf } from "../details";

type Model = ResolvedModel & { plateFiles: PrintablesPlateFile[]; otherFiles: PrintablesPlateFile[] };

/** The files' links, asked with the user's sign-in where there's a fresh one. One Printables turns down is remembered,
 *  and the links asked for without it, which works only while Printables lets signed-out requests have files. When it
 *  wants a sign-in, Grab is asked to renew the browser's, for a retry. With `remember` false, neither happens. */
async function downloadLinks(
  userId: string,
  modelId: string,
  files: readonly PrintablesPlateFile[],
  token: string | null,
  { remember = true } = {},
): Promise<Map<string, string>> {
  if (token) {
    try {
      return await resolvePrintablesDownloadLinks(modelId, files, token);
    } catch (err) {
      if (!(err instanceof PrintablesTokenRejectedError)) throw err;
      if (remember) await rejectPrintablesSession(userId, token);
    }
  }
  try {
    return await resolvePrintablesDownloadLinks(modelId, files, null);
  } catch (err) {
    if (remember && err instanceof HttpError && err.code === manifest.errorCodes.session) {
      notePrintablesImportWanted(userId);
    }
    throw err;
  }
}

/** What the model stands on (K3): its model files and scripts; with no mesh or laser file among its model files, its
 *  scripts, CAD files and sliced files, from every list. */
function ownFilesOf(model: Model, kit: Pick<ImportKit, "isImportableFile" | "isMeshFile" | "isOwnWithoutMesh">) {
  if (model.plateFiles.some((file) => kit.isMeshFile(file.name))) {
    return model.plateFiles.filter((file) => kit.isImportableFile(file.name));
  }
  // Of several at one place, the first: the one a restore asks for.
  return firstAtEachPlace(
    [...model.plateFiles, ...model.otherFiles].filter((file) => kit.isOwnWithoutMesh(file.name)),
    siteFilePlace,
  );
}

/** `files` offered as a site's other files, each link asked for only once the import plans to keep it: Printables
 *  counts a download for every link it hands out. */
function offersOf(target: ImportTarget, files: readonly PrintablesPlateFile[], token: string | null): OfferedFile[] {
  const byKey = new Map(files.map((file) => [printablesFileKey(file), file]));
  const sign: LinkSigner = async (planned) => {
    const asked = planned.flatMap((offer) => {
      const file = offer.id ? byKey.get(offer.id) : undefined;
      return file ? [{ offer, file }] : [];
    });
    // A sign-in turned down here isn't remembered: an import that keeps nothing beside its model mustn't log the user
    // out of Printables.
    const links = await downloadLinks(
      target.userId,
      target.externalId,
      asked.map(({ file }) => file),
      token,
      { remember: false },
    );
    return new Map(
      asked.flatMap(({ offer, file }) => {
        const link = links.get(printablesFileKey(file));
        return link ? [[offer, link] as const] : [];
      }),
    );
  };
  return files.map((file) => ({
    name: file.name,
    url: sign,
    id: printablesFileKey(file),
    size: file.size,
    folder: file.folder,
  }));
}

const PRINTABLES_BLOCKED =
  "Printables blocked a file download (rate limit or Cloudflare challenge). This usually clears after a while -- wait, then retry the same import.";
const PRINTABLES_FILE_FAILED =
  "Printables didn't hand over one of this model's files. Try the import again in a while.";

/** Its details read from Printables' public API; each model file a plate of its own, from the download links the API
 *  hands out to signed-in users, with the sign-in Thingport Grab sends. Without one, the import fails asking for it. */
export const printablesImport: SourcedImport<string | null, Model> = {
  requireAuth: (userId) => printablesImportToken(userId),
  async resolveModel(modelId) {
    const resolved = await resolvePrintablesModel(modelId);
    return (
      resolved && {
        meta: resolved.meta,
        plateFiles: resolved.plateFiles,
        otherFiles: resolved.otherFiles,
        galleryImages: resolved.galleryImages.map((img) => ({ url: img.url, filename: img.name })),
      }
    );
  },
  mapError: async (_userId, err) => err,
  missingMessage: "This Printables model could not be found, or isn't public.",
  noFilesMessage: "None of this model's files could be downloaded.",
  async downloadModel(target, model, token, _requested, kit) {
    // Scripts too: a model may publish the .scad it was generated from beside its meshes.
    const own = ownFilesOf(model, kit);
    if (!own.length) {
      throw new HttpError(400, "This Printables model has no model, CAD, sliced or script file to import.");
    }
    const links = await downloadLinks(target.userId, target.externalId, own, token);
    const results = await Promise.all(
      own.flatMap((file) => {
        const link = links.get(printablesFileKey(file));
        return link ? [kit.downloadFile(link, file.name).then((result) => ({ result, file }))] : [];
      }),
    );
    const downloaded = results.flatMap(({ result, file }): NewPlateInput[] =>
      result !== null && "input" in result
        ? [{ ...result.input, folder: file.folder, importedFrom: siteFilePlace(file) }]
        : [],
    );
    const blocked = results.some(({ result }) => result !== null && "rateLimited" in result);
    // With no mesh or laser file among what came, any of its own that didn't come -- a mesh, or a CAD, sliced or script
    // file the model stands on -- fails the import, rather than leave the model in the library without it, looking
    // whole.
    const came = new Set(results.flatMap(({ result, file }) => (result !== null && "input" in result ? [file] : [])));
    const meshed = downloaded.some((input) => kit.isMeshFile(input.filename));
    if (!meshed && own.some((file) => !came.has(file))) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw blocked ? new HttpError(429, PRINTABLES_BLOCKED) : new HttpError(502, PRINTABLES_FILE_FAILED);
    }
    // The rest -- its other files, sliced files and CAD files beside its meshes -- for the import to keep within its
    // limit, unless Printables has just turned a download away.
    if (!blocked) {
      const kept = new Set(own);
      kit.offerFiles(
        offersOf(
          target,
          [...model.plateFiles, ...model.otherFiles].filter((file) => !kept.has(file)),
          token,
        ),
      );
    }
    return downloaded;
  },
  // What the import offered, a sliced 3MF among its other files too, and the CAD files the model stands on: never one
  // it made a plate or a script of.
  listSiteFiles: (model, kit, token, target) => {
    const own = new Set(ownFilesOf(model, kit));
    return offersOf(
      target,
      [...model.plateFiles, ...model.otherFiles].filter((file) => !(own.has(file) && kit.isImportableFile(file.name))),
      token,
    );
  },
};

export const printablesTrending: ProviderTrending = { fetch: (_userId, limit) => fetchPrintablesTrending(limit) };

function collectionIdOf(url: string): string {
  const parsed = parsePrintablesCollectionUrl(url);
  if (!parsed) throw new HttpError(400, "Not a Printables Collection URL");
  return parsed.collectionId;
}

/** Public collections, read from Printables' API. Private ones and likes only Thingport Grab can read, as their owner
 *  (services/providerListingsService.ts), for a sync to follow. */
export const printablesLists: ProviderLists = {
  async read(_userId, url) {
    const listing = await fetchPrintablesCollectionEntries(collectionIdOf(url));
    if (!listing.entries.length) throw new HttpError(400, "Could not load this collection's models");
    return {
      title: listing.title,
      total: listing.total,
      truncated: listing.truncated,
      entries: listing.entries.map((e) => ({ externalId: e.modelId, title: e.title, cover: e.cover })),
    };
  },
  async start(_userId, url, body) {
    const collectionId = collectionIdOf(url);
    return {
      batch: {
        title: async () =>
          body.collection_title?.trim() ||
          (await fetchPrintablesCollectionTitle(collectionId)) ||
          `Printables Collection ${collectionId}`,
      },
    };
  },
  rateLimitText: "rate-limited by Printables — wait a while, then retry",
  unavailableText: "unavailable (private, deleted, or removed)",
};

export const printablesDetails: ProviderDetails = {
  read: async (_userId, modelId) => detailsOf(await printablesImport.resolveModel(modelId, null)),
  missingMessage: printablesImport.missingMessage,
};
