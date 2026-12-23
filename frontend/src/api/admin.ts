import { authHeaders } from "../utils/auth";
import { apiBase, assertOk, readCodedError, readErrorMessage, UnauthorizedError } from "./client";
import { saveResponseToDisk } from "../utils/downloadResponse";
import type { ImportJob } from "./imports";
import type { ProviderId } from "../providers/index.generated";

export type AdminUser = {
  id: string;
  email: string;
  display_name: string;
  role: "ADMIN" | "MEMBER";
  /** The first admin: may manage other admins, and can't be demoted or deleted. */
  is_owner: boolean;
  /** What the viewing admin may do to this user; the server enforces the same. */
  can_promote: boolean;
  can_demote: boolean;
  can_delete: boolean;
  can_delete_models: boolean;
  /** Their own models, which deleting them takes: a tool's aren't counted. */
  print_count: number;
  collection_count: number;
  makerworld_connected: boolean;
  /** How they can sign in: a password, and the single sign-on providers they've connected. */
  sign_in: { password: boolean; providers: Array<{ name: string; enabled: boolean }> };
  created_at: string;
};

export type HealthComponent =
  "database" | "storage" | "memory" | "internet" | "flaresolverr" | ProviderId | "grab" | "ai" | "smtp";
export type HealthStatus = "ok" | "warning" | "error" | "not_configured";

export type HealthResult = {
  component: HealthComponent;
  status: HealthStatus;
  /** What was found, e.g. "unreachable" or "low_space", for the page to explain. */
  code: string;
  /** The component's own error, as it gave it. */
  detail: string | null;
  facts: Record<string, string | number | null>;
  latency_ms: number | null;
  checked_at: string;
};

export type HealthReport = {
  /** By importance; a result is null until that component is first tested. */
  components: { component: HealthComponent; result: HealthResult | null }[];
  full_checked_at: string | null;
};

export type LogAction =
  | "user_logged_in"
  | "user_logged_out"
  | "password_reset_requested"
  | "password_reset"
  | "api_token_generated"
  | "api_token_revoked"
  | "api_token_mcp_tools_changed"
  | "api_token_rest_scopes_changed"
  | "mcp_access_changed"
  | "file_reuse_changed"
  | "license_files_changed"
  | "file_reuse_backfill_started"
  | "storage_cleanup_started"
  | "storage_file_changed"
  | "photos_per_model_changed"
  | "import_supporting_files_changed"
  | "custom_widgets_changed"
  | "tool_installed"
  | "tool_availability_changed"
  | "tool_uninstalled"
  | "tools_access_changed"
  | "user_invited"
  // Written by runs since removed; older logs still have them.
  | "authors_linked"
  | "descriptions_refetched"
  | "model_uploaded"
  | "model_imported"
  | "import_completed"
  | "model_edited"
  | "model_reimported"
  | "model_linked"
  | "site_link_added"
  | "site_link_removed"
  | "model_published"
  | "model_deleted"
  | "models_merged"
  | "models_repaired"
  | "model_copied"
  | "collection_created"
  | "collection_edited"
  | "collection_sharing_changed"
  | "collection_deleted"
  | "collections_merged"
  | "collection_item_added"
  | "collection_item_removed"
  | "collection_sync_enabled"
  | "collection_sync_disabled"
  | "ai_categorization_run"
  | "ai_description_run"
  | "tag_deleted"
  | "tags_merged"
  | "user_role_changed"
  | "user_deleted"
  | "user_models_deleted"
  | "provider_toggled"
  | "sign_in_connected"
  | "sign_in_disconnected"
  | "grab_connected"
  | "grab_disconnected"
  | "social_settings_changed"
  | "achievement_settings_changed"
  | "share_link_settings_changed"
  | "share_link_created"
  | "share_link_deleted"
  | "chat_room_created"
  | "chat_room_edited"
  | "chat_room_deleted"
  | "federation_settings_changed"
  | "federation_requested"
  | "federation_approved"
  | "federation_declined"
  | "federation_paused"
  | "federation_resumed"
  | "federation_disconnected"
  | "federation_blocked"
  | "federation_unblocked"
  | "federation_user_requested"
  | "backup_created"
  | "backup_downloaded"
  | "backup_deleted"
  | "backup_uploaded"
  | "backup_restored"
  | "backup_settings_changed"
  | "backup_place_added"
  | "backup_place_changed"
  | "backup_place_removed"
  | "migration_prepared"
  | "migration_started"
  | "migration_export_created"
  | "migration_export_revoked"
  | "migration_export_read";

