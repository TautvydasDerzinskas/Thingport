import { beforeEach, describe, expect, it, vi } from "vitest";

// Redpah keeps its sign-in in page storage, so Grab asks each open redpah.com tab for it.
/** `answersFrom`: the page the tab shows by the time Grab reads it, when it moved on after it was found. */
type Tab = {
  id?: number;
  url?: string;
  answersFrom?: string;
  token?: string | null;
  fails?: boolean;
  storageFails?: boolean;
};
const PAGE = "https://redpah.com/products/1";
let tabs: Tab[] = [];
const queried: unknown[] = [];

vi.stubGlobal("chrome", {
  tabs: {
    query: async (info: unknown) => {
      queried.push(info);
      return tabs.map(({ id, url = PAGE }) => ({ id, url }));
    },
  },
  scripting: {
    executeScript: async ({ target, func }: { target: { tabId: number }; func: () => unknown }) => {
      const tab = tabs.find((t) => t.id === target.tabId)!;
      if (tab.fails) throw new Error("Cannot access contents of the page");
      // The injected function itself, run against the tab's page and storage, as it runs in the page.
      vi.stubGlobal("location", new URL(tab.answersFrom ?? tab.url ?? PAGE));
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => {
          if (tab.storageFails) throw new DOMException("The operation is insecure.", "SecurityError");
          return key === "redpah_auth_token" ? (tab.token ?? null) : null;
        },
      });
      return [{ result: func() }];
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

  it("knows nothing from a subdomain tab without one, as its storage isn't the site's", async () => {
    tabs = [{ id: 1, url: "https://www.redpah.com/", token: null }];
    expect(await redpahSession.read()).toBeUndefined();
    tabs = [{ id: 1, url: "https://www.redpah.com/", token: TOKEN }];
    expect((await redpahSession.read())?.value).toBe(TOKEN);
  });

  it("judges a sign-out by the page that answered, not the one the tab showed when it was found", async () => {
    tabs = [{ id: 1, url: "https://redpah.com/", answersFrom: "https://www.redpah.com/", token: null }];
    expect(await redpahSession.read()).toBeUndefined();
    tabs = [{ id: 1, url: "https://www.redpah.com/", answersFrom: "https://redpah.com/", token: null }];
    expect(await redpahSession.read()).toBeNull();
  });

  it("knows nothing from a redpah.com tab whose storage can't be read, rather than call it signed out", async () => {
    tabs = [{ id: 1, storageFails: true }];
    expect(await redpahSession.read()).toBeUndefined();
    tabs = [
      { id: 1, storageFails: true },
      { id: 2, token: null },
    ];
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
