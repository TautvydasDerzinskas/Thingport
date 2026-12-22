// The one backup operation that may run at a time (a backup, a deletion of one, a restore, a file being brought back), and how to stop it. On its own, so
// a database switch and a shutdown can ask without loading the backup code.

let running: AbortController | null = null;

export function backupBusy(): boolean {
  return running !== null;
}

/** Takes the one place, or returns null when it's taken. `done` gives it back. */
export function beginBackup(): { signal: AbortSignal; done: () => void } | null {
  if (running) return null;
  const mine = new AbortController();
  running = mine;
  return {
    signal: mine.signal,
    done: () => {
      if (running === mine) running = null;
    },
  };
}

/** Stops what's running, if anything is; false when nothing was. */
export function stopBackup(): boolean {
  if (!running) return false;
  running.abort();
  return true;
}
