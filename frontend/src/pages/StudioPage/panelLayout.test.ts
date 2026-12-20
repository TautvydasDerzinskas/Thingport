import { describe, expect, it } from "vitest";
import {
  closePeeks,
  DEFAULT_LAYOUT,
  dockedOpen,
  layoutFromEarlier,
  movePanel,
  PANEL_SIZES,
  parseLayout,
  railOf,
  resizeSide,
  setPanelMode,
  setPanelOpen,
  dockWidths,
  setRailSize,
  setWeights,
  shares,
  STUDIO_PANELS,
} from "./panelLayout";

describe("panel layout", () => {
  it("starts as Studio was: the tree left, Properties open right, Parameters floating", () => {
    expect(DEFAULT_LAYOUT.rails).toEqual({
      left: ["profiles"],
      right: ["properties", "print", "parameters"],
      bottom: [],
    });
    expect(dockedOpen(DEFAULT_LAYOUT, "left")).toEqual(["profiles"]);
    expect(dockedOpen(DEFAULT_LAYOUT, "right")).toEqual(["properties"]);
    expect(DEFAULT_LAYOUT.panels.parameters).toMatchObject({ mode: "floating", open: false });
  });

  it("opens and closes a panel where it is, and opening one docked beside another stacks them", () => {
    const opened = setPanelOpen(DEFAULT_LAYOUT, "print");
    expect(opened.panels.print.open).toBe(true);
    expect(dockedOpen(opened, "right")).toEqual(["properties", "print"]);
    expect(setPanelOpen(opened, "print").panels.print.open).toBe(false);
    expect(setPanelOpen(opened, "print", true)).toEqual(opened);
  });

  it("keeps one panel open over the view at a time", () => {
    let layout = setPanelMode(DEFAULT_LAYOUT, "print", "peek");
    expect(layout.panels.print).toMatchObject({ mode: "peek", open: true });
    layout = setPanelMode(layout, "properties", "peek");
    expect(layout.panels.print.open).toBe(false);
    expect(layout.panels.properties.open).toBe(true);
    layout = setPanelOpen(layout, "print");
    expect(layout.panels.properties.open).toBe(false);
    // A docked or floating panel opening leaves it be.
    expect(setPanelOpen(layout, "parameters").panels.print.open).toBe(true);
    expect(closePeeks(layout).panels.print.open).toBe(false);
    expect(closePeeks(layout).panels.profiles.open).toBe(true);
  });

  it("moves a panel's icon to another rail or along its own, keeping how it opens unless told", () => {
    const moved = movePanel(DEFAULT_LAYOUT, "parameters", "left", 0);
    expect(moved.rails.left).toEqual(["parameters", "profiles"]);
    expect(moved.rails.right).toEqual(["properties", "print"]);
    expect(moved.panels.parameters).toEqual(DEFAULT_LAYOUT.panels.parameters);
    expect(railOf(moved, "parameters")).toBe("left");

    // Counted without itself: 2 on its own rail of three puts it last.
    expect(movePanel(DEFAULT_LAYOUT, "properties", "right", 2).rails.right).toEqual([
      "print",
      "parameters",
      "properties",
    ]);
    expect(movePanel(DEFAULT_LAYOUT, "parameters", "right", 0).rails.right).toEqual([
      "parameters",
      "properties",
      "print",
    ]);
    expect(movePanel(DEFAULT_LAYOUT, "profiles", "bottom", 9).rails).toEqual({
      left: [],
      right: ["properties", "print", "parameters"],
      bottom: ["profiles"],
    });

    const docked = movePanel(DEFAULT_LAYOUT, "parameters", "bottom", 0, "docked");
    expect(docked.panels.parameters).toMatchObject({ mode: "docked", open: true });
    expect(dockedOpen(docked, "bottom")).toEqual(["parameters"]);
  });

  it("puts every panel on one rail", () => {
    let layout = DEFAULT_LAYOUT;
    for (const id of STUDIO_PANELS) layout = movePanel(layout, id, "right", 9);
    expect(layout.rails).toEqual({ left: [], right: ["profiles", "properties", "print", "parameters"], bottom: [] });
  });

  it("keeps a side's size within its limits, and splits a rail's room by share", () => {
    expect(setRailSize(DEFAULT_LAYOUT, "left", 10).sizes.left).toBe(PANEL_SIZES.left.min);
    expect(setRailSize(DEFAULT_LAYOUT, "bottom", 9999).sizes.bottom).toBe(PANEL_SIZES.bottom.max);
    expect(setRailSize(DEFAULT_LAYOUT, "right", 300.4).sizes.right).toBe(300);
    const split = setWeights(DEFAULT_LAYOUT, ["properties", "print"], [2, 0.5]);
    expect([split.panels.properties.weight, split.panels.print.weight]).toEqual([2, 0.5]);
    expect(setWeights(DEFAULT_LAYOUT, ["properties", "print"], [0, 1])).toBe(DEFAULT_LAYOUT);
  });

  it("reads back what it kept", () => {
    const layout = setRailSize(
      movePanel(setPanelMode(DEFAULT_LAYOUT, "print", "peek"), "print", "bottom", 0),
      "left",
      300,
    );
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("makes whole a kept layout it can only partly read", () => {
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout("left")).toBeNull();
    expect(parseLayout({ panels: {} })).toBeNull();
    const parsed = parseLayout({
      rails: { left: ["print", "nonsense", "print"], right: ["print", "profiles"], bottom: "x" },
      panels: { print: { mode: "sideways", open: "yes", weight: -1 }, profiles: { mode: "peek", open: false } },
      sizes: { left: "wide", right: 9999 },
    });
    expect(parsed?.rails).toEqual({ left: ["print"], right: ["profiles", "properties", "parameters"], bottom: [] });
    expect(parsed?.panels.print).toEqual({ mode: "docked", open: false, weight: 1 });
    expect(parsed?.panels.profiles).toEqual({ mode: "peek", open: false, weight: 1 });
    expect(parsed?.sizes).toEqual({ left: PANEL_SIZES.left.default, right: PANEL_SIZES.right.max, bottom: 220 });
  });

  it("keeps only the last of several kept open over the view", () => {
    const parsed = parseLayout({
      ...DEFAULT_LAYOUT,
      panels: {
        ...DEFAULT_LAYOUT.panels,
        properties: { mode: "peek", open: true, weight: 1 },
        print: { mode: "peek", open: true, weight: 1 },
      },
    });
    expect(parsed?.panels.properties.open).toBe(false);
    expect(parsed?.panels.print.open).toBe(true);
  });

  it("carries over what showed before panels moved", () => {
    expect(layoutFromEarlier({})).toEqual(DEFAULT_LAYOUT);
    const hidden = layoutFromEarlier({ panels: { features: false, properties: false } });
    expect(STUDIO_PANELS.filter((id) => hidden.panels[id].open)).toEqual([]);
    const print = layoutFromEarlier({ panels: { features: true, properties: true }, rightTab: "print" });
    expect(dockedOpen(print, "right")).toEqual(["print"]);
    const pinned = layoutFromEarlier({ rightTab: "parameters", parametersPinned: "true" });
    expect(pinned.panels.parameters).toMatchObject({ mode: "docked", open: true });
    expect(pinned.panels.properties.open).toBe(false);
    // Parameters was a tab only while pinned; unpinned, the panel showed Properties.
    const floating = layoutFromEarlier({ rightTab: "parameters", parametersPinned: "false" });
    expect(floating.panels.parameters).toMatchObject({ mode: "floating", open: false });
    expect(floating.panels.properties.open).toBe(true);
    // On a phone it was a tab unpinned too, so it stays the one open there; it floats on a wider screen, as it did.
    const phone = layoutFromEarlier({ rightTab: "parameters", parametersPinned: null, phone: true });
    expect(phone.panels.parameters).toMatchObject({ mode: "floating", open: true });
    expect(phone.panels.properties.open).toBe(false);
  });
});

describe("dockWidths", () => {
  const left = { want: 480, min: 180, cap: 480 };
  const right = { want: 480, min: 220, cap: 480 };

  it("fits both sides into a narrow row, the left one first, and keeps the view its least", () => {
    // 1000 px of row, two 36 px rails: 608 px for the sides beside the view's 320.
    const widths = dockWidths({ row: 1000, reserved: 72, left, right });
    expect(widths).toEqual({ left: { shown: 388, limit: 388 }, right: { shown: 220, limit: 220 } });
  });

  it("stops each handle where the other side as shown begins, so moving one doesn't move the other", () => {
    // The left one dragged to 300: the right one takes the room left, and the left one can't grow back into it.
    const widths = dockWidths({ row: 1000, reserved: 72, left: { ...left, want: 300 }, right });
    expect(widths).toEqual({ left: { shown: 300, limit: 300 }, right: { shown: 308, limit: 308 } });
    // The right one dragged narrower shows as dragged, the left one as it was, and the left one may now grow.
    const after = dockWidths({ row: 1000, reserved: 72, left: { ...left, want: 300 }, right: { ...right, want: 260 } });
    expect(after).toEqual({ left: { shown: 300, limit: 348 }, right: { shown: 260, limit: 308 } });
  });

  it("keeps each side to its own limits in a wide row, or before the row is measured", () => {
    expect(dockWidths({ row: 1800, reserved: 72, left, right })).toEqual({
      left: { shown: 480, limit: 480 },
      right: { shown: 480, limit: 480 },
    });
    expect(dockWidths({ row: 0, reserved: 72, left: { ...left, cap: 350 } }).left).toEqual({ shown: 350, limit: 350 });
  });

  it("lets one side alone take the room", () => {
    expect(dockWidths({ row: 1000, reserved: 36, right }).right).toEqual({ shown: 480, limit: 480 });
  });
});

describe("resizeSide", () => {
  const squeezed = { ...DEFAULT_LAYOUT, sizes: { ...DEFAULT_LAYOUT.sizes, left: 480, right: 480 } };

  it("keeps the side across the view at the width it shows, so it doesn't grow into what this one gives up", () => {
    // Both sides asked 480 in a 1000 px row: the right one shows 220. The left one dragged to 300 leaves it there.
    const after = resizeSide(squeezed, "left", 300, 220);
    expect(after.sizes).toMatchObject({ left: 300, right: 220 });
    const widths = dockWidths({
      row: 1000,
      reserved: 72,
      left: { want: after.sizes.left, min: 180, cap: 480 },
      right: { want: after.sizes.right, min: 220, cap: 480 },
    });
    expect(widths.right?.shown).toBe(220);
  });

  it("leaves the other side alone when it shows its whole width, and the bottom side alone always", () => {
    expect(resizeSide(squeezed, "right", 300, 480).sizes).toMatchObject({ left: 480, right: 300 });
    expect(resizeSide(squeezed, "bottom", 300).sizes).toMatchObject({ left: 480, right: 480, bottom: 300 });
  });
});

describe("shares", () => {
  it("gives the panels open on a rail its whole room between them, in the parts their weights say", () => {
    expect(shares([0.4, 1.6])).toEqual([0.2, 0.8]);
    // Print closed: Properties, kept at 0.4, fills the room alone.
    expect(shares([0.4])).toEqual([1]);
    expect(shares([1, 1, 2])).toEqual([0.25, 0.25, 0.5]);
  });
});
