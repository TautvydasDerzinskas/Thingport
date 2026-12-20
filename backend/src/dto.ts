import { storedFormat, type ThreeMfFormat } from "./adapter";
import fs from "node:fs";
import { readNotificationMessage, type NotificationMessage } from "./services/notificationMessage";
import { LIKES_ID_PREFIX, PROVIDER_IDS, type ProviderId } from "./providers/index.generated";
import { syncLikesUsername } from "./providers/names";
import { nextSyncAt, syncNowAvailableAt } from "./services/collectionSyncSchedule";
import type {
  CollectionSync,
  Author,
  Collection,
  CollectionVisibility,
  Category,
  CategorySiteId,
  ImportJob,
  ImportJobItem,
  Notification,
  Plate,
  PreviewImage,
  Print,
  PrintFile,
  User,
} from "@prisma/client";
import type { AssetHome } from "./services/modelAssets";
import type { SiteFilesRestore } from "./services/missingFilesService";
import type { PrintProfileOut } from "./services/printProfileService";
import type { SiteLinkOut } from "./services/siteLinkService";
import { plateThumbPath } from "./services/printService";
import { previewImageExists, previewImagePath } from "./services/previewImageService";
import { preparedFilename } from "./services/preparedPrint";
import {
  canRenderModelImage,
  modelColorImagePath,
  modelImagePath,
  modelPreviewGlbExists,
  modelPreviewGlbPath,
} from "./services/modelPreviewCache";
import { buildImportSourceUrl } from "./sources/sourceUrls";
import { openSourceGaps, type SourceGap } from "./services/sourceGaps";
import { licenseOut, type LicenseOut } from "./services/licenseService";
import { profileOut, type PublicProfileOut } from "./services/publicProfileService";
import { avatarOut, type AvatarOut } from "./services/avatarService";
import { parseQueuedLinkOptions, SYNC_RESUME_MARKS } from "./services/importJobRunner";
import { jobPayload } from "./services/importJobService";
import type { LineOut, OwnQueue, QueueJobRow, QueueJobView } from "./services/importQueueService";
import type { ImportOutcome } from "./services/modelNotifications";
import { capsOf, kindOfStored, type Caps, type FileRole, type Kind } from "./files/kinds";
import { withPlace } from "./modelFiles/pending";
import { authorProfileUrl, storedProfilePage } from "./services/authorProfileUrl";
import { primaryFile } from "./modelFiles/standAlone";

export type UserOut = {
  id: string;
  email: string;
  display_name: string;
  /** Null only until /me makes one: see services/usernames.ts. */
  username: string | null;
  role: "ADMIN" | "MEMBER";
  pending_email: string | null;
} & PublicProfileOut &
  AvatarOut;

export function toUserOut(user: User): UserOut {
  return {
    id: user.id,
    email: user.email,
    display_name: user.displayName,
    username: user.username,
    role: user.role,
    pending_email: user.pendingEmail,
    ...profileOut(user),
    ...avatarOut(user),
  };
}

export type AuthorOut = {
  id: string;
  provider: string;
  external_id: string;
  name: string | null;
  handle: string | null;
  bio: string | null;
  bio_translated: string | null;
  links: string[];
  avatar_url: string | null;
  background_url: string | null;
  // Whether any account has claimed this author. Only GET /author/:id computes it; false elsewhere.
  is_linked: boolean;
  /** Their page on the provider: the one the import saved, else built from their id (MakerWorld) or found in `links`. */
  profile_url: string | null;
  /** Raised by every write to the author: of two copies, the page keeps the higher, whatever order they came in. */
  version: number;
  /** When the row was made. An author deleted with their last model and imported again is a new row whose version
   *  starts over, so copies are ordered by this first. */
  created_at: string;
};

export function toAuthorOut(author: Author, isLinked = false): AuthorOut {
  return {
    id: author.id,
    provider: author.provider,
    external_id: author.externalId,
    name: author.name,
    handle: author.handle,
    bio: author.bio,
    bio_translated: author.bioTranslated,
    links: author.links,
    avatar_url: author.avatarUrl,
    background_url: author.backgroundUrl,
    is_linked: isLinked,
    // Never from links an admin edited: those aren't the site's, and the page the provider builds from the id stays.
    // A stored one only if it's a creator's page on the site: the migration copied an old import's first link, which
    // wasn't always one.
    profile_url:
      storedProfilePage(author.provider, author.profileUrl) ??
      authorProfileUrl({ ...author, links: author.linksEdited ? [] : author.links }),
    version: author.version,
    created_at: author.createdAt.toISOString(),
  };
}

export type PreparedPrintOut = {
  printer?: string | null;
  material?: string | null;
  nozzle_mm?: number | null;
  layer_height_mm?: number | null;
  estimated_seconds?: number | null;
  format?: string | null;
  removable: boolean;
  /** Its own file's id (renamed or made a supporting file again through `/files/:id`), name, folder and size, when the
   *  prepared print is a file of its own; absent when the plates themselves are the sliced files. */
  id?: string;
  filename?: string;
  folder?: string | null;
  size?: number;
  /** As a plate's, when the prepared print is a file of its own; null when the plates themselves are the sliced files. */
  content_kind?: Kind | null;
  caps?: Caps | null;
};

