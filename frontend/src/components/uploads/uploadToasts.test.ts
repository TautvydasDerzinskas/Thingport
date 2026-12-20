import i18next from "i18next";
import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en.json";
import type { Print } from "../../api/prints";
import { addUploadResult, newUploadTally, uploadToasts } from "./uploadToasts";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", defaultNS: "app", resources: { en: { app: en.app } } });
const print: Print = {
  id: "p1",
  name: "Frog",
  title: "",
  tags: [],
  created_at: "2026-12-01T00:00:00.000Z",
  plates: [],
  preview_images: [],
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
};

describe("the toasts an upload ends with", () => {
  it("names what came in, then in one toast what wasn't added, then what failed", () => {
    const toasts = uploadToasts({ uploaded: 1, prints: [print], refused: ["Guide.pdf"], failed: ["b.stl"] }, i18n.t);
    expect(toasts.map((toast) => [toast.message, toast.severity])).toEqual([
      ['Uploaded "Frog"', undefined],
      ["Guide.pdf wasn't added: it needs a model to go with", "warning"],
      ["Failed to upload: b.stl", "error"],
    ]);
  });

  it("keeps each that names files on screen its whole time, though the next is waiting", () => {
    const toasts = uploadToasts({ uploaded: 1, prints: [print], refused: ["Guide.pdf"], failed: ["b.stl"] }, i18n.t);
    expect(toasts.map((toast) => [toast.keep ?? false, toast.autoHideMs])).toEqual([
      [false, undefined],
      [true, 10_000],
      [true, 10_000],
    ]);
  });

  it("names every file that wasn't added together", () => {
    const [toast] = uploadToasts({ uploaded: 0, prints: [], refused: ["a.png", "b.pdf"], failed: [] }, i18n.t);
    expect(toast.message).toBe("a.png, b.pdf weren't added: they need a model to go with");
  });

  it("names an archive whose import couldn't be followed, so it isn't uploaded twice", () => {
    const tally = newUploadTally();
    addUploadResult(tally, { uploaded: 0, failed: [], unchecked: ["kit.zip"] });
    const [toast] = uploadToasts(tally, i18n.t);
    expect([toast.message, toast.severity, toast.keep]).toEqual([
      "Couldn't tell whether kit.zip was imported: check your models before uploading it again",
      "info",
      true,
    ]);
  });
});

describe("an upload's tally", () => {
  it("leaves a refused file out of the batch's summary, which names only the models made and the files that failed", () => {
    const tally = newUploadTally();
    addUploadResult(tally, { uploaded: 1, prints: [print], refused: ["Guide.pdf"], failed: ["b.stl"], batched: true });
    expect([tally.batchPrintIds, tally.batchFailed, tally.refused]).toEqual([["p1"], ["b.stl"], ["Guide.pdf"]]);
  });

  it("sends no summary for results that notified by themselves", () => {
    const tally = newUploadTally();
    addUploadResult(tally, { uploaded: 1, prints: [print], failed: [] });
    expect([tally.batched, tally.uploaded, tally.batchPrintIds]).toEqual([false, 1, []]);
  });
});
