import { describe, expect, it } from "vitest";
import { afterSending, landedAnswers, type Sending } from "./picturesSending";

const picture = (n: number): Sending => ({
  localId: `l${n}`,
  uploadId: `u${n}`,
  file: new File(["x"], `p${n}.png`),
  previewUrl: `blob:${n}`,
  error: null,
});
let ids = 0;
const newId = () => `new${++ids}`;

describe("a batch of pictures once it's sent", () => {
  it("drops the ones stored and keeps one refused, with its reason and a new upload ID", () => {
    const left = afterSending([picture(1), picture(2), picture(3)], ["i1", null, "i3"], null, "Not stored", newId);
    expect(left.map((one) => [one.localId, one.error])).toEqual([["l2", "Not stored"]]);
    expect(left[0].uploadId).not.toBe("u2");
  });

  it("keeps those after the answers with the failure, under their own upload IDs, when a later batch fails", () => {
    const batch = [picture(1), picture(2), picture(3), picture(4)];
    const left = afterSending(batch, ["i1", null], "Network down", "Not stored", newId);
    expect(left.map((one) => [one.localId, one.error])).toEqual([
      ["l2", "Not stored"],
      ["l3", "Network down"],
      ["l4", "Network down"],
    ]);
    expect(left.slice(1).map((one) => one.uploadId)).toEqual(["u3", "u4"]);
  });

  it("drops every picture when the answer couldn't be matched to them and nothing failed", () => {
    expect(afterSending([picture(1), picture(2)], [], null, "Not stored", newId)).toEqual([]);
  });
});

describe("a batch's answers", () => {
  it("keep a refusal as one, and count every picture as stored only when the slots don't match them", () => {
    expect(landedAnswers([null, "i2"], 2)).toEqual([null, "i2"]);
    expect(landedAnswers(undefined, 2)).toEqual(["", ""]);
    expect(landedAnswers(["i1"], 2)).toEqual(["", ""]);
  });
});
