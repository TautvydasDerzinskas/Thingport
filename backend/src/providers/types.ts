// What a provider module gives the import pipeline (services/importService.ts importSourced and addSourcedProfile),
// which does the rest the same way for every provider: refusing a turned-off one, deduplicating, the print, its
// author, category and gallery, and the temp files.

import type { CollectionSync } from "@prisma/client";
import type { z } from "zod";
import type { ImportedPageMetadata } from "../services/importResolvers";
import type {
  ExistingImportedPrint,
  ImportRequestBody,
  ImportResult,
  PlainDownloadResult,
  ProfileDetails,
} from "../services/importService";
import type { NewPlateInput } from "../services/printCreation";
import type { OfferedFile } from "../import/siteFiles";
import type { TrendingSetup } from "../services/providerTrendingService";
import type { ProviderCollectionCard } from "../services/providerCollectionCard";
import type { TrendingModel } from "../services/trendingModel";
import type { HttpError } from "../utils/fileUtils";
import type { ProviderId, RegionId } from "./index.generated";
import type { SyncProblem } from "./syncProblem";

/** A model as its provider describes it. */
export type ResolvedModel = {
  meta: Partial<ImportedPageMetadata>;
  galleryImages: { url: string; filename: string }[];
  /** Its print profiles, for naming their files apart and showing their pictures; none for a provider without. */
  profiles?: { id: string; title: string; coverUrl?: string | null }[];
};

/** A file a site lists among a model's own, by a link signed for it: its name, and the folder and size the site gives. */
export type ListedSiteFile = { name: string; url: string; folder?: string | null; size?: number | null };

/** What the pipeline lends a provider to fetch files with. */
export type ImportKit = {
  /** A signed file link on one of the provider's own hosts, downloaded; a zip unpacked into its model files. Null
   *  when it didn't download; a block is thrown as a 429 with `blockedMessage`. `others`: the rest of a zip's files are
   *  offered as the site's other files (offerFiles), and a zip with no mesh in it brings its CAD and sliced files as
   *  the model's own (SITE_FILES_COVERAGE says which providers ask); `folder` and `names` place those offered files
   *  as the provider places the files it gets back: in a folder, under the names it gives the zip's. `profile`: it's
   *  a print profile's file, which gives back its one plate, a G-code one too, and the scripts beside it; with
   *  `others`, the rest of its zip is offered. */
  downloadSignedFile(
    file: { url: string; name: string },
    isFileHost: (hostname: string) => boolean,
    blockedMessage: string,
    options?: { others?: boolean; folder?: string | null; names?: (names: string[]) => string[]; profile?: boolean },
  ): Promise<NewPlateInput[] | null>;
  /**
   * A model's own files as its site lists them, each by a link signed for it on one of the site's hosts (`isFileHost`;
   * one on another host is passed over), with the folder and size the site gives: its design, model files, scripts
   * and zips of them, first, each zip's other files offered; with no mesh or laser file of it, its CAD and sliced files
   * as they are, which the model stands on (K3); the rest offered as the site's other files. One of the design or of
   * what it stands on that doesn't come fails the import: a 502 with `failed`, or a 429 with `blocked` for a block.
   */
  downloadListedFiles(
    files: readonly ListedSiteFile[],
    isFileHost: (hostname: string) => boolean,
    messages: { blocked: string; failed: string },
  ): Promise<NewPlateInput[]>;
  /** A zip the provider downloaded itself (QIDI Maker's, once mended), opened as downloadSignedFile opens one, with the
   *  same options; the kit takes the zip, removing it once it's done with it. */
  openZip(
    zipPath: string,
    options?: { others?: boolean; folder?: string | null; names?: (names: string[]) => string[] },
  ): Promise<NewPlateInput[]>;
  /** A plain file link, downloaded as it is; a block is retried once, then reported. Null when it didn't download. */
  downloadFile(url: string, name: string): Promise<PlainDownloadResult>;
  /** Whether a file is one a plate takes (a zip is unpacked instead). */
  isModelFile(name: string): boolean;
  /**
   * Whether a file is worth downloading at all: one a plate takes, or the script the model was generated
   * from, which comes along as a SUPPORTING file so the model can be generated again.
   *
   * Separate from `isModelFile`, which answers the narrower question of what may become a plate -- a script
   * holds no geometry, so it must never be one.
   */
  isImportableFile(name: string): boolean;
  /** Whether a file is a mesh or laser file, which a design with none of lets its other files stand (K3): a sliced 3MF,
   *  though a plate, isn't one. */
  isMeshFile(name: string): boolean;
  /** Whether a file is the model's own when the design has no mesh or laser file (K3): a script, a CAD file, which
   *  the model stands on, or a sliced file, which becomes a plate. */
  isOwnWithoutMesh(name: string): boolean;
  /**
   * The site's other files, listed beside the model's (instructions, pictures that aren't in its gallery, archives
   * that don't hold the design): the import keeps what the site policy and the admin's limit allow, as optional
   * downloads that never fail it. Offered only: a provider never fetches them or counts their bytes itself.
   */
  offerFiles(files: readonly OfferedFile[]): void;
};

