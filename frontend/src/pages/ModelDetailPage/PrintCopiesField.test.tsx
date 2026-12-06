import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import PrintCopiesField from "./PrintCopiesField";
import { MAX_COPIES } from "./printRecordHistory";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const field = (value: string) =>
  renderToStaticMarkup(createElement(PrintCopiesField, { value, onChange: () => {}, disabled: false }));
/** The stepper button labelled `label`, inside the span its tooltip names. */
const stepper = (html: string, label: string) =>
  html.match(
    new RegExp(
      `<span[^>]*aria-label="${label}"[^>]*>(?:<style[^>]*>[^<]*</style>)*<button([^>]*aria-label="${label}"[^>]*)>`,
    ),
  )?.[1];

it("gives − and + a tooltip each, held by a span so it shows while the button is disabled", () => {
  const one = field("1");
  expect(stepper(one, "printRecord.fewer")).toContain("disabled");
  expect(stepper(one, "printRecord.more")).not.toContain("disabled");
  const most = field(String(MAX_COPIES));
  expect(stepper(most, "printRecord.fewer")).not.toContain("disabled");
  expect(stepper(most, "printRecord.more")).toContain("disabled");
});
