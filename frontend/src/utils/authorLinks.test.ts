import { describe, expect, it } from "vitest";
import { otherAuthorLinks } from "./authorLinks";

describe("otherAuthorLinks", () => {
  it("shows web addresses only, takes one without its scheme as https, and leaves the profile out", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["example.com/shop", "javascript:alert(1)", profile, "https://example.org/portfolio", ""];
    expect(otherAuthorLinks(links, profile)).toEqual(["https://example.com/shop", "https://example.org/portfolio"]);
  });

  it("leaves the profile out however its host is cased, but keeps it over http", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["HTTPS://WWW.Printables.com/@maker_4242", "http://www.printables.com/@maker_4242"];
    expect(otherAuthorLinks(links, profile)).toEqual(["http://www.printables.com/@maker_4242"]);
  });
});
