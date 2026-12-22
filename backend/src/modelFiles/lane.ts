// One writer per model: every change to a model's rows or files runs in a turn of that model's lane, first in, first
// out, in this one backend process. Nothing else changes the model during a turn, so a writer reads, decides and writes
// without checking again. The rules (Lane 1 to 7) are in docs/STORAGE_DEVELOPMENT.md.

import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { laneContext as context, inTurn, runAsApp } from "./context";
import { lockQueued } from "./storageFs";
import { HttpError } from "../utils/fileUtils";

/** An open turn: the models it holds, and what a writer in it may do. */
export interface Lane {
  /** Sorted, each once. */
  readonly printIds: readonly string[];
  /** What the turn does ("add-plates", "rename"), for logs and the watchdog. */
  readonly label: string;
  /** False once the turn has ended: a writer handed a lane that outlived its turn throws. */
  readonly open: boolean;
  /** A database transaction of this turn. */
  tx<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  /** Runs `task` once the turn has ended, outside every lane, whether the turn succeeded or not: for work the turn
   *  starts without waiting for it (renders, AI queues), which mustn't hold the model or inherit the turn. */
  afterCommit(label: string, task: () => Promise<unknown> | void): void;
}

/** A lane call inside an open turn (Lane 2), or inside the claim (Lane 7). */
export class LaneNestingError extends Error {}

/** A turn asked for once the process is stopping: answered as 503, to be tried again once it's back. */
export class LanesClosedError extends HttpError {
  constructor() {
    super(503, "Thingport is restarting; try again in a moment", "stopping");
  }
}

// Set once the process is stopping (closeLanes): turns asked for after it are refused.
let closed = false;

// Set while a backup holds every model still (pauseTurns): turns asked for meanwhile wait for it to resolve.
let paused: Promise<void> | null = null;

const TURN_WATCHDOG_MS = 10_000;

/** Raises the models' revision in the transaction that changes them (Print.revision): in raw SQL, so updatedAt, which
 *  partners read as "updated", stays. */
export function raiseRevision(tx: Prisma.TransactionClient, printIds: readonly string[]): Promise<number> {
  return tx.$executeRaw`UPDATE "Print" SET "revision" = "revision" + 1 WHERE "id" IN (${Prisma.join([...printIds])})`;
}

class Turn implements Lane {
  open = true;
  readonly after: { label: string; task: () => Promise<unknown> | void }[] = [];

  constructor(
    readonly printIds: readonly string[],
    readonly label: string,
  ) {}

  async tx<T>(write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    this.check();
    // As long as a journal's commit may take: the rise waits for the model's row, which a long write of many models
    // (a tag renamed across a library) can hold for a while.
    return prisma.$transaction(
      async (tx) => {
        const written = await write(tx);
        await raiseRevision(tx, this.printIds);
        return written;
      },
      { timeout: 30_000 },
    );
  }

  afterCommit(label: string, task: () => Promise<unknown> | void): void {
    this.check();
    this.after.push({ label, task });
  }

  check(): void {
    if (!this.open) throw new Error(`The ${this.label} turn of ${this.printIds.join(", ")} has ended`);
  }
}

// Each model's queue: the promise the next turn waits for.
const tails = new Map<string, Promise<void>>();
let openTurns = 0;

/** Queues for `id` and resolves once every turn queued before has ended, with the call that ends this one. */
async function take(id: string): Promise<() => void> {
  const before = tails.get(id) ?? Promise.resolve();
  let release!: () => void;
  const ours = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = before.then(() => ours);
  tails.set(id, tail);
  lockQueued("lane", id);
  await before;
  return () => {
    release();
    if (tails.get(id) === tail) tails.delete(id);
  };
}

function refuseNesting(what: string): void {
  const here = context.getStore();
  if (here?.claim) throw new LaneNestingError(`${what}: a lane is taken before the claim, never inside it`);
  const turn = here?.turn;
  if (turn?.open) {
    throw new LaneNestingError(
      `${what} inside the ${turn.label} turn of ${turn.printIds.join(", ")}: hand that turn's lane to the writer instead`,
    );
  }
}

// Registered by the journal, which this module can't import: what a model's earlier operations left unsettled.
let settleFirst: ((printIds: readonly string[]) => Promise<void>) | null = null;

/** For the journal: what a model's earlier operations left unsettled is settled at the start of its next turn, before
 *  the turn's writer reads a row (Lane 8). A settlement that can't finish fails the turn. */
