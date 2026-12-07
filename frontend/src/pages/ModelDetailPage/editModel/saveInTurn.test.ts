import { describe, expect, it } from "vitest";
import type { Print } from "../../../api/prints";
import { saveInTurn } from "./saveInTurn";

const model = (title: string): Print => ({
  id: "p1",
  name: "Frog",
  title,
  tags: [],
  created_at: "2026-12-06T00:00:00Z",
  plates: [],
  preview_images: [],
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
});

describe("saving the details in turn", () => {
  it("hands on the newest model the saves before a failed one answered with, and stops there", async () => {
    let ran = 0;
    const failure = new Error("Category refused");
    const result = await saveInTurn([
      async () => ({ print: model("New title") }),
      async () => {
        throw failure;
      },
      async () => {
        ran += 1;
        return { print: model("Never") };
      },
    ]);
    expect(result).toEqual({ latest: model("New title"), error: failure });
    expect(ran).toBe(0);
  });

  it("keeps the last model answered when a later save answers none", async () => {
    expect(await saveInTurn([async () => ({ print: model("A") }), async () => ({})])).toEqual({ latest: model("A") });
  });
});
