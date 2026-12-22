import { describe, expect, it } from "vitest";
import { greetingDue, rememberGreeted } from "./greetingDue";

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}

describe("greetingDue", () => {
  it("is this year, in January only", () => {
    expect(greetingDue("a", new Date(2026, 11, 31, 23, 59, 59), memory())).toBeNull();
    expect(greetingDue("a", new Date(2027, 0, 1), memory())).toBe(2027);
    expect(greetingDue("a", new Date(2027, 0, 31, 23, 59), memory())).toBe(2027);
    expect(greetingDue("a", new Date(2027, 1, 1), memory())).toBeNull();
  });

  it("is once a year for each user", () => {
    const storage = memory();
    rememberGreeted("a", 2027, storage);
    expect(greetingDue("a", new Date(2027, 0, 5), storage)).toBeNull();
    expect(greetingDue("b", new Date(2027, 0, 5), storage)).toBe(2027);
    expect(greetingDue("a", new Date(2028, 0, 1), storage)).toBe(2028);
  });

  it("asks where nothing can be kept", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(greetingDue("a", new Date(2027, 0, 5), blocked)).toBe(2027);
    expect(greetingDue("a", new Date(2027, 0, 5), null)).toBe(2027);
  });
});
