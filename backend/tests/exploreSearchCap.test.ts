import { describe, expect, it } from "vitest";
import { visibleUpTo } from "../src/services/exploreSearch";

const only =
  (...ids: string[]) =>
  async (chunk: string[]) =>
    new Set(chunk.filter((id) => ids.includes(id)));

describe("Explore search's match cap", () => {
  it("counts only matches the viewer may see, so higher-ranked hidden ones don't push a visible one out", async () => {
    const ranked = ["hidden1", "hidden2", "hidden3", "hidden4", "public"];
    expect(await visibleUpTo(ranked, only("public"), 1, 2)).toEqual(["public"]);
  });

  it("keeps rank order and stops at the cap", async () => {
    const asked: string[][] = [];
    const allowed = async (chunk: string[]) => {
      asked.push(chunk);
      return new Set(chunk.filter((id) => id !== "b"));
    };
    expect(await visibleUpTo(["a", "b", "c", "d", "e", "f"], allowed, 3, 2)).toEqual(["a", "c", "d"]);
    expect(asked).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });
});
