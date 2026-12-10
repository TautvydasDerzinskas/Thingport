import { beforeEach, describe, expect, it, vi } from "vitest";

const apiCall = vi.hoisted(() => vi.fn<(method: string, path: string) => Promise<unknown>>());
const syncSession = vi.hoisted(() => vi.fn<(provider: string) => Promise<{ userId: null }>>());
vi.mock("../../background/api", () => ({ apiCall, requireConfig: vi.fn() }));
vi.mock("../../background/sessionSync", () => ({ syncSession }));
vi.stubGlobal("chrome", {
  cookies: { get: vi.fn() },
  alarms: { get: vi.fn(), create: vi.fn() },
  storage: { local: {} },
});

const { renewPrintablesIfWanted } = await import("./background");

describe("renewing the Printables sign-in", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    apiCall.mockReset();
    syncSession.mockReset().mockResolvedValue({ userId: null });
    fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  it("renews it in the browser and sends it on only while the instance wants one", async () => {
    apiCall.mockResolvedValue({ status: "expired", wanted: true });
    await renewPrintablesIfWanted();
    expect(apiCall).toHaveBeenCalledWith("GET", "/providers/printables/connection/publish");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://www.printables.com/auth/refresh",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    // The browser's as it was, then the renewed one.
    expect(syncSession.mock.calls).toEqual([["printables"], ["printables"]]);

    fetchMock.mockClear();
    syncSession.mockClear();
    apiCall.mockResolvedValue({ status: "connected", wanted: false });
    await renewPrintablesIfWanted();
    expect(fetchMock).not.toHaveBeenCalled();
    // Only the browser's own, which goes on if the site renewed it since.
    expect(syncSession.mock.calls).toEqual([["printables"]]);
  });

  it("leaves an instance that can't say alone, and a renewal Printables turned down", async () => {
    apiCall.mockRejectedValue(new Error("404"));
    await renewPrintablesIfWanted();
    expect(fetchMock).not.toHaveBeenCalled();

    syncSession.mockClear();
    apiCall.mockResolvedValue({ wanted: true });
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    await renewPrintablesIfWanted();
    expect(syncSession.mock.calls).toEqual([["printables"]]);
  });
});