/** Whose import it is, and of which model, by the id it's kept under. */
export type ImportTarget = { userId: string; externalId: string };

/** A provider whose model files the server downloads, as the user it holds credentials for. */
export type SourcedImport<Auth = unknown, Model extends ResolvedModel = ResolvedModel> = {
  /** The user's credentials for the model `externalId` names (a region's are that site's), or the HttpError (400 with
   *  the manifest's session code) that says to connect. */
  requireAuth(userId: string, externalId: string): Promise<Auth>;
  /** `body`, a new import's request, for what its client read of the model on the site's own page. */
  resolveModel(externalId: string, auth: Auth, body?: ImportRequestBody): Promise<Model | null>;
  /** The id a model is kept under, where it isn't the one its link has (Creality Cloud's alias, for a link by id). */
  canonicalId?(model: Model): string;
  /** The provider's errors as the HttpErrors an import reports, remembering a rejected sign-in (`auth`, the one the
   *  failed call used); others as they are. */
  mapError(userId: string, err: unknown, auth?: Auth): Promise<unknown>;
  /** The 404 for a model it doesn't know, or doesn't show. */
  missingMessage: string;
  /** The 400 for a model with nothing to import. */
  noFilesMessage: string;
  /** What a print is named when the model has no title; `<provider>-<id>` when left out. */
  nameHint?(externalId: string): string;
  /** The files of a new print: the profile `requestedProfileId` names, or its own pick. Empty when there are none;
   *  removes what it downloaded when it throws. */
  downloadModel(
    target: ImportTarget,
    model: Model,
    auth: Auth,
    requestedProfileId: string | null,
    kit: ImportKit,
  ): Promise<NewPlateInput[]>;
  /** The files the model lists that aren't model files or scripts, read from `model` alone, without fetching anything:
   *  what a restore of its missing supporting files asks for again (services/siteFilesRestore.ts), which keeps only
   *  those it wants, and a CAD file a design with no mesh brought among them. For a provider that lists them one by
   *  one; one whose zip holds them is restored by downloading the zip again, as is a model this returns null for (one
   *  that came as a zip from a site that lists most). `target`, whose restore it is. */
  listSiteFiles?(
    model: Model,
    kit: Pick<ImportKit, "isImportableFile" | "isMeshFile" | "isOwnWithoutMesh">,
    auth: Auth,
    target: ImportTarget,
  ): readonly OfferedFile[] | null | Promise<readonly OfferedFile[] | null>;
  /** For a provider with print profiles. */
  profiles?: {
    /** One profile's file, tagged with it, for an existing print; null when the model has no such profile. `model`
     *  is null when `downloadsWithoutModel`. */
    download(
      target: ImportTarget,
      model: Model | null,
      profileId: string,
      auth: Auth,
      kit: ImportKit,
    ): Promise<NewPlateInput | null>;
    /** Whether a profile downloads without the model's details, which then only name and picture it: a re-import
     *  still brings the profile when they can't be read. */
    downloadsWithoutModel?: boolean;
    /** The 404 for a profile the model hasn't got. */
    missingMessage: string;
    /** Whether its profile files come named alike, so they're named after their profiles. */
    namedAlike: boolean;
    /** The profiles a scope picks from the model a link is of, as links that each name one, for the batch that
     *  imports them onto one print. None for a model without any: a queued link of it then imports as a plain one,
     *  and a job for its profiles fails. */
    listUrls(url: string, scope: "designer" | "all"): Promise<{ title: string | null; urls: string[] }>;
  };
};