export type LogEntry = {
  id: string;
  user_id: string;
  user_display_name: string;
  user_email: string;
  action: LogAction;
  target_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

export type StorageUsage = {
  model_bytes: number; // every plate + supporting/prepared file, across all users
  /** Parts of model_bytes: the files kept beside the plates, and prepared prints. Absent from an older backend. */
  supporting_bytes?: number;
  prepared_bytes?: number;
  model_count: number;
  /** All of storage on disk; measured every few minutes at most. */
  total_bytes: number;
  /** Thumbnails, gallery and description images, 3D previews, tag mosaics. */
  picture_bytes: number;
  /** Slicer-ready 3MF copies and download bundles. */
  other_generated_bytes: number;
  /** What's beside the model files, by kind; `other` is the rest of the disk (Studio, icons, avatars, ...). */
  breakdown: Record<StorageKind, number>;
  /** About what each clean-up would free; `photos` by how many each model keeps. */
  freeable: { old: number; compress: number; slicer: number; photos: Record<PhotoKeep, number> };
};

export type StorageKind =
  "previews" | "old" | "photos" | "thumbnails" | "description" | "slicer" | "tag_pictures" | "bundles" | "other";

export const PHOTO_KEEP_OPTIONS = [1, 3, 5, 10] as const;
export type PhotoKeep = (typeof PHOTO_KEEP_OPTIONS)[number];

/** How much of a site's other files an import keeps per model: Off, a size in MB, or Any (up to the import cap). */
export const SITE_FILES_LIMIT_OPTIONS = ["off", 25, 100, 500, "any"] as const;
export type SiteFilesLimit = (typeof SITE_FILES_LIMIT_OPTIONS)[number];

/** In the order they run. */
export const CLEANUP_TASKS = ["old", "compress", "slicer", "photos", "supporting"] as const;
export type CleanupTaskKey = (typeof CLEANUP_TASKS)[number];

export type StorageCleanupTask = {
  key: CleanupTaskKey;
  status: "queued" | "running" | "done" | "failed";
  done: number;
  total: number;
  /** Files it couldn't do, left as they were. */
  failed: number;
  freed: number;
};

export type StorageCleanup = {
  running: boolean;
  started_at: string;
  finished_at: string | null;
  keep_photos: PhotoKeep | null;
  supporting: SupportingFilter | null;
  tasks: StorageCleanupTask[];
};

/** Which supporting files a clean-up deletes: those whose kind and format (extension, "" for none) are both listed;
 *  with `imported_only`, only those an import kept. */
export type SupportingFilter = { kinds: string[]; formats: string[]; imported_only: boolean };

export type SupportingOverview = {
  /** Every supporting file there is, whoever put it there. */
  all: { files: number; bytes: number };
  /** Every supporting file `imported_only` allows, by kind, each with its formats, most bytes first. */
  kinds: {
    kind: string;
    /** The server's English name, for a kind this app has none for. */
    label: string;
    files: number;
    bytes: number;
    formats: { format: string; files: number; bytes: number }[];
  }[];
  /** What the filter would delete; `kept` are files it takes that stay, a plate-less model's last script or CAD file. */
  run: {
    files: number;
    bytes: number;
    models: number;
    people: { user_id: string; name: string; files: number; bytes: number }[];
    kept: number;
    /** Of the files it would take: a start sends it back, and is refused when they changed meanwhile. */
    fingerprint: string;
  };
};

/** A start of the supporting files' clean-up: the filter, held to the dry run shown. */
export type SupportingStart = SupportingFilter & { fingerprint: string };

/** Freeing space refused; `code` is the server's reason (e.g. "storage_moving"), for the page to say in its language. */
export class StorageCleanupError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "StorageCleanupError";
  }
}

/** What a file is, in the groups the Storage card's bar draws. */
export const STORAGE_GROUPS = ["model", "supporting", "prepared", "pictures", "previews", "slicer"] as const;
export type StorageGroup = (typeof STORAGE_GROUPS)[number];
export type GroupBytes = Record<StorageGroup, number>;

