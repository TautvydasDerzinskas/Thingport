import { describe, expect, it, vi } from "vitest";
import { PrintApiError, type PreviewImage, type Print } from "../../api/prints";
import {
  isPendingPreviewImage,
  movePreviewImage,
  previewImageNeighbourIndex,
  reconcilePreviewUploads,
  savePreviewRemovals,
  savePreviewUploads,
  type ImageItem,
  type PreviewSaveApi,
} from "./previewImageSave";

const pendingImage = (id: string): Extract<ImageItem, { kind: "new" }> => ({
  kind: "new",
  localId: id,
  file: new File(["image"], `${id}.png`),
  previewUrl: `blob:${id}`,
});

const storedImage = (id: string, position: number): PreviewImage => ({
  id,
  position,
  url: `/${id}.jpg`,
});

describe("reconcilePreviewUploads", () => {
  it("leaves every submitted row unconfirmed if a legacy response skipped an image", () => {
    const existing = storedImage("existing", 0);
    const items: ImageItem[] = [
      pendingImage("skipped"),
      { kind: "existing", id: existing.id, url: existing.url },
      pendingImage("accepted"),
    ];

    expect(reconcilePreviewUploads(items, [existing, storedImage("accepted-id", 1)])).toEqual([
      { kind: "unconfirmed", localId: "skipped", previewUrl: "blob:skipped" },
      items[1],
      { kind: "unconfirmed", localId: "accepted", previewUrl: "blob:accepted" },
    ]);
  });

  it("leaves legacy rows unconfirmed even when a concurrent upload makes the counts match", () => {
    const items = [pendingImage("skipped"), pendingImage("accepted")];
    const current = [storedImage("other-upload", 0), storedImage("accepted-id", 1)];

    expect(reconcilePreviewUploads(items, current)).toEqual([
      { kind: "unconfirmed", localId: "skipped", previewUrl: "blob:skipped" },
      { kind: "unconfirmed", localId: "accepted", previewUrl: "blob:accepted" },
    ]);
  });

  it("uses the request-specific slots to associate images after an explicit skip", () => {
    const items = [pendingImage("skipped"), pendingImage("accepted")];
    const current = [storedImage("other-upload", 0), storedImage("accepted-id", 1)];

    expect(reconcilePreviewUploads(items, current, [null, "accepted-id"])).toEqual([
      items[0],
      { kind: "existing", id: "accepted-id", url: "/accepted-id.jpg" },
    ]);
  });
});

const printWithImages = (...preview_images: PreviewImage[]): Print => ({
  id: "model",
  name: "Model",
  created_at: "2026-01-01T00:00:00.000Z",
  tags: [],
  plates: [],
  preview_images,
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
});

function previewSaveFixture(...items: ImageItem[]) {
  const api = {
    get: vi.fn<PreviewSaveApi["get"]>(),
    getPreviewUploadResults: vi.fn<PreviewSaveApi["getPreviewUploadResults"]>(),
    addPreviewImages: vi.fn<PreviewSaveApi["addPreviewImages"]>(),
  };
  let progress = { print: printWithImages(), items };
  const save = () =>
    savePreviewUploads(progress.print, progress.items, api, (update) => {
      progress = update;
    });
  return { api, save, progress: () => progress };
}

