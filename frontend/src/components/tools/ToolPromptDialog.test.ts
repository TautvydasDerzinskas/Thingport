import { describe, expect, it } from "vitest";
import { promptLimit, withSuggestion } from "./ToolPromptDialog";

describe("ToolPromptDialog", () => {
  it("adds a suggestion at the end of the text, after a comma unless one is there", () => {
    expect(withSuggestion("", "Colour: ")).toBe("Colour: ");
    expect(withSuggestion("White PLA", "Size: ")).toBe("White PLA, Size: ");
    expect(withSuggestion("White PLA,  ", "Size: ")).toBe("White PLA, Size: ");
    expect(withSuggestion("Line one\n", "Copies: ")).toBe("Line one\nCopies: ");
  });

  it("keeps a tool's longest answer within bounds", () => {
    expect(promptLimit(undefined)).toBe(2000);
    expect(promptLimit(0)).toBe(1);
    expect(promptLimit(50.7)).toBe(50);
    expect(promptLimit(1e9)).toBe(10_000);
    expect(promptLimit(Number.NaN)).toBe(2000);
  });
});
