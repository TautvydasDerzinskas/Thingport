import { useState, useSyncExternalStore } from "react";
import type { Print } from "../../api/prints";

type Join = (shown: Print | null, answer: Print) => Print | null;

/** Whether `answer` is an older snapshot of the model shown: its revision is lower (Print.revision rises with every
 *  change). Another model's answer, or one from a server before revisions, isn't. */
export function olderThanShown(shown: Print | null, answer: Print): boolean {
  if (!shown || shown.id !== answer.id) return false;
  if (shown.revision === undefined || answer.revision === undefined) return false;
  return answer.revision < shown.revision;
}

/**
 * The model page's model: one snapshot at a time, so a slow answer to an earlier request can't put back a name, a star
 * or a file a later one changed.
 * - An action's answer is taken unless its revision is lower than the one shown. An older one gives only what `older`
 *   takes from it (its links, say), when given.
 * - A load of the model is dropped when it's older too, and also at an equal revision when an answer was taken while
 *   it was out: it was read before that answer's change, which a counter (a view, a download) needn't have raised.
 * - Another model's load replaces what's shown: the page shows the last model until the next one loads.
 */
export function modelSnapshot() {
  let shown: Print | null = null;
  // Answers taken so far: a load notes it when it's sent, and sees whether one landed while it was out.
  let taken = 0;
  const listeners = new Set<() => void>();
  const show = (next: Print | null) => {
    if (next === shown) return;
    shown = next;
    for (const listener of listeners) listener();
  };
  return {
    get: (): Print | null => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** An action's answer, joined to what's shown by `join`. */
    answer(answer: Print, join: Join = (_shown, next) => next, older?: Join): void {
      if (olderThanShown(shown, answer)) {
        if (older) show(older(shown, answer));
        return;
      }
      taken += 1;
      show(join(shown, answer));
    },
    /** Noted when a load is sent; `loaded` takes the mark back with its answer. */
    mark: (): number => taken,
    /** A load's answer, sent at `mark`. */
    loaded(answer: Print, mark: number): void {
      const same = shown !== null && shown.id === answer.id;
      if (same && olderThanShown(shown, answer)) return;
      if (same && mark !== taken && shown?.revision !== undefined && answer.revision === shown.revision) return;
      taken += 1;
      show(answer);
    },
    /** A change made on the page itself, from what's shown. */
    edit(update: (shown: Print | null) => Print | null): void {
      show(update(shown));
    },
  };
}

export type ModelSnapshot = ReturnType<typeof modelSnapshot>;

/** The model page's model (modelSnapshot), and the controller its answers go through. */
export function useModelSnapshot(): { print: Print | null; snapshot: ModelSnapshot } {
  const [snapshot] = useState(modelSnapshot);
  const print = useSyncExternalStore(snapshot.subscribe, snapshot.get);
  return { print, snapshot };
}
