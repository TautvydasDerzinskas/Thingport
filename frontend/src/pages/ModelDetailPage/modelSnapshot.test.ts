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