describe("savePreviewUploads", () => {
  it("recovers stored images after a lost response and sends only the unresolved file on retry", async () => {
    const { api, save, progress } = previewSaveFixture(pendingImage("first"), pendingImage("second"));
    const firstAdded = printWithImages(storedImage("first-saved", 0));
    const bothAdded = printWithImages(...firstAdded.preview_images, storedImage("second-saved", 1));
    api.getPreviewUploadResults.mockResolvedValue({ print: printWithImages(), upload_results: [] });
    api.addPreviewImages.mockImplementationOnce(async (_printId, _files, ids) => {
      if (!ids) throw new Error("Expected upload IDs");
      const firstKey = ids[0];
      api.getPreviewUploadResults.mockImplementation(async (_lookedUp, keys) => ({
        print: firstAdded,
        upload_results: keys.includes(firstKey) ? [{ upload_id: firstKey, image_id: "first-saved" }] : [],
      }));
      throw new Error("Response lost");
    });
    api.addPreviewImages.mockResolvedValueOnce({ print: bothAdded, added_image_ids: ["second-saved"] });

    await expect(save()).rejects.toMatchObject({ reason: "pending" });
    const [first, second] = progress().items;
    expect(first).toEqual({ kind: "existing", id: "first-saved", url: "/first-saved.jpg" });
    expect(isPendingPreviewImage(second)).toBe(true);

    const saved = await save();
    expect(saved.items.map((image) => image.kind)).toEqual(["existing", "existing"]);
    expect(api.addPreviewImages).toHaveBeenCalledTimes(2);
    const [, resentFiles, resentIds] = api.addPreviewImages.mock.calls[1];
    expect(resentFiles.map((file) => file.name)).toEqual(["second.png"]);
    const [firstKey, secondKey] = api.addPreviewImages.mock.calls[0][2] ?? [];
    expect(resentIds).toEqual([secondKey]);
    // Each lookup asks only for the keys still pending.
    expect(api.getPreviewUploadResults.mock.calls.map(([, keys]) => keys)).toEqual([
      [],
      [firstKey, secondKey],
      [secondKey],
    ]);
  });

  // The first 20 of the batch are stored, then the batch after is refused.
  function refuseSecondBatch(api: ReturnType<typeof previewSaveFixture>["api"], refused: PrintApiError) {
    api.addPreviewImages.mockImplementationOnce(async (_printId, _files, ids, onBatchStored) => {
      if (!ids) throw new Error("Expected upload IDs");
      const stored = ids.slice(0, 20);
      onBatchStored?.(20);
      api.getPreviewUploadResults.mockImplementation(async (_lookedUp, keys) => ({
        print: printWithImages(...stored.map((key, at) => storedImage(`saved-${key}`, at))),
        upload_results: keys
          .filter((key) => stored.includes(key))
          .map((key) => ({ upload_id: key, image_id: `saved-${key}` })),
      }));
      throw refused;
    });
  }

  it("keeps the stored batches' images when a later batch is refused, and lets the refused one be removed", async () => {
    const items = Array.from({ length: 21 }, (_, at) => pendingImage(`p${at}`));
    const { api, save, progress } = previewSaveFixture(...items);
    const refused = new PrintApiError("A picture is larger than 8 MB", 413, null);
    api.getPreviewUploadResults.mockResolvedValue({ print: printWithImages(), upload_results: [] });
    refuseSecondBatch(api, refused);
    api.addPreviewImages.mockRejectedValueOnce(refused);

    await expect(save()).rejects.toBe(refused);
    const [firstKeys] = api.addPreviewImages.mock.calls[0].slice(2) as [string[]];
    expect(
      progress()
        .items.slice(0, 20)
        .map((image) => image.kind),
    ).toEqual(Array(20).fill("existing"));
    // Never stored, it holds no key, so Remove takes it.
    expect(progress().items[20]).toMatchObject({ kind: "new", localId: "p20" });
    expect(isPendingPreviewImage(progress().items[20])).toBe(false);

    // Sent again on its own, as new.
    await expect(save()).rejects.toBe(refused);
    const [, resentFiles, resentIds] = api.addPreviewImages.mock.calls[1];
    expect(resentFiles.map((file) => file.name)).toEqual(["p20.png"]);
    expect(resentIds).toHaveLength(1);
    expect(resentIds).not.toEqual([firstKeys[20]]);
    expect(isPendingPreviewImage(progress().items[20])).toBe(false);
  });

  it("lets a refused picture go as new even when the receipt lookup after the refusal fails", async () => {
    const items = Array.from({ length: 21 }, (_, at) => pendingImage(`p${at}`));
    const { api, save, progress } = previewSaveFixture(...items);
    const refused = new PrintApiError("A picture is larger than 8 MB", 413, null);
    api.getPreviewUploadResults.mockResolvedValueOnce({ print: printWithImages(), upload_results: [] });
    api.addPreviewImages.mockImplementationOnce(async (_printId, _files, _ids, onBatchStored) => {
      onBatchStored?.(20);
      api.getPreviewUploadResults.mockRejectedValueOnce(new Error("Receipts unavailable"));
      throw refused;
    });

    await expect(save()).rejects.toMatchObject({ reason: "pending" });
    expect(progress().items.slice(0, 20).every(isPendingPreviewImage)).toBe(true);
    expect(progress().items[20]).toMatchObject({ kind: "new", localId: "p20" });
    expect(isPendingPreviewImage(progress().items[20])).toBe(false);
  });

  it("locks only the pictures an older server stored before it refused a later batch", async () => {
    const items = Array.from({ length: 21 }, (_, at) => pendingImage(`p${at}`));
    const { api, save, progress } = previewSaveFixture(...items);
    const refused = new PrintApiError("A picture is larger than 8 MB", 413, null);
    api.getPreviewUploadResults.mockResolvedValue(null);
    api.get.mockResolvedValue(printWithImages());
    api.addPreviewImages.mockImplementationOnce(async (_printId, _files, _ids, onBatchStored) => {
      onBatchStored?.(20);
      throw refused;
    });

    await expect(save()).rejects.toBe(refused);
    expect(progress().items.map((image) => image.kind)).toEqual([...Array<string>(20).fill("unconfirmed"), "new"]);

    // The next Update sends the one it never stored, and not the others again.
    api.addPreviewImages.mockResolvedValueOnce({ print: printWithImages() });
    await save();
    const [, resentFiles, resentIds] = api.addPreviewImages.mock.calls[1];
    expect(resentFiles.map((file) => file.name)).toEqual(["p20.png"]);
    expect(resentIds).toBeUndefined();
  });

  it("locks only the pictures an older server was sent when a later batch's answer is lost", async () => {
    const items = Array.from({ length: 41 }, (_, at) => pendingImage(`p${at}`));
    const { api, save, progress } = previewSaveFixture(...items);
    api.getPreviewUploadResults.mockResolvedValue(null);
    api.get.mockResolvedValue(printWithImages());
    // The first batch is stored, the second's answer is lost, and the third is never sent.
    api.addPreviewImages.mockImplementationOnce(async (_printId, _files, _ids, onBatchStored) => {
      onBatchStored?.(20);
      throw new Error("Response lost");
    });

    await save();
    expect(progress().items.map((image) => image.kind)).toEqual([...Array<string>(40).fill("unconfirmed"), "new"]);

    // The next Update sends the one it never sent, and not the others again.
    api.addPreviewImages.mockResolvedValueOnce({ print: printWithImages() });
    await save();
    const [, resentFiles, resentIds] = api.addPreviewImages.mock.calls[1];
    expect(resentFiles.map((file) => file.name)).toEqual(["p40.png"]);
    expect(resentIds).toBeUndefined();
  });

  it("keeps the key of a picture whose earlier try is still unknown when a later batch is refused", async () => {
    const earlier = { ...pendingImage("p20"), pendingUploadId: "earlier-key" };
    const items = [...Array.from({ length: 20 }, (_, at) => pendingImage(`p${at}`)), earlier];
    const { api, save, progress } = previewSaveFixture(...items);
    const refused = new PrintApiError("A picture is larger than 8 MB", 413, null);
    api.getPreviewUploadResults.mockResolvedValue({ print: printWithImages(), upload_results: [] });
    refuseSecondBatch(api, refused);

    await expect(save()).rejects.toBe(refused);
    expect(progress().items[20]).toMatchObject({ kind: "new", pendingUploadId: "earlier-key" });
  });

  it("keeps the original key across a lost response and a temporary receipt outage", async () => {
    const { api, save, progress } = previewSaveFixture(pendingImage("first"));
    const initial = printWithImages();
    const updated = printWithImages(storedImage("first-saved", 0));
    api.getPreviewUploadResults
      .mockResolvedValueOnce({ print: initial, upload_results: [] })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ print: initial, upload_results: [] });
    api.addPreviewImages
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValueOnce({ print: updated, added_image_ids: ["first-saved"] });

    await expect(save()).rejects.toMatchObject({ reason: "pending" });
    const originalIds = api.addPreviewImages.mock.calls[0][2];
    expect(originalIds).toEqual([expect.any(String)]);
    const [originalKey] = originalIds ?? [];
    expect(progress().items[0]).toMatchObject({ kind: "new", pendingUploadId: originalKey });

    await expect(save()).rejects.toMatchObject({ reason: "pending" });
    expect(api.addPreviewImages).toHaveBeenCalledTimes(1);
    expect(progress().items[0]).toMatchObject({ kind: "new", pendingUploadId: originalKey });

    await expect(save()).resolves.toMatchObject({ print: updated });
    expect(api.addPreviewImages).toHaveBeenLastCalledWith(
      "model",
      [expect.any(File)],
      originalIds,
      expect.any(Function),
    );
  });

  it.each([
    { case: "missing slots", ids: undefined },
    { case: "the wrong slot count", ids: [] },
    { case: "an empty image ID", ids: [""] },
    { case: "a missing image", ids: ["different-image"] },
  ])("recovers the original key after a keyed upload returns $case", async ({ ids }) => {
    const { api, save, progress } = previewSaveFixture(pendingImage("first"));
    const initial = printWithImages();
    const updated = printWithImages(storedImage("first-saved", 0));
    api.getPreviewUploadResults
      .mockResolvedValueOnce({ print: initial, upload_results: [] })
      .mockResolvedValueOnce(null);
    api.addPreviewImages.mockResolvedValueOnce({ print: updated, added_image_ids: ids });

    await expect(save()).rejects.toMatchObject({ reason: "pending" });

    const uploadIds = api.addPreviewImages.mock.calls[0][2];
    expect(uploadIds).toEqual([expect.any(String)]);
    const [uploadId] = uploadIds ?? [];
    expect(api.getPreviewUploadResults).toHaveBeenLastCalledWith("model", uploadIds);
    expect(progress().items).toEqual([expect.objectContaining({ kind: "new", pendingUploadId: uploadId })]);

    api.getPreviewUploadResults.mockResolvedValueOnce({
      print: updated,
      upload_results: [{ upload_id: uploadId, image_id: "first-saved" }],
    });
    await expect(save()).resolves.toEqual({
      print: updated,
      items: [{ kind: "existing", id: "first-saved", url: "/first-saved.jpg" }],
    });
    expect(api.addPreviewImages).toHaveBeenCalledTimes(1);
  });

  it("retries pending keyed files when an earlier confirmed image has been deleted", async () => {
    const first = { ...pendingImage("first"), pendingUploadId: "first-key" };
    const second = { ...pendingImage("second"), pendingUploadId: "second-key" };
    const { api, save } = previewSaveFixture(first, second);
    const updated = printWithImages(storedImage("second-saved", 0));
    api.getPreviewUploadResults.mockResolvedValue({
      print: printWithImages(),
      upload_results: [{ upload_id: "first-key", image_id: "deleted-image" }],
    });
    api.addPreviewImages.mockResolvedValue({ print: updated, added_image_ids: ["second-saved"] });

    await expect(save()).resolves.toEqual({
      print: updated,
      items: [
        { kind: "missing", localId: "first", previewUrl: "blob:first" },
        { kind: "existing", id: "second-saved", url: "/second-saved.jpg" },
      ],
    });
    expect(api.addPreviewImages).toHaveBeenCalledExactlyOnceWith(
      "model",
      [second.file],
      ["second-key"],
      expect.any(Function),
    );
  });

  it("stops on a skipped image, keeps successful rows, and retries the skipped file with a new ID", async () => {
    const { api, save, progress } = previewSaveFixture(pendingImage("first"), pendingImage("second"));
    const firstAdded = printWithImages(storedImage("first-saved", 0));
    const bothAdded = printWithImages(...firstAdded.preview_images, storedImage("second-saved", 1));
    api.getPreviewUploadResults.mockResolvedValue({ print: firstAdded, upload_results: [] });
    api.addPreviewImages
      .mockResolvedValueOnce({ print: firstAdded, added_image_ids: ["first-saved", null] })
      .mockResolvedValueOnce({ print: bothAdded, added_image_ids: ["second-saved"] });

    await expect(save()).rejects.toMatchObject({ reason: "skipped" });
    expect(progress().items[0]).toMatchObject({ kind: "existing", id: "first-saved" });
    expect(isPendingPreviewImage(progress().items[1])).toBe(false);

    await expect(save()).resolves.toMatchObject({ print: bothAdded });
    const [, resentFiles, resentIds] = api.addPreviewImages.mock.calls[1];
    expect(resentFiles.map((file) => file.name)).toEqual(["second.png"]);
    const firstIds = api.addPreviewImages.mock.calls[0][2];
    expect(firstIds).toEqual([expect.any(String), expect.any(String)]);
    expect(resentIds).toEqual([expect.any(String)]);
    expect(resentIds?.[0]).not.toBe(firstIds?.[1]);
  });

  it("refreshes and locks a legacy upload after a lost response", async () => {
    const { api, save } = previewSaveFixture(pendingImage("first"));
    const current = printWithImages(storedImage("saved-by-legacy", 0));
    api.getPreviewUploadResults.mockResolvedValue(null);
    api.get.mockResolvedValue(current);
    api.addPreviewImages.mockRejectedValue(new Error("Response lost"));

    await expect(save()).resolves.toEqual({
      print: current,
      items: [{ kind: "unconfirmed", localId: "first", previewUrl: "blob:first" }],
    });
    expect(api.addPreviewImages).toHaveBeenCalledExactlyOnceWith(
      "model",
      [expect.any(File)],
      undefined,
      expect.any(Function),
    );
  });
});

