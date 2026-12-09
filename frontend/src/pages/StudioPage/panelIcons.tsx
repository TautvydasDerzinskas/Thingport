import type React from "react";
import { darken, lighten, type Theme } from "@mui/material/styles";
import SvgIcon, { type SvgIconProps } from "@mui/material/SvgIcon";
import type { StudioPanelId } from "./panelLayout";

// Studio's side panels' icons: an outline in the panel's own colour with a light fill of it, the same on its rail, its
// header and the button that opens it, so a panel is told apart at a glance wherever it's been moved to.

const line = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinejoin: "round",
  strokeLinecap: "round",
} as const;
const filled = { ...line, fill: "currentColor", fillOpacity: 0.26 } as const;

/** The tree: a part and the list it heads. */
export function ProfilesPanelIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <path {...filled} d="M7 2.8 10.6 4.8v4L7 10.8 3.4 8.8v-4z" />
      <path {...line} d="M3.4 4.8 7 6.8l3.6-2M7 6.8v4M7 12.5v7h3M7 15.5h3M13.5 5.8h7" />
      <rect {...filled} x="12" y="14" width="8.5" height="3" rx="1" />
      <rect {...filled} x="12" y="18" width="8.5" height="3" rx="1" />
    </SvgIcon>
  );
}

/** What's selected: a part between corner brackets. */
export function PropertiesPanelIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <path {...line} d="M3.5 7.5v-4h4M16.5 3.5h4v4M20.5 16.5v4h-4M7.5 20.5h-4v-4" />
      <path {...filled} d="M12 7l4.3 2.4v5L12 16.8l-4.3-2.4v-5z" />
      <path {...line} d="M7.7 9.4 12 11.8l4.3-2.4M12 11.8v5" />
    </SvgIcon>
  );
}

/** A 3D printer: frame, gantry with its head, and a part on the bed. */
export function PrintPanelIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <rect {...line} x="4" y="3.5" width="16" height="17" rx="1.5" />
      <path {...line} d="M4 8h16M6.5 18h11" />
      <rect {...filled} x="9.8" y="6.3" width="4.4" height="3.6" rx="0.8" />
      <path {...filled} d="M11.1 9.9h1.8l-.9 1.4z" />
      <path {...filled} d="M10 18v-3.4h4V18z" />
    </SvgIcon>
  );
}

/** A named value: x in braces. */
export function ParametersPanelIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <path
        {...line}
        d="M8.3 4c-2 0-2.5 1-2.5 2.8v2.4c0 1.6-.7 2.8-2.2 2.8 1.5 0 2.2 1.2 2.2 2.8v2.4c0 1.8.5 2.8 2.5 2.8M15.7 4c2 0 2.5 1 2.5 2.8v2.4c0 1.6.7 2.8 2.2 2.8-1.5 0-2.2 1.2-2.2 2.8v2.4c0 1.8-.5 2.8-2.5 2.8M10 9.5l4 5M14 9.5l-4 5"
      />
    </SvgIcon>
  );
}

/** A plate: the build plate a print's parts sit on. */
export function PlateIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <path {...filled} d="M3 14.5 12 19l9-4.5L12 10z" />
      <path {...line} d="M3 14.5v2L12 21l9-4.5v-2" />
    </SvgIcon>
  );
}

export const PANEL_ICONS: Record<StudioPanelId, React.ComponentType<SvgIconProps>> = {
  profiles: ProfilesPanelIcon,
  properties: PropertiesPanelIcon,
  print: PrintPanelIcon,
  parameters: ParametersPanelIcon,
};

export function panelColor(theme: Theme, id: StudioPanelId): string {
  return theme.thingport.studioPanels[id];
}

/** A panel's colour for small text on its own tint: deep enough to read in a light theme, and light enough in a dark. */
export function panelTextColor(theme: Theme, id: StudioPanelId): string {
  const color = panelColor(theme, id);
  return theme.palette.mode === "light" ? darken(color, 0.3) : lighten(color, 0.3);
}
