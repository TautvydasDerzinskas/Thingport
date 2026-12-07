import { describe, expect, it } from "vitest";
import type { Print } from "../../api/prints";
import { toModelFile } from "./SupportingFilesList";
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
  it("puts the prepared print first, marked, from its own file's address, then the supporting files", () => {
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
      ["p1", "Base.gcode", "/print/m/files/p1", true],
      ["f1", "guide.pdf", "/print/m/files/f1", false],
    ]);
  });

  it("leaves the print out when it isn't a file of its own", () => {
    const plates = supportingItems({ id: "m", supporting_files: [guide], prepared_print: { removable: false } });
    expect(plates.map((item) => item.key)).toEqual(["f1"]);
    expect(supportingItems({ id: "m", supporting_files: [], prepared_print: null })).toEqual([]);
  });
});

describe("a row as Send to takes it", () => {
  it("names the print by its own file's id, as a supporting file is, so what's sent is the file shown", () => {
    const [print, file] = supportingItems({
      id: "m",
      supporting_files: [guide],
      prepared_print: { removable: true, id: "p1", filename: "Base.gcode", content_kind: "sliced" },
    });
    expect([toModelFile(print).key, toModelFile(file).key]).toEqual(["p1", "f1"]);
  });
});
