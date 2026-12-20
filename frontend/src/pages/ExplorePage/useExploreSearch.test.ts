import { describe, expect, it, vi } from "vitest";
import { searchCount, searchHasMore, type SearchList } from "./useExploreSearch";

vi.mock("../../api/social", () => ({ socialApi: { search: vi.fn<() => Promise<unknown>>() } }));

const list = (here: number, hereTotal: number, there: number, thereTotal: number): SearchList<"models"> => ({
  here: Array.from({ length: here }, (_, i) => ({ id: `h${i}` })) as SearchList<"models">["here"],
  hereTotal,
  there: Array.from({ length: there }, (_, i) => ({ id: `t${i}` })) as SearchList<"models">["there"],
  thereTotal,
});

describe("search counts", () => {
  it("counts this instance's matches and partners' together", () => {
    expect(searchCount(list(2, 5, 1, 3))).toBe(8);
    expect(searchCount(list(0, 0, 0, 0))).toBe(0);
  });

  it("has more while either list has matches not loaded", () => {
    expect(searchHasMore(list(2, 5, 3, 3))).toBe(true);
    expect(searchHasMore(list(5, 5, 1, 3))).toBe(true);
    expect(searchHasMore(list(5, 5, 3, 3))).toBe(false);
  });
});
