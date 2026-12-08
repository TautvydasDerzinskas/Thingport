import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { buildTheme } from "../theme";
import InlineNote, { type NoteTone } from "./InlineNote";

const wrap = (tone: NoteTone, announce?: boolean) =>
  renderToStaticMarkup(
    <ThemeProvider theme={buildTheme("light")}>
      <InlineNote tone={tone} announce={announce}>
        Note
      </InlineNote>
    </ThemeProvider>,
  );

describe("InlineNote", () => {
  it("is read out when it announces: a failure at once, anything else politely", () => {
    expect(wrap("error", true)).toContain('role="alert"');
    expect(wrap("warning", true)).toContain('role="alert"');
    expect(wrap("info", true)).toContain('role="status"');
  });

  it("stays silent otherwise, as guidance that's there from the start", () => {
    expect(wrap("error")).not.toContain("role=");
    expect(wrap("info")).not.toContain("role=");
  });
});
