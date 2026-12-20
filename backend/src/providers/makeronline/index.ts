// MakerOnline's bundle: this folder, providers/makeronline/ at the repository's root (its manifest and links, which
// all three packages share), the app's frontend/src/providers/makeronline/ and Grab's
// extension/src/providers/makeronline/. Wired in by providers/registry.ts and providers/routes.ts here,
// frontend/src/providers/collectionTiles.ts in the app, and the tables in extension/src/providers/ in Grab.
//
// Outside them, and why:
// - prisma/schema.prisma: its GrabImport rows, a model of their own there, as the schema is one file.
// - routes/importRequest.ts: resolved_files, its files as Grab signed them, on the import body every import route
//   takes.
// - services/apiTokenScopes.ts: its waiting imports' path, as every scope is listed there for apps that read with a
//   token.
// - services/importJobRunner.ts: the links job's notification names it for models parked for Grab.
// - Grab: content/panels/single.ts imports its models through its own message within every provider's panel flow.
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.

import fs from "node:fs/promises";
import { HttpError } from "../../utils/fileUtils";
import type { ImportRequestBody } from "../../services/importService";
import type { NewPlateInput } from "../../services/printCreation";
import type { LinkSigner, OfferedFile } from "../../import/siteFiles";
import type {
  CustomImport,
  ImportKit,
  PipelineKit,
  ProviderTrending,
  ProviderList,
  ProviderLists,
  ProviderDetails,
} from "../types";
import type { ExistingImportedPrint, ImportResult } from "../../services/importService";
import { MANIFESTS } from "../index.generated";
import {
  isMakeronlineExtra,
  isMakeronlineFileHost,
  resolveMakeronlineModel,
  fetchMakeronlineTrending,
  fetchMakeronlineCollection,
  fetchMakeronlineCollectionInfo,
  fetchMakeronlineLikes,
  isMakeronlineLikesUrl,
  MakeronlineAuthError,
  MAKERONLINE_LIKES_NAME,
  parseMakeronlineCollectionUrl,
} from "./api";
import { z } from "zod";
import { getUserMakeronlineToken, MAKERONLINE_CONNECT, markMakeronlineTokenRejected } from "./session";
import { detailsOf } from "../details";

/** A MakerOnline import that came without the signed file links only Thingport Grab can get. */
const NEEDS_GRAB_CODE = MANIFESTS.makeronline.errorCodes.needsGrab;
const NEEDS_GRAB =
  "MakerOnline only gives its files to its own pages: import it with Thingport Grab on makeronline.com.";
const BLOCKED =
  "MakerOnline blocked the file download (rate limit). This usually clears after a while -- wait, then try again.";
const RAN_OUT =
  "Couldn't download this model's files from MakerOnline: the signed links may have run out. Try again from its page.";

type SignedFiles = NonNullable<ImportRequestBody["resolved_files"]>;

/** A file Grab didn't sign: listed as not come, as the import has no link to it. */
const UNSIGNED: LinkSigner = async () => new Map();

/** Which of the files Grab signed are the model's extras, kept as supporting files within the admin's limit: those the
 *  plan asked for as extras (planMakeronlineDownloads), which a Grab that signs them marks. The rest it stands on. */
function splitExtras(files: SignedFiles): { own: SignedFiles; extras: SignedFiles } {
  const extra = (file: SignedFiles[number]) => file.extra === true && !file.profile_id;
  return { own: files.filter((file) => !extra(file)), extras: files.filter(extra) };
}

