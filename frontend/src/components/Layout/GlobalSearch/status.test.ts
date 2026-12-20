import { describe, expect, it } from "vitest";
import { emptyState, isSearchQuery, seeAllAfter } from "./status";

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

describe("the search box's See all row", () => {
  const whole = { shown: 2, total: 2 };
  const more = { shown: 4, total: 9 };
  const none = { shown: 0, total: 0 };

  it("is left out while every match is shown", () => {
    expect(seeAllAfter(whole, whole)).toBeNull();
    expect(seeAllAfter(none, none)).toBeNull();
  });

  it("follows partners' rows when there are any, as they come last", () => {
    expect(seeAllAfter(more, whole)).toBe("partners");
    expect(seeAllAfter(whole, more)).toBe("partners");
    expect(seeAllAfter(none, more)).toBe("partners");
  });

  it("follows the shared rows when no partner matches", () => {
    expect(seeAllAfter(more, none)).toBe("shared");
  });
});