export function settleBeforeTurns(settle: (printIds: readonly string[]) => Promise<void>): void {
  settleFirst = settle;
}

/** Runs `fn` in one turn holding every model in `printIds`, taken in sorted order so two turns never wait on each other
 *  (Lane 1). Throws LaneNestingError inside another turn or the claim. A throw ends the turn (Lane 6). */
export async function withModels<T>(
  printIds: readonly string[],
  label: string,
  fn: (lane: Lane) => Promise<T>,
): Promise<T> {
  refuseNesting(`${label} on ${printIds.join(", ")}`);
  // Read through calls: they're set elsewhere, while this waits. A stop refuses at once, whatever is held, so a request
  // gets its answer before the connections are cut.
  const held = () => paused;
  const refuseClosed = () => {
    if (closed) throw new LanesClosedError();
  };
  refuseClosed();
  while (held()) await held();
  refuseClosed();
  const ids = [...new Set(printIds)].toSorted();
  if (!ids.length) throw new Error(`The ${label} turn names no model`);
  const releases: (() => void)[] = [];
  const turn = new Turn(ids, label);
  // Counted from here, while it still queues: a database switch must wait for a turn about to run as well.
  openTurns += 1;
  try {
    for (const id of ids) releases.push(await take(id));
    const watchdog = setTimeout(
      () => console.warn(`The ${label} turn of ${ids.join(", ")} has held its models for over 10 s`),
      TURN_WATCHDOG_MS,
    );
    watchdog.unref();
    try {
      // Awaited inside the turn's context: a Prisma query handed back unawaited runs only when awaited, and must run
      // in the turn.
      return await context.run({ turn }, async () => {
        if (settleFirst) await settleFirst(ids);
        return await fn(turn);
      });
    } finally {
      clearTimeout(watchdog);
    }
  } finally {
    openTurns -= 1;
    turn.open = false;
    for (const release of releases.toReversed()) release();
    for (const { label: what, task } of turn.after) startDetached(`${label}: ${what}`, task);
  }
}

/** Runs `fn` in one turn of the model's lane. See withModels. */
export function withModel<T>(printId: string, label: string, fn: (lane: Lane) => Promise<T>): Promise<T> {
  return withModels([printId], label, fn);
}

/** Every core writer calls it first: `lane` must be an open turn holding `printId`. */
export function assertLane(lane: Lane, printId: string): void {
  if (!lane.open) throw new Error(`The ${lane.label} turn has ended; ${printId} can't be changed in it`);
  if (!lane.printIds.includes(printId)) {
    throw new Error(`The ${lane.label} turn holds ${lane.printIds.join(", ")}, not ${printId}`);
  }
}

/** For work that must never hold a model's turn: downloads, outgoing requests, worker starts (Lane 4). Throws under
 *  tests and logs elsewhere: it guards how long a turn takes, not what it saves. */
export function assertNoLane(what: string): void {
  const turn = context.getStore()?.turn;
  if (!turn?.open) return;
  const message = `${what} inside the ${turn.label} turn of ${turn.printIds.join(", ")}: start it before or after`;
  if (process.env.VITEST) throw new Error(message);
  console.warn(message);
}

// Under tests, every detached task still running, so a test can wait for them (settleDetached).
const running = new Set<Promise<unknown>>();

/** Starts `task` outside every lane and turn (Lane 3): for loops, queues and timers that a turn reaches, which would
 *  otherwise carry that turn's context into work that runs long after it. Its failure is logged. */
export function startDetached(label: string, task: () => Promise<unknown> | void): void {
  // The app's own work, which the write guard checks.
  context.exit(() => {
    const run = Promise.resolve()
      // Awaited inside, so a query handed back unawaited still runs as the app's.
      .then(() => runAsApp(async () => await task()))
      .catch((err) => console.error(`${label} failed:`, err));
    if (process.env.VITEST) {
      running.add(run);
      void run.finally(() => running.delete(run));
    }
  });
}

/** Under tests: resolves once every detached task started so far, and any they start, has ended. */
export async function settleDetached(): Promise<void> {
  while (running.size) await Promise.all(running);
}

/** How many turns are running or queued now: a database switch waits for none. */
export function openTurnCount(): number {
  return openTurns;
}

