import { createContext, useContext, useEffect, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import { alpha, keyframes, useTheme } from "@mui/material/styles";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import SvgIcon, { type SvgIconProps } from "@mui/material/SvgIcon";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import FlipToFrontOutlinedIcon from "@mui/icons-material/FlipToFrontOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PictureInPictureOutlinedIcon from "@mui/icons-material/PictureInPictureOutlined";
import PushPinIcon from "@mui/icons-material/PushPin";
import PushPinOutlinedIcon from "@mui/icons-material/PushPinOutlined";
import RestartAltOutlinedIcon from "@mui/icons-material/RestartAltOutlined";
import FloatingPanel, { type FloatingRect } from "../../components/FloatingPanel";
import { PANEL_ICONS, panelColor } from "./panelIcons";
import { RAIL_SIDES, type PanelMode, type RailSide, type StudioPanelId } from "./panelLayout";

// One of Studio's side panels: its icon and name, the buttons it brings, and the ones that place it. The page says where
// it is through DockFrameContext, so a panel's own component draws the same header however it's been placed, and turns
// into a floating window when it floats.

const fade = keyframes`from { opacity: 1; } to { opacity: 0; }`;

const appear: Record<RailSide, ReturnType<typeof keyframes>> = {
  left: keyframes`from { opacity: 0; transform: translateX(-12px); }`,
  right: keyframes`from { opacity: 0; transform: translateX(12px); }`,
  bottom: keyframes`from { opacity: 0; transform: translateY(12px); }`,
};

/** Where the page has put a panel, and what the person may do to it there. */
export type DockFrame = {
  id: StudioPanelId;
  /** Its rail; out of edit mode or on a phone, the side it shows on. */
  side: RailSide;
  /** "fixed" for a panel that can only be opened and closed where it is: out of edit mode, or on a phone. */
  mode: PanelMode | "fixed";
  /** Above 0 while its header flashes, a new number for each time it was opened on purpose. */
  flash?: number;
  onClose: () => void;
  /** Moving it about, in edit mode on a wide screen. */
  arrange?: {
    onMode: (mode: PanelMode) => void;
    onMove: (side: RailSide) => void;
    onReset: () => void;
    /** A press on the header's grip, which may become a drag to another rail or onto the view. */
    onGrip: (event: React.PointerEvent<HTMLElement>) => void;
    floating: {
      storageKey: string;
      defaultRect: FloatingRect;
      dropTarget: React.ComponentProps<typeof FloatingPanel>["dropTarget"];
      layer: number;
      onRaise: () => void;
      /** Where it was just dropped onto the view, for its window to go to. */
      placeAt?: { x: number; y: number };
    };
  };
};

export const DockFrameContext = createContext<DockFrame | null>(null);

// A panel moved from its own header (its pin or its ⋮ menu) is drawn again where it went, and the button that was
// pressed goes with the old one: the focus moves on to the pin of the new one, unless something else has taken it.
let refocus: { id: StudioPanelId; until: number } | null = null;
const refocusAfter = (id: StudioPanelId, change: () => void) => {
  refocus = { id, until: performance.now() + 1000 };
  change();
};

type Props = {
  title: string;
  /** Beside the title, such as a HelpTip. */
  titleExtra?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
};

export default function SidePanel({ title, titleExtra, actions, children }: Props) {
  const { t } = useTranslation("app");
  const theme = useTheme();
  const frame = useContext(DockFrameContext);
  const pinButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus || refocus.id !== frame?.id || performance.now() > refocus.until) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    refocus = null;
    pinButton.current?.focus();
  });
  if (!frame) return null;
  const { id, side, mode } = frame;
  // Each change that moves it, made from its header, hands the focus on to where it went.
  const arrange = frame.arrange && {
    ...frame.arrange,
    onMode: (next: PanelMode) => refocusAfter(id, () => frame.arrange?.onMode(next)),
    onMove: (to: RailSide) => refocusAfter(id, () => frame.arrange?.onMove(to)),
    onReset: () => refocusAfter(id, () => frame.arrange?.onReset()),
  };
  const Icon = PANEL_ICONS[id];
  const icon = <Icon sx={{ fontSize: 18, color: panelColor(theme, id), flexShrink: 0 }} />;
  const menu = arrange && <PanelMenu title={title} side={side} mode={mode as PanelMode} {...arrange} />;

  if (mode === "floating" && arrange) {
    const dock = t("studio.panels.pin");
    return (
      <FloatingPanel
        title={title}
        icon={icon}
        titleExtra={titleExtra}
        onClose={frame.onClose}
        moveHint={t("studio.panels.windowHint")}
        {...arrange.floating}
        flash={frame.flash ? { count: frame.flash, color: panelColor(theme, id) } : undefined}
        actions={
          <>
            {actions}
            <Tooltip title={dock}>
              <IconButton
                ref={pinButton}
                size="small"
                aria-label={dock}
                onClick={() => arrange.onMode("docked")}
                sx={{ p: 0.25 }}
              >
                <PushPinOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            {menu}
          </>
        }
      >
        {children}
      </FloatingPanel>
    );
  }

  const hide = t("studio.panels.hide", { panel: title });
  const pin = mode === "docked" ? t("studio.panels.unpin") : t("studio.panels.pin");
  return (
    <Box
      component="section"
      aria-label={title}
      // Enter in it is its own, as in a floating one: on a row or a button it presses that, and isn't also the view's,
      // which finishes a shape being sketched.
      onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => event.key === "Enter" && event.stopPropagation()}
      sx={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        height: "100%",
        animation: `${appear[side]} 200ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        spacing={0.5}
        sx={{ position: "relative", pl: arrange ? 0.25 : 1, pr: 0.75, minHeight: 36, flexShrink: 0 }}
      >
        {Boolean(frame.flash) && (
          <Box
            key={frame.flash}
            aria-hidden
            sx={{
              position: "absolute",
              inset: 0,
              pointerEvents: "none",
              bgcolor: alpha(panelColor(theme, id), 0.24),
              opacity: 0,
              animation: `${fade} 700ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          />
        )}
        {arrange && (
          <Tooltip title={t("studio.panels.dragHint")}>
            <Box
              aria-hidden
              onPointerDown={arrange.onGrip}
              sx={{
                display: "inline-flex",
                color: "text.disabled",
                cursor: "grab",
                touchAction: "none",
                borderRadius: 0.5,
                "&:hover": { color: "text.secondary" },
                "&:active": { cursor: "grabbing" },
              }}
            >
              <DragIndicatorIcon sx={{ fontSize: 16 }} />
            </Box>
          </Tooltip>
        )}
        {icon}
        <Stack direction="row" alignItems="center" spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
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
        {arrange && (
          <Tooltip title={pin}>
            <IconButton
              ref={pinButton}
              size="small"
              aria-label={pin}
              aria-pressed={mode === "docked"}
              onClick={() => arrange.onMode(mode === "docked" ? "peek" : "docked")}
              sx={{ p: 0.25 }}
            >
              {mode === "docked" ? <PushPinIcon fontSize="small" /> : <PushPinOutlinedIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        )}
        {menu}
        <Tooltip title={hide}>
          <IconButton size="small" aria-label={hide} onClick={frame.onClose} sx={{ p: 0.25 }}>
            {/* Towards the side it folds away to. */}
            <ChevronLeftIcon fontSize="small" sx={{ transform: TOWARDS[side] }} />
          </IconButton>
        </Tooltip>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0 }}>{children}</Box>
    </Box>
  );
}

