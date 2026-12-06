import { describe, expect, it } from "vitest";
import type { Print } from "../../api/prints";
import { supportingItems } from "./supportingItems";

const guide = {
  id: "f1",
  filename: "guide.pdf",
  folder: null,
  size: 10,
  url: "/print/m/files/f1",
  content_kind: "document",
} as NonNullable<Print["supporting_files"]>[number];

describe("the files a model's lists show beside its plates", () => {
  it("puts the prepared print first, marked, from its own address, then the supporting files", () => {
    const items = supportingItems({
      id: "m",
      supporting_files: [guide],
      prepared_print: {
        removable: true,
        id: "p1",
        filename: "Base.gcode",
        folder: null,
        size: 42,
        content_kind: "sliced",
      },
    });
    expect(items.map((item) => [item.key, item.name, item.url, item.print ?? false])).toEqual([
      ["p1", "Base.gcode", "/print/m/prepared-print", true],
      ["f1", "guide.pdf", "/print/m/files/f1", false],
    ]);
  });

  it("leaves the print out when it isn't a file of its own", () => {
    const plates = supportingItems({ id: "m", supporting_files: [guide], prepared_print: { removable: false } });
    expect(plates.map((item) => item.key)).toEqual(["f1"]);
    expect(supportingItems({ id: "m", supporting_files: [], prepared_print: null })).toEqual([]);
  });
});