export type PlateOut = {
  id: string;
  print_id: string;
  position: number;
  /** Unique within its folder, not the whole model. */
  filename: string;
  /** The folder its source kept it in, levels joined by "/" ("USB C version/Handles"); null for none. */
  folder: string | null;
  mime: string;
  size: number;
  url: string;
  thumb_url: string | null;
  /** The thumb is our own render, not a picture from an import or upload. */
  thumb_generated: boolean;
  /** Null until generated, and always for non-3MF plates; the viewer then parses the file itself. */
  preview_glb_url: string | null;
  /** The server's grey render for model cards to tint; unversioned until it exists (asking for it queues it), null for
   *  files the server can't draw. */
  render_url: string | null;
  /** The file carries colours of its own -- a painted project, or a script's `color()` calls. True once the
   *  render found them, so its picture of the model is a colour one rather than the grey cards tint. */
  own_colors: boolean;
  /** The provider's id of the print profile this file is, for a model imported with print profiles; null for any
   *  other file. */
  profile_id: string | null;
  /** That profile as the model page shows it, on the detail fetch only (services/printProfileService.ts). */
  profile?: PrintProfileOut | null;
  /** What kind of 3MF it is (src/adapter/format.ts), from which the page tells which slicers get an adapted copy;
   *  null for other files, and for an older 3MF until its model is opened. */
  format: ThreeMfFormat | null;
  /** What the file is, by the kind table (files/kinds.ts). Named apart from MCP's `kind` and Send to's `file_kind`,
   *  which say what a file is to its model. */
  content_kind: Kind;
  /** What the web app can do with it (capsOf in files/kinds.ts). */
  caps: Caps;
};

export type PrintFileOut = {
  id: string;
  filename: string;
  /** As PlateOut.folder. */
  folder: string | null;
  mime: string;
  size: number;
  url: string;
  /** As PlateOut's. */
  content_kind: Kind;
  caps: Caps;
  /** A supporting file whose entry is there and its file isn't: it can't be opened or downloaded until it's restored
   *  or its entry removed. Left out when it's there, and on lists that don't look. */
  missing?: true;
  /** For a missing file, how its site would give it again: "listed" fetches it alone, "zip" downloads the zip it was
   *  in, which a site may count against the day's downloads, "grab" waits for Thingport Grab's next visit to the site.
   *  Left out when it can't come back. */
  restore?: SiteFilesRestore;
};

/** What a list of a model's supporting files knows of them beyond their rows: which are gone, how its site would give
 *  those back (services/siteFilesRestore.ts), and which of them it can give back now, within the admin's limit
 *  (missingFilesService's supportingStateOf). */
export type SupportingState = {
  missing: ReadonlySet<string>;
  restore: SiteFilesRestore | null;
  restorable: ReadonlySet<string>;
};

/** The file a model's main action is about (modelFiles/standAlone.ts). */
export type PrimaryFileOut = {
  id: string;
  /** A plate, or for a model with no plates a script or CAD source kept beside them. */
  role: "plate" | "supporting";
  filename: string;
  url: string;
  content_kind: Kind;
  caps: Caps;
};

export type PreviewImageOut = {
  id: string;
  position: number;
  url: string;
  /** Our own render, not a picture from an import or upload. */
  generated: boolean;
};

