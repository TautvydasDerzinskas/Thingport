import fs from "node:fs/promises";
import { isProviderId, MANIFESTS, manifestOf, parseModelUrl, type ProviderId } from "../providers/index.generated";
import { identifySourceModel } from "../sources/sourceUrls";
import { PROFILE_PROVIDERS, PROVIDERS, withLinkAuth } from "../providers/registry";
import type {
  CustomImport,
  ImportKit,
  ListedSiteFile,
  PipelineKit,
  ResolvedModel,
  SourcedImport,
} from "../providers/types";
import fsSync from "node:fs";
import path from "node:path";
import { PARAMETRIC_SOURCE_EXTS, IMPORT_MAX_BYTES } from "../config";
import { HttpError, guessMimeFromPath } from "../utils/fileUtils";
import { LEGACY, extensionsOf, kindOfStored } from "../files/kinds";
import { isJunk, normalizeFileName } from "../files/names";

import { type ImportCookies, type ImportedPageMetadata, type ParametricSourceInfo } from "./importResolvers";
import { type MakerworldProfileRef } from "../providers/makerworld/pageData";
// MakerWorld's models import through this shared link import, which reads their pages, resolves their downloads
// through its cloud API or what Grab resolved, and adds their print profiles. It stays here rather than in
// providers/makerworld/: it is the link import every page link of no provider's goes through too (LINK_PROVIDER),
// woven into the download, plate and print steps below.
import { parseMakerworldModelUrl } from "../providers/makerworld/api";
import { openSourceGaps, type SourceGap } from "./sourceGaps";
import { modelGalleryWhole, modelStillBroken, replaceModelPlates } from "./modelFilesReplace";
import {
  filesStoodOn,
  forgetMissingFilesScan,
  KEPT_FILE_SELECT,
  modelFilesMissing,
  siteFilesAskable,
} from "./missingFilesService";
import {
  placeStagedFileIn,
  printFileThere,
  refillFileRowIn,
  stageSupportingFile,
  type StagedFile,
} from "./printFileService";
import { createLogger } from "../logger";
import {
  disposeSiteFiles,
  placesAsked,
  SITE_FILES_MAX_COUNT,
  SiteFilesSession,
  type KeptSiteFile,
  type LinkSigner,
  type OfferedFile,
  type SkippedFile,
  type ZipEntryOffer,
} from "../import/siteFiles";
import { SITE_FILES_CATALOGUE, SITE_FILES_FROM_PROFILES } from "../import/siteFilesCoverage";
import { getSiteFilesLimit, siteFilesLimitBytes } from "./settingsService";
import { noteSkippedFiles } from "./importSkipped";

/** An import refused because the user's MyMiniFactory session has expired. */
export const MYMINIFACTORY_SESSION_CODE = MANIFESTS.myminifactory.errorCodes.session;
/** An import refused because the user hasn't connected Snapmaker, or their sign-in has run out. */
export const SNAPMAKER_SESSION_CODE = MANIFESTS.snapmaker.errorCodes.session;
/** An import refused because the user hasn't connected Creality Cloud, or it turned their sign-in down. */
export const CREALITYCLOUD_SESSION_CODE = MANIFESTS.crealitycloud.errorCodes.session;
/** An import refused because the user hasn't connected NexPrint, or it turned their sign-in down. */
export const NEXPRINT_SESSION_CODE = MANIFESTS.nexprint.errorCodes.session;
/** An import refused because the user hasn't connected Thangs, or it turned their sign-in down. */
export const THANGS_SESSION_CODE = MANIFESTS.thangs.errorCodes.session;
/** A Thangs import refused because the account's daily downloads are used up. */
export const THANGS_DOWNLOAD_LIMIT_CODE = MANIFESTS.thangs.errorCodes.downloadLimit;
/** A Cults3D import refused for want of the user's API key, or of the browser's sign-in, or because one was turned
 *  down. */
export const CULTS3D_SESSION_CODE = MANIFESTS.cults3d.errorCodes.session;
import {
  extractArchiveEntriesToFiles,
  extractArchiveEntryToFile,
  isOpenedArchiveName,
  listArchiveEntries,
  withoutArchiveExtension,
  type ArchiveEntryInfo,
} from "../utils/archiveReader";
import {
  folderLevels,
  joinFolders,
  normalizeFolder,
  sharedTopLevels,
  withoutSharedTop,
  withoutTopLevels,
  firstAtEachPlace,
  siteFilePlace,
} from "../utils/fileFolder";
import { enqueueAiDescription } from "./aiDescriptionService";
import { importedLicenseData } from "./licenseService";
import { upsertAuthorFromImport } from "./authorService";
import {
  addPlatesIn,
  createPrint,
  isGeneratorScript,
  keepGeneratorScripts,
  refreshAutoPreparedMetadata,
  resolvePlateFilePath,
  type NewModelFile,
  type NewPlateInput,
  type PrintMetaInput,
} from "./printCreation";
import { availablePlateFilename, managedPlatePath, relocatePrintIn, saveThumbFromBytes } from "./printService";
import { withModel } from "../modelFiles/lane";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { fileState, type FileState } from "../modelFiles/storageFs";
import { removePreviewImage } from "./previewImageService";

import { localizeDescriptionImages } from "./descriptionImageService";
import { sha256OfFile } from "./fileReuse";
import { DROP } from "./storedContent";
import { prisma } from "../db";
import { recordActivity } from "./activityService";
import { importingQuietly } from "../utils/quietImport";
import { Prisma } from "@prisma/client";
import type { Author, Plate, PreviewImage, Print } from "@prisma/client";
import { assertUrlProviderEnabled } from "./providerSettingsService";
import { scheduleProfileFill } from "./printProfileService";
import {
  downloadImportToTemp,
  downloadPlainFileToTemp,
  extensionProfile,
  openImportResponse,
  saveImportResponseToTemp,
} from "../import/download";
import { attachImportedPreviewImages, fetchImageBytes } from "../import/pictures";
import { stagingPath } from "../modelFiles/staging";
import { ownArchiveFiles } from "../intake/archive";
import { createUploadedModel } from "./uploadService";

export {
  downloadImportToTemp,
  downloadPlainFileToTemp,
  inspectImportLink,
  openImportResponse,
  streamToFileCapped,
  type OpenImportResult,
  type PlainDownloadResult,
} from "../import/download";
export { attachImportedPreviewImages, fetchImageBytes, PREVIEW_IMAGE_MAX_COUNT } from "../import/pictures";

/** createPrint's options for an import, which checks the description itself once it's complete: importPrintFromUrl. */
const IMPORTED = { describe: false };

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export type ImportRequestBody = ImportCookies & {
  url: string;
  title?: string | null;
  notes?: string | null;
  tags?: string[];
  category_id?: string | null;
  filename?: string | null;
  /** Download URL the Thingport Grab extension already resolved in the page; skips server-side
   *  resolution. */
  resolved_download_url?: string | null;
  /** The MakerWorld profile resolved_download_url downloads, when known. */
  resolved_instance_id?: string | null;
  /** MakerOnline's files, their links signed by Thingport Grab on a makeronline.com page; `profile_id` tags a print
   *  profile's 3MF, and `extra` one of the model's extras (Q11). */
  resolved_files?: { url: string; name: string; profile_id?: string | null; extra?: boolean }[] | null;
  /** The page's MakerWorld design data, so the backend needn't fetch a Cloudflare-gated page.
   *  Client-supplied -- see makerworldMetaFromExtension. */
  makerworld_design?: Record<string, unknown> | null;
  /** A Thingiverse Thing as Thingport Grab read it from thingiverse.com's own API in the user's tab, for an NSFW one
   *  the official API won't show the instance. Client-supplied -- see resolveThingiverseThingFromPage. */
  thingiverse_thing?: Record<string, unknown> | null;
  /** The import's "Include supporting files" switch (Q11): false keeps none of a site's other files. Absent, the
   *  admin's limit decides, as it caps them either way. */
  include_supporting_files?: boolean;
  /** Internal only: a restore of the model's missing site files through Grab (siteFilesRestore.ts), which adds no plate,
   *  and imports nothing for a model the library no longer has. Never from the body. */
  site_files_only?: boolean;
  /** Internal only: per-request delay for MakerWorld collection imports. Never from the body. */
  makerworldPaceMs?: number;
  /** Internal only: the import keeps a site's other files, so a MakerWorld print profile's import fetches its design's
   *  raw files for those the profile's 3MF doesn't carry (Q11). Never from the body. */
  makerworldSiteFiles?: boolean;
  /** Internal only: a MakerWorld design's raw files, whatever print profiles it has, for a restore of the files kept
   *  from them. Never from the body. */
  makerworldRawFiles?: boolean;
  /** Internal only: the 3MF Thingport Grab exported from OwlCAD's editor, already written to a temp file by its
   *  route. OwlCAD hands out no link for a CAD project's geometry -- the editor builds the file in the page -- so
   *  unlike `resolved_files` this is the file itself. Never from the body. */
  owlcadExportPath?: string | null;
};

/** What tells a model's print profiles apart, by profile id: their names, for files that come named alike, and their
 *  own pictures, for their files' thumbnails. */
export type ProfileDetails = { titles?: Record<string, string>; covers?: Record<string, string> };

/** `names: false` for a provider whose profile files are already named after their profiles. */
function profileDetailsOf(
  profiles: { id: string; title: string; coverUrl?: string | null }[],
  { names = true } = {},
): ProfileDetails {
  return {
    titles: names ? Object.fromEntries(profiles.map((p) => [p.id, p.title])) : undefined,
    covers: Object.fromEntries(profiles.flatMap((p) => (p.coverUrl ? [[p.id, p.coverUrl]] : []))),
  };
}

function makerworldProfileDetails(profile: MakerworldProfileRef | null | undefined): ProfileDetails {
  const { instanceId, coverUrl, titles } = profile ?? {};
  return { titles, covers: instanceId && coverUrl ? { [instanceId]: coverUrl } : undefined };
}

/** How much of a site's other files this import keeps per model, in bytes: none where its switch is off, the admin's
 *  limit otherwise (Q11). */
async function siteFilesLimitOf(body: ImportRequestBody): Promise<number> {
  return body.include_supporting_files === false ? 0 : siteFilesLimitBytes(await getSiteFilesLimit());
}

/** A profile's file named after the profile: "Phoenix - Multi-colour.3mf". */
function profileFilename(filename: string, profileTitle: string): string {
  const ext = path.extname(filename);
  const stem = path.basename(filename, ext);
  // A title that already holds the file's name ("vase_2_1plates" for "vase_2") says it all on its own.
  return normalizeFileName(
    looseName(profileTitle).includes(looseName(stem)) ? `${profileTitle}${ext}` : `${stem} - ${profileTitle}${ext}`,
  );
}

/** For comparing names: case, spaces, dashes and underscores aside. */
function looseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

/** Sites often give every profile's file the same name, so the files on a model can't be told apart. A new profile
 *  whose file shares an earlier profile's name is named after its profile instead; so is each earlier one it clashes
 *  with, which is renamed (and moved on disk) once the new one is in. */
function profilePlateNaming(
  plates: Plate[],
  filename: string,
  instanceId: string,
  titles: Record<string, string> | undefined,
): { filename: string; renames: { plate: Plate; filename: string }[] } {
  const title = titles?.[instanceId];
  if (!title) return { filename, renames: [] };
  const name = normalizeFileName(filename).toLowerCase();
  const ext = path.extname(name);
  // Earlier profiles of the file that were already named apart count as the same name.
  const namedApart = `${path.basename(name, ext)} - `;
  const clashing = plates.filter((plate) => {
    const other = plate.filename.toLowerCase();
    return other === name || (plate.sourceInstanceId != null && other.startsWith(namedApart) && other.endsWith(ext));
  });
  if (!clashing.length) return { filename, renames: [] };
  // Profiles named alike can't be told apart by their names either: the site's own name, suffixed, will do.
  const sameTitle = clashing.some((plate) => {
    const otherTitle = plate.sourceInstanceId ? titles?.[plate.sourceInstanceId] : undefined;
    return otherTitle !== undefined && looseName(otherTitle) === looseName(title);
  });
  if (sameTitle) return { filename, renames: [] };
  const renames = clashing.flatMap((plate) => {
    const otherTitle = plate.sourceInstanceId ? titles?.[plate.sourceInstanceId] : undefined;
    return otherTitle && plate.filename.toLowerCase() === name
      ? [{ plate, filename: profileFilename(filename, otherTitle) }]
      : [];
  });
  return { filename: profileFilename(filename, title), renames };
}

/** The same for profiles that come in together, before any is on the model. */
function nameInputsApart(inputs: NewPlateInput[], titles: Record<string, string> | undefined): NewPlateInput[] {
  if (!titles) return inputs;
  const titleOf = (input: NewPlateInput) => (input.sourceInstanceId ? titles[input.sourceInstanceId] : undefined);
  const key = (input: NewPlateInput) => normalizeFileName(input.filename).toLowerCase();
  // Per file name, how many profiles have it, and how many of those share each title.
  const counts = new Map<string, number>();
  for (const input of inputs) {
    if (!input.sourceInstanceId) continue;
    counts.set(key(input), (counts.get(key(input)) ?? 0) + 1);
    const title = titleOf(input);
    if (title)
      counts.set(`${key(input)}\0${looseName(title)}`, (counts.get(`${key(input)}\0${looseName(title)}`) ?? 0) + 1);
  }
  return inputs.map((input) => {
    const title = titleOf(input);
    // Only a title that tells this one apart from the others with its name.
    const apart = title && (counts.get(`${key(input)}\0${looseName(title)}`) ?? 0) === 1;
    return apart && (counts.get(key(input)) ?? 0) > 1
      ? { ...input, filename: profileFilename(input.filename, title) }
      : input;
  });
}