export type StorageFolder = {
  name: string;
  path: string;
  /** A user's folder (u-<id>) at the top: their display name. */
  label: string | null;
  files: number;
  bytes: number;
  /** Of those bytes, how many are of each group. */
  kinds: GroupBytes;
  /** A model's pictures folder, beside its files. */
  pictures: boolean;
  /** The error's code (e.g. "EIO") when the disk couldn't list it, so what's in it may not all be shown. */
  error_code: string | null;
};

/** "plate" is a model file, "file" a supporting one, "prepared" the prepared print; the rest are the model's pictures. */
export type StorageFileKind =
  "plate" | "file" | "prepared" | "license" | "image" | "description" | "thumb" | "render" | "preview" | "slicer";

export type StorageFile = {
  name: string;
  path: string;
  /** The folder it's in, "" at the top. */
  folder: string;
  kind: StorageFileKind;
  plate_id: string | null;
  /** A supporting file's, the prepared print's or the licence's own id. */
  file_id: string | null;
  print_id: string;
  print_name: string;
  owner_id: string;
  owner_name: string;
  /** A supporting file's: "import" when an import kept it from the model's site, "added" otherwise. */
  origin: "import" | "added" | null;
  /** The model's site, with "import". */
  site: string | null;
  size: number;
  /** "source": read where it was picked up from (a tool's file); "missing": not there; "unreadable": the disk couldn't
   *  say, so it may still be there. */
  location: "managed" | "source" | "missing" | "unreadable";
  /** With "unreadable", the error's code, e.g. "EIO". */
  error_code: string | null;
};

export type StorageListing = {
  path: string;
  crumbs: { name: string; path: string; label: string | null }[];
  folders: StorageFolder[];
  files: StorageFile[];
  /** All that's below the folder, its own files included. */
  total: { files: number; bytes: number; kinds: GroupBytes };
  /** The folder's own: the disk couldn't list all of it. */
  error_code?: string | null;
};

export type StorageSearch = {
  /** Part of a file's name or its model's; "" for any. */
  text: string;
  /** Only files of these groups; none for any. */
  groups: StorageGroup[];
  /** Only model, supporting and prepared files that aren't there. */
  missing: boolean;
  /** Only what this clean-up of supporting files would delete now. */
  supporting: SupportingFilter | null;
};

export type StorageSearchResult = {
  /** The biggest first, 200 at most. */
  files: StorageFile[];
  total: { files: number; bytes: number };
};

/** A file action refused; `code` is the server's reason, for the page to say in its language. */
export class StoredFileError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "StoredFileError";
  }
}

/** "delete": the file and its entry; "restore": a missing file fetched again from its site; "forget": a missing file's
 *  entry. */
export type StoredFileAction = "delete" | "restore" | "forget";
export type StoredFileOutcome = { done: boolean; waiting: boolean; reason: string | null };

/** Any user's batch import, as the admin import queue lists it. */
export type AdminImportJob = ImportJob & {
  owner: { id: string; display_name: string; email: string };
  pending_count: number;
  running_count: number;
  done_count: number;
  failed_items_count: number;
  /** False on a RUNNING job means its runner is gone (a restart): pause it, then start it again. */
  runner_live: boolean;
  created_at: string;
  updated_at: string;
};

