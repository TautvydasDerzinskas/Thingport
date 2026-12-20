import { getContrastRatio } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { buildTheme } from "../../theme";
import { panelColor, panelTextColor } from "./panelIcons";
import { STUDIO_PANELS } from "./panelLayout";

/** A colour with some opacity, laid over an opaque one, as the page shows it. */
function over(top: string, opacity: number, bottom: string): string {
  const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [a, b] = [rgb(top), rgb(bottom)];
  return `rgb(${a.map((value, index) => Math.round(value * opacity + b[index] * (1 - opacity))).join(", ")})`;
}

describe("panelTextColor", () => {
  const cases = (["light", "dark"] as const).flatMap((mode) => STUDIO_PANELS.map((id) => [mode, id] as const));

  it.each(cases)("reads at 4.5:1 or more on its own tint in the %s theme: %s", (mode, id) => {
    const theme = buildTheme(mode);
    // The preset tag: the panel's colour at 12% over the panel's background.
    const tint = over(panelColor(theme, id), 0.12, theme.palette.background.paper);
    expect(getContrastRatio(panelTextColor(theme, id), tint)).toBeGreaterThanOrEqual(4.5);
  });
});
