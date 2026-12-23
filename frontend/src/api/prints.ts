import type { ThreeMfFormat } from "../adapter/format.generated";
import { requestAchievementCheck } from "../components/achievements/achievementEvents";
import { appendTokenToUrl, authHeaders, readToken } from "../utils/auth";
import type { SortDirection } from "../utils/sortDirection";
import {
  apiBase,
  assertOk,
  assertOkWithMessage,
  readCodedError,
  readErrorMessage,
  LastPlateError,
  UnauthorizedError,
} from "./client";
import type { SkipReason } from "./imports";
import type { RemoteOrigin, UserCard } from "./social";

/** How a missing site file comes back: fetched alone, by its zip again, or with Thingport Grab's next visit. */
export type SiteFilesRestore = "listed" | "zip" | "grab";

/** What a file is, by the server's kind table (backend/src/files/kinds.ts). */
export type ContentKind =
  | "mesh"
  | "laser"
  | "sliced"
  | "cad"
  | "script"
  | "picture"
  | "document"
  | "licence"
  | "archive"
  | "scene-part"
  | "cg-scene"
  | "program"
  | "junk"
  | "other";

/** What the app may offer of a file, as the server works it out (capsOf in backend/src/files/kinds.ts). Absent from
 *  an older backend, where utils/fileCaps.ts's legacyCaps stands in. */
export type FileCaps = {
  preview3d: boolean;
  openInSlicer: boolean;
  openInStudio: boolean;
  customize: boolean;
  /** How it shows in place, where that's safe; null for a file that only downloads. Absent from an older backend. */
  view?: FileView | null;
};

/** How a file shows in place: the browser's PDF viewer, a picture, Markdown, plain text (a script as code), or a
 *  table. */
export type FileView = "pdf" | "image" | "markdown" | "text" | "table";

export type PreparedPrint = {
  printer?: string | null;
  material?: string | null;
  nozzle_mm?: number | null;
  layer_height_mm?: number | null;
  estimated_seconds?: number | null;
  format?: string | null; // "gcode" | "bgcode" | "gcode_3mf"
  removable: boolean;
  /** Its own file's id (renamed or made a supporting file again through the files endpoint), name, folder and size, when
   *  the prepared print is a file of its own; absent when the plates themselves are the sliced files, or from an older
   *  backend. */
  id?: string;
  filename?: string;
  folder?: string | null;
  size?: number;
  /** As a plate's, when the prepared print is a file of its own; null when the plates themselves are the sliced files. */
  content_kind?: ContentKind | null;
  caps?: FileCaps | null;
};

/** Where an adapted copy is: being made, made, failed (open the plate itself), or not needed for that slicer. */
export type AdaptStatus = "ready" | "preparing" | "failed" | "original";

export type Plate = {
  id: string;
  print_id: string;
  position: number; // dense, 0-based, ordered
  filename: string; // unique within its folder, not the whole model
  /** The folder its source kept it in, levels joined by "/" ("USB C version/Handles"); null or absent (from an older
   *  backend) for none. */
  folder?: string | null;
  mime: string;
  size: number;
  url: string; // /print/{printId}/plate/{plateId}/file/{filename}
  thumb_url?: string | null; // /plate/{plateId}/thumb.jpg?v=... if a thumb exists
  thumb_generated?: boolean; // the thumb is our own render, not a picture from an import or upload
  preview_glb_url?: string | null; // /plate/{plateId}/preview.glb?v=... once background pre-render finishes
  render_url?: string | null; // /plate/{plateId}/render.png[?v=...]: grey shading for cards to tint; null if undrawable
  own_colors?: boolean; // the file carries colours of its own, so our picture of it is a colour render
  /** The provider's id of the print profile this file is; null or absent for any other file (and from an older
   *  backend). */
  profile_id?: string | null;
  /** That profile as the model page shows it, from the detail fetch only. Also on a 3MF with no profile id whose slicer
   *  saved its printer, settings or slice in it: what the file says. */
  profile?: PrintProfile | null;
  /** What kind of 3MF it is, from which the page tells which slicers get an adapted copy; null for other files, and
   *  absent from an older backend. */
  format?: ThreeMfFormat | null;
  /** What the file is; named apart from MCP's `kind` and Send to's `file_kind`, which say what it is to its model. */
  content_kind?: ContentKind;
  caps?: FileCaps;
};

export type ProfileFilament = { type: string | null; color: string | null; grams: number | null };

export type ProfilePlate = {
  /** Numbered from 1, as slicers number build plates. */
  index: number;
  name: string | null;
  seconds: number | null;
  grams: number | null;
  filaments: ProfileFilament[];
  objects: number | null;
  /** /plate/{plateId}/profile-plate/{index}.png?v=...: the plate's picture from the 3MF. */
  thumb_url: string | null;
};

/** A print profile a model was imported with, as its provider and its 3MF describe it. Unknown facts are null or
 *  empty; without a title, the file's name stands in. */
export type PrintProfile = {
  title: string | null;
  description: string | null;
  origin: "designer" | "community" | null;
  creator: string | null;
  seconds: number | null;
  grams: number | null;
  filaments: ProfileFilament[];
  plates: ProfilePlate[];
  printer: string | null;
  nozzle_mm: number | null;
  layer_mm: number | null;
  infill: string | null;
  walls: number | null;
  supports: boolean | null;
};

export type PrintProfiles = {
  /** Reading them now would find something new: the owner's page starts it. */
  pending: boolean;
  /** A read is waiting or running. */
  filling: boolean;
  /** By plate id. */
  profiles: Record<string, PrintProfile>;
};

export type PrintFile = {
  id: string;
  filename: string;
  /** As Plate.folder. */
  folder?: string | null;
  mime: string;
  size: number;
  url: string; // /print/{printId}/files/{fileId}
  /** As Plate's. */
  content_kind?: ContentKind;
  caps?: FileCaps;
  /** Its entry is there and its file isn't, so it can't be opened or downloaded until it's restored or removed. */
  missing?: boolean;
  /** For a missing file its site gave, how the site gives it again: "listed" fetches it alone, "zip" downloads the zip
   *  it was in once more, "grab" waits for Thingport Grab's next visit to the site. Absent when it can't come back. */
  restore?: SiteFilesRestore;
};

/** The file a model's main action is about. */
export type PrimaryFile = {
  id: string;
  role: "plate" | "supporting";
  filename: string;
  url: string;
  content_kind: ContentKind;
  caps: FileCaps;
};

export type PreviewImage = {
  id: string;
  position: number; // dense, 0-based, ordered; 0 is the default/main image
  url: string; // /preview-image/{id}/file.jpg?v=...
  generated?: boolean; // our own render, not a picture from an import or upload
};

export type Author = {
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
  // Always false on an Author embedded in a Print; only the author endpoints compute it.
  is_linked: boolean;
  /** Their page on the site they were imported from, or null when the server found none. Absent from an older
   *  backend, which leaves it to authorProfileUrl to work out. */
  profile_url?: string | null;
  /** Raised by every write to the author on the server: of two copies, the higher is the one to show. Absent from an
   *  older backend, whose copies are taken in the order they come. */
  version?: number;
  /** When the server made the row: an author made again after being deleted starts their version over. Absent from
   *  an older backend. */
  created_at?: string;
};

/** An addition the server refused: this try saved none of its files (printsApi.addFiles). With an `op_id`, what an
 *  earlier try with it saved stays saved, a scene among it though this try can't pack it, so look among the model's
 *  files before adding any under another key. */
