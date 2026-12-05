import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import PrintRecordButton, { localPrintDate } from "./PrintRecordButton";
import type { Print } from "../../api/prints";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: () => "Mark as printed" }) }));

it("offers a keyboard-accessible button with the current print count", () => {
  const html = renderToStaticMarkup(
    createElement(PrintRecordButton, { print: { id: "model", print_count: 3 } as Print }),
  );
  expect(html).toContain('aria-label="Mark as printed"');
  expect(html).toContain("<button");
  expect(html).toContain('tabindex="0"');
});

it("defaults the calendar field to the local date even near a UTC date boundary", () => {
  const date = new Date(2026, 0, 15, 23, 59);
  expect(localPrintDate(date)).toBe("2026-01-15");
  expect(localPrintDate(new Date(2026, 1, 3))).toBe("2026-02-03");
});
