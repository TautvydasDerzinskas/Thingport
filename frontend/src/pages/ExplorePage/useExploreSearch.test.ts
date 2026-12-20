import { describe, expect, it, vi } from "vitest";
import type { ExploreSearchResult } from "../../api/social";
import {
  appendPage,
  newHead,
  searchCount,
  searchHasMore,
  shiftedBy,
  withPage,
  type ExploreSearchState,
  type SearchList,
} from "./useExploreSearch";

vi.mock("../../api/social", () => ({ socialApi: { search: vi.fn<() => Promise<unknown>>() } }));

const list = (here: number, hereTotal: number, there: number, thereTotal: number): SearchList<"models"> => ({
  here: Array.from({ length: here }, (_, i) => ({ id: `h${i}` })) as SearchList<"models">["here"],
  hereTotal,
  there: Array.from({ length: there }, (_, i) => ({ id: `t${i}` })) as SearchList<"models">["there"],
  thereTotal,
  hereNext: here,
  thereNext: there,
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

const page = (here: string[], hereTotal: number, there: string[], thereTotal: number): ExploreSearchResult<"models"> =>
  ({
    items: here.map((id) => ({ id })),
    total: hereTotal,
    elsewhere: { items: there.map((id) => ({ id })), total: thereTotal },
  }) as unknown as ExploreSearchResult<"models">;

describe("paging partners' matches", () => {
  it("reaches every match when a partner shares a new one between pages", () => {
    // t0..t1 loaded; then "new" was shared, so the next page (from 2) starts with t1 again.
    const loaded = list(0, 0, 2, 4);
    const next = page([], 0, ["t1", "t2"], 5);
    expect(shiftedBy(loaded, next)).toBe(1);
    const merged = appendPage(loaded, next, [{ id: "new" }] as SearchList<"models">["there"]);
    expect(merged.there.map((item) => item.id)).toEqual(["new", "t0", "t1", "t2"]);
    expect(merged.thereNext).toBe(4);
    // The last page starts past what the server sent, not at the retained count, so it doesn't repeat t2.
    const last = appendPage(merged, page([], 0, ["t3"], 5));
    expect(last.there.map((item) => item.id)).toEqual(["new", "t0", "t1", "t2", "t3"]);
    expect(searchHasMore(last)).toBe(false);
  });

  it("counts nothing shifted when a page is all new", () => {
    expect(shiftedBy(list(0, 0, 2, 4), page([], 0, ["t2", "t3"], 4))).toBe(0);
  });
});

describe("more partners' matches shared than a page holds", () => {
  it("reads the head from the top, a page at a time, until the first match already loaded", async () => {
    // t0..t1 loaded, then n0..n4 were shared: the server now lists n0..n4, t0, t1, t2.
    const server = ["n0", "n1", "n2", "n3", "n4", "t0", "t1", "t2"];
    const loaded = list(0, 0, 2, 3);
    const asked: number[] = [];
    const head = await newHead(
      loaded,
      async (offset, limit) => {
        asked.push(offset);
        return server.slice(offset, offset + limit).map((id) => ({ id })) as SearchList<"models">["there"];
      },
      2,
    );
    expect(head.map((item) => item.id)).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    expect(asked).toEqual([0, 2, 4]);
    // The next page (from 2, page of 2) was all already loaded; the one after starts below the head.
    const merged = appendPage(loaded, page([], 0, ["t0", "t1"], 8), head);
    expect(merged.there.map((item) => item.id)).toEqual(["n0", "n1", "n2", "n3", "n4", "t0", "t1"]);
    expect(merged.thereNext).toBe(7);
    expect(server.slice(merged.thereNext)).toEqual(["t2"]);
  });

  it("stops at the end when nothing loaded is left on the server", async () => {
    const head = await newHead(list(0, 0, 1, 1), async (offset) => (offset ? [] : [{ id: "n0" }]) as never, 2);
    expect(head.map((item) => item.id)).toEqual(["n0"]);
  });
});

describe("a page arriving after a card changed", () => {
  it("appends to the list as it is now, keeping the change", () => {
    const before: ExploreSearchState = {
      models: list(1, 2, 0, 0),
      collections: list(0, 0, 0, 0) as unknown as ExploreSearchState["collections"],
      loading: false,
      loadingMore: true,
      failed: false,
    };
    const copied = { id: "h0", library_copy_id: "mine" } as unknown as SearchList<"models">["here"][number];
    const now = { ...before, models: { ...before.models, here: [copied] } };
    const after = withPage(now, "models", page(["h1"], 2, [], 0));
    expect(after.models.here).toEqual([copied, { id: "h1" }]);
    expect(after.loadingMore).toBe(false);
  });
});
