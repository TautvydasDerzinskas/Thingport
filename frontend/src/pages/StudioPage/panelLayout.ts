// Where Studio's side panels are, as the person arranged them in edit mode: every panel is an icon on one of three rails,
// and opens beside it, over the view from it, or floating where it was left. This browser keeps it; it's the page's,
// not the design's, so no command changes it.

export const STUDIO_PANELS = ["profiles", "properties", "print", "parameters"] as const;
export type StudioPanelId = (typeof STUDIO_PANELS)[number];

export const RAIL_SIDES = ["left", "right", "bottom"] as const;
export type RailSide = (typeof RAIL_SIDES)[number];

/** Beside its rail, taking room from the view; over the view by its rail until a click elsewhere; or floating. */
export type PanelMode = "docked" | "peek" | "floating";

export type PanelState = {
  mode: PanelMode;
  open: boolean;
  /** Its share of the room its rail's open docked panels split between them. */
  weight: number;
};

export type PanelLayout = {
  /** Each rail's panels, top to bottom (left to right on the bottom one). Every panel is on exactly one. */
  rails: Record<RailSide, StudioPanelId[]>;
  panels: Record<StudioPanelId, PanelState>;
  /** The docked panels' width beside the left and right rails, and their height above the bottom one, in px. */
  sizes: Record<RailSide, number>;
};

/** A docked side's size in px: where it starts, and the least and most it can be dragged to. */
export const PANEL_SIZES: Record<RailSide, { default: number; min: number; max: number }> = {
  left: { default: 240, min: 180, max: 480 },
  right: { default: 280, min: 220, max: 480 },
  bottom: { default: 220, min: 120, max: 480 },
};

/** The least of the view the docked sides leave beside it, in px. */
export const VIEW_LEAST = 320;

/** A left or right side with panels docked on it: the width it was left at, and the least and most it may be. */
export type DockWidthAsk = { want: number; min: number; cap: number };
/** How wide a docked side shows, and the most its handle can take it to. */
export type DockWidth = { shown: number; limit: number };

const clampTo = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * How wide the docked left and right sides show, worked out together from the row they share with the view: what
 * `reserved` (the rails and anything else beside the view) and the view's least leave. When both don't fit, the left
 * one keeps its width as long as the right one keeps its least, and the right one shows what's left. Each side's handle
 * goes only as far as the other side as shown leaves room, so moving one never moves the other. A row not measured yet
 * (0) leaves each side to its own limits.
 */
export function dockWidths({
  row,
  reserved,
  left,
  right,
}: {
  row: number;
  reserved: number;
  left?: DockWidthAsk;
  right?: DockWidthAsk;
}): { left?: DockWidth; right?: DockWidth } {
  const room = row > 0 ? row - reserved - VIEW_LEAST : Infinity;
  const leftShown = left ? clampTo(left.want, left.min, Math.min(left.cap, room - (right?.min ?? 0))) : 0;
  const rightShown = right ? clampTo(right.want, right.min, Math.min(right.cap, room - leftShown)) : 0;
  return {
    left: left && { shown: leftShown, limit: clampTo(room - rightShown, left.min, left.cap) },
    right: right && { shown: rightShown, limit: clampTo(room - leftShown, right.min, right.cap) },
  };
}

/** As Studio was before panels moved: the tree on the left, Properties open on the right with Print beside it, and
 *  Parameters floating when it's opened. */
export const DEFAULT_LAYOUT: PanelLayout = {
  rails: { left: ["profiles"], right: ["properties", "print", "parameters"], bottom: [] },
  panels: {
    profiles: { mode: "docked", open: true, weight: 1 },
    properties: { mode: "docked", open: true, weight: 1 },
    print: { mode: "docked", open: false, weight: 1 },
    parameters: { mode: "floating", open: false, weight: 1 },
  },
  sizes: { left: PANEL_SIZES.left.default, right: PANEL_SIZES.right.default, bottom: PANEL_SIZES.bottom.default },
};

export function railOf(layout: PanelLayout, id: StudioPanelId): RailSide {
  return RAIL_SIDES.find((side) => layout.rails[side].includes(id)) ?? "right";
}

