import { describe, expect, it } from "vitest";
import type { PublishCheck, PublishInput } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { jobStep, missingByStep, openingStep } from "./publishSteps";

const rules: PublishRules = {
  titleMax: 50,
  profileTitleMax: 60,
  minPictures: 3,
  maxPictures: 16,
  profilePictures: 1,
  sources: ["original", "remix"],
  visibilities: ["draft", "private", "public"],
};

const input = (changes: Partial<PublishInput> = {}): PublishInput => ({
  title: "Coin",
  description: "",
  tags: [],
  category_id: "103",
  license: "CC-BY-4.0",
  source: "original",
  original_url: null,
  pictures: ["a", "b", "c"],
  profiles: [{ plate_id: "p1", title: "Euro", pictures: [], printer: null }],
  visibility: "draft",
  ...changes,
});
const ready: PublishCheck = { printer: { id: "bambulab-p1s", nozzle: "0.4" }, needs_printer: false, issues: [] };

describe("the publish wizard's steps", () => {
  it("opens on Send when nothing is missing, else on the first step that needs something", () => {
    expect(openingStep(missingByStep(input(), rules, { p1: ready }))).toBe("send");
    expect(openingStep(missingByStep(input({ pictures: ["a"] }), rules, { p1: ready }))).toBe("pictures");
    expect(openingStep(missingByStep(input({ license: "", pictures: ["a"] }), rules, { p1: ready }))).toBe("details");
  });

  it("names what each step lacks", () => {
    const missing = missingByStep(
      input({ title: "x".repeat(51), category_id: null, source: "remix", original_url: "nope" }),
      rules,
      { p1: { printer: null, needs_printer: true, issues: [] } },
    );
    expect(missing.details).toEqual(["titleLong", "category", "originalUrl"]);
    expect(missing.profiles).toEqual(["printer"]);
    expect(
      missingByStep(input(), rules, {
        p1: { ...ready, issues: [{ check: "sliced", problem: "sliced", plate: null, fix: null }] },
      }).profiles,
    ).toEqual(["cantPublish"]);
    // A check still going holds Publish back.
    expect(missingByStep(input(), rules, {}).profiles).toEqual(["checking"]);
  });

  it("counts a title as it's sent, trimmed, and holds back a tag the site won't take", () => {
    const fits = missingByStep(input({ title: `${"x".repeat(50)}  ` }), rules, { p1: ready });
    expect(fits.details).toEqual([]);
    const tags = missingByStep(input({ tags: ["coin", "x".repeat(101)] }), rules, { p1: ready });
    expect(tags.details).toEqual(["tagLong"]);
    // The description up to the route's limit, and not a character past it.
    expect(missingByStep(input({ description: "x".repeat(100_000) }), rules, { p1: ready }).details).toEqual([]);
    const long = missingByStep(input({ description: "x".repeat(100_001) }), rules, { p1: ready });
    expect(long.details).toEqual(["descriptionLong"]);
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
    expect(missingByStep(two("draft"), rules, { p1: ready, p2: sliced }).profiles).toEqual([]);
    expect(missingByStep(two("private"), rules, { p1: ready, p2: sliced }).profiles).toEqual(["cantPublish"]);
  });

  it("names a run's step, a further profile's with its numbers", () => {
    const job = (status: Parameters<typeof jobStep>[0]["status"], step: string | null) => ({ status, step });
    expect(jobStep(job("running", "uploading"))).toEqual({ key: "uploading" });
    expect(jobStep(job("reviewing", "reviewing"))).toEqual({ key: "reviewing" });
    expect(jobStep(job("running", "profile 2 of 3"))).toEqual({ key: "profile", values: { n: 2, total: 3 } });
    expect(jobStep(job("done", "draft"))).toEqual({ key: "done" });
  });
});
