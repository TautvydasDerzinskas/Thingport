import i18next from "i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import lt from "../i18n/locales/lt.json";
import { authorsApi } from "./authors";

afterEach(() => vi.unstubAllGlobals());

describe("authorsApi.update", () => {
  beforeAll(async () => {
    await i18next.init({ lng: "lt", ns: ["models"], resources: { lt: { models: lt.models } } });
  });

  it("says a save failed in the reader's language when the answer can't be read", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    // The connection drops while the error comes in: there's no message from the server to show.
    vi.stubGlobal("fetch", () =>
      Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.reject(new Error("reset")),
      } as unknown as Response),
    );
    await expect(authorsApi.update("makerworld:1", { name: "Fixed" })).rejects.toThrow(
      lt.models.author.editAuthor.saveFailed,
    );
  });
});
