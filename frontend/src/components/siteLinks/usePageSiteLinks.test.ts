import { describe, expect, it } from "vitest";
import type { Print, SiteLink } from "../../api/prints";
import { pageSiteLinks, withoutRemovedLinks } from "./usePageSiteLinks";

const link = (id: string): SiteLink => ({
  id,
  provider: "printables",
  url: `https://www.printables.com/model/${id}`,
  added_by: "owner",
  created_at: "2026-11-29T12:00:00.000Z",
});

const model = (ids: string[], fields: Partial<Print> = {}): Print => ({
  id: "m",
  name: "Model",
  created_at: "2026-11-29T12:00:00.000Z",
  tags: [],
  plates: [],
  preview_images: [],
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
  site_links: ids.map(link),
  site_link_providers: ids.map(() => "printables"),
  ...fields,
});
const ids = (print: Print | null) => print?.site_links?.map((page) => page.id);

describe("a model's links on its page", () => {
  it("reads a model past the links removed on its page", () => {
    const print = model(["a", "b"]);
    const read = withoutRemovedLinks(print, new Set(["a"]));
    expect([ids(read), read.site_link_providers]).toEqual([["b"], ["printables"]]);
    expect(withoutRemovedLinks(print, new Set(["z"]))).toBe(print);
  });

  it("keeps the links shown when an answer that doesn't change them is older than an addition", () => {
    const links = pageSiteLinks();
    const added = links.withLinks(model(["a"]), model(["a", "b"]));
    // The favourite's answer was built before B was added.
    const favourite = links.other(added, model(["a"], { is_favorite: true }));
    expect([ids(favourite), favourite?.is_favorite]).toEqual([["a", "b"], true]);
    // With nothing shown yet, an answer's links are taken.
    expect(ids(links.other(null, model(["a"])))).toEqual(["a"]);
  });

  it("takes a removal from the model as it's shown, so a link added while it was on its way stays", () => {
    const links = pageSiteLinks();
    // C's addition answered first, while A's removal was still on its way.
    const shown = links.withLinks(model(["a", "b"]), model(["a", "b", "c"]));
    expect(ids(links.remove("a")(shown))).toEqual(["b", "c"]);
    // An answer built before the removal went through doesn't bring A back.
    expect(ids(links.withLinks(shown, model(["a", "b", "c"])))).toEqual(["b", "c"]);
    expect(links.remove("b")(null)).toBeNull();
  });

  it("drops an answer for the model before", () => {
    const links = pageSiteLinks();
    const shown = model(["a"], { id: "next" });
    expect(links.other(shown, model(["b"]))).toBe(shown);
    expect(links.withLinks(shown, model(["b"]))).toBe(shown);
  });
});