export class FilesRefusedError extends Error {
  /** The server's code for the refusal: `operation_key_reused` for files other than the ones the key saved. */
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

/** An upload of files none of which makes a model on its own, such as a document or picture alone: refused, named. */
export class NothingStandsAloneError extends Error {}

/** How a set of files becomes models (the server's intake/plan.ts): one model, a model per folder, or one per file. */
export type PlanMode = "one" | "folder" | "files";
export type PlanCounts = { models: number; plates: number; supporting: number; pictures: number; skipped: number };
/** One model a plan makes: `name` null for the files at the top, which the way in names; `category` the folders
 *  above it; `root` its folder, each file's own folder in the model being its path under it. */
export type PlannedModel = { name: string | null; category: string[]; root: string; files: string[] };
export type UploadPlan = { models: PlannedModel[]; skipped: string[]; counts: PlanCounts };
/** The server's dry run of a set of paths: what each mode makes, the mode their shape proposes, and whether to ask. */
export type UploadDryRun = {
  default_mode: "one" | "folder";
  asks: boolean;
  /** The paths that make a model on their own, and those the server opens as an archive. */
  stand_alone: string[];
  archives: string[];
  plans: Record<PlanMode, UploadPlan>;
};
/** An archive staged on the server for its owner, with its files and the dry run over them. */
export type StagedArchive = UploadDryRun & {
  id: string;
  name: string;
  entries: { path: string; size: number; kind: ContentKind }[];
};
/** Where an archive's import is; `failed` names the files no model took. */
export type ArchiveImport = {
  state: "staged" | "importing" | "done" | "failed";
  processed: number;
  total: number;
  prints: Print[];
  failed: string[];
  error: { detail: string; code?: string } | null;
};

/** A zip the server won't make: more files, or more bytes, than a zip holds. */
export class ZipTooLargeError extends Error {
  constructor() {
    super("zip_too_large");
    this.name = "ZipTooLargeError";
  }
}

/** The model's page on another site: added by its owner, or by publishing the model there. */
export type SiteLink = {
  id: string;
  provider: string;
  url: string;
  added_by: "owner" | "publish";
  created_at: string;
};

/** Why the backend refused a link, by the code it gives: SITE_LINK_EXISTS, SITE_LINK_IS_SOURCE, SITE_LINK_LIMIT or
 *  NOT_A_MODEL_LINK. */
export class SiteLinkError extends Error {
  readonly code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.name = "SiteLinkError";
    this.code = code;
  }
}

export class PlateUploadOutcomeUnknownError extends Error {
  constructor(readonly originalError: unknown) {
    super(originalError instanceof Error ? originalError.message : "Plate upload outcome unknown");
    this.name = "PlateUploadOutcomeUnknownError";
  }
}

export class PlateUploadCapabilityError extends Error {
  constructor(cause: unknown) {
    super("Could not check plate upload retry support", { cause });
    this.name = "PlateUploadCapabilityError";
  }
}

export class UploadReceiptLookupError extends Error {
  constructor(cause: unknown) {
    super("Could not check upload receipts", { cause });
    this.name = "UploadReceiptLookupError";
  }
}

export type Print = {
  id: string;
  /** Rises with every change to the model: the model page shows an answer only when it isn't older (modelSnapshot). */
  revision?: number;
  /** Set on a model a tool brought: it can be opened, downloaded and printed, not edited or deleted. */
  tool_id?: string | null;
  name: string;
  title?: string | null;
  notes?: string | null;
  creator?: string | null;
  author?: Author | null;
  tags: string[];
  category_id?: string | null;
  category_name?: string | null;
  category_source?: "manual" | "rule" | "ai" | "legacy" | null;
  category_kind?: "category" | "folder" | null;
  /** Improved descriptions, on the detail page while the feature is on: a rewrite to review, and the description
   *  from before one was applied. */
  ai_description_suggestion?: { notes: string; created_at: string } | null;
  ai_description_original?: string | null;
  /** The description is an AI rewrite, not since edited or reverted; sent whether or not the feature is on. */
  description_by_ai?: boolean;
  /** A suggested description awaits review; on every model, unlike the suggestion itself. */
  ai_description_pending?: boolean;
  ai_suggestion?: {
    category_id: string;
    category_path: string;
    confidence: number;
    reason: string;
    model: string;
    created_at: string;
    /** Set when it's the category this provider's own maps to, rather than AI's answer. */
    provider?: string | null;
  } | null;
  created_at: string;
  storage_path?: string | null;
  plates: Plate[]; // ordered by position; empty for a model that stands on a script or CAD file (primary_file)
  preview_images: PreviewImage[]; // ordered by position; [0] is the default/main gallery image
  thumb_url?: string | null; // denormalized = plates[0].thumb_url
  thumb_generated?: boolean; // denormalized = plates[0].thumb_generated
  render_url?: string | null; // the first plate's render_url that isn't null
  own_colors?: boolean; // any plate carries colours of its own
  supporting_file_count: number;
  /** Its first plate; for a model with no plates its first script, else its first CAD file; null for a model of
   *  pictures alone. What its card shows without a picture, and what its main action is about. Absent from an older
   *  backend. */
  primary_file?: PrimaryFile | null;
  /** The files kept beside its plates, by name, on the detail fetch only (a list of models has the count). */
  supporting_files?: PrintFile[];
  /** The scripts it can be generated again from, out of the files kept beside it; empty for an ordinary model. */
  generator_scripts?: { id: string; filename: string; folder?: string | null }[];
  /** The source had a script for it but its creator chose not to share it: there is none to open, and that is
   *  why, which a model that simply never had one wouldn't explain. */
  generator_script_withheld?: boolean;
  // Optional: an older backend (published separately) doesn't send it.
  total_size?: number;
  prepared_print?: PreparedPrint | null;
  slicer_url?: string | null;
  slicer_filename?: string | null;
  view_count: number;
  print_count: number;
  /** While the model, unprinted, waits for its owner to say whether a download or slicer open got printed. */
  print_ask?: { at: string; kind: "download" | "slicer" } | null;
  is_favorite: boolean;
  source_provider?: string | null;
  source_url?: string | null;
  /** Null from list endpoints, which can't tell an images gap. */
  source_gaps?: SourceGap[] | null;
  /** Set on another user's model, from one of their public collections: whose it is. It can be opened, downloaded and
   *  copied, not changed. Null on the viewer's own. */
  owner?: UserCard | null;
  /** On another user's model: the viewer's own copy of it, once they have one. */
  library_copy_id?: string | null;
  /** On a copy of a partner instance's model, from the detail fetch: where it came from. */
  copied_from_remote?: RemoteOrigin | null;
  /** Its pages on other sites beside its source, oldest first, from the detail fetch. */
  site_links?: SiteLink[];
  /** The sites of its links, one per link in the order they were added: on a list's models, for their cards. */
  site_link_providers?: string[];
  /** From the detail fetch of a model with print profiles: reading them now would find something new, and one is
   *  already waiting or running. */
  profiles_pending?: boolean;
  profiles_filling?: boolean;
  /** Its licence: what its source lists, or what its owner picked. Null when nothing says; absent from an older
   *  backend. */
  license?: License | null;
  /** From the detail fetch: its source hasn't been read for its licence yet, and one is already waiting or running. */
  license_pending?: boolean;
  license_filling?: boolean;
  /** The last read of its source failed: its owner can retry. */
  license_failed?: boolean;
};

/** What a licence may allow: pass the files on unchanged, change them, use them commercially. */
export type LicenseAction = "share" | "remix" | "commercial";
export const LICENSE_ACTIONS: readonly LicenseAction[] = ["share", "remix", "commercial"];
export type LicenseMark = "cc" | "by" | "nc" | "sa" | "nd" | "zero" | "pd";
export type LicenseFamily = "cc" | "open" | "site" | "reserved";

