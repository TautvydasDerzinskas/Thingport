import { afterEach, describe, expect, it, vi } from "vitest";
import { closeLanes, LanesClosedError, pauseTurns, reopenLanesForTest, withModel } from "../src/modelFiles/lane";
import { graceFrom, shutDown } from "../src/lifecycle";
import { PrismaClient } from "@prisma/client";

// A stop (src/lifecycle.ts): turns under way finish within the grace, new ones are refused with a 503, and the server
// and database are let go after.

afterEach(() => reopenLanesForTest());

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe("closing the lanes on a stop", () => {
  it("lets a turn under way finish, and refuses one asked for after", async () => {
    const held = gate();
    let finished = false;
    const turn = withModel("stop-1", "saving", async () => {
      await held.opened;
      finished = true;
    });
    const closing = closeLanes(5_000);
    await expect(withModel("stop-2", "late", async () => undefined)).rejects.toBeInstanceOf(LanesClosedError);
    await expect(withModel("stop-2", "late", async () => undefined)).rejects.toMatchObject({ status: 503 });
    held.open();
    await turn;
    expect(finished).toBe(true);
    expect(await closing).toEqual({ drained: true, cut: [] });
  });

  it("refuses a turn asked for after a stop at once, though a backup is holding every model", async () => {
    const release = (await pauseTurns(1_000))!;
    try {
      const closing = closeLanes(5_000);
      let refused: unknown = null;
      withModel("stop-held", "late", async () => undefined).catch((err: unknown) => (refused = err));
      await new Promise((resolve) => setImmediate(resolve));
      expect(refused).toBeInstanceOf(LanesClosedError);
      await closing;
    } finally {
      release();
    }
  });

  it("stops waiting once the grace is up, and names the models still held", async () => {
    const held = gate();
    const turn = withModel("stop-3", "slow", () => held.opened);
    expect(await closeLanes(30)).toEqual({ drained: false, cut: ["stop-3"] });
    held.open();
    await turn;
  });
});

describe("shutting down", () => {
  it("closes the server, waits for the turns, then cuts what's left and lets the database go", async () => {
    const order: string[] = [];
    const server = {
      close: vi.fn<(ended: () => void) => void>((ended) => {
        order.push("close");
        ended();
      }),
      closeIdleConnections: vi.fn<() => number>(() => order.push("idle")),
      closeAllConnections: vi.fn<() => number>(() => order.push("all")),
    };
    const disconnect = vi.spyOn(PrismaClient.prototype, "$disconnect").mockImplementation(async () => {
      order.push("db");
    });
    try {
      const held = gate();
      const turn = withModel("stop-4", "saving", async () => {
        await held.opened;
        order.push("turn");
      });
      const stopping = shutDown(server as never, 5_000);
      await new Promise((resolve) => setImmediate(resolve));
      expect(order).toEqual(["close", "idle"]);
      held.open();
      await turn;
      await stopping;
      expect(order).toEqual(["close", "idle", "turn", "all", "db"]);
    } finally {
      disconnect.mockRestore();
    }
  });

  it("gives a request under way outside any turn the grace, and cuts it once that's up", async () => {
    const disconnect = vi.spyOn(PrismaClient.prototype, "$disconnect").mockResolvedValue();
    try {
      let cut = false;
      let end = () => {};
      const server = {
        close: vi.fn<(ended: () => void) => void>((ended) => {
          end = ended;
        }),
        closeIdleConnections: vi.fn<() => void>(),
        closeAllConnections: vi.fn<() => void>(() => {
          cut = true;
        }),
      };
      // The request ends within the grace: nothing is cut before it does.
      const stopping = shutDown(server as never, 5_000);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(cut).toBe(false);
      end();
      await stopping;
      expect(cut).toBe(true);

      // One that doesn't is cut once the grace is up.
      reopenLanesForTest();
      cut = false;
      const started = Date.now();
      await shutDown({ ...server, close: vi.fn<(ended: () => void) => void>() } as never, 50);
      expect(cut).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    } finally {
      disconnect.mockRestore();
    }
  });

  it.each([
    [undefined, 8000],
    ["", 8000],
    ["2500", 2500],
    ["0", 0],
    ["8s", 8000],
    ["-5", 8000],
  ])("reads SHUTDOWN_GRACE_MS %o as %d ms", (value, ms) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(graceFrom(value)).toBe(ms);
    } finally {
      warn.mockRestore();
    }
  });
});
