import { describe, expect, it } from "vitest";
import type { PublishCheck, PublishForm, PublishInput, PublishJob } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import {
  checkId,
  checksByPlate,
  jobStep,
  licensesFor,
  lostRunOf,
  missingByStep,
  openingStep,
  profileStatus,
  sharedLicenses,
  sharedSources,
  siteInput,
  sitePrinters,
  stepsFor,
} from "./publishSteps";

const makerworld: PublishRules = {
  titleMax: 50,
  content: "profiles",
  profileTitleMax: 60,
  minPictures: 3,
  maxPictures: 16,
  profilePictures: 1,
  sources: ["original", "remix"],
  visibilities: ["draft", "private", "public"],
};
const printables: PublishRules = {
  titleMax: 60,
  summaryMax: 120,
  content: "files",
  minPictures: 1,
  maxPictures: 100,
  sources: ["original", "remix", "reupload"],
  remixNote: true,
  aiGenerated: true,
  visibilities: ["draft", "public"],
};

const input = (changes: Partial<PublishInput> = {}): PublishInput => ({
  title: "Coin",
  summary: "",
  description: "",
  tags: [],
  category_id: "103",
  license: "CC-BY-4.0",
  source: "original",
  original_url: null,
  remix_note: "",
  ai_generated: null,
  pictures: ["a", "b", "c"],
  profiles: [{ plate_id: "p1", title: "Euro", pictures: [], printer: null }],
  files: [],
  visibility: "draft",
  ...changes,
});
const form = (changes: Partial<PublishForm> = {}): PublishForm => ({
  provider: "makerworld",
  source_url: null,
  source_licenses: null,
  problems: [],
  options: { categories: [], licenses: ["CC-BY-4.0", "CC-BY-SA-4.0"] },
  profiles: [],
  printer_brand: "bambulab",
  printer_ids: null,
  printer_nozzles: null,
  printer_slicer: "bambustudio",
  files: [
    { id: "p1", kind: "plate", filename: "coin.stl", folder: null, role: "MODEL" },
    { id: "f1", kind: "file", filename: "guide.pdf", folder: null, role: "SUPPORTING" },
  ],
  pictures: [],
  input: input(),
  ...changes,
});
const ready: PublishCheck = { printer: { id: "bambulab-p1s", nozzle: "0.4" }, needs_printer: false, issues: [] };
const NONE = { html: 0, markdown: 0, text: 0, linksTooLong: false };