/** One a model can have, as GET /licenses lists them. */
export type LicenseOption = {
  id: string;
  short: string;
  name: string;
  url: string | null;
  family: LicenseFamily;
  marks: LicenseMark[];
  allows: LicenseAction[];
  requires: { credit: boolean; same_license: boolean };
};

export type License = Omit<LicenseOption, "id" | "family"> & {
  id: string | null;
  /** Null for one Thingport doesn't know: its terms are all there is to go by. */
  family: LicenseFamily | null;
  /** The site's or creator's own words. */
  terms: string | null;
  /** "user": its owner picked it; "provider": its source lists it. */
  source: "provider" | "user";
  provider: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUploadId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isUploadPrint(value: unknown, printId: string): value is Print {
  return (
    isRecord(value) &&
    value.id === printId &&
    typeof value.name === "string" &&
    typeof value.created_at === "string" &&
    Number.isFinite(value.supporting_file_count) &&
    Number.isFinite(value.view_count) &&
    Number.isFinite(value.print_count) &&
    typeof value.is_favorite === "boolean" &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string") &&
    Array.isArray(value.preview_images) &&
    value.preview_images.every(
      (image: unknown) =>
        isRecord(image) && isUploadId(image.id) && Number.isFinite(image.position) && typeof image.url === "string",
    ) &&
    // None when only supporting files went in, to a model with no plates.
    Array.isArray(value.plates) &&
    value.plates.every(
      (plate: unknown) =>
        isRecord(plate) &&
        isUploadId(plate.id) &&
        plate.print_id === printId &&
        Number.isFinite(plate.position) &&
        typeof plate.filename === "string" &&
        typeof plate.mime === "string" &&
        Number.isFinite(plate.size) &&
        typeof plate.url === "string" &&
        // An older server sends no folder.
        (plate.folder === undefined || plate.folder === null || typeof plate.folder === "string"),
    )
  );
}

type UploadResultId = "plate_id" | "image_id";
type UploadReceipt<K extends UploadResultId> = { upload_id: string } & Record<K, string | null>;

async function getUploadResults<K extends UploadResultId>(
  printId: string,
  uploadIds: string[],
  resource: "plates" | "preview-images",
  resultId: K,
): Promise<{ print: Print; upload_results: UploadReceipt<K>[] } | null> {
  try {
    const res = await fetch(`${apiBase()}/print/${printId}/${resource}/upload-results`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ upload_ids: uploadIds }),
    });
    if (res.status === 404) return null;
    await assertOkWithMessage(res, "Could not check upload results");
    const body: unknown = await res.json();
    if (!isRecord(body) || !isUploadPrint(body.print, printId) || !Array.isArray(body.upload_results)) {
      throw new Error("The server returned an invalid upload receipt response");
    }
    const remaining = new Set(uploadIds);
    const receipts = body.upload_results;
    if (
      !receipts.every(
        (receipt: unknown): receipt is UploadReceipt<K> =>
          isRecord(receipt) &&
          isUploadId(receipt.upload_id) &&
          remaining.delete(receipt.upload_id) &&
          (receipt[resultId] === null || isUploadId(receipt[resultId])),
      )
    ) {
      throw new Error("The server returned invalid upload receipts");
    }
    return { print: body.print, upload_results: receipts };
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    throw new UploadReceiptLookupError(error);
  }
}

/** One batch of pictures, at most what the server holds in memory for one request. */
async function addPictureBatch(
  id: string,
  files: File[],
  uploadIds?: string[],
): Promise<{ print: Print; added_image_ids?: (string | null)[] }> {
  const fd = new FormData();
  for (const file of files) fd.append("files", file);
  for (const uploadId of uploadIds ?? []) fd.append("upload_ids", uploadId);
  const suffix = uploadIds ? "/idempotent" : "";
  const res = await fetch(`${apiBase()}/print/${id}/preview-images${suffix}`, {
    method: "POST",
    body: fd,
    headers: authHeaders(),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) throw new PrintApiError(await readErrorMessage(res, "Failed to add preview image"), res.status, null);
  const body: unknown = await res.json();
  if (!isRecord(body) || !isUploadPrint(body.print, id)) {
    throw new Error("The server returned an invalid print after the preview upload");
  }
  const ids = body.added_image_ids;
  // One slot per file sent, or none can be told apart from the next batch's.
  return Array.isArray(ids) &&
    ids.length === files.length &&
    ids.every((imageId: unknown) => imageId === null || isUploadId(imageId))
    ? { print: body.print, added_image_ids: ids }
    : { print: body.print };
}

/** What a rename's answer means, past a 401 and a 404, which each endpoint reads its own way. */
async function renamedPrint(res: Response, printId: string): Promise<{ print: Print }> {
  // A timeout at a proxy, or a server failure, may come after the names were saved.
  if (res.status === 408 || res.status >= 500) {
    throw new PlateRenameResponseError(new Error(await readErrorMessage(res, `HTTP ${res.status}`)));
  }
  if (!res.ok) {
    const { message, code } = await readCodedError(res, "");
    // The names are saved and a file couldn't move yet: the same rename again finishes it.
    if (code === "rename_unfinished") throw new PlateRenameResponseError(new Error(message));
    // Empty only when the answer couldn't be read at all.
    throw message ? new Error(message) : new PlateRenameResponseError();
  }
  try {
    const body: unknown = await res.json();
    if (isRecord(body) && isUploadPrint(body.print, printId)) return { print: body.print };
  } catch (error) {
    throw new PlateRenameResponseError(error);
  }
  throw new PlateRenameResponseError();
}

export type PrintLicense = {
  license: License | null;
  pending: boolean;
  filling: boolean;
  failed: boolean;
  /** The model's revision when this was read (Print.revision); missing from a server before revisions. */
  revision?: number;
};

export type ListPrintsResult = {
  items: Print[];
  hasMore: boolean;
  nextOffset?: number;
  /** Only sent when `limit` is. */
  total?: number;
};

export type UploadPrintsResult = {
  prints: Print[];
};

/** What "Fetch missing details" can fill from a model's source. */
export type SourceGap = "title" | "description" | "tags" | "creator" | "author" | "category" | "images";

export type FillGapsResult = {
  source_url: string;
  filled: SourceGap[];
  /** Still empty because the source has nothing for them either. */
  remaining: SourceGap[];
};

/** "relevance" ranks by how well a model matches `q`, as the search palette does. */
export type PrintSortMode = "newest" | "popular" | "relevance" | "name";

/** A site the library's models came from; `provider` is "thingport" for the ones uploaded here. */
export type PrintSource = { provider: string; model_count: number };

/** A batch rename whose outcome is unknown: its answer couldn't be read, or the server failed partway. The names may
 *  be saved with their files still to move; sending the same renames again finishes them. */
export class PlateRenameResponseError extends Error {
  constructor(cause?: unknown) {
    super("Could not confirm the file renames", { cause });
    this.name = "PlateRenameResponseError";
  }
}

/** At most this many pictures in one request: the server's limit, as it holds them in memory. */
export const PICTURE_UPLOAD_BATCH = 20;

/** A reorder whose answer couldn't be read: the order may be saved, and sending it again is the same reorder. */
export class PlateReorderResponseError extends Error {
  constructor(cause?: unknown) {
    super("Could not confirm the new file order", { cause });
    this.name = "PlateReorderResponseError";
  }
}

/** A reorder refused because another editor added or removed a plate since the list was read. Nothing moved. */
export class PlateSetChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlateSetChangedError";
  }
}

