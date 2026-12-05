import { describe, expect, it } from "vitest";
import type { PrintRecord } from "../../api/prints";
import { newestRecord, printAskMode } from "./printAsk";

const ask = { at: "2026-12-05T10:00:00.000Z", kind: "slicer" as const };

describe("printAskMode", () => {
  it("asks while an unprinted model waits for an answer", () => {
    expect(printAskMode({ print_count: 0, print_ask: ask }, null, false)).toEqual({ kind: "ask", ask });
  });

  it("doesn't ask with nothing waiting, once printed, or after × for that download", () => {
    expect(printAskMode({ print_count: 0, print_ask: null }, null, false)).toBeNull();
    expect(printAskMode({ print_count: 0 }, null, false)).toBeNull();
    expect(printAskMode({ print_count: 1, print_ask: ask }, null, false)).toBeNull();
    expect(printAskMode({ print_count: 0, print_ask: ask }, ask.at, false)).toBeNull();
  });

  it("asks again after × when a later download or slicer open comes in", () => {
    const later = { at: "2026-12-05T11:00:00.000Z", kind: "download" as const };
    expect(printAskMode({ print_count: 0, print_ask: later }, ask.at, false)).toEqual({ kind: "ask", ask: later });
  });

  it("confirms after Yes, printed as the model now is", () => {
    expect(printAskMode({ print_count: 1, print_ask: null }, null, true)).toEqual({ kind: "done" });
  });
});

describe("newestRecord", () => {
  const record = (id: string, createdAt: string) => ({ id, createdAt }) as PrintRecord;

  it("picks the record made last, whatever its print date", () => {
    expect(
      newestRecord([
        record("a", "2026-12-01T09:00:00.000Z"),
        record("b", "2026-12-05T09:00:00.000Z"),
        record("c", "2026-12-03T09:00:00.000Z"),
      ])?.id,
    ).toBe("b");
    expect(newestRecord([])).toBeNull();
  });
});
