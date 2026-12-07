import { describe, expect, it } from "vitest";
import type { Author } from "../../api/authors";
import { authorFields, authorPatch, savedFields, withAuthor } from "./authorPatch";

const stored = { name: "Site name", bio: "Site bio", links: ["https://example.com/a b"] };

describe("authorPatch", () => {
  it("sends only what changed, and saves a name past a stored link the form wouldn't take", () => {
    expect(authorPatch(stored, { ...stored, name: " Fixed name " })).toEqual({
      patch: { name: "Fixed name" },
      savable: true,
    });
  });

  it("leaves a stored link without its scheme alone on a name-only edit", () => {
    const imported = { ...stored, links: ["example.com/shop"] };
    expect(authorPatch(imported, { ...imported, name: "Fixed name" }).patch).toEqual({ name: "Fixed name" });
  });

  it("won't save a changed link that isn't a web address", () => {
    expect(authorPatch(stored, { ...stored, links: ["javascript:alert(1)"] }).savable).toBe(false);
    expect(authorPatch(stored, { ...stored, links: ["example.com/shop"] })).toEqual({
      patch: { links: ["https://example.com/shop"] },
      savable: true,
    });
  });

  it("clears an emptied field, and has nothing to save when nothing changed", () => {
    expect(authorPatch(stored, { ...stored, bio: "  " }).patch).toEqual({ bio: null });
    // A blank slot added is no change: there's nothing to send.
    expect(authorPatch(stored, { ...stored, links: ["https://example.com/a b", " "] })).toEqual({
      patch: {},
      savable: false,
    });
  });
});

describe("savedFields", () => {
  it("counts the links saved as the fields showed them, so a link left without its scheme isn't unsaved after", () => {
    const initial = { ...stored, links: ["example.com/shop"] };
    const draft = { ...initial, links: ["example.com/shop", "example.org"] };
    const { patch } = authorPatch(initial, draft);
    expect(patch.links).toEqual(["https://example.com/shop", "https://example.org"]);
    expect(authorPatch(savedFields(initial, patch, draft), draft).patch).toEqual({});
  });

  it("keeps what wasn't sent, as after a Retry, which sends nothing", () => {
    const draft = { ...stored, name: "Typed since" };
    expect(savedFields(stored, {}, draft)).toEqual(stored);
  });
});

describe("authorFields", () => {
  it("starts the bio from what the page shows: the site's translation where there's no bio of its own", () => {
    const author = { name: null, bio: "", bio_translated: "Translated bio", links: [] };
    expect(authorFields(author)).toEqual({ name: "", bio: "Translated bio", links: [] });
    expect(authorFields({ ...author, bio: "Own bio" }).bio).toBe("Own bio");
    expect(authorFields({ ...author, bio_translated: null }).bio).toBe("");
  });

  it("leaves their page on the site out of the links, however the import wrote it, and keeps the others", () => {
    const author = {
      name: null,
      bio: null,
      bio_translated: null,
      links: ["printables.com/@maker", "https://shop.example.com/maker", "https://PRINTABLES.com/@maker"],
      profile_url: "https://printables.com/@maker",
    };
    expect(authorFields(author).links).toEqual(["https://shop.example.com/maker"]);
    expect(authorFields({ ...author, profile_url: null }).links).toEqual(author.links);
  });
});

describe("authorPatch's links", () => {
  it("sees an imported link with a line break, split in two, as a change", () => {
    const joined = { ...stored, links: ["https://example.com/a\nhttps://example.com/b"] };
    const split = { ...joined, links: ["https://example.com/a", "https://example.com/b"] };
    expect(authorPatch(joined, split)).toEqual({ patch: { links: split.links }, savable: true });
  });
});

describe("withAuthor", () => {
  const author = (id: string, name: string): Author => ({
    id,
    provider: "makerworld",
    external_id: id,
    name,
    handle: null,
    bio: null,
    bio_translated: null,
    links: [],
    profile_url: null,
    avatar_url: null,
    background_url: null,
    is_linked: false,
    version: 1,
    created_at: "2026-12-01T00:00:00.000Z",
  });

  it("puts a saved name on the cards of that author's models, and leaves the others and their own flag be", () => {
    const items = [
      { id: "m1", author: author("a", "Old name") },
      { id: "m2", author: author("b", "Someone else") },
      { id: "m3", author: null },
    ];
    const saved = { ...author("a", "New name"), is_linked: true };
    const next = withAuthor(items, saved);
    expect(next.map((item) => item.author?.name)).toEqual(["New name", "Someone else", undefined]);
    expect(next[0].author?.is_linked).toBe(false);
    expect(next[1]).toBe(items[1]);
  });
});
