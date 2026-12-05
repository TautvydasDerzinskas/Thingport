import type { PrintRecord } from "../../api/prints";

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
