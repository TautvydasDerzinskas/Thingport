// Where code runs, for the model lane (lane.ts) and the write guard (writeGuard.ts): kept apart from both, as the guard
// is installed by db.ts, which the lane imports.

import { AsyncLocalStorage } from "node:async_hooks";

/** What a turn says of itself to code running in it. */
export type TurnState = { readonly open: boolean; readonly printIds: readonly string[]; readonly label: string };

export type LaneContext = { turn?: TurnState; storageLock?: true; bulkImport?: true };

export const laneContext = new AsyncLocalStorage<LaneContext>();

// Set for a request and for detached work: the app's own writes, which the guard checks. A test seeding rows itself
// has none.
const appContext = new AsyncLocalStorage<true>();

/** Runs `fn` as the app's own work: its model writes are checked by the write guard. */
export function runAsApp<T>(fn: () => T): T {
  return appContext.run(true, fn);
}

export function inApp(): boolean {
  return appContext.getStore() === true;
}

/** Whether the code calling runs in an open turn. */
export function inTurn(): boolean {
  return laneContext.getStore()?.turn?.open === true;
}

/** Whether the code calling runs in Migrate's bulk import (lane.ts bulkImport). */
export function inBulkImport(): boolean {
  return laneContext.getStore()?.bulkImport === true;
}