describe("the publish wizard's steps", () => {
  it("opens on Send when nothing is missing, else on the first step that needs something", () => {
    const steps = stepsFor(makerworld);
    expect(openingStep(steps, missingByStep(form(), input(), makerworld, { p1: ready }))).toBe("send");
    expect(openingStep(steps, missingByStep(form(), input({ pictures: ["a"] }), makerworld, { p1: ready }))).toBe(
      "pictures",
    );
    expect(
      openingStep(steps, missingByStep(form(), input({ license: "", pictures: ["a"] }), makerworld, { p1: ready })),
    ).toBe("details");
  });

  it("names what each step lacks", () => {
    const missing = missingByStep(
      form(),
      input({ title: "x".repeat(51), category_id: null, source: "remix", original_url: "nope" }),
      makerworld,
      { p1: { printer: null, needs_printer: true, issues: [] } },
    );
    expect(missing.details).toEqual(["titleLong", "category", "originalUrl"]);
    expect(missing.profiles).toEqual(["printer"]);
    const sliced = { ...ready, issues: [{ check: "sliced", problem: "sliced", plate: null, fix: null }] };
    expect(missingByStep(form(), input(), makerworld, { p1: sliced }).profiles).toEqual(["cantPublish"]);
    // A check still going holds Publish back.
    expect(missingByStep(form(), input(), makerworld, {}).profiles).toEqual(["checking"]);
  });

  it("asks a site that takes files for its summary, the AI answer, a remix's changes and a file it can print", () => {
    expect(stepsFor(printables)).toEqual(["details", "pictures", "files", "send"]);
    const missing = missingByStep(
      form(),
      input({ source: "remix", original_url: "https://example.com/m/1", files: [{ id: "f1", kind: "file" }] }),
      printables,
      {},
    );
    expect(missing.details).toEqual(["summary", "remixNote", "aiGenerated"]);
    expect(missing.files).toEqual(["files"]);
    expect(missing.profiles).toEqual([]);
    const done = input({ summary: "A coin.", ai_generated: false, files: [{ id: "p1", kind: "plate" }] });
    expect(openingStep(stepsFor(printables), missingByStep(form(), done, printables, {}))).toBe("send");
  });

  it("holds back more tags than the site takes", () => {
    const creality: PublishRules = { ...makerworld, tagsMax: 2 };
    expect(missingByStep(form(), input({ tags: ["a", "b", "c"] }), creality, { p1: ready }).details).toEqual([
      "tagCount",
    ]);
    expect(missingByStep(form(), input({ tags: ["a", "b"] }), creality, { p1: ready }).details).toEqual([]);
    // Counted as the route counts them: a tag there twice, or with spaces round it, is one.
    expect(missingByStep(form(), input({ tags: ["a", "a ", "b"] }), creality, { p1: ready }).details).toEqual([]);
    // A site with no limit takes any number.
    expect(missingByStep(form(), input({ tags: ["a", "b", "c"] }), makerworld, { p1: ready }).details).toEqual([]);
  });

  it("holds back an origin the site doesn't take", () => {
    const reupload = input({ source: "reupload", original_url: "https://example.com/m/1" });
    expect(missingByStep(form(), reupload, makerworld, { p1: ready }).details).toEqual(["source"]);
    expect(missingByStep(form(), reupload, printables, {}).details).not.toContain("source");
  });

  it("uses a profile's check only for the printer it was made for", () => {
    const k1c = { id: "creality-k1c", nozzle: "0.4" };
    const asked = input({ profiles: [{ plate_id: "p1", title: "Euro", pictures: [], printer: null }] });
    const needsOne = { printer: null, needs_printer: true, issues: [] };
    const kept = { [checkId("p1", null)]: needsOne };
    expect(checksByPlate(asked, kept)).toEqual({ p1: needsOne });
    // Its printer picked: the check made before says nothing of it, so the profile waits for its own.
    const picked = input({ profiles: [{ plate_id: "p1", title: "Euro", pictures: [], printer: k1c }] });
    expect(checksByPlate(picked, kept)).toEqual({ p1: undefined });
    expect(missingByStep(form(), picked, makerworld, checksByPlate(picked, kept)).profiles).toEqual(["checking"]);
    expect(checksByPlate(picked, { ...kept, [checkId("p1", k1c)]: ready })).toEqual({ p1: ready });
  });

  it("holds a model from another site to the licences its source allows as each source", () => {
    const imported = form({ source_licenses: { reupload: ["CC-BY-4.0"], remix: ["CC-BY-4.0", "CC-BY-SA-4.0"] } });
    expect(licensesFor(imported, input({ source: "reupload" }))).toEqual(["CC-BY-4.0"]);
    expect(
      missingByStep(
        imported,
        input({ source: "reupload", license: "CC-BY-SA-4.0", original_url: "https://x.y/1" }),
        { ...makerworld, sources: ["original", "remix", "reupload"] },
        { p1: ready },
      ).details,
    ).toEqual(["license"]);
  });

  it("counts a title as it's sent, trimmed, and holds back a tag the site won't take", () => {
    const fits = missingByStep(form(), input({ title: `${"x".repeat(50)}  ` }), makerworld, { p1: ready });
    expect(fits.details).toEqual([]);
    const tags = missingByStep(form(), input({ tags: ["coin", "x".repeat(101)] }), makerworld, { p1: ready });
    expect(tags.details).toEqual(["tagLong"]);
    // A site that takes shorter tags holds back one past its own limit.
    const shortTags = { ...makerworld, tagMax: 30 };
    expect(missingByStep(form(), input({ tags: ["x".repeat(30)] }), shortTags, { p1: ready }).details).toEqual([]);
    expect(missingByStep(form(), input({ tags: ["x".repeat(31)] }), shortTags, { p1: ready }).details).toEqual([
      "tagLong",
    ]);
    // The description up to the route's limit, and not a character past it.
    expect(
      missingByStep(form(), input({ description: "x".repeat(100_000) }), makerworld, { p1: ready }).details,
    ).toEqual([]);
    const long = missingByStep(form(), input({ description: "x".repeat(100_001) }), makerworld, { p1: ready });
    expect(long.details).toEqual(["descriptionLong"]);
  });

  it("holds back a model without a description on a site that won't publish one", () => {
    const voxelshare: PublishRules = { ...makerworld, descriptionRequired: true };
    expect(missingByStep(form(), input({ description: " \n " }), voxelshare, { p1: ready }).details).toEqual([
      "description",
    ]);
    expect(missingByStep(form(), input({ description: "A coin." }), voxelshare, { p1: ready }).details).toEqual([]);
    // Nor with one of only pictures this instance keeps, which don't go there; a picture off the web does.
    const only = "![render](/api/print/x/images/y)\n\n<img src='/api/print/x/images/z'>";
    expect(missingByStep(form(), input({ description: only }), voxelshare, { p1: ready }).details).toEqual([
      "descriptionPicturesOnly",
    ]);
    // Nor, as the server reads it, with one by a definition, raw HTML's tags, or a picture's alt text as its only words.
    for (const nothing of [
      "![p][pic]\n\n[pic]: /api/i",
      "[pic]: </api/i>\n\n![pic]",
      "<img src='https://example.com/p.png'>",
      "<div><script>show()</script><style>p { color: red }</style></div>",
      "<div>\n<!-- a note -->\n</div>",
      "<p>&nbsp;</p>",
      // A `>` in a quoted attribute is the tag's, not words.
      '<div title=">"></div>',
      // Nor a script's end, or a comment, inside an attribute; HTML reads a space without its `;`.
      '<div><script title="</script>"></script></div>',
      "<p>&nbsp</p>",
      "<p>&#160 &#x20</p>",
      "<p>&#000000032; &#x00000000a0;</p>",
      // Nor the mark the server holds code by, nor a title's space.
      "<p>&#xE000;\uE000&#57344</p>",
      "<div><title>&nbsp;</title></div>",
      "<p data-a='>' title = \">\">&nbsp;</p>",
      "- ![Print flat](/api/i)\n\n| ![a](/api/j) |\n| - |",
      "&nbsp;",
      "&#160;&#x20; &ThickSpace;",
    ]) {
      expect(missingByStep(form(), input({ description: nothing }), voxelshare, { p1: ready }).details).toEqual([
        "descriptionPicturesOnly",
      ]);
    }
    for (const kept of [
      `${only} Print flat.`,
      // A raw HTML block's words go, as text.
      "<p>Print flat.</p>",
      "<div>\n<b>Print</b> flat\n</div>",
      "<p>a < b</p>",
      '<p title=">">Print flat.</p>',
      '<p class=a"b>Print flat.</p>',
      '<p title="<!--">Print flat.</p>',
      // What HTML reads as text, tags and all, is words.
      "<div><textarea><b></b></textarea></div>",
      "<div><xmp>&nbsp;</xmp></div>",
      "<div><noscript><b></b></noscript></div>",
      "<div><plaintext></div>",
      // A comment ends at --!> or at once, and an end tag may have attributes.
      "<div><!-->Print flat.</div>",
      "<div><!--->Print flat.</div>",
      "<div><!-- a --!>Print flat.</div>",
      "<div><script></script foo>Print flat.</div>",
      '<div><style></style media=">">Print flat.</div>',
      "<div><title></title x>Print flat.</div>",
      // Markdown reads a reference only with its `;`.
      "&nbsp",
      // A tag that only starts like a script or a style is neither.
      "<div><style-guide>Print flat.</style-guide></div>",
      "<div><scripts>Print flat.</scripts></div>",
      "![render](https://example.com/p.png)",
      "![render](<https://example.com/p.png>)",
      "![p][pic]\n\n[pic]: https://example.com/p.png",
      "| Print flat |\n| - |",
      "- [x] Print flat",
      "`M600`",
      "`&nbsp;`",
      "&amp;",
      "&#0;",
    ]) {
      expect(missingByStep(form(), input({ description: kept }), voxelshare, { p1: ready }).details).toEqual([]);
    }
    expect(missingByStep(form(), input({ description: only }), makerworld, { p1: ready }).details).toEqual([]);
    // Elsewhere it may go without one.
    expect(missingByStep(form(), input({ description: "" }), makerworld, { p1: ready }).details).toEqual([]);
  });

  it("counts a description as the site gets it, once the server has measured it, else as typed", () => {
    const eufymake: PublishRules = { ...makerworld, descriptionMax: 10, descriptionAs: "text" };
    const details = (description: string, measured: { html: number; markdown: number; text: number } | null) =>
      missingByStep(form(), input({ description }), eufymake, { p1: ready }, measured && { ...NONE, ...measured })
        .details;
    // Short as typed, but its links' addresses written out make it long.
    expect(details("[a](b)", { html: 1, markdown: 6, text: 30 })).toEqual(["descriptionLong"]);
    // Long as typed, but short without Markdown's marks.
    expect(details("**a** **b** **c**", { html: 5, markdown: 17, text: 5 })).toEqual([]);
    // Not measured yet: as typed.
    expect(details("x".repeat(11), null)).toEqual(["descriptionLong"]);
    expect(details("x".repeat(10), null)).toEqual([]);
    // A site that doesn't say how it gets one counts it as typed, whatever the server measured.
    const limited: PublishRules = { ...makerworld, descriptionMax: 10 };
    expect(missingByStep(form(), input({ description: "x".repeat(11) }), limited, { p1: ready }, NONE).details).toEqual(
      ["descriptionLong"],
    );
  });

  it("holds back, on every site, a description whose links written out come to more than any site takes", () => {
    const tooLong = { html: 1_000_001, markdown: 20, text: 900_000, linksTooLong: true };
    const eufymake: PublishRules = { ...makerworld, descriptionMax: 10, descriptionAs: "text" };
    for (const rules of [makerworld, eufymake]) {
      const details = missingByStep(form(), input({ description: "[x][a]" }), rules, { p1: ready }, tooLong).details;
      // Not the site's own limit, which a shorter description wouldn't meet either.
      expect(details).toEqual(["descriptionLinksLong"]);
    }
  });

  it("holds a draft back only on the profile it holds, the first", () => {
    const sliced = { ...ready, issues: [{ check: "sliced", problem: "sliced", plate: null, fix: null }] };
    const two = (visibility: PublishInput["visibility"]) =>
      input({
        visibility,
        profiles: [
          { plate_id: "p1", title: "Euro", pictures: [], printer: null },
          { plate_id: "p2", title: "Cent", pictures: [], printer: null },
        ],
      });
    expect(missingByStep(form(), two("draft"), makerworld, { p1: ready, p2: sliced }).profiles).toEqual([]);
    expect(missingByStep(form(), two("private"), makerworld, { p1: ready, p2: sliced }).profiles).toEqual([
      "cantPublish",
    ]);
  });

  it("offers a site's brand's printers, only those it names where it names some, with the nozzles it takes", () => {
    const catalogue = [
      { id: "snapmaker-u1", brand: "snapmaker", nozzles: ["0.4"] },
      { id: "snapmaker-j1", brand: "snapmaker", nozzles: ["0.4", "0.6"] },
      { id: "bambulab-p1s", brand: "bambulab", nozzles: ["0.4"] },
      { id: "ankermake-m5c", brand: "ankermake", nozzles: ["0.2", "0.25", "0.4", "0.6"] },
      { id: "ankermake-mini", brand: "ankermake", nozzles: ["0.25"] },
    ];
    const ids = (changes: Partial<PublishForm>) => sitePrinters(catalogue, form(changes)).map((p) => p.id);
    expect(ids({ printer_brand: "snapmaker" })).toEqual(["snapmaker-u1", "snapmaker-j1"]);
    expect(ids({ printer_brand: "snapmaker", printer_ids: ["snapmaker-u1"] })).toEqual(["snapmaker-u1"]);
    expect(ids({ printer_brand: null })).toEqual([]);
    // A printer left with no nozzle the site takes isn't one to pick.
    expect(
      sitePrinters(catalogue, form({ printer_brand: "ankermake", printer_nozzles: ["0.2", "0.40", "0.6", "0.8"] })),
    ).toEqual([{ id: "ankermake-m5c", brand: "ankermake", nozzles: ["0.2", "0.4", "0.6"] }]);
  });

  it("names a run's step, a further profile's with its numbers", () => {
    const job = (status: Parameters<typeof jobStep>[0]["status"], step: string | null) => ({ status, step });
    expect(jobStep(job("running", "uploading"))).toEqual({ key: "uploading" });
    expect(jobStep(job("running", "reading"))).toEqual({ key: "reading" });
    expect(jobStep(job("reviewing", "sign-in"))).toEqual({ key: "signIn" });
    expect(jobStep(job("queued", "sign-in"))).toEqual({ key: "signIn" });
    expect(jobStep(job("queued", null))).toEqual({ key: "queued" });
    expect(jobStep(job("reviewing", "reviewing"))).toEqual({ key: "reviewing" });
    expect(jobStep(job("running", "profile 2 of 3"))).toEqual({ key: "profile", values: { n: 2, total: 3 } });
    expect(jobStep(job("done", "draft"))).toEqual({ key: "done" });
  });
});

