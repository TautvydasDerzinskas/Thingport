import { UnauthorizedError } from "../../api/client";
import { PICTURE_UPLOAD_BATCH, PrintApiError, type PreviewImage, type Print, type printsApi } from "../../api/prints";
import { newLocalId } from "../../utils/localId";

export type ImageItem =
  | { kind: "existing"; id: string; url: string }
  | { kind: "new"; localId: string; file: File; previewUrl: string; pendingUploadId?: string }
  | { kind: "unconfirmed" | "missing"; localId: string; previewUrl: string };

type NewImageItem = Extract<ImageItem, { kind: "new" }>;
type PendingImageItem = NewImageItem & { pendingUploadId: string };
export type PreviewSaveApi = Pick<typeof printsApi, "get" | "addPreviewImages" | "getPreviewUploadResults">;

export class PreviewUploadError extends Error {
  constructor(
    readonly reason: "skipped" | "pending",
    cause?: unknown,
  ) {
    super(reason, { cause });
    this.name = "PreviewUploadError";
  }
}

export function isPendingPreviewImage(image: ImageItem): image is PendingImageItem {
  return image.kind === "new" && image.pendingUploadId !== undefined;
}

export function canArrangePreviewImage(image: ImageItem): boolean {
  return image.kind === "existing" || image.kind === "new";
}

export function previewImageNeighbourIndex(items: ImageItem[], index: number, direction: -1 | 1): number {
  if (!items[index] || !canArrangePreviewImage(items[index])) return -1;
  for (let neighbour = index + direction; neighbour >= 0 && neighbour < items.length; neighbour += direction) {
    if (canArrangePreviewImage(items[neighbour])) return neighbour;
  }
  return -1;
}

export function movePreviewImage(items: ImageItem[], index: number, direction: -1 | 1): ImageItem[] {
  const neighbour = previewImageNeighbourIndex(items, index, direction);
  if (neighbour < 0) return items;
  const moved = [...items];
  [moved[index], moved[neighbour]] = [moved[neighbour], moved[index]];
  return moved;
}

function unconfirmedImage(image: NewImageItem): ImageItem {
  return { kind: "unconfirmed", localId: image.localId, previewUrl: image.previewUrl };
}

function applyImageResult(image: NewImageItem, id: string | null, storedImages: Map<string, string>): ImageItem {
  if (id === null) return image.pendingUploadId ? { ...image, pendingUploadId: undefined } : image;
  const url = storedImages.get(id);
  // Another editor may already have removed a confirmed image.
  return url === undefined
    ? { kind: "missing", localId: image.localId, previewUrl: image.previewUrl }
    : { kind: "existing", id, url };
}

function hasImageUploadSlots(ids: (string | null)[] | undefined, count: number): ids is (string | null)[] {
  if (!Array.isArray(ids) || ids.length !== count) return false;
  const storedIds = ids.filter((id) => id !== null);
  return (
    storedIds.every((id) => typeof id === "string" && id.length > 0) && new Set(storedIds).size === storedIds.length
  );
}

export function reconcilePreviewUploads(
  items: ImageItem[],
  currentImages: PreviewImage[],
  addedIds?: (string | null)[],
): ImageItem[] {
  const storedImages = new Map(currentImages.map((image) => [image.id, image.url]));
  // On an older server the gallery snapshot alone cannot attribute any image to this upload.
  const canMatch = hasImageUploadSlots(addedIds, items.filter((image) => image.kind === "new").length);

  let index = 0;
  return items.map((image) => {
    if (image.kind !== "new") return image;
    return canMatch ? applyImageResult(image, addedIds[index++], storedImages) : unconfirmedImage(image);
  });
}

type PreviewSaveProgress = { print: Print; items: ImageItem[] };

