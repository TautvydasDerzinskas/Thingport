import React, { useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import type { Theme } from "@mui/material/styles";

const TILE = 44;
const BADGE = 16;

const hoverBg = (theme: Theme) => (theme.palette.mode === "dark" ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.04)");

/** A one-word name like "MyMiniFactory" may break between its capitalised parts, so it wraps onto the second line
 *  rather than being cut short. */
function breakableName(name: string): React.ReactNode {
  const parts = name.split(/(?<=[a-z])(?=[A-Z])/);
  return parts.length < 2 ? name : parts.flatMap((part, i) => (i ? [<wbr key={`before-${part}`} />, part] : [part]));
}

/** `column` is each tile's width, wider for a page of bigger icons than the Configuration dialog's. */
export function AppGrid({ children, column = 76 }: { children: React.ReactNode; column?: number }) {
  return <Box sx={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, ${column}px)`, gap: 1 }}>{children}</Box>;
}

type TileProps = {
  name: string;
  /** A smaller line under the name, e.g. to tell two tiles with the same name apart. */
  subtitle?: string;
  logo: React.ReactNode;
  /** Coloured when on, grey when off. */
  on: boolean;
  /** The status bubble over the icon; none when undefined. */
  badge?: boolean | "add" | "disabled";
  /** A small icon in the opposite corner, for something about how the app is used (Thingport Bridge's cable, whether
   *  models can be published to a site). */
  cornerIcon?: React.ReactNode;
  /** Its circle: dark, the theme's primary colour for something that works, or muted with a slash for something that
   *  doesn't yet. */
  cornerTone?: "dark" | "primary" | "off";
  /** Shown as if hovered, while its menu or box is open. */
  highlighted?: boolean;
  tooltip?: string;
  ariaLabel: string;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  /** Double-click or Enter. */
  onActivate: () => void;
  /** Each click, double-clicks included; `event.detail` says which click it is. */
  onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  /** The icon's square, in pixels. */
  size?: number;
  /** Behind the logo; white suits a brand's logo, a themed one an icon drawn in the theme's colours. */
  tileBg?: string;
};

/** An app icon with its name under it. */
export function AppTile({
  name,
  subtitle,
  logo,
  on,
  badge,
  cornerIcon,
  cornerTone = "dark",
  highlighted,
  tooltip,
  ariaLabel,
  onContextMenu,
  onActivate,
  onClick,
  size = TILE,
  tileBg = "#ffffff",
}: TileProps) {
  return (
    <Tooltip title={tooltip ?? ""} placement="bottom">
      <ButtonBase
        onContextMenu={onContextMenu}
        onClick={onClick}
        onDoubleClick={onActivate}
        onKeyDown={(event) => {
          if (event.key === "Enter") onActivate();
        }}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        sx={{
          flexDirection: "column",
          justifyContent: "flex-start",
          gap: 0.75,
          px: 0.5,
          py: 1,
          borderRadius: "10px",
          bgcolor: highlighted ? hoverBg : "transparent",
          "&:hover": { bgcolor: hoverBg },
          "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 },
        }}
      >
        <Box sx={{ position: "relative" }}>
          <Box
            sx={{
              width: size,
              height: size,
              borderRadius: `${Math.round(size * 0.27)}px`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: tileBg,
              boxShadow: "inset 0 0 0 1px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04)",
              filter: on ? "none" : "grayscale(1)",
              opacity: on ? 1 : 0.45,
              transition: "filter 200ms, opacity 200ms",
            }}
          >
            {logo}
          </Box>
          {badge !== undefined && <StatusBadge ok={badge} />}
          {cornerIcon && <IconBadge icon={cornerIcon} tone={cornerTone} />}
        </Box>
        <Typography
          variant="caption"
          sx={{
            fontSize: "0.7rem",
            lineHeight: 1.25,
            maxWidth: "100%",
            textAlign: "center",
            // Long names take two lines, then are cut short.
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            color: on ? "text.primary" : "text.secondary",
          }}
        >
          {breakableName(name)}
        </Typography>
        {subtitle && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{
              fontSize: "0.62rem",
              lineHeight: 1.2,
              mt: -0.5,
              maxWidth: "100%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {subtitle}
          </Typography>
        )}
      </ButtonBase>
    </Tooltip>
  );
}

/** The tile at the end of a grid that adds another: a dashed square with a plus, sized like the app tiles. */
export function AddTile({ label, onClick, size = TILE }: { label: string; onClick: () => void; size?: number }) {
  return (
    <ButtonBase
      onClick={onClick}
      aria-label={label}
      sx={{
        flexDirection: "column",
        justifyContent: "flex-start",
        gap: 0.75,
        px: 0.5,
        py: 1,
        borderRadius: "10px",
        "&:hover": { bgcolor: hoverBg },
        "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 },
      }}
    >
      <Box
        sx={{
          width: size,
          height: size,
          borderRadius: `${Math.round(size * 0.27)}px`,
          border: "1.5px dashed",
          borderColor: "divider",
          color: "text.secondary",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transition: "border-color 150ms, color 150ms",
          "button:hover > &": { borderColor: "primary.main", color: "primary.main" },
        }}
      >
        <Box component="svg" viewBox="0 0 24 24" aria-hidden="true" sx={{ width: size * 0.4, height: size * 0.4 }}>
          <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.7rem", lineHeight: 1.25 }}>
        {label}
      </Typography>
    </ButtonBase>
  );
}

/** A circle with a tick, a cross, a plus or a pause. SVG keeps it round in every theme. */
function StatusBadge({ ok }: { ok: boolean | "add" | "disabled" }) {
  return (
    <Box
      component="svg"
      viewBox="0 0 16 16"
      data-badge={ok === "disabled" ? ok : undefined}
      aria-hidden="true"
      sx={{
        position: "absolute",
        top: -BADGE / 3,
        right: -BADGE / 3,
        width: BADGE,
        height: BADGE,
        color: "background.paper",
      }}
    >
      <Box
        component="circle"
        cx="8"
        cy="8"
        r="7.25"
        sx={{
          fill: (theme) =>
            ok === "disabled" ? "#a2490b" : ok === "add" ? theme.palette.primary.main : ok ? "#16a34a" : "#dc2626",
        }}
        // A ring in the panel's colour sets it off the tile.
        stroke="currentColor"
        strokeWidth="1.5"
      />
      {ok === "add" ? (
        <path d="M8 4.75v6.5M4.75 8h6.5" fill="none" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
      ) : ok === "disabled" ? (
        <path d="M6.2 5v6M9.8 5v6" fill="none" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
      ) : ok ? (
        <path
          d="M4.75 8.25 7 10.5l4.25-4.75"
          fill="none"
          stroke="#fff"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path d="M5.5 5.5l5 5m0-5-5 5" fill="none" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
      )}
    </Box>
  );
}

/** An icon on a dark disc at the bottom-right corner. The disc is SVG, like StatusBadge's, so it stays round. */
function IconBadge({ icon, tone }: { icon: React.ReactNode; tone: "dark" | "primary" | "off" }) {
  return (
    <Box
      aria-hidden="true"
      sx={{
        position: "absolute",
        right: -BADGE / 3,
        bottom: -BADGE / 3,
        width: BADGE,
        height: BADGE,
        color: "common.white",
        "& > .MuiSvgIcon-root": { position: "absolute", inset: 3, width: BADGE - 6, height: BADGE - 6 },
      }}
    >
      <Box component="svg" viewBox="0 0 16 16" sx={{ position: "absolute", inset: 0, color: "background.paper" }}>
        <Box
          component="circle"
          cx="8"
          cy="8"
          r="7.25"
          stroke="currentColor"
          strokeWidth="1.5"
          sx={{
            fill: (theme) =>
              tone === "primary"
                ? theme.palette.primary.main
                : tone === "off"
                  ? theme.palette.grey[500]
                  : theme.palette.grey[800],
          }}
        />
      </Box>
      {icon}
      {/* Struck through, over the icon, in the page's colour: not yet. */}
      {tone === "off" && (
        <Box component="svg" viewBox="0 0 16 16" sx={{ position: "absolute", inset: 0, color: "background.paper" }}>
          <Box component="line" x1="3" y1="13" x2="13" y2="3" strokeWidth="1.8" sx={{ stroke: "currentColor" }} />
        </Box>
      )}
    </Box>
  );
}

/** Where a tile's context menu opens: at the pointer, or under the tile when opened from the keyboard. */
export function menuPosition(event: React.MouseEvent<HTMLElement>): { top: number; left: number } {
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  const fromKeyboard = event.clientX === 0 && event.clientY === 0;
  return { top: fromKeyboard ? rect.bottom : event.clientY, left: fromKeyboard ? rect.left : event.clientX };
}

/** For an open context menu's onContextMenu. A right-click beside the menu lands on its invisible backdrop; close the
 * menu and hand the click to what's under it, so another tile (or the same one, elsewhere) opens its own menu. */
export function reopenContextMenuBelow(event: React.MouseEvent<HTMLElement>, close: () => void) {
  if ((event.target as Element).closest(".MuiPopover-paper")) return;
  event.preventDefault();
  close();
  const { clientX, clientY } = event;
  const menuRoot = event.currentTarget;
  const below = document.elementsFromPoint(clientX, clientY).find((element) => !menuRoot.contains(element));
  below?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY, button: 2 }));
}

/** A grid card's right-click menu: where it's open, if it is. */
export function useCardContextMenu() {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  return {
    at,
    close: () => setAt(null),
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      // A card's menu and dialogs are portalled but their events still bubble to it; leave right-clicks there alone.
      if (event.currentTarget.contains(event.target as Node)) setAt(menuPosition(event));
    },
  };
}

/** The top of a tile's context menu: which app it's for, and its state. */
export function TileMenuHeader({ logo, name, status }: { logo: React.ReactNode; name: string; status: string }) {
  return (
    <Stack
      direction="row"
      spacing={1.25}
      alignItems="center"
      sx={{ px: 2, pt: 0.75, pb: 1.25, mb: 0.5, borderBottom: 1, borderColor: "divider" }}
    >
      {logo}
      <Box>
        <Typography variant="body2" fontWeight={600} sx={{ color: (muiTheme) => muiTheme.thingport.headingText }}>
          {name}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {status}
        </Typography>
      </Box>
    </Stack>
  );
}
