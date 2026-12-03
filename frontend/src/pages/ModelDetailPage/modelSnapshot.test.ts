import { describe, expect, it } from "vitest";
import type { Print } from "../../api/prints";
import { modelSnapshot } from "./modelSnapshot";

const model = (revision: number | undefined, fields: Partial<Print> = {}): Print => ({
  id: "m",
  revision,
  name: "Model",
  created_at: "2026-12-02T12:00:00.000Z",
  tags: [],
  plates: [],
  preview_images: [],
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
  ...fields,
});

describe("the model page's snapshot", () => {
  it("never shows an older snapshot: a slow answer can't put back a name another answer changed", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(3, { name: "Old" }), snapshot.mark());
    snapshot.answer(model(5, { name: "Renamed" }));
    snapshot.answer(model(4, { name: "Old" }));
    expect(snapshot.get()?.name).toBe("Renamed");
    snapshot.answer(model(5, { name: "Renamed", view_count: 1 }));
    expect(snapshot.get()?.view_count).toBe(1);
  });

  it("drops a load at an equal revision sent before a change made on the page, as a publish run's links are", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(4), snapshot.mark());
    const sent = snapshot.mark();
    snapshot.edit((shown) => shown && { ...shown, site_links: [] });
    snapshot.loaded(model(4, { view_count: 2 }), sent);
    expect(snapshot.get()).toMatchObject({ site_links: [], view_count: 0 });
    // One sent after it is taken.
    snapshot.loaded(model(4, { view_count: 2 }), snapshot.mark());
    expect(snapshot.get()?.view_count).toBe(2);
  });

  it("drops a load at an equal revision when an answer landed while it was out: a slow load can't put back a star", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(2), snapshot.mark());
    const sent = snapshot.mark();
    snapshot.answer(model(3, { is_favorite: true }));
    // Read before the star, by the time it lands at the same revision: a counter moved, nothing else.
    snapshot.loaded(model(3, { is_favorite: false, view_count: 9 }), sent);
    expect(snapshot.get()).toMatchObject({ is_favorite: true, view_count: 0 });
    // One sent after it is taken.
    snapshot.loaded(model(3, { is_favorite: true, view_count: 9 }), snapshot.mark());
    expect(snapshot.get()?.view_count).toBe(9);
  });

  it("takes from an older answer only what it's told to, as an addition's links", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(4, { name: "New" }), snapshot.mark());
    snapshot.answer(model(3, { name: "Old", source_url: "https://example.com/m" }), undefined, (shown, answer) =>
      shown ? { ...shown, source_url: answer.source_url } : shown,
    );
    expect(snapshot.get()).toMatchObject({ name: "New", source_url: "https://example.com/m" });
  });

  it("shows the next model's load over the last one's, whatever their revisions", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(9), snapshot.mark());
    snapshot.loaded(model(1, { id: "other" }), snapshot.mark());
    expect(snapshot.get()?.id).toBe("other");
  });

  it("takes every answer from a server before revisions", () => {
    const snapshot = modelSnapshot();
    snapshot.loaded(model(undefined, { name: "A" }), snapshot.mark());
    snapshot.answer(model(undefined, { name: "B" }));
    expect(snapshot.get()?.name).toBe("B");
  });

  it("keeps a licence read on its own over an answer read before it, and takes the rest of that answer", () => {
    const snapshot = modelSnapshot();
    const license = { id: "cc-by-4.0" } as unknown as NonNullable<Print["license"]>;
    const fields = ["license", "license_pending"] as const;
    snapshot.loaded(model(10, { license: null, license_pending: true }), snapshot.mark());
    snapshot.edit((shown) => shown && { ...shown, license, license_pending: false }, {
      printId: "m",
      fields,
      revision: 12,
    });
    // A read below the revision shown is older than what's shown: dropped, and nothing kept for it.
    snapshot.edit((shown) => shown && { ...shown, license: null }, { printId: "m", fields, revision: 9 });
    expect(snapshot.get()?.license).toEqual(license);
    // A star read before the licence was, by the time it lands.
    snapshot.answer(model(11, { is_favorite: true, license: null, license_pending: true }));
    expect(snapshot.get()).toMatchObject({ revision: 11, is_favorite: true, license, license_pending: false });
    snapshot.loaded(model(11, { is_favorite: true, license: null, license_pending: true }), snapshot.mark());
    expect(snapshot.get()).toMatchObject({ license, license_pending: false });
    // One read with it or after is taken whole.
    snapshot.answer(model(12, { license: null, license_pending: false }));
    expect(snapshot.get()?.license).toBeNull();
    // Another model's own licence fields are its own, whatever its revision.
    snapshot.loaded(model(3, { id: "other", license_pending: true }), snapshot.mark());
    snapshot.answer(model(4, { id: "other", license_pending: true }));
    expect(snapshot.get()).toMatchObject({ id: "other", license_pending: true });
  });

  it("tells its listeners when what it shows changes, and not otherwise", () => {
    const snapshot = modelSnapshot();
    let told = 0;
    const stop = snapshot.subscribe(() => (told += 1));
    snapshot.loaded(model(1), snapshot.mark());
    snapshot.answer(model(0));
    snapshot.edit((shown) => shown);
    stop();
    snapshot.answer(model(2));
    expect(told).toBe(1);
  });
});