/** The panels open beside this rail, in its order. */
export function dockedOpen(layout: PanelLayout, side: RailSide): StudioPanelId[] {
  return layout.rails[side].filter((id) => layout.panels[id].open && layout.panels[id].mode === "docked");
}

function withPanel(layout: PanelLayout, id: StudioPanelId, change: Partial<PanelState>): PanelLayout {
  return { ...layout, panels: { ...layout.panels, [id]: { ...layout.panels[id], ...change } } };
}

/** Only one panel opens over the view at a time: another one opening there closes it. */
function closePeeksBut(layout: PanelLayout, keep: StudioPanelId): PanelLayout {
  let next = layout;
  for (const id of STUDIO_PANELS)
    if (id !== keep && next.panels[id].mode === "peek" && next.panels[id].open)
      next = withPanel(next, id, { open: false });
  return next;
}

/** The panel opened or closed (switched, when `open` is left out) where it is. */
export function setPanelOpen(layout: PanelLayout, id: StudioPanelId, open = !layout.panels[id].open): PanelLayout {
  const next = withPanel(layout, id, { open });
  return open && next.panels[id].mode === "peek" ? closePeeksBut(next, id) : next;
}

/** The panel opened in this mode, staying on its rail. */
export function setPanelMode(layout: PanelLayout, id: StudioPanelId, mode: PanelMode): PanelLayout {
  return setPanelOpen(withPanel(layout, id, { mode }), id, true);
}

/** Every panel open over the view closed, as a click elsewhere does. */
export function closePeeks(layout: PanelLayout): PanelLayout {
  let next = layout;
  for (const id of STUDIO_PANELS)
    if (next.panels[id].mode === "peek" && next.panels[id].open) next = withPanel(next, id, { open: false });
  return next;
}

/**
 * The panel's icon moved to `index` on the `to` rail (counted without it, so its own place on the same rail is where
 * it already is), and the panel put in `mode` and opened there when one is given; it keeps how it opens otherwise.
 */
export function movePanel(
  layout: PanelLayout,
  id: StudioPanelId,
  to: RailSide,
  index: number,
  mode?: PanelMode,
): PanelLayout {
  const rails = { ...layout.rails };
  for (const side of RAIL_SIDES) rails[side] = rails[side].filter((each) => each !== id);
  const at = Math.max(0, Math.min(rails[to].length, Math.round(index)));
  rails[to] = [...rails[to].slice(0, at), id, ...rails[to].slice(at)];
  const moved = { ...layout, rails };
  return mode ? setPanelMode(moved, id, mode) : moved;
}

export function setRailSize(layout: PanelLayout, side: RailSide, size: number): PanelLayout {
  const { min, max } = PANEL_SIZES[side];
  return { ...layout, sizes: { ...layout.sizes, [side]: Math.round(Math.min(max, Math.max(min, size))) } };
}

/**
 * A side beside the view dragged to `size`. The side across the view keeps the width it shows (`otherShown`), so one
 * squeezed by the row doesn't grow into the room this one gives up.
 */
export function resizeSide(layout: PanelLayout, side: RailSide, size: number, otherShown?: number): PanelLayout {
  const sized = setRailSize(layout, side, size);
  if (side === "bottom" || otherShown === undefined) return sized;
  const other = side === "left" ? "right" : "left";
  return otherShown < layout.sizes[other] ? setRailSize(sized, other, otherShown) : sized;
}

/**
 * The parts of a rail's room the panels open on it take, from their weights: each weight over all of theirs, so they
 * fill it together whatever is closed. The weights stay as kept, and a panel opening again gets its part back.
 */
export function shares(weights: readonly number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (total > 0 ? weight / total : 1 / weights.length));
}

/** Two docked panels side by side on a rail given new shares of the room they split. */
export function setWeights(
  layout: PanelLayout,
  [a, b]: [StudioPanelId, StudioPanelId],
  [weightA, weightB]: [number, number],
): PanelLayout {
  if (!(weightA > 0 && weightB > 0)) return layout;
  return withPanel(withPanel(layout, a, { weight: weightA }), b, { weight: weightB });
}

