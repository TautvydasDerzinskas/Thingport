import { beforeEach, describe, expect, it, vi } from "vitest";

const apiCall = vi.hoisted(() => vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>());
vi.mock("../../background/api", () => ({ apiCall, requireConfig: vi.fn() }));
const sendMessage = vi.fn<(message: unknown) => Promise<unknown>>();
const removeTab = vi.fn<(tabId: number) => Promise<void>>();
const getTab = vi.fn<(tabId: number) => Promise<Partial<chrome.tabs.Tab>>>();
vi.stubGlobal("chrome", { runtime: { sendMessage }, tabs: { remove: removeTab, get: getTab } });

const { catchThingportSignIn } = await import("./signIn");
const { thingiverseHandlers } = await import("./background");

const TOKEN = "0123456789abcdef0123456789abcdef";
const back = (state: string) =>
  `https://www.thingiverse.com/#redirect_uri=https%3A%2F%2Fwww.thingiverse.com%2F&state=${state}&access_token=${TOKEN}`;

describe("a Thingport sign-in coming back to thingiverse.com", () => {
  beforeEach(() => {
    sendMessage.mockReset().mockResolvedValue(undefined);
    removeTab.mockReset().mockResolvedValue(undefined);
    getTab.mockReset().mockResolvedValue({ id: 7, url: back("thingport.abc") });
    apiCall.mockReset();
  });

  it("hands on the token of a sign-in Thingport started", () => {
    catchThingportSignIn(back("thingport.abc123"));
    expect(sendMessage).toHaveBeenCalledWith({
      type: "SAVE_THINGIVERSE_SIGN_IN",
      payload: { token: TOKEN, state: "thingport.abc123" },
    });
  });

  it("leaves any other address alone", () => {
    catchThingportSignIn(back("someone-else"));
    catchThingportSignIn(`https://www.thingiverse.com/#access_token=${TOKEN}`);
    catchThingportSignIn("https://www.thingiverse.com/thing:763622");
    catchThingportSignIn(`https://www.thingiverse.com/search?access_token=${TOKEN}&state=thingport.abc`);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("saves it on the instance, then closes the tab Thingport opened for it", async () => {
    apiCall.mockResolvedValue({ configured: true, account: "maker" });
    const saved = await thingiverseHandlers.SAVE_THINGIVERSE_SIGN_IN!(
      { token: TOKEN, state: "thingport.abc" },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(apiCall).toHaveBeenCalledWith("PATCH", "/providers/thingiverse/connection/publish", {
      access_token: TOKEN,
      state: "thingport.abc",
    });
    expect(saved).toEqual({ account: "maker" });
    expect(removeTab).toHaveBeenCalledWith(7);
  });

  it("keeps a tab the user has gone on from while it was saved", async () => {
    apiCall.mockResolvedValue({ configured: true, account: "maker" });
    getTab.mockResolvedValue({ id: 7, url: "https://www.thingiverse.com/thing:763622" });
    await thingiverseHandlers.SAVE_THINGIVERSE_SIGN_IN!(
      { token: TOKEN, state: "thingport.abc" },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    // Another site's, whose address it can't see.
    getTab.mockResolvedValue({ id: 7 });
    await thingiverseHandlers.SAVE_THINGIVERSE_SIGN_IN!(
      { token: TOKEN, state: "thingport.abc" },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(removeTab).not.toHaveBeenCalled();
  });

  it("keeps the tab, its address there to paste, when the instance turns it down", async () => {
    apiCall.mockRejectedValue(new Error("This Thingiverse sign-in wasn't started in Thingport."));
    await expect(
      thingiverseHandlers.SAVE_THINGIVERSE_SIGN_IN!(
        { token: TOKEN, state: "thingport.abc" },
        { tab: { id: 7 } as chrome.tabs.Tab },
      ),
    ).rejects.toThrow();
    expect(removeTab).not.toHaveBeenCalled();
  });
});