const TOWARDS: Record<RailSide, string> = { left: "none", right: "rotate(180deg)", bottom: "rotate(-90deg)" };

/** A frame with one side shaded: the rail a panel moves to. */
export function DockSideIcon({ side, ...props }: SvgIconProps & { side: RailSide }) {
  const bar = {
    left: { x: 4.5, y: 5.5, width: 5, height: 13 },
    right: { x: 14.5, y: 5.5, width: 5, height: 13 },
    bottom: { x: 4.5, y: 13.5, width: 15, height: 5 },
  }[side];
  return (
    <SvgIcon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect {...bar} rx="0.6" fill="currentColor" />
    </SvgIcon>
  );
}

const MODES: { mode: PanelMode; key: string; Icon: React.ComponentType<SvgIconProps> }[] = [
  { mode: "docked", key: "studio.panels.modes.docked", Icon: PushPinOutlinedIcon },
  { mode: "peek", key: "studio.panels.modes.peek", Icon: FlipToFrontOutlinedIcon },
  { mode: "floating", key: "studio.panels.modes.floating", Icon: PictureInPictureOutlinedIcon },
];

/** The ⋮ menu that places a panel, for the keyboard as much as the mouse: how it opens, which rail it's on, or the
 *  whole layout back as it started. */
function PanelMenu({
  title,
  side,
  mode,
  onMode,
  onMove,
  onReset,
}: {
  title: string;
  side: RailSide;
  mode: PanelMode;
  onMode: (mode: PanelMode) => void;
  onMove: (side: RailSide) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation("app");
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = t("studio.panels.options", { panel: title });
  const pick = (action: () => void) => () => {
    setAnchor(null);
    action();
  };
  return (
    <>
      <Tooltip title={label}>
        <IconButton
          size="small"
          aria-label={label}
          aria-haspopup="menu"
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{ p: 0.25 }}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {MODES.map(({ mode: each, key, Icon }) => (
          <MenuItem
            key={each}
            role="menuitemradio"
            aria-checked={mode === each}
            selected={mode === each}
            onClick={pick(() => onMode(each))}
          >
            <ListItemIcon>
              <Icon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t(key)}</ListItemText>
          </MenuItem>
        ))}
        <Divider />
        {RAIL_SIDES.map((each) => (
          <MenuItem
            key={each}
            role="menuitemradio"
            aria-checked={side === each}
            selected={side === each}
            onClick={pick(() => onMove(each))}
          >
            <ListItemIcon>
              <DockSideIcon side={each} fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t(`studio.panels.moveTo.${each}`)}</ListItemText>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem onClick={pick(onReset)}>
          <ListItemIcon>
            <RestartAltOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("studio.panels.reset")}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}

/** A small dot beside a label: something new to look at there. */
export function BadgeDot() {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "primary.main", flexShrink: 0 }}
    />
  );
}
