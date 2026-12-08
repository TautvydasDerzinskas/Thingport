import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import type { Print } from "../../api/prints";
import type { PublishForm, PublishInput } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { buildTheme } from "../../theme";
import { SendRowStatus } from "./MultiPublishDialog";
import ProfilesStep from "./ProfilesStep";

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(<ThemeProvider theme={buildTheme("light")}>{node}</ThemeProvider>);

describe("a print profile's row", () => {
  const input = {
    profiles: [{ plate_id: "p1", title: "Coin", pictures: [], printer: null }],
    visibility: "public",
  } as unknown as PublishInput;
  const form = {
    profiles: [{ plate_id: "p1", filename: "coin.3mf", title: "Coin" }],
    printer_brand: null,
    printer_ids: null,
    printer_nozzles: null,
    printer_slicer: null,
  } as unknown as PublishForm;
  const rules = { content: "profiles", visibilities: ["draft", "public"] } as unknown as PublishRules;
  const print = { plates: [{ id: "p1", thumb_url: null }] } as unknown as Print;

  it("reads its check's result out with the file it's for", () => {
    const html = wrap(
      <ProfilesStep form={form} input={input} rules={rules} checks={{}} print={print} onChange={() => {}} />,
    );
    // Its region holds the file's name and its status, and nothing else is one.
    const region = html.slice(html.indexOf("<output"));
    expect(html.match(/<output/g)).toHaveLength(1);
    expect(region).toMatch(/^<output[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
    expect(region.replace(/<style[^>]*>.*?<\/style>/g, "")).toMatch(
      /^[^>]*>(<[^>]+>)*coin\.3mf<.*publish\.profiles\.checking/,
    );
  });
});

describe("a site's row on Send for several sites", () => {
  it("is a live region whatever it says, so a change is read out", () => {
    for (const blocker of [null, { text: "Measuring", measuring: true as const }, { text: "Add a picture" }]) {
      const html = wrap(<SendRowStatus blocker={blocker} disabled={false} onGoTo={() => {}} />);
      expect(html.replace(/<style[^>]*>.*?<\/style>/g, "")).toMatch(/^<output[^>]*aria-live="polite"/);
    }
  });
});