describe("preview image order", () => {
  it("moves past missing and unconfirmed rows while leaving those rows in place", () => {
    const first = pendingImage("first");
    const last = pendingImage("last");
    const missing: ImageItem = { kind: "missing", previewUrl: "blob:missing", localId: "missing" };
    const unknown: ImageItem = { kind: "unconfirmed", previewUrl: "blob:unknown", localId: "unknown" };
    const items = [first, missing, unknown, last];
    expect(previewImageNeighbourIndex(items, 3, -1)).toBe(0);
    expect(previewImageNeighbourIndex(items, 0, 1)).toBe(3);
    expect(movePreviewImage(items, 3, -1)).toEqual([last, missing, unknown, first]);
    expect(movePreviewImage(items, 0, 1)).toEqual([last, missing, unknown, first]);
    expect(previewImageNeighbourIndex([missing, first, unknown], 1, -1)).toBe(-1);
    expect(previewImageNeighbourIndex([missing, first, unknown], 1, 1)).toBe(-1);
  });

  it("swaps adjacent eligible previews and leaves an edge move unchanged", () => {
    const first = pendingImage("first");
    const second = pendingImage("second");
    const items = [first, second];
    expect(movePreviewImage(items, 1, -1)).toEqual([second, first]);
    expect(movePreviewImage(items, 0, -1)).toBe(items);
  });
});

