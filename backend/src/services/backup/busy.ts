// The one backup operation that may run at a time (a backup, a deletion of one, a restore, a file being brought back), and how to stop it. On its own, so
// a database switch and a shutdown can ask without loading the backup code.

let running: AbortController | null = null;
// Set once the server is stopping (closeBackups).
let closed = false;
/** Another number each time one ends or the settings change, for the page to see what came and went between two looks.
 *  Counted from the start of the process, so a restart doesn't bring an old number back. */
let changes = Date.now();

export const backupChanges = (): number => changes;
export const noteBackupChange = (): void => void (changes += 1);

/** Whether the place is taken, or no longer given. */
export function backupBusy(): boolean {
  return closed || running !== null;
}

/** Takes the one place, or returns null when it's taken. `done` gives it back. */
export function beginBackup(): { signal: AbortSignal; done: () => void } | null {
  if (closed || running) return null;
  const mine = new AbortController();
  running = mine;
  return {
    signal: mine.signal,
    done: () => {
      if (running !== mine) return;
      running = null;
      noteBackupChange();
    },
  };
}

/** Stops what's running, if anything is; false when nothing was. */
export function stopBackup(): boolean {
  if (!running) return false;
  running.abort();
  return true;
}

/** On a stop: ends what's running and starts nothing more. An automatic backup that began now would be cut off with its
 *  day recorded as done; one that's due stays so until the next start. */
export function closeBackups(): void {
  closed = true;
  stopBackup();
}

/** Tests only: lets backups start again after closeBackups. */
export function reopenBackupsForTest(): void {
  if (!process.env.VITEST) throw new Error("Reopening the backups is a test seam");
  closed = false;
}
