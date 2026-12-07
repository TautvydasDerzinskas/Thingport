import i18next from "i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import lt from "../i18n/locales/lt.json";
import { AuthorNotFoundError, authorsApi } from "./authors";

afterEach(() => vi.unstubAllGlobals());

describe("authorsApi.update", () => {
  beforeAll(async () => {
    await i18next.init({ lng: "lt", ns: ["models"], resources: { lt: { models: lt.models } } });
  });

  it("says a save failed in the reader's language when the answer can't be read", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    // The connection drops while the error comes in: there's no message from the server to show.
    vi.stubGlobal("fetch", () => {
      const res = new Response(null, { status: 500 });
      vi.spyOn(res, "text").mockRejectedValue(new Error("reset"));
      return Promise.resolve(res);
    });
    await expect(authorsApi.update("makerworld:1", { name: "Fixed" })).rejects.toThrow(
      lt.models.author.editAuthor.saveFailed,
    );
  });
});

describe("authorsApi.retryLicenseFiles", () => {
  it("asks for the rewrite alone, with nothing to save that could undo a name saved since", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })),
    );
    vi.stubGlobal("fetch", fetch);
    await authorsApi.retryLicenseFiles("makerworld:1");
    const [url, init = {}] = fetch.mock.calls[0];
    expect(url).toMatch(/\/author\/makerworld:1\/license-files$/);
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });
});

describe("authorsApi.get", () => {
  it("says an author that isn't there is gone, apart from a read that failed", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response('{"detail":"Author not found"}', { status: 404 })));
    await expect(authorsApi.get("makerworld:1")).rejects.toBeInstanceOf(AuthorNotFoundError);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 500 })));
    await expect(authorsApi.get("makerworld:1")).rejects.not.toBeInstanceOf(AuthorNotFoundError);
  });
});