export type PrintOut = {
  id: string;
  /** Rises with every change to the model (Print.revision): the page shows an answer only when it isn't older. */
  revision: number;
  /** Set on a model a tool brought: it can be opened and downloaded but not edited or deleted. */
  tool_id: string | null;
  name: string;
  title: string | null;
  notes: string | null;
  creator: string | null;
  author: AuthorOut | null;
  tags: string[];
  category_id: string | null;
  // Only populated by the detail fetch; list endpoints skip the join.
  category_name: string | null;
  category_source: "manual" | "rule" | "ai" | "legacy" | null;
  category_kind: "category" | "folder" | null;
  /** Improved descriptions on the detail page only, while the feature is on: a rewrite to review, and the
   *  description from before one was applied, to compare or revert to. */
  ai_description_suggestion: { notes: string; created_at: string } | null;
  /** The description is an AI rewrite (accepted, or applied in auto mode) not since edited or reverted. Sent
   *  whether or not the feature is on, so the model page can always say so. */
  description_by_ai: boolean;
  /** A suggested description awaits review; sent on every model, so a card's menu can wait for it too. */
  ai_description_pending: boolean;
  ai_description_original: string | null;
  ai_suggestion: {
    category_id: string;
    category_path: string;
    confidence: number;
    reason: string;
    model: string;
    created_at: string;
    /** Set when it's the category this provider's own maps to, rather than AI's answer. */
    provider: string | null;
  } | null;
  created_at: string;
  storage_path: string | null;
  plates: PlateOut[];
  preview_images: PreviewImageOut[];
  /** What its card shows: its first gallery image, at card size, else its first plate's thumbnail (coverThumbUrl). */
  thumb_url: string | null;
  /** It's the plate's thumbnail, and that is our own render rather than a picture. */
  thumb_generated: boolean;
  render_url: string | null;
  /** Any plate carries colours of its own; see PlateOut.own_colors. */
  own_colors: boolean;
  supporting_file_count: number;
  /** Its first plate; for a model with no plates its first script, else its first CAD source; null for a model of
   *  pictures alone. What its card shows without a picture, and what its main action is about. */
  primary_file: PrimaryFileOut | null;
  /** The files kept beside its plates, as GET /print/:id/files lists them, on the detail fetch only: a list of models
   *  carries supporting_file_count instead. */
  supporting_files?: PrintFileOut[];
  /** The scripts it can be generated again from, as `{ id, filename }`, out of the files kept beside it. Empty
   *  for an ordinary model. Here rather than behind a request of its own because the files are already loaded,
   *  and because a list of models needs it too: it is what marks one as generated rather than only printed. */
  generator_scripts: { id: string; filename: string; folder: string | null }[];
  /** The source had a script for this model but its creator chose not to share it, so there is none to open.
   *  Without it, that is indistinguishable from a model that never had one. */
  generator_script_withheld: boolean;
  /** Its licence: what its source lists, or what its owner picked (services/licenseService.ts). Null when nothing says. */
  license: LicenseOut | null;
  /** All plates plus supporting and prepared files; gallery images aren't counted. */
  total_size: number;
  prepared_print: PreparedPrintOut | null;
  slicer_url: string | null;
  slicer_filename: string | null;
  view_count: number;
  print_count: number;
  /** Set while the model, still unprinted, waits for its owner to say whether a download or slicer open of it got
   *  printed: `at` is when that was. Null once answered, once printed, and on anyone else's view of it. */
  print_ask: { at: string; kind: "download" | "slicer" } | null;
  is_favorite: boolean;
  // source_url is the reconstructed original model page.
  source_provider: string | null;
  source_url: string | null;
  /** What "Fetch missing details" could still fill. Null where the preview images weren't
   *  loaded (list endpoints), since an images gap can't be told without them. */
  source_gaps: SourceGap[] | null;
  /** Set on another user's model, from one of their public collections (services/socialService.ts): whose it is. Null
   *  on the viewer's own. */
  owner: UserCardOut | null;
  /** On another user's model: the viewer's own copy of it, once they have one. */
  library_copy_id: string | null;
  /** Set on a copy of a partner instance's model (federation/remoteCopy.ts), on the detail fetch only: where it
   *  came from. */
  copied_from_remote: RemoteOriginOut | null;
  /** Its pages on other sites beside its source, oldest first, on the detail fetch only (services/siteLinkService.ts). */
  site_links?: SiteLinkOut[];
  /** The sites of its links, one per link in the order they were added: on a list's models, for their cards. */
  site_link_providers?: string[];
  /** On the detail fetch of a model with print profiles: reading them now would find something new, so its owner's
   *  model page starts that (POST /print/:id/profiles/fill); and one is already waiting or running. */
  profiles_pending?: boolean;
  profiles_filling?: boolean;
  /** On the detail fetch: the source hasn't been read for its licence yet, so its owner's model page starts that
   *  (POST /print/:id/license/fill); one is already waiting or running; and the last read failed, which its owner
   *  can retry (`{ retry: true }`). */
  license_pending?: boolean;
  license_filling?: boolean;
  license_failed?: boolean;
};

export type RemoteOriginOut = {
  /** The partner as it's named now, while still connected; as it was when copied otherwise. */
  instance: { name: string; origin: string; http: boolean };
  /** Their page here, while their instance is connected and still lists them. */
  owner_id: string | null;
  owner_name: string;
  /** username@their-instance, when they had a username. */
  owner_handle: string | null;
  owner_avatar_url: string | null;
  /** The original's id, for its page here, while the partner is connected and still shares it. */
  original_id: string | null;
};

/** Another of the instance's users, as social features show them: never their email. */
export type UserCardOut = {
  id: string;
  display_name: string;
  /** Of the provider profile they linked as themselves, when it has one. */
  avatar_url: string | null;
};

export type CategoryOut = {
  id: string;
  name: string;
  tags: string[];
  parent_id: string | null;
  kind: string;
  position: number;
  meta_title: string | null;
  meta_description: string | null;
} & {
  // Each provider's category ids, semicolon-separated, e.g. "800;71;1001"; empty when none. A field apiece, as the
  // API had them before they were kept in a table of their own.
  [K in ProviderId as `${K}_cat_ids`]: string;
};

/** `url` versioned by the file's mtime; null when it isn't there. One stat, as a storage move can take the file
 *  away between an existence check and a second look. */
function versionedUrl(file: string, url: string): string | null {
  try {
    return `${url}?v=${fs.statSync(file).mtimeMs}`;
  } catch {
    return null;
  }
}

/** `home`, here and below, is the model's Print.assetsPath. */
export function plateThumbUrl(plateId: string, home: AssetHome): string | null {
  return versionedUrl(plateThumbPath(plateId, home), `/plate/${plateId}/thumb.jpg`);
}