/** A batch rename refused because a plate it names, or their model, was removed meanwhile. Nothing was renamed. */
export class PlateRenameTargetGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlateRenameTargetGoneError";
  }
}

export class PrintApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "PrintApiError";
  }
}

/** Filters combine with AND. */
export type DownloadZipFilter = {
  print_ids?: string[];
  tag?: string;
  category_id?: string;
  collection_id?: string;
};

export type DownloadZipSummary = {
  count: number;
  size_bytes: number;
};

/** The most ids one bulk request (delete, favourite, an AI run) accepts. */
export const BULK_LIMIT = 500;

function bulkChunks(ids: string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += BULK_LIMIT) chunks.push(ids.slice(i, i + BULK_LIMIT));
  return chunks;
}

export type QualityIssueCode =
  | "unreadable"
  | "empty"
  | "missingParts"
  | "openEdges"
  | "nonManifoldEdges"
  | "flippedFaces"
  | "insideOut"
  | "fragments"
  | "tooSmall"
  | "tooLarge";
/** Critical: the print fails or comes out incomplete. Major: likely defects. Minor: slicers usually cope. */
export type QualitySeverity = "critical" | "major" | "minor";
export type QualityIssue = { code: QualityIssueCode; severity: QualitySeverity; count?: number };
export type FileQualityStatus = "unchecked" | "checking" | "good" | "issues" | "skipped";
export type FileQuality = {
  plate_id: string;
  filename: string;
  status: FileQualityStatus;
  issues: QualityIssue[];
  triangles: number | null;
  shells: number | null;
  size: [number, number, number] | null;
};
export type PrintQuality = {
  enabled: boolean;
  /** The most pressing file's state; "none" when the model has no file the check reads. */
  status: FileQualityStatus | "none";
  files: FileQuality[];
};

/** What a file is to its model. */
export type ModelFileRole = "plate" | "supporting" | "prepared";

/** One added file's answer (printsApi.addFiles). */
export type AddedFileResult =
  | { name: string; ok: true; id: string; filename: string; kind: ModelFileRole }
  | { name: string; ok: false; status: number; error: string; code?: string };

/** Whether a failure leaves it unknown whether the file was saved: a server error, a timeout (one a proxy answered
 *  too), or the same request's first try still under way, which can still save it. */
export function outcomeUnknown(failure: { status: number; code?: string | null }): boolean {
  return failure.status >= 500 || failure.status === 408 || failure.code === "operation_in_progress";
}

