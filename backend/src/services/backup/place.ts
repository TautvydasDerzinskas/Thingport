import { BackupError } from "./errors";

// A place backups are copied to, away from this server: a bucket now, others by the same few actions. It holds files by
// name and knows nothing of backups; placeStore.ts says what's in them.

export type PlaceEntry = { name: string; size: number };

export interface Place {
  /** Writes a file whole or not at all, over one of the same name. Nothing is left there when `body` throws. */
  put(name: string, size: number, body: AsyncIterable<Buffer>, signal: AbortSignal): Promise<void>;
  /** A file's bytes, or those from `start` up to `end`. Goes on by itself where a broken connection stopped it. */
  read(name: string, signal: AbortSignal, range?: { start: number; end: number }): AsyncGenerator<Buffer>;
  list(prefix: string, signal: AbortSignal): AsyncGenerator<PlaceEntry>;
  /** One that isn't there is no error. */
  remove(name: string, signal: AbortSignal): Promise<void>;
  /** Clears what a file cut off while it was sent left, where the place keeps that apart. */
  tidy(signal: AbortSignal): Promise<void>;
}

/** What `read` throws for a file that isn't there. */
export class PlaceFileMissing extends Error {}

export async function readAll(body: AsyncIterable<Buffer>, max = Number.POSITIVE_INFINITY): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of body) {
    if ((size += part.length) > max) throw new BackupError("place_failed", "A file there is larger than it should be.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export async function* bytes(...parts: Buffer[]): AsyncGenerator<Buffer> {
  yield* parts;
}

/** Runs `tasks` a few at a time. When one fails the others are cut off, and all have ended before its error is thrown. */
export async function inParallel(
  tasks: readonly ((signal: AbortSignal) => Promise<void>)[],
  atOnce: number,
  signal: AbortSignal,
): Promise<void> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  let next = 0;
  let failure: { err: unknown } | null = null;
  const work = async () => {
    while (next < tasks.length && !both.aborted) {
      try {
        await tasks[next++](both);
      } catch (err) {
        failure ??= { err };
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, tasks.length) }, work));
  signal.throwIfAborted();
  if (failure) throw (failure as { err: unknown }).err;
}
