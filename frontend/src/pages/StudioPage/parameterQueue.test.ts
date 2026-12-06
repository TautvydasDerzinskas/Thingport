import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parameterQueue, savingSend, type ParameterChange } from "./parameterQueue";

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
    queue.later("wall", 3, 2);
    vi.advanceTimersByTime(200);
    queue.later("wall", 4, 2);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([{ name: "wall", value: 4 }]);
  });

  it("sends at once on flush, and nothing when dropped", () => {
    const queue = parameterQueue(send, 300);
    queue.later("wall", 3, 2);
    queue.flush("wall");
    queue.later("gap", 1, 0);
    queue.drop("gap");
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([{ name: "wall", value: 3 }]);
  });

  it("keeps the value on its way when the unit changes before the design shows it", async () => {
    const queue = parameterQueue(send, 300);
    queue.later("p", 3, 2);
    // The field is left for the unit menu, which sends 3; the design still shows 2.
    queue.flush("p");
    queue.unit("p", "in", 2);
    expect(sent).toEqual([
      { name: "p", value: 3 },
      { name: "p", value: 3, unit: "in" },
    ]);
    // Once its send is answered it's no longer on its way: an undo back to 2 is what a later unit change keeps.
    await vi.runAllTimersAsync();
    queue.unit("p", "mm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 2, unit: "mm" });
  });

  it("keeps a value a later send still carries when an earlier send of it is refused", async () => {
    const answers: ((result: unknown) => void)[] = [];
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => answers.push(resolve));
    }, 300);
    queue.later("p", 3, 2);
    queue.flush("p");
    queue.unit("p", "in", 2);
    // The first send is refused while the one with the unit is still on its way.
    answers[0](null);
    await vi.runAllTimersAsync();
    queue.unit("p", "cm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 3, unit: "cm" });
  });

  it("takes an answer for the send it answers, not for a later one of the same number", async () => {
    const answers: ((result: unknown) => void)[] = [];
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => answers.push(resolve));
    }, 300);
    for (const value of [2, 7, 2]) {
      queue.later("p", value, 0);
      queue.flush("p");
    }
    // The first 2 and the 7 are answered, so the design shows 7; the last 2 is still on its way.
    answers[0]([]);
    answers[1]([]);
    await vi.runAllTimersAsync();
    queue.unit("p", "in", 7);
    expect(sent.at(-1)).toEqual({ name: "p", value: 2, unit: "in" });
  });

  it("holds a value while it waits and while it's on its way, for a field made meanwhile", async () => {
    let reply!: (result: unknown) => void;
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => (reply = resolve));
    }, 300);
    expect(queue.held("p")).toBeUndefined();
    queue.later("p", 11, 10);
    expect(queue.held("p")).toBe(11);
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([{ name: "p", value: 11 }]);
    expect(queue.held("p")).toBe(11);
    reply([]);
    await vi.runAllTimersAsync();
    expect(queue.held("p")).toBeUndefined();
    queue.later("p", 12, 10);
    queue.drop("p");
    expect(queue.held("p")).toBeUndefined();
  });

  it("sends nothing for a value the parameter comes to anyway", async () => {
    const answers: ((result: unknown) => void)[] = [];
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => answers.push(resolve));
    }, 300);
    // A step up and back down again, with the design at 2.
    queue.later("p", 3, 2);
    queue.later("p", 2, 2);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);
    // A step sent, then the field left on it, while it's on its way and once the design shows it.
    queue.later("p", 3, 2);
    vi.advanceTimersByTime(300);
    queue.later("p", 3, 2);
    vi.advanceTimersByTime(300);
    answers[0]([]);
    await vi.runAllTimersAsync();
    queue.later("p", 3, 3);
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([{ name: "p", value: 3 }]);
    // Typed back to 3 while a step to 4 is still on its way: 3 goes too, to take it back.
    queue.later("p", 4, 3);
    vi.advanceTimersByTime(300);
    queue.later("p", 3, 3);
    vi.advanceTimersByTime(300);
    expect(sent.map((change) => change.value)).toEqual([3, 4, 3]);
  });

  it("holds a unit until its own send is answered, whatever a later send of the value alone does", async () => {
    const answers: ((result: unknown) => void)[] = [];
    const queue = parameterQueue((change) => {
      sent.push(change);
      return new Promise((resolve) => answers.push(resolve));
    }, 300);
    expect(queue.unitHeld("p")).toBeUndefined();
    queue.unit("p", "in", 2);
    expect(queue.unitHeld("p")).toBe("in");
    queue.later("p", 5, 2);
    queue.flush("p");
    expect(queue.unitHeld("p")).toBe("in");
    // The unit is refused while the value after it is still on its way: it isn't held any more, the value is.
    answers[0](null);
    await vi.runAllTimersAsync();
    expect(queue.unitHeld("p")).toBeUndefined();
    expect(queue.held("p")).toBe(5);
    // Another unit, answered, while a value sent after it is still on its way.
    queue.unit("p", "cm", 2);
    queue.later("p", 6, 2);
    queue.flush("p");
    answers[2]([]);
    await vi.runAllTimersAsync();
    expect(queue.unitHeld("p")).toBeUndefined();
  });

  it("tells a subscriber of each change to what's waiting or on its way", async () => {
    const queue = parameterQueue(send, 300);
    const heard = vi.fn<() => void>();
    const stop = queue.subscribe(heard);
    const seen = () => [heard.mock.calls.length, queue.version()];
    queue.later("p", 3, 2);
    expect(seen()).toEqual([1, 1]);
    queue.drop("p");
    expect(seen()).toEqual([2, 2]);
    queue.later("p", 4, 2);
    queue.flush("p");
    // Waiting, then sent.
    expect(seen()).toEqual([4, 4]);
    await vi.runAllTimersAsync();
    // Answered.
    expect(seen()).toEqual([5, 5]);
    stop();
    queue.later("p", 6, 4);
    expect(heard).toHaveBeenCalledTimes(5);
  });

  it("holds a value until it's saved, though the design shows it at once", async () => {
    let save!: () => void;
    const saves = vi.fn<() => Promise<void>>(() => new Promise<void>((resolve) => (save = resolve)));
    const queue = parameterQueue(
      savingSend(async (change: ParameterChange) => {
        sent.push(change);
        return [];
      }, saves),
      300,
    );
    queue.later("p", 3, 2);
    queue.flush("p");
    await vi.runAllTimersAsync();
    expect(queue.held("p")).toBe(3);
    save();
    await vi.runAllTimersAsync();
    expect(queue.held("p")).toBeUndefined();
    // A refused one doesn't wait for saves.
    const refused = savingSend(async () => null, saves);
    expect(await refused({})).toBeNull();
    expect(saves).toHaveBeenCalledTimes(1);
  });

  it("drops what's waiting for a parameter the design no longer has", () => {
    const queue = parameterQueue(send, 300);
    queue.later("spare", 3, 2);
    queue.later("wall", 5, 4);
    queue.present(["wall", "body_r"]);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([{ name: "wall", value: 5 }]);
  });

  it("forgets a refused value", async () => {
    const queue = parameterQueue(send, 300);
    answer = null;
    queue.later("p", -5, 2);
    queue.flush("p");
    await vi.runAllTimersAsync();
    queue.unit("p", "cm", 2);
    expect(sent.at(-1)).toEqual({ name: "p", value: 2, unit: "cm" });
  });

  it("sends everything waiting at once on flushAll, as the page lets go of the design", () => {
    const queue = parameterQueue(send, 300);
    queue.later("wall", 3, 2);
    queue.later("gap", 0.4, 0.2);
    queue.flushAll();
    expect(sent).toEqual([
      { name: "wall", value: 3 },
      { name: "gap", value: 0.4 },
    ]);
    vi.advanceTimersByTime(300);
    expect(sent).toHaveLength(2);
  });

  it("lets go of a value and unit whose send failed", async () => {
    const queue = parameterQueue(() => Promise.reject(new Error("apply failed")), 300);
    queue.unit("p", "cm", 2);
    queue.later("p", 5, 2);
    queue.flush("p");
    expect([queue.held("p"), queue.unitHeld("p")]).toEqual([5, "cm"]);
    await vi.runAllTimersAsync();
    expect([queue.held("p"), queue.unitHeld("p")]).toEqual([undefined, undefined]);
  });
});