function previewGlbUrl(plate: Plate, home: AssetHome): string | null {
  const url = `/plate/${plate.id}/preview.glb`;
  if (!modelPreviewGlbExists(plate.id, home)) {
    // Hand out the URL even with no cache yet: requesting it is what triggers generation.
    return plate.filename.toLowerCase().endsWith(".3mf") ? url : null;
  }
  // Packing it smaller changes it in place, so the version follows the file; one gone since (moved with its model,
  // say) is handed out unversioned, as before it was drawn.
  return versionedUrl(modelPreviewGlbPath(plate.id, home), url) ?? url;
}

/** The plate's grey render for the browser to tint; unversioned until it exists, as asking for it queues it. */
export function renderUrl(plate: { id: string; filename: string }, home: AssetHome): string | null {
  if (!canRenderModelImage(plate.filename)) return null;
  const url = `/plate/${plate.id}/render.png`;
  return versionedUrl(modelImagePath(plate.id, home, "render"), url) ?? url;
}

export function toPlateOut(printId: string, plate: Plate, home: AssetHome): PlateOut {
  const kind = kindOfStored(plate.filename);
  return {
    id: plate.id,
    print_id: printId,
    position: plate.position,
    filename: plate.filename,
    folder: plate.folder ?? null,
    mime: plate.mime,
    size: plate.size,
    url: `/print/${printId}/plate/${plate.id}/file/${encodeURIComponent(plate.filename)}`,
    thumb_url: plateThumbUrl(plate.id, home),
    thumb_generated: plate.thumbGenerated,
    preview_glb_url: previewGlbUrl(plate, home),
    render_url: renderUrl(plate, home),
    own_colors: modelColorImagePath(plate.id, home) !== null,
    profile_id: plate.sourceInstanceId ?? null,
    format: storedFormat(plate.format),
    content_kind: kind,
    caps: capsOf(kind, plate.filename, "plate"),
  };
}

/** A model's picture for a mosaic: its first image, else its first plate's render; null with neither on disk.
 *  `url` carries the file's mtime, so it changes whenever the picture does. */
export function printCover(
  previewImageId: string | null,
  plateId: string | null,
  home: AssetHome,
): { url: string; file: string } | null {
  const image = previewImageId && previewImageUrl(previewImageId, home);
  if (image) return { url: image, file: previewImagePath(previewImageId, home) };
  const plate = plateId && plateThumbUrl(plateId, home);
  if (plate) return { url: plate, file: plateThumbPath(plateId, home) };
  return null;
}

export function previewImageUrl(id: string, home: AssetHome): string | null {
  return versionedUrl(previewImagePath(id, home), `/preview-image/${id}/file.jpg`);
}

/** The image at card size, which asking for makes. Versioned by the image it's made from: an id's image never changes. */
export function galleryThumbUrl(id: string, home: AssetHome): string | null {
  return versionedUrl(previewImagePath(id, home), `/preview-image/${id}/thumb.jpg`);
}

/**
 * The model's thumbnail where it's a picture of the gallery: its first image, the one Edit model marks as the thumbnail,
 * so putting another first changes what its card shows. Null where the gallery is empty or holds only our own render;
 * the first plate's thumbnail is the model's then. `cover` is the gallery's first image.
 */
export function coverThumbUrl(cover: { id: string; generated: boolean } | undefined, home: AssetHome): string | null {
  return cover && !cover.generated ? galleryThumbUrl(cover.id, home) : null;
}

/** The gallery's first image that's there, of `images` in their order: the one a card goes by, as toPrintOut leaves
 *  out an image whose file is gone. */
export function galleryCover<T extends { id: string }>(images: T[], home: AssetHome): T | undefined {
  return images.find((image) => previewImageExists(image.id, home));
}

export function toPreviewImageOut(image: PreviewImage, home: AssetHome): PreviewImageOut | null {
  const url = previewImageUrl(image.id, home);
  if (!url) return null;
  return { id: image.id, position: image.position, url, generated: image.generated };
}

export function toPrintFileOut(printFile: PrintFile, state?: SupportingState): PrintFileOut {
  const kind = kindOfStored(printFile.filename);
  const role: FileRole = printFile.role === "PREPARED" ? "prepared" : "supporting";
  const out: PrintFileOut = {
    id: printFile.id,
    filename: printFile.filename,
    folder: printFile.folder ?? null,
    mime: printFile.mime,
    size: printFile.size,
    url: `/print/${printFile.printId}/files/${printFile.id}`,
    content_kind: kind,
    caps: capsOf(kind, printFile.filename, role),
  };
  if (!state?.missing.has(printFile.id)) return out;
  // Only a file its site gave can be asked of it again, and only while the admin's limit has room for it.
  const restore = state.restorable.has(printFile.id) ? state.restore : null;
  return { ...out, missing: true, ...(restore ? { restore } : {}) };
}

/** The files kept beside a model's plates, as GET /print/:id/files lists them: by name, none still being saved. */
export function supportingFilesOut(files: PrintFile[], state?: SupportingState): PrintFileOut[] {
  const byName = (a: PrintFile, b: PrintFile) =>
    a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return withPlace(files)
    .filter((file) => file.role === "SUPPORTING")
    .toSorted(byName)
    .map((file) => toPrintFileOut(file, state));
}

/** The folder of the model's first file that stands on its own. */
function storageParentDir(file: { storagePath: string } | undefined): string | null {
  if (!file) return null;
  const parts = file.storagePath.split("/");
  parts.pop();
  return parts.join("/") || null;
}

