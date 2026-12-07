import { describe, expect, it } from "vitest";
import type { Author } from "../../api/authors";
import { claimKnown, claimSeenRow, laterRow, latestAuthor, newestEmbedded, withNewerEmbedded } from "./latestAuthor";

const author = (id: string, name: string, version: number, createdAt = "2026-12-01T00:00:00.000Z"): Author => ({
  id,
  provider: "printables",
  external_id: id,
  name,
  handle: null,
  bio: null,
  bio_translated: null,
  links: [],
  avatar_url: null,
  background_url: null,
  is_linked: false,
  profile_url: null,
  version,
  created_at: createdAt,
});

describe("latestAuthor", () => {
  const saved = author("a", "Renamed", 2);
  const before = author("a", "Old name", 1);

  it("keeps a save over a read that captured the author before it, whichever came last", () => {
    expect(latestAuthor(saved, before)).toBe(saved);
    expect(latestAuthor(before, saved)).toBe(saved);
  });

  it("takes a copy as new as the one shown, and any copy of another author", () => {
    const same = author("a", "Renamed", 2);
    expect(latestAuthor(saved, same)).toBe(same);
    const other = author("b", "Someone else", 0);
    expect(latestAuthor(saved, other)).toBe(other);
    expect(latestAuthor(null, before)).toBe(before);
  });

  it("takes whether they're claimed only from a copy that saw it later, whatever the author's version", () => {
    const claimed = { ...saved, is_linked: true };
    const staleRead = author("a", "Renamed", 2);
    expect(latestAuthor(claimed, staleRead, false)).toEqual(claimed);
    expect(latestAuthor(claimed, staleRead, true)).toBe(staleRead);
    const newerProfile = author("a", "Renamed again", 5);
    expect(latestAuthor(claimed, newerProfile, false)).toEqual({ ...newerProfile, is_linked: true });
    expect(latestAuthor(staleRead, claimed, true)).toBe(claimed);
  });
});

describe("an author deleted and imported again", () => {
  // Their last model lost them and the row went; an import made it again, its version counted from 0.
  const before = author("a", "Before", 8);
  const again = author("a", "Imported again", 1, "2026-12-02T00:00:00.000Z");

  it("is shown over the copy from before, whatever the versions say, and never the other way round", () => {
    expect(latestAuthor(before, again)).toBe(again);
    expect(latestAuthor(again, before)).toBe(again);
  });

  it("isn't shown claimed for the claim the row from before had: it went with that row", () => {
    const claimedBefore = { ...before, is_linked: true };
    expect(latestAuthor(claimedBefore, again, false)).toBe(again);
    expect(withNewerEmbedded(claimedBefore, [{ author: again }])).toEqual({ ...again, is_linked: false });
  });

  it("has a claim the page doesn't know until the new row is read from the author's own endpoints", () => {
    const shown = withNewerEmbedded({ ...before, is_linked: true }, [{ author: again }])!;
    expect(claimKnown(shown, before.created_at)).toBe(false);
    // The read that follows is of the new row; one answered before it, of the row from before, doesn't count.
    const read = laterRow(before.created_at, again.created_at);
    expect(claimKnown(shown, read)).toBe(true);
    expect(laterRow(again.created_at, before.created_at)).toBe(again.created_at);
  });

  it("stays unknown after a save's answer for the new row, whose claim the page doesn't take", () => {
    const row = claimSeenRow(before.created_at, again, false);
    expect(claimKnown(again, row)).toBe(false);
    expect(claimKnown(again, claimSeenRow(row, again, true))).toBe(true);
  });

  it("counts as known before any read, and for an older backend's copies, which can't say their row", () => {
    expect(claimKnown(again, undefined)).toBe(true);
    expect(claimKnown({ version: 1 }, before.created_at)).toBe(true);
    expect(laterRow(undefined, again.created_at)).toBe(again.created_at);
  });

  it("comes through a model list's copy too", () => {
    expect(withNewerEmbedded(before, [{ author: again }])).toEqual(again);
    expect(newestEmbedded(before, "a", [{ author: again }])).toBe(again);
    expect(newestEmbedded(again, "a", [{ author: before }])).toBe(again);
  });
});

describe("copies from an older backend, which sends neither version nor created_at", () => {
  const older = (name: string): Author => {
    const { version: _version, created_at: _createdAt, ...rest } = author("a", name, 0);
    return rest;
  };

  it("are shown in the order they come, so a later read still replaces the one shown", () => {
    const first = older("First");
    const second = older("Second");
    expect(latestAuthor(first, second)).toBe(second);
  });

  it("replace it from a model's copy that comes later too, a favourite's answer after a rename included", () => {
    const shown = { ...older("Before the rename"), is_linked: true };
    const renamed = older("Renamed");
    expect(withNewerEmbedded(shown, [{ author: renamed }])).toEqual({ ...renamed, is_linked: true });
    expect(newestEmbedded(shown, "a", [{ author: renamed }])).toBe(renamed);
  });

  it("don't let a model's copy kept from an earlier list take the place of a fresh read", () => {
    const fresh = older("Read just now");
    const kept = older("From an earlier list");
    expect(withNewerEmbedded(fresh, [{ author: kept }], false)).toBe(fresh);
  });
});

describe("withNewerEmbedded", () => {
  const shown = { ...author("a", "Read name", 1), is_linked: true };

  it("takes a later copy a model carries, keeping whether they're claimed", () => {
    const later = author("a", "Saved since", 3);
    const result = withNewerEmbedded(shown, [{ author: null }, { author: later }]);
    expect(result).toEqual({ ...later, is_linked: true });
  });

  it("keeps the author shown over an older or same-version copy, and over other authors' copies", () => {
    const older = author("a", "Old", 0);
    const same = author("a", "Read name", 1);
    const other = author("b", "Other", 9);
    expect(withNewerEmbedded(shown, [{ author: older }, { author: same }, { author: other }])).toBe(shown);
    expect(withNewerEmbedded(null, [{ author: older }])).toBeNull();
  });
});

describe("newestEmbedded", () => {
  it("keeps the newest copy of the author the models carry, for a read that comes after them", () => {
    const kept = author("a", "Kept", 2);
    const newer = author("a", "Newer", 4);
    expect(newestEmbedded(kept, "a", [{ author: author("a", "Older", 1) }, { author: newer }, { author: null }])).toBe(
      newer,
    );
    expect(newestEmbedded(kept, "a", [{ author: author("b", "Other", 9) }])).toBe(kept);
  });

  it("drops a copy kept for another author", () => {
    expect(newestEmbedded(author("b", "Other", 9), "a", [])).toBeNull();
  });
});
