import { describe, expect, it } from "vitest";
import { otherAuthorLinks } from "./authorLinks";

describe("otherAuthorLinks", () => {
  it("shows web addresses only, takes one without its scheme as https, and leaves the profile out", () => {
    const profile = "https://www.printables.com/@maker_4242";
    const links = ["example.com/shop", "javascript:alert(1)", profile, "https://example.org/portfolio", ""];
    expect(otherAuthorLinks(links, profile)).toEqual(["https://example.com/shop", "https://example.org/portfolio"]);
  });
});
