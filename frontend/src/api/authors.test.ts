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
  it("says an author is gone only when the server does, not for any 404", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    const answer = (body: string, status = 404) =>
      vi.stubGlobal("fetch", () => Promise.resolve(new Response(body, { status })));
    answer('{"detail":"Author not found","code":"AUTHOR_NOT_FOUND"}');
    await expect(authorsApi.get("makerworld:1")).rejects.toBeInstanceOf(AuthorNotFoundError);
    // A proxy's page, another 404 of the server's, and a failure that isn't a 404.
    for (const [body, status] of [
      ["<html>Not Found</html>", 404],
      ['{"detail":"Not found"}', 404],
      ["", 500],
    ] as const) {
      answer(body, status);
      await expect(authorsApi.get("makerworld:1")).rejects.not.toBeInstanceOf(AuthorNotFoundError);
    }
  });
});