/**
 * `plates` and `previewImages` must be sorted by position ascending.
 */
export function toPrintOut(
  print: Print,
  plates: Plate[],
  files: PrintFile[],
  preparedFile: PrintFile | null,
  author?: Author | null,
  previewImages?: PreviewImage[],
  category?: Category | null,
  aiSuggestion?: PrintOut["ai_suggestion"],
  aiDescription?: Pick<PrintOut, "ai_description_suggestion" | "ai_description_original">,
): PrintOut {
  const sortedPlates = plates.toSorted((a, b) => a.position - b.position);
  const plateOuts = sortedPlates.map((p) => toPlateOut(print.id, p, print.assetsPath));
  // One still "pending" is a save under way, with no file yet.
  const placed = withPlace(files);
  const supporting = placed.filter((f) => f.role === "SUPPORTING");
  const supportingCount = supporting.length;
  const primary = primaryFile({ plates: sortedPlates, files: placed });
  const primaryRow = primary
    ? primary.role === "plate"
      ? sortedPlates.find((plate) => plate.id === primary.id)
      : supporting.find((file) => file.id === primary.id)
    : undefined;
  // By the kind table, as the Generative filter counts them: a script named with a leading dot is junk, as macOS's "._"
  // copies are, so it isn't the model's script.
  const generatorScripts = supporting
    .filter((f) => kindOfStored(f.filename) === "script")
    .map((f) => ({ id: f.id, filename: f.filename, folder: f.folder ?? null }));
  // The model's own files: LICENSE.txt is Thingport's, written from its licence.
  const totalSize =
    plates.reduce((sum, p) => sum + p.size, 0) +
    placed.reduce((sum, f) => sum + (f.role === "LICENSE" ? 0 : f.size), 0);
  const previewImageOuts = (previewImages ?? [])
    .toSorted((a, b) => a.position - b.position)
    .map((image) => toPreviewImageOut(image, print.assetsPath))
    .filter((img): img is PreviewImageOut => img !== null);

  const coverThumb = coverThumbUrl(previewImageOuts[0], print.assetsPath);

  let prepared: PreparedPrintOut | null = null;
  let slicerUrl: string | null = null;
  let slicerFilename: string | null = null;

  if (preparedFile) {
    const meta = (preparedFile.metadata as Record<string, unknown> | null) || {};
    prepared = {
      printer: (meta.printer as string | null) ?? null,
      material: (meta.material as string | null) ?? null,
      nozzle_mm: (meta.nozzle_mm as number | null) ?? null,
      layer_height_mm: (meta.layer_height_mm as number | null) ?? null,
      estimated_seconds: (meta.estimated_seconds as number | null) ?? null,
      format: (meta.format as string | null) ?? null,
      removable: true,
      id: preparedFile.id,
      filename: preparedFile.filename,
      folder: preparedFile.folder ?? null,
      size: preparedFile.size,
      content_kind: kindOfStored(preparedFile.filename),
      caps: capsOf(kindOfStored(preparedFile.filename), preparedFile.filename, "prepared"),
    };
    slicerUrl = `/print/${print.id}/prepared-print`;
    slicerFilename = preparedFile.filename;
  } else if (print.preparedMetadata) {
    const meta = print.preparedMetadata as Record<string, unknown>;
    prepared = {
      printer: (meta.printer as string | null) ?? null,
      material: (meta.material as string | null) ?? null,
      nozzle_mm: (meta.nozzle_mm as number | null) ?? null,
      layer_height_mm: (meta.layer_height_mm as number | null) ?? null,
      estimated_seconds: (meta.estimated_seconds as number | null) ?? null,
      format: (meta.format as string | null) ?? null,
      removable: false,
      content_kind: null,
      caps: null,
    };
    slicerUrl = plateOuts[0]?.url ?? null;
    slicerFilename = preparedFilename(print.name, { format: meta.format as string });
  } else {
    slicerUrl = plateOuts[0]?.url ?? null;
    slicerFilename = sortedPlates[0]?.filename ?? null;
  }

  return {
    id: print.id,
    revision: print.revision,
    tool_id: print.toolId ?? null,
    name: print.name,
    title: print.title,
    notes: print.notes,
    creator: print.creator,
    author: author ? toAuthorOut(author) : null,
    tags: print.tags,
    category_id: print.categoryId,
    category_name: category?.name ?? null,
    category_source: print.categorySource ? (print.categorySource.toLowerCase() as PrintOut["category_source"]) : null,
    category_kind: category ? (category.kind as PrintOut["category_kind"]) : null,
    ai_suggestion: aiSuggestion ?? null,
    ai_description_suggestion: aiDescription?.ai_description_suggestion ?? null,
    // The original is kept exactly while the description is the AI's.
    description_by_ai: print.aiDescriptionOriginal !== null,
    ai_description_pending: print.aiDescriptionSuggestion !== null,
    ai_description_original: aiDescription?.ai_description_original ?? null,
    created_at: print.createdAt.toISOString(),
    storage_path: storageParentDir(primaryRow),
    plates: plateOuts,
    preview_images: previewImageOuts,
    thumb_url: coverThumb ?? plateOuts[0]?.thumb_url ?? null,
    thumb_generated: coverThumb ? false : (plateOuts[0]?.thumb_generated ?? false),
    // The first file the server can draw: a STEP first plate mustn't leave the card without one.
    render_url: plateOuts.find((plate) => plate.render_url)?.render_url ?? null,
    own_colors: plateOuts.some((plate) => plate.own_colors),
    supporting_file_count: supportingCount,
    primary_file: primary
      ? {
          id: primary.id,
          role: primary.role,
          filename: primary.filename,
          url:
            primary.role === "plate"
              ? (plateOuts.find((plate) => plate.id === primary.id)?.url ?? "")
              : `/print/${print.id}/files/${primary.id}`,
          content_kind: primary.kind,
          caps: capsOf(primary.kind, primary.filename, primary.role),
        }
      : null,
    generator_scripts: generatorScripts,
    generator_script_withheld: print.generatorScriptWithheld,
    license: licenseOut(print),
    total_size: totalSize,
    prepared_print: prepared,
    slicer_url: slicerUrl,
    slicer_filename: slicerFilename,
    view_count: print.viewCount,
    print_count: print.printCount,
    print_ask:
      print.printCount === 0 && print.printAskAt
        ? { at: print.printAskAt.toISOString(), kind: print.printAskKind === "slicer" ? "slicer" : "download" }
        : null,
    is_favorite: print.favoritedAt !== null,
    source_provider: print.sourceProvider,
    source_url: buildImportSourceUrl(print.sourceProvider, print.sourceExternalId),
    source_gaps: previewImages ? openSourceGaps(print, previewImages) : null,
    owner: null,
    library_copy_id: null,
    copied_from_remote: null,
  };
}

