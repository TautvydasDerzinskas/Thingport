import { describe, expect, it } from "vitest";
import type { SiteLink } from "../../api/prints";
import { SITE_LINK_LIMIT, siteLinkProblem } from "./siteLinkProblem";

const link = (url: string, provider = "printables"): SiteLink => ({
  id: url,
  provider,
  url,
  added_by: "owner",
  created_at: "2026-11-28T00:00:00.000Z",
});

describe("siteLinkProblem", () => {
  const print = {
    source_url: "https://makerworld.com/en/models/1234567",
    site_links: [link("https://www.printables.com/model/42")],
  };

  it("takes one model's page on a known site, pasted with or without its scheme", () => {
    expect(siteLinkProblem("https://www.thingiverse.com/thing:9001", print)).toBeNull();
    expect(siteLinkProblem("  printables.com/model/43-cart  ", print)).toBeNull();
  });

  it("says why it can't take the rest", () => {
    expect(siteLinkProblem("https://example.com/coin", print)).toBe("notModel");
    expect(siteLinkProblem("https://a.example https://b.example", print)).toBe("several");
    expect(siteLinkProblem("https://www.printables.com/@maker/collections/12345-x", print)).toBe("list");
  });

  it("knows the model's source and its links however they're written", () => {
    expect(siteLinkProblem("makerworld.com/de/models/1234567-coin#profileId-1", print)).toBe("source");
    expect(siteLinkProblem("https://printables.com/model/42/?x=1#photo", print)).toBe("exists");
  });

  it("stops at the limit", () => {
    const full = {
      source_url: null,
      site_links: Array.from({ length: SITE_LINK_LIMIT }, (_, i) =>
        link(`https://www.printables.com/model/${1000 + i}`),
      ),
    };
    expect(siteLinkProblem("https://www.printables.com/model/5000", full)).toBe("limit");
  });
});
