import { describe, expect, it } from "vitest";
import type { Print } from "../../api/prints";
import { siteList, siteStack, withoutRemovedLinks } from "./sites";

describe("a model's site badges", () => {
  it("shows up to three icons, its source's first, and merges them past that", () => {
    expect(siteStack("makerworld", ["printables", "thangs"])).toEqual({
      sites: ["makerworld", "printables", "thangs"],
      merged: false,
    });
    expect(siteStack("makerworld", ["printables", "thangs", "cults3d"])).toEqual({
      sites: ["makerworld", "printables", "thangs", "cults3d"],
      merged: true,
    });
  });

  it("counts an upload's Thingport mark among the icons, not among the sites", () => {
    expect(siteStack(null, ["printables", "thangs"])).toEqual({ sites: ["printables", "thangs"], merged: false });
    expect(siteStack(null, ["printables", "thangs", "cults3d"])).toEqual({
      sites: ["printables", "thangs", "cults3d"],
      merged: true,
    });
  });

  it("names the sites as a list in the reader's language", () => {
    expect(siteList(["printables", "thangs", "cults3d"], "en")).toBe("Printables, Thangs, and Cults3D");
    expect(siteList(["printables", "thangs"], "lt")).toBe("Printables ir Thangs");
  });

  it("reads a model past the links removed on its page, whichever answer brings it", () => {
    const link = (id: string, provider: string) => ({
      id,
      provider,
      url: "",
      added_by: "owner" as const,
      created_at: "",
    });
    const print = {
      id: "m",
      site_links: [link("a", "printables"), link("b", "thangs")],
      site_link_providers: ["printables", "thangs"],
    } as unknown as Print;
    const read = withoutRemovedLinks(print, new Set(["a"]));
    expect([read.site_links?.map((l) => l.id), read.site_link_providers]).toEqual([["b"], ["thangs"]]);
    expect(withoutRemovedLinks(print, new Set(["z"]))).toBe(print);
  });
});
