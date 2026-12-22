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
  /** Off: backups go straight to the places, and none stays on the server. */
  keep_here: boolean;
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
  /** In the backup folder; else only in a place it was copied to. */
  on_server: boolean;
  /** The places that have it, by id. */
  places: string[];
};

export type PlaceService = "aws" | "r2" | "b2" | "other";

/** What reaching a place takes. */
export type PlaceFields = {
  kind: "s3";
  service: PlaceService;
  /** Its address without the bucket; Amazon's goes by the region. */
  address: string;
  region: string;
  bucket: string;
  folder: string;
  access_key: string;
  /** Never sent back by the server; empty keeps the one it has. */
  secret_key: string;
};

/** A Google Drive, as it's given to connect or to sign in to again. */
export type DriveFields = {
  kind: "drive";
  /** The sign-in begun with `driveSignIn`, and the address the browser ended at. */
  sign_in: string;
  address: string;
  folder: string;
};

export type DriveClient = { client_id: string; client_secret: string };

/** What reaching a place takes, without its secrets. */
type PlaceTarget =
  | Omit<PlaceFields, "secret_key">
  | { kind: "drive"; folder: string; folder_id: string; email: string | null; client_id: string };

/** A place every backup is copied to. */
export type BackupPlace = PlaceTarget & {
  id: string;
  encrypted: boolean;
  /** Off: nothing more is copied there, and what's there stays. */
  enabled: boolean;
  /** How many backups it has. */
  backups: number;
  error: { code: string; message: string; at: string } | null;
  /** The copying was stopped, until the next backup. */
  stopped: boolean;
};

export type CopyProgress = { place: string; backup: string; bytes: number; total_bytes: number };

export type BackupProgress = {
  step: "looking" | "sending" | "files" | "database";
  files: number;
  total_files: number;
  bytes: number;
  total_bytes: number;
};

