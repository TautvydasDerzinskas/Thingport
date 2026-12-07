import { describe, expect, it } from "vitest";
import { URLS } from "../providers/index.generated";
import { authorProfileUrl, otherAuthorLinks } from "./authorLinks";

describe("otherAuthorLinks", () => {
  it("shows web addresses only, takes one without its scheme as https, and leaves the profile out", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["example.com/shop", "javascript:alert(1)", profile, "https://example.org/portfolio", ""];
    expect(otherAuthorLinks(links, profile)).toEqual(["https://example.com/shop", "https://example.org/portfolio"]);
  });

  it("shows an imported link longer than an edit may save", () => {
    const long = `https://shop.example.com/item?${"q".repeat(600)}`;
    expect(otherAuthorLinks([long], null)).toEqual([long]);
  });

  it("leaves the profile out however its host is cased, but keeps it over http", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["HTTPS://WWW.Printables.com/@maker_4242", "http://www.printables.com/@maker_4242"];
    expect(otherAuthorLinks(links, profile)).toEqual(["http://www.printables.com/@maker_4242"]);
  });
});

describe("authorProfileUrl", () => {
  const author = (provider: string, external_id: string, links: string[], profile_url?: string | null) => ({
    provider,
    external_id,
    links,
    profile_url,
  });

  it("is the server's, its null included", () => {
    expect(authorProfileUrl(author("makerworld", "42", [], "https://makerworld.com/en/@maker"))).toBe(
      "https://makerworld.com/en/@maker",
    );
    expect(authorProfileUrl(author("makerworld", "42", ["https://makerworld.com/en/@maker"], null))).toBeNull();
  });

  it("is worked out as before for an older backend, which sends none", () => {
    expect(authorProfileUrl(author("makerworld", "42", []))).toBe(URLS.makerworld.authorUrl!("42"));
    expect(authorProfileUrl(author("makerworld", "1/../models", []))).toBeNull();
    expect(authorProfileUrl(author("printables", "1", ["javascript:alert(1)", "printables.com/@maker"]))).toBe(
      "https://printables.com/@maker",
    );
  });
});