/** What the pipeline lends a provider that imports its own way, past its downloads. */
export type PipelineKit = ImportKit & {
  /** A new print of the downloaded files; removes them either way. */
  createPrint(
    userId: string,
    source: { provider: string; externalId: string },
    body: ImportRequestBody,
    resolved: ResolvedModel,
    downloaded: NewPlateInput[],
    details: ProfileDetails,
  ): Promise<ImportResult>;
  /** Each profile's file, tagged with it, onto an existing print, told apart by name and picture; removes them
   *  either way. Already imported when none was new. */
  addProfiles(existing: ExistingImportedPrint, inputs: NewPlateInput[], details: ProfileDetails): Promise<ImportResult>;
  profileDetails(
    profiles: { id: string; title: string; coverUrl?: string | null }[],
    options?: { names?: boolean },
  ): ProfileDetails;
  /** Whether this model's files are gone -- every one of them (services/missingFilesService.ts). A provider whose
   *  files only Thingport Grab can fetch asks before it decides what to fetch: a re-import of such a model is a
   *  repair of its files rather than an addition to them. */
  filesMissing(existing: ExistingImportedPrint): Promise<boolean>;
  /** The downloaded files in place of the model's missing ones, and its pictures again where they went too.
   *  Everything else about the model stays as its owner left it. Removes the files either way. */
  replaceFiles(
    existing: ExistingImportedPrint,
    inputs: NewPlateInput[],
    resolved: ResolvedModel | null,
    details: ProfileDetails,
  ): Promise<ImportResult>;
  /** The model's kept site files that are gone (PrintFile.importedFrom) put back into their entries from `offered`, as
   *  a restore of them does (services/siteFilesRestore.ts), for a provider whose links come with the request (Grab's
   *  for MakerOnline). One not offered, or that doesn't fit what's left of the limit, stays missing. Never throws. */
  restoreSiteFiles(existing: ExistingImportedPrint, offered: readonly OfferedFile[]): Promise<void>;
};

/** The escape hatch for a provider whose imports don't go the shared way (MakerOnline's files come from Grab). */
export type CustomImport = {
  importModel(
    userId: string,
    source: { provider: string; externalId: string },
    body: ImportRequestBody,
    kit: PipelineKit,
  ): Promise<ImportResult>;
  /** A re-import of a model already in the library. */
  addToExisting(existing: ExistingImportedPrint, body: ImportRequestBody, kit: PipelineKit): Promise<ImportResult>;
};

/** One model of a list, to pick from. */
export type ListEntry = {
  externalId: string;
  title: string;
  cover: string | null;
  /** Why the user can't import it, as a reason of the provider's own, whose words are the app's and Grab's to say;
   *  left out when they can, or when that can't be told. */
  blocked?: string;
};

/** A list as its provider reads it for the import dialog: up to the first few hundred of its models. */
export type ProviderList = { title: string | null; total: number; truncated: boolean; entries: ListEntry[] };

/** A list import: the models picked from it, and what to file them with. */
export type ListImportBody = ImportRequestBody & {
  model_ids: string[];
  /** The list's name as Thingport Grab read it, where the server can't (a private Printables collection). */
  collection_title?: string | null;
};

/** The picked models of a list, imported one by one into a collection named after it. */
export type ListBatch = {
  /** Throws the error that fails the job before any import, when the provider can't import yet. */
  ready?(): Promise<void>;
  /** The collection's name, asked for once the imports are done. */
  title(): Promise<string>;
  /** How the notification names the list: the title in quotes when left out. */
  label?(title: string): string;
};

/** How a list import goes: as a batch job, a job of the provider's own (MakerWorld), or waiting for Grab to import
 *  each model on the provider's own pages (MakerOnline), filed into a collection called `title`. */
export type ListImportStart =
  { batch: ListBatch } | { run(jobId: string): Promise<void> } | { waitForGrab: { title: string } };

/** A provider whose collections, likes or bookmarks import. The route has checked the link is one of its lists. */
export type ProviderLists = {
  /** The list a link is of, as the user; a 400 when it has no models. */
  read(userId: string, url: string, body: ImportRequestBody): Promise<ProviderList>;
  /** What the picked models' ids must look like; any non-empty list of strings when left out. */
  modelIds?: z.ZodType<string[], z.ZodTypeDef, unknown>;
  start(userId: string, url: string, body: ListImportBody): Promise<ListImportStart>;
  /** Whether a list import waits for Grab rather than run as a job, so it doesn't wait for a running one. */
  waitsForGrab?: boolean;
  /** The notification's words for models a rate limit or a rejected sign-in stopped, after their count; the latter
   *  `failed because` the provider's authStopText when left out. */
  rateLimitText?: string;
  authText?: string;
  /** Its words for models that couldn't be found, after their count. */
  unavailableText?: string;
};

