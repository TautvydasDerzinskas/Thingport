export type BackupErrorCode =
  | "no_database"
  | "no_dump_tool"
  | "dump_failed"
  | "no_space"
  | "not_writable"
  | "models_busy"
  | "migrating"
  | "stopped"
  | "unexpected";

/** Why a backup failed, by a code the page translates (adminSettings.backups.errors.<code>). */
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
