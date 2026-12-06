import { afterEach, describe, expect, it, vi } from "vitest";
import { settingsApi } from "./settings";

afterEach(() => vi.unstubAllGlobals());

describe("settingsApi.getTheme", () => {
  it("settles a read that hangs once it's aborted", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null } });
    // A connection that never answers: only the request's signal ends it.
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
        ),
    );
    const read = new AbortController();
    const answer = settingsApi.getTheme(read.signal);
    read.abort();
    await expect(answer).rejects.toThrow("Aborted");
  });
});
