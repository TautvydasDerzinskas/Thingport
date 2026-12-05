import { expect, it, vi } from "vitest";
import type { PrintRecord } from "../../api/prints";
import { copiesFrom, MAX_COPIES, printRecordHistoryReader, sharedReader } from "./printRecordHistory";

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

/** A promise of any type to settle by hand. */
function settleable<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it("shares one read, and drops an answer asked before a change that arrives after a newer one", async () => {
  const before = settleable<string>();
  const after = settleable<string>();
  const read = vi.fn<() => Promise<string>>().mockReturnValueOnce(before.promise).mockReturnValueOnce(after.promise);
  const reader = sharedReader(read);
  const answers: string[] = [];
  const onError = () => "none";

  void reader.read((value) => answers.push(value), onError);
  void reader.read((value) => answers.push(value), onError);
  expect(read).toHaveBeenCalledTimes(1);
  reader.invalidate();
  void reader.read((value) => answers.push(value), onError);
  expect(read).toHaveBeenCalledTimes(2);

  after.resolve("P2");
  await after.promise;
  before.resolve("P1");
  await before.promise;
  await Promise.resolve();
  expect(answers).toEqual(["P2"]);
});

it("reads again after a failure, and a late failure doesn't drop a newer read", async () => {
  const first = settleable<string>();
  const second = settleable<string>();
  const read = vi
    .fn<() => Promise<string>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue("P3");
  const reader = sharedReader(read);
  const onError = () => "none";

  void reader.read(() => {}, onError);
  reader.invalidate();
  void reader.read(() => {}, onError);
  first.reject(new Error("offline"));
  await first.promise.catch(() => {});
  await Promise.resolve();
  // The newer read is still the shared one.
  void reader.read(() => {}, onError);
  expect(read).toHaveBeenCalledTimes(2);

  second.reject(new Error("offline"));
  await second.promise.catch(() => {});
  await Promise.resolve();
  expect(await reader.read(() => {}, onError)).toBe("P3");
  expect(read).toHaveBeenCalledTimes(3);
});

it("takes whole copies from 1 to the most a record holds, and turns nothing else into a number", () => {
  expect(copiesFrom("1")).toBe(1);
  expect(copiesFrom(" 12 ")).toBe(12);
  expect(copiesFrom(String(MAX_COPIES))).toBe(MAX_COPIES);
  for (const text of ["1.5", "1000", "0", "", "-2", "1e2", "two"]) expect(copiesFrom(text)).toBeNull();
});