/** A list a sync can follow, by its link. `likesOf` is set for a user's likes (on Thingiverse or Cults3D, or the
 *  user's own on Printables), which a sync follows like a collection. */
export type SyncSource = { provider: ProviderId; externalId: string; url: string; likesOf?: string };

/** A synced collection, likes or bookmarks, as a check of it reads them. */
export type SyncedList = Pick<CollectionSync, "userId" | "externalId" | "sourceUrl">;

/** How the provider's synced lists are checked (services/collectionSyncRunner.ts). */
export type ProviderSync = {
  /** The list's model ids, or null when the provider says it no longer exists. Throws when there's no clear answer,
   *  so an outage never unsyncs anything; a SyncHeldError holds this sync alone. */
  fetchListing(sync: SyncedList): Promise<string[] | null>;
  /** Why the provider can't be reached for this sync now, or null when it can. Checked before any call, so a sync
   *  with nothing to sign in with waits instead of failing every round. */
  connectionProblem?(sync: SyncedList): Promise<SyncProblem | null>;
  /** Whether only this list of its lists needs the sign-in, so only it waits for one (likes, where its collections
   *  read without). */
  signInOnly?(externalId: string): boolean;
  /** The provider turning the sign-in down mid-check: remembered, and its syncs held, or only this one's with
   *  `onlyThis`. */
  rejected?: { is(err: unknown): boolean; mark(userId: string): Promise<void>; problem: SyncProblem; onlyThis?: true };
  /** Every problem it holds a sync for, so "Sync now" on a held one says it again. */
  problems: readonly SyncProblem[];
  /** The 400 for a list the user can't sync: someone else's that only its owner sees, or one read with a sign-in
   *  they haven't given. */
  assertCanSync?(userId: string, source: SyncSource): Promise<void>;
  /** Whether the list's models wait for Thingport Grab to read them (a private Printables collection, until the
   *  user's next visit there). */
  waitingForGrab?(userId: string, externalId: string): Promise<boolean>;
  /** The name of the collection a list is synced into, where the list's own says nothing (the user's likes or
   *  bookmarks); null for one named by its title. Someone's likes are named after them without it. */
  listName?(source: SyncSource): string | null;
};

/** Who the user is on the provider, for the sync dialog's Browse tab. `connected`: the instance can reach it for
 *  them at all. `account`: who they are there, where they said so rather than its sign-in. */
export type ProviderAccount = { connected: boolean; account: string | null };

/** The sync dialog's Browse tab (services/providerCollectionsService.ts). Errors the user can act on are mapped to
 *  HTTP ones by `httpError`. */
export type ProviderBrowse = {
  account(userId: string): Promise<ProviderAccount>;
  /** Saves who the user is there, from a username, handle or profile link; null forgets it. */
  setAccount?(userId: string, value: string | null): Promise<void>;
  /** What says who the user is instead, for a provider without `setAccount`. */
  linkedThrough?: "sign-in" | "API key" | "cookie";
  /** The user's lists, to sync with. Throws the 409 that says what to connect or give first. */
  cards(userId: string): Promise<ProviderCollectionCard[]>;
  /** A pasted list link, as the same card; null when it can't be found. */
  card(userId: string, source: SyncSource): Promise<ProviderCollectionCard | null>;
  /** One of its errors the user can act on, as the HTTP error to answer with; undefined for any other. */
  httpError?(err: unknown): HttpError | undefined;
};

/** The list for the dashboard's trending panel (the manifest's capabilities.trending says which it is). */
export type ProviderTrending = {
  /** Up to `limit` models, or the setup it can't be read without (an admin's token or key, or the user's own); from
   *  the region `region` names, where it has lists of its own, else from its main site. */
  fetch(userId: string, limit: number, region: RegionId | null): Promise<TrendingModel[] | TrendingSetup>;
  /** Read with each user's own key, so one user's list isn't kept for the others. */
  perUser?: boolean;
  /** The setup the user still has to do, asked before a list kept from another user's read is shown them; null for
   *  none. For a provider whose list is kept for everyone, but read with what each user sets up. */
  setup?(userId: string): Promise<TrendingSetup | null>;
  /** Which of its sites' lists the user sees, for a provider with regions that have one of their own (the manifest's
   *  `regions[].trending`): null for the main site's. Each site's is kept apart. */
  region?(userId: string): Promise<RegionId | null>;
};