export type RestoreProgress = {
  step: "safety" | "checking" | "files" | "database" | "placing" | "restarting";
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
  /** A backup being copied to a place. */
  copying: CopyProgress | null;
  /** The copying is at work, also before it knows what there is to send. */
  copies_active: boolean;
  places: BackupPlace[];
  restoring: RestoreProgress | null;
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

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}/admin/backups${path}`, init);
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

const send = <T>(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
  request<T>(path, {
    method,
    signal,
    headers: authHeaders(body === undefined ? undefined : { "Content-Type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const backupsApi = {
  overview: () => send<BackupOverview>("", "GET"),
  progress: () =>
    send<Pick<BackupOverview, "running" | "copying" | "copies_active" | "restoring" | "changes">>("/progress", "GET"),
  /** How many models there are, and about how big a whole backup would be. */
  library: () => send<{ models: number; bytes: number }>("/library", "GET"),
  start: () => send<{ running: BackupProgress | null }>("", "POST"),
  cancel: () => send<void>("/cancel", "POST"),
  saveSettings: (settings: BackupSettings) => send<BackupSettings>("/settings", "PUT", settings),
  addPlace: (place: (PlaceFields | DriveFields) & { password: string | null; take_over: boolean }) =>
    send<BackupPlace>("/places", "POST", place),
  changePlace: (id: string, place: PlaceFields | DriveFields) =>
    send<BackupPlace>(`/places/${encodeURIComponent(id)}`, "PUT", place),
  /** Begins a sign-in to Google, with a new client or the one a place has. */
  driveSignIn: (from: DriveClient | { place: string }) =>
    send<{ id: string; url: string }>("/places/drive/sign-in", "POST", from),
  switchPlace: (id: string, enabled: boolean) =>
    send<BackupPlace>(`/places/${encodeURIComponent(id)}/enabled`, "PUT", { enabled }),
  /** Forgets a place; its backups stay there. */
  removePlace: (id: string) => send<void>(`/places/${encodeURIComponent(id)}`, "DELETE"),
  /** Copies what's missing there now; `takeOver` also when another instance copies there by now. */
  copyNow: (id: string, takeOver = false) =>
    send<void>(`/places/${encodeURIComponent(id)}/copy`, "POST", { take_over: takeOver }),
  cancelCopy: () => send<void>("/copying/cancel", "POST"),
  restore: (id: string, options: { safety: boolean }) =>
    send<{ restoring: RestoreProgress }>(`/${encodeURIComponent(id)}/restore`, "POST", options),
  remove: (id: string) => send<void>(`/${encodeURIComponent(id)}`, "DELETE"),
  /** A plain link, so the browser saves the file itself, whatever its size. */
  downloadUrl: (id: string): string =>
    `${apiBase()}/admin/backups/${encodeURIComponent(id)}/download?token=${encodeURIComponent(readToken() ?? "")}`,
};

/** How large a part of a backup file one request carries: under what a proxy in front lets through. */
const PART_BYTES = 8 * 1024 * 1024;
const PART_TRIES = 5;

/** Waits, or less when it's aborted. */
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const stop = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

/** What `work` comes to, or the abort's reason as soon as it's aborted; `work` itself goes on. */
const untilAborted = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    work.then(resolve, reject);
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

/** How long ending an upload may keep the page waiting. */
const DROP_MS = 3000;

/** Tells the server an upload is over, so it's free for another. */
const dropUpload = (id: string) => send(`/uploads/${encodeURIComponent(id)}`, "DELETE").catch(() => undefined);

/** Sends a downloaded backup back in parts, and returns the id it's listed under. A part the network cuts off goes on
 *  from what the server has. */
export async function uploadBackup(file: File, onSent: (bytes: number) => void, signal: AbortSignal): Promise<string> {
  const begun = send<{ id: string }>("/uploads", "POST", { size: file.size });
  const { id } = await untilAborted(begun, signal).catch((err: unknown) => {
    // Cancelled before its id came: dropped once it does, as the server takes one at a time.
    void begun.then((late) => dropUpload(late.id)).catch(() => undefined);
    throw err;
  });
  const at = `/uploads/${encodeURIComponent(id)}`;
  try {
    let sent = 0;
    let failures = 0;
    while (sent < file.size) {
      signal.throwIfAborted();
      try {
        const answer = await request<{ received: number }>(`${at}?offset=${sent}`, {
          method: "PUT",
          headers: authHeaders({ "Content-Type": "application/octet-stream" }),
          body: file.slice(sent, sent + PART_BYTES),
          signal,
        });
        sent = answer.received;
        failures = 0;
      } catch (err) {
        // No code: the connection dropped, or a proxy answered. The reasons the server gives itself are final.
        const retry =
          !(err instanceof BackupApiError) || !err.code || err.code === "part_busy" || err.code === "wrong_offset";
        if (signal.aborted || err instanceof UnauthorizedError || !retry || ++failures >= PART_TRIES) throw err;
        await wait(1000 * failures, signal);
        signal.throwIfAborted();
        const state = send<{ received: number }>(at, "GET", undefined, signal);
        sent = (await state.catch(() => ({ received: sent }))).received;
      }
      onSent(sent);
    }
    return (await send<{ id: string }>(`${at}/finish`, "POST", undefined, signal)).id;
  } catch (err) {
    await Promise.race([dropUpload(id), new Promise((resolve) => setTimeout(resolve, DROP_MS))]);
    throw err;
  }
}

/** Where a restore is: running, over, or out of reach while the server starts again. Asked without signing in, as
 *  nobody is told apart while the library is being replaced. */
export async function restoreState(): Promise<{ restoring: RestoreProgress | null } | "away"> {
  try {
    const res = await fetch(`${apiBase()}/admin/backups/progress`, { headers: authHeaders(), cache: "no-store" });
    // Signed out: it's done, and the sessions of before are gone.
    if (res.status === 401) return { restoring: null };
    const answer = (await res.json().catch(() => null)) as { restoring?: RestoreProgress | null } | null;
    if (res.ok || (res.status === 503 && answer?.restoring)) return { restoring: answer?.restoring ?? null };
    return "away";
  } catch {
    return "away";
  }
}
