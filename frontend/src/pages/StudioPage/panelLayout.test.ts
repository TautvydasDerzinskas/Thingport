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
  setPanelMode,
  setPanelOpen,
  sideWidthLimit,
  setRailSize,
  setWeights,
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
  });
});

describe("sideWidthLimit", () => {
  it("leaves the view its least when both sides are wide in a narrow row", () => {
    // 728 px of row, two 36 px rails, the right side at 350: the left gets what's left above the view's 320, or its 180.
    expect(sideWidthLimit({ row: 728, reserved: 72, other: 350, min: 180, cap: 350 })).toBe(180);
    expect(sideWidthLimit({ row: 1000, reserved: 72, other: 280, min: 180, cap: 350 })).toBe(328);
  });

  it("keeps to its own limit in a wide row, and to it alone before the row is measured", () => {
    expect(sideWidthLimit({ row: 1800, reserved: 72, other: 350, min: 180, cap: 480 })).toBe(480);
    expect(sideWidthLimit({ row: 0, reserved: 72, other: 350, min: 180, cap: 350 })).toBe(350);
  });
});