/** One of the user's own printers, as the printer catalogue has it, with its nozzle in mm where the site says. */
export type OwnedPrinter = { printerId: string; nozzle: number | null };

/** The printers the user's account on a site has, for Configuration > Printer's Find my printers: a site whose printer
 *  maker's cloud lists them to the user's sign-in there. Read only when the user asks, and nothing of a printer but its
 *  model and nozzle: never its serial, name, address or keys. */
export type ProviderOwnedPrinters = {
  /** Whether the user has a sign-in there to ask with. */
  connected(userId: string): Promise<boolean>;
  /** Those the catalogue knows. "rejected" when the site turned the sign-in down, which is then marked so; null when
   *  it couldn't say. */
  read(userId: string): Promise<OwnedPrinter[] | "signed-out" | "rejected" | null>;
};

export type ConnectionStatus = "connected" | "expired" | "disconnected";

/** One of the credentials the manifest lists under `auth`, as Configuration → Providers shows and changes it. */
export type ConnectionSlot = {
  /** Expired: the provider has since turned it down. `account` names whose it is, where that's known. `wanted`: a run
   *  is waiting for a fresh one, which Thingport Grab renews in the browser when it asks (Printables' publishing).
   *  `pending`: a sign-in started in Thingport waits for the site's answer (Thingiverse's own-app one); `timedOut`:
   *  one was started and waited past its time unanswered. */
  status(userId: string): Promise<{
    status: ConnectionStatus;
    account?: string | null;
    wanted?: boolean;
    pending?: boolean;
    timedOut?: boolean;
  }>;
  /** Saves the credential the body holds, checked with the provider when it says `verify`; an empty one forgets it.
   *  Answers what the legacy endpoint did. A 422 for one that isn't a sign-in or is turned down, a 503 when it can't
   *  be checked. */
  save(userId: string, body: unknown): Promise<Record<string, unknown>>;
  /** What the legacy endpoint's GET answered, where that was more than `configured` and `expired`. */
  legacyStatus?(userId: string): Promise<Record<string, unknown>>;
  /** Thingport Grab's word that the browser signed out, with `lastSent`, the sign-in it last sent (its own value for
   *  it): clears the stored sign-in only while it's still that one, at once, so one saved since -- pasted in
   *  Thingport, say -- stays. Answers as `save` does. Without it, Grab's sign-out goes to `save` and clears whatever is
   *  stored. */
  signOut?(userId: string, lastSent: string): Promise<Record<string, unknown>>;
};

/** A model's details read without its files, for filling a print's gaps (services/fillGapsService.ts). */
export type ProviderDetails = {
  /** The model's details, as the user; null when the provider doesn't know it or doesn't show it. Throws the
   *  HttpError that says what to connect first, and the provider's own errors as they are, for `mapError`. */
  read(userId: string, externalId: string): Promise<ImportedPageMetadata | null>;
  /** The 404 for a model `read` found nothing for. */
  missingMessage: string;
  /** One of its errors as the HttpError a single read answers with; any other as it is. */
  mapError?(userId: string, err: unknown): Promise<unknown>;
};

/** A provider's own words where a held sync or a stopped import would give the general ones. */
export type StopTexts = {
  /** Its sign-in turned down: why a sync's job paused, what a sync it handed models back to keeps, and the
   *  notification's words for the models left for later. */
  auth?: { paused: string; handedBack: string; deferred: string };
  /** Too many requests: why a sync's job paused. */
  rateLimited?: string;
  /** Cloudflare's block, where FlareSolverr is no way past it. */
  blocked?: string;
};

/** How the instance's own credential for a provider is, for Administration → System health. */
export type InstanceHealth = "ok" | "not_configured" | "rejected" | "blocked" | "unreachable";

/** Which of a model's print profiles an import brings: the one its link names, the designer's, or all. */
export type ProfileScope = "url" | "designer" | "all";
