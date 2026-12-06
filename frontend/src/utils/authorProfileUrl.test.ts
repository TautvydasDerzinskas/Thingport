import { describe, expect, it } from "vitest";
import { authorProfileUrl, otherAuthorLinks } from "./authorProfileUrl";
import { URLS } from "../providers/index.generated";

const author = (provider: string, links: string[]) => ({ provider, external_id: "4242", links });

describe("authorProfileUrl", () => {
  it("builds the page from the id where the site does", () => {
    expect(authorProfileUrl(author("makerworld", ["https://example.com/shop"]))).toBe(
      URLS.makerworld.authorUrl!("4242"),
    );
  });

  it("takes the creator's link on the site, never a shop or portfolio elsewhere", () => {
    const links = ["https://example.com/shop", "https://www.printables.com/@maker_4242"];
    expect(authorProfileUrl(author("printables", links))).toBe("https://www.printables.com/@maker_4242");
  });

  it("passes over the site's model and collection pages", () => {
    const links = [
      "https://www.printables.com/model/12345-a-bracket",
      "https://www.printables.com/@maker_4242/collections/678",
      "https://www.printables.com/@maker_4242",
    ];
    expect(authorProfileUrl(author("printables", links))).toBe("https://www.printables.com/@maker_4242");
    expect(authorProfileUrl(author("printables", links.slice(0, 2)))).toBeNull();
  });

  it("passes over the site's pages no parser names, where it can tell a creator's page", () => {
    const links = ["https://www.printables.com/@maker_4242/collections", "https://www.printables.com/@maker_4242"];
    expect(authorProfileUrl(author("printables", links))).toBe("https://www.printables.com/@maker_4242");
  });

  it("passes over a link the site's parsers can't read, rather than fail", () => {
    const links = ["https://www.printables.com/@%/collections/liked", "https://www.printables.com/@maker_4242"];
    expect(authorProfileUrl(author("printables", links))).toBe("https://www.printables.com/@maker_4242");
  });

  it("takes a link stored without its scheme as the https address the others are shown as", () => {
    const links = ["printables.com/@maker_4242", "example.com/shop"];
    const profile = authorProfileUrl(author("printables", links));
    expect(profile).toBe("https://printables.com/@maker_4242");
    expect(otherAuthorLinks(links, profile)).toEqual(["https://example.com/shop"]);
  });

  it("has none for a site it doesn't know", () => {
    expect(authorProfileUrl(author("somewhere-else", ["https://example.com/me"]))).toBeNull();
  });
});

describe("otherAuthorLinks", () => {
  it("shows web addresses only, takes one without its scheme as https, and leaves the profile out", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["example.com/shop", "javascript:alert(1)", profile, "https://example.org/portfolio", ""];
    expect(otherAuthorLinks(links, profile)).toEqual(["https://example.com/shop", "https://example.org/portfolio"]);
  });
});
