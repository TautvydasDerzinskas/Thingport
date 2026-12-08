import { afterEach, describe, expect, it, vi } from "vitest";
import { readThingInPage } from "./thingInPage";

const API = "https://www.thingiverse.com/api";
const HOST = "www.thingiverse.com";

/** A thingiverse.com tab: its address, the sign-in in its localStorage, and its API's answer, each ask kept. */
function tab({ token = null as string | null, hostname = HOST, answer = { id: 1 } as unknown, status = 200 } = {}) {
  vi.stubGlobal("location", { protocol: "https:", hostname });
  vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "tv_access_token" ? token : null) });
  const asks: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      asks.push({ url, init });
      return new Response(JSON.stringify(answer), { status });
    }),
  );
  return asks;
}

describe("a Thing read from thingiverse.com's own API in its page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is asked for with the page's sign-in, as its own pages ask", async () => {
    const asks = tab({ token: "abc123", answer: { id: 9, name: "Pipe Clamp" } });

    expect(await readThingInPage(API, "9", "tv_access_token", HOST)).toEqual({
      status: 200,
      data: { id: 9, name: "Pipe Clamp" },
      signedIn: true,
    });
    expect(asks[0].url).toBe("https://www.thingiverse.com/api/things/9");
    expect(asks[0].init.headers).toEqual({ Accept: "application/json", Authorization: "Bearer abc123" });
  });

  it("takes a JSON-quoted sign-in as the token it holds", async () => {
    const asks = tab({ token: '"abc123"' });

    await readThingInPage(API, "9", "tv_access_token", HOST);
    expect((asks[0].init.headers as Record<string, string>).Authorization).toBe("Bearer abc123");
  });

  it("asks as nobody without a sign-in, and passes Thingiverse's refusal on as it came", async () => {
    const refusal = { error: "Thing has been marked as NSFW and user is not logged in" };
    const asks = tab({ answer: refusal, status: 403 });

    expect(await readThingInPage(API, "9", "tv_access_token", HOST)).toEqual({
      status: 403,
      data: refusal,
      signedIn: false,
    });
    expect(asks[0].init.headers).toEqual({ Accept: "application/json" });
  });

  it("asks nothing anywhere but on thingiverse.com", async () => {
    const asks = tab({ hostname: "evil.example" });

    expect(await readThingInPage(API, "9", "tv_access_token", HOST)).toEqual({ failed: "evil.example" });
    expect(asks).toHaveLength(0);
  });
});
