// Placing a file at a path, and moving or removing one, claims the path under one process-wide lock, so two writers
// can't both find a place free. Today's storage lock underneath (utils/storageLock.ts); the journal's moves make it a
// leaf, with file calls only (PR 18).

import { withStorageLock } from "../utils/storageLock";

export function claim<T>(fn: () => Promise<T>, key = ""): Promise<T> {
  return withStorageLock(fn, key);
}
