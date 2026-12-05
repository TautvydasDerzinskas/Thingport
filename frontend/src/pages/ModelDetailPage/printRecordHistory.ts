import type { PrintRecord } from "../../api/prints";

/** Today, or `date`, as the calendar day the user sees ("2026-01-15"), not UTC's. */
export function localPrintDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Initial loads and post-write refreshes share one generation, so only the newest read can settle the history. */
export function printRecordHistoryReader({
  generation,
  read,
  isActive,
  onStart,
  onRecords,
  onError,
}: {
  generation: { current: number };
  read: () => Promise<PrintRecord[]>;
  isActive: () => boolean;
  onStart: () => void;
  onRecords: (records: PrintRecord[]) => void;
  onError: (error: unknown) => void;
}) {
  return {
    invalidate() {
      generation.current += 1;
    },
    async refresh() {
      const request = ++generation.current;
      if (!isActive()) return;
      onStart();
      try {
        const records = await read();
        if (isActive() && request === generation.current) onRecords(records);
      } catch (error) {
        if (isActive() && request === generation.current) onError(error);
      }
    },
  };
}

/** One read shared by everyone who asks until `invalidate` (a record changed). An answer is handed on only while no
 *  change came after it was asked, so an older answer arriving late can't replace a newer one. */
export function sharedReader<T>(read: () => Promise<T>) {
  let generation = 0;
  let pending: Promise<T> | null = null;
  return {
    read(onAnswer: (value: T) => void, onError: (err: unknown) => T): Promise<T> {
      const asked = generation;
      if (!pending) {
        const current: Promise<T> = read().catch((err: unknown) => {
          // A failed read is asked again next time, unless a newer one took its place already.
          if (pending === current) pending = null;
          return onError(err);
        });
        pending = current;
      }
      const answer = pending;
      void answer.then((value) => {
        if (generation === asked) onAnswer(value);
      });
      return answer;
    },
    invalidate() {
      generation += 1;
      pending = null;
    },
  };
}

/** The most copies one record holds, as the server checks it. */
export const MAX_COPIES = 999;

/** The copies typed in a record's field: a whole number from 1 to MAX_COPIES, or null for anything else. */
export function copiesFrom(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const count = Number(text.trim());
  return count >= 1 && count <= MAX_COPIES ? count : null;
}
