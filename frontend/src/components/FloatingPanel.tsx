import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import { alpha, keyframes } from "@mui/material/styles";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";

// A panel floating over part of a page, such as Studio's view, that leaves the rest of it usable as a dialog wouldn't:
// moved by its header, sized from its corner, kept inside the box it floats in and put back where it was left.

/** Where it sits, measured from its box's top-right corner so it keeps to that edge as the box widens, and its size;
 *  a null height fits what it shows. In px. */
export type FloatingRect = { right: number; top: number; width: number; height: number | null };

const MIN = { width: 220, height: 120 };
/** The gap it keeps from its box's edges. */
const MARGIN = 8;
/** The arrow keys' step, and Shift's bigger one, in px. */
const STEP = 16;
const BIG_STEP = 64;

const appear = keyframes`from { opacity: 0; transform: translateY(-6px); }`;
const fade = keyframes`from { opacity: 1; } to { opacity: 0; }`;

/** Where in its header a point it's put at lands: on the grip, a little in from its left edge, half way down. */
const GRIP_AT = { x: 24, y: 18 };

/** The rect kept inside a box this big: none of it outside, and no smaller than the least it can be unless the box
 *  itself is smaller than that. */
export function clampRect(rect: FloatingRect, box: { width: number; height: number }): FloatingRect {
  const room = { width: Math.max(0, box.width - 2 * MARGIN), height: Math.max(0, box.height - 2 * MARGIN) };
  const width = clamp(Math.max(rect.width, MIN.width), 0, room.width);
  const height = rect.height === null ? null : clamp(Math.max(rect.height, MIN.height), 0, room.height);
  return {
    width,
    height,
    right: clamp(rect.right, MARGIN, Math.max(MARGIN, box.width - width - MARGIN)),
    top: clamp(rect.top, MARGIN, Math.max(MARGIN, box.height - (height ?? Math.min(MIN.height, room.height)) - MARGIN)),
  };
}

/**
 * The rect sized from its bottom-right corner by this much, its top-left corner staying put: as wide as the room to its
 * right allows and as tall as the room below. A null height change leaves a height that fits its content alone;
 * `shownHeight` is how tall it is meanwhile.
 */
export function resizedRect(
  rect: FloatingRect,
  by: { width: number; height: number | null },
  shownHeight: number,
  box: { width: number; height: number } | null,
): FloatingRect {
  const most = { width: rect.width + rect.right - MARGIN, height: box ? box.height - rect.top - MARGIN : Infinity };
  const width = clamp(rect.width + by.width, Math.min(MIN.width, most.width), most.width);
  const height =
    by.height === null ? rect.height : clamp(shownHeight + by.height, Math.min(MIN.height, most.height), most.height);
  return { ...rect, width, height, right: rect.right - (width - rect.width) };
}

/** Where a move puts it: the place kept inside its box, the size still the one asked for, so one squeezed by a narrow
 *  box grows back as the box does. */
export function movedRect(
  asked: FloatingRect,
  to: FloatingRect,
  box: { width: number; height: number } | null,
): FloatingRect {
  const at = box ? clampRect(to, box) : to;
  return { ...asked, right: at.right, top: at.top };
}

/** Where it goes to sit with its grip under a point in the page, over `area`, its box's place in the page. */
export function placedRect(
  rect: FloatingRect,
  at: { x: number; y: number },
  area: { right: number; top: number },
): FloatingRect {
  return {
    ...rect,
    right: Math.round(area.right - (at.x - GRIP_AT.x) - rect.width),
    top: Math.round(at.y - area.top - GRIP_AT.y),
  };
}

/** Where an arrow key moves it, or null for a key that doesn't. */
export function keyedMove(key: string, shift: boolean, rect: FloatingRect): FloatingRect | null {
  const step = shift ? BIG_STEP : STEP;
  if (key === "ArrowLeft") return { ...rect, right: rect.right + step };
  if (key === "ArrowRight") return { ...rect, right: rect.right - step };
  if (key === "ArrowUp") return { ...rect, top: rect.top - step };
  if (key === "ArrowDown") return { ...rect, top: rect.top + step };
  return null;
}

function clamp(value: number, min: number, max: number) {
  return Math.round(Math.min(max, Math.max(min, value)));
}

function storedRect(key: string, fallback: FloatingRect): FloatingRect {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (value && typeof value === "object") {
      const { right, top, width, height } = value as Record<string, unknown>;
      if ([right, top, width].every((each) => typeof each === "number" && Number.isFinite(each)))
        return {
          right: right as number,
          top: top as number,
          width: width as number,
          height: typeof height === "number" && Number.isFinite(height) ? height : null,
        };
    }
  } catch {
    // Storage that can't be read leaves it where it starts.
  }
  return fallback;
}

