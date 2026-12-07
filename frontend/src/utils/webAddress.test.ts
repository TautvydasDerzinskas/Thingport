import { describe, expect, it } from "vitest";
import { editedLinks, isHttpAddress, isWebAddress, LINK_MAX_LENGTH, withScheme } from "./webAddress";

describe("withScheme", () => {
  it("adds https:// to an address pasted without one", () => {
    expect(withScheme("makerworld.com")).toBe("https://makerworld.com");
  });

  it("keeps an address that has one, plain http included", () => {
    expect(withScheme("https://example.com")).toBe("https://example.com");
    expect(withScheme("http://192.168.1.20")).toBe("http://192.168.1.20");
  });

  it("trims spaces, and leaves an empty field empty", () => {
    expect(withScheme("  example.com  ")).toBe("https://example.com");
    expect(withScheme("   ")).toBe("");
  });

  it("takes a host with its port for an address, not a scheme", () => {
    expect(withScheme("example.com:8443/shop")).toBe("https://example.com:8443/shop");
    expect(withScheme("localhost:3000")).toBe("https://localhost:3000");
    expect(withScheme("192.168.1.20:8000/models")).toBe("https://192.168.1.20:8000/models");
    expect(isWebAddress(withScheme("example.com:8443/shop"))).toBe(true);
  });

  it("puts the slashes into http: or https: written without them, which a page would take for a path of its own", () => {
    expect(withScheme("https:example.com/shop")).toBe("https://example.com/shop");
    expect(withScheme("http:/192.168.1.20")).toBe("http://192.168.1.20");
    expect(withScheme("https://example.com/a//b")).toBe("https://example.com/a//b");
  });

  it("doesn't hide another scheme behind https://", () => {
    expect(withScheme("javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(withScheme("mailto:123")).toBe("mailto:123");
  });
});

describe("isWebAddress", () => {
  it("takes http and https addresses", () => {
    expect(isWebAddress("https://example.com/shop")).toBe(true);
    expect(isWebAddress("http://192.168.1.20")).toBe(true);
  });

  it("refuses other schemes, a javascript: one above all", () => {
    expect(isWebAddress("javascript:alert(1)")).toBe(false);
    expect(isWebAddress("ftp://example.com")).toBe(false);
  });

  it("refuses spaces and text that isn't an address", () => {
    expect(isWebAddress("https://exa mple.com")).toBe(false);
    expect(isWebAddress("not a link")).toBe(false);
  });

  it("refuses http: or https: without the slashes, as the server does", () => {
    expect(isWebAddress("https:example.com/shop")).toBe(false);
  });

  it("refuses one longer than the server keeps, counting the scheme added to what was typed", () => {
    const typed = `example.com/${"a".repeat(LINK_MAX_LENGTH - "https://example.com/".length + 1)}`;
    expect(typed.length).toBeLessThanOrEqual(LINK_MAX_LENGTH);
    expect(isWebAddress(withScheme(typed))).toBe(false);
    expect(isWebAddress(withScheme(typed.slice(0, -1)))).toBe(true);
  });
});

describe("isHttpAddress", () => {
  it("takes an address of any length to open, as an import's, but no other scheme", () => {
    const long = `https://shop.example.com/item?${"q".repeat(LINK_MAX_LENGTH)}`;
    expect(isHttpAddress(long)).toBe(true);
    expect(isWebAddress(long)).toBe(false);
    expect(isHttpAddress("javascript:alert(1)")).toBe(false);
  });
});

describe("editedLinks", () => {
  const stored = ["https:example.com/shop", "https://example.net/a b"];

  it("counts stored links left as they are as no change, so a bio-only edit isn't held up", () => {
    expect(editedLinks([...stored, " "], stored).changed).toBe(false);
  });

  it("counts a stored link the form mended as a change, and saves it as shown", () => {
    expect(editedLinks(["https://example.com/shop", "https://example.net/a b"], stored)).toEqual({
      links: ["https://example.com/shop", "https://example.net/a b"],
      changed: true,
    });
    expect(editedLinks(["example.org"], []).links).toEqual(["https://example.org"]);
  });
});