async function renameProfilePlates(printId: string, renames: { plate: Plate; filename: string }[]): Promise<void> {
  if (!renames.length) return;
  await withModel(printId, "rename-profiles", async (lane) => {
    const print = await prisma.print.findUnique({ where: { id: printId } });
    if (!print) return;
    for (const { plate, filename } of renames) {
      // As it is now: the plates were read before the turn.
      const current = await prisma.plate.findFirst({ where: { id: plate.id, printId } });
      if (!current) continue;
      const next = await availablePlateFilename(printId, filename, current.id, current.folder);
      await prisma.plate.update({ where: { id: current.id }, data: { filename: next } });
      await relocatePrintIn(lane, print, [{ ...current, filename: next }]);
      if (current.position === 0) await refreshAutoPreparedMetadata(printId);
    }
  });
}

/** Puts each profile's own picture on its plate, in place of the 3MF's embedded thumbnail: designers often ship every
 *  profile with the same one, so the profiles would all look alike. Only `instanceIds` when given. Best-effort; never
 *  throws. */
export async function applyProfileCovers(
  printId: string,
  covers: Record<string, string> | undefined,
  instanceIds?: string[],
): Promise<void> {
  const wanted = Object.keys(covers ?? {}).filter((id) => !instanceIds || instanceIds.includes(id));
  if (!covers || !wanted.length) return;
  try {
    const plates = await prisma.plate.findMany({
      where: { printId, sourceInstanceId: { in: wanted } },
      select: { id: true, sourceInstanceId: true },
    });
    for (const plate of plates) {
      const buf = await fetchImageBytes(covers[plate.sourceInstanceId!]);
      if (buf) await saveThumbFromBytes(plate.id, buf);
    }
  } catch {
    // The embedded thumbnails stay.
  }
}

/** A profile brought to a model it's on: `profileAdded` when it came as another plate, `profileTagged` when a plate the
 *  model had, untagged, was the profile's file byte for byte, and is now its plate. Neither when it was there already. */
type ProfilePlateResult = ExistingImportedPrint & {
  alreadyImported: boolean;
  profileAdded?: boolean;
  profileTagged?: boolean;
};

/** addProfilePlate, with the new profile told apart from the others by its name and picture. */
async function addProfilePlateWithDetails(
  existing: ExistingImportedPrint,
  file: NewPlateInput,
  instanceId: string,
  details: ProfileDetails,
): Promise<ProfilePlateResult> {
  const naming = profilePlateNaming(existing.plates, file.filename, instanceId, details.titles);
  // The earlier profiles first, so the new file is placed under its own name once and never moved while its preview
  // renders. Only profiles' own plates are renamed, so the content match addProfilePlate makes on untagged ones holds.
  // Best-effort: a failed move leaves the file where its plate says it is, and the profile comes in either way.
  await renameProfilePlates(existing.print.id, naming.renames).catch(() => undefined);
  const result = await addProfilePlate(existing, { ...file, filename: naming.filename }, instanceId);
  if (!result.profileAdded) return result;
  await applyProfileCovers(existing.print.id, details.covers, [instanceId]);
  return { ...result, plates: await platesOf(existing.print.id) };
}

/** Auto-categorizes an import when a category's ids for this site (CategorySiteId) overlap the model's own category
 * ids. Those come most specific first (a model's own category, then its parent), and the category matching the
 * earliest one wins, so a subcategory beats the category its parent maps to. Best-effort. */
export async function resolveCategoryIdByCategory(
  userId: string,
  categorySite: ImportedPageMetadata["categorySite"],
  siteCategoryIds: (number | string)[],
): Promise<string | null> {
  if (!categorySite || !siteCategoryIds.length) return null;
  const wanted = siteCategoryIds.map(String);
  const candidates = await prisma.category.findMany({
    // Folders are the user's own tree; only categories take imports by site category id.
    where: { userId, kind: "category", siteIds: { some: { provider: categorySite, siteId: { in: wanted } } } },
    orderBy: { position: "asc" },
    select: { id: true, siteIds: { where: { provider: categorySite }, select: { siteId: true } } },
  });
  const rank = (category: (typeof candidates)[number]) => {
    const ids = new Set(category.siteIds.map((row) => row.siteId));
    const index = wanted.findIndex((id) => ids.has(id));
    return index === -1 ? wanted.length : index;
  };
  // Stable, so equally specific matches keep their position order.
  return candidates.toSorted((a, b) => rank(a) - rank(b))[0]?.id ?? null;
}

/** The print profile a MakerWorld, Snapmaker, MakerOnline, Creality Cloud or NexPrint link names, if any. */
function requestedProfileOf(provider: string, url: string): string | null {
  const model = parseModelUrl(url);
  return model?.provider === provider ? model.requestedProfileId : null;
}

/** `state` refines already_imported for a MakerWorld URL naming a profile: "profile_missing"
 *  when every plate is a different profile, "profile_unknown" when some plates predate profile
 *  tracking. already_imported stays for older extension versions. `gaps` is what "Fetch
 *  missing details" could fill on the library's model. `imported_profile_ids` are the source's
 *  print profile ids the library's model has a file of, so Grab can tell which of a page's
 *  profiles are missing without asking about each one; files from before profiles were tracked,
 *  or added by hand, aren't in it. */
export type ImportStatus = {
  recognized: boolean;
  already_imported: boolean;
  print_id: string | null;
  state: "not_imported" | "imported" | "profile_missing" | "profile_unknown";
  gaps: SourceGap[];
  imported_profile_ids: string[];
};

/** Never fetches the provider's page, so it's cheap enough for the extension to call on every
 * page load. */
export async function checkImportStatus(userId: string, url: string): Promise<ImportStatus> {
  const source = identifySourceModel(url);
  const notImported: Omit<ImportStatus, "recognized"> = {
    already_imported: false,
    print_id: null,
    state: "not_imported",
    gaps: [],
    imported_profile_ids: [],
  };
  if (!source) return { recognized: false, ...notImported };
  const include = {
    plates: { select: { sourceInstanceId: true } },
    previewImages: { select: { generated: true } },
  } as const;
  let print = await prisma.print.findFirst({
    where: { userId, sourceProvider: source.provider, sourceExternalId: source.externalId },
    include,
  });
  // An import may keep a model under another id than its link names it by.
  const keptId = isProviderId(source.provider) ? PROVIDERS[source.provider].keptId : undefined;
  if (!print && keptId) {
    const alias = await keptId(source.externalId);
    if (alias !== source.externalId) {
      print = await prisma.print.findFirst({
        where: { userId, sourceProvider: source.provider, sourceExternalId: alias },
        include,
      });
    }
  }
  if (!print) return { recognized: true, ...notImported };
  const gaps = openSourceGaps(print, print.previewImages);
  const profileIds = [...new Set(print.plates.flatMap((plate) => plate.sourceInstanceId ?? []))];
  const held = { print_id: print.id, gaps, imported_profile_ids: profileIds };
  // Without a profile in the URL, any imported profile counts; asking MakerWorld on every page
  // view isn't worth it.
  const requestedInstanceId = requestedProfileOf(source.provider, url);
  if (requestedInstanceId && !profileIds.includes(requestedInstanceId)) {
    const state = print.plates.some((plate) => plate.sourceInstanceId == null) ? "profile_unknown" : "profile_missing";
    return { recognized: true, already_imported: false, state, ...held };
  }
  return { recognized: true, already_imported: true, state: "imported", ...held };
}

async function findExistingImportedPrint(
  userId: string,
  source: { provider: string; externalId: string },
): Promise<{ print: Print; plates: Plate[]; author: Author | null; previewImages: PreviewImage[] } | null> {
  const print = await prisma.print.findFirst({
    where: { userId, sourceProvider: source.provider, sourceExternalId: source.externalId },
    include: { author: true },
  });
  if (!print) return null;
  const [plates, previewImages] = await Promise.all([
    prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } }),
    prisma.previewImage.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } }),
  ]);
  return { print, plates, author: print.author, previewImages };
}

export type ExistingImportedPrint = NonNullable<Awaited<ReturnType<typeof findExistingImportedPrint>>>;

/** SHA-256 of the plate's file as it is on disk now, or null when the file is missing. Always read, never taken from
 *  the hash on record: the storage folder may be mounted and the file edited outside Thingport since it was hashed.
 *  The record is brought up to date, in the model's turn, when it differs, unless something else changed it
 *  meanwhile. */
export async function plateContentSha256(plate: Plate): Promise<string | null> {
  const sha = await plateFileSha256(plate);
  if (sha !== null) await withModel(plate.printId, "plate-hash", () => recordPlateSha256(plate, sha));
  return sha;
}

