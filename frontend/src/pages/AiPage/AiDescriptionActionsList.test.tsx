import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { AiDescriptionActions, AiDescriptionOptions } from "../../api/aiDescriptions";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import AiDescriptionActionsList from "./AiDescriptionActionsList";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", defaultNS: "app", ns: ["app"], resources: { en: { app: en.app } } });

const ALL_OFF: AiDescriptionActions = {
  remove_self_promotion: false,
  remove_unrelated: false,
  translate: false,
  generate_missing: false,
  fix_spelling: false,
  improve_formatting: false,
};
const OPTIONS: AiDescriptionOptions = {
  translate_to: "de",
  keep_languages: ["en"],
  promo_author_pages: true,
  promo_social: false,
  promo_other_models: true,
  format_lists: true,
  format_headings: true,
  missing_length: "short",
  use_instructions: false,
  instructions: "",
};

const render = (actions: Partial<AiDescriptionActions>, sendImage = false) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>
        <AiDescriptionActionsList
          actions={{ ...ALL_OFF, ...actions }}
          options={OPTIONS}
          sendImage={sendImage}
          disabled={false}
          onActionsChange={() => undefined}
          onOptionsChange={() => undefined}
        />
      </ThemeProvider>
    </I18nextProvider>,
  );

/** The chips' names, by whether they're on. */
const chips = (markup: string, on: boolean) =>
  [
    ...markup
      .replace(/<style.*?<\/style>/gs, "")
      .matchAll(/<div[^>]*aria-pressed="(true|false)"[^>]*>.*?MuiChip-label[^>]*>([^<]*)</g),
  ]
    .filter((match) => match[1] === String(on))
    .map((match) => match[2]);

describe("AiDescriptionActionsList", () => {
  it("shows an action's choices only while it's on", () => {
    expect(render({})).not.toContain("aria-pressed");
    const promotion = render({ remove_self_promotion: true });
    expect(chips(promotion, true)).toEqual(["Author pages and shops", "Their other models"]);
    expect(chips(promotion, false)).toEqual(["Social media and donations"]);
  });

  it("offers every language but the target to leave as it is", () => {
    const markup = render({ translate: true });
    expect(markup).toContain('aria-label="Translate to: Deutsch"');
    expect(chips(markup, true)).toEqual(["English"]);
    expect(chips(markup, false)).toContain("Lietuvių");
    expect(chips(markup, false)).not.toContain("Deutsch");
  });

  it("keeps missing descriptions off until the picture is sent", () => {
    expect(render({ generate_missing: true })).toContain("Needs the preview image to be sent");
    expect(render({ generate_missing: true })).not.toContain("Detailed");
    expect(render({ generate_missing: true }, true)).toContain("Detailed");
  });
});
