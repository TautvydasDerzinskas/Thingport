import { afterEach, describe, expect, it, vi } from "vitest";
import { closeLanes, LanesClosedError, reopenLanesForTest, withModel } from "../src/modelFiles/lane";
import { shutDown } from "../src/lifecycle";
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
      close: vi.fn<() => number>(() => order.push("close")),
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
});
