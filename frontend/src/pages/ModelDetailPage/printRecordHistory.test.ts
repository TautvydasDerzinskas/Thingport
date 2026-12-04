import { expect, it, vi } from "vitest";
import type { PrintRecord } from "../../api/prints";
import { printRecordHistoryReader } from "./printRecordHistory";

function deferred() {
  let resolve!: (records: PrintRecord[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<PrintRecord[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function setup() {
  const initial = deferred();
  const refreshed = deferred();
  let records: PrintRecord[] | null = null;
  let error: unknown = null;
  let active = true;
  const reader = printRecordHistoryReader({
    generation: { current: 0 },
    read: vi
      .fn<() => Promise<PrintRecord[]>>()
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refreshed.promise),
    isActive: () => active,
    onStart: () => {
      records = null;
      error = null;
    },
    onRecords: (value) => {
      records = value;
    },
    onError: (value) => {
      error = value;
    },
  });
  return {
    reader,
    initial,
    refreshed,
    state: () => ({ records, error }),
    stop: () => {
      active = false;
    },
  };
}

it.each([{ records: [] }, { records: [{ id: "new-record" } as PrintRecord] }])(
  "keeps the refreshed history when the initial read finishes last: %j",
  async ({ records }) => {
    const s = setup();
    const first = s.reader.refresh();
    const second = s.reader.refresh();
    s.refreshed.resolve(records);
    await second;
    s.initial.resolve([{ id: "old-record" } as PrintRecord]);
    await first;
    expect(s.state()).toEqual({ records, error: null });
  },
);

it("ignores errors from superseded requests", async () => {
  const s = setup();
  const first = s.reader.refresh();
  const second = s.reader.refresh();
  s.refreshed.resolve([]);
  await second;
  s.initial.reject(new Error("old error"));
  await first;
  expect(s.state()).toEqual({ records: [], error: null });
});

it("leaves unavailable history and its error after the newest request fails, even if an older read succeeds", async () => {
  const s = setup();
  const first = s.reader.refresh();
  const second = s.reader.refresh();
  const failure = new Error("refresh failed");
  s.refreshed.reject(failure);
  await second;
  s.initial.resolve([]);
  await first;
  expect(s.state()).toEqual({ records: null, error: failure });
});

it.each(["unmount", "effect cleanup"])("does not publish results after %s", async (reason) => {
  const s = setup();
  const first = s.reader.refresh();
  if (reason === "unmount") s.stop();
  else s.reader.invalidate();
  s.initial.resolve([]);
  await first;
  expect(s.state()).toEqual({ records: null, error: null });
});
