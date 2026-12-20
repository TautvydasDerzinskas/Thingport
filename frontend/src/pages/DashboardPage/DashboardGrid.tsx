import React from "react";
import { keyframes } from "@emotion/react";
import GridLayout, {
  cloneLayout,
  useContainerWidth,
  verticalCompactor,
  type Compactor,
  type Layout,
  type LayoutItem,
} from "react-grid-layout";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { alpha } from "@mui/material/styles";
import Box from "@mui/material/Box";
import type { DashboardTemplate, WidgetInstanceId } from "../../api/settings";
import { widgetById } from "./widgets";
import { CARD_BODY_CLASS } from "./DashboardCard";
import DashboardPanel, { DRAG_HANDLE, NO_DRAG, WidgetChipFace, type ChipDragData } from "./DashboardPanel";
import {
  GRID_GAP,
  ROW_HEIGHT,
  breakpointFor,
  detachWidget,
  dragLayout,
  moveTab,
  moveWidgetToPanel,
  nudgeLayout,
  panelMinSize,
  resolveLayout,
  setLayout,
  setTab,
  splitPanel,
} from "./templates";

const fadeIn = keyframes`
  from { opacity: 0; }
  to   { opacity: 1; }
`;

// Empty rows drawn below the panels while editing, so there's somewhere to drag one to.
const SPARE_ROWS = 3;
const GRID_DROP_ID = "grid";
// How long a fit keeps following content that loads after it, and how often it looks.
const FIT_FOLLOW_MS = 4000;
const FIT_FOLLOW_STEP_MS = 300;

// A chip over its own panel sorts among its tabs; over another panel it merges into it; anywhere else on the grid it
// means "give it a panel of its own".
const panelFirst: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const panel = hits.find((hit) => String(hit.id).startsWith("panel:"));
  const from = (args.active.data.current as ChipDragData).panelId;
  if (panel?.id === `panel:${from}`) {
    const tabs = args.droppableContainers.filter(
      (container) =>
        String(container.id).startsWith("widget:") &&
        (container.data.current as ChipDragData | undefined)?.panelId === from,
    );
    return closestCenter({ ...args, droppableContainers: tabs });
  }
  return panel ? [panel] : hits.filter((hit) => !String(hit.id).startsWith("widget:"));
};

type Props = {
  template: DashboardTemplate;
  editing: boolean;
  isSelected: (panelId: string) => boolean;
  onToggleSelected: (panelId: string, range: boolean) => void;
  onChange: (change: (template: DashboardTemplate) => DashboardTemplate) => void;
  onRemove: (panelId: string) => void;
  onOpenSettings: (panelId: string) => void;
  /** A panel to size to its content, once it has rendered; `at` makes asking again for the same panel a new ask. */
  fitRequest: { panelId: string; at: number } | null;
  onRequestFit: (panelId: string) => void;
  renderWidget: (id: WidgetInstanceId) => React.ReactNode;
  keysHintId: string;
};

