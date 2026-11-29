import { describe, expect, it } from "vitest";
import { siteList, siteStack } from "./sites";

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

  it("counts a site holding several of the model's pages once, though each page has its icon", () => {
    expect(siteStack("printables", ["printables", "printables", "printables"])).toEqual({
      sites: ["printables"],
      merged: true,
    });
    expect(siteStack("makerworld", ["printables", "thangs", "printables"])).toEqual({
      sites: ["makerworld", "printables", "thangs"],
      merged: true,
    });
  });

  it("names the sites as a list in the reader's language, each once", () => {
    expect(siteList(["printables", "thangs", "cults3d"], "en")).toBe("Printables, Thangs, and Cults3D");
    expect(siteList(["printables", "thangs"], "lt")).toBe("Printables ir Thangs");
    expect(siteList(["printables", "printables"], "en")).toBe("Printables");
  });
});