type PreviewRemovalApi = Parameters<typeof savePreviewRemovals>[2];

describe("savePreviewRemovals", () => {
  it("reconciles a lost deletion and continues with the remaining removal", async () => {
    const first = storedImage("first", 0);
    const second = storedImage("second", 1);
    const api = {
      get: vi.fn<PreviewRemovalApi["get"]>().mockResolvedValue(printWithImages(second)),
      deletePreviewImage: vi
        .fn<PreviewRemovalApi["deletePreviewImage"]>()
        .mockRejectedValueOnce(new Error("response lost"))
        // Sent again, the server has no such picture: the first one went.
        .mockRejectedValueOnce(new PrintApiError("Preview image not found", 404, null))
        .mockResolvedValueOnce({
          print: printWithImages(),
        }),
    };
    const progress = vi.fn<Parameters<typeof savePreviewRemovals>[3]>();

    const result = await savePreviewRemovals(
      printWithImages(first, second),
      new Set(["first", "second"]),
      api,
      progress,
    );

    expect(api.deletePreviewImage.mock.calls).toEqual([
      ["model", "first"],
      ["model", "first"],
      ["model", "second"],
    ]);
    expect(progress).toHaveBeenNthCalledWith(1, printWithImages(second), new Set(["second"]));
    expect(progress).toHaveBeenLastCalledWith(result, new Set());
  });

  it("keeps a removal pending when sending it again fails too", async () => {
    const initial = printWithImages(storedImage("first", 0));
    const api = {
      get: vi.fn<PreviewRemovalApi["get"]>().mockResolvedValue(initial),
      deletePreviewImage: vi
        .fn<PreviewRemovalApi["deletePreviewImage"]>()
        .mockRejectedValue(new Error("delete failed")),
    };
    const progress = vi.fn<Parameters<typeof savePreviewRemovals>[3]>();

    await expect(savePreviewRemovals(initial, new Set(["first"]), api, progress)).rejects.toThrow("delete failed");

    expect(api.deletePreviewImage).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(initial, new Set(["first"]));
  });

  it("sends a removal the gallery leaves out, as it does a picture whose file can't be read", async () => {
    const shown = printWithImages(storedImage("other", 0));
    const api = {
      get: vi.fn<PreviewRemovalApi["get"]>().mockResolvedValue(shown),
      deletePreviewImage: vi
        .fn<PreviewRemovalApi["deletePreviewImage"]>()
        .mockRejectedValue(new PrintApiError("Disk unavailable", 500, null)),
    };
    const progress = vi.fn<Parameters<typeof savePreviewRemovals>[3]>();

    await expect(savePreviewRemovals(shown, new Set(["unreadable"]), api, progress)).rejects.toThrow(
      "Disk unavailable",
    );

    expect(api.deletePreviewImage).toHaveBeenCalledWith("model", "unreadable");
    expect(progress).toHaveBeenLastCalledWith(shown, new Set(["unreadable"]));
  });
});