export const printsApi = {
  fileUrl: (rel: string) => {
    if (!rel) return rel;
    // A share link's own files: open to anyone, so the session has no business in the address.
    if (rel.startsWith("/s/")) return `${apiBase()}${rel}`;
    return appendTokenToUrl(`${apiBase()}${rel}`);
  },

  /** A plate's link as `slicer` opens it best (its adapted copy, or the plate itself), relative like `plate.url`, made
   *  for `printer` when given. They're in the path, not a query: OrcaSlicer names the file after everything past the
   *  URL's last slash. */
  adaptedPlateUrl: (plate: Pick<Plate, "url">, slicer: string, printer?: { id: string; nozzle: string } | null) =>
    plate.url.replace(/\/file\/([^/]+)$/, (_all, name: string) => {
      const forPrinter = printer ? `/${encodeURIComponent(printer.id)}/${encodeURIComponent(printer.nozzle)}` : "";
      return `/adapted/${encodeURIComponent(slicer)}${forPrinter}/${name}`;
    }),

  /** An absolute file URL for a slicer to download, with the session in the path rather than `?token=`: OrcaSlicer
   *  and its forks name the file after everything past the last slash, query string included. */
  slicerFileUrl: (rel: string) => {
    const token = readToken();
    const path = token ? `${apiBase()}/t/${encodeURIComponent(token)}${rel}` : `${apiBase()}${rel}`;
    return new URL(path, window.location.origin).toString();
  },

  list: async (
    params: {
      q?: string;
      tags?: string[];
      category_id?: string | string[];
      collection_id?: string;
      author_id?: string;
      /** Only the models that came with a script they can be generated from again. */
      generative?: boolean;
      /** Sites to leave out, by provider id ("thingport" for the ones uploaded here). Named as what to hide, so a
       *  site the library gains later is listed from the start. */
      hide_providers?: string[];
      /** Only models whose licence allows every one of these. */
      license_allows?: LicenseAction[];
      /** Only models with a licence. */
      licensed?: boolean;
      /** true: only the printed models; false: only the ones never printed; left out: both. */
      printed?: boolean;
      order_by?: PrintSortMode;
      order_direction?: SortDirection;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<ListPrintsResult> => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.tags && params.tags.length) qs.set("tags", params.tags.join(","));
    if (params.generative) qs.set("generative", "1");
    if (params.hide_providers?.length) qs.set("hide_providers", params.hide_providers.join(","));
    if (params.license_allows?.length) qs.set("license_allows", params.license_allows.join(","));
    if (params.licensed) qs.set("licensed", "1");
    if (params.printed !== undefined) qs.set("printed", params.printed ? "1" : "0");
    if (params.category_id && params.category_id.length) {
      qs.set("category_id", Array.isArray(params.category_id) ? params.category_id.join(",") : params.category_id);
    }
    if (params.collection_id) qs.set("collection_id", params.collection_id);
    if (params.author_id) qs.set("author_id", params.author_id);
    if (params.order_by) qs.set("orderBy", params.order_by);
    if (params.order_direction) qs.set("orderDirection", params.order_direction);
    if (typeof params.limit === "number") qs.set("limit", String(params.limit));
    if (typeof params.offset === "number") qs.set("offset", String(params.offset));
    const res = await fetch(`${apiBase()}/prints?${qs.toString()}`, {
      headers: authHeaders(),
    });
    assertOk(res, "Failed to list prints");
    const items = await res.json();
    const hasMore = (res.headers.get("X-Has-More") || "").toLowerCase() === "true";
    const nextOffsetRaw = res.headers.get("X-Next-Offset");
    const nextOffset = nextOffsetRaw ? Number(nextOffsetRaw) : undefined;
    const totalRaw = res.headers.get("X-Total-Count");
    const total = totalRaw ? Number(totalRaw) : undefined;
    return { items, hasMore, nextOffset, total };
  },

  /** The sites the library's models came from, most models first, for the listing's source filter. */
  sources: async (): Promise<PrintSource[]> => {
    const res = await fetch(`${apiBase()}/prints/sources`, { headers: authHeaders() });
    assertOk(res, "Failed to list sources");
    return res.json();
  },

  get: async (id: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to load model");
    return res.json();
  },

  getQuality: async (id: string): Promise<PrintQuality> => {
    const res = await fetch(`${apiBase()}/print/${id}/quality`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to load the quality check");
    return res.json();
  },

  /** Starts checking the files not checked yet; returns at once with them "checking". */
  startQuality: async (id: string): Promise<PrintQuality> => {
    const res = await fetch(`${apiBase()}/print/${id}/quality`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to start the quality check");
    return res.json();
  },

  getLicense: async (id: string): Promise<PrintLicense> => {
    const res = await fetch(`${apiBase()}/print/${id}/license`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to load the licence");
    return res.json();
  },

  /** Starts reading the model's licence from its source; returns at once, `filling` while it runs. */
  /** `retry` reads it now even when a read failed a moment ago. */
  fillLicense: async (id: string, opts: { retry?: boolean } = {}): Promise<PrintLicense> => {
    const res = await fetch(`${apiBase()}/print/${id}/license/fill`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(opts.retry ? { retry: true } : {}),
    });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to read the licence");
    return res.json();
  },

  /** The licences an owner can pick for a model. */
  listLicenses: async (): Promise<LicenseOption[]> => {
    const res = await fetch(`${apiBase()}/licenses`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to load the licences");
    return res.json();
  },

  getProfiles: async (id: string): Promise<PrintProfiles> => {
    const res = await fetch(`${apiBase()}/print/${id}/profiles`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to load the print profiles");
    return res.json();
  },

  /** Starts reading what's missing of the model's print profiles; returns at once, `filling` while it runs. */
  fillProfiles: async (id: string): Promise<PrintProfiles> => {
    const res = await fetch(`${apiBase()}/print/${id}/profiles/fill`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    assertOk(res, "Failed to read the print profiles");
    return res.json();
  },

  listTags: async (
    params: {
      q?: string;
      tags?: string[];
      category_id?: string;
    } = {},
  ): Promise<string[]> => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.tags && params.tags.length) qs.set("tags", params.tags.join(","));
    if (params.category_id) qs.set("category_id", params.category_id);
    const res = await fetch(`${apiBase()}/tags?${qs.toString()}`, {
      headers: authHeaders(),
    });
    assertOk(res, "Failed to list tags");
    return res.json();
  },

  upload: async (
    files: File[],
    opts: {
      title?: string;
      notes?: string;
      tags?: string[];
      category_id?: string;
      mode?: "separate" | "multiplate";
      /** False for each request of a batch; the batch sends one summary (uploadSummary) instead. */
      notify?: boolean;
      /** What the notification calls it: a model the customizer generated, or one a tool built. Left out for
       *  files the user picked, which is what "uploaded" describes. */
      origin?: "generated" | "created";
      /** The tool that built it (origin "created"), by slug: kept on the model as what made it. */
      createdWithTool?: string;
      /** The model's name, for a model of a folder's files. */
      name?: string;
      /** Each file's folder in the model, in the order of `files` (null at its top). */
      folders?: (string | null)[];
    } = {},
  ): Promise<UploadPrintsResult> => {
    const fd = new FormData();
    for (const file of files) {
      fd.append("files", file);
    }
    if (opts.name) fd.set("name", opts.name);
    if (opts.folders?.some(Boolean)) fd.set("folders", JSON.stringify(opts.folders));
    if (opts.title) fd.set("title", opts.title);
    if (opts.notes) fd.set("notes", opts.notes);
    if (opts.tags && opts.tags.length) fd.set("tags", opts.tags.join(","));
    if (opts.category_id) fd.set("category_id", opts.category_id);
    if (opts.mode && files.length > 1) fd.set("mode", opts.mode);
    if (opts.notify === false) fd.set("notify", "false");
    if (opts.origin) fd.set("origin", opts.origin);
    if (opts.createdWithTool) fd.set("created_with_tool", opts.createdWithTool);
    const res = await fetch(`${apiBase()}/upload`, {
      method: "POST",
      body: fd,
      headers: authHeaders(),
    });
    if (res.status === 401) {
      throw new UnauthorizedError();
    }
    if (!res.ok) {
      const { message, code } = await readCodedError(res, "Upload failed");
      throw code === "nothing_stands_alone" ? new NothingStandsAloneError(message) : new Error(message);
    }
    // A model a tool made counts towards its achievement.
    if (opts.createdWithTool) requestAchievementCheck();
    return res.json();
  },

  addPlates: async (
    printId: string,
    files: File[],
  ): Promise<{
    print: Print;
    added_plate_ids?: string[];
    /** The files that couldn't go in while others did (a scene's, or a supporting file that couldn't be saved). */
    failed?: { name: string; status: number; error: string; code?: string }[];
  }> => {
    const fd = new FormData();
    for (const file of files) {
      fd.append("files", file);
    }
    let res: Response;
    try {
      res = await fetch(`${apiBase()}/print/${printId}/plates`, {
        method: "POST",
        body: fd,
        headers: authHeaders(),
      });
    } catch (error) {
      throw new PlateUploadOutcomeUnknownError(error);
    }
    if (res.status === 401) {
      throw new UnauthorizedError();
    }
    if (!res.ok) {
      const message = await readErrorMessage(res, "Failed to add plate");
      const error = new Error(message);
      // The backend may have started saving the batch, or a conflict may refer to an earlier attempt still running.
      if (res.status === 408 || res.status === 409 || res.status >= 500) {
        throw new PlateUploadOutcomeUnknownError(error);
      }
      throw error;
    }
    try {
      const body: unknown = await res.json();
      if (!isRecord(body) || !isUploadPrint(body.print, printId)) {
        throw new Error("The server returned an invalid print after the plate upload");
      }
      const ids = body.added_plate_ids;
      if (ids !== undefined && (!Array.isArray(ids) || !ids.every(isUploadId))) {
        throw new Error("The server returned invalid plate upload IDs");
      }
      const failed = body.failed;
      type Failure = { name: string; status: number; error: string; code?: string | null };
      const isFailure = (one: unknown): one is Failure =>
        isRecord(one) &&
        typeof one.name === "string" &&
        typeof one.status === "number" &&
        typeof one.error === "string" &&
        (one.code === undefined || one.code === null || typeof one.code === "string");
      if (failed !== undefined && (!Array.isArray(failed) || !failed.every(isFailure))) {
        throw new Error("The server returned invalid failed files");
      }
      return {
        print: body.print,
        ...(ids === undefined ? {} : { added_plate_ids: ids }),
        // A code the server sent as null is left out, as one it didn't send.
        ...(failed?.length
          ? {
              failed: failed.map(({ name, status, error, code }) => ({
                name,
                status,
                error,
                ...(typeof code === "string" ? { code } : {}),
              })),
            }
          : {}),
      };
    } catch (error) {
      throw new PlateUploadOutcomeUnknownError(error);
    }
  },

  supportsIdempotentPlateUploads: async (printId: string): Promise<boolean> => {
    try {
      const res = await fetch(`${apiBase()}/print/${printId}/plates/upload-idempotency`, {
        headers: authHeaders(),
        cache: "no-store",
      });
      if (res.status === 404) return false;
      await assertOkWithMessage(res, `HTTP ${res.status}`);
      const body: unknown = await res.json();
      if (typeof body === "object" && body !== null && "supported" in body && body.supported === true) return true;
      throw new Error("The server returned an invalid plate upload capability");
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      throw new PlateUploadCapabilityError(error);
    }
  },

  getPlateUploadResults: (printId: string, uploadIds: string[]) =>
    getUploadResults(printId, uploadIds, "plates", "plate_id"),

  deletePlate: async (printId: string, plateId: string): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/plates/${plateId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) {
      throw new UnauthorizedError();
    }
    if (res.status === 409) {
      throw new LastPlateError(await readErrorMessage(res, "Cannot remove the only remaining plate."));
    }
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "Failed to remove plate"));
    }
    return res.json();
  },

  reorderPlates: async (printId: string, plateIds: string[]): Promise<{ print?: Print }> => {
    let res: Response;
    try {
      res = await fetch(`${apiBase()}/print/${printId}/plates/reorder`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ plate_ids: plateIds }),
      });
    } catch (error) {
      // No answer: the order may be saved.
      throw new PlateReorderResponseError(error);
    }
    if (res.status === 401) throw new UnauthorizedError();
    // A timeout, or a failure the server met after saving the order (reading the print facts again).
    if (res.status === 408 || res.status >= 500) {
      throw new PlateReorderResponseError(new Error(await readErrorMessage(res, `HTTP ${res.status}`)));
    }
    if (!res.ok) {
      const { message, code } = await readCodedError(res, "Failed to reorder plates");
      throw code === "plate_set_changed" ? new PlateSetChangedError(message) : new Error(message);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (error) {
      throw new PlateReorderResponseError(error);
    }
    if (!isRecord(body)) throw new PlateReorderResponseError();
    // An older server answers without the model.
    if (body.print === undefined) return {};
    if (!isUploadPrint(body.print, printId)) throw new PlateReorderResponseError();
    return { print: body.print };
  },

  renamePlate: async (printId: string, plateId: string, filename: string): Promise<{ print: Print }> => {
    let res: Response;
    try {
      res = await fetch(`${apiBase()}/print/${printId}/plate/${plateId}/rename`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ filename }),
      });
    } catch (error) {
      throw new PlateRenameResponseError(error);
    }
    if (res.status === 401) throw new UnauthorizedError();
    // The plate or its model is gone, on any server: nothing was renamed.
    if (res.status === 404) throw new PlateRenameTargetGoneError(await readErrorMessage(res, "Plate not found"));
    return renamedPrint(res, printId);
  },

  renamePlates: async (
    printId: string,
    renames: { plate_id: string; filename: string }[],
  ): Promise<{ print: Print } | null> => {
    let res: Response;
    try {
      res = await fetch(`${apiBase()}/print/${printId}/plates/rename`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ renames }),
      });
    } catch (error) {
      throw new PlateRenameResponseError(error);
    }
    if (res.status === 401) throw new UnauthorizedError();
    // Only an older server's catch-all 404 comes without a code; a gone plate or model has one.
    if (res.status === 404) {
      const { message, code } = await readCodedError(res, "");
      if (!code) return null;
      throw new PlateRenameTargetGoneError(message);
    }
    return renamedPrint(res, printId);
  },

  setTags: async (id: string, tags: string[]) => {
    const res = await fetch(`${apiBase()}/print/${id}/tags`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ tags }),
    });
    assertOk(res, "Tag update failed");
    return res.json();
  },

  /** The server's dry run of how these paths become models (POST /upload/plan): nothing is stored. `sizes`, in the
   *  order of `paths`, tell a picture the gallery takes from one too big for it. */
  planUpload: async (paths: string[], sizes?: number[]): Promise<UploadDryRun> => {
    const res = await fetch(`${apiBase()}/upload/plan`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ paths, sizes }),
    });
    await assertOkWithMessage(res, "Couldn't plan the upload");
    return res.json();
  },

  /** Sends a zip or tar to be read on the server: its files and the dry run over them come back. */
  stageArchive: async (file: File): Promise<StagedArchive> => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${apiBase()}/upload/archive`, { method: "POST", body: fd, headers: authHeaders() });
    await assertOkWithMessage(res, "Couldn't read the archive");
    return res.json();
  },

  /** Starts importing a staged archive's picked files as `mode` makes them; archiveImport says how it's going. */
  importArchive: async (
    id: string,
    body: { entries: string[]; mode: PlanMode; category_id?: string | null },
  ): Promise<void> => {
    const res = await fetch(`${apiBase()}/upload/archive/${encodeURIComponent(id)}/import`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    await assertOkWithMessage(res, "Couldn't import the archive");
  },

  archiveImport: async (id: string): Promise<ArchiveImport> => {
    const res = await fetch(`${apiBase()}/upload/archive/${encodeURIComponent(id)}`, { headers: authHeaders() });
    await assertOkWithMessage(res, "Couldn't check the import");
    return res.json();
  },

  /** Lets a staged archive go, unimported. Best-effort. */
  dropArchive: async (id: string): Promise<void> => {
    await fetch(`${apiBase()}/upload/archive/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: authHeaders(),
    }).catch(() => undefined);
  },

  /** One notification for a batch uploaded one request at a time. Best-effort. */
  uploadSummary: async (printIds: string[], failed: string[]): Promise<void> => {
    const res = await fetch(`${apiBase()}/upload/summary`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ print_ids: printIds, failed }),
    });
    assertOk(res, "Failed to record the upload");
  },

  uploadGeneratedThumbnail: async (plateId: string, image: Blob): Promise<Print> => {
    const body = new FormData();
    body.set("file", image, "thumbnail.png");
    const res = await fetch(`${apiBase()}/plate/${plateId}/thumbnail-generated`, {
      method: "POST",
      headers: authHeaders(),
      body,
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "Failed to save generated thumbnail"));
    }
    return res.json();
  },

  listFiles: async (id: string): Promise<PrintFile[]> => {
    const res = await fetch(`${apiBase()}/print/${id}/files`, { headers: authHeaders() });
    assertOk(res, "Failed to load supporting files");
    return res.json();
  },

  /** One supporting file as text, for the generator script the customizer runs. */
  supportingText: async (printId: string, fileId: string): Promise<string> => {
    const res = await fetch(`${apiBase()}/print/${printId}/files/${fileId}`, { headers: authHeaders() });
    assertOk(res, "Failed to read the script");
    return res.text();
  },

  /** Adds files to a model, each going where its kind says unless `as` says otherwise, and each answered on its own.
   *  `opId`: the request's own key. Sent again with the same files in the same order (each file is keyed by its place,
   *  so never only the ones that failed), it answers with what the first one saved while its receipts are kept (a
   *  plate's with its model, a file's 7 days), and tries again the files it couldn't store. A .gltf scene is packed
   *  again first: one saved before that can't be packed now answers with that error, still saved. */
  addFiles: async (
    printId: string,
    files: File[],
    options: { as?: "plate" | "supporting"; opId?: string } = {},
  ): Promise<{
    /** The model after the files went in; absent, with `print_error`, when it couldn't be read after them. */
    print?: Print;
    print_error?: string;
    results: AddedFileResult[];
  }> => {
    const body = new FormData();
    if (options.opId) body.set("op_id", options.opId);
    if (options.as) body.set("as", options.as);
    for (const file of files) body.append("files", file, file.name);
    const res = await fetch(`${apiBase()}/print/${printId}/files`, { method: "POST", headers: authHeaders(), body });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      // A refusal saved none of them this time; an unknown outcome says nothing either way. A 409 whose body can't be read could
      // be a first try still under way, which can still save them: not called a refusal.
      const readable = await res
        .clone()
        .json()
        .then(
          (parsed: unknown) => typeof parsed === "object" && parsed !== null,
          () => false,
        );
      const { message, code } = await readCodedError(res, "Failed to add files");
      const unknown = outcomeUnknown({ status: res.status, code }) || (res.status === 409 && !readable);
      throw unknown ? new Error(message) : new FilesRefusedError(message, code);
    }
    return res.json();
  },

  /** Renames one of a model's files or changes what it is to the model: a plate, a supporting file or its prepared
   *  print. A file that changes between plate and file comes back with a new id. */
  changeFile: async (
    printId: string,
    fileId: string,
    change: { name?: string; role?: ModelFileRole },
  ): Promise<{
    /** The model after the change; absent, with `print_error`, when it couldn't be read after it. */
    print?: Print;
    print_error?: string;
    file: { id: string; filename: string; kind: ModelFileRole };
  }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/files/${fileId}`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(change),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      // With its code: a rename saved whose file couldn't be moved yet (`rename_unfinished`) is sent again, not refused.
      const { message, code } = await readCodedError(res, "Failed to change the file");
      throw new PrintApiError(message, res.status, code);
    }
    return res.json();
  },

  /** Fetches the model's missing supporting files again from the site that gave them, each into its own entry: those
   *  `fileIds` names, else all of them. `left` says which didn't come back, and why; `print_error` stands in for
   *  `print` when the model couldn't be read after it. */
  restoreMissingFiles: async (
    printId: string,
    fileIds?: string[],
  ): Promise<{
    restored: string[];
    left: { name: string; reason: SkipReason; size: number | null }[];
    /** They come with Thingport Grab's next visit to the model's site instead. */
    waiting?: boolean;
    print?: Print;
    print_error?: string;
  }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/files/missing/restore`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(fileIds ? { file_ids: fileIds } : {}),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to restore the missing files"));
    return res.json();
  },

  /** Removes the entries of the model's supporting files that are missing: those `fileIds` names, else all of them;
   *  `print_error` stands in for `print` when the model couldn't be read after it. */
  removeMissingFiles: async (
    printId: string,
    fileIds?: string[],
  ): Promise<{ removed: string[]; print?: Print; print_error?: string }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/files/missing/remove`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(fileIds ? { file_ids: fileIds } : {}),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to remove the missing entries"));
    return res.json();
  },

  /** Removes one of a model's supporting files. */
  deleteFile: async (printId: string, fileId: string): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/files/${fileId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to remove the file"));
    return res.json();
  },

  /** Removes the model's prepared print, when it's a file of its own. */
  deletePreparedPrint: async (printId: string): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/prepared-print`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to remove the file"));
    return res.json();
  },

  updateMeta: async (
    id: string,
    payload: {
      name?: string | null;
      title?: string | null;
      notes?: string | null;
      creator?: string | null;
      /** A licence id, "source" for what its source lists, or null for none (a model with no source). */
      license?: string | null;
    },
  ) => {
    const res = await fetch(`${apiBase()}/print/${id}/meta`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "Metadata update failed"));
    }
    return res.json();
  },

  /** Queues the model for AI categorization; the outcome arrives as a notification. */
  recategorize: async (id: string, force = false): Promise<void> => {
    const res = await fetch(`${apiBase()}/print/${id}/recategorize`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ force, background: true }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const { message, code } = await readCodedError(res, `AI recategorization failed (${res.status})`);
      throw new PrintApiError(message, res.status, code);
    }
  },

  fillGaps: async (id: string): Promise<FillGapsResult> => {
    const res = await fetch(`${apiBase()}/print/${id}/fill-gaps`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "Filling in missing details failed"));
    }
    return res.json();
  },

  /** Adds the model's page on another site; nothing is fetched from it. */
  addSiteLink: async (id: string, url: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/site-links`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ url }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const { message, code } = await readCodedError(res, "Adding the link failed");
      throw new SiteLinkError(message, code);
    }
    return ((await res.json()) as { print: Print }).print;
  },

  removeSiteLink: async (id: string, linkId: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/site-links/${linkId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Removing the link failed"));
    return ((await res.json()) as { print: Print }).print;
  },

  /** The linked model, and the ids of the site links the link took out (the page now its source). */
  /** `removedSiteLinks`: the links the source took out; missing from a server before it named them. */
  linkSource: async (id: string, url: string): Promise<{ print: Print; removedSiteLinks?: string[] }> => {
    const res = await fetch(`${apiBase()}/print/${id}/link-source`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ url }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Linking this model failed"));
    const body = (await res.json()) as { print: Print; removed_site_links?: string[] };
    return { print: body.print, removedSiteLinks: body.removed_site_links };
  },

  delete: async (id: string) => {
    const res = await fetch(`${apiBase()}/print/${id}`, { method: "DELETE", headers: authHeaders() });
    assertOk(res, "Delete print failed");
    return res.json();
  },

  /** Each model on its own: the ones that fail are counted, the rest are still deleted. */
  bulkDelete: async (ids: string[]): Promise<{ deleted: string[]; failed: number }> => {
    const result = { deleted: [] as string[], failed: 0 };
    for (const chunk of bulkChunks(ids)) {
      const res = await fetch(`${apiBase()}/prints/delete`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ print_ids: chunk }),
      });
      if (res.status === 401) throw new UnauthorizedError();
      if (!res.ok) throw new Error(await readErrorMessage(res, "Delete failed"));
      const part = (await res.json()) as { deleted: string[]; failed: number };
      result.deleted.push(...part.deleted);
      result.failed += part.failed;
    }
    return result;
  },

  /** Moves the others' files, pictures and descriptions into `primaryId` and deletes them. `print` is null when the
   *  merge went through but the model couldn't be read back. */
  merge: async (primaryId: string, ids: string[]): Promise<{ print: Print | null; merged_ids: string[] }> => {
    const res = await fetch(`${apiBase()}/prints/merge`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ primary_id: primaryId, ids }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Merge failed"));
    return res.json();
  },

  /** Each model on its own: imported ones are skipped, ones that fail are counted, the rest still get the category. A
   *  batch failing after an earlier one went through counts what's left as failed, so the grid isn't left stale. */
  bulkAssignCategory: async (
    ids: string[],
    categoryId: string,
  ): Promise<{ prints: Print[]; skipped: number; failed: number }> => {
    const result = { prints: [] as Print[], skipped: 0, failed: 0 };
    let left = ids.length;
    for (const chunk of bulkChunks(ids)) {
      try {
        const res = await fetch(`${apiBase()}/prints/category`, {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ print_ids: chunk, category_id: categoryId }),
        });
        if (res.status === 401) throw new UnauthorizedError();
        if (!res.ok) throw new Error(await readErrorMessage(res, "Category update failed"));
        const part = (await res.json()) as { prints: Print[]; skipped: number; failed: number };
        result.prints.push(...part.prints);
        result.skipped += part.skipped;
        result.failed += part.failed;
        left -= chunk.length;
      } catch (err) {
        if (!result.prints.length || err instanceof UnauthorizedError) throw err;
        console.error(err);
        return { ...result, failed: result.failed + left };
      }
    }
    return result;
  },

  bulkFavorite: async (ids: string[], favorite: boolean): Promise<Print[]> => {
    const prints: Print[] = [];
    for (const chunk of bulkChunks(ids)) {
      const res = await fetch(`${apiBase()}/prints/favorite`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ print_ids: chunk, favorite }),
      });
      if (res.status === 401) throw new UnauthorizedError();
      if (!res.ok)
        throw new Error(await readErrorMessage(res, favorite ? "Failed to favorite" : "Failed to unfavorite"));
      prints.push(...((await res.json()) as { prints: Print[] }).prints);
    }
    return prints;
  },

  /** Adds `add` to and takes `remove` off every model; answers the models and how many changed. A batch failing
   *  after an earlier one went through answers what did, with `partial` set, so the grid isn't left stale. */
  bulkEditTags: async (
    ids: string[],
    tags: { add: string[]; remove: string[] },
  ): Promise<{ prints: Print[]; changed: number; partial: boolean }> => {
    const result = { prints: [] as Print[], changed: 0, partial: false };
    for (const chunk of bulkChunks(ids)) {
      try {
        const res = await fetch(`${apiBase()}/prints/tags`, {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ print_ids: chunk, ...tags }),
        });
        if (res.status === 401) throw new UnauthorizedError();
        if (!res.ok) throw new Error(await readErrorMessage(res, "Tag update failed"));
        const part = (await res.json()) as { prints: Print[]; changed: number };
        result.prints.push(...part.prints);
        result.changed += part.changed;
      } catch (err) {
        if (!result.prints.length || err instanceof UnauthorizedError) throw err;
        console.error(err);
        return { ...result, partial: true };
      }
    }
    return result;
  },

  updateCategory: async (id: string, category_id: string | null) => {
    const res = await fetch(`${apiBase()}/print/${id}/category`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ category_id }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "Category update failed"));
    }
    return res.json();
  },

  resetAuthor: async (id: string): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${id}/author-reset`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to reset author"));
    return res.json();
  },

  /** `onBatchStored` is called after each batch the server stored, with how many of the files are stored so far, so a
   *  later batch's failure can be told apart from one that stored nothing. */
  addPreviewImages: async (
    id: string,
    files: File[],
    uploadIds?: string[],
    /** After each batch: how many files are stored by then, and that batch's answer. */
    onBatchStored?: (storedFiles: number, landed: { print: Print; added_image_ids?: (string | null)[] }) => void,
  ): Promise<{ print: Print; added_image_ids?: (string | null)[] }> => {
    // In batches the server holds in memory; ids come back in the files' order, and a batch that fails stops the rest.
    let last: { print: Print; added_image_ids?: (string | null)[] } | undefined;
    const added: (string | null)[] = [];
    let aligned = true;
    let keyed = Boolean(uploadIds);
    for (let at = 0; at < files.length || !last; at += PICTURE_UPLOAD_BATCH) {
      const batch = files.slice(at, at + PICTURE_UPLOAD_BATCH);
      try {
        last = await addPictureBatch(id, batch, keyed ? uploadIds?.slice(at, at + PICTURE_UPLOAD_BATCH) : undefined);
      } catch (error) {
        // A server from before keyed pictures (1.8.0 and older) has no such route: a 404 while the model is still
        // there. Nothing went in, so these and the rest go to the plain route, never their keys with them; there a
        // retry can't be told from a new picture, so one whose answer was lost may be stored twice.
        const routeMissing =
          keyed &&
          error instanceof PrintApiError &&
          error.status === 404 &&
          (await printsApi.get(id).then(
            () => true,
            () => false,
          ));
        if (!routeMissing) throw error;
        keyed = false;
        last = await addPictureBatch(id, batch);
      }
      onBatchStored?.(Math.min(at + PICTURE_UPLOAD_BATCH, files.length), last);
      if (last.added_image_ids) added.push(...last.added_image_ids);
      else aligned = false;
    }
    return aligned ? { print: last.print, added_image_ids: added } : { print: last.print };
  },

  getPreviewUploadResults: (printId: string, uploadIds: string[]) =>
    getUploadResults(printId, uploadIds, "preview-images", "image_id"),

  deletePreviewImage: async (printId: string, imageId: string): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/preview-images/${imageId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const { message, code } = await readCodedError(res, "Failed to remove preview image");
      throw new PrintApiError(message, res.status, code);
    }
    return res.json();
  },

  reorderPreviewImages: async (id: string, imageIds: string[]): Promise<{ print: Print }> => {
    const res = await fetch(`${apiBase()}/print/${id}/preview-images/reorder`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ image_ids: imageIds }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to reorder preview images"));
    return res.json();
  },

  /** `folder`: only the files in that folder of the models (Plate.folder) and the folders in it. */
  downloadZip: async (opts: DownloadZipFilter & { filename?: string; folder?: string }) => {
    const res = await fetch(`${apiBase()}/download/zip`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(opts),
    });
    if (res.status === 413) {
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      if (body?.code === "zip_too_large") throw new ZipTooLargeError();
    }
    assertOk(res, "Download failed");
    return res;
  },

  /** An upper-bound size estimate, computed without building the zip. */
  downloadZipSummary: async (filter: DownloadZipFilter): Promise<DownloadZipSummary> => {
    const res = await fetch(`${apiBase()}/download/zip/summary`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(filter),
    });
    assertOk(res, "Failed to estimate download size");
    return res.json();
  },

  /** The printers and filaments of the user's latest records, newest first. */
  recentPrintRecords: async (): Promise<RecentPrintRecords> => {
    const res = await fetch(`${apiBase()}/print-records/recent`, { headers: authHeaders() });
    assertOk(res, "Failed to load recent prints");
    return res.json();
  },
  printRecords: async (id: string): Promise<PrintRecord[]> => {
    const res = await fetch(`${apiBase()}/print/${id}/print-records`, { headers: authHeaders() });
    assertOk(res, "Failed to load print history");
    return res.json();
  },
  /** The model as it is now, and the new record's id (null from a server that doesn't say). */
  recordPrint: async (id: string, input: PrintRecordInput): Promise<{ print: Print; recordId: string | null }> => {
    const res = await fetch(`${apiBase()}/print/${id}/print-records`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(input),
    });
    assertOk(res, "Failed to record print");
    return { print: await res.json(), recordId: recordIdFromLocation(res.headers.get("Location")) };
  },
  /** Replaces every field of one record; the model's count follows its copies. */
  updatePrintRecord: async (id: string, recordId: string, input: PrintRecordInput): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/print-records/${recordId}`, {
      method: "PUT",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(input),
    });
    assertOk(res, "Failed to save print record");
    return res.json();
  },
  removePrintRecord: async (id: string, recordId: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/print-records/${recordId}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    assertOk(res, "Failed to remove print record");
    return res.json();
  },

  /** "No" to the model page's "Did you print it?": not asked again until the next download or slicer open. `at` is
   *  the question's own time, so a newer download's question stays. */
  dismissPrintAsk: async (id: string, at: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/print-ask?at=${encodeURIComponent(at)}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    assertOk(res, "Failed to answer");
    return res.json();
  },

  /** Records the download or slicer open as activity (it isn't a print), and asks whether an unprinted model got
   *  printed; returns the print. */
  recordDownload: async (id: string, kind: "download" | "slicer" = "download"): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/download`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ kind }),
    });
    assertOk(res, "Failed to record download");
    // A download counts towards an achievement; opening it in a slicer doesn't.
    if (kind === "download") requestAchievementCheck();
    return res.json();
  },

  /** Starts preparing the copy of a plate `slicer` gets (the model page's "Open adapted in <slicer>") if needed; poll
   *  until "ready". "original" when the slicer opens the plate itself as well as it can. */
  /** `printer` makes the copy for one of the user's printers, as the adapted link with it does. */
  adaptPlate: async (
    printId: string,
    plateId: string,
    slicer: string,
    printer?: { id: string; nozzle: string } | null,
  ): Promise<{ status: AdaptStatus }> => {
    const res = await fetch(`${apiBase()}/print/${printId}/plate/${plateId}/adapt`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(printer ? { slicer, printer: { id: printer.id, nozzle: printer.nozzle } } : { slicer }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to prepare the adapted file"));
    return res.json();
  },

  favorite: async (id: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/favorite`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to favorite"));
    return res.json();
  },

  unfavorite: async (id: string): Promise<Print> => {
    const res = await fetch(`${apiBase()}/print/${id}/favorite`, { method: "DELETE", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to unfavorite"));
    return res.json();
  },
};

export type PrintRecordInput = {
  printedOn: string;
  quantity: number;
  /** As typed; for a catalogue printer the server names it from the catalogue. */
  printer: string;
  printerId?: string | null;
  filament: string;
  /** "#RRGGBB". */
  filamentColor?: string | null;
  notes: string;
};
export type PrintRecord = Required<PrintRecordInput> & { id: string; createdAt: string };
/** The record id at the end of a new record's Location ("/api/print/{id}/print-records/{recordId}"). */
export function recordIdFromLocation(location: string | null): string | null {
  const match = /\/print-records\/([^/?#]+)$/.exec(location ?? "");
  return match ? decodeURIComponent(match[1]) : null;
}

export type RecentPrintRecords = { printerIds: string[]; filaments: { name: string; color: string | null }[] };
