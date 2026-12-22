import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { afterEach, describe, expect, it, vi } from "vitest";
import { printsApi, type Plate } from "../../api/prints";
import type { SharedModel } from "../../api/shareLinks";
import { ToastProvider } from "../../components/ToastProvider";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import { readToken } from "../../utils/auth";
import SharedModelCard from "./SharedModelCard";

// There's no DOM in the test run, so the card is read from its markup.

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  ns: ["models", "common"],
  resources: { en: { models: en.models, common: en.common } },
  interpolation: { escapeValue: false },
});

const plate = (id: string, filename: string): Plate => ({
  id,
  print_id: "m1",
  filename,
  position: 0,
  mime: "model/stl",
  size: 2048,
  url: `/s/key/plate/${id}/file/${filename}`,
  thumb_url: null,
  caps: { preview3d: true, openInSlicer: true, openInStudio: true, customize: false },
});

const shared = (fields: Partial<SharedModel> = {}, model: Partial<SharedModel["model"]> = {}): SharedModel => ({
  allow_download: true,
  shared_by: { id: "u1", display_name: "Rasa", avatar_url: "" },
  model: {
    title: "Boat",
    notes: "![deck](/description-image/d1)",
    creator: "Shipwright",
    source_url: null,
    source_provider: null,
    tags: ["toy"],
    license: null,
    preview_images: [],
    render_url: null,
    plates: [plate("p1", "hull.stl"), plate("p2", "cabin.stl")],
    files: [],
    total_size: 4096,
    ...model,
  },
  ...fields,
});

const card = (value: SharedModel) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme("light")}>
        <ToastProvider>
          <SharedModelCard token="key" shared={value} />
        </ToastProvider>
      </ThemeProvider>
    </I18nextProvider>,
  );
const linksOf = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);

afterEach(() => vi.unstubAllGlobals());

describe("SharedModelCard", () => {
  it("links to the link's own zip and nowhere in the app", () => {
    const html = card(shared());
    expect(linksOf(html)).toEqual(["/api/s/key/download.zip"]);
    expect(html).toContain("Download all (4.0 KB)");
    expect(html).toContain("2 files");
  });

  it("downloads a lone file as it is", () => {
    const html = card(shared({}, { plates: [plate("p1", "hull.stl")] }));
    expect(linksOf(html)).toEqual(["/api/s/key/plate/p1/file/hull.stl"]);
  });

  it("offers no download on a link for viewing, and says so", () => {
    const html = card(shared({ allow_download: false }));
    expect(linksOf(html)).toEqual([]);
    expect(html).toContain("View only");
  });

  it("reads the description's pictures through the link", () => {
    expect(card(shared())).toContain('src="/api/s/key/description-image/d1"');
  });

  it("links to its source only when that's a web page", () => {
    expect(linksOf(card(shared({}, { source_url: "javascript:alert(1)" })))).toHaveLength(1);
    expect(linksOf(card(shared({}, { source_url: "https://www.example.com/boat" })))).toContain(
      "https://www.example.com/boat",
    );
  });
});

describe("a share link's file addresses", () => {
  it("never carry the session of whoever is looking", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => "session-token" } });
    expect(readToken()).toBe("session-token");
    expect(printsApi.fileUrl("/s/key/plate/p1/thumb.jpg")).toBe("/api/s/key/plate/p1/thumb.jpg");
  });
});
