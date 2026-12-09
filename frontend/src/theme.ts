import { alpha, createTheme, darken, lighten, type Theme, type ThemeOptions } from "@mui/material/styles";
import { DEFAULT_ACCENT, type AccentColor, type RenderColor, type ResolvedTheme } from "./constants/settingsOptions";

export type { AccentColor, ResolvedTheme };

export const THEME_IDS: ResolvedTheme[] = ["light", "dark"];

const BODY_FONT_STACK =
  '"Open Sans", "system-ui", "Segoe UI", Roboto, Oxygen, Ubuntu, "Fira Sans", "Droid Sans", "Helvetica Neue", sans-serif';
export const DISPLAY_FONT_STACK = '"Thingport", sans-serif';

/** Tokens MUI's Theme doesn't model: the page background and three.js material colors. */
declare module "@mui/material/styles" {
  interface Theme {
    thingport: {
      pageBackground: string;
      /** A second-level menu beside the sidebar: unlike both it and the page, so the tiers read apart. */
      subnavBackground: string;
      modelColor: string;
      modelEmissive: string;
      /** A fixed secondary accent, whichever accent is picked. */
      altText: string;
      /** Separate from text.secondary so recoloring nav rows can't leak into unrelated UI. */
      navInactiveText: string;
      /** A `background` value: dark mode's is a gradient. */
      selectedNavBackground: string;
      selectedNavText: string;
      /** White in dark mode, text.primary in light. */
      headingText: string;
      /** Charts: hues for categories, in this order and never cycled, and a neutral for "everything else". */
      chart: { series: string[]; other: string };
      /** The support dialog's heart and the two ways' own brand colours, the same in both themes. */
      support: SupportColors;
      /** What's new's top feature, framed in gold the same in both themes. */
      gold: GoldColors;
      /** Studio's side panels' own colours: their rail icons, headers and the buttons that open them. */
      studioPanels: StudioPanelColors;
    };
  }
  interface ThemeOptions {
    thingport: {
      pageBackground: string;
      subnavBackground: string;
      modelColor: string;
      modelEmissive: string;
      altText: string;
      navInactiveText: string;
      selectedNavBackground: string;
      selectedNavText: string;
      headingText: string;
      chart: { series: string[]; other: string };
      support: SupportColors;
      gold: GoldColors;
      studioPanels: StudioPanelColors;
    };
  }
}

type StudioPanelColors = { profiles: string; properties: string; print: string; parameters: string };

type SupportColors = { heart: string; coffee: string; onCoffee: string; sponsors: string };

/** Buy Me a Coffee's yellow and GitHub Sponsors' pink are theirs, so they don't follow the theme. */
const SUPPORT_COLORS: SupportColors = { heart: "#e5484d", coffee: "#ffdd00", onCoffee: "#1b1b1b", sponsors: "#db61a2" };

/** `gradient` is a `background` value, for the frame and the badge; `ink` is text on it, `glow` shades around it and
 *  `sheen` crosses the badge once. */
type GoldColors = { gradient: string; ink: string; glow: string; sheen: string };

const GOLD_COLORS: GoldColors = {
  gradient: "linear-gradient(120deg, #f7dc7a 0%, #e0a526 45%, #f6d063 100%)",
  ink: "#3a2a00",
  glow: "#f5c542",
  sheen: "rgba(255, 255, 255, 0.75)",
};

type ThemeDef = {
  mode: "light" | "dark";
  pageBackground: string;
  subnavBackground: string;
  panel: string;
  panelStrong: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  accent: string;
  accentLight: string;
  accentStrong: string;
  accentSoft: string;
  accentContrast: string;
  altText: string;
  modelColor: string;
  modelEmissive: string;
  navInactiveText: string;
  selectedNavBackground: string;
  selectedNavText: string;
  headingText: string;
  chart: { series: string[]; other: string };
  studioPanels: StudioPanelColors;
};

type AccentKeys = "accent" | "accentLight" | "accentStrong" | "accentSoft" | "accentContrast" | "selectedNavText";
/** A theme before its accent: where the two tinted backgrounds are left out, they're taken from the accent. */
type BaseThemeDef = Omit<ThemeDef, AccentKeys | "subnavBackground" | "selectedNavBackground"> &
  Partial<Pick<ThemeDef, "subnavBackground" | "selectedNavBackground">>;

