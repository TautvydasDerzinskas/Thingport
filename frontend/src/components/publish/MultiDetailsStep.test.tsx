import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import type { DescriptionLengths, PublishForm, PublishInput } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { buildTheme } from "../../theme";
import DetailsStep from "./DetailsStep";
import MultiDetailsStep, { type SiteForm } from "./MultiDetailsStep";
import SendStep from "./SendStep";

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
  printer_ids: null,
  printer_nozzles: null,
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
        <MultiDetailsStep
          sites={[site]}
          shared={input}
          measured={null}
          licenses={[]}
          onShared={() => {}}
          onSite={() => {}}
        />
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
          measured={null}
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

describe("the Details step for a site that keeps only its own tags and wants a description", () => {
  // An original, so no remix's changes box is asked for: the description is the only box that can be required.
  const original: PublishInput = { ...input, source: "original", original_url: null };
  const voxelshareRules: PublishRules = {
    ...rules,
    remixNote: undefined,
    listedTagsOnly: true,
    descriptionRequired: true,
  };
  const several = (withVoxelshare: boolean) => {
    const printables: SiteForm = { site: "printables", name: "Printables", form, input: original, rules };
    const voxelshare: SiteForm = {
      site: "voxelshare",
      name: "VoxelShare",
      form,
      input: original,
      rules: voxelshareRules,
    };
    return renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <MultiDetailsStep
          sites={withVoxelshare ? [printables, voxelshare] : [printables]}
          shared={original}
          measured={null}
          licenses={[]}
          onShared={() => {}}
          onSite={() => {}}
        />
      </ThemeProvider>,
    );
  };

  it("says its tags are kept only where it has them, and marks the description required", () => {
    const one = renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <DetailsStep
          form={form}
          input={original}
          rules={voxelshareRules}
          measured={null}
          licenses={[]}
          site="VoxelShare"
          onChange={() => {}}
        />
      </ThemeProvider>,
    );
    expect(one).toContain("publish.details.listedTags");
    expect(one).toMatch(/<textarea[^>]*required=""/);
    expect(several(true)).toContain("publish.details.listedTags");
    expect(several(true)).toMatch(/<textarea[^>]*required=""/);
    // Without such a site, neither.
    expect(several(false)).not.toContain("publish.details.listedTags");
    expect(several(false)).not.toMatch(/<textarea[^>]*required=""/);
  });
});

describe("the Details step for one site", () => {
  it("marks the original's page required for a remix", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <DetailsStep
          form={form}
          input={input}
          rules={rules}
          measured={null}
          licenses={[]}
          site="Printables"
          onChange={() => {}}
        />
      </ThemeProvider>,
    );
    expect(html).toMatch(/<input[^>]*required=""[^>]*value="https:\/\/example.com\/m\/1"/);
  });
});

describe("the Details step for a site that counts a description as it gets it", () => {
  const eufymake: PublishRules = { ...rules, remixNote: undefined, descriptionMax: 3000, descriptionAs: "text" };
  const original: PublishInput = { ...input, source: "original", original_url: null, description: "[a](b)" };
  const render = (measured: DescriptionLengths | null | undefined) =>
    renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <DetailsStep
          form={form}
          input={original}
          rules={eufymake}
          measured={measured}
          licenses={[]}
          site="eufyMake"
          onChange={() => {}}
        />
      </ThemeProvider>,
    );

  it("says how it counts it behind a ?, and holds it to its limit as measured", () => {
    const measured = { html: 1, markdown: 6, text: 20, linksTooLong: false };
    expect(render(measured)).toContain('aria-label="publish.details.countedAs.text"');
    expect(render(measured)).not.toContain("publish.missing.descriptionLong");
    expect(render({ ...measured, text: 3001 })).toContain("publish.missing.descriptionLong");
  });

  it("says it's counted as typed while it's measured, and where it couldn't be", () => {
    expect(render(null)).toContain('aria-label="publish.details.countedAs.typed"');
    expect(render(undefined)).toContain('aria-label="publish.details.countedAs.pending"');
  });

  it("says where its links written out come to more than any site takes, rather than the site's own limit", () => {
    const html = render({ html: 1_000_001, markdown: 6, text: 3001, linksTooLong: true });
    expect(html).toContain("publish.missing.descriptionLinksLong");
    expect(html).not.toContain("publish.missing.descriptionLong");
  });
});

describe("the Send step", () => {
  const none = { details: [], pictures: [], profiles: [], files: [], send: [] };
  const render = (measuring: boolean) =>
    renderToStaticMarkup(
      <ThemeProvider theme={buildTheme("light")}>
        <SendStep
          input={input}
          rules={rules}
          site="eufyMake"
          steps={["details", "send"]}
          missing={none}
          measuring={measuring}
          onChange={() => {}}
          onGoTo={() => {}}
        />
      </ThemeProvider>,
    );

  it("says Publish waits while the description is measured", () => {
    expect(render(true)).toContain("publish.send.measuring");
    expect(render(false)).not.toContain("publish.send.measuring");
  });
  it("keeps a polite region for what Publish waits on, there before anything is", () => {
    expect(render(false)).toMatch(/<div[^>]*aria-live="polite"[^>]*><\/div>/);
  });
});
