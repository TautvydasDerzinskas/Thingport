import { beforeEach, describe, expect, it, vi } from "vitest";
import { readCachedTheme, storeCachedTheme, THEME_STORAGE_KEY } from "./themeCache";

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal("window", {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: storage.set.bind(storage) },
  });
});

describe("themeCache", () => {
  it("reads back what it stored", () => {
    storeCachedTheme("dark");
    expect(readCachedTheme()).toBe("dark");
  });

  it("reads nothing before a theme is stored", () => {
    expect(readCachedTheme()).toBeNull();
  });

  it("ignores a value that isn't a theme", () => {
    storage.set(THEME_STORAGE_KEY, "purple");
    expect(readCachedTheme()).toBeNull();
  });

  it("reads nothing when storage is unavailable", () => {
    vi.stubGlobal("window", {});
    expect(readCachedTheme()).toBeNull();
    expect(() => storeCachedTheme("dark")).not.toThrow();
  });
});
