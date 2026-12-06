import { describe, expect, it } from "vitest";
import type { Author } from "../../api/authors";
import { latestAuthor, withNewerEmbedded } from "./latestAuthor";

const author = (id: string, name: string, updated_at: string): Author => ({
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
  updated_at,
});

describe("latestAuthor", () => {
  const saved = author("a", "Renamed", "2026-12-06T20:00:01.000Z");
  const before = author("a", "Old name", "2026-12-06T20:00:00.000Z");

  it("keeps a save over a read that captured the author before it, whichever came last", () => {
    expect(latestAuthor(saved, before)).toBe(saved);
    expect(latestAuthor(before, saved)).toBe(saved);
  });

  it("takes a copy as new as the one shown, and any copy of another author", () => {
    const same = author("a", "Renamed", saved.updated_at);
    expect(latestAuthor(saved, same)).toBe(same);
    const other = author("b", "Someone else", "2020-01-01T00:00:00.000Z");
    expect(latestAuthor(saved, other)).toBe(other);
    expect(latestAuthor(null, before)).toBe(before);
  });

  it("takes whether they're claimed only from a copy that saw it later, whatever the author's own time", () => {
    const claimed = { ...saved, is_linked: true };
    const staleRead = author("a", "Renamed", saved.updated_at);
    expect(latestAuthor(claimed, staleRead, false)).toEqual(claimed);
    expect(latestAuthor(claimed, staleRead, true)).toBe(staleRead);
    const newerProfile = author("a", "Renamed again", "2026-12-06T20:00:09.000Z");
    expect(latestAuthor(claimed, newerProfile, false)).toEqual({ ...newerProfile, is_linked: true });
    expect(latestAuthor(staleRead, claimed, true)).toBe(claimed);
  });
});

describe("withNewerEmbedded", () => {
  const shown = { ...author("a", "Read name", "2026-12-06T20:00:00.000Z"), is_linked: true };

  it("takes a later copy a model carries, keeping whether they're claimed", () => {
    const later = author("a", "Saved since", "2026-12-06T20:00:05.000Z");
    const result = withNewerEmbedded(shown, [{ author: null }, { author: later }]);
    expect(result).toEqual({ ...later, is_linked: true });
  });

  it("keeps the author shown over an older or same-time copy, and over other authors' copies", () => {
    const older = author("a", "Old", "2026-12-06T19:00:00.000Z");
    const same = author("a", "Read name", shown.updated_at);
    const other = author("b", "Other", "2027-01-01T00:00:00.000Z");
    expect(withNewerEmbedded(shown, [{ author: older }, { author: same }, { author: other }])).toBe(shown);
    expect(withNewerEmbedded(null, [{ author: older }])).toBeNull();
  });
});
