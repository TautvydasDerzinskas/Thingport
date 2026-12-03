import { useState, useSyncExternalStore } from "react";
import type { Print } from "../../api/prints";

type Join = (shown: Print | null, answer: Print) => Print | null;

/** Fields the page took from a read of their own (the licence's), and the model's revision that read saw. */
export type Seen = { printId: string; fields: readonly (keyof Print)[]; revision?: number };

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
 * - A load of the model is dropped when it's older too, and also at an equal revision when an answer or a change made
 *   on the page was taken while it was out: it was read before that change, which a counter (a view, a download), or a
 *   publish run's links shown without a revision, needn't have raised.
 * - Another model's load replaces what's shown: the page shows the last model until the next one loads.
 * - Fields an edit took from a read of their own stay as shown in any answer below that read's revision: it was read
 *   before them. The rest of that answer is taken, so the revision shown stays the last answer's. Such an edit read
 *   below the revision shown is dropped: what's shown was read after it.
 */
export function modelSnapshot() {
  let shown: Print | null = null;
  // Answers and changes made on the page taken so far: a load notes it when it's sent, and sees whether one landed while
  // it was out.
  let taken = 0;
  let seen: Required<Seen>[] = [];
  const listeners = new Set<() => void>();
  const show = (next: Print | null) => {
    if (next === shown) return;
    if (next?.id !== shown?.id) seen = [];
    shown = next;
    for (const listener of listeners) listener();
  };
  /** `next`, built from `answer`, with the fields seen since that answer was read kept as shown. */
  const keepSeen = (answer: Print, next: Print | null): Print | null => {
    if (!next || !shown || next.id !== shown.id || answer.revision === undefined) return next;
    const from = shown;
    let kept = next;
    for (const { printId, fields, revision } of seen) {
      if (printId !== next.id || answer.revision >= revision) continue;
      kept = { ...kept, ...Object.fromEntries(fields.map((field) => [field, from[field]])) };
    }
    return kept;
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
      show(keepSeen(answer, join(shown, answer)));
    },
    /** Noted when a load is sent; `loaded` takes the mark back with its answer. */
    mark: (): number => taken,
    /** A load's answer, sent at `mark`; whether it was shown. */
    loaded(answer: Print, mark: number): boolean {
      const same = shown !== null && shown.id === answer.id;
      if (same && olderThanShown(shown, answer)) return false;
      if (same && mark !== taken && shown?.revision !== undefined && answer.revision === shown.revision) return false;
      taken += 1;
      show(keepSeen(answer, answer));
      return true;
    },
    /** A change made on the page itself, from what's shown. `from`: the fields it took from a read of their own. */
    edit(update: (shown: Print | null) => Print | null, from?: Seen): void {
      const below = from?.revision !== undefined && shown?.revision !== undefined && from.revision < shown.revision;
      if (below && shown?.id === from.printId) return;
      // A load out meanwhile was read before it, as a publish run's links, shown without a revision, are.
      taken += 1;
      show(update(shown));
      if (from?.revision !== undefined && shown?.id === from.printId) seen.push({ ...from, revision: from.revision });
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
