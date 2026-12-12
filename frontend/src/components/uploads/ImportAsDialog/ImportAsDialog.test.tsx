import { describe, expect, it, vi } from "vitest";
import type { PlanMode } from "../../../api/prints";
import { renderQueue, textOf } from "../../importQueue/testing";
import type { ShownCounts } from "./importAs";
import { ImportAsDialogView } from "./index";

// The real one renders into a portal, which needs a DOM.
vi.mock("@mui/material/Dialog", () => ({
  default: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <dialog open>{children}</dialog> : null,
}));

const noop = () => undefined;
const ENTRIES = [
  { path: "Dragon/body.stl", size: 14_000_000 },
  { path: "Dragon/assembly.pdf", size: 2_100_000 },
  { path: "readme.txt", size: 2_000 },
];

function view({
  counts = { models: 2, archives: 0, plates: 3, supporting: 1, pictures: 0, skipped: 1 } as ShownCounts | null,
  modes = ["one", "folder", "files"] as PlanMode[],
  planning = false,
  error = null as string | null,
  selected = new Set(ENTRIES.map((entry) => entry.path)),
} = {}) {
  return renderQueue(
    <ImportAsDialogView
      name="dragon-kit.zip"
      entries={ENTRIES}
      selected={selected}
      standing={new Set(["Dragon/body.stl"])}
      modes={modes}
      mode="folder"
      counts={counts}
      skipped={["readme.txt"]}
      planning={planning}
      error={error}
      onToggleFile={noop}
      onToggleFolder={noop}
      onSelectAll={noop}
      onClear={noop}
      onMode={noop}
      onImport={noop}
      onClose={noop}
    />,
  );
}

/** The Import button's markup: the dialog's last button. */
const importButton = (html: string) => html.slice(html.lastIndexOf("<button"));

describe("the Import as dialog", () => {
  it("lists the files as a tree, offers the modes and counts what the chosen one makes", () => {
    const html = view();
    const text = textOf(html);
    expect(text).toContain("Import dragon-kit.zip");
    expect(text).toContain("Dragon/");
    expect(text).toContain("3 of 3 selected");
    expect(text).toContain("One model Per folder Per file");
    expect(text).toContain("2 models · 3 plates · 1 supporting file · 1 skipped");
    expect(text).not.toContain("picture");
    expect(html).toContain('aria-pressed="true">Per folder');
    expect(importButton(html)).not.toContain("disabled");
    expect(textOf(importButton(html))).toBe("Import 2 models");
  });

  it("leaves out a model per folder where no file sits in one", () => {
    expect(textOf(view({ modes: ["one", "files"] }))).not.toContain("Per folder");
  });

  it("can't import while it counts, after a failed count, or with nothing that makes a model", () => {
    expect(importButton(view({ planning: true }))).toContain("disabled");
    expect(importButton(view({ error: "Couldn't count" }))).toContain("disabled");
    expect(textOf(view({ error: "Couldn't count" }))).toContain("Couldn't count");
    const nothing = view({ counts: { models: 0, archives: 0, plates: 0, supporting: 0, pictures: 0, skipped: 2 } });
    expect(importButton(nothing)).toContain("disabled");
    expect(textOf(nothing)).toContain("0 models · 2 skipped");
  });

  it("opens a pick's archives, though nothing else ticked makes a model", () => {
    const html = view({ counts: { models: 0, archives: 1, plates: 0, supporting: 0, pictures: 0, skipped: 1 } });
    expect(importButton(html)).not.toContain("disabled");
    expect(textOf(importButton(html))).toContain("Open 1 archive");
    expect(textOf(html)).toContain("0 models · 1 archive to open · 1 skipped");
  });

  it("makes the tags of the files the server says make a model on their own stand out", () => {
    const html = view();
    expect(html.match(/data-stands-alone="true"[^>]*>STL</g)).toHaveLength(1);
    expect(html.match(/data-stands-alone/g)).toHaveLength(1);
  });

  it("asks for a tick when nothing is ticked", () => {
    const html = view({ counts: null, selected: new Set() });
    expect(textOf(html)).toContain("Tick the files to import");
    expect(importButton(html)).toContain("disabled");
  });
});