export async function savePreviewUploads(
  print: Print,
  items: ImageItem[],
  api: PreviewSaveApi,
  onProgress: (progress: PreviewSaveProgress) => void,
): Promise<PreviewSaveProgress> {
  let latest = { print, items };
  const report = (next: PreviewSaveProgress) => {
    latest = next;
    onProgress(next);
  };

  const reconcile = async (): Promise<boolean> => {
    const pendingIds = latest.items.filter(isPendingPreviewImage).map((image) => image.pendingUploadId);
    const result = await api.getPreviewUploadResults(print.id, pendingIds);
    if (!result) return false;
    if (pendingIds.length) {
      const receipts = new Map(result.upload_results.map((receipt) => [receipt.upload_id, receipt.image_id]));
      const stored = new Map(result.print.preview_images.map((image) => [image.id, image.url]));
      report({
        print: result.print,
        items: latest.items.map((image) => {
          if (!isPendingPreviewImage(image)) return image;
          const id = receipts.get(image.pendingUploadId);
          return id === undefined ? image : applyImageResult(image, id, stored);
        }),
      });
    }
    return true;
  };
  // `unsent` are the rows a refusal shows were never stored: they stay new, to be removed or sent again.
  const lockUnkeyedUploads = async (unsent: Set<string>) => {
    report({
      ...latest,
      items: latest.items.map((image) =>
        image.kind === "new" && !unsent.has(image.localId) ? unconfirmedImage(image) : image,
      ),
    });
    report({ ...latest, print: await api.get(print.id) });
  };

  const hasReceipts = await reconcile();
  // An older server's unconfirmed rows aren't sent again: only the rows it never stored are.
  if (!hasReceipts && latest.items.some(isPendingPreviewImage)) throw new PreviewUploadError("pending");

  const beforeUpload = latest;
  // Only uploads sent to the keyed endpoint carry pending IDs. A rollback must never send them through legacy.
  const uploads = hasReceipts
    ? latest.items.map((image) =>
        image.kind === "new" && !image.pendingUploadId ? { ...image, pendingUploadId: newLocalId() } : image,
      )
    : latest.items;
  const submitted = uploads.filter((image): image is NewImageItem => image.kind === "new");
  if (!submitted.length) return latest;
  report({ ...latest, items: uploads });

  // How many of the submitted files the batches stored before one failed.
  let storedFiles = 0;
  try {
    const result = await api.addPreviewImages(
      print.id,
      submitted.map((image) => image.file),
      hasReceipts ? submitted.filter(isPendingPreviewImage).map((image) => image.pendingUploadId) : undefined,
      (stored) => (storedFiles = stored),
    );
    const ids = result.added_image_ids;
    if (
      hasReceipts &&
      (!hasImageUploadSlots(ids, submitted.length) ||
        ids.some((id) => id !== null && !result.print.preview_images.some((image) => image.id === id)))
    ) {
      throw new Error("Could not match the confirmed preview uploads");
    }
    report({
      print: result.print,
      items: reconcilePreviewUploads(latest.items, result.print.preview_images, result.added_image_ids),
    });
  } catch (error) {
    // Validation and auth errors reject a batch before it stores a file. Refused first, nothing was stored; refused
    // later, the batches before it were, and are matched up before the refusal is reported.
    const refused =
      error instanceof UnauthorizedError ||
      (error instanceof PrintApiError && [400, 403, 404, 413, 415, 422].includes(error.status));
    if (refused && !storedFiles) {
      report(beforeUpload);
      throw error;
    }
    // A refused batch and any after it stored nothing; after a batch whose answer is unknown, those after it were never
    // sent. A key this save gave them goes before the lookup, which may fail, so they can be removed and go as new next
    // time. A key that was pending before this save stays, as its first try is still unknown.
    const sentThrough = refused ? storedFiles : Math.min(storedFiles + PICTURE_UPLOAD_BATCH, submitted.length);
    const unsent = new Set(submitted.slice(sentThrough).map((image) => image.localId));
    const pendingBefore = new Set(beforeUpload.items.filter(isPendingPreviewImage).map((image) => image.localId));
    report({
      ...latest,
      items: latest.items.map((image) =>
        isPendingPreviewImage(image) && unsent.has(image.localId) && !pendingBefore.has(image.localId)
          ? { ...image, pendingUploadId: undefined }
          : image,
      ),
    });
    try {
      if (hasReceipts) {
        await reconcile();
      } else {
        await lockUnkeyedUploads(unsent);
      }
    } catch (lookupError) {
      if (lookupError instanceof UnauthorizedError || latest.items.some((image) => image.kind === "unconfirmed")) {
        throw lookupError;
      }
      throw new PreviewUploadError("pending", lookupError);
    }
    if (refused) throw error;
    if (latest.items.some(isPendingPreviewImage)) throw new PreviewUploadError("pending", error);
  }

  if (latest.items.some((image) => image.kind === "unconfirmed")) return latest;
  if (latest.items.some((image) => image.kind === "new")) throw new PreviewUploadError("skipped");
  return latest;
}

export async function savePreviewRemovals(
  print: Print,
  removedImageIds: Set<string>,
  api: Pick<typeof printsApi, "get" | "deletePreviewImage">,
  onProgress: (print: Print, remaining: Set<string>) => void,
): Promise<Print> {
  let latest = print;
  const remaining = new Set(removedImageIds);
  // Sent for each, shown or not: the gallery leaves out a picture whose file can't be read, row and all. Done once it
  // goes, or once the server has no such picture: a 404 while the model is still there to read.
  const remove = async (id: string) => {
    try {
      latest = (await api.deletePreviewImage(print.id, id)).print;
    } catch (error) {
      if (!(error instanceof PrintApiError && error.status === 404)) throw error;
      latest = await api.get(print.id);
    }
  };
  for (const id of removedImageIds) {
    try {
      await remove(id);
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      // Its answer may have been lost after it went: sent again, the server says which.
      try {
        await remove(id);
      } catch (again) {
        if (!(again instanceof UnauthorizedError)) {
          latest = await api.get(print.id).catch(() => latest);
          onProgress(latest, new Set(remaining));
        }
        throw again;
      }
    }
    remaining.delete(id);
    onProgress(latest, new Set(remaining));
  }
  return latest;
}