type Props = {
  title: string;
  /** Before the title. */
  icon?: React.ReactNode;
  /** Beside the title, such as a HelpTip. */
  titleExtra?: React.ReactNode;
  /** Buttons in the header, before Close. */
  actions?: React.ReactNode;
  onClose: () => void;
  /** Where this browser keeps where it was left. */
  storageKey: string;
  /** Where it starts, and where a double-click on its corner puts its size back. */
  defaultRect: FloatingRect;
  /** Told where the pointer is as the header drags it, in page coordinates, and asked as it's let go whether that's
   *  somewhere that takes it, such as a rail it docks on: it then goes back where it was before the drag. A drag that
   *  stops any other way is cancelled. */
  dropTarget?: { over: (x: number, y: number) => void; drop: (x: number, y: number) => boolean; cancel: () => void };
  /** The grip's hint, for one that's dragged somewhere else as well as moved. */
  moveHint?: string;
  /** Above others floating beside it with a lower one. */
  layer?: number;
  /** Told when it's pressed anywhere, or the focus goes into it, as to come above the others. */
  onRaise?: () => void;
  /** Put with its grip under this point in the page, once for each new one, as where it's dropped onto its box. It's
   *  measured once the change it came with is on screen, so a panel beside its box that went with it has gone. */
  placeAt?: { x: number; y: number };
  /** Its header flashes once in this colour each time a new one is given, to show where it is. */
  flash?: { count: number; color: string };
  children: React.ReactNode;
};

/**
 * Floats over its parent, which has to be positioned: the box it's moved and sized within. It traps nothing, so the
 * page behind takes the mouse and keys as before.
 */
