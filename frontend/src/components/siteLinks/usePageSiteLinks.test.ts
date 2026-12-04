import { describe, expect, it } from "vitest";
import type { Print, SiteLink } from "../../api/prints";
import { pageSiteLinks, withLinksAdded, withoutRemovedLinks } from "./usePageSiteLinks";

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

  it("keeps the source shown when an answer that doesn't change it is older than the source's link", () => {
    const links = pageSiteLinks();
    const source = { source_provider: "printables", source_url: "https://www.printables.com/model/1" };
    const linked = links.withSource(model(["a"]), model(["a"], source));
    // The favourite's answer was built before the source was linked.
    const favourite = links.other(linked, model(["a"], { is_favorite: true, source_provider: null, source_url: null }));
    expect(favourite).toMatchObject({ ...source, is_favorite: true });
    // Also on a model whose links haven't come yet.
    const bare = { ...linked!, site_links: undefined };
    expect(links.other(bare, model([], { source_provider: null, source_url: null }))).toMatchObject(source);
  });

  it("keeps the source shown when an addition's answer is older than the source's link", () => {
    const links = pageSiteLinks();
    const source = { source_provider: "printables", source_url: "https://www.printables.com/model/1" };
    // Linking the source took page A out of the links.
    const linked = links.withSource(model(["a", "b"]), model(["b"], source), ["a"]);
    expect([ids(linked), linked?.source_url]).toEqual([["b"], source.source_url]);
    // C's addition was built before the source was linked, and answered after it.
    const added = links.withLinks(linked, model(["b", "c"], { source_provider: null, source_url: null }));
    expect([ids(added), added?.source_provider, added?.source_url]).toEqual([
      ["b", "c"],
      source.source_provider,
      source.source_url,
    ]);
    // With nothing shown yet, an addition's answer is taken as it is.
    expect(links.withLinks(null, model(["c"], source))).toMatchObject(source);
  });

  it("keeps a publish run's link when a newer addition's answer was read before it was saved", () => {
    const links = pageSiteLinks();
    // B's addition answers after a publish run's C was shown, from a read made before C was saved.
    const published = links.withAddedLinks(model(["a"]), "m", [link("c")]);
    const added = links.withLinks(published, model(["a", "b"], { is_favorite: true }));
    expect([ids(added), added?.is_favorite]).toEqual([["a", "b", "c"], true]);
    // A link removed on the page stays out.
    links.remove("c");
    expect(ids(links.withLinks(published, model(["a", "b"])))).toEqual(["a", "b"]);
  });

  it("takes a newer answer's links, so a link removed elsewhere meanwhile goes", () => {
    const links = pageSiteLinks();
    // Another tab linked "a" as the source, which took it out; this page's addition of "b" answered after it.
    expect(ids(links.withLinks(model(["a"]), model(["b"])))).toEqual(["b"]);
    expect(ids(links.withSource(model(["a", "c"]), model(["c"], { source_provider: "printables" })))).toEqual(["c"]);
    // A publish run's link a newer answer has is the model's like any other: one after it that lacks it drops it.
    const published = links.withAddedLinks(model(["a"]), "m", [link("p")]);
    const confirmed = links.withLinks(published, model(["a", "p"]));
    expect(ids(links.withLinks(confirmed, model(["a", "q"])))).toEqual(["a", "q"]);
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

  it("takes only the links, or the source and links, from an answer older than the model shown", () => {
    const links = pageSiteLinks();
    const shown = model(["a"], { name: "Renamed", revision: 5 });
    const added = links.linksFromOlder(shown, model(["a", "b"], { name: "Old", revision: 4 }));
    expect(added).toMatchObject({ name: "Renamed", revision: 5 });
    expect(ids(added)).toEqual(["a", "b"]);
    // A later addition's answer showed "c" first: the older one's list, without it, takes nothing away.
    const later = links.withLinks(added, model(["a", "b", "c"], { revision: 5 }));
    expect(ids(links.linksFromOlder(later, model(["a", "b"], { revision: 4 })))).toEqual(["a", "b", "c"]);
    const linked = links.sourceFromOlder(
      shown,
      model([], {
        name: "Old",
        revision: 4,
        source_provider: "printables",
        source_url: "https://www.printables.com/model/a",
      }),
      ["a"],
    );
    expect(linked).toMatchObject({ name: "Renamed", source_url: "https://www.printables.com/model/a" });
    expect(ids(linked)).toEqual([]);
  });

  it("takes nothing from an older answer read before the last list taken whole, so a link removed elsewhere stays out", () => {
    const links = pageSiteLinks();
    // Another tab removed "a" at 12; this page's later addition answered at 13, its first one's (at 11) came after.
    const shown = links.withLinks(model(["a", "b"], { revision: 10 }), model(["b", "c"], { revision: 13 }));
    expect(ids(links.linksFromOlder(shown, model(["a", "b"], { revision: 11 })))).toEqual(["b", "c"]);
    const source = { source_provider: "printables", source_url: "https://www.printables.com/model/s" };
    const linked = links.sourceFromOlder(shown, model(["a", "b"], { revision: 12, ...source }));
    expect([ids(linked), linked?.source_url]).toEqual([["b", "c"], source.source_url]);
    // A rename at 15 keeps the list shown: an addition's answer at 14, after the list taken, still joins.
    const renamed = links.other(shown, model(["b"], { name: "Renamed", revision: 15 }));
    expect(ids(links.linksFromOlder(renamed, model(["b", "c", "d"], { revision: 14 })))).toEqual(["b", "c", "d"]);
    // A load's list counts too.
    const fresh = pageSiteLinks();
    const loaded = model(["b"], { revision: 13 });
    fresh.loaded(loaded);
    expect(ids(fresh.linksFromOlder(loaded, model(["a", "b"], { revision: 11 })))).toEqual(["b"]);
  });

  it("keeps a publish run's link only for its model, and not once a load has it", () => {
    const links = pageSiteLinks();
    links.withAddedLinks(model(["a"]), "m", [link("p")]);
    // The page moved to another model: its addition's answer doesn't take the first one's link.
    const other = model(["x"], { id: "n" });
    expect(ids(links.withLinks(other, model(["x", "y"], { id: "n" })))).toEqual(["x", "y"]);
    // A load of the first model has the link: removed elsewhere after it, an addition's answer doesn't bring it back.
    links.loaded(model(["a", "p"], { revision: 3 }));
    expect(ids(links.withLinks(model(["a", "p"], { revision: 3 }), model(["a", "b"], { revision: 5 })))).toEqual([
      "a",
      "b",
    ]);
  });

  it("takes a publish run's link an older answer has as saved, so a removal after it stays", () => {
    const links = pageSiteLinks();
    const published = links.withAddedLinks(model(["a"], { revision: 10 }), "m", [link("p")]);
    // A rename at 13 keeps the list; the addition's answer at 12, which has the run's link, comes after it.
    const renamed = links.other(published, model(["a"], { name: "Renamed", revision: 13 }));
    const joined = links.linksFromOlder(renamed, model(["a", "p", "b"], { revision: 12 }));
    expect(ids(joined)).toEqual(["a", "p", "b"]);
    // Another tab removed it at 14: the next addition's answer, without it, is the list.
    expect(ids(links.withLinks(joined, model(["a", "b", "c"], { revision: 15 })))).toEqual(["a", "b", "c"]);
  });

  it("takes an older answer's omissions as well when it's newer than the last list taken whole", () => {
    const links = pageSiteLinks();
    const loaded = model(["a"], { revision: 10 });
    links.loaded(loaded);
    // Another tab removed "a" at 11; this page's addition of "b" answered at 12, after a rename's answer at 13.
    const renamed = links.other(loaded, model(["a"], { name: "Renamed", revision: 13 }));
    expect(ids(links.linksFromOlder(renamed, model(["b"], { revision: 12 })))).toEqual(["b"]);
    const linked = links.sourceFromOlder(renamed, model(["b"], { revision: 12, source_provider: "printables" }));
    expect(ids(linked)).toEqual(["b"]);
  });

  it("keeps a publish run's link on a load that lacks it, as it's kept on an answer", () => {
    const links = pageSiteLinks();
    links.withAddedLinks(model(["a"], { revision: 3 }), "m", [link("p")]);
    // Read before the run saved its link, newer than the model shown for another change.
    expect(ids(links.loaded(model(["a", "b"], { revision: 4 })))).toEqual(["a", "b", "p"]);
    // Not one removed on the page.
    links.remove("p");
    expect(ids(links.loaded(model(["a", "b"], { revision: 5 })))).toEqual(["a", "b"]);
  });

  it("drops a publish run's link once a list read at or after the run's lacks it: removed elsewhere", () => {
    const links = pageSiteLinks();
    // The run's list was read at 12, the model shown at 10.
    links.withAddedLinks(model(["a"], { revision: 10 }), "m", [link("p")], 12);
    // A load read before it, at 11, lacks it: kept.
    expect(ids(links.loaded(model(["a"], { revision: 11 })))).toEqual(["a", "p"]);
    // Another tab removed it at 13: a load at 13 lacks it, and so does every list after.
    expect(ids(links.loaded(model(["a"], { revision: 13 })))).toEqual(["a"]);
    expect(ids(links.withLinks(model(["a"], { revision: 13 }), model(["a", "b"], { revision: 14 })))).toEqual([
      "a",
      "b",
    ]);
  });

  it("takes nothing from a run's list read before the last list taken whole", () => {
    const links = pageSiteLinks();
    // A load at 13 without "p", removed elsewhere; the run's answer, read at 12, comes after it.
    const loaded = model(["a"], { revision: 13 });
    links.loaded(loaded);
    expect(ids(links.withAddedLinks(loaded, "m", [link("p")], 12))).toEqual(["a"]);
    expect(ids(links.loaded(model(["a"], { revision: 14 })))).toEqual(["a"]);
    // One read after it is added.
    expect(ids(links.withAddedLinks(loaded, "m", [link("q")], 15))).toEqual(["a", "q"]);
  });

  it("takes out the run's link a source's link took, when an older server doesn't name it", () => {
    const links = pageSiteLinks();
    const shown = links.withAddedLinks(model(["a"]), "m", [link("p"), { ...link("q"), provider: "thingiverse" }]);
    // An older server: the answer has the source and lacks "p", with nothing named.
    const linked = links.withSource(shown, model(["a", "q"], { source_provider: "printables" }));
    expect(ids(linked)).toEqual(["a", "q"]);
    expect(ids(links.loaded(model(["a", "q"])))).toEqual(["a", "q"]);
  });

  it("drops an answer for the model before", () => {
    const links = pageSiteLinks();
    const shown = model(["a"], { id: "next" });
    expect(links.other(shown, model(["b"]))).toBe(shown);
    expect(links.withLinks(shown, model(["b"]))).toBe(shown);
    expect(links.withSource(shown, model(["b"]))).toBe(shown);
  });
  it("joins a publish run's links to those shown, never taking one away", () => {
    const links = pageSiteLinks();
    const shown = model(["a", "b"]);
    // Another run's answer, from before this one's page was added, comes after it.
    expect(ids(links.withAddedLinks(shown, "m", [link("a")]))).toEqual(["a", "b"]);
    expect(ids(links.withAddedLinks(shown, "m", [link("a"), link("b"), link("c")]))).toEqual(["a", "b", "c"]);
    expect(links.withAddedLinks(shown, "other", [link("c")])).toBe(shown);
    // One removed on the page stays removed.
    links.remove("c");
    expect(ids(links.withAddedLinks(shown, "m", [link("c")]))).toEqual(["a", "b"]);
  });

  it("joins a run's links to a model shown anywhere, so a look answering late with fewer takes none away", () => {
    // A card's model: a look at a run read before its page was saved answers after the one that has it.
    const shown = withLinksAdded(model(["a"]), [link("a"), link("b")]);
    expect(ids(shown)).toEqual(["a", "b"]);
    expect(withLinksAdded(shown, [link("a")])).toBe(shown);
    // Another run's, with its own page but not one shown: that one's added, none taken away.
    expect(ids(withLinksAdded(shown, [link("c")]))).toEqual(["a", "b", "c"]);
    expect(shown.site_link_providers).toEqual(["printables", "printables"]);
  });

  it("keeps a page that became the model's source out of a publish run's links from before", () => {
    const links = pageSiteLinks();
    // "a" is linked as the source: it leaves the links.
    const sourced = links.withSource(model(["a", "b"]), model(["b"], { source_provider: "printables" }), ["a"]);
    expect(ids(sourced)).toEqual(["b"]);
    expect(ids(links.withAddedLinks(sourced, "m", [link("a"), link("b")]))).toEqual(["b"]);
  });

  it("takes out only the links the source's link names, so one of its site added meanwhile stays", () => {
    const links = pageSiteLinks();
    // "c", on the source's site too, was added by a publish run while the link was on its way.
    const shown = links.withAddedLinks(model(["a", "b"]), "m", [link("c")]);
    const sourced = links.withSource(shown, model(["b", "d"], { source_provider: "printables" }), ["a"]);
    expect(ids(sourced)).toEqual(["b", "d", "c"]);
    expect(ids(links.withAddedLinks(sourced, "m", [link("c")]))).toEqual(["b", "d", "c"]);
  });
});
