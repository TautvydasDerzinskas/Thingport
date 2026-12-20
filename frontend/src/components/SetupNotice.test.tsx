import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { SetupNotice } from "../api/settings";
import en from "../i18n/locales/en.json";
import { buildTheme } from "../theme";
import { SetupNoticeAlert, SetupNoticeBand } from "./SetupNotice";

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "app",
  interpolation: { escapeValue: false },
  resources: { en: { app: en.app, common: en.common } },
});

const text = en.app.adminSettings.updateCheck.oneContainer;
const band = en.app.whatsNew.oneContainer;
const guide = "https://example.com/one-container";
const notice = (status: SetupNotice["status"], last_version: string | null = null): SetupNotice => ({
  status,
  last_version,
  guide,
});

const render = (node: React.ReactNode, mode: "light" | "dark" = "light") =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme(mode)}>{node}</ThemeProvider>
    </I18nextProvider>,
  );

describe("SetupNoticeAlert", () => {
  it("says where the two-container setup stands, more strongly as it goes", () => {
    const available = render(<SetupNoticeAlert notice={notice("available")} />);
    expect(available).toContain(text.availableTitle);
    expect(available).toContain(text.availableBody);
    expect(available).toContain("MuiAlert-standardInfo");

    const deprecated = render(<SetupNoticeAlert notice={notice("deprecated")} />);
    expect(deprecated).toContain(text.deprecatedTitle);
    expect(deprecated).toContain(text.deprecatedBody);
    expect(deprecated).toContain("MuiAlert-standardWarning");

    const ended = render(<SetupNoticeAlert notice={notice("ended")} />);
    expect(ended).toContain(text.endedTitle);
    expect(ended).toContain(text.endedBody);
    expect(ended).toContain("MuiAlert-standardError");
  });

  it("names the last release once the setup has ended, when the repo gives it", () => {
    expect(render(<SetupNoticeAlert notice={notice("ended", "2.0.0")} />)).toContain(
      "2.0.0 was its last release. Move to one container to keep updating.",
    );
  });

  it("opens the guide in a new tab, and explains more behind a focusable ?", () => {
    const html = render(<SetupNoticeAlert notice={notice("deprecated")} />);
    expect(html).toContain(`href="${guide}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(text.howToMove);
    // As React writes it in an attribute.
    expect(html).toContain(`aria-label="${text.help.replaceAll("'", "&#x27;")}"`);
    expect(html).toContain('tabindex="0"');
  });
});

describe("SetupNoticeBand", () => {
  it("is one line with a link to the guide, in both themes", () => {
    for (const mode of ["light", "dark"] as const) {
      const html = render(<SetupNoticeBand notice={notice("deprecated")} />, mode);
      expect(html).toContain(band.deprecated);
      expect(html).toContain(band.move);
      expect(html).toContain(`href="${guide}"`);
      expect(html).toContain('target="_blank"');
    }
  });

  it("follows the setup's stage", () => {
    expect(render(<SetupNoticeBand notice={notice("available")} />)).toContain(band.available);
    expect(render(<SetupNoticeBand notice={notice("ended", "2.0.0")} />)).toContain(band.ended);
  });
});
