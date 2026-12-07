import { afterEach, describe, expect, it, vi } from "vitest";
import { PrintApiError, printsApi, type Print } from "../../../api/prints";
import {
  afterSending,
  dropUnsent,
  isPictureFile,
  landedAnswers,
  removePicture,
  uploadingNow,
  type Sending,
} from "./picturesSending";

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

describe("which files are pictures", () => {
  it("goes by the type, or by the name where the browser gave no type, as the server does", () => {
    expect(isPictureFile(new File(["x"], "photo", { type: "image/png" }))).toBe(true);
    expect(isPictureFile(new File(["x"], "Photo.JPEG"))).toBe(true);
    expect(isPictureFile(new File(["x"], "scan.bmp"))).toBe(true);
    expect(isPictureFile(new File(["x"], "guide.pdf"))).toBe(false);
    expect(isPictureFile(new File(["x"], "part.stl", { type: "model/stl" }))).toBe(false);
    // A type, when the browser gives one, says what it is, whatever the name.
    expect(isPictureFile(new File(["x"], "photo.png", { type: "application/pdf" }))).toBe(false);
    // One the browser doesn't know says nothing, so the name does.
    expect(isPictureFile(new File(["x"], "photo.png", { type: "application/octet-stream" }))).toBe(true);
    expect(isPictureFile(new File(["x"], "guide.pdf", { type: "application/octet-stream" }))).toBe(false);
  });
});

describe("whether pictures are being sent", () => {
  it("is while one has no error, not once each has landed or waits to be tried again", () => {
    expect(uploadingNow([])).toBe(false);
    expect(uploadingNow([{ ...picture(1), error: "Didn't upload" }])).toBe(false);
    expect(
      uploadingNow([
        { ...picture(1), error: "Didn't upload" },
        { ...picture(2), error: null },
      ]),
    ).toBe(true);
  });
});

describe("letting go of a picture", () => {
  afterEach(() => vi.restoreAllMocks());
  const after = { print: { id: "p1", title: "After" } as Print };
  const now = { id: "p1", title: "Read again" } as Print;
  const receipts = (results: { upload_id: string; image_id: string | null }[]) =>
    vi.spyOn(printsApi, "getPreviewUploadResults").mockResolvedValue({ print: now, upload_results: results });

  it("removes one already gone as the gallery the server has now, so trying again never sticks", async () => {
    vi.spyOn(printsApi, "deletePreviewImage").mockRejectedValue(
      new PrintApiError("Preview image not found", 404, null),
    );
    vi.spyOn(printsApi, "get").mockResolvedValue(now);
    expect(await removePicture("p1", "i1")).toEqual({ print: now });
    // Any other failure is told.
    vi.spyOn(printsApi, "deletePreviewImage").mockRejectedValue(new PrintApiError("Down", 503, null));
    await expect(removePicture("p1", "i1")).rejects.toThrow("Down");
  });

  it("removes one whose answer was lost from the gallery too, when its receipt says it was saved", async () => {
    receipts([{ upload_id: "u1", image_id: "i1" }]);
    const remove = vi.spyOn(printsApi, "deletePreviewImage").mockResolvedValue(after);
    expect(await dropUnsent("p1", { uploadId: "u1" })).toBe(after);
    expect(remove).toHaveBeenCalledWith("p1", "i1");
  });

  it("only lets go of one never saved, and is told when its receipt can't be read", async () => {
    receipts([]);
    const remove = vi.spyOn(printsApi, "deletePreviewImage");
    expect(await dropUnsent("p1", { uploadId: "u1" })).toEqual({ print: now, upload_results: [] });
    vi.spyOn(printsApi, "getPreviewUploadResults").mockResolvedValue(null);
    expect(await dropUnsent("p1", { uploadId: "u1" })).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    vi.spyOn(printsApi, "getPreviewUploadResults").mockRejectedValue(new Error("offline"));
    await expect(dropUnsent("p1", { uploadId: "u1" })).rejects.toThrow("offline");
  });
});
