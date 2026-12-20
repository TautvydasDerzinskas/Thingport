import { describe, expect, it } from "vitest";
import { emptyState, isSearchQuery } from "./status";

const idle = { query: "water", typing: false, libraryLoading: false, sharedLoading: false };

describe("the search box's empty state", () => {
  it("keeps searching while Explore's search hasn't answered, though the library's has", () => {
    expect(emptyState({ ...idle, sharedLoading: true })).toBe("searching");
  });

  it("says no results only once both searches have answered", () => {
    expect(emptyState(idle)).toBe("noResults");
    expect(emptyState({ ...idle, libraryLoading: true })).toBe("searching");
    expect(emptyState({ ...idle, typing: true })).toBe("searching");
  });

  it("asks for more on a one-letter query", () => {
    expect(emptyState({ ...idle, query: "w", sharedLoading: true })).toBe("keepTyping");
  });
});

describe("which queries are searched", () => {
  it("searches two letters or more, but not commands", () => {
    expect(isSearchQuery("wa")).toBe(true);
    expect(isSearchQuery("w")).toBe(false);
    expect(isSearchQuery("!theme")).toBe(false);
  });
});