const THEME_DEFS: Record<ResolvedTheme, BaseThemeDef> = {
  light: {
    mode: "light",
    pageBackground: "#f7f7f7",
    panel: "#ffffff",
    panelStrong: "#ffffff",
    border: "#ebebeb",
    borderStrong: "#ebebeb",
    text: "#1f1f1f",
    textMuted: "#858585",
    textSubtle: "#858585",
    altText: "rgb(255, 114, 32)",
    modelColor: "#cbd5e1",
    modelEmissive: "#94a3b8",
    navInactiveText: "#858585",
    headingText: "#1f1f1f",
    // Checked for colour-blind separation against the panel; labels carry the low-contrast ones.
    chart: { series: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300"], other: "#b8bcc4" },
    studioPanels: { profiles: "#2a78d6", properties: "#00a08a", print: "#eb6834", parameters: "#822ef5" },
  },
  dark: {
    mode: "dark",
    pageBackground: "#181f39",
    // A step above the sidebar, which is a step above the page.
    subnavBackground: "#26315a",
    panel: "#1e2746",
    panelStrong: "#1e2746",
    border: "#333a54",
    borderStrong: "#333a54",
    text: "#828690",
    textMuted: "#828690",
    textSubtle: "#828690",
    altText: "rgb(255, 114, 32)",
    modelColor: "#e2e8f0",
    modelEmissive: "#475569",
    navInactiveText: "#969ba0",
    selectedNavBackground: "linear-gradient(to right, rgb(24, 31, 57) 0%, rgba(49, 206, 255, 0) 100%)",
    headingText: "#ffffff",
    // The same hues stepped for the dark panel.
    chart: { series: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300"], other: "#5b6380" },
    studioPanels: { profiles: "#4b95ec", properties: "#22bfa6", print: "#f2804f", parameters: "#a57cf8" },
  },
};

type AccentDef = {
  main: string;
  /** Defaults to a lightened main. */
  light?: string;
  /** Text on a filled accent: white unless the accent is too pale for it. */
  contrastText?: string;
  /** Light mode's selected-menu text, for an accent too pale to read as text on white. */
  lightText?: string;
  /** Dark mode's main and the text on it, for an accent too dark to see on a dark page. */
  darkMain?: string;
  darkContrastText?: string;
  /** Light mode's sub-menu background: a shade under the page, faintly tinted, so it's neither the white sidebar
   *  nor the content. Defaults to a little of the accent in grey. */
  lightSubnav?: string;
};

// Picked to be far apart: the providers' greens (MakerWorld, Creality) and violets (NexPrint) are left out as too
// close to Thingport green and Cults3D purple.
const ACCENTS: Record<AccentColor, AccentDef> = {
  green: { main: "#00b800", light: "#5be584", lightSubnav: "#ecf1ec" },
  blue: { main: "#248bfb" }, // Thingiverse
  orange: { main: "#fa6831" }, // Printables
  amber: { main: "#f2a900", contrastText: "#1f1f1f", lightText: "#8a6000" }, // Thangs, a shade deeper to read on white
  teal: { main: "#00b39a" }, // MyMiniFactory, likewise
  purple: { main: "#822ef5" }, // Cults3D
  graphite: { main: "#2b2b2b", light: "#6b6b6b", darkMain: "#c9ccd3", darkContrastText: "#1f1f1f" },
};

// Light grey barely changes the render's grey shading, so it reads as no tint at all.
const UNTINTED_RENDER = "#d6d6d6";

/** The accent's colour and the colour that reads on it, for pickers. */
export function accentSwatch(accent: AccentColor): { color: string; contrast: string } {
  const { main, contrastText = "#ffffff" } = ACCENTS[accent];
  return { color: main, contrast: contrastText };
}

/** What a generated render is tinted, and the colour that reads on it, for pickers. The same in both themes. */
export function renderSwatch(color: RenderColor): { color: string; contrast: string } {
  return color === "light" ? { color: UNTINTED_RENDER, contrast: "#1f1f1f" } : accentSwatch(color);
}

/** `weight` of `color` over `base`, both hex. */
function mixHex(base: string, color: string, weight: number): string {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const a = channels(base);
  const b = channels(color);
  return `#${a
    .map((v, i) =>
      Math.round(v + (b[i] - v) * weight)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function withAccent(d: BaseThemeDef, accent: AccentColor): ThemeDef {
  const def = ACCENTS[accent];
  const a =
    d.mode === "dark" && def.darkMain
      ? { ...def, main: def.darkMain, light: undefined, contrastText: def.darkContrastText ?? def.contrastText }
      : def;
  const light = a.light ?? lighten(a.main, 0.35);
  return {
    ...d,
    subnavBackground: d.subnavBackground ?? a.lightSubnav ?? mixHex("#f2f2f2", a.main, 0.06),
    selectedNavBackground: d.selectedNavBackground ?? alpha(light, 0.2),
    accent: a.main,
    accentLight: light,
    accentStrong: darken(a.main, 0.15),
    accentSoft: alpha(a.main, 0.16),
    accentContrast: a.contrastText ?? "#ffffff",
    selectedNavText: d.mode === "light" ? (a.lightText ?? a.main) : a.main,
  };
}

/** The veil behind modals and the open search. */
export function veilColor(mode: "light" | "dark"): string {
  return mode === "dark" ? "rgba(0, 0, 0, 0.5)" : "rgba(255, 255, 255, 0.6)";
}
export const VEIL_BLUR = "blur(1.5px)";

export function buildTheme(id: ResolvedTheme, accent: AccentColor = DEFAULT_ACCENT): Theme {
  const d = withAccent(THEME_DEFS[id], accent);
  const options: ThemeOptions = {
    palette: {
      mode: d.mode,
      background: { default: d.pageBackground, paper: d.panel },
      primary: { main: d.accent, light: d.accentLight, dark: d.accentStrong, contrastText: d.accentContrast },
      text: { primary: d.text, secondary: d.textMuted },
      divider: d.border,
      action: {
        selected: alpha(d.accentLight, 0.2),
        hover: alpha(d.accent, 0.08),
      },
    },
    shape: { borderRadius: d.mode === "dark" ? 0 : 10 },
    typography: {
      fontSize: 13,
      fontFamily: BODY_FONT_STACK,
      button: { textTransform: "none", fontWeight: 600 },
      h5: { fontFamily: DISPLAY_FONT_STACK, fontWeight: 500 },
      h6: { fontFamily: DISPLAY_FONT_STACK, fontWeight: 500 },
    },
    components: {
      MuiPaper: { styleOverrides: { root: { backgroundImage: "none", backgroundColor: d.panel } } },
      MuiAppBar: { styleOverrides: { root: { backgroundColor: d.panelStrong, color: d.text } } },
      MuiDrawer: { styleOverrides: { paper: { backgroundColor: d.panelStrong, borderColor: d.border } } },
      // Menus and popovers have an invisible backdrop, which stays so.
      MuiBackdrop: {
        styleOverrides: {
          root: ({ ownerState }) =>
            ownerState.invisible ? {} : { backgroundColor: veilColor(d.mode), backdropFilter: VEIL_BLUR },
        },
      },
      MuiButton: { styleOverrides: { root: { borderRadius: 8 } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 6 } } },
      MuiTooltip: { styleOverrides: { tooltip: { backgroundColor: d.panelStrong, color: d.text } } },
      // Success toasts use the accent, not MUI's success palette.
      MuiAlert: {
        styleOverrides: {
          filledSuccess: { backgroundColor: d.accent, color: d.accentContrast },
          // MUI's dark alerts are near-black boxes on navy panels; use a translucent severity tint instead.
          // Filled alerts (toasts) keep their own styling.
          ...(d.mode === "dark"
            ? {
                root: ({ ownerState, theme }) => {
                  if (ownerState.variant === "filled") return {};
                  const severity = ownerState.severity ?? "success";
                  const color = severity === "success" ? d.accent : theme.palette[severity].main;
                  return {
                    backgroundColor: alpha(color, ownerState.variant === "outlined" ? 0.04 : 0.1),
                    border: `1px solid ${alpha(color, ownerState.variant === "outlined" ? 0.6 : 0.35)}`,
                    color: alpha("#ffffff", 0.8),
                    "& .MuiAlert-icon": { color },
                    "& .MuiAlertTitle-root": { color: d.headingText },
                  };
                },
              }
            : {}),
        },
      },
      // Dark mode is square everywhere. `sx` radii beat theme overrides, so only a global !important
      // rule reaches them all.
      ...(d.mode === "dark"
        ? { MuiCssBaseline: { styleOverrides: "*, *::before, *::after { border-radius: 0 !important; }" } }
        : {}),
    },
    thingport: {
      pageBackground: d.pageBackground,
      subnavBackground: d.subnavBackground,
      modelColor: d.modelColor,
      modelEmissive: d.modelEmissive,
      altText: d.altText,
      navInactiveText: d.navInactiveText,
      selectedNavBackground: d.selectedNavBackground,
      selectedNavText: d.selectedNavText,
      headingText: d.headingText,
      chart: d.chart,
      support: SUPPORT_COLORS,
      gold: GOLD_COLORS,
      studioPanels: d.studioPanels,
    },
  };
  return createTheme(options);
}

export function subtleTextColor(id: ResolvedTheme): string {
  return THEME_DEFS[id].textSubtle;
}

/** The border colour for container edges: the divider in light mode, invisible in dark mode where
 *  panels already contrast with the background. */
export function dividerBorderColor(theme: Theme): string {
  return theme.palette.mode === "dark" ? "transparent" : "divider";
}

export type StatusTone = "error" | "warning" | "info" | "success";

/** A status's soft background, and the text that reads on it. */
export function statusTint(theme: Theme, tone: StatusTone): { background: string; text: string } {
  const color = theme.palette[tone];
  const dark = theme.palette.mode === "dark";
  // MUI's dark orange is too light to read small on a light panel.
  const lightText = tone === "warning" ? darken(color.main, 0.3) : color.dark;
  return { background: alpha(color.main, dark ? 0.14 : 0.1), text: dark ? color.light : lightText };
}

/** The same for what has no status of its own: pills and tiles set off from the panel. */
export function neutralTint(theme: Theme): string {
  const dark = theme.palette.mode === "dark";
  return alpha(dark ? theme.palette.common.white : theme.palette.common.black, dark ? 0.08 : 0.06);
}
