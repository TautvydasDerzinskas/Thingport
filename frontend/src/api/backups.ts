import { authHeaders, readToken } from "../utils/auth";
import { apiBase, UnauthorizedError } from "./client";

export const BACKUP_KEEP_OPTIONS = [3, 7, 14, 30] as const;

export type BackupSchedule = "off" | "daily" | "weekly";

export type BackupSettings = {
  schedule: BackupSchedule;
  /** "HH:MM", in `time_zone`. */
  time: string;
  /** For weekly ones: 0 for Sunday to 6. */
  weekday: number;
  time_zone: string;
  /** How many automatic backups are kept. */
  keep: number;
};

export type Backup = {
  id: string;
  created_at: string;
  trigger: "manual" | "auto";
  version: string | null;
  models: number;
  files: number;
  bytes: number;
  added_bytes: number;
  /** Files that couldn't be read, which it's without. */
  unreadable: number;
};

export type BackupProgress = {
  step: "looking" | "files" | "database";
  files: number;
  total_files: number;
  bytes: number;
  total_bytes: number;
};

export type BackupOverview = {
  settings: BackupSettings;
  folder: {
    path: string;
    /** Whether it's a folder of its own, or one inside storage. */
    mounted: boolean;
    same_disk: boolean;
    free_bytes: number | null;
    used_bytes: number;
  };
  running: BackupProgress | null;
  /** Another number each time a backup, or a deletion of one, has ended, or the settings changed. */
  changes: number;
  /** Why the last backup failed, until one succeeds. */
  error: { code: string; message: string; at: string } | null;
  backups: Backup[];
};

/** The server's reason, by a code the page translates (adminSettings.backups.errors.<code>). */
export class BackupApiError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "BackupApiError";
  }
}

async function send<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(`${apiBase()}/admin/backups${path}`, {
    method,
    headers: authHeaders(body === undefined ? undefined : { "Content-Type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    // Not JSON when a proxy in front of the backend answered.
    const answer = (await res.json().catch(() => null)) as { detail?: unknown; code?: unknown } | null;
    throw new BackupApiError(
      typeof answer?.detail === "string" ? answer.detail : `HTTP ${res.status}`,
      typeof answer?.code === "string" ? answer.code : null,
    );
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const backupsApi = {
  overview: () => send<BackupOverview>("", "GET"),
  progress: () => send<{ running: BackupProgress | null; changes: number }>("/progress", "GET"),
  /** How many models there are, and about how big a whole backup would be. */
  library: () => send<{ models: number; bytes: number }>("/library", "GET"),
  start: () => send<{ running: BackupProgress | null }>("", "POST"),
  cancel: () => send<void>("/cancel", "POST"),
  saveSettings: (settings: BackupSettings) => send<BackupSettings>("/settings", "PUT", settings),
  remove: (id: string) => send<void>(`/${encodeURIComponent(id)}`, "DELETE"),
  /** A plain link, so the browser saves the file itself, whatever its size. */
  downloadUrl: (id: string): string =>
    `${apiBase()}/admin/backups/${encodeURIComponent(id)}/download?token=${encodeURIComponent(readToken() ?? "")}`,
};
