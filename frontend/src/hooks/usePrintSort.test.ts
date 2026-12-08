import { describe, expect, it } from "vitest";
import { readPrintSort } from "./usePrintSort";

const read = (query: string, search = false) => {
  const { sortMode, direction } = readPrintSort(new URLSearchParams(query), search);
  return { sortMode, direction };
};

describe("readPrintSort", () => {
  it("reads a known sort and its direction", () => {
    expect(read("orderBy=name&orderDirection=desc")).toEqual({ sortMode: "name", direction: "desc" });
    expect(read("orderBy=popular")).toEqual({ sortMode: "popular", direction: "desc" });
  });

  it("keeps the direction for the default sort, which the address leaves out", () => {
    expect(read("orderDirection=asc")).toEqual({ sortMode: "newest", direction: "asc" });
    expect(read("orderDirection=asc", true)).toEqual({ sortMode: "relevance", direction: "asc" });
  });

  it("gives an old link's unknown sort the page's default, newest first", () => {
    expect(read("orderBy=downloads&orderDirection=asc")).toEqual({ sortMode: "newest", direction: "desc" });
    expect(read("orderBy=downloads")).toEqual({ sortMode: "newest", direction: "desc" });
  });

  it("gives search's unknown sort its default, most relevant first", () => {
    expect(read("orderBy=downloads&orderDirection=asc", true)).toEqual({ sortMode: "relevance", direction: "desc" });
  });
});