describe("publishing to several sites at once", () => {
  const shared = {
    title: "Coin",
    description: "A coin.",
    tags: ["coin"],
    license: "CC-BY-4.0",
    source: "original" as const,
    original_url: null,
    pictures: Array.from({ length: 12 }, (_, i) => `pic${i}`),
  };

  it("puts the shared answers in each site's, with as many pictures as it takes, the cover first", () => {
    const own = input({ category_id: "12", visibility: "private", pictures: [] });
    const creality: PublishRules = { ...makerworld, maxPictures: 9 };
    expect(siteInput(own, shared, creality)).toMatchObject({
      title: "Coin",
      category_id: "12",
      visibility: "private",
      pictures: shared.pictures.slice(0, 9),
    });
    expect(siteInput(own, shared, makerworld).pictures).toHaveLength(12);
  });

  it("offers the licences and origins every site takes", () => {
    const mw = form({ options: { categories: [], licenses: ["CC-BY-4.0", "CC-BY-SA-4.0", "standard-digital"] } });
    const pr = form({ options: { categories: [], licenses: ["CC-BY-4.0", "CC-BY-NC-4.0"] } });
    expect(
      sharedLicenses([
        { form: mw, input: input() },
        { form: pr, input: input() },
      ]),
    ).toEqual(["CC-BY-4.0"]);
    expect(
      sharedSources([
        { form: mw, rules: makerworld },
        { form: pr, rules: printables },
      ]),
    ).toEqual(["original", "remix"]);
    // A model from another site goes only as what its licence allows on each, never as an original.
    const imported = (licenses: Partial<Record<"remix" | "reupload", string[]>>) =>
      form({ source_url: "https://example.com/m/1", source_licenses: licenses });
    expect(
      sharedSources([
        { form: imported({ remix: ["CC-BY-4.0"], reupload: ["CC-BY-4.0"] }), rules: printables },
        { form: imported({ remix: [], reupload: ["CC-BY-4.0"] }), rules: printables },
      ]),
    ).toEqual(["reupload"]);
  });
});

