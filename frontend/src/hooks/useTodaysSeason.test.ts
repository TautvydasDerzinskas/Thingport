import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchLocalDay } from "./useTodaysSeason";

/** A page that can be hidden and shown again. */
class Page extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  show(state: DocumentVisibilityState) {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

describe("watchLocalDay", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("calls just after each local midnight, and not before", () => {
    vi.setSystemTime(new Date(2027, 1, 13, 23, 59, 0));
    const onDay = vi.fn<() => void>();
    const stop = watchLocalDay(onDay, new Page() as unknown as Document);
    vi.advanceTimersByTime(59_000);
    expect(onDay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(onDay).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(onDay).toHaveBeenCalledTimes(2);
    stop();
  });

  it("calls again when the page is shown after being hidden, as after a laptop's sleep", () => {
    vi.setSystemTime(new Date(2027, 1, 13, 12, 0, 0));
    const onDay = vi.fn<() => void>();
    const page = new Page();
    const stop = watchLocalDay(onDay, page as unknown as Document);
    page.show("hidden");
    expect(onDay).not.toHaveBeenCalled();
    page.show("visible");
    expect(onDay).toHaveBeenCalledTimes(1);
    stop();
  });

  it("stops calling once stopped", () => {
    vi.setSystemTime(new Date(2027, 1, 13, 23, 59, 0));
    const onDay = vi.fn<() => void>();
    const page = new Page();
    watchLocalDay(onDay, page as unknown as Document)();
    vi.advanceTimersByTime(2 * 60 * 1000);
    page.show("visible");
    expect(onDay).not.toHaveBeenCalled();
  });
});