export type SystemCollectionKey = "favorites" | "history";

export type CollectionOut = {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  item_count: number;
  cover_items: PrintOut[];
  created_at: string;
  /** Set only for the built-in pseudo-collections, which get a translated name and no edit/delete. */
  system_key: SystemCollectionKey | null;
  /** Always false for a system pseudo-collection, which can't be bookmarked. */
  bookmarked: boolean;
  /** The provider collections it follows, oldest first; empty when it isn't synced. */
  syncs: CollectionSyncOut[];
  /** The first of `syncs`, or null. Kept for older clients and apps, which know only one. */
  sync: CollectionSyncOut | null;
  /** Set on the collection of a tool's models: fixed, and gone when the tool is uninstalled. */
  tool_id: string | null;
  /** Shown to the instance's other users while social features are on: `visibility` is "public". Kept for older
   *  clients, which know no other. */
  is_public: boolean;
  /** Who besides its owner sees it while social features are on: nobody, the people it's shared with, or everyone. */
  visibility: CollectionVisibilityOut;
  /** On the owner's own shared collection: how many it's shared with, and the first few of them. Null otherwise; who
   *  else it's shared with is the owner's to know. */
  shared_with: { count: number; people: SharePersonOut[] } | null;
  /** Set on another user's collection: whose it is. Null on the viewer's own. */
  owner: UserCardOut | null;
};

export type CollectionVisibilityOut = "private" | "shared" | "public";

/** Someone a collection is shared with: a person here (`remote` null), or one on a partner instance. */
export type SharePersonOut = UserCardOut & {
  /** As a chat's person is: their handle, their instance, and their page on Explore while they share something. */
  remote: { handle: string | null; instance: { name: string; origin: string }; profile_id: string | null } | null;
};

export type SyncProfileScope = "url" | "designer" | "all";

export type CollectionSyncOut = {
  /** Names this source in the routes that change or stop one of a collection's syncs. */
  id: string;
  provider: string;
  source_url: string;
  /** The provider collection's name when it was linked; null on older links and on Likes (see `likes_of`). */
  title: string | null;
  profile_scope: SyncProfileScope;
  last_checked_at: string | null;
  last_error: string | null;
  /** Set when the sync follows a user's likes (on Thingiverse, or the user's own on Printables)
   *  rather than a collection: their username. */
  likes_of: string | null;
  /** How often the provider's collection is checked: 1, 6 or 24. */
  interval_hours: number;
  /** Roughly when it's next checked; null with scheduled sync off. */
  next_sync_at: string | null;
  /** When "Sync now" can be used again; null when it can be now. */
  sync_now_at: string | null;
};

// A Likes sync's externalId; collection ids are numeric, so the two never collide.
export { LIKES_ID_PREFIX, syncLikesUsername };

export function toCollectionSyncOut(sync: CollectionSync): CollectionSyncOut {
  const syncNowAt = syncNowAvailableAt(sync.lastCheckedAt);
  return {
    id: sync.id,
    provider: sync.provider,
    source_url: sync.sourceUrl,
    title: sync.title,
    profile_scope: sync.profileScope as SyncProfileScope,
    last_checked_at: sync.lastCheckedAt?.toISOString() ?? null,
    last_error: sync.lastError,
    likes_of: syncLikesUsername(sync),
    interval_hours: sync.intervalHours,
    next_sync_at: nextSyncAt(sync)?.toISOString() ?? null,
    sync_now_at: syncNowAt && syncNowAt.getTime() > Date.now() ? syncNowAt.toISOString() : null,
  };
}

