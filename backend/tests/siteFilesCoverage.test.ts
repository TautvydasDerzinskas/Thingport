import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SITE_FILES_COVERAGE } from "../src/import/siteFilesCoverage";
import { MANIFESTS, PROVIDER_IDS } from "../src/providers/index.generated";

// Every provider says how its imports treat a site's other files, and importing.md lists the ones that keep them.

const IMPORTING = fs.readFileSync(path.join(__dirname, "../../docs/features/importing.md"), "utf8");

describe("a site's other files, provider by provider", () => {
  it("has a stance for every provider, and a reason where there's nothing to offer", () => {
    expect(Object.keys(SITE_FILES_COVERAGE).toSorted()).toEqual([...PROVIDER_IDS].toSorted());
    const unexplained = Object.values(SITE_FILES_COVERAGE).filter(
      (stance) => typeof stance === "object" && stance.none.trim().length < 20,
    );
    expect(unexplained).toEqual([]);
  });

  it("names each site that keeps them in importing.md's list, and no other", () => {
    const bullet = IMPORTING.match(/^- \*\*The site's other files\*\*[\s\S]*?(?=\n- |\n\n)/m)?.[0] ?? "";
    expect(bullet).not.toBe("");
    const named = PROVIDER_IDS.filter((id) => bullet.includes(`**${MANIFESTS[id].name}**`));
    const offering = PROVIDER_IDS.filter((id) => SITE_FILES_COVERAGE[id] === "offers");
    expect(named).toEqual(offering);
  });
});
