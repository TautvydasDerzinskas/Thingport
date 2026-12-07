import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { ReleaseNoteItem, ReleaseNotes } from "../../api/releaseNotes";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import { embedUrl, isStandIn, posterSources, watchUrl } from "./ReleaseVideo";
import { WhatsNewContent } from "./WhatsNewDialog";

const i18n = i18next.createInstance();
// As the app sets it up: React escapes what it renders.
await i18n.init({
  lng: "en",
  defaultNS: "app",
  interpolation: { escapeValue: false },
  resources: { en: { app: en.app, common: en.common } },
});

const item = (title: string, highlight = false, kind: ReleaseNoteItem["kind"] = "feature"): ReleaseNoteItem => ({
  kind,
  title,
  description: null,
  scope: null,
  images: [],
  code: null,
  highlight,
  url: null,
});

const render = (extra: Partial<ReleaseNotes> = {}) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>
        <WhatsNewContent
          notes={{
            version: "1.7.0",
            source: "curated",
            title: "Open any 3MF file as if tailored for you",
            summary: null,
            items: [item("First", true), item("Second", true), item("Third")],
            releases_url: "https://github.com/o/r/releases",
            ...extra,
          }}
          onZoom={() => undefined}
        />
      </ThemeProvider>
    </I18nextProvider>,
  );

describe("WhatsNewContent", () => {
  it("makes the first highlighted feature the top feature, and only that one", () => {
    const items = [item("Breaking", true, "breaking"), item("First", true), item("Second", true), item("Third")];
    const [, breaking, first, second] = render({ items }).split("<article");
    expect(breaking).toContain("Breaking");
    expect(first).toContain("First");
    expect(first).toContain(en.app.whatsNew.topFeature);
    expect(second).toContain("Second");
    for (const card of [breaking, second]) {
      expect(card).toContain(en.app.whatsNew.highlight);
      expect(card).not.toContain(en.app.whatsNew.topFeature);
    }
  });

  it("thanks each contributor with their GitHub picture, opening their profile in a new tab", () => {
    const html = render({ contributors: ["WEBzaytsev", "SeoliteQ"] });
    expect(html).toContain("Thanks to everyone who helped with 1.7.0");
    for (const login of ["WEBzaytsev", "SeoliteQ"]) {
      expect(html).toContain(`href="https://github.com/${login}"`);
      expect(html).toContain(`src="https://github.com/${login}.png?size=48"`);
      expect(html).toContain(`aria-label="${login} on GitHub (opens in a new tab)"`);
    }
    expect(html.match(/target="_blank"/g)).toHaveLength(2);
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
  });

  it("leaves the thanks out when nobody is listed, or the backend doesn't list anyone", () => {
    expect(render({ contributors: [] })).not.toContain("Thanks to everyone");
    expect(render()).not.toContain("Thanks to everyone");
  });

  it("leads with the release's video, as a poster to play with its own picture and a link to YouTube", () => {
    const html = render({
      summary: "The summary",
      video: {
        youtube_id: "8g-JoWckL2Y",
        title: "What's new in 1.7.0",
        length: "2:51",
        poster_url: "https://x/p.webp",
      },
    });
    expect(html.indexOf('aria-label="Play the video: What&#x27;s new in 1.7.0"')).toBeGreaterThan(-1);
    expect(html.indexOf("Play the video")).toBeLessThan(html.indexOf("The summary"));
    expect(html).toContain('src="https://x/p.webp"');
    expect(html).toContain("2:51");
    expect(html).toContain('href="https://www.youtube.com/watch?v=8g-JoWckL2Y"');
    // Nothing comes from YouTube until it's played.
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("i.ytimg.com");
  });

  it("names a video without a title after the release, and shows none when the notes have none", () => {
    const video = { youtube_id: "8g-JoWckL2Y", title: null, length: null, poster_url: null };
    expect(render({ video })).toContain("Play the video: What&#x27;s new in Thingport 1.7.0");
    expect(render({ video: null })).not.toContain("Play the video");
    expect(render()).not.toContain("Play the video");
  });
});

describe("ReleaseVideo", () => {
  const video = { youtube_id: "8g-JoWckL2Y", title: null, length: null, poster_url: null };

  it("tries the release's own poster, then YouTube's large and small thumbnails", () => {
    const thumbnails = [
      "https://i.ytimg.com/vi/8g-JoWckL2Y/maxresdefault.jpg",
      "https://i.ytimg.com/vi/8g-JoWckL2Y/hqdefault.jpg",
    ];
    expect(posterSources(video)).toEqual(thumbnails);
    expect(posterSources({ ...video, poster_url: "https://x/p.webp" })).toEqual(["https://x/p.webp", ...thumbnails]);
  });

  it("passes over YouTube's stand-in for a thumbnail it doesn't have, but not a small poster of the release's", () => {
    expect(isStandIn("https://i.ytimg.com/vi/8g-JoWckL2Y/maxresdefault.jpg", 120)).toBe(true);
    expect(isStandIn("https://i.ytimg.com/vi/8g-JoWckL2Y/maxresdefault.jpg", 1280)).toBe(false);
    expect(isStandIn("https://x/p.webp", 100)).toBe(false);
  });

  it("plays from youtube-nocookie, and links to the video's own page", () => {
    expect(embedUrl(video)).toBe("https://www.youtube-nocookie.com/embed/8g-JoWckL2Y?autoplay=1&rel=0");
    expect(watchUrl(video)).toBe("https://www.youtube.com/watch?v=8g-JoWckL2Y");
  });
});
