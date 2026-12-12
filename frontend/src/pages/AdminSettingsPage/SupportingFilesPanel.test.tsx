import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { SupportingOverview } from "../../api/admin";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import SupportingFilesPanel from "./SupportingFilesPanel";
import { pickedFormats, supportingFilter, type SupportingCleanupState } from "./useSupportingCleanup";

// Free up space's "Supporting files" (mock 6A): kind chips, the picked kinds' formats, "only kept from imports" and the
// dry run by person. There's no DOM in the test run, so a render is markup, and text is read from it.

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "app",
  ns: ["app", "common"],
  resources: { en: { app: en.app, common: en.common } },
  interpolation: { escapeValue: false },
});

const MB = 1024 * 1024;
const KINDS: SupportingOverview["kinds"] = [
  {
    kind: "cad",
    label: "CAD sources",
    files: 30,
    bytes: 400 * MB,
    formats: [
      { format: ".f3d", files: 20, bytes: 300 * MB },
      { format: ".step", files: 10, bytes: 100 * MB },
    ],
  },
  {
    kind: "document",
    label: "Documents",
    files: 12,
    bytes: 20 * MB,
    formats: [{ format: ".pdf", files: 12, bytes: 20 * MB }],
  },
  { kind: "licence", label: "Licences", files: 2, bytes: 2_000, formats: [{ format: "", files: 2, bytes: 2_000 }] },
  { kind: "made-up", label: "Made-up files", files: 1, bytes: 10, formats: [{ format: ".xyz", files: 1, bytes: 10 }] },
];

const person = (name: string, files: number, mb: number) => ({ user_id: name, name, files, bytes: mb * MB });

function stateOf(fields: Partial<SupportingCleanupState> = {}): SupportingCleanupState {
  const kinds = fields.kinds ?? [];
  return {
    overview: {
      all: { files: 45, bytes: 421 * MB },
      kinds: KINDS,
      run: {
        files: 1090,
        bytes: 300 * MB,
        models: 360,
        people: [
          person("tautvydas", 660, 200),
          person("rasa", 320, 80),
          person("jonas", 50, 10),
          person("egle", 40, 6),
        ],
        kept: 0,
        fingerprint: "f".repeat(64),
      },
    },
    failed: false,
    kinds,
    formats: pickedFormats(KINDS, kinds, []),
    importedOnly: true,
    filter: null,
    current: true,
    total: 421 * MB,
    refresh: () => undefined,
    toggleKind: () => undefined,
    toggleFormat: () => undefined,
    setImportedOnly: () => undefined,
    ...fields,
  };
}

function render(state: SupportingCleanupState, theme: "light" | "dark" = "light"): string {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme(theme)}>
        <SupportingFilesPanel state={state} disabled={false} />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

const textOf = (html: string) =>
  html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

describe("the supporting files a clean-up asks about", () => {
  it("are the picked kinds still there, with their formats but those spared", () => {
    expect(supportingFilter(KINDS, ["cad", "gone"], [".step"], true)).toEqual({
      kinds: ["cad"],
      formats: [".f3d"],
      imported_only: true,
    });
    expect(supportingFilter(KINDS, [], [], false)).toEqual({ kinds: [], formats: [], imported_only: false });
  });

  it("show a format two kinds share once, with both kinds' files", () => {
    const shared: SupportingOverview["kinds"] = [
      { kind: "licence", label: "", files: 1, bytes: 5, formats: [{ format: "", files: 1, bytes: 5 }] },
      { kind: "other", label: "", files: 2, bytes: 7, formats: [{ format: "", files: 2, bytes: 7 }] },
    ];
    expect(pickedFormats(shared, ["licence", "other"], [""])).toEqual([{ format: "", files: 3, bytes: 12, on: false }]);
  });
});

describe("Free up space's supporting files panel", () => {
  it("offers every kind there is, none picked, and asks for one", () => {
    const html = render(stateOf());
    const text = textOf(html);
    expect(text).toContain("CAD sources 400.0 MB");
    expect(text).toContain("Documents 20.0 MB");
    // A kind this app has no name for goes by the server's.
    expect(text).toContain("Made-up files");
    expect(html).not.toContain('aria-pressed="true"');
    expect(text).not.toContain("Format");
    expect(text).toContain("Pick the kinds to delete");
    expect(text).not.toContain("Would delete");
  });

  it("shows a picked kind's formats, all on, and the dry run by person", () => {
    const html = render(stateOf({ kinds: ["cad", "licence"] }));
    const text = textOf(html);
    expect(text).toMatch(/Format \.f3d 300\.0 MB \.step 100\.0 MB No extension/);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(5);
    expect(text).toContain(
      "Would delete 1,090 files, 300.0 MB, from 360 models. Plates, and files people added, are never touched.",
    );
    expect(text).toContain("tautvydas 660 files · 200.0 MB");
    expect(text).toContain("jonas 50 files · 10.0 MB");
    // The rest are one line.
    expect(text).toContain("1 more person 40 files · 6.0 MB");
    expect(text).not.toContain("egle");
  });

  it("says files people added go too once 'only kept from imports' is off", () => {
    const text = textOf(render(stateOf({ kinds: ["cad"], importedOnly: false })));
    expect(text).toContain("Files people added go too");
    expect(text).toContain("Plates and prepared prints are never touched.");
  });

  it("says which files stay as a model's last script or CAD file", () => {
    const state = stateOf({ kinds: ["cad"] });
    state.overview!.run.kept = 2;
    expect(textOf(render(state))).toContain("2 files stay: a model with no plates keeps its last script or CAD file.");
  });

  it("dims a dry run of picks it's still asking about, and says when it couldn't read them", () => {
    expect(render(stateOf({ kinds: ["cad"], current: false }))).toContain('aria-busy="true"');
    const text = textOf(render(stateOf({ kinds: ["cad"], failed: true }), "dark"));
    expect(text).toContain("Couldn't read the supporting files");
    expect(text).not.toContain("Would delete");
  });

  it("asks again for a kind once every format of it is spared", () => {
    const state = stateOf({ kinds: ["document"], formats: pickedFormats(KINDS, ["document"], [".pdf"]) });
    expect(textOf(render(state))).toContain("Pick the kinds to delete");
  });
});