/** The hash only, read outside any turn (Lane 4); nothing is written. */
async function plateFileSha256(plate: Plate): Promise<string | null> {
  const filePath = resolvePlateFilePath(plate);
  if (!filePath) return null;
  try {
    return await sha256OfFile(filePath);
  } catch (err: any) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

/** In the model's turn: records `sha` as the plate's hash when it differs from the one `plate` was read with, and
 *  no one has recorded another since. */
async function recordPlateSha256(plate: Plate, sha: string): Promise<void> {
  if (sha === plate.contentSha256) return;
  await prisma.plate.updateMany({
    where: { id: plate.id, contentSha256: plate.contentSha256 },
    data: { ...DROP, contentSha256: sha },
  });
}

/** Re-import of a MakerWorld design: each profile's 3MF has its own settings, so a new profile is
 * added as another plate. Untagged plates are compared by SHA-256 first so a match is tagged
 * instead of duplicated. */
async function addMakerworldProfileToPrint(
  existing: ExistingImportedPrint,
  url: string,
  body: ImportRequestBody,
): Promise<ExistingImportedPrint & { alreadyImported: boolean; profileAdded?: boolean }> {
  const alreadyImported = { ...existing, alreadyImported: true };
  const hasProfile = (instanceId: string) => existing.plates.some((plate) => plate.sourceInstanceId === instanceId);

  // Checked before any MakerWorld request: resolving the default profile would cost one
  // CAPTCHA-prone lookup per design on a collection re-import.
  const wanted = body.resolved_instance_id ?? parseMakerworldModelUrl(url)?.requestedInstanceId ?? null;
  if (!wanted || hasProfile(wanted)) return alreadyImported;

  // Fetch the extension-resolved download as is: another page request per profile risks the CAPTCHA.
  const presolved = Boolean(body.resolved_download_url && body.resolved_instance_id);
  const opened = presolved
    ? await openImportResponse(body.resolved_download_url!, { ...body, resolved_download_url: null }, url)
    : await openImportResponse(url, body);
  // The presolved download is fetched bare, so its profile's details come from the design the extension sent.
  const profile = presolved ? extensionProfile(url, body) : opened.meta.makerworldProfile;
  const instanceId = profile?.instanceId ?? null;
  // Unknown profile, or the resolver fell back to one already on the print.
  if (!instanceId || hasProfile(instanceId)) {
    await opened.response.body?.cancel().catch(() => undefined);
    return alreadyImported;
  }

  const { tempPath, filename, mime } = await saveImportResponseToTemp(opened, body);
  return addProfilePlateWithDetails(
    existing,
    { filename, mime, tempFilePath: tempPath },
    instanceId,
    makerworldProfileDetails(profile),
  );
}

/** Adds a downloaded profile's file to an imported print as another plate, or, when an untagged plate has the same
 *  content, tags that one with the profile instead (`profileTagged`). Removes the temp file either way. */
async function addProfilePlate(
  existing: ExistingImportedPrint,
  file: NewPlateInput,
  instanceId: string,
): Promise<ProfilePlateResult> {
  const alreadyImported = { ...existing, alreadyImported: true };
  const tempPath = file.tempFilePath!;
  const printId = existing.print.id;
  try {
    // Hashed before the turn (Lane 4); in it, a match is taken only while its row and file are as they were then.
    const { candidates, hashed } = await profileMatchCandidates(existing.plates, tempPath);
    const outcome = await withModel(printId, "add-profile", async (lane) => {
      // Hashes read before the turn are recorded only for files still as they were hashed.
      for (const { plate, before, sha } of hashed) {
        if (sameFile(await fileStateOf(plate), before)) await recordPlateSha256(plate, sha);
      }
      const plates = await platesOf(printId);
      // Another import of this profile landed first.
      if (plates.some((plate) => plate.sourceInstanceId === instanceId)) return "there";
      for (const { plate, before } of candidates) {
        const now = plates.find((p) => p.id === plate.id);
        if (!now || now.sourceInstanceId != null || now.storagePath !== plate.storagePath) continue;
        if (!sameFile(await fileStateOf(now), before)) continue;
        await prisma.plate.update({ where: { id: now.id }, data: { sourceInstanceId: instanceId } });
        lane.afterCommit("profile fill", () => scheduleProfileFill(printId));
        return "tagged";
      }
      // The model as it is now: it was read before the profile's download, and a rename may have moved it since.
      const print = await prisma.print.findUnique({ where: { id: printId } });
      if (!print) throw new HttpError(404, "Print not found");
      await addPlatesIn(lane, print, [{ ...file, sourceInstanceId: instanceId }]);
      return "added";
    });
    if (outcome === "there") return alreadyImported;
    if (outcome === "tagged") return { ...alreadyImported, plates: await platesOf(printId), profileTagged: true };
    return { ...existing, plates: await platesOf(printId), alreadyImported: false, profileAdded: true };
  } finally {
    if (fsSync.existsSync(tempPath)) await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

type Hashed = { plate: Plate; before: FileState; sha: string };

/** The model's untagged plates whose files hold the downloaded bytes, each with its file as it was when hashed, and
 *  every plate hashed on the way, for its turn to record. Writes nothing. */
async function profileMatchCandidates(
  plates: Plate[],
  tempPath: string,
): Promise<{ candidates: { plate: Plate; before: FileState }[]; hashed: Hashed[] }> {
  const untagged = plates.filter((plate) => plate.sourceInstanceId == null);
  if (!untagged.length) return { candidates: [], hashed: [] };
  const downloadedSha = await sha256OfFile(tempPath);
  const downloadedSize = (await fs.stat(tempPath)).size;
  const candidates: { plate: Plate; before: FileState }[] = [];
  const hashed: Hashed[] = [];
  for (const plate of untagged) {
    const before = await fileStateOf(plate);
    // Cheap first: a file of another size can't match, so it isn't read (and hashed on record) for nothing.
    if (before.state !== "file" || before.size !== downloadedSize) continue;
    const sha = await plateFileSha256(plate);
    if (sha === null) continue;
    hashed.push({ plate, before, sha });
    if (sha === downloadedSha) candidates.push({ plate, before });
  }
  return { candidates, hashed };
}

function fileStateOf(plate: Plate): Promise<FileState> {
  return fileState(plate.sourcePath ?? managedPlatePath(plate), "plate.file");
}

function sameFile(now: FileState, before: FileState): boolean {
  return now.state === "file" && before.state === "file" && now.size === before.size && now.mtimeNs === before.mtimeNs;
}

function platesOf(printId: string): Promise<Plate[]> {
  return prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
}

/** Bulk version of the dedup lookup, for flagging already-imported entries in a listing. */
export async function findImportedExternalIds(
  userId: string,
  provider: string,
  externalIds: string[],
): Promise<Set<string>> {
  if (!externalIds.length) return new Set();
  const prints = await prisma.print.findMany({
    where: { userId, sourceProvider: provider, sourceExternalId: { in: externalIds } },
    select: { sourceExternalId: true },
  });
  return new Set(prints.map((p) => p.sourceExternalId).filter((id): id is string => id !== null));
}

export const MULTI_FILE_PLATE_EXTS = LEGACY.multiFilePlate;

/** How far into a zip holding a zip to keep looking. Sites that build the download archive themselves wrap whatever the
 *  designer uploaded, which is often an archive of their own ("Designer/model/model-v1.1.zip"), and a plate can't be
 *  made of a zip. A couple of levels covers that. */
const NESTED_ZIP_DEPTH = 3;
/** What one download may be opened into over the whole descent: this many nested archives, and IMPORT_MAX_BYTES of them
 *  in all -- the same budget the download itself had, shared by every level, since a nested zip is inside the one above
 *  it. An archive of nothing but archives can't ask for more than one import's worth either way. */
const NESTED_ZIP_BUDGET = 32;

type NestedZipBudget = { archives: number; bytes: number };

/** A zip whose bytes aren't a zip at all, as against the filesystem or the import failing underneath it: those carry an
 *  errno code, or are ours. */
function isUnreadableZip(err: unknown): boolean {
  if (err instanceof HttpError) return false;
  return err instanceof Error && typeof (err as NodeJS.ErrnoException).code !== "string";
}

/** The files wanted from the zips a zip holds, for an archive that wraps the model's own instead of its files. Each
 *  nested zip's files go in a folder named after it, where it sat ("Base/32mm.zip" gives "Base/32mm"), less what all of
 *  them share: one zip wrapped in another adds no folder, two side by side keep theirs apart. */
/** Each file a zip's read wrote, by its temp file: the entry it came out of, through the zips within ("a.zip/b.scad"). */
type ZipOrigins = Map<string, string>;

/** Set by a read that found nothing at a zip's top level and went into the zips within: how many top levels it took
 *  off, counted over the zip's own folders and those the zips within give their files. */
type ZipDescent = { shared?: number };

async function filesFromNestedZips(
  zipPath: string,
  exts: ReadonlySet<string>,
  depth: number,
  budget: NestedZipBudget,
  opened?: Set<string>,
  origins?: ZipOrigins,
  within = "",
  descent?: ZipDescent,
): Promise<NewPlateInput[]> {
  const nested = (await listArchiveEntries(zipPath)).filter(
    (entry) => !entry.isDirectory && !isJunk(entry.name) && isOpenedArchiveName(entryBaseName(entry.name)),
  );
  const inputs: NewPlateInput[] = [];
  // Every importable file's folder, of both kinds whichever this call takes, so the plates and the scripts of a zip
  // read twice over (platesAndSourcesFromZip) lose the same levels. The files beside the zips count too: a script at
  // the top keeps the folder the zip of its parts gives them.
  const everyFolder: (string | null)[] = (await zipEntriesInFolders(zipPath, foldersOver(exts))).map(
    (placed) => placed.folder,
  );
  try {
    for (const entry of nested) {
      if (budget.archives <= 0 || budget.bytes <= 0) break;
      budget.archives -= 1;
      const tempZipPath = await stagingPath("zip", ".zip");
      try {
        const written = await extractArchiveEntryToFile(zipPath, entry.name, tempZipPath, budget.bytes);
        if (written === null) continue;
        budget.bytes -= written;
        // Named by where it sat, its own name as Thingport reads it less its extension; read by its name as stored.
        const where = entry.name.replace(/\\/g, "/").split("/").slice(0, -1);
        const folder = normalizeFolder([...where, withoutArchiveExtension(entryBaseName(entry.name))].join("/"));
        const found = await filesFromZip(
          tempZipPath,
          exts,
          depth + 1,
          budget,
          undefined,
          origins,
          `${within}${entry.name}/`,
        );
        // Named as the zip it was read from stores it, so the site's other files leave it out.
        if (found.length) opened?.add(entry.name);
        for (const input of found) inputs.push({ ...input, folder: joinFolders(folder, input.folder) });
        // A zip that only wraps yet another has no files of its own to go by: the ones found in it stand in.
        const placed = await placedZipEntries(tempZipPath, foldersOver(exts));
        for (const each of placed.length ? placed : found) everyFolder.push(joinFolders(folder, each.folder));
      } catch (err) {
        // One entry that isn't the zip it's named like doesn't make the files out of its siblings unimportable.
        if (!isUnreadableZip(err)) throw err;
      } finally {
        await fs.rm(tempZipPath, { force: true }).catch(() => undefined);
      }
    }
  } catch (err) {
    await Promise.all(inputs.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    throw err;
  }
  const shared = sharedTopLevels(everyFolder);
  if (descent) descent.shared = shared;
  return inputs.map((input) => ({ ...input, folder: withoutTopLevels(input.folder, shared) }));
}

/** The model files in a downloaded zip, each as its own plate; the zip itself is left for the caller. */
export async function modelFilesFromZip(zipPath: string): Promise<NewPlateInput[]> {
  return filesFromZip(zipPath, MULTI_FILE_PLATE_EXTS);
}

/** The scripts a model can be generated from again, kept beside it as SUPPORTING files rather than plates. */
export async function parametricSourcesFromZip(zipPath: string): Promise<NewPlateInput[]> {
  return filesFromZip(zipPath, PARAMETRIC_SOURCE_EXTS);
}

/**
 * A zip read twice over: the files to print, and the scripts beside them.
 *
 * Each half writes a temp file per entry and cleans up only its own if it throws. So the plates are removed here
 * when reading the scripts fails -- the caller is handed both halves or neither, and never a set of temp files it
 * doesn't know it has to clean up.
 */
async function platesAndSourcesFromZip(
  zipPath: string,
  opened?: Set<string>,
  origins?: ZipOrigins,
): Promise<{ plates: NewPlateInput[]; sources: NewPlateInput[] }> {
  const plates = await filesFromZip(zipPath, MULTI_FILE_PLATE_EXTS, 0, undefined, opened, origins);
  try {
    return { plates, sources: await filesFromZip(zipPath, PARAMETRIC_SOURCE_EXTS, 0, undefined, opened, origins) };
  } catch (err) {
    await Promise.all(plates.map((plate) => fs.rm(plate.tempFilePath!, { force: true }).catch(() => undefined)));
    throw err;
  }
}

/** Where a provider puts what a zip gives it: in `folder`, under the names `names` gives the ones the zip has. `noMesh`:
 *  a zip with no mesh or laser file in it brings its CAD and sliced files as the model's own (SITE_FILES_COVERAGE says
 *  which providers ask), and its scripts the folders that gives them. `profile`: it's a print profile's, whose first
 *  plate, a G-code one too, is the profile; everything else is the site's other files, its scripts too, or without a
 *  session, which can't keep those, the model's scripts. */
type SiteZipPlacing = {
  folder?: string | null;
  names?: (names: string[]) => string[];
  noMesh?: boolean;
  profile?: boolean;
  /** Which of its other entries are offered, by name: all of them unless it says otherwise. */
  offers?: (name: string) => boolean;
  /** A zip that gives the model nothing offers its other entries too, where the model's files came from elsewhere (a
   *  MakerWorld design's raw files beside one of its print profiles). */
  offerAlone?: boolean;
};

/** A profile's plate: a model, laser or sliced file, never a script or a CAD file. */
const profilePlate = (input: NewPlateInput) => ["mesh", "laser", "sliced"].includes(kindOfStored(input.filename));

/**
 * A site's zip, opened (the import's zip path): its plates and scripts as the model's files. With `noMesh`, a zip with
 * no mesh or laser file in it brings its CAD and sliced files too. Given a session, everything else in it is offered
 * there as the site's other files, placed as the provider places the zip's files (`folder`, `names`), the session
 * taking the zip (`held`) when it has any. The caller removes a zip that isn't held. Without a session (a repair), only
 * what a model's rows take back comes: its plates, and its scripts in the folders the import gave them.
 */
async function siteZipFiles(
  zipPath: string,
  session?: SiteFilesSession,
  {
    folder = null,
    names = (each) => each,
    profile = false,
    noMesh = session !== undefined || profile,
    offers = () => true,
    offerAlone = false,
  }: SiteZipPlacing = {},
): Promise<{ files: NewPlateInput[]; held: boolean }> {
  // The zips inside it that gave up files: the design's, never offered again as files of their own.
  const opened = new Set<string>();
  // Which entry each file came out of, so a file read twice over is known for the same one.
  const origins: ZipOrigins = new Map();
  const { plates, sources } = await platesAndSourcesFromZip(zipPath, opened, origins);
  const remove = (inputs: NewPlateInput[]) =>
    Promise.all(inputs.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
  let files = [...plates, ...sources];
  // A sliced 3MF is a plate but not a mesh (K3): a zip of those alone has none either.
  const meshed = plates.some((input) => ["mesh", "laser"].includes(kindOfStored(input.filename)));
  if (!meshed && noMesh && !profile) files = await noMeshZipFiles(zipPath, files, opened, origins);
  // A profile's zip: its first plate; the rest are offered with its other entries, its scripts too, as a provider
  // takes only the plate. Without a session to offer them, the scripts come with the plate, the model's. One with no
  // plate brings nothing, and its scripts with it.
  let kept: Set<string> | undefined;
  if (profile) {
    // The zip's first plate, a sliced 3MF too, else its first G-code, read for alone: never its CAD files, which come
    // only as the site's other files, within the limit.
    if (!plates.length) {
      files.push(
        ...(await filesFromZip(zipPath, SLICED_EXTS, 0, undefined, opened, origins).catch((err: unknown) => {
          log.warn("couldn't read a profile's zip for its sliced files", { err });
          return [];
        })),
      );
    }
    const plate = files.find(profilePlate);
    const scripts = session ? [] : files.filter((input) => isGeneratorScript(input.filename));
    const keep = plate ? [plate, ...scripts] : [];
    await remove(files.filter((input) => !keep.includes(input)));
    files = keep;
    kept = new Set(keep.map((input) => origins.get(input.tempFilePath!) ?? ""));
  }
  // A profile's are what it keeps already.
  if (!session && !profile) {
    // A repair stores scripts into their rows and plates in place of the old; a zip with a mesh's other sliced files
    // aren't asked of it here. Plates by what they are, as a zip of sliced 3MFs alone reads them again over its CAD
    // files' folders, as its import did, and a no-mesh zip's G-codes are its plates as they were its import's. A
    // no-mesh zip's CAD files go with them, so a caller that places what came over all of it (downloadSourcedModelFiles)
    // places them as the import did, and lets them go: they come back through a restore.
    const standsOnSliced = !meshed && noMesh;
    const taken = files.filter(
      (input) =>
        MULTI_FILE_PLATE_EXTS.has(path.extname(input.filename).toLowerCase()) ||
        isGeneratorScript(input.filename) ||
        kindOfStored(input.filename) === "cad" ||
        (standsOnSliced && kindOfStored(input.filename) === "sliced"),
    );
    await remove(files.filter((input) => !taken.includes(input)));
    return { files: taken, held: false };
  }
  // A zip that gave up nothing is the caller's to judge, but where `offerAlone` says, and a zip that can't be listed
  // again offers nothing more.
  if (!session || (!files.length && !offerAlone)) return { files, held: false };
  // What it took as the model's: without `noMesh`, a zip with no mesh keeps its CAD and sliced files to offer.
  const own = meshed || !noMesh ? ZIP_FOLDER_EXTS : foldersOver(NO_MESH_ZIP_EXTS);
  const others = (
    await otherZipEntries(zipPath, own, opened, kept).catch((err: unknown) => {
      log.warn("couldn't list a site zip's other files", { err });
      return [];
    })
  ).filter((offer) => offers(offer.name));
  if (!others.length) return { files, held: false };
  // Kept under the names the provider gives, found again by the zip's own.
  const named = names(others.map((offer) => offer.name));
  session.offerZip(
    zipPath,
    others.map((offer, at) => ({
      ...offer,
      keptAs: named[at] ?? offer.name,
      folder: joinFolders(folder, offer.folder),
    })),
  );
  return { files, held: true };
}

/**
 * A zip with no mesh's own files, its scripts, CAD files and sliced files, sliced 3MFs among its plates included, read
 * again over all of them in one folder basis; `sources`, what a first read found, which those found again replace. One
 * entry that can't be read leaves the zip what that first read gave up.
 */
async function noMeshZipFiles(
  zipPath: string,
  sources: NewPlateInput[],
  opened: Set<string>,
  origins: ZipOrigins,
): Promise<NewPlateInput[]> {
  const remove = (inputs: NewPlateInput[]) =>
    Promise.all(inputs.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
  const again: NewPlateInput[] = [];
  try {
    const mixed: ZipDescent = {};
    again.push(...(await filesFromZip(zipPath, NO_MESH_OWN_EXTS, 0, undefined, opened, origins, "", mixed)));
    // That read stops at the first level holding any of its kinds, so CAD and sliced files in a zip within, past a
    // script or a sliced 3MF at the top, are looked for on their own too.
    if (again.every((input) => readTwice(input.filename))) {
      const within: ZipDescent = {};
      const found = await filesFromZip(zipPath, CAD_AND_SLICED_EXTS, 0, undefined, opened, origins, "", within);
      // Found in the zips within, whose folders the scripts at the top didn't count: those take the folders of the
      // read that did, so they lose no level the zips within keep.
      if (found.length && within.shared !== undefined && mixed.shared === undefined) {
        for (const [at, input] of again.entries()) {
          const entry = origins.get(input.tempFilePath!);
          if (!entry) continue;
          const where = normalizeFolder(entry.replace(/\\/g, "/").split("/").slice(0, -1));
          again[at] = { ...input, folder: withoutTopLevels(where, within.shared) };
        }
      }
      again.push(...found);
    }
    // A script or plate found again replaces the first read's of the same entry; one only the first read found, in a
    // zip within past CAD files, stays.
    const entryOf = (input: NewPlateInput) => origins.get(input.tempFilePath!) ?? input.tempFilePath!;
    const foundAgain = new Set(again.filter((input) => readTwice(input.filename)).map(entryOf));
    const replaced = sources.filter((input) => foundAgain.has(entryOf(input)));
    await remove(replaced);
    return [...sources.filter((input) => !replaced.includes(input)), ...again];
  } catch (err) {
    await remove(again);
    if (!isUnreadableZip(err)) {
      await remove(sources);
      throw err;
    }
    log.warn("couldn't read a site zip's CAD or sliced files", { err });
    return sources;
  }
}

/**
 * A zip's entries that aren't the model's own (`own`, by extension, or one of the zips inside it the model's files came
 * out of, `opened`), offered as the site's other files. Given `kept`, the entries a profile's zip keeps, only those of
 * an `own` extension are the model's: its other plates are offered too, though `own` still places them. Each loses as many of the top levels the model's own files all
 * lost as it sits in: "Benchy/README.md" beside "Benchy/STL/a.stl" is "README.md".
 */
async function otherZipEntries(
  zipPath: string,
  own: ReadonlySet<string>,
  opened: ReadonlySet<string>,
  kept?: ReadonlySet<string>,
): Promise<ZipEntryOffer[]> {
  const partsOf = (name: string) => name.replace(/\\/g, "/").split("/").filter(Boolean);
  const entries = (await listArchiveEntries(zipPath)).filter((entry) => !entry.isDirectory && !isJunk(entry.name));
  const placed = await zipEntriesInFolders(zipPath, foldersOver(own));
  const folders = [
    ...placed.map((each) => each.folder),
    ...entries
      .filter((entry) => opened.has(entry.name))
      .map((entry) => normalizeFolder(partsOf(entry.name).slice(0, -1))),
  ];
  const top = folderLevels(folders[0]).slice(0, sharedTopLevels(folders));
  const offers: ZipEntryOffer[] = [];
  for (const entry of entries) {
    const parts = partsOf(entry.name);
    if (!parts.length || opened.has(entry.name)) continue;
    if (own.has(entryExtension(parts.at(-1)!)) && (!kept || kept.has(entry.name))) continue;
    // As kept, so a folder named with two spaces in a row matches the one the model's files lost.
    const levels = parts.slice(0, -1).flatMap((level) => folderLevels(normalizeFolder(level)));
    let lost = 0;
    while (lost < top.length && levels[lost] === top[lost]) lost++;
    offers.push({
      name: parts.at(-1)!,
      entry: entry.name,
      size: entry.size,
      folder: normalizeFolder(levels.slice(lost)),
    });
  }
  return offers;
}

/**
 * The generator scripts of a model whose own download didn't carry them, from the zip its metadata points at.
 *
 * Best-effort throughout: this is an extra download on top of the one the user asked for, and a model with its
 * plates is worth more than a failed import over the script it could also have been generated from.
 */
async function fetchParametricSources(source: ParametricSourceInfo | undefined): Promise<NewPlateInput[]> {
  if (!source?.zipUrl || source.withheld) return [];
  const result = await downloadPlainFileToTemp(source.zipUrl, "sources.zip");
  if (!result || "rateLimited" in result || !result.input.tempFilePath) return [];
  try {
    return await parametricSourcesFromZip(result.input.tempFilePath);
  } catch (err) {
    console.warn("Couldn't read the generator scripts the model points at:", err);
    return [];
  } finally {
    await fs.rm(result.input.tempFilePath, { force: true }).catch(() => undefined);
  }
}

/** What a zip's folders are worked out over, whichever of its files a call takes, so its plates and scripts, read
 *  twice over (platesAndSourcesFromZip), get the same folders. */
const ZIP_FOLDER_EXTS: ReadonlySet<string> = LEGACY.zipFolder;

/** What a zip with no mesh or laser file in it brings as the model's own: its scripts, and its CAD and sliced files,
 *  which a model stands on alone (K3). */
const NO_MESH_ZIP_EXTS: ReadonlySet<string> = new Set([
  ...extensionsOf("script"),
  ...extensionsOf("cad"),
  ...extensionsOf("sliced"),
]);

/** What a no-mesh zip's second read takes: those, and the plates a first read found, which in a zip with no mesh are
 *  sliced 3MFs, so all of them are placed over one folder basis. */
const NO_MESH_OWN_EXTS: ReadonlySet<string> = new Set([...NO_MESH_ZIP_EXTS, ...MULTI_FILE_PLATE_EXTS]);

/** What both reads of a no-mesh zip find: its scripts, and its plates by their own extension. */
const readTwice = (filename: string) =>
  isGeneratorScript(filename) || MULTI_FILE_PLATE_EXTS.has(path.extname(filename).toLowerCase());

/** Of those, the ones a model stands on that aren't scripts. */
const CAD_AND_SLICED_EXTS: ReadonlySet<string> = new Set([...extensionsOf("cad"), ...extensionsOf("sliced")]);

/** A print profile's plate where its zip holds no mesh: a G-code. */
const SLICED_EXTS: ReadonlySet<string> = new Set(extensionsOf("sliced"));

/** The files a read of `exts` works its folders out over: a plate's and a script's always, so either read of one zip
 *  gives the same folders, and those it asks for. */
function foldersOver(exts: ReadonlySet<string>): ReadonlySet<string> {
  return [...exts].every((ext) => ZIP_FOLDER_EXTS.has(ext)) ? ZIP_FOLDER_EXTS : new Set([...ZIP_FOLDER_EXTS, ...exts]);
}

/** A zip's files of `folderExts`, each with the folder it's in, less the top folders every one of them shares. */
async function placedZipEntries(
  zipPath: string,
  folderExts: ReadonlySet<string> = ZIP_FOLDER_EXTS,
): Promise<{ entry: ArchiveEntryInfo; parts: string[]; folder: string | null }[]> {
  return withoutSharedTop(await zipEntriesInFolders(zipPath, folderExts));
}

/** A zip entry's extension by its name as it will be kept, so "part.STL " is an STL. */
function entryExtension(entryPath: string): string {
  return path.extname(entryBaseName(entryPath)).toLowerCase();
}

/** An entry's own name, as Thingport reads names. */
function entryBaseName(entryPath: string): string {
  return normalizeFileName(entryPath.replace(/\\/g, "/").split("/").pop());
}

/** A zip's files of `folderExts` (its plates and scripts), each with the folder it's in, as the zip has it. */
async function zipEntriesInFolders(
  zipPath: string,
  folderExts: ReadonlySet<string> = ZIP_FOLDER_EXTS,
): Promise<{ entry: ArchiveEntryInfo; parts: string[]; folder: string | null }[]> {
  return (await listArchiveEntries(zipPath))
    .filter((entry) => !entry.isDirectory && !isJunk(entry.name))
    .map((entry) => ({ entry, parts: entry.name.replace(/\\/g, "/").split("/").filter(Boolean) }))
    .filter(({ parts }) => parts.length && folderExts.has(entryExtension(parts.at(-1)!)))
    .map((placed) => ({ ...placed, folder: normalizeFolder(placed.parts.slice(0, -1)) }));
}

/** The entries of a downloaded zip whose extension is one of `exts`, each written to its own temp file and kept in the
 *  folder it has in the zip, less the top folders every file in it shares (a zip named after its model holding one
 *  folder named after it again); the zip itself is left for the caller. An archive holding none of the files wanted
 *  is opened a level deeper, where the ones that only wrap another zip keep them. */
async function filesFromZip(
  zipPath: string,
  exts: ReadonlySet<string>,
  depth = 0,
  budget: NestedZipBudget = { archives: NESTED_ZIP_BUDGET, bytes: IMPORT_MAX_BYTES },
  opened?: Set<string>,
  origins?: ZipOrigins,
  within = "",
  descent?: ZipDescent,
): Promise<NewPlateInput[]> {
  const inputs: NewPlateInput[] = [];
  try {
    const entries = (await placedZipEntries(zipPath, foldersOver(exts))).filter(({ parts }) =>
      exts.has(entryExtension(parts.at(-1)!)),
    );
    const planned: (NewPlateInput & { tempFilePath: string })[] = [];
    for (const { parts, folder } of entries) {
      const filename = normalizeFileName(parts.at(-1)!);
      planned.push({
        filename,
        mime: guessMimeFromPath(filename),
        folder,
        tempFilePath: await stagingPath("zip", path.extname(filename)),
      });
    }
    // Straight to the files, in one pass: a model file is as big as an import is allowed to be, and holding it is
    // pointless.
    const written = await extractArchiveEntriesToFiles(
      zipPath,
      entries.map(({ entry }, at) => ({
        name: entry.name,
        destPath: planned[at].tempFilePath,
        maxBytes: IMPORT_MAX_BYTES,
      })),
    ).catch(async (err: unknown) => {
      await Promise.all(planned.map((input) => fs.rm(input.tempFilePath, { force: true }).catch(() => undefined)));
      throw err;
    });
    for (const [at, input] of planned.entries()) {
      if (written[at] === null) {
        await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
        continue;
      }
      inputs.push(input);
      origins?.set(input.tempFilePath, `${within}${entries[at].entry.name}`);
    }
  } catch (err) {
    await Promise.all(inputs.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    throw err;
  }
  // None of what was wanted here, so it is in an archive this one only wraps.
  if (!inputs.length && depth < NESTED_ZIP_DEPTH) {
    return filesFromNestedZips(zipPath, exts, depth, budget, opened, origins, within, descent);
  }
  return inputs;
}

/** A provider's signed file link, on one of its own hosts; a zip is unpacked into its model files, and with `session`
 *  its other files are offered there (siteZipFiles). Null when it didn't download. */
async function downloadSignedFile(
  file: { url: string; name: string },
  isFileHost: (hostname: string) => boolean,
  blockedMessage: string,
  session?: SiteFilesSession,
  options: SiteZipPlacing = {},
): Promise<NewPlateInput[] | null> {
  let hostname: string;
  try {
    hostname = new URL(file.url).hostname;
  } catch {
    return null;
  }
  if (!isFileHost(hostname)) return null;
  const result = await downloadPlainFileToTemp(file.url, file.name);
  if (result && "rateLimited" in result) throw new HttpError(429, blockedMessage);
  if (!result) return null;
  const ext = path.extname(result.input.filename).toLowerCase();
  if (isOpenedArchiveName(result.input.filename)) {
    let held = false;
    try {
      // The scripts come along with the model files; createPrint keeps each as what it is.
      const opened = await siteZipFiles(result.input.tempFilePath!, session, options);
      held = opened.held;
      return opened.files;
    } finally {
      if (!held) await fs.rm(result.input.tempFilePath!, { force: true }).catch(() => undefined);
    }
  }
  // A site that lists a model's files one by one -- Thingiverse's customizable models, Printables' sources --
  // offers the script as a file of its own rather than inside a zip.
  if (MULTI_FILE_PLATE_EXTS.has(ext) || PARAMETRIC_SOURCE_EXTS.has(ext)) return [result.input];
  // A profile of a G-code alone: that's its plate (K3).
  if (options.profile && kindOfStored(result.input.filename) === "sliced") return [result.input];
  await fs.rm(result.input.tempFilePath!, { force: true }).catch(() => undefined);
  return [];
}

/** A model's own files as its site lists them, by links signed for them (ImportKit.downloadListedFiles). One on another
 *  host than the site's is passed over; with `session`, the rest of what's listed and what its zips hold is offered. */
async function downloadListedFiles(
  files: readonly ListedSiteFile[],
  isFileHost: (hostname: string) => boolean,
  { blocked, failed }: { blocked: string; failed: string },
  session?: SiteFilesSession,
): Promise<NewPlateInput[]> {
  const onHost = (file: ListedSiteFile) => {
    try {
      return isFileHost(new URL(file.url).hostname);
    } catch {
      return false;
    }
  };
  const listed = files.filter((file) => !isJunk(normalizeFileName(file.name)) && onHost(file));
  const isZip = (file: ListedSiteFile) => isOpenedArchiveName(normalizeFileName(file.name));
  const design = listed.filter((file) => IMPORT_KIT.isImportableFile(file.name) || isZip(file));
  const downloaded: NewPlateInput[] = [];
  // Each design file's, in the order listed.
  const came: NewPlateInput[][] = design.map(() => []);
  // A zip that gave up nothing of the design, offered whole.
  const whole: ListedSiteFile[] = [];
  try {
    // K3 is the design's, not one zip's: loose files first, so a zip is read knowing whether a mesh came beside it,
    // as a repair reads it too.
    let meshed = false;
    for (const file of [...design.filter((each) => !isZip(each)), ...design.filter(isZip)]) {
      const got = await downloadSignedFile(file, isFileHost, blocked, session, {
        folder: file.folder,
        noMesh: !meshed,
      });
      // One that doesn't come fails the import, rather than leave the model in the library without it, looking whole.
      if (got === null) throw new HttpError(502, failed);
      const placed = got.map((input) => ({ ...input, folder: joinFolders(file.folder, input.folder) }));
      downloaded.push(...placed);
      came[design.indexOf(file)] = placed;
      meshed ||= placed.some((input) => IMPORT_KIT.isMeshFile(input.filename));
      if (!got.length && isZip(file)) whole.push(file);
    }
    downloaded.splice(0, downloaded.length, ...came.flat());
    // With no mesh or laser file of its design, a zip's included, the model stands on its CAD and sliced files (K3).
    const standing = meshed
      ? []
      : firstAtEachPlace(
          listed.filter((file) => !design.includes(file) && IMPORT_KIT.isOwnWithoutMesh(file.name)),
          siteFilePlace,
        );
    for (const file of standing) {
      const got = await downloadPlainFileToTemp(file.url, normalizeFileName(file.name));
      if (got && "rateLimited" in got) throw new HttpError(429, blocked);
      if (!got) throw new HttpError(502, failed);
      downloaded.push({ ...got.input, folder: normalizeFolder(file.folder), importedFrom: siteFilePlace(file) });
    }
    const own = new Set([...design.filter((file) => !whole.includes(file)), ...standing]);
    session?.offer(
      listed
        .filter((file) => !own.has(file))
        .map((file) => ({ name: file.name, url: file.url, folder: file.folder ?? null, size: file.size ?? null })),
    );
  } catch (err) {
    await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    throw err;
  }
  return downloaded;
}

/** A zip the provider downloaded itself, opened by the zip path as downloadSignedFile opens one; removed once read,
 *  unless `session` holds it for its other files. */
async function openSiteZip(
  zipPath: string,
  session: SiteFilesSession | undefined,
  options: SiteZipPlacing,
): Promise<NewPlateInput[]> {
  let held = false;
  try {
    const opened = await siteZipFiles(zipPath, session, options);
    held = opened.held;
    return opened.files;
  } finally {
    if (!held) await fs.rm(zipPath, { force: true }).catch(() => undefined);
  }
}

/** A CAD file a zip with no mesh brought, as the model's own file kept beside its plates: it stands on it (K3), and
 *  remembers where it was in the zip so it can be fetched again. */
function cadBeside({ tempFilePath, filename, mime, folder, importedFrom }: NewPlateInput): NewModelFile {
  const where = normalizeFolder(folder);
  return {
    tempFilePath: tempFilePath!,
    filename,
    mime,
    folder,
    role: "SUPPORTING",
    importedFrom: importedFrom ?? (where ? `${where}/${filename}` : filename),
  };
}

/**
 * CAD files a download brought, each stored into the missing entry it was kept as (cadBeside's place), whose id, name
 * and folder stay. `whileBroken`: only while the model still needs its files, null when it doesn't (they came back
 * another way while these were fetched). Answers how many went back, and whether the model's gallery is whole, looked
 * at in the same turn. The caller removes the temp files.
 */
async function refillCadEntries(
  userId: string,
  printId: string,
  cad: readonly NewPlateInput[],
  { whileBroken = false } = {},
): Promise<{ filled: number; galleryWhole: boolean } | null> {
  if (!cad.length) return { filled: 0, galleryWhole: true };
  const filled = new Set<string>();
  try {
    return await withModel(printId, "repair", async (lane) => {
      if (whileBroken && !(await modelStillBroken(lane, userId, printId))) return null;
      const rows = await prisma.printFile.findMany({
        where: { printId, role: "SUPPORTING", importedFrom: { not: null } },
      });
      for (const input of cad) {
        const at = cadBeside(input).importedFrom;
        const row = rows.find((one) => one.importedFrom === at && !filled.has(one.id));
        if (!row || row.storagePath === PENDING_STORAGE_PATH || (await printFileThere(row, "missing.look"))) continue;
        await refillFileRowIn(lane, userId, printId, row, input.tempFilePath!, input.mime);
        filled.add(row.id);
      }
      return { filled: filled.size, galleryWhole: !filled.size || (await modelGalleryWhole(lane, printId)) };
    });
  } finally {
    // Those back before a later one failed too, one whose outcome is unknown among them: the model may stand on them
    // now. A scan forgotten for nothing is only read again.
    forgetMissingFilesScan(userId);
  }
}

/** A new print from a provider model whose files are downloaded: its metadata, author, category and gallery. Removes
 *  the temp files either way. */
async function createSourcedPrint(
  userId: string,
  source: { provider: string; externalId: string },
  body: ImportRequestBody,
  resolved: { meta: Partial<ImportedPageMetadata>; galleryImages: { url: string; filename: string }[] },
  downloaded: NewPlateInput[],
  nameHint: string,
  profiles: ProfileDetails = {},
  siteFiles: KeptSiteFile[] = [],
): Promise<ImportResult> {
  const { meta, galleryImages } = resolved;
  try {
    const author = await upsertAuthorFromImport(meta.author ?? null);
    const categoryId =
      body.category_id ??
      (await resolveCategoryIdByCategory(userId, meta.categorySite ?? null, meta.siteCategoryIds ?? []));
    const printMeta: PrintMetaInput = {
      title: body.title ?? meta.title ?? null,
      notes: body.notes ?? meta.description ?? null,
      tags: body.tags && body.tags.length ? body.tags : (meta.tags ?? []),
      categoryId,
      categorySource: body.category_id ? "MANUAL" : categoryId ? "RULE" : null,
      creator: meta.creator ?? null,
      authorId: author?.id ?? null,
      sourceProvider: source.provider,
      sourceExternalId: source.externalId,
      generatorScriptWithheld: meta.parametricSource?.withheld === true,
      licenseColumns: importedLicenseData(source.provider, meta.license),
    };
    // A CAD file is never a plate: one a zip with no mesh brought is kept beside the model, which stands on it (K3).
    const cad = downloaded.filter((input) => kindOfStored(input.filename) === "cad");
    const besideCad = cad.map(cadBeside);
    let created: { print: Print; plates: Plate[] };
    try {
      created = await createPrint(
        userId,
        printMeta,
        meta.title || nameHint,
        nameInputsApart(
          downloaded.filter((input) => !cad.includes(input)),
          profiles.titles,
        ),
        { ...IMPORTED, files: [...besideCad, ...siteFiles] },
      );
    } catch (err) {
      // Race guard: a concurrent import of the same source model won.
      if (isUniqueConstraintError(err)) {
        const existing = await findExistingImportedPrint(userId, source);
        if (existing) return { ...existing, alreadyImported: true };
      }
      throw err;
    }
    await attachImportedPreviewImages(
      created.print.id,
      created.plates[0]?.id,
      meta.previewImageUrl ?? null,
      galleryImages,
    );
    await applyProfileCovers(created.print.id, profiles.covers);
    await localizeDescriptionImages(created.print.id);
    const previewImages = await prisma.previewImage.findMany({
      where: { printId: created.print.id },
      orderBy: { position: "asc" },
    });
    return { ...created, author, previewImages, alreadyImported: false };
  } finally {
    for (const input of downloaded) {
      if (input.tempFilePath && fsSync.existsSync(input.tempFilePath)) {
        await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
      }
    }
    await disposeSiteFiles(siteFiles);
  }
}

const IMPORT_KIT: PipelineKit = {
  // Without a session, as for a repair: the plates and scripts only, read as the provider's import reads them.
  downloadSignedFile: (file, isFileHost, blockedMessage, options) =>
    downloadSignedFile(file, isFileHost, blockedMessage, undefined, {
      noMesh: options?.others,
      profile: options?.profile,
    }),
  downloadListedFiles: (files, isFileHost, messages) => downloadListedFiles(files, isFileHost, messages),
  openZip: (zipPath, options) => openSiteZip(zipPath, undefined, { ...options, noMesh: options?.others }),
  downloadFile: downloadPlainFileToTemp,
  // By the name as it will be kept, so "part.STL " is an STL.
  isModelFile: (name) => MULTI_FILE_PLATE_EXTS.has(path.extname(normalizeFileName(name)).toLowerCase()),
  isImportableFile: (name) => {
    const ext = path.extname(normalizeFileName(name)).toLowerCase();
    return MULTI_FILE_PLATE_EXTS.has(ext) || PARAMETRIC_SOURCE_EXTS.has(ext);
  },
  isMeshFile: (name) => ["mesh", "laser"].includes(kindOfStored(name)),
  isOwnWithoutMesh: (name) => ["script", "cad", "sliced"].includes(kindOfStored(name)),
  // Only a new model's import keeps a site's other files (importSourced lends its own); elsewhere they're let go.
  offerFiles: () => undefined,
  createPrint: (userId, source, body, resolved, downloaded, details) =>
    createSourcedPrint(userId, source, body, resolved, downloaded, `${source.provider}-${source.externalId}`, details),
  async addProfiles(existing, inputs, details) {
    // A generator script is never a plate, however it arrives (see createPrint), so one that came down beside a
    // profile is kept beside the model instead -- addProfilePlateWithDetails would make a plate of it, and the
    // script belongs to the model rather than to the profile that happened to bring it.
    const scripts = inputs.filter((input) => isGeneratorScript(input.filename));
    const plateInputs = inputs.filter((input) => !isGeneratorScript(input.filename));
    let current: ExistingImportedPrint = existing;
    let profileAdded = false;
    try {
      for (const input of plateInputs) {
        const result = await addProfilePlateWithDetails(current, input, input.sourceInstanceId!, details);
        profileAdded ||= Boolean(result.profileAdded);
        current = result;
      }
      // Deliberately not counted as something imported: whether the import found a profile the library hadn't
      // got is what `alreadyImported` answers, and a script picked up along the way doesn't change that answer.
      await keepGeneratorScripts(existing.print.userId, existing.print.id, scripts);
    } finally {
      for (const input of inputs) {
        if (input.tempFilePath && fsSync.existsSync(input.tempFilePath)) {
          await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
        }
      }
    }
    return profileAdded ? { ...current, alreadyImported: false, profileAdded } : { ...current, alreadyImported: true };
  },
  profileDetails: profileDetailsOf,
  restoreSiteFiles: async (existing, offered) => {
    await (
      await import("./siteFilesRestore")
    ).restoreOfferedSiteFiles(existing.print.userId, existing.print.id, offered);
  },
  filesMissing: async (existing) =>
    modelFilesMissing(
      filesStoodOn(
        existing.plates,
        await prisma.printFile.findMany({ where: { printId: existing.print.id }, select: KEPT_FILE_SELECT }),
      ),
    ),
  async replaceFiles(existing, given, resolved, details) {
    // A CAD file is never a plate: one a design with no mesh brought goes back into its entry beside the model, as a
    // restore would put it, these sites' files coming only with Grab.
    const cad = given.filter((input) => kindOfStored(input.filename) === "cad");
    const inputs = given.filter((input) => !cad.includes(input));
    const { userId, id: printId } = existing.print;
    try {
      // A model with no plates stood on them alone; its gallery comes back as a repair's does.
      if (!inputs.length && cad.length && !existing.plates.length) {
        const refilled = await refillCadEntries(userId, printId, cad, { whileBroken: true });
        if (refilled === null) return { ...existing, alreadyImported: true };
        if (!refilled.filled) throw new HttpError(400, "The source gave nothing to print");
        if (!refilled.galleryWhole) {
          const cover = resolved?.meta.previewImageUrl ?? null;
          await bringGalleryBack(printId, undefined, cover, resolved?.galleryImages ?? []);
        }
        const [print, previewImages] = await Promise.all([
          prisma.print.findUniqueOrThrow({ where: { id: printId } }),
          prisma.previewImage.findMany({ where: { printId }, orderBy: { position: "asc" } }),
        ]);
        return { ...existing, print, previewImages, alreadyImported: false };
      }
      const replaced = await replaceModelFiles(userId, printId, {
        inputs: nameInputsApart(inputs, details.titles),
        coverImageUrl: resolved?.meta.previewImageUrl ?? null,
        galleryImages: resolved?.galleryImages ?? [],
        profiles: details,
      });
      // Its files came back while these were being fetched, so there was nothing to put right.
      if (!replaced) return { ...existing, alreadyImported: true };
      // Its plates or scripts are back, and the CAD files beside them with them. One that won't go back stays missing.
      await refillCadEntries(userId, printId, cad).catch((error: unknown) =>
        log.warn("couldn't put a repaired model's CAD files back", { print: printId, error }),
      );
      return { ...replaced, author: existing.author, alreadyImported: false };
    } finally {
      await Promise.all(cad.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    }
  },
};

/** A new print from a provider on the shared pipeline: its sign-in, the model, the profile the link names (or the
 *  provider's pick) or else the model's files, then the print. A model kept under another id than its link's goes
 *  onto the print already there under that one. */
/** The kit, lending `session` what the provider offers: a zip's other files where it asks (`others`), and the files
 *  it lists. */
function kitWith(session: SiteFilesSession): ImportKit {
  return {
    ...IMPORT_KIT,
    downloadSignedFile: (file, isFileHost, blockedMessage, options) =>
      downloadSignedFile(file, isFileHost, blockedMessage, options?.others ? session : undefined, options),
    downloadListedFiles: (files, isFileHost, messages) => downloadListedFiles(files, isFileHost, messages, session),
    openZip: (zipPath, options) => openSiteZip(zipPath, options?.others ? session : undefined, options ?? {}),
    offerFiles: session.offer,
  };
}

async function importSourced(
  userId: string,
  linked: { provider: string; externalId: string },
  url: string,
  body: ImportRequestBody,
  impl: SourcedImport,
): Promise<ImportResult> {
  const auth = await impl.requireAuth(userId, linked.externalId);
  let resolved: ResolvedModel | null;
  try {
    resolved = await impl.resolveModel(linked.externalId, auth, body);
  } catch (err) {
    throw await impl.mapError(userId, err, auth);
  }
  if (!resolved) throw new HttpError(404, impl.missingMessage);
  const source = { provider: linked.provider, externalId: impl.canonicalId?.(resolved) ?? linked.externalId };
  if (source.externalId !== linked.externalId) {
    const existing = await findExistingImportedPrint(userId, source);
    if (existing) return addSourcedProfile(existing, url, body, impl, resolved);
  }
  const requested = body.resolved_instance_id ?? requestedProfileOf(source.provider, url);
  // What the site lists beside the model's files, kept up to the admin's limit once the model's own are in.
  const siteFiles = new SiteFilesSession(await siteFilesLimitOf(body), {
    catalogue: SITE_FILES_CATALOGUE.has(source.provider),
  });
  let downloaded: NewPlateInput[];
  let kept: { files: KeptSiteFile[]; skipped: SkippedFile[] } = { files: [], skipped: [] };
  try {
    try {
      downloaded = await impl.downloadModel({ userId, externalId: source.externalId }, resolved, auth, requested, {
        ...kitWith(siteFiles),
      });
    } catch (err) {
      throw await impl.mapError(userId, err, auth);
    }
    if (!downloaded.length) throw new HttpError(400, impl.noFilesMessage);
    // A folder every file shares says nothing of which is which.
    const folders = downloaded.map((input) => input.folder);
    const lost = folderLevels(folders[0]).slice(0, sharedTopLevels(folders));
    downloaded = withoutSharedTop(downloaded);
    // Outside mapError: a site file that doesn't come is left out, and never reads as the provider refusing the import.
    try {
      kept = await siteFiles.collect({ taken: downloaded, gallery: resolved.galleryImages, lost });
    } catch (err) {
      log.warn("couldn't keep a site's other files", { provider: source.provider, model: source.externalId, err });
    }
  } finally {
    // The zips it offered entries of are done with, whether the import got this far or not.
    await siteFiles.dispose();
  }
  const result = await createSourcedPrint(
    userId,
    source,
    body,
    resolved,
    downloaded,
    impl.nameHint?.(source.externalId) ?? `${source.provider}-${source.externalId}`,
    profileDetailsOf(resolved.profiles ?? [], { names: impl.profiles?.namedAlike ?? true }),
    kept.files,
  );
  return kept.skipped.length && !result.alreadyImported ? { ...result, skippedFiles: kept.skipped } : result;
}

/** Re-import of a model naming a profile it doesn't have yet: that profile's file becomes another plate. A link
 *  without a profile, or with one already there, or from a provider without profiles, needs no download. */
async function addSourcedProfile(
  existing: ExistingImportedPrint,
  url: string,
  body: ImportRequestBody,
  impl: SourcedImport,
  resolved: ResolvedModel | null = null,
): Promise<ImportResult> {
  const wanted = body.resolved_instance_id ?? requestedProfileOf(existing.print.sourceProvider!, url);
  const profiles = impl.profiles;
  if (!profiles || !wanted || existing.plates.some((plate) => plate.sourceInstanceId === wanted)) {
    return { ...existing, alreadyImported: true };
  }
  const userId = existing.print.userId;
  const externalId = existing.print.sourceExternalId!;
  const printId = existing.print.id;
  const auth = await impl.requireAuth(userId, externalId);
  // What else the profile brings is kept beside the model, within what's left of the limit beside the site's files
  // it keeps already.
  const limit = await siteFilesLimitOf(body);
  const siteFiles = new SiteFilesSession(limit, {
    catalogue: SITE_FILES_CATALOGUE.has(existing.print.sourceProvider!),
    keeping: await siteFilesKeptBy(printId, limit),
  });
  try {
    let profile: NewPlateInput | null;
    let model: ResolvedModel | null = resolved;
    try {
      if (!profiles.downloadsWithoutModel) {
        model ??= await impl.resolveModel(externalId, auth);
        if (!model) throw new HttpError(404, impl.missingMessage);
      }
      profile = await profiles.download({ userId, externalId }, model, wanted, auth, kitWith(siteFiles));
    } catch (err) {
      throw await impl.mapError(userId, err, auth);
    }
    if (!profile) throw new HttpError(404, profiles.missingMessage);
    // Without its details the profile still comes in, only not named or pictured apart.
    model ??= await impl.resolveModel(externalId, auth).catch(() => null);
    const details = model ? profileDetailsOf(model.profiles ?? [], { names: profiles.namedAlike }) : {};
    const { profileTagged, ...result } = await addProfilePlateWithDetails(existing, profile, wanted, details);
    // A profile new to the model brings its other files, a plate of its own tagged with it too.
    if (!result.profileAdded && !profileTagged) return result;
    const skipped = await keepProfileSiteFiles(userId, printId, siteFiles, limit, model?.galleryImages ?? []);
    return skipped.length ? { ...result, skippedFiles: skipped } : result;
  } finally {
    await siteFiles.dispose();
  }
}

/** What a model keeps of its site's files, for a profile added to it: what the admin's limit is held to. */
async function siteFilesKeptBy(printId: string, limitBytes: number): Promise<{ bytes: number; count: number }> {
  const print = await prisma.print.findUnique({
    where: { id: printId },
    select: { files: { select: SITE_ROW_SELECT }, plates: { select: { filename: true } } },
  });
  if (!print) return { bytes: 0, count: 0 };
  const { left, count } = siteFilesAskable(print.files, print.plates, new Set(), limitBytes);
  return { bytes: Math.max(0, limitBytes - left), count };
}

const SITE_ROW_SELECT = { id: true, filename: true, role: true, importedFrom: true, size: true } as const;

/**
 * A profile's other files, kept on the model it was just added to: those that still fit the limit beside the site's
 * files the model keeps once it's read again in the model's turn, as another import may have kept some since the
 * session was planned. Answers what was left out; never fails the profile, which is in already.
 */
async function keepProfileSiteFiles(
  userId: string,
  printId: string,
  session: SiteFilesSession,
  limitBytes: number,
  gallery: readonly { url: string; filename: string }[],
): Promise<SkippedFile[]> {
  let kept: { files: KeptSiteFile[]; skipped: SkippedFile[] } = { files: [], skipped: [] };
  const left: SkippedFile[] = [];
  const saved = new Set<KeptSiteFile>();
  const staged = new Map<KeptSiteFile, StagedFile>();
  try {
    const taken = await prisma.print.findUnique({
      where: { id: printId },
      select: {
        files: { select: { filename: true, folder: true } },
        plates: { select: { filename: true, folder: true } },
      },
    });
    if (!taken) return [];
    kept = await session.collect({ taken: [...taken.plates, ...taken.files], gallery });
    if (!kept.files.length) return kept.skipped;
    // Staged before the turn (Lane 4); one that can't be is left out as not come.
    for (const file of kept.files) {
      const options = { role: "SUPPORTING" as const, folder: file.folder };
      const ready = await stageSupportingFile(file.tempFilePath, file.filename, options).catch((err: unknown) => {
        log.warn("couldn't stage a profile's other file", { print: printId, err });
        return null;
      });
      if (ready) staged.set(file, ready);
    }
    await withModel(printId, "add-profile-site-files", async (lane) => {
      const print = await prisma.print.findUnique({
        where: { id: printId },
        select: { files: { select: SITE_ROW_SELECT }, plates: { select: { filename: true } } },
      });
      if (!print) throw new HttpError(404, "Print not found");
      const now = siteFilesAskable(print.files, print.plates, new Set(), limitBytes);
      let room = Math.max(0, now.left);
      let count = now.count;
      // A place on the site stands for the first file kept from it, renamed since or not: a restore finds a file by it.
      const places = new Set(print.files.flatMap((row) => row.importedFrom ?? []));
      for (const [file, ready] of staged) {
        if (places.has(file.importedFrom)) {
          left.push({ name: file.importedFrom, reason: "same-name", size: file.size });
          continue;
        }
        if (count >= SITE_FILES_MAX_COUNT || ready.size > room) {
          left.push({ name: file.importedFrom, reason: "limit", size: file.size });
          continue;
        }
        await placeStagedFileIn(lane, userId, printId, ready, file.mime, {
          role: "SUPPORTING",
          folder: file.folder,
          importedFrom: file.importedFrom,
        });
        saved.add(file);
        places.add(file.importedFrom);
        room -= ready.size;
        count++;
      }
    });
    return [...kept.skipped, ...left, ...notSaved()];
  } catch (err) {
    log.warn("couldn't keep a profile's other files", { print: printId, err });
    return [...kept.skipped, ...left, ...notSaved()];
  } finally {
    await Promise.all([...staged.values()].map((ready) => ready.dispose()));
    await disposeSiteFiles(kept.files);
  }

  /** Those neither saved nor judged by the limit: left out as not come. The profile is in, and stays. */
  function notSaved(): SkippedFile[] {
    const judged = new Set(left.map((file) => file.name));
    return kept.files
      .filter((file) => !saved.has(file) && !judged.has(file.importedFrom))
      .map((file) => ({ name: file.importedFrom, reason: "fetch" as const, size: file.size }));
  }
}

export type ImportResult = {
  print: Print;
  plates: Plate[];
  author: Author | null;
  previewImages: PreviewImage[];
  alreadyImported: boolean;
  /** Set when an existing MakerWorld or Snapmaker print gained another profile's file. */
  profileAdded?: boolean;
  /** A site's other files the import left out, and why. */
  skippedFiles?: SkippedFile[];
};

/** Returns the existing print with `alreadyImported: true` instead of re-downloading a model
 * this user already imported. Every import path comes through here, so each new model is recorded
 * as one activity, whether it came alone or in a job. `keepGrabImports`: the caller clears what
 * waits for Grab itself, once it's done with it. `jobId`: the job it runs in, whose list its left-out files join. */
export async function importPrintFromUrl(
  userId: string,
  url: string,
  body: ImportRequestBody,
  { keepGrabImports = false, jobId }: { keepGrabImports?: boolean; jobId?: string } = {},
): Promise<ImportResult> {
  const result = await importNewOrExisting(userId, url, body);
  // A job lists what its models left out; losing that list never fails the import.
  if (jobId && result.skippedFiles?.length) {
    await noteSkippedFiles(jobId, result.print, result.skippedFiles).catch((err) =>
      log.warn("couldn't list the files an import left out", { job: jobId, err }),
    );
  }
  // However it came in, nothing need wait for Grab to bring it.
  const provider = result.print.sourceProvider;
  const backend = isProviderId(provider) ? PROVIDERS[provider] : undefined;
  const modelId = result.print.sourceExternalId;
  if (!keepGrabImports && backend && modelId) {
    await backend.grabQueue?.clear(userId, modelId).catch(() => undefined);
    const profileIds = result.plates.flatMap((plate) => plate.sourceInstanceId ?? []);
    await backend.grabFallback?.clear(userId, modelId, profileIds, result.print.id).catch(() => undefined);
  }
  if (!result.alreadyImported && !result.profileAdded && !importingQuietly()) {
    void recordActivity(userId, "import", result.print.id, result.print.name);
    // Only now: the pictures it may write from are attached, and its description's images stored locally.
    enqueueAiDescription(userId, result.print.id);
  }
  return result;
}

/** Refuses a link from a provider an admin turned off, unless it's a model the user already has (MakerWorld, Snapmaker,
 *  MakerOnline, Creality Cloud and NexPrint add a profile, so fetch). */
export async function assertCanImportUrl(userId: string, url: string): Promise<void> {
  const source = identifySourceModel(url);
  if (source && !PROFILE_PROVIDERS.has(source.provider) && (await findExistingImportedPrint(userId, source))) return;
  await assertUrlProviderEnabled(url);
}

async function importNewOrExisting(userId: string, url: string, body: ImportRequestBody): Promise<ImportResult> {
  const source = identifySourceModel(url);
  const existing = source ? await findExistingImportedPrint(userId, source) : null;
  // A model already in the library is still reported as such; anything that fetches from the provider is refused,
  // also for imports queued, or started by Grab, before it was turned off.
  if (existing && !PROFILE_PROVIDERS.has(source!.provider)) return { ...existing, alreadyImported: true };
  if (!existing && body.site_files_only) {
    throw new HttpError(
      409,
      "The model whose files were to come back is no longer in the library",
      "restore_model_gone",
    );
  }
  await assertUrlProviderEnabled(url);
  const sourced = source && isProviderId(source.provider) ? PROVIDERS[source.provider].sourcedImport : undefined;
  if (existing && sourced) return addSourcedProfile(existing, url, body, sourced);
  if (sourced) return importSourced(userId, source!, url, body, sourced);
  const custom = source && isProviderId(source.provider) ? PROVIDERS[source.provider].customImport : undefined;
  if (existing && custom) return custom.addToExisting(existing, body, IMPORT_KIT);
  if (custom) return importCustom(userId, source!, body, custom);
  // MakerWorld still imports here: its pages are what the link import below reads.
  if (existing) return addMakerworldProfileToPrint(existing, url, body);
  return importLinkedFile(userId, url, source, body);
}

/** A new print from a provider whose imports go their own way (CustomImport), lent a session for what it offers beside
 *  the model's files: kept up to the admin's limit once those are in, as importSourced keeps them. */
async function importCustom(
  userId: string,
  source: { provider: string; externalId: string },
  body: ImportRequestBody,
  custom: CustomImport,
): Promise<ImportResult> {
  const siteFiles = new SiteFilesSession(await siteFilesLimitOf(body));
  try {
    return await custom.importModel(userId, source, body, {
      ...IMPORT_KIT,
      ...kitWith(siteFiles),
      async createPrint(owner, model, request, resolved, downloaded, details) {
        let kept: { files: KeptSiteFile[]; skipped: SkippedFile[] } = { files: [], skipped: [] };
        // A site file that doesn't come is left out, and never fails the import.
        try {
          kept = await siteFiles.collect({ taken: downloaded, gallery: resolved.galleryImages });
        } catch (err) {
          log.warn("couldn't keep a site's other files", { provider: model.provider, model: model.externalId, err });
        }
        const nameHint = `${model.provider}-${model.externalId}`;
        const result = await createSourcedPrint(
          owner,
          model,
          request,
          resolved,
          downloaded,
          nameHint,
          details,
          kept.files,
        );
        return kept.skipped.length && !result.alreadyImported ? { ...result, skippedFiles: kept.skipped } : result;
      },
    });
  } finally {
    await siteFiles.dispose();
  }
}

/** A link to a page or a file, imported as what it downloads to: a MakerWorld model page (its 3MF, or a zip of its
 *  model files), or any other site's file. */
async function importLinkedFile(
  userId: string,
  url: string,
  source: { provider: string; externalId: string } | null,
  body: ImportRequestBody,
): Promise<ImportResult> {
  const limit = await siteFilesLimitOf(body);
  const { tempPath, filename, mime, meta } = await downloadImportToTemp(url, {
    ...body,
    makerworldSiteFiles: limit > 0,
  });
  let siteFiles: SiteFilesSession | null = null;
  let plates: NewPlateInput[] = [];
  let sources: NewPlateInput[] = [];
  let beside: NewModelFile[] = [];
  let kept: { files: KeptSiteFile[]; skipped: SkippedFile[] } = { files: [], skipped: [] };
  // One clean-up for everything from here: the download, what came out of it, and the site files kept.
  try {
    // A plain link to an archive is one's own files: one model of them (D4-F), never the archive as its plate.
    if (!source && isOpenedArchiveName(filename)) return await importOwnArchive(userId, tempPath, filename, body, meta);
    // What a raw-files zip holds beside the model's own files, kept up to the admin's limit.
    siteFiles = new SiteFilesSession(limit);
    ({ plates, sources } = await rawFilesZipContents(source, tempPath, filename, siteFiles));
    // A CAD file is a model with no plates, kept beside them (D4-Q, K3): one a zip with no mesh brought, or the file
    // the link downloads to; createPrint keeps a script so itself.
    beside = plates.filter((input) => kindOfStored(input.filename) === "cad").map(cadBeside);
    plates = plates.filter((input) => kindOfStored(input.filename) !== "cad");
    if (!plates.length && !beside.length && !sources.length && kindOfStored(filename) === "cad") {
      beside = [{ filename, mime, tempFilePath: tempPath }];
    }
    // Nothing in it to stand on: what came down is the model's file, as it came.
    if (!plates.length && !beside.length && !sources.length) {
      plates = [
        { filename, mime, tempFilePath: tempPath, sourceInstanceId: meta.makerworldProfile?.instanceId ?? null },
      ];
    }
    // A zip of raw files already gave up its scripts above; anything else has to fetch them separately. A print
    // profile's 3MF carries neither them nor the design's other files, which come with them where the import keeps
    // those (Q11).
    let rawFilesRead = false;
    if (!sources.length && meta.siteFilesZipUrl) {
      const design = await designZipFiles(meta.siteFilesZipUrl, siteFiles);
      sources = design.sources;
      beside = [...beside, ...design.beside];
      rawFilesRead = design.read;
    } else if (!sources.length) {
      sources = await fetchParametricSources(meta.parametricSource);
    }
    // What the design lists, where its raw files weren't read for it, offered with no link: each is left out, and says
    // why (the switch or the limit Off, or the site didn't give them).
    if (!rawFilesRead && meta.siteFilesListed?.length) {
      siteFiles.offer(meta.siteFilesListed.map((file) => ({ ...file, url: NO_LINK })));
    }
    try {
      kept = await siteFiles.collect({ taken: [...plates, ...sources, ...beside], gallery: meta.galleryImages });
    } catch (err) {
      log.warn("couldn't keep a site's other files", { provider: source?.provider, model: source?.externalId, err });
    }
    await siteFiles.dispose();
    const { printMeta, author } = await linkedModelMeta(userId, body, meta, source);
    let result: { print: Print; plates: Plate[] };
    try {
      result = await createPrint(userId, printMeta, path.parse(filename).name, [...plates, ...sources], {
        ...IMPORTED,
        files: [...beside, ...kept.files],
      });
    } catch (err) {
      // Race guard: a concurrent import of the same source model won.
      if (source && isUniqueConstraintError(err)) {
        const winner = await findExistingImportedPrint(userId, source);
        if (winner) return { ...winner, alreadyImported: true };
      }
      throw err;
    }
    await attachImportedPreviewImages(
      result.print.id,
      result.plates[0]?.id,
      meta.previewImageUrl,
      meta.galleryImages,
      body.makerworldPaceMs,
    );
    await applyProfileCovers(result.print.id, makerworldProfileDetails(meta.makerworldProfile).covers);
    await localizeDescriptionImages(result.print.id);
    const previewImages = await prisma.previewImage.findMany({
      where: { printId: result.print.id },
      orderBy: { position: "asc" },
    });
    const made = { ...result, author, previewImages, alreadyImported: false };
    return kept.skipped.length ? { ...made, skippedFiles: kept.skipped } : made;
  } finally {
    await siteFiles?.dispose();
    for (const file of [tempPath, ...[...plates, ...sources, ...beside].map((input) => input.tempFilePath)]) {
      if (file && fsSync.existsSync(file)) await fs.rm(file, { force: true }).catch(() => undefined);
    }
    await disposeSiteFiles(kept.files);
  }
}

type LinkMeta = Awaited<ReturnType<typeof downloadImportToTemp>>["meta"];

/** What a link's model is made with: the request's own choices over what its download said of it. */
async function linkedModelMeta(
  userId: string,
  body: ImportRequestBody,
  meta: LinkMeta,
  source: { provider: string; externalId: string } | null,
): Promise<{ printMeta: PrintMetaInput; author: Author | null }> {
  const author = await upsertAuthorFromImport(meta.author);
  const categoryId =
    body.category_id ?? (await resolveCategoryIdByCategory(userId, meta.categorySite, meta.siteCategoryIds));
  const printMeta: PrintMetaInput = {
    title: body.title ?? meta.title ?? null,
    notes: body.notes ?? meta.description ?? null,
    tags: body.tags && body.tags.length ? body.tags : meta.tags,
    categoryId,
    categorySource: body.category_id ? "MANUAL" : categoryId ? "RULE" : null,
    creator: meta.creator ?? null,
    authorId: author?.id ?? null,
    sourceProvider: source?.provider ?? null,
    sourceExternalId: source?.externalId ?? null,
    generatorScriptWithheld: meta.parametricSource?.withheld === true,
    licenseColumns: importedLicenseData(source?.provider, meta.license),
  };
  return { printMeta, author };
}

/** A plain link's archive, made one model of its files as an upload of them would be (intake/archive.ts), named after
 *  the archive. The caller removes the archive. */
async function importOwnArchive(
  userId: string,
  archivePath: string,
  filename: string,
  body: ImportRequestBody,
  meta: LinkMeta,
): Promise<ImportResult> {
  const files = await ownArchiveFiles(archivePath);
  try {
    const { printMeta, author } = await linkedModelMeta(userId, body, meta, null);
    const print = await createUploadedModel(userId, printMeta, files, {
      nameHint: withoutArchiveExtension(filename),
      record: false,
      // importPrintFromUrl checks the description itself once the pictures are in.
      ...IMPORTED,
    });
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    await attachImportedPreviewImages(print.id, plates[0]?.id, meta.previewImageUrl, meta.galleryImages);
    await localizeDescriptionImages(print.id);
    const previewImages = await prisma.previewImage.findMany({
      where: { printId: print.id },
      orderBy: { position: "asc" },
    });
    return { print, plates, author, previewImages, alreadyImported: false };
  } finally {
    await Promise.all(files.map((file) => fs.rm(file.path, { force: true }).catch(() => undefined)));
  }
}

/**
 * A MakerWorld design's raw files, fetched for one of its print profiles, whose 3MF carries neither the scripts the
 * design is generated from nor its other files (Q11). Read as a raw-files import reads them (rawFilesZipContents), so a
 * restore finds each file where the import kept it: its scripts, and the CAD files a zip with no mesh stands on, are
 * the model's; the rest is offered to `session`, a zip of documents alone's too (PROFILE_RAW_FILES); its plates and
 * sliced files are left out, as the profile is the model's print. Best-effort, as fetchParametricSources is: a zip that
 * doesn't come or can't be read leaves the model without them, and `read` false, so the design's list says which.
 */
/** A signer for files listed but never asked for: it gives no link, so none comes. */
const NO_LINK: LinkSigner = async () => new Map();

/** How a design's raw files beside one of its print profiles are read (designZipFiles). */
const PROFILE_RAW_FILES: SiteZipPlacing = {
  noMesh: true,
  offers: (name) => kindOfStored(name) !== "sliced",
  offerAlone: true,
};

async function designZipFiles(
  url: string,
  session: SiteFilesSession,
): Promise<{ sources: NewPlateInput[]; beside: NewModelFile[]; read: boolean }> {
  const result = await downloadPlainFileToTemp(url, "files.zip");
  if (!result || "rateLimited" in result || !result.input.tempFilePath) return { sources: [], beside: [], read: false };
  const zipPath = result.input.tempFilePath;
  let held = false;
  try {
    const opened = await siteZipFiles(zipPath, session, PROFILE_RAW_FILES);
    held = opened.held;
    const sources = opened.files.filter((input) => isGeneratorScript(input.filename));
    const cad = opened.files.filter((input) => kindOfStored(input.filename) === "cad");
    const plates = opened.files.filter((input) => !sources.includes(input) && !cad.includes(input));
    await Promise.all(plates.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
    // A zip that gave up nothing counts as unread, so the design's list says what didn't come.
    return { sources, beside: cad.map(cadBeside), read: held || opened.files.length > 0 };
  } catch (err) {
    log.warn("couldn't read a MakerWorld design's raw files", { err });
    return { sources: [], beside: [], read: false };
  } finally {
    if (!held) await fs.rm(zipPath, { force: true }).catch(() => undefined);
  }
}

/** A zip of a model's raw files, from a provider whose links download them so (MakerWorld's, for a model with no print
 *  profiles), opened by the import's zip path (siteZipFiles): its model files, one plate each, and the scripts it can be
 *  generated from again, which become SUPPORTING files; with `session`, a zip with no mesh brings its CAD and sliced
 *  files in `plates` too, and its other files are offered there. Empty for anything else, or a zip with nothing in it
 *  to stand on, which is kept as it came. */
async function rawFilesZipContents(
  source: { provider: string } | null,
  tempPath: string,
  filename: string,
  session?: SiteFilesSession,
  placing: SiteZipPlacing = { noMesh: true },
): Promise<{ plates: NewPlateInput[]; sources: NewPlateInput[] }> {
  const zipOfFiles = source && isProviderId(source.provider) && manifestOf(source.provider).capabilities.rawFilesZip;
  if (!zipOfFiles || !isOpenedArchiveName(filename)) return { plates: [], sources: [] };
  const { files: opened, held } = await siteZipFiles(tempPath, session, placing);
  // A repair's CAD files are let go: placed already, they come back through a restore of the model's site files.
  const cad = session ? [] : opened.filter((input) => kindOfStored(input.filename) === "cad");
  await Promise.all(cad.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
  const files = opened.filter((input) => !cad.includes(input));
  const plates = files.filter((input) => !isGeneratorScript(input.filename));
  const sources = files.filter((input) => isGeneratorScript(input.filename));
  // Only once it has given up something the model stands on. Without a session (a repair), scripts alone aren't: the
  // zip itself stands in as the model's file there, and removing it would leave that pointing at nothing.
  if (!held && (plates.length || (session && sources.length))) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
  return { plates, sources };
}

/** A model's files, downloaded without a print to put them on: what a repair needs when the row is already there
 *  and only its files are gone (services/modelRepairService.ts). The pictures come with them, since a model whose
 *  files went usually lost its pictures to the same accident. The caller removes the temp files. */
export type DownloadedModelFiles = {
  inputs: NewPlateInput[];
  coverImageUrl: string | null;
  galleryImages: { url: string; filename: string }[];
  /** Named apart by profile where the provider's files come alike, as a new print's would be. */
  profiles: ProfileDetails;
};

/** For a provider on the shared pipeline: its sign-in, the model, then its own pick of files. */
export async function downloadSourcedModelFiles(
  userId: string,
  externalId: string,
  impl: SourcedImport,
): Promise<DownloadedModelFiles> {
  const auth = await impl.requireAuth(userId, externalId);
  let resolved: ResolvedModel | null;
  try {
    resolved = await impl.resolveModel(externalId, auth);
  } catch (err) {
    throw await impl.mapError(userId, err, auth);
  }
  if (!resolved) throw new HttpError(404, impl.missingMessage);
  let downloaded: NewPlateInput[];
  try {
    downloaded = await impl.downloadModel({ userId, externalId }, resolved, auth, null, IMPORT_KIT);
  } catch (err) {
    throw await impl.mapError(userId, err, auth);
  }
  // Placed as the import placed them, over every file that came, CAD files included: one gone from beside the plates
  // mustn't move them up a folder.
  downloaded = withoutSharedTop(downloaded);
  // A CAD file is never a plate: one a design with no mesh brought comes back with a restore of the model's site files
  // (siteFilesRestore.ts), as one from a site's zip does.
  const cad = downloaded.filter((input) => kindOfStored(input.filename) === "cad");
  await Promise.all(cad.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
  downloaded = downloaded.filter((input) => !cad.includes(input));
  if (!downloaded.length) throw new HttpError(400, impl.noFilesMessage);
  const profiles = profileDetailsOf(resolved.profiles ?? [], { names: impl.profiles?.namedAlike ?? true });
  return {
    inputs: nameInputsApart(downloaded, profiles.titles),
    coverImageUrl: resolved.meta.previewImageUrl ?? null,
    galleryImages: resolved.galleryImages,
    profiles,
  };
}

/** For the link import (MakerWorld, and any other page or file link): whatever the link downloads to, unpacked the
 *  same way a new import would unpack it. */
export async function downloadLinkedModelFiles(
  url: string,
  body: ImportRequestBody,
  { plateless = false }: { plateless?: boolean } = {},
): Promise<DownloadedModelFiles> {
  const source = identifySourceModel(url);
  const { tempPath, filename, mime, meta } = await downloadImportToTemp(url, body);
  let plates: NewPlateInput[] = [];
  let sources: NewPlateInput[] = [];
  try {
    ({ plates, sources } = await rawFilesZipContents(source, tempPath, filename));
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
  // A model with no plates (`plateless`) stands on its scripts: a zip that gives them back repairs it, and is never made
  // a plate it didn't have. A model whose plate is the zip itself, from before raw zips were opened so, gets it back.
  if (!plates.length && !(plateless && isOpenedArchiveName(filename))) {
    plates = [{ filename, mime, tempFilePath: tempPath, sourceInstanceId: meta.makerworldProfile?.instanceId ?? null }];
  } else if (!plates.length) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
  if (!sources.length) sources = await fetchParametricSources(meta.parametricSource);
  const profiles = makerworldProfileDetails(meta.makerworldProfile);
  return {
    inputs: nameInputsApart([...plates, ...sources], profiles.titles),
    coverImageUrl: meta.previewImageUrl ?? null,
    galleryImages: meta.galleryImages,
    profiles,
  };
}

/**
 * A model's site files fetched again, for a restore of the ones that are gone (services/siteFilesRestore.ts): only
 * those `wanted` names by where each was on the site (PrintFile.importedFrom), up to `limitBytes` -- but for the `own`
 * ones, the CAD files a design with no mesh brought, which come back whatever the limit, however the site gives them
 * now. A provider that lists them (SourcedImport.listSiteFiles) is asked for those files alone; for one whose zip held
 * them the zip is downloaded again, which a site may count against the day's downloads, and the model files it brings
 * are let go, but for the wanted CAD files: a zip with no mesh brings those as model files. Each wanted file that isn't
 * kept is in `skipped`, "fetch" when the site no longer has it, and `blocked` says the site turned a request away for
 * coming too often, or challenged it, and `refused` what its signer threw otherwise, or the site said to one of the
 * model's profiles asked for after the first. The caller removes the kept files' temp files.
 */
export async function fetchSiteFilesAgain(
  userId: string,
  model: { provider: ProviderId; externalId: string; url: string },
  wanted: ReadonlySet<string>,
  limitBytes: number,
  own: ReadonlySet<string> = new Set(),
  profiles: readonly string[] = [],
): Promise<{ files: KeptSiteFile[]; skipped: SkippedFile[]; blocked: boolean; refused?: unknown }> {
  const session = new SiteFilesSession(limitBytes, {
    only: wanted,
    own,
    catalogue: SITE_FILES_CATALOGUE.has(model.provider),
  });
  const impl = PROVIDERS[model.provider].sourcedImport;
  let downloaded: NewPlateInput[] = [];
  let tempPath: string | null = null;
  const files: KeptSiteFile[] = [];
  const outside: SkippedFile[] = [];
  // What the site said to a profile asked for after the first, which stopped the asking.
  let profileRefused: unknown;
  try {
    if (impl) {
      const auth = await impl.requireAuth(userId, model.externalId);
      let resolved: ResolvedModel | null;
      try {
        resolved = await impl.resolveModel(model.externalId, auth);
      } catch (err) {
        throw await impl.mapError(userId, err, auth);
      }
      if (!resolved) throw new HttpError(404, impl.missingMessage);
      let listed: readonly OfferedFile[] | null = null;
      if (impl.listSiteFiles) {
        try {
          listed = await impl.listSiteFiles(resolved, IMPORT_KIT, auth, { userId, externalId: model.externalId });
        } catch (err) {
          throw await impl.mapError(userId, err, auth);
        }
      }
      if (listed) {
        session.offer(listed);
      } else {
        const kit = kitWith(session);
        const target = { userId, externalId: model.externalId };
        try {
          // What it offers outside a zip (MyMiniFactory's library files) as well; the model's first profile, which
          // brings its own.
          downloaded = await impl.downloadModel(target, resolved, auth, profiles[0] ?? null, kit);
        } catch (err) {
          throw await impl.mapError(userId, err, auth);
        }
        // Each other profile the model has, where its profiles bring files, until every file asked for is on offer.
        // One that won't come ends the asking: what the others brought is restored, the rest left missing, and what
        // the site said stops a run of many models as a refusal of one of its files does. One it no longer lists is
        // passed over, as a later one may still hold what's asked.
        const profileFiles = SITE_FILES_FROM_PROFILES.has(model.provider) ? impl.profiles : undefined;
        for (const profileId of profileFiles ? profiles.slice(1) : []) {
          if (session.offersAll || !profileFiles) break;
          try {
            const more = await profileFiles.download(target, resolved, profileId, auth, kit);
            if (more) downloaded.push(more);
          } catch (err) {
            log.warn("couldn't download a profile again for its files", { provider: model.provider, err });
            profileRefused = await impl.mapError(userId, err, auth).catch(() => err);
            break;
          }
        }
      }
      // As the import placed them, so a CAD file is found where it was.
      downloaded = withoutSharedTop(downloaded);
    } else {
      // A MakerWorld design's raw files, which a model imported by a print profile kept its other files from too.
      const got = await downloadImportToTemp(
        model.url,
        await withLinkAuth<ImportRequestBody>(userId, { url: model.url, makerworldRawFiles: true }),
      );
      tempPath = got.tempPath;
      // Read as either import read them: a profile's offered a zip of documents alone too, and only what was kept is
      // asked for, so its sliced files, which it left out, and a raw-files import's zip itself never are.
      const zip = await rawFilesZipContents(identifySourceModel(model.url), got.tempPath, got.filename, session, {
        noMesh: true,
        offerAlone: true,
      });
      // Its scripts as well, which came out of it too, so the clean-up below takes them.
      downloaded = [...zip.plates, ...zip.sources];
    }
    const cads = downloaded.filter((input) => kindOfStored(input.filename) === "cad" && input.tempFilePath);
    const places = cads.map((input) => cadBeside(input).importedFrom!);
    // Each at the place it was kept, though the zip's own files may share more or fewer top folders now; two entries
    // at one place (names alike but for their spaces) can't be told apart, so neither is taken for the row's.
    const twice = new Set(places.filter((place, index) => places.indexOf(place) !== index));
    const asked = placesAsked(
      wanted,
      places.filter((place) => !twice.has(place)),
    );
    for (const input of cads) {
      const beside = cadBeside(input);
      const at = asked.get(beside.importedFrom!);
      if (at === undefined || files.some((file) => file.importedFrom === at)) continue;
      const { size } = await fs.stat(input.tempFilePath!);
      // One that isn't the model's own is a site file like the rest, so it takes its share of the limit.
      if (!own.has(at) && !session.reserve(size)) {
        outside.push({ name: at, reason: "limit", size });
        continue;
      }
      files.push({ ...beside, importedFrom: at, size });
    }
    const kept = await session.collect();
    files.push(...kept.files);
    const got = new Set(files.map((file) => file.importedFrom));
    // A second file by the name of one that came back was left out by the import too; it isn't one the restore lost.
    const skipped = [...outside, ...kept.skipped].filter(
      (file) => !(file.reason === "same-name" && got.has(file.name)),
    );
    const said = new Set(skipped.map((file) => file.name));
    const gone = [...wanted].filter((name) => !got.has(name) && !said.has(name));
    return {
      files,
      skipped: [...skipped, ...gone.map((name) => ({ name, reason: "fetch" as const }))],
      blocked: kept.blocked,
      refused: kept.refused ?? profileRefused,
    };
  } catch (err) {
    await disposeSiteFiles(files);
    throw err;
  } finally {
    await session.dispose();
    const keptPaths = new Set(files.map((file) => file.tempFilePath));
    for (const file of [tempPath, ...downloaded.map((input) => input.tempFilePath)]) {
      if (file && !keptPaths.has(file)) await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }
}

const log = createLogger("import-files");

/** One model's replacement at a time, with the look that says it needs one inside it: a repair's download takes
 *  minutes, in which a Grab import of the same model, or an upload, can put the files back. */

/** Puts downloaded files on a model whose own are gone, in place of them, and brings its pictures back when they
 *  went too: the repair of a model that is already in the library (services/modelRepairService.ts). Everything
 *  else about the model stays as the owner left it. Removes the temp files either way.
 *
 *  Null when the model turned out to have its files after all, so nothing was touched: whoever asked for the
 *  replacement read the library before the download, and by now someone else has put them back. */
/**
 * A repaired model's gallery, missing some of its pictures (one that survived the accident is the one the owner has
 * been looking at, so the caller leaves it be): taken from the source afresh instead of left half there -- but what the
 * model has goes only once a picture is in to replace it: some of them may be the owner's own photographs, and a source
 * whose pictures can't be fetched would otherwise leave the gallery empty with nothing to bring it back. The new ones
 * land beside the old, which is why they take their places only here, renumbered as they go. The files are in place by
 * now, so a picture that won't come is no reason to call the repair a failure and leave the model out of the next one.
 */
async function bringGalleryBack(
  printId: string,
  firstPlateId: string | undefined,
  coverImageUrl: string | null,
  galleryImages: { url: string; filename: string }[],
): Promise<void> {
  const had = await prisma.previewImage.findMany({ where: { printId }, select: { id: true } });
  const stored = await attachImportedPreviewImages(printId, firstPlateId, coverImageUrl, galleryImages).catch(
    (error: unknown) => {
      log.warn("couldn't bring a repaired model's gallery back", { print: printId, error });
      return 0;
    },
  );
  if (stored > 0) {
    for (const image of had) await removePreviewImage(printId, image.id).catch(() => undefined);
  }
}

export async function replaceModelFiles(
  userId: string,
  printId: string,
  files: DownloadedModelFiles,
): Promise<{ print: Print; plates: Plate[]; previewImages: PreviewImage[] } | null> {
  const { inputs, coverImageUrl, galleryImages, profiles } = files;
  try {
    // One turn for the look and the swap: a second repair of the model queues behind it, and finds the files back.
    // The pictures are fetched after it, outside any turn, and each saved in a short one.
    const swapped = await withModel(printId, "repair", async (lane) => {
      if (!(await modelStillBroken(lane, userId, printId))) return null;
      return replaceModelPlates(lane, userId, printId, inputs);
    }).finally(() => {
      // Its files may be back, a step after the swap failing too, which the next look at the library's missing files
      // should see: a scan forgotten for nothing is only read again.
      forgetMissingFilesScan(userId);
    });
    if (!swapped) return null;
    const { plates, galleryWhole } = swapped;
    if (!galleryWhole) await bringGalleryBack(printId, plates[0]?.id, coverImageUrl, galleryImages);
    await applyProfileCovers(printId, profiles.covers);
    const [print, previewImages] = await Promise.all([
      prisma.print.findUniqueOrThrow({ where: { id: printId } }),
      prisma.previewImage.findMany({ where: { printId }, orderBy: { position: "asc" } }),
    ]);
    return { print, plates, previewImages };
  } finally {
    for (const input of inputs) {
      if (input.tempFilePath && fsSync.existsSync(input.tempFilePath)) {
        await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
      }
    }
  }
}
