import { describe, expect, it } from "vitest";
import type { UploadDryRun } from "../../../api/prints";
import {
  countParts,
  extensionTag,
  folderInModel,
  folderState,
  isArchiveName,
  lastMode,
  modesFor,
  rememberMode,
  startingMode,
  standsAloneKind,
  toggleFolder,
  treeRows,
} from "./importAs";

const shape = (default_mode: UploadDryRun["default_mode"]) => ({ default_mode });

describe("the modes offered", () => {
  it("offer a model per folder only when a file sits in one", () => {
    expect(modesFor(["a.stl", "b.stl"])).toEqual(["one", "files"]);
    expect(modesFor(["Kit/a.stl", "b.stl"])).toEqual(["one", "folder", "files"]);
  });

  it("start on the shape's folder mode, else the last one picked where offered, else the shape's", () => {
    expect(startingMode(shape("folder"), ["one", "folder", "files"], "files")).toBe("folder");
    expect(startingMode(shape("one"), ["one", "folder", "files"], "files")).toBe("files");
    expect(startingMode(shape("one"), ["one", "files"], "folder")).toBe("one");
    expect(startingMode(shape("one"), ["one", "files"], null)).toBe("one");
  });

  it("remember the last one picked, and nothing that isn't a mode", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
    };
    expect(lastMode(storage)).toBeNull();
    rememberMode("files", storage);
    expect(lastMode(storage)).toBe("files");
    kept.set("thingport.importAs.mode", "zip");
    expect(lastMode(storage)).toBeNull();
  });
});

describe("the count line", () => {
  it("always names the models, and the rest only when there are some", () => {
    const parts = countParts({ models: 0, plates: 0, supporting: 2, pictures: 0, skipped: 1 });
    expect(parts).toEqual([
      { key: "models", count: 0 },
      { key: "supporting", count: 2 },
      { key: "skipped", count: 1 },
    ]);
  });
});

describe("a file's folder in its model", () => {
  it("is its path under the model's folder, null at the top", () => {
    expect(folderInModel("Kit/docs/guide.pdf", "Kit")).toBe("docs");
    expect(folderInModel("Kit/frog.stl", "Kit")).toBeNull();
    expect(folderInModel("docs/a/guide.pdf", "")).toBe("docs/a");
    expect(folderInModel("frog.stl", "")).toBeNull();
  });
});

describe("what the list shows", () => {
  const entries = [
    { path: "readme.txt", size: 2 },
    { path: "Stand/stand.3mf", size: 4, kind: "mesh" },
    { path: "Dragon/wings.stl", size: 9, kind: "mesh" },
    { path: "Dragon/docs/assembly.pdf", size: 3, kind: "document" },
    { path: "Dragon/body.stl", size: 14, kind: "mesh" },
  ];

  it("is a tree: in each folder its folders first, then its files, by name", () => {
    const rows = treeRows(entries).map(
      (row) => `${"  ".repeat(row.depth)}${row.type === "folder" ? `${row.name}/` : row.name}`,
    );
    expect(rows).toEqual([
      "Dragon/",
      "  docs/",
      "    assembly.pdf",
      "  body.stl",
      "  wings.stl",
      "Stand/",
      "  stand.3mf",
      "readme.txt",
    ]);
  });

  it("gives a folder every file below it, to tick or untick at once", () => {
    const dragon = treeRows(entries).find((row) => row.path === "Dragon");
    const files = dragon?.type === "folder" ? dragon.files : [];
    expect(files.toSorted()).toEqual(["Dragon/body.stl", "Dragon/docs/assembly.pdf", "Dragon/wings.stl"]);
    const some = new Set(["Dragon/body.stl", "readme.txt"]);
    expect(folderState(files, some)).toBe("some");
    const all = toggleFolder(files, some);
    expect(folderState(files, all)).toBe("all");
    expect(all.has("readme.txt")).toBe(true);
    expect(folderState(files, toggleFolder(files, all))).toBe("none");
  });

  it("tags each file by its extension, the ones that make a model as such", () => {
    expect(extensionTag("Dragon/body.stl")).toBe("STL");
    expect(extensionTag("LICENSE")).toBe("");
    expect(extensionTag(".hidden")).toBe("");
    expect([
      standsAloneKind("mesh"),
      standsAloneKind("script"),
      standsAloneKind("document"),
      standsAloneKind(undefined),
    ]).toEqual([true, true, false, false]);
  });

  it("knows an archive the server opens by its name", () => {
    expect(["a.zip", "B.TAR", "c.tar.gz", "d.tgz"].every(isArchiveName)).toBe(true);
    expect(["a.7z", "a.rar", "a.gz", "a.stl"].some(isArchiveName)).toBe(false);
  });
});
