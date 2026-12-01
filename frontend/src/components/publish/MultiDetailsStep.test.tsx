import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import type { PublishForm, PublishInput } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { buildTheme } from "../../theme";
import DetailsStep from "./DetailsStep";
import MultiDetailsStep, { type SiteForm } from "./MultiDetailsStep";

const input: PublishInput = {
  title: "Coin",
  summary: "",
  description: "",
  tags: [],
  category_id: null,
  license: "CC-BY-4.0",
  source: "remix",
  original_url: "https://example.com/m/1",
  remix_note: "",
  ai_generated: null,
  pictures: [],
  profiles: [],
  files: [],
  visibility: "draft",
};
const form: PublishForm = {
  provider: "printables",
  source_url: null,
  source_licenses: null,
  problems: [],
  options: { categories: [], licenses: ["CC-BY-4.0"] },
  profiles: [],
  printer_brand: null,
  printer_slicer: null,
  files: [],
  pictures: [],
  input,
};
const rules: PublishRules = {
  titleMax: 60,
  summaryMax: 120,
  content: "files",
  minPictures: 1,
  maxPictures: 100,
  sources: ["original", "remix", "reupload"],
  remixNote: true,
  visibilities: ["draft", "public"],
};

describe("the Details step for several sites", () => {
  it("marks every field Publish waits for as required: title, licence, the original's page, each site's category, summary, changes", () => {
    const site: SiteForm = { site: "printables", name: "Printables", form, input, rules };
    const html = renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <MultiDetailsStep sites={[site]} shared={input} licenses={[]} onShared={() => {}} onSite={() => {}} />
      </ThemeProvider>,
    );
    // Title, licence (the select's hidden input), the original's page (a remix's), category, summary, changes.
    expect(html.match(/\srequired=""/g)).toHaveLength(6);
    expect(html).toMatch(/<input[^>]*required=""[^>]*value="https:\/\/example.com\/m\/1"/);
    // The title is described by the counts under it, each site's limit.
    const described = /<input[^>]*aria-describedby="([^"]+)"[^>]*value="Coin"/.exec(html)?.[1];
    expect(described).toBeTruthy();
    expect(html).toContain(`id="${described}"`);
    expect(html.slice(html.indexOf(`id="${described}"`))).toMatch(/^[^>]*>.*?Printables/);
  });
});

describe("the Details step for one site", () => {
  it("marks the original's page required for a remix", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <DetailsStep form={form} input={input} rules={rules} licenses={[]} site="Printables" onChange={() => {}} />
      </ThemeProvider>,
    );
    expect(html).toMatch(/<input[^>]*required=""[^>]*value="https:\/\/example.com\/m\/1"/);
  });
});
