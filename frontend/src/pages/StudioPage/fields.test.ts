import { describe, expect, it } from "vitest";
import { fieldNumber } from "./fields";

describe("fieldNumber", () => {
  const parse = (typed: string) => Number(typed);

  it("reads a text the field showed for a number as that number, not its rounding", () => {
    // ↑ from 1.2345 holds 2.2345, shown as 2.235: the next step and leaving the field start from 2.2345.
    const shown = [
      { text: "2.235", value: 2.2345 },
      { text: "1.235", value: 1.2345 },
    ];
    expect(fieldNumber("2.235", shown, parse)).toBe(2.2345);
    expect(fieldNumber("1.235", shown, parse)).toBe(1.2345);
  });

  it("reads anything else as typed", () => {
    expect(fieldNumber("2.5", [{ text: "2.235", value: 2.2345 }], parse)).toBe(2.5);
  });
});