const isPanel = (value: unknown): value is StudioPanelId => STUDIO_PANELS.includes(value as StudioPanelId);
const isMode = (value: unknown): value is PanelMode => value === "docked" || value === "peek" || value === "floating";

/**
 * A layout this browser kept, made whole: what can't be read takes the default's value, a panel on no rail (one added
 * since) goes to its default rail, and one on two rails stays on the first. Null for something that isn't one at all.
 */
export function parseLayout(value: unknown): PanelLayout | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { rails?: unknown; panels?: unknown; sizes?: unknown };
  if (!raw.rails || typeof raw.rails !== "object") return null;
  const seen = new Set<StudioPanelId>();
  const rails = { left: [], right: [], bottom: [] } as Record<RailSide, StudioPanelId[]>;
  for (const side of RAIL_SIDES) {
    const list = (raw.rails as Record<string, unknown>)[side];
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      if (!isPanel(id) || seen.has(id)) continue;
      seen.add(id);
      rails[side].push(id);
    }
  }
  for (const id of STUDIO_PANELS) if (!seen.has(id)) rails[railOf(DEFAULT_LAYOUT, id)].push(id);

  const rawPanels = raw.panels && typeof raw.panels === "object" ? (raw.panels as Record<string, unknown>) : {};
  const panels = {} as Record<StudioPanelId, PanelState>;
  for (const id of STUDIO_PANELS) {
    const fallback = DEFAULT_LAYOUT.panels[id];
    const each = rawPanels[id] && typeof rawPanels[id] === "object" ? (rawPanels[id] as Record<string, unknown>) : {};
    panels[id] = {
      mode: isMode(each.mode) ? each.mode : fallback.mode,
      open: typeof each.open === "boolean" ? each.open : fallback.open,
      weight: typeof each.weight === "number" && each.weight > 0 && Number.isFinite(each.weight) ? each.weight : 1,
    };
  }

  const rawSizes = raw.sizes && typeof raw.sizes === "object" ? (raw.sizes as Record<string, unknown>) : {};
  let layout: PanelLayout = { rails, panels, sizes: { ...DEFAULT_LAYOUT.sizes } };
  for (const side of RAIL_SIDES) {
    const size = rawSizes[side];
    if (typeof size === "number" && Number.isFinite(size)) layout = setRailSize(layout, side, size);
  }
  // Kept with more than one open over the view, the last one stays.
  const peeks = STUDIO_PANELS.filter((id) => panels[id].mode === "peek" && panels[id].open);
  return peeks.length > 1 ? closePeeksBut(layout, peeks[peeks.length - 1]) : layout;
}

/** What this browser kept from before panels moved: which of the two side panels showed, the right one's tab, and
 *  whether Parameters was pinned there as a tab; and whether the page is as narrow as a phone's now. */
export type EarlierPanels = {
  panels?: unknown;
  rightTab?: string | null;
  parametersPinned?: string | null;
  phone?: boolean;
};

/** The layout those earlier choices make: the same panels showing, and Parameters where it was pinned or floating. */
export function layoutFromEarlier({ panels, rightTab, parametersPinned, phone = false }: EarlierPanels): PanelLayout {
  const shown = panels && typeof panels === "object" ? (panels as Record<string, unknown>) : {};
  const treeShown = shown.features !== false;
  const rightShown = shown.properties !== false;
  const pinned = parametersPinned === "true";
  // The right panel showed one tab at a time; Parameters was one while pinned, or on a phone, where nothing floated.
  const tab = rightTab === "print" || (rightTab === "parameters" && (pinned || phone)) ? rightTab : "properties";
  return {
    ...DEFAULT_LAYOUT,
    panels: {
      profiles: { ...DEFAULT_LAYOUT.panels.profiles, open: treeShown },
      properties: { ...DEFAULT_LAYOUT.panels.properties, open: rightShown && tab === "properties" },
      print: { ...DEFAULT_LAYOUT.panels.print, open: rightShown && tab === "print" },
      parameters: { mode: pinned ? "docked" : "floating", open: rightShown && tab === "parameters", weight: 1 },
    },
  };
}