/** Whether a link Grab sent is on one of MakerOnline's own hosts, as every file the import fetches must be. */
function onSite(url: string): boolean {
  try {
    return isMakeronlineFileHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The model's extras (isMakeronlineExtra), for the import to keep what fits: those Grab signed, in its order, then
 *  those that didn't come at all (an older Grab, a time limit, a refusal, the switch off, a link off the site), listed
 *  as not come. One that came as the model's own, as an older Grab signs every file of a model without profiles, is the
 *  kit's already (downloadListedFiles). */
function extrasOffered(modelFiles: readonly { name: string }[], files: SignedFiles): OfferedFile[] {
  const withProfiles = files.some((file) => file.profile_id);
  const extras = splitExtras(files).extras;
  // Every one, in the order signed: two of a name are the session's to settle, the first kept and the other listed.
  const signed = extras.filter((file) => onSite(file.url));
  const came = new Set(
    files.filter((file) => !extras.includes(file) || signed.includes(file)).map((file) => file.name),
  );
  const unsigned = modelFiles
    .filter((file) => isMakeronlineExtra(file.name, withProfiles) && !came.has(file.name))
    .map((file) => file.name);
  return [
    ...signed.map(({ name, url }) => ({ name, url })),
    ...[...new Set(unsigned)].map((name) => ({ name, url: UNSIGNED })),
  ];
}

/** MakerOnline's files as Grab signed them: a profile's plate, a G-code one too, tagged with the profile, with the
 *  scripts beside it untagged, so they go to the model rather than being taken for another of its plates; a model's own
 *  files as the kit takes a site's listed files (K3: CAD and sliced files where no mesh came). One that doesn't come
 *  fails the import, since the signed links run out quickly; the model's extras are the kit's to keep (extrasOffered),
 *  never these. */
async function downloadFiles(files: SignedFiles, kit: ImportKit): Promise<NewPlateInput[]> {
  const downloaded: NewPlateInput[] = [];
  const own = files.filter((file) => !file.profile_id);
  try {
    // In the order they came, the model's own taken together where the first of them is.
    for (const file of files) {
      if (!file.profile_id) {
        if (file !== own[0]) continue;
        downloaded.push(
          ...(await kit.downloadListedFiles(own, isMakeronlineFileHost, { blocked: BLOCKED, failed: RAN_OUT })),
        );
        continue;
      }
      const [plate, ...scripts] =
        (await kit.downloadSignedFile(file, isMakeronlineFileHost, BLOCKED, { profile: true })) ?? [];
      if (plate) downloaded.push({ ...plate, sourceInstanceId: file.profile_id }, ...scripts);
    }
  } catch (err) {
    await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    throw err;
  }
  if (!downloaded.length) throw new HttpError(400, RAN_OUT);
  return downloaded;
}

/** Like Snapmaker: a model is one print, each print profile its 3MF on a plate of its own, tagged with the profile,
 *  and a model without profiles brings its model files. The details come from MakerOnline's public API; the files
 *  only with links Grab signed (see services/grabImportService.ts), which come with the request. */
export const makeronlineImport: CustomImport = {
  async importModel(userId, source, body, kit) {
    if (!body.resolved_files?.length) throw new HttpError(409, NEEDS_GRAB, NEEDS_GRAB_CODE);
    const resolved = await resolveMakeronlineModel(source.externalId);
    if (!resolved) throw new HttpError(404, "This MakerOnline model could not be found, or isn't public.");
    const downloaded = await downloadFiles(splitExtras(body.resolved_files).own, kit);
    kit.offerFiles(extrasOffered(resolved.modelFiles, body.resolved_files));
    return kit.createPrint(userId, source, body, resolved, downloaded, kit.profileDetails(resolved.profiles));
  },
  /** Each print profile the request brings that the print hasn't got becomes another plate; anything else is
   *  already in the library, and needs no download. A model whose files are gone is the exception: its own are
   *  what the request brings back, so every file comes in and replaces them (services/modelRepairService.ts). */
  async addToExisting(existing, body, kit) {
    const repairing = await kit.filesMissing(existing);
    const have = new Set(existing.plates.map((plate) => plate.sourceInstanceId));
    const { own: brought, extras } = splitExtras(body.resolved_files ?? []);
    // A restore adds no profile, whichever Grab's plan picked where the one it was parked under is gone from the site.
    const wanted = repairing
      ? brought
      : body.site_files_only
        ? []
        : brought.filter((file) => file.profile_id && !have.has(file.profile_id));
    const result = wanted.length ? await addFiles(existing, wanted, repairing, kit) : null;
    // The model's kept site files that are gone come back into their entries from what Grab signed, once its plates are
    // back where they were gone too (siteFilesRestore.ts): the extras the plan asked for (planMakeronlineDownloads), and
    // the files of its own an older Grab, or a model without profiles, signs every one of, a G-code kept beside a mesh
    // among them. Only those that are gone are taken. A restore is no import: the model was in the library already.
    const signed = [...brought.filter((file) => !file.profile_id), ...extras].filter((file) => onSite(file.url));
    if (signed.length) {
      await kit.restoreSiteFiles(
        existing,
        signed.map((file) => ({ name: file.name, url: file.url })),
      );
    }
    return result ?? { ...existing, alreadyImported: true };
  },
};

/** The profiles a re-import brings that the model hasn't got, as plates; or, for a model whose files are gone, every
 *  file, in place of them (services/modelRepairService.ts). */
async function addFiles(
  existing: ExistingImportedPrint,
  wanted: SignedFiles,
  repairing: boolean,
  kit: PipelineKit,
): Promise<ImportResult> {
  const inputs = await downloadFiles(wanted, kit);
  // Its public details name and picture the profiles; without them the files still come in.
  const model = await resolveMakeronlineModel(existing.print.sourceExternalId!).catch(() => null);
  const details = model ? kit.profileDetails(model.profiles) : {};
  if (repairing) return kit.replaceFiles(existing, inputs, model, details);
  return kit.addProfiles(existing, inputs, details);
}

export const makeronlineTrending: ProviderTrending = { fetch: (_userId, limit) => fetchMakeronlineTrending(limit) };

/** The user's likes, or any collection they can see, from a MakerOnline link. */
async function listOf(userId: string, url: string): Promise<ProviderList & { title: string }> {
  const token = await getUserMakeronlineToken(userId);
  try {
    let title: string;
    let listing: Awaited<ReturnType<typeof fetchMakeronlineLikes>>;
    if (isMakeronlineLikesUrl(url)) {
      if (!token) throw new HttpError(400, MAKERONLINE_CONNECT);
      title = MAKERONLINE_LIKES_NAME;
      listing = await fetchMakeronlineLikes(token);
    } else {
      const parsed = parseMakeronlineCollectionUrl(url);
      if (!parsed) throw new HttpError(400, "Not a link to a MakerOnline collection or your likes");
      const [info, found] = await Promise.all([
        fetchMakeronlineCollectionInfo(parsed.collectionId, token),
        fetchMakeronlineCollection(parsed.collectionId, token),
      ]);
      if (!info || !found) throw new HttpError(404, "That collection can't be found. It may be private or deleted.");
      title = info.name;
      listing = found;
    }
    return {
      title,
      total: listing.total,
      truncated: listing.truncated,
      entries: listing.entries.map((e) => ({ externalId: e.modelId, title: e.title, cover: e.cover })),
    };
  } catch (err) {
    if (err instanceof MakeronlineAuthError) {
      await markMakeronlineTokenRejected(userId);
      // 400, not 401: the frontend treats any 401 as an expired Thingport session.
      throw new HttpError(400, err.message);
    }
    throw err;
  }
}

/** The picked models of a list wait for Grab (services/grabImportService.ts), filed into a collection named after
 *  the list. */
export const makeronlineLists: ProviderLists = {
  async read(userId, url) {
    const list = await listOf(userId, url);
    if (!list.entries.length) throw new HttpError(400, `"${list.title}" is empty`);
    return list;
  },
  modelIds: z.array(z.string().regex(/^\d+$/)).min(1).max(1000),
  async start(userId, url) {
    return { waitForGrab: { title: (await listOf(userId, url)).title } };
  },
  waitsForGrab: true,
};

/** Its models' details read without a sign-in, which only their files need. */
export const makeronlineDetails: ProviderDetails = {
  read: async (_userId, modelId) => detailsOf(await resolveMakeronlineModel(modelId)),
  missingMessage: `This ${MANIFESTS.makeronline.name} model could not be found, or isn't public.`,
};
