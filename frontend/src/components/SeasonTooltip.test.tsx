import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it, vi } from "vitest";
import en from "../i18n/locales/en.json";
import { buildTheme } from "../theme";
import { SEASONS } from "../utils/season";
import SeasonTooltip from "./SeasonTooltip";

// The real one only renders its title on hover, into a portal: here it's laid out beside what it describes.
vi.mock("@mui/material/Tooltip", () => ({
  default: ({
    title,
    children,
    describeChild,
  }: {
    title: React.ReactNode;
    children: React.ReactNode;
    describeChild?: boolean;
  }) => (
    <>
      {children}
      <div role="tooltip" data-describes={String(Boolean(describeChild))}>
        {title}
      </div>
    </>
  ),
}));

const i18n = i18next.createInstance();
await i18n.init({ lng: "en-GB", defaultNS: "app", resources: { en: { app: en.app } }, fallbackLng: "en" });

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>{node}</ThemeProvider>
    </I18nextProvider>,
  );

const hanukkah = { season: "hanukkah", first: new Date(2026, 11, 4), last: new Date(2026, 11, 11) } as const;

describe("SeasonTooltip", () => {
  it("leaves the logo alone on an ordinary day", () => {
    const html = wrap(
      <SeasonTooltip today={null}>
        <a href="/">logo</a>
      </SeasonTooltip>,
    );
    expect(html).toBe('<a href="/">logo</a>');
  });

  it("names the day, says what it is and the days it's on, as a description of the logo", () => {
    const html = wrap(
      <SeasonTooltip today={hanukkah}>
        <a href="/">logo</a>
      </SeasonTooltip>,
    );
    expect(html).toContain('<a href="/">logo</a>');
    expect(html).toContain('data-describes="true"');
    expect(html).toContain(">Hanukkah</strong>");
    expect(html).toContain(en.app.season.hanukkah.about);
    expect(html).toMatch(/4\s?–\s?11 December/);
  });

  it("writes the days in the heading's colour, as the accent is too pale on white", () => {
    const html = wrap(
      <SeasonTooltip today={hanukkah}>
        <a href="/">logo</a>
      </SeasonTooltip>,
    );
    expect(html).not.toMatch(/color:\s*#00b800/i);
  });

  it("words the equinoxes and solstices for both hemispheres, where the seasons are each other's", () => {
    for (const season of ["spring", "summer", "autumn", "winter"] as const) {
      const { name, about } = en.app.season[season];
      expect(name).toMatch(/equinox|solstice/);
      expect(about).toMatch(/north/);
      expect(about).toMatch(/south/);
    }
    // An equinox's daylight runs a little past half the day.
    expect(en.app.season.spring.about).toMatch(/nearly the same length/);
    expect(en.app.season.autumn.about).toMatch(/nearly the same length/);
  });

  it("has words for every season", () => {
    const seasons = en.app.season as Record<string, { name: string; about: string }>;
    expect(Object.keys(seasons).toSorted()).toEqual([...SEASONS].toSorted());
    expect(Object.values(seasons).filter(({ name, about }) => !name.trim() || !about.trim())).toEqual([]);
  });
});
