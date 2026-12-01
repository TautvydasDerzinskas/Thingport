// Serialises moving or swapping a file in managed storage with the check right before it (printService.moveAllStored,
// fileReuseBackfill's swapOne), so neither renames under the other between its check and its rename. In-process only:
// a second backend on the same storage wouldn't see it.

import { markedStorageLock } from "../modelFiles/lane";
import { lockQueued } from "../modelFiles/storageFs";

let tail: Promise<unknown> = Promise.resolve();

/** Runs `fn` after every call made before it has finished, whether those succeeded or not. Not reentrant: `fn` must
 *  not take the lock itself, or it waits for itself for good, nor a model's lane. `key` names what queued, for a test to see it wait. */
export function withStorageLock<T>(fn: () => Promise<T>, key = ""): Promise<T> {
  // Marked, so a model's lane taken inside it throws: lanes come first (Lane 7).
  const locked = () => markedStorageLock(fn);
  const run = tail.then(locked, locked);
  lockQueued("storage", key);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