export default function DashboardGrid({
  template,
  editing,
  isSelected,
  onToggleSelected,
  onChange,
  onRemove,
  onOpenSettings,
  fitRequest,
  onRequestFit,
  renderWidget,
  keysHintId,
}: Props) {
  const { width, containerRef, mounted } = useContainerWidth();
  const breakpoint = breakpointFor(width);
  const cols = breakpoint.cols;
  const [dragging, setDragging] = React.useState<ChipDragData | null>(null);
  const justArranged = React.useRef(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const { setNodeRef: setGridDropRef } = useDroppable({ id: GRID_DROP_ID, disabled: !editing });

  const minSizes = React.useMemo(
    () => new Map(template.panels.map((panel) => [panel.id, panelMinSize(panel)])),
    [template.panels],
  );
  const scaledMin = React.useCallback(
    (panelId: string) => {
      const min = minSizes.get(panelId) ?? { minW: 1, minH: 1 };
      // The minimum width is in the wide grid's columns.
      return { minW: Math.min(cols, Math.max(1, Math.ceil((min.minW * cols) / 12))), minH: min.minH };
    },
    [minSizes, cols],
  );
  const layout = React.useMemo(() => resolveLayout(template, breakpoint.id), [template, breakpoint.id]);
  const gridLayout: Layout = React.useMemo(
    () => layout.map((item) => ({ ...item, ...scaledMin(item.i) })),
    [layout, scaledMin],
  );
  const rows = layout.reduce((max, item) => Math.max(max, item.y + item.h), 0) + (editing ? SPARE_ROWS : 0);

  // The click that ends a move or resize lands on the panel, and shouldn't also select it. It comes straight after
  // the pointer is let go, before the timer clears the flag.
  const markArranged = () => {
    justArranged.current = true;
    window.setTimeout(() => (justArranged.current = false), 0);
  };

  const save = (items: Layout) => {
    markArranged();
    onChange((current) => setLayout(current, breakpoint.id, items));
  };
  // Sizes a panel to its content once the change that asked has rendered, and keeps at it a few seconds: content that
  // loads afterwards, like a feed or a status check, changes the height again. Reads the newest layout through a
  // ref, so a resize it makes doesn't restart it.
  const latest = React.useRef({ layout, cols, scaledMin, onChange, breakpoint: breakpoint.id });
  React.useEffect(() => {
    latest.current = { layout, cols, scaledMin, onChange, breakpoint: breakpoint.id };
  });
  React.useEffect(() => {
    if (!fitRequest) return;
    const fit = () => {
      const { layout: current, cols: columns, scaledMin: minOf, onChange: change, breakpoint: at } = latest.current;
      const element = containerRef.current?.querySelector<HTMLElement>(`[data-panel="${fitRequest.panelId}"]`);
      const item = current.find((cell) => cell.i === fitRequest.panelId);
      if (!element || !item) return;
      const needed = rowsFor(naturalHeight(element));
      if (needed === item.h) return;
      const items = nudgeLayout(current, item.i, 0, needed - item.h, true, columns, minOf(item.i));
      change((saved) => setLayout(saved, at, items));
    };
    const frame = window.requestAnimationFrame(fit);
    const timer = window.setInterval(fit, FIT_FOLLOW_STEP_MS);
    const stop = window.setTimeout(() => window.clearInterval(timer), FIT_FOLLOW_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [fitRequest, containerRef]);

  const onArranged = (items: Layout, from: LayoutItem | null, to: LayoutItem | null) => {
    markArranged();
    if (from && to && (from.x !== to.x || from.y !== to.y || from.w !== to.w || from.h !== to.h)) save(items);
  };

  // The grid asks its compactor where everything goes at each step of a drag, so this is where a panel dragged onto
  // one of its own size swaps places with it (dragLayout). It needs the layout from when the drag began. `moved` is
  // set only by a drag step that changed cells; every other compaction (a resize, new props) goes as usual.
  const dragStart = React.useRef<{ id: string; layout: Layout } | null>(null);
  const compactor = React.useMemo<Compactor>(
    () => ({
      type: "vertical",
      allowOverlap: false,
      compact: (items, columns) => {
        const start = dragStart.current;
        const dragged = start && items.find((item) => item.i === start.id && item.moved);
        return dragged
          ? dragLayout(start.layout, start.id, dragged.x, dragged.y, columns)
          : verticalCompactor.compact(items, columns);
      },
    }),
    [],
  );

  const onDragStart = (event: DragStartEvent) => setDragging(event.active.data.current as ChipDragData);
  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    markArranged();
    const chip = event.active.data.current as ChipDragData;
    const over = event.over?.data.current as (Partial<ChipDragData> & { sortable?: { index: number } }) | undefined;
    if (over?.widgetId && over.panelId === chip.panelId) {
      const to = over.sortable!.index;
      onChange((current) => moveTab(current, chip.widgetId, to));
    } else if (over?.panelId) onChange((current) => moveWidgetToPanel(current, chip.widgetId, over.panelId!));
    else if (event.over?.id === GRID_DROP_ID) onChange((current) => detachWidget(current, chip.widgetId));
  };

  return (
    <Box ref={containerRef} sx={{ position: "relative" }}>
      {mounted && (
        <DndContext
          sensors={sensors}
          collisionDetection={panelFirst}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragging(null)}
        >
          <Box
            ref={setGridDropRef}
            sx={(theme) => ({
              position: "relative",
              minHeight: rows * (ROW_HEIGHT + GRID_GAP) - GRID_GAP,
              // A column's width, so a custom widget can tell its size in cells.
              "--tp-col-width": `${(width - GRID_GAP * (cols - 1)) / cols}px`,
              // The grid's look while editing, in the theme's colours: the placeholder where a panel will land and
              // the corner it resizes from.
              "& .react-grid-item": {
                transition: "transform 200ms ease, width 200ms ease, height 200ms ease",
                "@media (prefers-reduced-motion: reduce)": { transition: "none" },
              },
              "& .react-grid-item.react-draggable-dragging, & .react-grid-item.resizing": {
                transition: "none",
                zIndex: 3,
                boxShadow: theme.shadows[8],
                borderRadius: `${theme.shape.borderRadius}px`,
              },
              "& .react-grid-item.react-grid-placeholder": {
                bgcolor: alpha(theme.palette.primary.main, 0.15),
                border: `2px dashed ${theme.palette.primary.main}`,
                borderRadius: `${theme.shape.borderRadius}px`,
                zIndex: 2,
                transition: "transform 100ms ease, width 100ms ease, height 100ms ease",
              },
              "& .react-resizable-handle": editing
                ? {
                    position: "absolute",
                    right: 2,
                    bottom: 2,
                    width: 18,
                    height: 18,
                    cursor: "se-resize",
                    zIndex: 1,
                    borderRight: `3px solid ${theme.palette.primary.main}`,
                    borderBottom: `3px solid ${theme.palette.primary.main}`,
                    borderBottomRightRadius: `${theme.shape.borderRadius}px`,
                    opacity: 0.7,
                    transition: "opacity 150ms ease",
                    "&:hover": { opacity: 1 },
                  }
                : { display: "none" },
            })}
          >
            {editing && <GridCells cols={cols} rows={rows} />}
            <GridLayout
              width={width}
              layout={gridLayout}
              gridConfig={{ cols, rowHeight: ROW_HEIGHT, margin: [GRID_GAP, GRID_GAP], containerPadding: [0, 0] }}
              dragConfig={{ enabled: editing, handle: `.${DRAG_HANDLE}`, cancel: `.${NO_DRAG}` }}
              resizeConfig={{ enabled: editing, handles: ["se"] }}
              compactor={compactor}
              onDragStart={(items, item) => {
                if (item) dragStart.current = { id: item.i, layout: cloneLayout(items) };
              }}
              onDragStop={(items, from, to) => {
                dragStart.current = null;
                onArranged(items, from, to);
              }}
              onResizeStop={onArranged}
            >
              {template.panels.map((panel) => (
                <div key={panel.id} data-panel={panel.id}>
                  <DashboardPanel
                    panel={panel}
                    renderWidget={renderWidget}
                    onTabChange={(tab) => onChange((current) => setTab(current, panel.id, tab))}
                    onMoveTab={(widgetId, to) => onChange((current) => moveTab(current, widgetId, to))}
                    editing={editing}
                    selected={isSelected(panel.id)}
                    onToggleSelected={(range) => onToggleSelected(panel.id, range)}
                    onNudge={({ dx, dy, resize }) =>
                      save(nudgeLayout(layout, panel.id, dx, dy, resize, cols, scaledMin(panel.id)))
                    }
                    onSplit={() => onChange((current) => splitPanel(current, panel.id))}
                    onRemove={() => onRemove(panel.id)}
                    onFit={() => onRequestFit(panel.id)}
                    onOpenSettings={
                      panel.widgets.some((id) => widgetById(id)?.settings?.length)
                        ? () => onOpenSettings(panel.id)
                        : undefined
                    }
                    justArranged={() => justArranged.current}
                    dragging={dragging}
                    keysHintId={keysHintId}
                  />
                </div>
              ))}
            </GridLayout>
          </Box>
          <DragOverlay dropAnimation={null}>
            {dragging && <WidgetChipFace widgetId={dragging.widgetId} lifted />}
          </DragOverlay>
        </DndContext>
      )}
    </Box>
  );
}

/** The grid's cells, faintly outlined behind the panels while editing. */
function GridCells({ cols, rows }: { cols: number; rows: number }) {
  return (
    <Box
      aria-hidden
      sx={(theme) => ({
        position: "absolute",
        inset: 0,
        display: "grid",
        gridTemplateColumns: `repeat(${cols}, 1fr)`,
        gridAutoRows: ROW_HEIGHT,
        gap: `${GRID_GAP}px`,
        pointerEvents: "none",
        animation: `${fadeIn} 200ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        "& > div": {
          border: `1px dashed ${alpha(theme.palette.text.primary, theme.palette.mode === "dark" ? 0.14 : 0.16)}`,
          borderRadius: `${theme.shape.borderRadius}px`,
        },
      })}
    >
      {Array.from({ length: cols * rows }, (_, index) => (
        <div key={index} />
      ))}
    </Box>
  );
}

/** The fewest rows that hold `px` pixels: a panel of h rows is h rows plus the gaps between them. */
function rowsFor(px: number): number {
  return Math.max(1, Math.ceil((px + GRID_GAP) / (ROW_HEIGHT + GRID_GAP)));
}

/**
 * How tall a panel would be with nothing scrolled or stretched. A list card stacks from its top, so it's the card down
 * to the end of its last block, plus whatever its body has scrolled out of sight; anything around the card, like a
 * tab strip, adds on. Another card is measured by what it would scroll.
 */
function naturalHeight(panel: HTMLElement): number {
  const body = panel.querySelector<HTMLElement>(`.${CARD_BODY_CLASS}`);
  const card = body?.parentElement;
  if (body && card) {
    const style = getComputedStyle(card);
    const top = card.getBoundingClientRect().top;
    const end = Array.from(card.children).reduce((max, child) => {
      const box = child.getBoundingClientRect();
      return box.height ? Math.max(max, box.bottom + parseFloat(getComputedStyle(child).marginBottom)) : max;
    }, top);
    const content =
      end -
      top +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderBottomWidth) +
      body.scrollHeight -
      body.clientHeight;
    return panel.clientHeight - card.offsetHeight + content;
  }
  const cards = panel.querySelectorAll<HTMLElement>(".MuiPaper-root");
  const inner = cards[cards.length - 1];
  return inner ? panel.clientHeight - inner.clientHeight + inner.scrollHeight : panel.clientHeight;
}
