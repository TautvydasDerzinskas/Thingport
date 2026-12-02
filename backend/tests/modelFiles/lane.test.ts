import { describe, expect, it } from "vitest";
import {
  assertLane,
  assertNoLane,
  inTurn,
  LaneNestingError,
  openTurnCount,
  outsideLanes,
  settleDetached,
  startDetached,
  withModel,
  withModels,
  type Lane,
} from "../../src/modelFiles/lane";
import { scheduleRender } from "../../src/services/modelPreviewJobs";
import { claim, ClaimNestingError } from "../../src/modelFiles/claim";
import { prisma } from "../../src/db";

// The model lane (src/modelFiles/lane.ts): one turn per model, first in first out, no nesting, and work a turn starts
// without waiting for it runs after it, outside every lane.

/** A promise and the call that settles it, for holding a turn open. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Lets every queued continuation run. */
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("the model lane", () => {
  it("runs one turn of a model at a time, in the order they were asked for", async () => {
    const order: string[] = [];
    const held = gate();
    const first = withModel("m1", "first", async () => {
      order.push("first starts");
      await held.opened;
      order.push("first ends");
    });
    const second = withModel("m1", "second", async () => void order.push("second"));
    const third = withModel("m1", "third", async () => void order.push("third"));
    await drain();
    expect(order).toEqual(["first starts"]);
    held.open();
    await Promise.all([first, second, third]);
    expect(order).toEqual(["first starts", "first ends", "second", "third"]);
  });

  it("lets turns of different models run at once", async () => {
    const held = gate();
    const first = withModel("a1", "first", () => held.opened);
    let other = false;
    await withModel("b1", "other", async () => void (other = true));
    expect(other).toBe(true);
    held.open();
    await first;
  });

  it("takes several models in sorted order, so two turns asking in opposite orders both finish", async () => {
    const held = gate();
    const blocker = withModel("x2", "blocker", () => held.opened);
    const order: string[] = [];
    const forward = withModels(["x1", "x2"], "forward", async (lane) => void order.push(lane.printIds.join("+")));
    const backward = withModels(
      ["x2", "x1", "x2"],
      "backward",
      async (lane) => void order.push(lane.printIds.join("+")),
    );
    await drain();
    expect(order).toEqual([]);
    held.open();
    await Promise.all([blocker, forward, backward]);
    expect(order).toEqual(["x1+x2", "x1+x2"]);
  });

  it("refuses a lane inside another turn, of the same model or another", async () => {
    await withModel("n1", "outer", async () => {
      await expect(withModel("n1", "inner", async () => undefined)).rejects.toThrow(LaneNestingError);
      await expect(withModel("n2", "inner", async () => undefined)).rejects.toThrow(LaneNestingError);
    });
  });

  it("refuses a database query or another claim inside the claim: it holds file calls only", async () => {
    await claim(async () => {
      await expect(prisma.print.count()).rejects.toThrow("inside the claim, which holds file calls only");
      await expect(claim(async () => undefined)).rejects.toThrow(ClaimNestingError);
    });
    // And none of it outlives the claim.
    await expect(prisma.print.count()).resolves.toEqual(expect.any(Number));
  });

  it("refuses a lane inside the claim: lanes come first", async () => {
    await claim(async () => {
      await expect(withModel("s1", "inside", async () => undefined)).rejects.toThrow(LaneNestingError);
    });
    await withModel("s1", "outside", () => claim(async () => undefined));
  });

  it("frees the model when a turn throws", async () => {
    await expect(
      withModel("t1", "failing", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await withModel("t1", "next", async () => "ran")).toBe("ran");
    expect(openTurnCount()).toBe(0);
  });

  it("runs afterCommit's work once the turn has ended, outside every lane, even when the turn throws", async () => {
    const seen: { inTurn: boolean; held: boolean }[] = [];
    let release!: () => void;
    const ran = new Promise<void>((resolve) => (release = resolve));
    const task = async () => {
      // A lane of the same model is free by now.
      const held = await withModel("c1", "after", async () => false).catch(() => true);
      seen.push({ inTurn: inTurn(), held });
      release();
    };
    await expect(
      withModel("c1", "committing", async (lane) => {
        lane.afterCommit("check", task);
        expect(seen).toEqual([]);
        throw new Error("after the commit");
      }),
    ).rejects.toThrow("after the commit");
    await ran;
    expect(seen).toEqual([{ inTurn: false, held: false }]);
  });

  it("refuses a writer handed a lane that has ended, or that holds another model", async () => {
    let kept!: Lane;
    await withModel("w1", "short", async (lane) => {
      kept = lane;
      expect(() => assertLane(lane, "w1")).not.toThrow();
      expect(() => assertLane(lane, "w2")).toThrow(/holds w1, not w2/);
    });
    expect(kept.open).toBe(false);
    expect(() => assertLane(kept, "w1")).toThrow(/has ended/);
    await expect(kept.tx(async () => undefined)).rejects.toThrow(/has ended/);
  });

  it("refuses a download or a worker start inside a turn, under tests", async () => {
    expect(() => assertNoLane("A download")).not.toThrow();
    await withModel("d1", "turn", async () => {
      expect(() => assertNoLane("A download")).toThrow(/A download inside the turn turn of d1/);
    });
  });

  it("starts detached work with no turn's context", async () => {
    let seen: boolean | undefined;
    await withModel("e1", "turn", async () => {
      startDetached("check", async () => {
        seen = inTurn();
      });
    });
    await settleDetached();
    expect(seen).toBe(false);
  });

  it("counts the turns running and queued now", async () => {
    const held = gate();
    const turn = withModel("o1", "open", () => held.opened);
    const queued = withModel("o1", "queued", async () => undefined);
    await drain();
    expect(openTurnCount()).toBe(2);
    held.open();
    await Promise.all([turn, queued]);
    expect(openTurnCount()).toBe(0);
  });
});

// Lane 3: every scheduler a turn reaches starts its work with no turn's context, whoever asks.
describe("schedulers a turn reaches", () => {
  it("runs a render queued inside a turn outside it", async () => {
    let seen: boolean | undefined;
    let render!: Promise<boolean>;
    await withModel("r1", "turn", async () => {
      render = scheduleRender("image", async () => inTurn());
    });
    seen = await render;
    expect(seen).toBe(false);
  });

  it("runs a timer set through outsideLanes inside a turn with no turn's context", async () => {
    let seen: boolean | undefined;
    const fired = new Promise<void>((resolve) => {
      void withModel("r2", "turn", async () => {
        outsideLanes(() =>
          setTimeout(() => {
            seen = inTurn();
            resolve();
          }, 0),
        );
        // Still in the turn when the timer is set.
        expect(inTurn()).toBe(true);
      });
    });
    await fired;
    expect(seen).toBe(false);
  });

  it.each([
    ["services/printProfileService.ts", "startProfileFill"],
    ["services/printProfileService.ts", "scheduleProfileFill"],
    ["services/licenseService.ts", "startLicenseFill"],
    ["services/licenseService.ts", "scheduleLicenseFill"],
    ["services/aiCategorizationService.ts", "enqueueAiCategorization"],
    ["services/aiDescriptionService.ts", "enqueueAiDescription"],
    ["services/modelPreviewJobs.ts", "scheduleRender"],
  ])("%s's %s leaves the caller's turn", async (file, name) => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");
    const start = source.search(new RegExp(`export function ${name}[<(]`));
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf("\n}\n", start));
    expect(body).toMatch(/outsideLanes\(|startDetached\(/);
  });
});