/** `coverPrints`: up to 4, in item position order. `syncs`: the collection's, oldest first. */
export function toCollectionOut(
  collection: Collection,
  itemCount: number,
  coverPrints: PrintOut[],
  bookmarked: boolean,
  syncs: CollectionSync[] = [],
): CollectionOut {
  const syncsOut = syncs.map(toCollectionSyncOut);
  return {
    id: collection.id,
    name: collection.name,
    description: collection.description,
    tags: collection.tags,
    item_count: itemCount,
    cover_items: coverPrints,
    created_at: collection.createdAt.toISOString(),
    system_key: null,
    bookmarked,
    syncs: syncsOut,
    sync: syncsOut[0] ?? null,
    tool_id: collection.toolId ?? null,
    is_public: collection.visibility === "PUBLIC",
    visibility: visibilityOut(collection.visibility),
    shared_with: null,
    owner: null,
  };
}

export const visibilityOut = (visibility: CollectionVisibility): CollectionVisibilityOut =>
  visibility === "PUBLIC" ? "public" : visibility === "SHARED" ? "shared" : "private";

/** `name` is an untranslated fallback; the frontend translates via `system_key`. */
export function toSystemCollectionOut(
  id: string,
  key: SystemCollectionKey,
  name: string,
  itemCount: number,
  coverPrints: PrintOut[],
): CollectionOut {
  return {
    id,
    name,
    description: null,
    tags: [],
    item_count: itemCount,
    cover_items: coverPrints,
    created_at: new Date(0).toISOString(),
    system_key: key,
    bookmarked: false,
    syncs: [],
    sync: null,
    tool_id: null,
    is_public: false,
    visibility: "private",
    shared_with: null,
    owner: null,
  };
}

/** `siteIds` in their order, as WITH_SITE_IDS (services/categorySiteIds.ts) includes them. */
export function toCategoryOut(
  category: Category & { siteIds: readonly Pick<CategorySiteId, "provider" | "siteId">[] },
): CategoryOut {
  return {
    id: category.id,
    name: category.name,
    tags: category.tags,
    parent_id: category.parentId,
    kind: category.kind,
    position: category.position,
    meta_title: category.metaTitle,
    meta_description: category.metaDescription,
    ...(Object.fromEntries(
      PROVIDER_IDS.map((id) => [
        `${id}_cat_ids`,
        category.siteIds
          .filter((row) => row.provider === id)
          .map((row) => row.siteId)
          .join(";"),
      ]),
    ) as Record<`${ProviderId}_cat_ids`, string>),
  };
}

export type ImportJobOut = {
  id: string;
  type: "COLLECTION" | "ZIP" | "PROFILES" | "LINKS";
  /** QUEUED only reaches someone who asked for it: see maskQueued. */
  status: "RUNNING" | "DONE" | "ERROR" | "PAUSED" | "QUEUED";
  source_url: string;
  source_label: string | null;
  provider: string | null;
  total: number;
  processed: number;
  imported: number;
  already_in_library: number;
  failed_count: number;
  error_message: string | null;
  result_collection_id: string | null;
  result_print_id: string | null;
};

/** The queue's per-link state, so a job can show what's importing and what failed. */
export type ImportJobItemOut = {
  id: string;
  url: string;
  status: "PENDING" | "RUNNING" | "DONE" | "FAILED";
  attempts: number;
  error_message: string | null;
  /** Page title, collection and profile scope of a link added to the queue on its own. */
  title: string | null;
  collection_id: string | null;
  scope: "url" | "designer" | "all" | null;
};

export function toImportJobItemOut(item: ImportJobItem): ImportJobItemOut {
  const options = parseQueuedLinkOptions(item.payload);
  return {
    id: item.id,
    url: item.url,
    status: item.status,
    attempts: item.attempts,
    error_message: item.errorMessage,
    title: options.title ?? null,
    collection_id: options.collection_id ?? null,
    scope: options.scope ?? null,
  };
}

export function toImportJobOut(job: ImportJob): ImportJobOut {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    source_url: job.sourceUrl,
    source_label: job.sourceLabel,
    provider: job.provider,
    total: job.total,
    processed: job.processed,
    imported: job.imported,
    already_in_library: job.alreadyInLibrary,
    failed_count: job.failedCount,
    error_message: job.errorMessage,
    result_collection_id: job.resultCollectionId,
    result_print_id: job.resultPrintId,
  };
}

/** A waiting job reads as RUNNING for whoever didn't ask for the real status: clients from before the line take any
 *  other status for finished, and would stop following it. */
export function maskQueued<T extends Pick<ImportJobOut, "status">>(out: T): T {
  return out.status === "QUEUED" ? { ...out, status: "RUNNING" } : out;
}

/** A row of the admin import queue: any user's job, with its links counted by status. */
export type AdminImportJobOut = ImportJobOut & {
  owner: { id: string; display_name: string; email: string };
  pending_count: number;
  running_count: number;
  done_count: number;
  failed_items_count: number;
  /** False on a RUNNING job means its runner is gone (a restart): pause it, then start it again. So it's true on a
   *  job that only reads as RUNNING, being in line. */
  runner_live: boolean;
  created_at: string;
  updated_at: string;
};