export const adminApi = {
  browseStorage: async (folder: string): Promise<StorageListing> => {
    const res = await fetch(`${apiBase()}/admin/storage/browse?${new URLSearchParams({ path: folder })}`, {
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to list stored files"));
    return res.json();
  },

  searchStorage: async (search: StorageSearch): Promise<StorageSearchResult> => {
    const res = await fetch(`${apiBase()}/admin/storage/search`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(search),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to search the stored files"));
    return res.json();
  },

  /** Saves one stored file, by its path in storage. */
  downloadStoredFile: async (path: string, name: string): Promise<void> => {
    const res = await fetch(`${apiBase()}/admin/storage/file?${new URLSearchParams({ path })}`, {
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to download the file"));
    await saveResponseToDisk(res, name);
  },

  /** Deletes, restores or forgets one supporting file of anyone's model; the owner is told of what went. Refused, it
   *  throws a StoredFileError with the server's code (e.g. "not_missing", "no_site_files_restore"). */
  actOnStoredFile: async (printId: string, fileId: string, action: StoredFileAction): Promise<StoredFileOutcome> => {
    const res = await fetch(`${apiBase()}/admin/storage/file-action`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ print_id: printId, file_id: fileId, action }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const { message, code } = await readCodedError(res, "Failed to change the file");
      throw new StoredFileError(message, code);
    }
    return res.json();
  },

  getStorageUsage: async (): Promise<StorageUsage> => {
    const res = await fetch(`${apiBase()}/admin/storage`, { headers: authHeaders() });
    assertOk(res, "Failed to load storage usage");
    return res.json();
  },

  /** The clean-up running or last run since the server started; null for none. */
  getStorageCleanup: async (): Promise<StorageCleanup | null> => {
    const res = await fetch(`${apiBase()}/admin/storage/cleanup`, { headers: authHeaders() });
    assertOk(res, "Failed to load the clean-up");
    return (await res.json()).cleanup;
  },

  /** The supporting files there are to pick from, and what `filter` would delete. */
  previewSupportingCleanup: async (filter: SupportingFilter): Promise<SupportingOverview> => {
    const res = await fetch(`${apiBase()}/admin/storage/cleanup/supporting`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(filter),
    });
    assertOk(res, "Failed to read the supporting files");
    return res.json();
  },

  /** Refused with a StorageCleanupError while one is running, or files are being moved or checked. Photos need how
   *  many each model keeps, supporting files which go. */
  startStorageCleanup: async (
    tasks: CleanupTaskKey[],
    choices: { keepPhotos: PhotoKeep | null; supporting: SupportingStart | null },
  ): Promise<StorageCleanup> => {
    const res = await fetch(`${apiBase()}/admin/storage/cleanup`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ tasks, keep_photos: choices.keepPhotos, supporting: choices.supporting }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { detail?: unknown; code?: unknown } | null;
      throw new StorageCleanupError(
        typeof body?.detail === "string" ? body.detail : "Couldn't start freeing space",
        typeof body?.code === "string" ? body.code : null,
      );
    }
    return (await res.json()).cleanup;
  },

  /** `link` is null when the invitation went by email; without SMTP it's the link for the admin to send. */
  inviteUser: async (
    email: string,
  ): Promise<{ email: string; expires_at: string; expires_in_days: number; link: string | null }> => {
    const res = await fetch(`${apiBase()}/admin/invitations`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ email }),
    });
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to send the invitation"));
    return res.json();
  },

  /** The last results; nothing is tested. */
  getHealth: async (): Promise<HealthReport> => {
    const res = await fetch(`${apiBase()}/admin/health`, { headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to load system health"));
    return res.json();
  },

  /** One component, or every one when none is given. */
  testHealth: async (component?: HealthComponent): Promise<HealthReport> => {
    const res = await fetch(`${apiBase()}/admin/health/test`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(component ? { component } : {}),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to test"));
    return res.json();
  },

  listUsers: async (): Promise<AdminUser[]> => {
    const res = await fetch(`${apiBase()}/admin/users`, { headers: authHeaders() });
    assertOk(res, "Failed to load users");
    return res.json();
  },

  setUserRole: async (userId: string, role: AdminUser["role"]): Promise<void> => {
    const res = await fetch(`${apiBase()}/admin/users/${encodeURIComponent(userId)}/role`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ role }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to change the role"));
  },

  /** The account, its models and every file of them. */
  deleteUser: async (userId: string): Promise<{ models: number }> => {
    const res = await fetch(`${apiBase()}/admin/users/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to delete the user"));
    return res.json();
  },

  /** Every model of theirs and its files; the account stays. */
  deleteUserModels: async (userId: string): Promise<{ deleted: number }> => {
    const res = await fetch(`${apiBase()}/admin/users/${encodeURIComponent(userId)}/delete-all-prints`, {
      method: "POST",
      headers: authHeaders(),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to delete the models"));
    return res.json();
  },

  listLogs: async (filter: { userId?: string; from?: string; to?: string }): Promise<LogEntry[]> => {
    const params = new URLSearchParams();
    if (filter.userId) params.set("user_id", filter.userId);
    if (filter.from) params.set("from", filter.from);
    if (filter.to) params.set("to", filter.to);
    const qs = params.toString();
    const res = await fetch(`${apiBase()}/admin/logs${qs ? `?${qs}` : ""}`, { headers: authHeaders() });
    assertOk(res, "Failed to load logs");
    return res.json();
  },
};
