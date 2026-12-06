import { describe, expect, it } from "vitest";
import { authorPatch } from "./authorPatch";

const stored = { name: "Site name", bio: "Site bio", links: ["https://example.com/a b"] };

describe("authorPatch", () => {
  it("sends only what changed, and saves a name past a stored link the form wouldn't take", () => {
    expect(authorPatch(stored, { ...stored, name: " Fixed name " })).toEqual({
      patch: { name: "Fixed name" },
      savable: true,
    });
  });

  it("leaves a stored link without its scheme alone on a name-only edit", () => {
    const imported = { ...stored, links: ["example.com/shop"] };
    expect(authorPatch(imported, { ...imported, name: "Fixed name" }).patch).toEqual({ name: "Fixed name" });
  });

  it("won't save a changed link that isn't a web address", () => {
    expect(authorPatch(stored, { ...stored, links: ["javascript:alert(1)"] }).savable).toBe(false);
    expect(authorPatch(stored, { ...stored, links: ["example.com/shop"] })).toEqual({
      patch: { links: ["https://example.com/shop"] },
      savable: true,
    });
  });

  it("clears an emptied field, and has nothing to save when nothing changed", () => {
    expect(authorPatch(stored, { ...stored, bio: "  " }).patch).toEqual({ bio: null });
    expect(authorPatch(stored, { ...stored, links: ["https://example.com/a b", " "] }).savable).toBe(false);
  });
});
