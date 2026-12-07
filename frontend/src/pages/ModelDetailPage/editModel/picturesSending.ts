import { PrintApiError, printsApi, type Print } from "../../../api/prints";

// The gallery's pictures by name, as the server tells them (photo in files/kinds.ts).
const PICTURE_NAME = /\.(png|jpe?g|webp|bmp)$/i;

// What a browser calls a file whose type it doesn't know, which says nothing about whether it's a picture.
const UNKNOWN_TYPE = "application/octet-stream";

/** Whether a file chosen or dropped is a picture: by its type, or its name where the browser gave none it knows. */
export function isPictureFile(file: File): boolean {
  return file.type && file.type !== UNKNOWN_TYPE ? file.type.startsWith("image/") : PICTURE_NAME.test(file.name);
}

/** A picture still on its way: its upload ID is kept, so sending it again saves it once. */
export type Sending = { localId: string; uploadId: string; file: File; previewUrl: string; error: string | null };

/** Whether any picture is being sent now, rather than waiting with an error to be tried again. */
export function uploadingNow(sending: readonly Sending[]): boolean {
  return sending.some((one) => one.error === null);
}

/** What's left of a batch once it's sent, its pictures matched to the server's answers by place (`answered`, one per
 *  picture the server answered, null for one it refused). One stored goes. One refused stays with `refused` and a new
 *  upload ID, so trying it again sends it anew rather than getting the same refusal back. With a `failure`, those
 *  past the answers stay with it, under their own IDs, to send again; without one, they went in. */
export function afterSending(
  batch: readonly Sending[],
  answered: readonly (string | null)[],
  failure: string | null,
  refused: string,
  newId: () => string,
): Sending[] {
  return batch.flatMap((one, at) => {
    if (at < answered.length) return answered[at] === null ? [{ ...one, uploadId: newId(), error: refused }] : [];
    return failure === null ? [] : [{ ...one, error: failure }];
  });
}

/** A batch's answers, one per picture it held: the server's slots, null for one refused, when they match its pictures;
 *  else each counted as stored, as nothing tells them apart. */
export function landedAnswers(ids: readonly (string | null)[] | undefined, count: number): (string | null)[] {
  return ids && ids.length === count ? [...ids] : Array.from({ length: count }, () => "");
}

/** Removes a saved picture. One already gone (its removal answered meanwhile, its answer lost) is the gallery as the
 *  server has it now, so trying again never sticks on "not found". */
export async function removePicture(printId: string, imageId: string): Promise<{ print: Print }> {
  try {
    return await printsApi.deletePreviewImage(printId, imageId);
  } catch (error) {
    if (!(error instanceof PrintApiError) || error.status !== 404) throw error;
    return { print: await printsApi.get(printId) };
  }
}

/** Lets go of a picture that didn't go up. One whose answer was lost may have been saved all the same: its receipt
 *  says, and one saved is removed from the gallery too. The model after, or null where the server keeps no receipts. */
export async function dropUnsent(printId: string, one: Pick<Sending, "uploadId">): Promise<{ print: Print } | null> {
  const receipt = await printsApi.getPreviewUploadResults(printId, [one.uploadId]);
  const imageId = receipt?.upload_results.find((saved) => saved.upload_id === one.uploadId)?.image_id;
  return imageId ? removePicture(printId, imageId) : receipt;
}
