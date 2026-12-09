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

import { HttpError } from "../../utils/fileUtils";
import type { NewPlateInput } from "../../services/printCreation";
import type { ProviderLists, ResolvedModel, SourcedImport, ProviderTrending, ProviderDetails } from "../types";
import {
  fetchPrintablesCollectionEntries,
  fetchPrintablesCollectionTitle,
  parsePrintablesCollectionUrl,
  PrintablesTokenRejectedError,
  resolvePrintablesDownloadLinks,
  resolvePrintablesModel,
  type PrintablesPlateFile,
  fetchPrintablesTrending,
} from "./api";
import { notePrintablesImportWanted, printablesImportToken, rejectPrintablesSession } from "./session";
import manifest from "./manifest.generated";
import { detailsOf } from "../details";

type Model = ResolvedModel & { plateFiles: PrintablesPlateFile[] };

/** The files' links, asked with the user's sign-in where there's a fresh one. One Printables turns down is remembered,
 *  and the links asked for without it, which works only while Printables lets signed-out requests have files. When it
 *  wants a sign-in, Grab is asked to renew the browser's, for a retry. */
async function downloadLinks(
  userId: string,
  modelId: string,
  fileIds: string[],
  token: string | null,
): Promise<Map<string, string>> {
  if (token) {
    try {
      return await resolvePrintablesDownloadLinks(modelId, fileIds, token);
    } catch (err) {
      if (!(err instanceof PrintablesTokenRejectedError)) throw err;
      await rejectPrintablesSession(userId, token);
    }
  }
  try {
    return await resolvePrintablesDownloadLinks(modelId, fileIds, null);
  } catch (err) {
    if (err instanceof HttpError && err.code === manifest.errorCodes.session) notePrintablesImportWanted(userId);
    throw err;
  }
}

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
        galleryImages: resolved.galleryImages.map((img) => ({ url: img.url, filename: img.name })),
      }
    );
  },
  mapError: async (_userId, err) => err,
  missingMessage: "This Printables model could not be found, or isn't public.",
  noFilesMessage: "None of this model's files could be downloaded.",
  async downloadModel({ userId, externalId }, model, token, _requested, kit) {
    // Scripts too: a model may publish the .scad it was generated from beside its meshes.
    const modelFiles = model.plateFiles.filter((file) => kit.isImportableFile(file.name));
    if (!modelFiles.length) {
      throw new HttpError(
        400,
        "This Printables model has no downloadable model files (only sliced/print-ready files, if any).",
      );
    }
    const links = await downloadLinks(
      userId,
      externalId,
      modelFiles.map((file) => file.id),
      token,
    );
    const results = await Promise.all(
      modelFiles.flatMap((file) => {
        const link = links.get(file.id);
        return link ? [kit.downloadFile(link, file.name).then((result) => ({ result, folder: file.folder }))] : [];
      }),
    );
    const downloaded = results.flatMap(({ result, folder }): NewPlateInput[] =>
      result !== null && "input" in result ? [{ ...result.input, folder }] : [],
    );
    if (!downloaded.length && results.some(({ result }) => result !== null && "rateLimited" in result)) {
      throw new HttpError(
        429,
        "Printables blocked a file download (rate limit or Cloudflare challenge). This usually clears after a while -- wait, then retry the same import.",
      );
    }
    return downloaded;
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
