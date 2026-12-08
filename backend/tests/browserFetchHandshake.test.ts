import { describe, expect, it } from "vitest";
import { browserFetchAs, needsBrowserFetch } from "../src/utils/browserFetch";

describe("the handshake a provider's host is sent", () => {
  it("is Firefox 128's for Thingiverse's CDN, which turns Chrome's away, and Chrome's for its other hosts", () => {
    expect(needsBrowserFetch("https://cdn.thingiverse.com/assets/a/b.stl")).toBe(true);
    expect(browserFetchAs("https://cdn.thingiverse.com/assets/a/b.stl")).toBe("firefox128");
    expect(browserFetchAs("https://api.thingiverse.com/things/1")).toBe("chrome");
    expect(browserFetchAs("https://www.thingiverse.com/thing:1")).toBe("chrome");
  });

  it("is Chrome's for anything else, and for what isn't a link", () => {
    expect(browserFetchAs("https://www.myminifactory.com/object/1")).toBe("chrome");
    expect(browserFetchAs("not a link")).toBe("chrome");
  });
});
