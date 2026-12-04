import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isUnboughtRedpahModel } from "./content";

const MODEL_URL = "https://redpah.com/product/11002/auckland-castle";
// A token in the site's shape, made up.
const TOKEN = "123|abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN01234567";

let stored: string | null = TOKEN;

/** The site's answer for the model, as the token reads it. */
function serves(data: Record<string, unknown>, status = 200) {
  const fetch = vi.fn(async () => ({ ok: status === 200, status, json: async () => ({ data }) }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("whether Grab's panel blocks a Redpah model the user hasn't bought", () => {
  beforeEach(() => {
    stored = TOKEN;
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "redpah_auth_token" ? stored : null) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("blocks a paid one the signed-in user hasn't bought, asking with their token", async () => {
    const fetch = serves({ price: 500, purchased: false });
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.redpah.com/api/product/11002",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }) }),
    );
  });

  it("lets through a paid one they bought, and a free one", async () => {
    serves({ price: 500, purchased: true });
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(false);
    serves({ price: 0, purchased: false });
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(false);
  });

  it("never blocks a visitor, whose import says what it needs, and doesn't ask", async () => {
    stored = null;
    const fetch = serves({ price: 500, purchased: false });
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets through one it can't tell about", async () => {
    serves({}, 401);
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("timed out");
      }),
    );
    expect(await isUnboughtRedpahModel(MODEL_URL)).toBe(false);
    expect(await isUnboughtRedpahModel("https://redpah.com/account/favorites")).toBe(false);
  });
});
