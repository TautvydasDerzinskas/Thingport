import { describe, expect, it, vi } from "vitest";
import type { categoriesApi as CategoriesApi } from "../api/categories";

const list = vi.fn<typeof CategoriesApi.list>(async () => []);
const create = vi.fn<typeof CategoriesApi.create>(async (name, _tags, parentId) => ({
  id: parentId ? `${parentId}/${name}` : name,
}));
vi.mock("../api/categories", () => ({ categoriesApi: { list, create } }));

const uploadTree = await import("./uploadTree");
const { categoryResolver, isSystemFile } = uploadTree;

describe("what a pick brings", () => {
  it("knows the OS's own files from content", () => {
    expect(["Thumbs.db", "desktop.ini", ".DS_Store", "._Frog.stl"].map(isSystemFile)).toEqual([true, true, true, true]);
    expect(isSystemFile("Frog.stl")).toBe(false);
  });
});

describe("filing a model in its folders", () => {
  it("makes each folder once, under the one above it, and reuses a top-level folder of the same name", async () => {
    list.mockResolvedValueOnce([{ id: "kept", name: "Kit", parent_id: null, kind: "folder" }] as never);
    const resolve = categoryResolver(null);
    expect(await resolve(["Kit", "Dragon"])).toBe("kept/Dragon");
    expect(await resolve(["Kit", "Dragon"])).toBe("kept/Dragon");
    expect(await resolve([])).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("planning", () => {
  // The server plans how files become models (backend/src/intake/plan.ts) and reads zips (D4); the browser only
  // offers its modes. Its own grouping, extension lists and unzipping stay gone.
  it("is left to the server", async () => {
    expect(await import("../constants/fileTypes")).not.toHaveProperty("UPLOAD_EXTS");
    // Which files make a model alone and which archives are opened come with the dry run, not a set kept here.
    const importAs = await import("../components/uploads/ImportAsDialog/importAs");
    expect(Object.keys(importAs).filter((name) => /archive|alone/i.test(name))).toEqual([]);
    expect(Object.keys(uploadTree).toSorted()).toEqual([
      "categoryResolver",
      "entriesFromDataTransfer",
      "entriesFromFileList",
      "isSystemFile",
    ]);
    const gone = import.meta.glob([
      "./zipUtils.ts",
      "../components/uploads/ImportModeModal.tsx",
      "../components/uploads/ZipImportModal/*",
    ]);
    expect(Object.keys(gone)).toEqual([]);
  });
});
