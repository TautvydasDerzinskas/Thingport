import { describe, expect, it } from "vitest";
import { recordIdFromLocation } from "../../api/prints";
import { UnauthorizedError } from "../../api/client";
import { escapeHidesAsk, failureFeedback, printAskMode } from "./printAsk";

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

describe("escapeHidesAsk", () => {
  const on = (owner: boolean) => ({ closest: () => (owner ? {} : null) }) as unknown as EventTarget;

  it("puts the question away on Escape wherever the focus is", () => {
    expect(escapeHidesAsk({ key: "Escape", defaultPrevented: false, target: on(false) })).toBe(true);
    expect(escapeHidesAsk({ key: "Escape", defaultPrevented: false, target: null })).toBe(true);
  });

  it("leaves Escape to typing, dialogs and menus, and to anything that took it already", () => {
    expect(escapeHidesAsk({ key: "Escape", defaultPrevented: false, target: on(true) })).toBe(false);
    expect(escapeHidesAsk({ key: "Escape", defaultPrevented: true, target: on(false) })).toBe(false);
    expect(escapeHidesAsk({ key: "Enter", defaultPrevented: false, target: on(false) })).toBe(false);
  });
});

describe("recordIdFromLocation", () => {
  it("reads the new record's id from where the server says it is", () => {
    expect(recordIdFromLocation("/api/print/p1/print-records/r1")).toBe("r1");
    expect(recordIdFromLocation(null)).toBeNull();
    expect(recordIdFromLocation("/api/print/p1")).toBeNull();
  });
});

describe("failureFeedback", () => {
  it("shows an error only while the model is still shown, and an ended session either way", () => {
    expect(failureFeedback(new Error("offline"), true)).toBe("error");
    // The page moved to another model meanwhile: its error isn't that model's.
    expect(failureFeedback(new Error("offline"), false)).toBeNull();
    expect(failureFeedback(new UnauthorizedError(), false)).toBe("signIn");
    expect(failureFeedback(new UnauthorizedError(), true)).toBe("signIn");
  });
});
