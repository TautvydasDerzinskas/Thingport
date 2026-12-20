import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { Selection } from "../../hooks/useSelection";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import SelectionToolbar from "./SelectionToolbar";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", defaultNS: "common", resources: { en: { common: en.common, models: en.models } } });

const TOTAL = 8;

const render = (count: number, hasMore = true) => {
  const selected = Array.from({ length: count }, (_, i) => i);
  const selection: Selection<number> = {
    active: true,
    setActive: () => undefined,
    selected,
    isSelected: () => false,
    toggle: () => undefined,
    selectAll: () => undefined,
    clear: () => undefined,
  };
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>
        <SelectionToolbar
          selection={selection}
          total={TOTAL}
          hasMore={hasMore}
          labels={{ enter: "Select", exit: "Done", toolbar: "Actions", selectAllLoaded: "Select all loaded" }}
        >
          {null}
        </SelectionToolbar>
      </ThemeProvider>
    </I18nextProvider>,
  );
};

/** The opening tag of the button with this accessible name. */
const button = (html: string, label: string) => {
  const found = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`, "g")) ?? [];
  expect(found).toHaveLength(1);
  return found[0] ?? "";
};
const isDisabled = (tag: string) => /\sdisabled(=|\s|>)/.test(tag);

describe("SelectionToolbar", () => {
  it("clears a partial selection in one click, with select all still offered beside it", () => {
    const html = render(3);
    expect(html).toContain("3 selected");
    expect(isDisabled(button(html, "Clear selection"))).toBe(false);
    expect(isDisabled(button(html, "Select all loaded"))).toBe(false);
  });

  it("keeps select all as select all once everything is picked, greyed out, and clears with the ×", () => {
    const html = render(TOTAL, false);
    expect(isDisabled(button(html, "Select all"))).toBe(true);
    expect(isDisabled(button(html, "Clear selection"))).toBe(false);
  });

  it("offers select all with nothing picked", () => {
    expect(isDisabled(button(render(0), "Select all loaded"))).toBe(false);
  });
});
