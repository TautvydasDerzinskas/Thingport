import { Fragment, useEffect, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import { alpha, keyframes } from "@mui/material/styles";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import ClickAwayListener from "@mui/material/ClickAwayListener";
import Paper from "@mui/material/Paper";
import Portal from "@mui/material/Portal";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import ResizeHandle from "../../components/ResizeHandle";
import { PANEL_ICONS, panelColor } from "./panelIcons";
import { shares, STUDIO_PANELS, type RailSide, type StudioPanelId } from "./panelLayout";
import type { PanelDrag } from "./usePanelDrag";

// The pieces Studio's panels are placed with in edit mode: the rails their icons sit on, the docked sides beside the
// rails, a panel opened over the view from its rail, and what a drag shows while a panel is being moved.

const reduceMotion = "@media (prefers-reduced-motion: reduce)";
const ICON = 28;
const GAP = 6;
const RAIL = 36;
/** How wide a left or right rail is, in px, for the page to fit the docked sides beside it. */
export const RAIL_WIDTH = RAIL;

export type RailItem = { id: StudioPanelId; label: string; open: boolean; badge?: boolean };

type RailProps = {
  side: RailSide;
  items: RailItem[];
  /** A panel is being dragged: the rail shows it takes one, and where it'd land when it's the one under the pointer. */
  drag: PanelDrag | null;
  onToggle: (id: StudioPanelId) => void;
  onPress: (id: StudioPanelId, event: React.PointerEvent<HTMLElement>) => void;
};

/** A strip of panel icons down one side of the view or along its bottom; a toolbar for the keyboard. */
export function PanelRail({ side, items, drag, onToggle, onPress }: RailProps) {
  const { t } = useTranslation("app");
  const across = side === "bottom";
  // The one icon the Tab key lands on; the arrow keys move between them.
  const [focus, setFocus] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // An icon picked up off this rail leaves it while it's dragged, so where it'd land reads true.
  const shown = drag?.source === "icon" ? items.filter((item) => item.id !== drag.id) : items;
  const slot = drag?.target?.kind === "rail" && drag.target.side === side ? drag.target.index : null;
  const current = Math.min(focus, Math.max(0, shown.length - 1));
  const move = (to: number) => {
    const next = (to + shown.length) % shown.length;
    setFocus(next);
    buttons.current[next]?.focus();
  };
  return (
    <Box
      data-dock-rail={side}
      role="toolbar"
      aria-label={t(`studio.panels.rails.${side}`)}
      aria-orientation={across ? "horizontal" : "vertical"}
      onKeyDown={(event) => {
        // Enter presses an icon, and isn't also the view's, which finishes a shape being sketched.
        if (event.key === "Enter") return event.stopPropagation();
        const back = across ? "ArrowLeft" : "ArrowUp";
        const forth = across ? "ArrowRight" : "ArrowDown";
        if (event.key === back) move(current - 1);
        else if (event.key === forth) move(current + 1);
        else if (event.key === "Home") move(0);
        else if (event.key === "End") move(shown.length - 1);
        else return;
        event.preventDefault();
      }}
      sx={(theme) => ({
        position: "relative",
        flexShrink: 0,
        display: "flex",
        flexDirection: across ? "row" : "column",
        alignItems: "center",
        gap: `${GAP}px`,
        ...(across
          ? { height: RAIL, px: 1, borderTop: 1 }
          : { width: RAIL, pt: 1, [side === "left" ? "borderRight" : "borderLeft"]: 1 }),
        borderColor: "divider",
        bgcolor: "background.paper",
        transition: "background-color 150ms, box-shadow 150ms",
        [reduceMotion]: { transition: "none" },
        ...(drag && {
          bgcolor: alpha(theme.palette.primary.main, slot === null ? 0.05 : 0.12),
          boxShadow: `inset 0 0 0 ${slot === null ? 1 : 2}px ${alpha(theme.palette.primary.main, slot === null ? 0.4 : 0.9)}`,
        }),
      })}
    >
      {shown.map((item, index) => (
        <RailIcon
          key={item.id}
          buttonRef={(element) => {
            buttons.current[index] = element;
          }}
          side={side}
          item={item}
          tabbable={index === current}
          onFocus={() => setFocus(index)}
          onToggle={() => onToggle(item.id)}
          onPress={(event) => onPress(item.id, event)}
        />
      ))}
      {slot !== null && <Slot side={side} index={slot} />}
      {drag && !shown.length && slot === null && (
        <Typography
          variant="caption"
          aria-hidden
          sx={{
            color: "primary.main",
            fontWeight: 700,
            whiteSpace: "nowrap",
            pointerEvents: "none",
            ...(across ? { m: "auto" } : { writingMode: "vertical-rl", mt: 1 }),
          }}
        >
          {t("studio.panels.dropHere")}
        </Typography>
      )}
    </Box>
  );
}

/** Where a dragged icon would land: a line in the gap before the icon at `index`. */
function Slot({ side, index }: { side: RailSide; index: number }) {
  const at = 8 + index * (ICON + GAP) - GAP / 2 - 1;
  return (
    <Box
      aria-hidden
      sx={(theme) => ({
        position: "absolute",
        borderRadius: 1,
        bgcolor: "primary.main",
        boxShadow: `0 0 0 3px ${alpha(theme.palette.primary.main, 0.25)}`,
        pointerEvents: "none",
        ...(side === "bottom" ? { left: at, top: 6, bottom: 6, width: 2 } : { top: at, left: 6, right: 6, height: 2 }),
      })}
    />
  );
}

type RailIconProps = {
  buttonRef: React.Ref<HTMLButtonElement>;
  side: RailSide;
  item: RailItem;
  tabbable: boolean;
  onFocus: () => void;
  onToggle: () => void;
  onPress: (event: React.PointerEvent<HTMLElement>) => void;
};

function RailIcon({ buttonRef, side, item, tabbable, onFocus, onToggle, onPress }: RailIconProps) {
  const { t } = useTranslation("app");
  const Icon = PANEL_ICONS[item.id];
  // The bar on the rail's outer edge marks an open panel.
  const bar = {
    left: { left: -4, top: 4, bottom: 4, width: 2.5 },
    right: { right: -4, top: 4, bottom: 4, width: 2.5 },
    bottom: { bottom: -4, left: 4, right: 4, height: 2.5 },
  }[side];
  const label = item.open
    ? t("studio.panels.hide", { panel: item.label })
    : t("studio.panels.show", { panel: item.label });
  return (
    <Tooltip title={item.label} placement={side === "left" ? "right" : side === "right" ? "left" : "top"}>
      <ButtonBase
        ref={buttonRef}
        data-dock-icon={item.id}
        aria-label={label}
        aria-pressed={item.open}
        tabIndex={tabbable ? 0 : -1}
        onFocus={onFocus}
        onClick={onToggle}
        onPointerDown={onPress}
        sx={(theme) => {
          const color = panelColor(theme, item.id);
          return {
            position: "relative",
            width: ICON,
            height: ICON,
            flexShrink: 0,
            borderRadius: 1.5,
            color,
            touchAction: "none",
            transition: "background-color 150ms",
            [reduceMotion]: { transition: "none" },
            bgcolor: item.open ? alpha(color, 0.14) : "transparent",
            "&:hover": { bgcolor: item.open ? alpha(color, 0.2) : "action.hover" },
            "&:focus-visible": { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 1 },
            "&::before": item.open
              ? { content: '""', position: "absolute", borderRadius: 2, bgcolor: color, ...bar }
              : undefined,
          };
        }}
      >
        <Icon sx={{ fontSize: 19 }} />
        {item.badge && (
          <Box
            component="span"
            aria-hidden
            sx={{
              position: "absolute",
              top: 3,
              right: 3,
              width: 7,
              height: 7,
              borderRadius: "50%",
              bgcolor: "primary.main",
              border: 1.5,
              borderColor: "background.paper",
            }}
          />
        )}
      </ButtonBase>
    </Tooltip>
  );
}

type ColumnProps = {
  side: RailSide;
  /** Its width beside a side rail, or its height above the bottom one, and the most it may be. */
  size: number;
  min: number;
  max: number;
  defaultSize: number;
  onSize: (size: number) => void;
  panels: { id: StudioPanelId; label: string; weight: number; node: React.ReactNode }[];
  onWeights: (pair: [StudioPanelId, StudioPanelId], weights: [number, number]) => void;
};

const slide: Record<RailSide, ReturnType<typeof keyframes>> = {
  left: keyframes`from { opacity: 0; transform: translateX(-12px); }`,
  right: keyframes`from { opacity: 0; transform: translateX(12px); }`,
  bottom: keyframes`from { opacity: 0; transform: translateY(12px); }`,
};

/** The panels docked beside a rail, one after another, sharing its room by the dividers between them; resized from the
 *  edge facing the view. */
export function DockColumn({ side, size, min, max, defaultSize, onSize, panels, onWeights }: ColumnProps) {
  const { t } = useTranslation("app");
  const across = side === "bottom";
  const label = panels.map((panel) => panel.label).join(", ");
  const parts = shares(panels.map((panel) => panel.weight));
  return (
    <Box
      data-dock-column={side}
      // Enter on its handle, a divider or in a panel is its own: the view's, behind it, finishes a shape being sketched.
      onKeyDown={(event) => event.key === "Enter" && event.stopPropagation()}
      sx={{
        position: "relative",
        zIndex: 1,
        flexShrink: 0,
        display: "flex",
        flexDirection: across ? "row" : "column",
        minWidth: 0,
        minHeight: 0,
        bgcolor: "background.paper",
        ...(across
          ? { height: size, borderTop: 1 }
          : { width: size, [side === "left" ? "borderRight" : "borderLeft"]: 1 }),
        // After the border, whose shorthand would set its colour back to the text's.
        borderColor: "divider",
        animation: `${slide[side]} 200ms ease-out`,
        [reduceMotion]: { animation: "none" },
      }}
    >
      <ResizeHandle
        edge={side === "left" ? "right" : side === "right" ? "left" : "top"}
        width={size}
        min={min}
        max={max}
        defaultWidth={defaultSize}
        onChange={onSize}
        label={t(across ? "studio.panels.resizeHeight" : "studio.panels.resize", { panel: label })}
        hint={t(across ? "studio.panels.resizeHeightHint" : "studio.panels.resizeHint")}
      />
      {/* A divider and the panels either side of it are siblings in the page, which is how it measures them. */}
      {panels.map((panel, index) => (
        <Fragment key={panel.id}>
          {index > 0 && (
            <PanelSplit
              across={across}
              label={t("studio.panels.split", { above: panels[index - 1].label, below: panel.label })}
              weights={[panels[index - 1].weight, panel.weight]}
              onWeights={(weights) => onWeights([panels[index - 1].id, panel.id], weights)}
            />
          )}
          <Box
            data-dock-panel={panel.id}
            sx={{
              flex: `${parts[index]} 1 0`,
              minWidth: 0,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {panel.node}
          </Box>
        </Fragment>
      ))}
    </Box>
  );
}

/** The least a docked panel can be squeezed to by a divider, in px. */
const LEAST = 72;
const SPLIT_STEP = 16;

/** The divider between two docked panels: dragged, or moved with the arrow keys, it gives one the other's room. */
function PanelSplit({
  across,
  label,
  weights,
  onWeights,
}: {
  across: boolean;
  label: string;
  weights: [number, number];
  onWeights: (weights: [number, number]) => void;
}) {
  const self = useRef<HTMLDivElement>(null);
  const drag = useRef<{ at: number; first: number; total: number } | null>(null);
  const measure = () => {
    const before = self.current?.previousElementSibling as HTMLElement | null;
    const after = self.current?.nextElementSibling as HTMLElement | null;
    const length = (element: HTMLElement | null) =>
      element ? (across ? element.offsetWidth : element.offsetHeight) : 0;
    return { first: length(before), total: length(before) + length(after) };
  };
  const shareOut = (first: number, total: number) => {
    if (total <= 2 * LEAST) return;
    const kept = Math.min(total - LEAST, Math.max(LEAST, first));
    const sum = weights[0] + weights[1];
    onWeights([(sum * kept) / total, (sum * (total - kept)) / total]);
  };
  return (
    <Box
      ref={self}
      // A splitter is a separator that takes focus and moves, which an hr can't be.
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="separator"
      aria-orientation={across ? "vertical" : "horizontal"}
      aria-label={label}
      // Where it stands: the first panel's part of the room the two share, in percent.
      aria-valuenow={Math.round(shares(weights)[0] * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { at: across ? event.clientX : event.clientY, ...measure() };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from) return;
        shareOut(from.first + (across ? event.clientX : event.clientY) - from.at, from.total);
      }}
      onPointerUp={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onKeyDown={(event) => {
        const back = across ? "ArrowLeft" : "ArrowUp";
        const forth = across ? "ArrowRight" : "ArrowDown";
        if (event.key !== back && event.key !== forth) return;
        event.preventDefault();
        const { first, total } = measure();
        shareOut(first + (event.key === forth ? SPLIT_STEP : -SPLIT_STEP), total);
      }}
      sx={(theme) => ({
        flex: "0 0 7px",
        position: "relative",
        cursor: across ? "col-resize" : "row-resize",
        touchAction: "none",
        outline: "none",
        [across ? "borderLeft" : "borderTop"]: 1,
        borderColor: "divider",
        "&::after": {
          content: '""',
          position: "absolute",
          left: "50%",
          top: "50%",
          transform: "translate(-50%, -50%)",
          width: across ? 3 : 22,
          height: across ? 22 : 3,
          borderRadius: 2,
          bgcolor: "divider",
          transition: "background-color 150ms",
          [reduceMotion]: { transition: "none" },
        },
        "&:hover::after, &:focus-visible::after": { bgcolor: "primary.main" },
        "&:focus-visible": { boxShadow: `inset 0 0 0 2px ${alpha(theme.palette.primary.main, 0.5)}` },
      })}
    />
  );
}

/** A panel opened over the view from its rail: it slides in at the view's edge and goes when a click lands elsewhere. */
export function PeekFlyout({
  id,
  side,
  size,
  onAway,
  children,
}: {
  /** The panel it shows, whose rail icon takes the focus back when Escape closes it. */
  id: StudioPanelId;
  side: RailSide;
  size: number;
  onAway: () => void;
  children: React.ReactNode;
}) {
  const across = side === "bottom";
  // A press that starts in it isn't a click elsewhere, wherever it's let go: a select in it opens its list under the
  // pointer, so the click lands outside, on the list's backdrop. Each press starts outside until it reaches it. A click
  // from the keyboard (detail 0) has no press behind it, so an earlier one in it doesn't count.
  const pressedIn = useRef(false);
  useEffect(() => {
    const reset = () => (pressedIn.current = false);
    document.addEventListener("pointerdown", reset, true);
    return () => document.removeEventListener("pointerdown", reset, true);
  }, []);
  return (
    <ClickAwayListener onClickAway={(event) => (event.detail === 0 || !pressedIn.current) && onAway()}>
      <Paper
        elevation={8}
        // Through portals too, so a press in its select's list counts as in it.
        onPointerDownCapture={() => (pressedIn.current = true)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onAway();
          // The focused control goes with it: the icon that opened it has the focus back, so the keyboard isn't lost.
          document.querySelector<HTMLElement>(`[data-dock-icon="${id}"]`)?.focus();
        }}
        sx={{
          position: "absolute",
          // Above every floating window: each is 2 plus its place in the order they were raised, one per panel at most.
          zIndex: 3 + STUDIO_PANELS.length,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          borderRadius: 0,
          // Never past the view it opens over, which clips what goes beyond it.
          ...(across
            ? { left: 0, right: 0, bottom: 0, height: size, maxHeight: "100%" }
            : { top: 0, bottom: 0, [side]: 0, width: size, maxWidth: "100%" }),
          animation: `${slide[side]} 180ms ease-out`,
          [reduceMotion]: { animation: "none" },
        }}
      >
        {children}
      </Paper>
    </ClickAwayListener>
  );
}

/** What follows the pointer while a panel is dragged: its icon and name. */
export function DragGhost({ drag, label }: { drag: PanelDrag; label: string }) {
  if (drag.source === "window") return null;
  const Icon = PANEL_ICONS[drag.id];
  return (
    <Portal>
      <Paper
        elevation={8}
        aria-hidden
        sx={(theme) => ({
          position: "fixed",
          left: drag.x + 12,
          top: drag.y + 10,
          zIndex: theme.zIndex.tooltip,
          pointerEvents: "none",
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          pl: 0.75,
          pr: 1.25,
          py: 0.5,
          border: 1,
          borderColor: panelColor(theme, drag.id),
          borderRadius: 1.5,
        })}
      >
        <Icon sx={(theme) => ({ fontSize: 18, color: panelColor(theme, drag.id) })} />
        <Typography variant="body2" sx={{ fontWeight: 650 }}>
          {label}
        </Typography>
      </Paper>
    </Portal>
  );
}

/** Over the view while a dragged panel would float there. */
export function FloatHint() {
  const { t } = useTranslation("app");
  return (
    <Box
      aria-hidden
      sx={(theme) => ({
        position: "absolute",
        inset: 8,
        zIndex: 5,
        pointerEvents: "none",
        border: 2,
        borderStyle: "dashed",
        borderColor: alpha(theme.palette.primary.main, 0.7),
        borderRadius: 2,
        bgcolor: alpha(theme.palette.primary.main, 0.05),
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        pt: 2,
      })}
    >
      <Typography
        variant="caption"
        sx={{ fontWeight: 700, color: "primary.main", bgcolor: "background.paper", px: 1, py: 0.25, borderRadius: 1 }}
      >
        {t("studio.panels.dropFloat")}
      </Typography>
    </Box>
  );
}
