import i18next from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import type { GroupBytes, StorageFile, StorageFolder, StorageListing, StorageSearchResult } from "../../api/admin";
import en from "../../i18n/locales/en.json";
import { buildTheme } from "../../theme";
import { SearchBand, StorageListingView } from "./StorageBrowserDialog";
import { actionsFor, ancestorsOf, NO_QUERY, sortFiles, sortFolders, topGroups } from "./storageBrowserModel";
import StorageTree from "./StorageTree";

// What the storage browser shows of a listing: what the disk couldn't read is marked on its row, with the error's code,
// and counted once above the list; each folder's size by group and share; where a supporting file came from; what a
// search shows; and which actions a file's menu offers. There's no DOM in the test run, so a render is markup, and text
// is read from it.

const i18n = i18next.createInstance();
await i18n.init({
  lng: "en",
  defaultNS: "app",
  ns: ["app", "common"],
  resources: { en: { app: en.app, common: en.common } },
  interpolation: { escapeValue: false },
});

const bytes = (kinds: Partial<GroupBytes> = {}): GroupBytes => ({
  model: 0,
  supporting: 0,
  prepared: 0,
  pictures: 0,
  previews: 0,
  slicer: 0,
  ...kinds,
});

const folder = (name: string, fields: Partial<StorageFolder> = {}): StorageFolder => ({
  name,
  path: `u-1/Desk organiser/${name}`,
  label: null,
  files: 3,
  bytes: 3_000,
  kinds: bytes({ pictures: 3_000 }),
  pictures: false,
  error_code: null,
  ...fields,
});

const file = (name: string, fields: Partial<StorageFile> = {}): StorageFile => ({
  name,
  path: `u-1/Desk organiser/${name}`,
  folder: "u-1/Desk organiser",
  kind: "file",
  plate_id: null,
  file_id: `f-${name}`,
  print_id: "m1",
  print_name: "Desk organiser",
  owner_id: "someone else",
  owner_name: "Rasa",
  origin: "added",
  site: null,
  size: 4_299_161,
  location: "managed",
  error_code: null,
  ...fields,
});

