export type BackupErrorCode =
  | "no_database"
  | "no_dump_tool"
  | "dump_failed"
  | "no_space"
  | "not_writable"
  | "models_busy"
  | "migrating"
  | "stopped"
  /** A backup, or a file given as one, that can't be used. */
  | "damaged"
  | "not_a_backup"
  | "already_here"
  /** Made by a newer release, whose tables this one doesn't know. */
  | "newer"
  | "restore_failed"
  | "safety_failed"
  /** A part of the storage folder that can't be read, so what a restore would do there isn't known. */
  | "storage_unreadable"
  /** Places backups are copied to (place.ts): why one can't be used. */
  | PlaceErrorCode
  | "unexpected";

export type PlaceErrorCode =
  | "place_unreachable"
  | "place_denied"
  | "place_no_bucket"
  | "place_region"
  | "place_clock"
  | "place_full"
  | "place_failed"
  /** The folder isn't, or is no longer, the one that was connected. */
  | "place_changed"
  | "place_already"
  /** Another instance copies there: it has to be told to stop first. */
  | "place_taken"
  | "place_password_needed"
  | "place_password"
  | "place_not_encrypted"
  /** Google Drive (drive.ts, driveSignIn.ts). */
  | "drive_signed_out"
  | "drive_project"
  | "drive_off"
  | "drive_refused"
  | "drive_address"
  | "drive_expired"
  | "drive_folder_gone";

/** Why a backup or a restore failed, by a code the page translates (adminSettings.backups.errors.<code>). */
export class BackupError extends Error {
  constructor(
    readonly code: BackupErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BackupError";
  }
}

/** Any failure, as a BackupError: the disk's own reasons told apart from the rest. */
export function asBackupError(err: unknown): BackupError {
  if (err instanceof BackupError) return err;
  const { code, name } = (err ?? {}) as NodeJS.ErrnoException;
  if (name === "AbortError") return new BackupError("stopped", "The backup was stopped.");
  const message = err instanceof Error ? err.message : String(err);
  if (code === "ENOSPC" || code === "EDQUOT") return new BackupError("no_space", message);
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return new BackupError("not_writable", message);
  return new BackupError("unexpected", message);
}
