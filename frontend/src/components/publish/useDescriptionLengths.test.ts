import { afterEach, describe, expect, it, vi } from "vitest";
import type { DescriptionLengths } from "../../api/publish";

// The hook as a mounted component runs it, without a DOM: each useState is a cell kept between renders, and an effect
// runs again, after its cleanup, when its dependencies change.
const cells: unknown[] = [];
const cleanups: ((() => void) | void)[] = [];
let cursor = 0;
vi.mock("react", () => ({
  useState: <T>(initial: T) => {
    const index = cursor++;
    if (!(index in cells)) cells[index] = initial;
    return [cells[index], (next: T) => (cells[index] = next)];
  },
  useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
    const index = cursor++;
    const last = cells[index] as unknown[] | undefined;
    if (last && last.every((dep, i) => Object.is(dep, deps[i]))) return;
    cells[index] = deps;
    cleanups[index]?.();
    cleanups[index] = effect();
  },
}));
// Typing has stopped: the text as it is now is the one measured.
vi.mock("../../hooks/useDebouncedValue", () => ({ useDebouncedValue: <T>(value: T) => value }));
const asked: { text: string; settle: (lengths: DescriptionLengths | null) => void }[] = [];
vi.mock("../../api/publish", () => ({
  publishApi: {
    descriptionLengths: (text: string, signal?: AbortSignal) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
        asked.push({ text, settle: (lengths) => (lengths ? resolve(lengths) : reject(new Error("down"))) });
      }),
  },
}));

const { MEASURE_MS, useDescriptionLengths } = await import("./useDescriptionLengths");
const render = (description: string, wanted = true) => {
  cursor = 0;
  return useDescriptionLengths(description, wanted);
};
const answered = async (lengths: DescriptionLengths | null) => {
  asked.at(-1)?.settle(lengths);
  await new Promise((resolve) => setTimeout(resolve));
};

afterEach(() => {
  cells.length = 0;
  cleanups.length = 0;
  asked.length = 0;
});

describe("a description measured as sites count it", () => {
  it("is only ever the measure of the text as it is now", async () => {
    const long = "x".repeat(3001);
    // Not yet measured: neither nothing nor the length as typed.
    expect(render(long)).toBeUndefined();
    await answered({ html: 3001, markdown: 3001, text: 3001, linksTooLong: false });
    expect(render(long)).toEqual({ html: 3001, markdown: 3001, text: 3001, linksTooLong: false });
    // Changed, its old measure no longer stands; one the server couldn't make leaves the length as typed.
    expect(render("x")).toBeUndefined();
    await answered(null);
    expect(render("x")).toBeNull();
    expect(asked.map((a) => a.text)).toEqual([long, "x"]);
  });

  it("is asked for once a text, an answer that failed standing until the text changes", async () => {
    expect(render("Print flat.")).toBeUndefined();
    await answered(null);
    expect(render("Print flat.")).toBeNull();
    // Its only site unticked and ticked again: nothing asked again, so nothing pending.
    expect(render("Print flat.", false)).toBeNull();
    expect(render("Print flat.")).toBeNull();
    expect(asked.map((a) => a.text)).toEqual(["Print flat."]);
  });

  it("gives up on a measure the server doesn't answer, leaving the length as typed", async () => {
    vi.useFakeTimers();
    try {
      expect(render("Print flat.")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(MEASURE_MS - 1);
      expect(render("Print flat.")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(render("Print flat.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is nothing for a blank one, and not asked for before there's a site to measure it for", () => {
    expect(render("  ")).toEqual({ html: 0, markdown: 0, text: 0, linksTooLong: false });
    expect(render("Print flat.", false)).toBeNull();
    expect(asked).toEqual([]);
  });
});
