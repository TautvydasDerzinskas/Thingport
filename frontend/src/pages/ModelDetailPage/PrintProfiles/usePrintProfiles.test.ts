import { describe, expect, it } from "vitest";
import type { Print } from "../../../api/prints";
import { profileReadKey } from "./usePrintProfiles";

const model = (fields: Partial<Print> = {}): Print => ({ id: "model", plates: [], ...fields }) as unknown as Print;

describe("following a model's profile read", () => {
  it("follows again when Add files brings a 3MF to read, and not for a later copy saying the same", () => {
    // An STL-only model has nothing to follow.
    const opened = profileReadKey(model());
    expect(opened).toBeNull();
    // Add files' answer: a 3MF waits to be read, so the page starts following.
    const added = profileReadKey(model({ profiles_pending: true }));
    expect(added).toBe("model");
    expect(added).not.toBe(opened);
    // An edit's answer while it's read changes nothing, so the read in progress goes on.
    expect(profileReadKey(model({ profiles_filling: true }))).toBe(added);
    // Done, and back to nothing.
    expect(profileReadKey(model({ profiles_pending: false, profiles_filling: false }))).toBeNull();
  });

  it("never follows someone else's shared model, or no model", () => {
    expect(profileReadKey(model({ profiles_pending: true, owner: { id: "them" } as Print["owner"] }))).toBeNull();
    expect(profileReadKey(null)).toBeNull();
  });
});