describe("a start whose answer was lost", () => {
  const run = (id: string, provider: string, status: PublishJob["status"]): PublishJob => ({
    id,
    print_id: "p1",
    provider,
    status,
    step: null,
    visibility: "private",
    error: null,
    url: null,
    created_at: "2026-12-01T10:00:00Z",
    finished_at: null,
  });

  it("is the site's run going, or one new since the dialog opened however it ended; never an older one that ended", () => {
    const seen = new Set(["old", "going"]);
    expect(lostRunOf([run("old", "crealitycloud", "done")], "crealitycloud", seen)).toBeNull();
    expect(lostRunOf([run("going", "crealitycloud", "running")], "crealitycloud", seen)?.id).toBe("going");
    expect(
      lostRunOf([run("new", "crealitycloud", "done"), run("old", "crealitycloud", "done")], "crealitycloud", seen)?.id,
    ).toBe("new");
    expect(lostRunOf([run("new", "nexprint", "done")], "crealitycloud", seen)).toBeNull();
  });
});

describe("a print profile's status", () => {
  const issue = (problem: string, fix: string | null) => ({ check: problem, problem, plate: 1, fix });
  const printer = { id: "bambulab-p1s", nozzle: "0.4" };

  it("is ready when the copy fixes everything without losing anything", () => {
    const check = { ...ready, issues: [issue("other-slicer", "convert"), issue("no-tower-position", "place-tower")] };
    expect(profileStatus(check, null)).toBe("ready");
  });

  it("has a note when a fix loses something", () => {
    expect(profileStatus({ ...ready, issues: [issue("several-filaments", "one-filament")] }, null)).toBe("note");
  });

  it("can't go with what only the slicer can fix, as the sites refuse it", () => {
    const check = { ...ready, issues: [issue("off-bed", null), issue("several-filaments", "one-filament")] };
    expect(profileStatus(check, null)).toBe("cannot");
  });

  it("can't go with a sliced 3MF, whatever else it has", () => {
    const check = { ...ready, needs_printer: true, issues: [issue("sliced", null), issue("other-slicer", "convert")] };
    expect(profileStatus(check, null)).toBe("cannot");
  });

  it("waits for a printer until one is picked, and for its check before that", () => {
    expect(profileStatus(undefined, null)).toBe("checking");
    expect(profileStatus({ ...ready, needs_printer: true }, null)).toBe("printer");
    expect(profileStatus({ ...ready, needs_printer: true }, printer)).toBe("ready");
  });

  it("isn't checking any more once the site's check failed, but keeps a result it already has", () => {
    expect(profileStatus(undefined, null, true)).toBeNull();
    expect(profileStatus(ready, null, true)).toBe("ready");
  });
});
