import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it, vi } from "vitest";
import PrintRecordButton, { localPrintDate } from "./PrintRecordButton";
import type { Print } from "../../api/prints";
import { buildTheme } from "../../theme";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key}:${options.count}`),
  }),
}));
vi.mock("../../components/ToastProvider", () => ({ useToast: () => vi.fn<(toast: unknown) => void>() }));

const chip = (printCount: number, theme: "light" | "dark" = "light") =>
  renderToStaticMarkup(
    createElement(
      ThemeProvider,
      { theme: buildTheme(theme) },
      createElement(PrintRecordButton, { print: { id: "model", print_count: printCount } as Print }),
    ),
  );

it("says a model with no records isn't printed, and opens a menu by keyboard", () => {
  const html = chip(0);
  expect(html).toContain('aria-label="printRecord.notPrinted"');
  expect(html).toContain('aria-haspopup="menu"');
  expect(html).toContain("<button");
  expect(html).toContain('tabindex="0"');
  expect(html).not.toContain("×");
});

it("says printed without a number for one copy, and counts from two", () => {
  const one = chip(1);
  expect(one).toContain('aria-label="printRecord.printed"');
  expect(one).not.toContain("×");
  for (const theme of ["light", "dark"] as const) {
    const four = chip(4, theme);
    expect(four).toContain('aria-label="printRecord.printedCopies:4"');
    expect(four).toContain("×");
  }
});

it("defaults the calendar field to the local date even near a UTC date boundary", () => {
  const date = new Date(2026, 0, 15, 23, 59);
  expect(localPrintDate(date)).toBe("2026-01-15");
  expect(localPrintDate(new Date(2026, 1, 3))).toBe("2026-02-03");
});
