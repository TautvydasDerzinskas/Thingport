import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmSavedTheme, paintPageRoot, readCachedTheme, storeCachedTheme, THEME_STORAGE_KEY } from "./themeCache";

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal("window", {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: storage.set.bind(storage) },
  });
});

afterEach(() => vi.unstubAllGlobals());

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

  it("keeps the theme the server saved for the next first paint", () => {
    storeCachedTheme("light");
    expect(confirmSavedTheme("dark")).toBe("dark");
    expect(readCachedTheme()).toBe("dark");
  });

  it("falls back to light for an account that never chose, rather than the last account's theme", () => {
    storeCachedTheme("dark");
    expect(confirmSavedTheme(null)).toBe("light");
    expect(readCachedTheme()).toBe("light");
  });

  it("reads nothing when storage is unavailable", () => {
    vi.stubGlobal("window", {});
    expect(readCachedTheme()).toBeNull();
    expect(() => storeCachedTheme("dark")).not.toThrow();
  });
});

describe("paintPageRoot", () => {
  it("replaces index.html's dark paint with the theme shown", () => {
    const style = { background: "#181f39", colorScheme: "dark" };
    vi.stubGlobal("document", { documentElement: { style } });
    paintPageRoot("#f7f7f7");
    expect(style).toEqual({ background: "#f7f7f7", colorScheme: "" });
  });
});
