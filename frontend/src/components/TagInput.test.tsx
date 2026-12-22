import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import TagInput from "./TagInput";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const input = (value: string[]) =>
  renderToStaticMarkup(
    createElement(TagInput, { value, onChange: () => {}, placeholder: "Add tags", "aria-label": "Tags" }),
  ).match(/<input[^>]*>/)?.[0];

it("names its textbox when it holds no tags", () => {
  expect(input([])).toContain('aria-label="Tags"');
});

it("keeps the name once tags hide the placeholder", () => {
  expect(input(["Gift"])).toContain('aria-label="Tags"');
  expect(input(["Gift"])).not.toContain('placeholder="Add tags"');
});

it("takes no typing and removes no tag while disabled", () => {
  const markup = renderToStaticMarkup(createElement(TagInput, { value: ["Gift"], onChange: () => {}, disabled: true }));
  expect(markup.match(/<input[^>]*>/)?.[0]).toContain("disabled");
  expect(markup).not.toContain("tagInput.removeTag");
});