export default function FloatingPanel({
  title,
  icon,
  titleExtra,
  actions,
  onClose,
  storageKey,
  defaultRect,
  dropTarget,
  moveHint,
  layer = 0,
  onRaise,
  placeAt,
  flash,
  children,
}: Props) {
  const { t } = useTranslation("app");
  const self = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useState(() => storedRect(storageKey, defaultRect));
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  // A drag or resize under way: where it started, and the page's own user-select to put back after it.
  const drag = useRef<{
    kind: "move" | "resize";
    /** The pointer it follows: another finger's events, which capture doesn't keep away, aren't its. */
    pointer: number;
    x: number;
    y: number;
    rect: FloatingRect;
    asked: FloatingRect;
    height: number;
    userSelect: string;
  } | null>(null);
  // Where the drag has taken it so far, for its end to keep.
  const dragged = useRef<FloatingRect | null>(null);

  useEffect(() => {
    const parent = self.current?.parentElement;
    if (!parent) return;
    const measure = () => setBox({ width: parent.clientWidth, height: parent.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  useEffect(
    () => () => {
      // Gone mid-drag: a removed element gets no lostpointercapture.
      if (drag.current) document.body.style.userSelect = drag.current.userSelect;
    },
    [],
  );

  // Kept as asked, so one squeezed by a narrow window comes back as the window grows again.
  const fit = (next: FloatingRect) => (box ? clampRect(next, box) : next);
  const rect = fit(asked);
  // As given: a move keeps the size asked for, a resize the size it's given.
  const keep = (next: FloatingRect) => {
    setAsked(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Not kept for the next visit, but it still moves.
    }
  };

  const start = (kind: "move" | "resize", event: React.PointerEvent<HTMLElement>) => {
    // One drag at a time: a second finger mid-drag would take the page's user-select it set as the one to put back.
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      kind,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      rect,
      asked,
      height: self.current?.offsetHeight ?? MIN.height,
      userSelect: document.body.style.userSelect,
    };
    // Dragging across the page shouldn't select its text.
    document.body.style.userSelect = "none";
  };
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const from = drag.current;
    if (from?.pointer !== event.pointerId) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (from.kind === "move") dropTarget?.over(event.clientX, event.clientY);
    dragged.current =
      from.kind === "move"
        ? movedRect(from.asked, { ...from.rect, right: from.rect.right - dx, top: from.rect.top + dy }, box)
        : fit(resizedRect(from.rect, { width: dx, height: dy }, from.height, box));
    setAsked(dragged.current);
  };
  const end = (event: React.PointerEvent<HTMLElement>) => {
    const from = drag.current;
    if (from?.pointer !== event.pointerId) return;
    document.body.style.userSelect = from.userSelect;
    drag.current = null;
    // Taken elsewhere, it's back where it was when it floats again.
    let taken = false;
    if (from.kind === "move" && dropTarget) {
      if (event.type === "pointerup") taken = dropTarget.drop(event.clientX, event.clientY);
      else dropTarget.cancel();
    }
    // A field still being typed in goes with it, and the drag kept the focus there: Firefox sends no blur for a field
    // taken away, so it's left now, while it's still here, which keeps what was typed.
    const focused = document.activeElement;
    if (taken && focused instanceof HTMLElement && self.current?.contains(focused)) focused.blur();
    if (taken) setAsked(from.asked);
    else if (dragged.current) keep(dragged.current);
    dragged.current = null;
  };
  useLayoutEffect(() => {
    const area = placeAt && self.current?.parentElement?.getBoundingClientRect();
    if (placeAt && area) keep(placedRect(asked, placeAt, area));
    // Only a new place moves it; the size it has then is the one it keeps.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [placeAt]);
  // Its first size again, fitting what it holds where that had no height of its own.
  const toDefaultSize = () => keep({ ...rect, width: defaultRect.width, height: defaultRect.height });
  const dragHandlers = { onPointerMove: follow, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end };

  const moveLabel = t("floatingPanel.move", { panel: title });
  const resizeLabel = t("floatingPanel.resize", { panel: title });
  return (
    <Paper
      ref={self}
      elevation={6}
      component="section"
      aria-label={title}
      // Enter in it is its own, as on Close: a window listener behind it, such as a view finishing a sketch, stays out.
      onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => event.key === "Enter" && event.stopPropagation()}
      onPointerDownCapture={onRaise}
      // Reached by the keyboard too, it comes up over the windows covering what has the focus.
      onFocusCapture={onRaise}
      sx={{
        position: "absolute",
        zIndex: 2 + layer,
        right: rect.right,
        top: rect.top,
        width: rect.width,
        height: rect.height ?? "auto",
        maxHeight: box ? box.height - rect.top - MARGIN : undefined,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        animation: `${appear} 180ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        spacing={0.25}
        onPointerDown={(event) => {
          // A menu opened from the header is elsewhere in the page, though its events come through here.
          if (!event.currentTarget.contains(event.target as Node)) return;
          // What takes a click or the focus in the header keeps it; the grip, there for the keyboard, drags too.
          if ((event.target as HTMLElement).closest(":is(button, a, input, [tabindex]):not([data-grip])")) return;
          start("move", event);
        }}
        {...dragHandlers}
        sx={{
          position: "relative",
          pl: 0.25,
          pr: 0.5,
          minHeight: 38,
          borderBottom: 1,
          borderColor: "divider",
          cursor: "grab",
          touchAction: "none",
          "&:active": { cursor: "grabbing" },
        }}
      >
        {flash && (
          <Box
            key={flash.count}
            aria-hidden
            sx={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
              bgcolor: alpha(flash.color, 0.24),
              opacity: 0,
              animation: `${fade} 700ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          />
        )}
        <Tooltip title={moveHint ?? t("floatingPanel.moveHint")}>
          <IconButton
            data-grip
            size="small"
            aria-label={moveLabel}
            onKeyDown={(event) => {
              const next = keyedMove(event.key, event.shiftKey, rect);
              if (!next) return;
              event.preventDefault();
              keep(movedRect(asked, next, box));
            }}
            sx={{ p: 0.25, cursor: "inherit", color: "text.disabled" }}
          >
            <DragIndicatorIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Stack direction="row" alignItems="center" spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
          {icon}
          <Typography
            variant="caption"
            component="h2"
            noWrap
            sx={{ fontWeight: 700, color: "text.secondary", textTransform: "uppercase" }}
          >
            {title}
          </Typography>
          {titleExtra}
        </Stack>
        {actions}
        <Tooltip title={t("close", { ns: "common" })}>
          <IconButton size="small" aria-label={t("close", { ns: "common" })} onClick={onClose} sx={{ p: 0.25 }}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}>{children}</Box>
      <Tooltip title={t("floatingPanel.resizeHint")} placement="left">
        <Box
          component="button"
          type="button"
          aria-label={resizeLabel}
          onPointerDown={(event: React.PointerEvent<HTMLElement>) => start("resize", event)}
          {...dragHandlers}
          onDoubleClick={toDefaultSize}
          onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
            if (event.key === "Enter" || event.key === " ") {
              // Its own: not also the view's Enter, which finishes a sketch being drawn.
              event.preventDefault();
              event.stopPropagation();
              return toDefaultSize();
            }
            const step = event.shiftKey ? BIG_STEP : STEP;
            const wider = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
            const taller = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
            if (!wider && !taller) return;
            event.preventDefault();
            // As from the mouse.
            const height = rect.height ?? self.current?.offsetHeight ?? MIN.height;
            keep(fit(resizedRect(rect, { width: wider, height: taller || null }, height, box)));
          }}
          sx={{
            position: "absolute",
            right: 0,
            bottom: 0,
            width: 16,
            height: 16,
            p: 0,
            border: 0,
            bgcolor: "transparent",
            cursor: "nwse-resize",
            touchAction: "none",
            outline: "none",
            "&::after": {
              content: '""',
              position: "absolute",
              right: 4,
              bottom: 4,
              width: 7,
              height: 7,
              borderRight: 2,
              borderBottom: 2,
              borderColor: "text.disabled",
              opacity: 0.7,
              transition: "border-color 150ms, opacity 150ms",
              "@media (prefers-reduced-motion: reduce)": { transition: "none" },
            },
            "&:hover::after, &:focus-visible::after": { borderColor: "primary.main", opacity: 1 },
            "&:focus-visible": { outline: 2, outlineStyle: "solid", outlineColor: "primary.main", outlineOffset: -2 },
          }}
        />
      </Tooltip>
    </Paper>
  );
}
