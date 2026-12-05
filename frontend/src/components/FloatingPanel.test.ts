import { describe, expect, it } from "vitest";
import { clampRect, keyedMove } from "./FloatingPanel";

describe("clampRect", () => {
  const box = { width: 1000, height: 600 };

  it("leaves a rect that fits alone", () => {
    const rect = { right: 120, top: 12, width: 300, height: null };
    expect(clampRect(rect, box)).toEqual(rect);
  });

  it("keeps all of it inside the box, a margin from each edge", () => {
    expect(clampRect({ right: -50, top: -20, width: 300, height: 200 }, box)).toEqual({
      right: 8,
      top: 8,
      width: 300,
      height: 200,
    });
    // Dragged off the left and bottom edges.
    expect(clampRect({ right: 900, top: 550, width: 300, height: 200 }, box)).toEqual({
      right: 692,
      top: 392,
      width: 300,
      height: 200,
    });
  });

  it("shrinks to a smaller box, but no smaller than it can be", () => {
    expect(clampRect({ right: 8, top: 8, width: 900, height: 900 }, { width: 500, height: 400 })).toMatchObject({
      width: 484,
      height: 384,
    });
    expect(clampRect({ right: 8, top: 8, width: 50, height: 10 }, box)).toMatchObject({ width: 220, height: 120 });
  });
});

describe("keyedMove", () => {
  const rect = { right: 120, top: 12, width: 300, height: null };

  it("moves the way the arrow points, further with Shift", () => {
    expect(keyedMove("ArrowLeft", false, rect)).toMatchObject({ right: 136, top: 12 });
    expect(keyedMove("ArrowRight", false, rect)).toMatchObject({ right: 104 });
    expect(keyedMove("ArrowDown", true, rect)).toMatchObject({ top: 76 });
    expect(keyedMove("ArrowUp", false, rect)).toMatchObject({ top: -4 });
  });

  it("leaves other keys alone", () => {
    expect(keyedMove("Enter", false, rect)).toBeNull();
  });
});
