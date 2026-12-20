import { useEffect, useRef, useState } from "react";
import type React from "react";
import { RAIL_SIDES, type PanelLayout, type RailSide, type StudioPanelId } from "./panelLayout";

// Moving a Studio panel by dragging: its rail icon or its header's grip onto a rail (or a docked side's panels, which
// count as that rail) or onto the view to float it, and a floating panel's header back onto a rail. The rails, docked
// sides and the view mark themselves with data attributes, which is how what's under the pointer is found.

/** What a dragged panel was picked up by: its rail icon, a docked panel's header grip, or a floating panel's header. */
export type DragSource = "icon" | "header" | "window";
export type DropTarget = { kind: "rail"; side: RailSide; index: number } | { kind: "view" };
export type PanelDrag = { id: StudioPanelId; source: DragSource; x: number; y: number; target: DropTarget | null };

/** How far the pointer goes before a press becomes a drag, so a click on an icon stays a click. */
const THRESHOLD = 5;

/** Where along a row of things, by their centres in order, a point drops in: how many come before it. */
export function slotIndex(centres: readonly number[], at: number): number {
  return centres.filter((centre) => centre < at).length;
}

const centre = (element: Element, across: boolean) => {
  const box = element.getBoundingClientRect();
  return across ? box.left + box.width / 2 : box.top + box.height / 2;
};

/** The drop target under a point in the page, for a panel picked up by `source`. */
export function dropTargetAt(
  x: number,
  y: number,
  id: StudioPanelId,
  source: DragSource,
  layout: PanelLayout,
): DropTarget | null {
  for (const element of document.elementsFromPoint(x, y)) {
    const rail = element.closest<HTMLElement>("[data-dock-rail]");
    const side = (rail?.dataset.dockRail ?? null) as RailSide | null;
    if (rail && side && RAIL_SIDES.includes(side)) {
      const icons = Array.from(rail.querySelectorAll("[data-dock-icon]")).filter(
        (icon) => (icon as HTMLElement).dataset.dockIcon !== id,
      );
      return {
        kind: "rail",
        side,
        index: slotIndex(
          icons.map((icon) => centre(icon, side === "bottom")),
          side === "bottom" ? x : y,
        ),
      };
    }
    const column = element.closest<HTMLElement>("[data-dock-column]");
    const columnSide = (column?.dataset.dockColumn ?? null) as RailSide | null;
    if (column && columnSide && RAIL_SIDES.includes(columnSide)) {
      // Before the first open panel whose middle it's above; after the last one otherwise.
      const order = layout.rails[columnSide].filter((each) => each !== id);
      const panels = Array.from(column.querySelectorAll<HTMLElement>("[data-dock-panel]")).filter(
        (panel) => panel.dataset.dockPanel !== id,
      );
      const across = columnSide === "bottom";
      const next = panels.find((panel) => (across ? x : y) < centre(panel, across));
      const last = panels.at(-1)?.dataset.dockPanel as StudioPanelId | undefined;
      const index = next
        ? order.indexOf(next.dataset.dockPanel as StudioPanelId)
        : last
          ? order.indexOf(last) + 1
          : order.length;
      return { kind: "rail", side: columnSide, index: Math.max(0, index) };
    }
    // Over the view a floating panel only moves, which is its own drag's business.
    if (element.closest("[data-dock-view]")) return source === "window" ? null : { kind: "view" };
  }
  return null;
}

type Options = {
  layout: PanelLayout;
  onDrop: (drag: PanelDrag & { target: DropTarget }) => void;
};

export function usePanelDrag({ layout, onDrop }: Options) {
  const [drag, setDrag] = useState<PanelDrag | null>(null);
  const layoutRef = useRef(layout);
  const dropRef = useRef(onDrop);
  useEffect(() => {
    layoutRef.current = layout;
    dropRef.current = onDrop;
  });
  // A press not yet moved far enough to be a drag, and what to undo when it ends.
  const press = useRef<{
    id: StudioPanelId;
    source: DragSource;
    pointer: number;
    x: number;
    y: number;
    started: boolean;
    userSelect: string;
    stop: () => void;
  } | null>(null);
  // A drag's release also clicks what it ends on, such as the icon it started from: that click isn't a press.
  const swallowClick = useRef(false);

  useEffect(() => () => press.current?.stop(), []);

  const begin = (id: StudioPanelId, source: "icon" | "header", event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || press.current) return;
    const move = (moved: PointerEvent) => {
      const at = press.current;
      if (!at || moved.pointerId !== at.pointer) return;
      if (!at.started) {
        if (Math.hypot(moved.clientX - at.x, moved.clientY - at.y) < THRESHOLD) return;
        at.started = true;
        document.body.style.userSelect = "none";
      }
      moved.preventDefault();
      const target = dropTargetAt(moved.clientX, moved.clientY, at.id, at.source, layoutRef.current);
      setDrag({ id: at.id, source: at.source, x: moved.clientX, y: moved.clientY, target });
    };
    const up = (released: PointerEvent) => {
      const at = press.current;
      if (!at || released.pointerId !== at.pointer) return;
      const target = at.started
        ? dropTargetAt(released.clientX, released.clientY, at.id, at.source, layoutRef.current)
        : null;
      if (at.started) {
        swallowClick.current = true;
        // Past this release's click, which comes straight after it.
        window.setTimeout(() => (swallowClick.current = false), 0);
      }
      at.stop();
      if (target) dropRef.current({ id: at.id, source: at.source, x: released.clientX, y: released.clientY, target });
    };
    const cancel = (ended: Event) => {
      if (ended instanceof KeyboardEvent && ended.key !== "Escape") return;
      if (ended instanceof KeyboardEvent) {
        if (!press.current?.started) return;
        // Esc ends the drag here, not also a tool or the selection behind it.
        ended.preventDefault();
        ended.stopImmediatePropagation();
      }
      press.current?.stop();
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", cancel, true);
      if (press.current?.started) document.body.style.userSelect = press.current.userSelect;
      press.current = null;
      setDrag(null);
    };
    press.current = {
      id,
      source,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      started: false,
      userSelect: document.body.style.userSelect,
      stop,
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", cancel, true);
  };

  /** For a floating panel's header, which moves the panel itself: the rails it can be dropped on to dock. */
  const windowTarget = (id: StudioPanelId) => ({
    over: (x: number, y: number) =>
      setDrag({ id, source: "window", x, y, target: dropTargetAt(x, y, id, "window", layoutRef.current) }),
    drop: (x: number, y: number) => {
      const target = dropTargetAt(x, y, id, "window", layoutRef.current);
      setDrag(null);
      if (!target) return false;
      dropRef.current({ id, source: "window", x, y, target });
      return true;
    },
    cancel: () => setDrag(null),
  });

  /** Whether a click is the end of a drag rather than a press of its own. */
  const isDragClick = () => swallowClick.current;

  return { drag, begin, windowTarget, isDragClick };
}
