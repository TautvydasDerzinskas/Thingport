import { describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import en from "../../i18n/locales/en.json";
import ToolPromptDialog, { promptLimit, withSuggestion, type PromptQuestion } from "./ToolPromptDialog";

// An open dialog renders into a portal, which a render without a DOM leaves out; what's in it is the point here.
vi.mock("@mui/material/Dialog", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { app: en.app, common: en.common } }, defaultNS: "app" });

/** The dialog as it opens on this question, the first one it's given. */
function render(question: PromptQuestion) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ToolPromptDialog question={{ ...question, id: 1 }} onAnswer={() => {}} />
    </I18nextProvider>,
  );
}

/** The text in the box when the dialog opens. */
function startingText(question: PromptQuestion) {
  const html = render(question);
  return [...html.matchAll(/<textarea[^>]*>([^<]*)<\/textarea>/g)].map((match) => match[1]).find(Boolean) ?? "";
}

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

  it("opens with the tool's text in the box, the first question too, cut to the longest answer", () => {
    expect(startingText({ title: "Note", value: "White PLA" })).toBe("White PLA");
    expect(startingText({ title: "Note", value: "abcdef", maxLength: 3 })).toBe("abc");
    expect(startingText({ title: "Note" })).toBe("");
  });

  it("names the box by the question when the tool gives it no label", () => {
    expect(render({ title: "Note for whoever prints it" })).toContain('aria-label="Note for whoever prints it"');
    expect(render({ title: "Note", label: "Your note" })).not.toContain('aria-label="Note"');
  });
});