function jobOwnerOut({ user }: QueueJobRow): AdminImportJobOut["owner"] {
  return { id: user.id, display_name: user.displayName, email: user.email };
}

export function toAdminImportJobOut(row: QueueJobRow): AdminImportJobOut {
  return {
    ...maskQueued(toImportJobOut(row)),
    owner: jobOwnerOut(row),
    pending_count: row.counts.pending,
    running_count: row.counts.running,
    done_count: row.counts.done,
    failed_items_count: row.counts.failed,
    runner_live: row.runnerLive || row.status === "QUEUED",
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** A job as the import queue shows it, with its real status. */
type QueueJobOut = ImportJobOut & {
  /** One link: no bar, no link list, no Pause. */
  single: boolean;
  /** The page title of a link list's only link; null with any other number of links. */
  link_title: string | null;
  /** Its place in the line, 1 being next up; null unless QUEUED. */
  position: number | null;
  queued_at: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
  pending_count: number;
  running_count: number;
  done_count: number;
  failed_items_count: number;
  runner_live: boolean;
  collection_sync_id: string | null;
  sync_waiting: boolean;
  /** Something for its owner to deal with; older failures just count as finished. */
  attention: boolean;
  failure_reason: string | null;
  /** Its failed links that wait for Thingport Grab to clear the block that stopped them (MakerWorld's CAPTCHA). */
  grab_waiting: number;
  /** How a one-link job came out. */
  outcome: ImportOutcome | null;
  /** The site files its models left out, listed by GET /import/jobs/:id/skipped. */
  skipped_count: number;
  can_start: boolean;
  can_pause: boolean;
  can_retry: boolean;
  can_delete: boolean;
};

export function toQueueJobOut(row: QueueJobView): QueueJobOut {
  const payload = jobPayload(row);
  // A resume mark says how a sync's job is waiting, not that it failed. The same text on an ERROR job is its failure.
  const message =
    row.status === "PAUSED" && SYNC_RESUME_MARKS.includes(row.errorMessage ?? "") ? null : row.errorMessage;
  const summary = typeof payload.failure_summary === "string" ? payload.failure_summary : null;
  return {
    ...toImportJobOut(row),
    error_message: message,
    single: payload.single === true,
    link_title: row.linkTitle,
    position: row.position,
    queued_at: row.queuedAt?.toISOString() ?? null,
    started_at: row.startedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    pending_count: row.counts.pending,
    running_count: row.counts.running,
    done_count: row.counts.done,
    failed_items_count: row.counts.failed,
    runner_live: row.runnerLive,
    collection_sync_id: row.collectionSyncId,
    sync_waiting: row.syncWaiting,
    attention: row.attention,
    failure_reason: message ?? summary ?? row.firstFailure,
    grab_waiting: row.grabWaiting,
    outcome:
      payload.outcome === "created" || payload.outcome === "profile_added" || payload.outcome === "already_imported"
        ? payload.outcome
        : null,
    skipped_count: row.skippedCount,
    can_start: row.actions.canStart,
    can_pause: row.actions.canPause,
    can_retry: row.actions.canRetry,
    can_delete: row.actions.canDelete,
  };
}

/** A row of the admin list for whoever asked for the real status: all the queue shows, and whose it is. */
type AdminQueueJobOut = QueueJobOut & Pick<AdminImportJobOut, "owner">;

export function toAdminQueueJobOut(row: QueueJobRow): AdminQueueJobOut {
  return { ...toQueueJobOut(row), owner: jobOwnerOut(row) };
}

type QueueSettingsOut = { start_grab_links: boolean };

/** Someone's own imports. */
export type QueueOut = {
  jobs: QueueJobOut[];
  /** Every finished job not asking for attention, the number Clear finished acts on; `jobs` has the newest of them. */
  finished_total: number;
  line: LineOut;
  settings: QueueSettingsOut;
  /** Per provider, imports of one's own waiting for Thingport Grab to clear a block on its site, and where to send
   *  the user to: MakerWorld's when its CAPTCHA stopped them. */
  grab_waiting: GrabWaitingOut[];
};

type GrabWaitingOut = { provider: string; count: number; url: string | null };

export function toQueueOut(queue: OwnQueue, grabWaiting: GrabWaitingOut[] = []): QueueOut {
  return {
    jobs: queue.jobs.map(toQueueJobOut),
    finished_total: queue.finishedTotal,
    line: queue.line,
    settings: { start_grab_links: queue.startGrabLinks },
    grab_waiting: grabWaiting,
  };
}

export type NotificationOut = {
  id: string;
  type: string;
  title: string;
  /** The title as a key and values to translate; null shows `title`. */
  message: NotificationMessage | null;
  body: string | null;
  external_url: string | null;
  internal_path: string | null;
  read: boolean;
  read_at: string | null;
  created_at: string;
};

export function toNotificationOut(notification: Notification): NotificationOut {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    message: readNotificationMessage(notification.message),
    body: notification.body,
    external_url: notification.externalUrl,
    internal_path: notification.internalPath,
    read: notification.readAt !== null,
    read_at: notification.readAt?.toISOString() ?? null,
    created_at: notification.createdAt.toISOString(),
  };
}
