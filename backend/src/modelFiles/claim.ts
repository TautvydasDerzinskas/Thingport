// Placing a file at a path, and moving or removing one, claims the path under one process-wide lock, so two writers
// can't both find a place free (Staging 3). A leaf: file calls only. A database query inside it throws under tests and
// is logged elsewhere (writeGuard.ts), and so does a nested claim or a lane taken inside it (Lane 7). In-process only:
// a second backend on the same storage wouldn't see it.

import { laneContext } from "./context";
import { lockQueued } from "./storageFs";

let tail: Promise<unknown> = Promise.resolve();

/** A claim taken inside another: it would wait for itself for good. */
export class ClaimNestingError extends Error {}

/** Runs `fn` after every claim asked for before it has finished, whether those succeeded or not. `key` names what
 *  queued, for a test to see it wait. */
export function claim<T>(fn: () => Promise<T>, key = ""): Promise<T> {
  if (inClaim()) return Promise.reject(new ClaimNestingError("A claim is a leaf: none is taken inside another"));
  const run = () => laneContext.run({ ...laneContext.getStore(), claim: true }, async () => await fn());
  const queued = tail.then(run, run);
  lockQueued("claim", key);
  tail = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

/** Whether the code calling runs inside the claim. */
export function inClaim(): boolean {
  return laneContext.getStore()?.claim === true;
}
