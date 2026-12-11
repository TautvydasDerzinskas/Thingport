import { describe, expect, it, vi } from "vitest";
import { readRememberedChoice, rememberChoice, startingChoice } from "./supportingFilesChoice";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("the import's Include supporting files switch", () => {
  it("starts on, from the admin's limit, until a choice is made here", () => {
    expect(startingChoice(100, null)).toEqual({ on: true, locked: false });
    expect(startingChoice("any", null)).toEqual({ on: true, locked: false });
    // Not known yet, or couldn't be read: the server's cap decides what's kept.
    expect(startingChoice(null, null)).toEqual({ on: true, locked: false });
  });

  it("starts from the last choice made in this browser", () => {
    const storage = memoryStorage();
    rememberChoice(false, storage);
    expect(startingChoice(25, readRememberedChoice(storage))).toEqual({ on: false, locked: false });
    rememberChoice(true, storage);
    expect(startingChoice(25, readRememberedChoice(storage))).toEqual({ on: true, locked: false });
  });

  it("is off, and can't be turned on, with the admin's limit Off, whatever was chosen before", () => {
    expect(startingChoice("off", true)).toEqual({ on: false, locked: true });
    expect(startingChoice("off", null)).toEqual({ on: false, locked: true });
  });

  it("remembers nothing a browser won't keep", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => rememberChoice(false, broken)).not.toThrow();
    expect(readRememberedChoice(broken)).toBeNull();
  });

  it("remembers nothing in a browser that denies storage altogether", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("denied");
      },
    });
    try {
      expect(() => rememberChoice(true)).not.toThrow();
      expect(readRememberedChoice()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
