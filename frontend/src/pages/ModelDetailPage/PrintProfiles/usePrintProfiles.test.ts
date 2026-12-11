import { describe, expect, it } from "vitest";
import type { Print } from "../../../api/prints";
import { profileReadKey } from "./usePrintProfiles";

const model = (plates: string[], fields: Partial<Print> = {}): Print =>
  ({ id: "model", plates: plates.map((id) => ({ id })), ...fields }) as unknown as Print;

describe("following a model's profile read", () => {
  it("follows again when Add files brings a 3MF to read, and not for a later copy saying the same", () => {
    // An STL-only model has nothing to follow.
    const opened = profileReadKey(model(["stl"]));
    expect(opened).toBeNull();
    // Add files' answer: a 3MF waits to be read, so the page starts following.
    const added = profileReadKey(model(["stl", "a"], { profiles_pending: true }));
    expect(added).not.toBeNull();
    expect(added).not.toBe(opened);
    // An edit's answer while it's read, its plates in another order, changes nothing: the read in progress goes on.
    expect(profileReadKey(model(["a", "stl"], { profiles_filling: true }))).toBe(added);
    // Done, and back to nothing.
    expect(profileReadKey(model(["stl", "a"], { profiles_pending: false, profiles_filling: false }))).toBeNull();
  });

  it("follows again for a second 3MF while the page's copy still says the first is pending", () => {
    // The page's copy from when it opened keeps saying pending after its poll has read the first.
    const first = profileReadKey(model(["a"], { profiles_pending: true }));
    const second = profileReadKey(model(["a", "b"], { profiles_pending: true }));
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it("never follows someone else's shared model, or no model", () => {
    expect(
      profileReadKey(model(["a"], { profiles_pending: true, owner: { id: "them" } as Print["owner"] })),
    ).toBeNull();
    expect(profileReadKey(null)).toBeNull();
  });
});
