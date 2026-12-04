import { beforeEach, describe, expect, it, vi } from "vitest";

// Redpah keeps its sign-in in page storage, so Grab asks each open redpah.com tab for it.
type Tab = { id?: number; token?: string | null; fails?: boolean };
let tabs: Tab[] = [];
const queried: unknown[] = [];

vi.stubGlobal("chrome", {
  tabs: {
    query: async (info: unknown) => {
      queried.push(info);
      return tabs.map(({ id }) => ({ id }));
    },
  },
  scripting: {
    executeScript: async ({ target }: { target: { tabId: number } }) => {
      const tab = tabs.find((t) => t.id === target.tabId)!;
      if (tab.fails) throw new Error("Cannot access contents of the page");
      return [{ result: tab.token ?? null }];
    },
  },
});

const { redpahSession } = await import("./session");

// A token in the site's shape, made up.
const TOKEN = "123|abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN01234567";

describe("Redpah's sign-in, read from an open tab's storage", () => {
  beforeEach(() => {
    tabs = [];
    queried.length = 0;
  });

  it("sends the token a redpah.com tab keeps", async () => {
    tabs = [{ id: 1, token: TOKEN }];
    expect(await redpahSession.read()).toEqual({ value: TOKEN, body: { token: TOKEN }, userId: null });
    expect(queried).toEqual([{ url: ["*://redpah.com/*", "*://*.redpah.com/*"] }]);
  });

  it("asks the next tab when one can't be reached or is still loading", async () => {
    tabs = [{ id: 1, fails: true }, { id: undefined }, { id: 2, token: TOKEN }];
    expect((await redpahSession.read())?.value).toBe(TOKEN);
  });

  it("says signed out when a tab has no token, or one that isn't", async () => {
    tabs = [{ id: 1, token: null }];
    expect(await redpahSession.read()).toBeNull();
    tabs = [{ id: 1, token: "not a token" }];
    expect(await redpahSession.read()).toBeNull();
  });

  it("knows nothing with no tab to ask, or none that answered", async () => {
    expect(await redpahSession.read()).toBeUndefined();
    tabs = [{ id: 1, fails: true }];
    expect(await redpahSession.read()).toBeUndefined();
  });

  it("clears the sign-in it sent once the user signs out there", () => {
    expect(redpahSession.signedOut).toEqual({ token: null });
  });
});
