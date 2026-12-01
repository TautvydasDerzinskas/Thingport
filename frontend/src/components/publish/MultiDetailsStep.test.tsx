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

describe("the Details step's tag limits for several sites", () => {
  const sites = (tags: string[]) => {
    const shared = { ...input, tags };
    const printables: SiteForm = { site: "printables", name: "Printables", form, input: shared, rules };
    const qidi: SiteForm = {
      site: "qidimaker",
      name: "QIDI Maker",
      form,
      input: shared,
      rules: { ...rules, tagMax: 30, tagsMax: 3 },
    };
    const creality: SiteForm = {
      site: "crealitycloud",
      name: "Creality Cloud",
      form,
      input: shared,
      rules: { ...rules, tagsMax: 5 },
    };
    return renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <MultiDetailsStep
          sites={[printables, creality, qidi]}
          shared={shared}
          licenses={[]}
          onShared={() => {}}
          onSite={() => {}}
        />
      </ThemeProvider>,
    );
  };

  it("names the strictest limit a tag breaks, so one change fits every site", () => {
    // Too long for Printables (100) and QIDI Maker (30): the shorter is the one to meet.
    expect(sites(["x".repeat(101)])).toContain("QIDI Maker: publish.missing.tagLong");
    // Too many for Creality Cloud (5) and QIDI Maker (3): the fewer is the one to meet.
    expect(sites(["a", "b", "c", "d", "e", "f"])).toContain("QIDI Maker: publish.missing.tagCount");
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