function render(
  folders: StorageFolder[],
  files: StorageFile[],
  theme: "light" | "dark" = "light",
  errorCode: string | null = null,
): string {
  const total = folders.reduce((sum, each) => sum + each.bytes, 0) + files.reduce((sum, each) => sum + each.size, 0);
  const listing: StorageListing = {
    path: "u-1/Desk organiser",
    crumbs: [],
    folders,
    files,
    total: { files: 0, bytes: total, kinds: bytes() },
    error_code: errorCode,
  };
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={buildTheme(theme)}>
        <StorageListingView
          listing={listing}
          atTop={false}
          me="me"
          onOpenFolder={() => undefined}
          onOpenModel={() => undefined}
          onMenu={() => () => undefined}
        />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

const textOf = (html: string) =>
  html
    .replace(/<style[^>]*>.*?<\/style>/gs, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("the storage browser's listing", () => {
  it.each(["light", "dark"] as const)(
    "marks what the disk couldn't read or is missing, keeps the source's chip, and counts what's unread once (%s)",
    (theme) => {
      const html = render(
        [folder("Images", { pictures: true }), folder("Cable clips", { files: 0, bytes: 0, error_code: "EIO" })],
        [
          file("Clip.stl", { kind: "plate", size: 90_112, location: "source" }),
          file("Assembly guide.pdf", { location: "missing" }),
          file("Tower.gcode", { location: "unreadable", error_code: "EIO" }),
        ],
        theme,
      );
      const text = textOf(html);
      expect(text).toContain("The disk couldn't read 2 things here. They may still be there.");
      expect(text).toContain("Cable clips Can't read this folder · EIO");
      expect(text).toContain('Tower.gcode Can\'t read · EIO · Supporting file · added · model "Desk organiser" 4.1 MB');
      expect(text).toContain('Assembly guide.pdf Missing from storage · added · model "Desk organiser" 4.1 MB');
      expect(text).toContain("3 files · Pictures 2.9 KB");
      // The warning sign stands in for each one's own icon, and no chip is added for it.
      expect(count(html, 'data-testid="WarningAmberIcon"')).toBe(3);
      expect(count(html, 'data-testid="InsertDriveFileOutlinedIcon"')).toBe(0);
      expect(count(html, 'class="MuiChip-label')).toBe(1);
      expect(text).toContain("At its source");
    },
  );

  it("says one thing for one", () => {
    const text = textOf(render([], [file("Tower.gcode", { location: "unreadable", error_code: "EACCES" })]));
    expect(text).toContain("The disk couldn't read 1 thing here. It may still be there.");
    expect(text).toContain("Can't read · EACCES · Supporting file");
  });

  it("counts the folder itself when the disk couldn't list all of it", () => {
    const text = textOf(render([], [file("Tower.gcode")], "light", "EACCES"));
    expect(text).toContain("The disk couldn't read 1 thing here. It may still be there. · EACCES");
  });

  it("warns of nothing when everything could be read", () => {
    const html = render(
      [folder("Images", { pictures: true })],
      [file("Tower.gcode"), file("Gone.pdf", { location: "missing" })],
    );
    expect(textOf(html)).not.toContain("couldn't read");
    // The missing file's own sign only.
    expect(count(html, 'data-testid="WarningAmberIcon"')).toBe(1);
    expect(html).not.toContain("MuiAlert");
  });

  it("opens a folder the disk couldn't list only when something below it is listed", () => {
    expect(render([folder("Cable clips", { files: 0, bytes: 0, error_code: "EIO" })], [])).not.toContain(
      'role="button"',
    );
    expect(render([folder("Cable clips", { files: 2, error_code: "EIO" })], [])).toContain('role="button"');
    expect(render([folder("Readable", { files: 0, bytes: 0 })], [])).toContain('role="button"');
  });

  it("gives each folder its size, its share of this one, and the groups that fill most of it", () => {
    const text = textOf(
      render(
        [
          folder("Voron", {
            files: 64,
            bytes: 3_000_000,
            kinds: bytes({ model: 2_000_000, supporting: 900_000, pictures: 100_000 }),
          }),
          folder("Clips", { files: 1, bytes: 1_000_000, kinds: bytes({ model: 1_000_000 }) }),
        ],
        [],
      ),
    );
    expect(text).toContain("Voron 64 files · Model files 1.9 MB · Supporting files 878.9 KB 2.9 MB · 75%");
    expect(text).toContain("Clips 1 file · Model files 976.6 KB 976.6 KB · 25%");
  });

  it("says which site an import kept a file from, and offers a menu on each file", () => {
    const html = render([], [file("Guide.pdf", { origin: "import", site: "printables" })]);
    expect(textOf(html)).toContain("Guide.pdf Supporting file · from Printables");
    expect(html).toContain('aria-label="More for Guide.pdf"');
  });
});

describe("what the storage browser offers", () => {
  const me = "me";
  const offered = (fields: Partial<StorageFile>, inResults = false) =>
    actionsFor(file("F.pdf", fields), { me, inResults });

  it("opens only the admin's own models, and shows a search's file in its folder", () => {
    expect(offered({ owner_id: me })).toEqual(["open", "download", "delete"]);
    expect(offered({}, true)).toEqual(["show", "download", "delete"]);
  });

  it("deletes a supporting file that's there, and never a model file, a prepared print or a picture", () => {
    expect(offered({ kind: "plate" })).toEqual(["download"]);
    expect(offered({ kind: "prepared" })).toEqual(["download"]);
    expect(offered({ kind: "image" })).toEqual(["download"]);
    expect(offered({ location: "source" })).toEqual(["download"]);
  });

  it("restores a missing file only from the site an import kept it from, and forgets any missing one", () => {
    expect(offered({ location: "missing", origin: "import", site: "printables" })).toEqual(["restore", "forget"]);
    expect(offered({ location: "missing", origin: "added" })).toEqual(["forget"]);
    expect(offered({ location: "missing", kind: "plate", origin: null })).toEqual([]);
    expect(offered({ location: "unreadable" })).toEqual([]);
  });

  it("sorts by name or by size, and names the groups that hold the most", () => {
    const folders = [folder("b", { bytes: 1 }), folder("a", { bytes: 1 }), folder("c", { bytes: 9 })];
    expect(sortFolders(folders, "name").map((each) => each.name)).toEqual(["a", "b", "c"]);
    expect(sortFolders(folders, "size").map((each) => each.name)).toEqual(["c", "a", "b"]);
    const files = [file("x2.stl", { size: 5 }), file("x10.stl", { size: 7 })];
    expect(sortFiles(files, "name").map((each) => each.name)).toEqual(["x2.stl", "x10.stl"]);
    expect(sortFiles(files, "size").map((each) => each.name)).toEqual(["x10.stl", "x2.stl"]);
    expect(topGroups(bytes({ slicer: 5, model: 9, pictures: 1 }))).toEqual([
      ["model", 9],
      ["slicer", 5],
    ]);
    expect(ancestorsOf("u-1/Desk/pictures")).toEqual(["", "u-1", "u-1/Desk", "u-1/Desk/pictures"]);
  });
});

describe("a search's band", () => {
  const band = (query: Parameters<typeof SearchBand>[0]["query"], result: StorageSearchResult | null) =>
    textOf(
      renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
          <ThemeProvider theme={buildTheme("light")}>
            <SearchBand query={query} result={result} onClear={() => undefined} onClearSupporting={() => undefined} />
          </ThemeProvider>
        </I18nextProvider>,
      ),
    );
  const result = (matched: number, shown: number): StorageSearchResult => ({
    files: Array.from({ length: shown }, (_, index) => file(`F${index}.pdf`)),
    total: { files: matched, bytes: 6_100_000_000 },
  });

  it("says what Free up space would delete, and how much", () => {
    const text = band(
      { ...NO_QUERY, supporting: { kinds: ["cad", "archive"], formats: [".f3d"], imported_only: true } },
      result(1090, 200),
    );
    expect(text).toContain("Free up space would delete CAD sources, Archives · from imports · 1,090 files · 5.7 GB");
    expect(text).toContain("the biggest 200 shown");
  });

  it("counts a search's matches, and says it's looking before they come", () => {
    expect(band({ ...NO_QUERY, text: "gear" }, result(3, 3))).toContain("3 files · 5.7 GB");
    expect(band({ ...NO_QUERY, text: "gear" }, result(3, 3))).not.toContain("biggest");
    expect(band({ ...NO_QUERY, text: "gear" }, null)).toContain("Searching…");
  });
});

describe("the storage browser's tree", () => {
  const top: StorageListing = {
    path: "",
    crumbs: [],
    folders: [folder("Clips", { path: "u-1/Clips" }), folder("Gears", { path: "u-1/Gears" })],
    files: [],
    total: { files: 6, bytes: 6_000, kinds: bytes({ pictures: 6_000 }) },
    error_code: null,
  };
  const tree = (errors: Map<string, string>) =>
    textOf(
      renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
          <ThemeProvider theme={buildTheme("light")}>
            <StorageTree
              listings={new Map([["", top]])}
              errors={errors}
              selected=""
              expanded={new Set(["", "u-1/Clips", "u-1/Gears"])}
              sortBy="name"
              onToggle={() => undefined}
              onSelect={() => undefined}
              onRetry={() => undefined}
            />
          </ThemeProvider>
        </I18nextProvider>,
      ),
    );

  it("says which open folder couldn't be read, with a retry, while the others are still being read", () => {
    const text = tree(new Map([["u-1/Clips", "EIO"]]));
    expect(text).toContain("Clips 2.9 KB Can't read this folder · Retry");
    expect(text).not.toContain("Gears 2.9 KB Can't read");
    expect(tree(new Map())).not.toContain("Retry");
  });
});