/** Runs `fn` in a short turn of the plate's model, for work done outside any turn that puts a file in the model's
 *  folder (a 3D preview, a slicer copy): no move of the model's files runs while it picks the folder and places there.
 *  The plate is looked up again in the turn, which a delete or a merge of it takes too: null when it's gone, and a
 *  merge's new model is followed. One that moved to another model on every look throws RowKeptMovingError: still
 *  there, so it isn't treated as gone, and the work is for a later try. */
export async function withPlateModel<T>(
  plateId: string,
  label: string,
  fn: (lane: Lane) => Promise<T>,
): Promise<T | null> {
  const modelOf = async () =>
    (await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } }))?.printId;
  for (let tries = 0; tries < 3; tries++) {
    const printId = await modelOf();
    if (!printId) return null;
    const done = await withModel(printId, label, async (lane) =>
      (await modelOf()) === printId ? { value: await fn(lane) } : null,
    );
    if (done) return done.value;
  }
  throw new RowKeptMovingError();
}

/** A row that moved to another model each time it was looked up in that model's turn. */
export class RowKeptMovingError extends Error {
  constructor() {
    super("It moved to another model while this was being done; try again");
  }
}

export { inTurn };

/** Runs `fn` now, outside every lane and turn, for a scheduler that must set its state at once: what it queues or
 *  times from here (a fill, a queue's drain) starts with no turn's context (Lane 3). */
export function outsideLanes<T>(fn: () => T): T {
  return context.exit(fn);
}

/** Runs `fn` in the caller's turn when it hands one over, which must hold `printId`, else in a short turn of its own:
 *  for a writer called both from turns and from code that holds none. */
export function inTurnOf<T>(
  lane: Lane | undefined,
  printId: string,
  label: string,
  fn: (lane: Lane) => Promise<T>,
): Promise<T> {
  if (!lane) return withModel(printId, label, fn);
  assertLane(lane, printId);
  return fn(lane);
}

/** Whether a turn of the model is running or queued now: for a reader that would rather queue its write than wait. */
export function laneBusy(printId: string): boolean {
  return tails.has(printId);
}

/** Migrate's merge only: the rows of models that don't exist yet, in one transaction, which nothing else can know of
 *  before it commits. The write guard lets them through outside any turn. */
export function bulkImport<T>(
  label: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { timeout?: number; maxWait?: number },
): Promise<T> {
  refuseNesting(label);
  return context.run({ ...context.getStore(), bulkImport: true }, () => prisma.$transaction(fn, options));
}

/** On a stop: refuses every turn asked for from now, and waits up to `graceMs` for those running or queued to end.
 *  `drained` says whether they all did; `cut` names the models whose turns were still going. */
export async function closeLanes(graceMs: number): Promise<{ drained: boolean; cut: string[] }> {
  closed = true;
  const drained = await turnsEnded(graceMs);
  return { drained, cut: [...tails.keys()] };
}

/** Waits up to `ms`, or until `signal` aborts, for every turn running or queued to end, and says whether they did. */
async function turnsEnded(ms: number, signal?: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + ms;
  // Read through calls: the turns end, and the wait is cancelled, elsewhere.
  const busy = () => openTurns > 0;
  const cancelled = () => signal?.aborted;
  while (busy() && Date.now() < deadline && !cancelled()) {
    await new Promise<void>((resolve) => setTimeout(resolve, 25).unref());
  }
  return !busy();
}

/** Holds every model still (Lane 9): turns running or queued end first, and ones asked for from now wait until the
 *  returned call. Null, with nothing held, when they don't end within `ms` or before `signal` aborts, as when one
 *  waits on another asked for since. For a backup, whose database and files must be of one moment; hold it for seconds, not for the copying. */
export async function pauseTurns(ms: number, signal?: AbortSignal): Promise<(() => void) | null> {
  refuseNesting("Holding every model");
  if (paused) throw new Error("Every model is held already");
  let resume!: () => void;
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  paused = held;
  const release = () => {
    if (paused === held) paused = null;
    resume();
  };
  if ((await turnsEnded(ms, signal)) && !signal?.aborted) return release;
  release();
  return null;
}

/** Tests only: lets turns in again after closeLanes, or after a restore, which holds every model until the process
 *  ends. */
export function reopenLanesForTest(): void {
  if (!process.env.VITEST) throw new Error("Reopening the lanes is a test seam");
  closed = false;
  paused = null;
}
