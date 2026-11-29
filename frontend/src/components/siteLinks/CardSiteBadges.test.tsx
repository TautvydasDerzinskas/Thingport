import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import CardSiteBadges from "./CardSiteBadges";

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "models",
  ns: ["models"],
  resources: { en: { models: en.models } },
  interpolation: { escapeValue: false },
});

const card = (interactive: boolean, links = ["printables", "thangs", "cults3d"]) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>
        <CardSiteBadges provider="makerworld" links={links} interactive={interactive} />
      </ThemeProvider>
    </I18nextProvider>,
  );

describe("a card's site badges", () => {
  it("makes the ring a button a keyboard reaches, naming its sites, but not while the card is being selected", () => {
    expect(card(true)).toMatch(/<button[^>]*aria-label="On 4 sites: [^"]*Cults3D\. Open the model"/);
    expect(card(false)).not.toContain("<button");
    expect(card(false)).toContain("On 4 sites: ");
  });

  it("makes the links' icons beside the source's badge a button too, but not while the card is being selected", () => {
    expect(card(true, ["printables", "thangs"])).toMatch(
      /<button[^>]*aria-label="Also on Printables and Thangs\. Open the model"/,
    );
    expect(card(false, ["printables", "thangs"])).not.toContain("<button");
    expect(card(false, ["printables", "thangs"])).toContain("Also on Printables and Thangs");
  });
});
