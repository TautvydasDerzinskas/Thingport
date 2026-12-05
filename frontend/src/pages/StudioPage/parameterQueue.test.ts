import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parameterQueue, type ParameterChange } from "./parameterQueue";

describe("parameterQueue", () => {
  let sent: ParameterChange[];
  let answer: unknown;
  const send = (change: ParameterChange) => {
    sent.push(change);
    return Promise.resolve(answer);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    answer = [];
  });
  afterEach(() => vi.useRealTimers());

  it("sends a run of values as one change once they stop coming", () => {
    const queue = parameterQueue(send, 300);
    queue.later("wall", 3);
    vi.advanceTimersByTime(200);
    queue.later("wall", 4);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([{ name: "wall", value: 4 }]);
  });

  it("sends at once on flush, and nothing when dropped", () => {
    const queue = parameterQueue(send, 300);
    queue.later("wall", 3);
    queue.flush("wall");
    queue.later("gap", 1);
    queue.drop("gap");
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([{ name: "wall", value: 3 }]);
  });

  it("keeps the value on its way when the unit changes before the design shows it", async () => {
    const queue = parameterQueue(send, 300);
    queue.later("p", 3);
    // The field is left for the unit menu, which sends 3; the design still shows 2.
    queue.flush("p");
    queue.unit("p", "in", 2);
    expect(sent).toEqual([
      { name: "p", value: 3 },
      { name: "p", value: 3, unit: "in" },
    ]);
    // Once the design shows 3 it's no longer on its way: an undo back to 2 is what a later unit change keeps.
    await vi.runAllTimersAsync();
    queue.seen([{ name: "p", value: 3 }]);
    queue.unit("p", "mm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 2, unit: "mm" });
  });

  it("keeps a value a later send still carries when an earlier send of it is refused", async () => {
    const answers: ((result: unknown) => void)[] = [];
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => answers.push(resolve));
    }, 300);
    queue.later("p", 3);
    queue.flush("p");
    queue.unit("p", "in", 2);
    // The first send is refused while the one with the unit is still on its way.
    answers[0](null);
    await vi.runAllTimersAsync();
    queue.unit("p", "cm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 3, unit: "cm" });
  });

  it("forgets a refused value", async () => {
    const queue = parameterQueue(send, 300);
    answer = null;
    queue.later("p", -5);
    queue.flush("p");
    await vi.runAllTimersAsync();
    queue.unit("p", "cm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 2, unit: "cm" });
  });
});
