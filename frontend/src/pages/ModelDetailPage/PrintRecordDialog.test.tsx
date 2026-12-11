import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { expect, it, vi } from "vitest";
import { RecordSummary } from "./PrintRecordDialog";
import type { PrintRecord } from "../../api/prints";
import { buildTheme } from "../../theme";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key}:${options.count}`),
    i18n: { language: "en" },
  }),
}));

const record: PrintRecord = {
  id: "r1",
  printedOn: "2026-01-15T00:00:00.000Z",
  quantity: 2,
  printer: "Voron 2.4",
  printerId: null,
  filament: "ABS",
  filamentColor: "#00aa00",
  notes: "",
  tags: [],
  createdAt: "2026-01-15T10:00:00.000Z",
};

const summary = (shown: PrintRecord) =>
  renderToStaticMarkup(
    createElement(ThemeProvider, { theme: buildTheme("light") }, createElement(RecordSummary, { record: shown })),
  );

it("shows a record's tags under its printer and filament", () => {
  const html = summary({ ...record, tags: ["For:alice", "Gift"] });
  expect(html).toContain("For:alice");
  expect(html).toContain("Gift");
  expect(html).toContain("MuiChip");
});

it("shows no tag row for a record without tags", () => {
  const html = summary(record);
  expect(html).toContain("Voron 2.4");
  expect(html).not.toContain("MuiChip");
});
