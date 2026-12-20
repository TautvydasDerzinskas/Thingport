import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { buildTheme } from "../../theme";
import { WinterHeaderSnow, WinterIconCap } from "./WinterDecor";

// Without the <style> tags Emotion puts in server-rendered markup.
const render = (node: React.ReactNode, mode: "light" | "dark" = "light") =>
  renderToStaticMarkup(<ThemeProvider theme={buildTheme(mode)}>{node}</ThemeProvider>).replace(
    /<style[^>]*>.*?<\/style>/g,
    "",
  );

describe("WinterDecor", () => {
  it("draws the header's snow out of screen readers' way, in both themes", () => {
    for (const mode of ["light", "dark"] as const) {
      const html = render(<WinterHeaderSnow />, mode);
      expect(html).toMatch(/^<div [^>]*aria-hidden="true"/);
      // Nine flakes of six arms each, and the bank.
      expect(html.match(/<svg/g)).toHaveLength(10);
      expect(html).not.toMatch(/<(button|a|input)\b/);
    }
  });

  it("draws the icon's snow cap out of screen readers' way", () => {
    expect(render(<WinterIconCap />)).toMatch(/^<svg [^>]*aria-hidden="true"/);
  });
});
