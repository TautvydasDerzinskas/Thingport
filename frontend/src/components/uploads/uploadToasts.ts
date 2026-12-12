import type { TFunction } from "i18next";
import type { Print } from "../../api/prints";
import type { ToastOptions } from "../ToastProvider";

/** What an upload of several requests came to. `refused`: files that make no model on their own, such as a document
 *  or picture, apart from those that `failed`. `unchecked`: archives whose import may or may not have started or ended,
 *  as the server couldn't be asked: the person checks before uploading one again. */
export type UploadOutcome = {
  uploaded: number;
  prints: Print[];
  refused: string[];
  failed: string[];
  unchecked?: string[];
};

/** What one request, or one way of sending, of an upload came to. `batched`: sent without a notification, so the
 *  batch's summary names it. */
export type UploadResult = {
  uploaded: number;
  failed: string[];
  refused?: string[];
  unchecked?: string[];
  prints?: Print[];
  batched?: boolean;
};

/** An upload's running totals, and what its batch's summary notification names: the models made and the files that
 *  failed. */
export type UploadTally = UploadOutcome & { batched: boolean; batchPrintIds: string[]; batchFailed: string[] };

export function newUploadTally(): UploadTally {
  return {
    uploaded: 0,
    prints: [],
    refused: [],
    failed: [],
    unchecked: [],
    batched: false,
    batchPrintIds: [],
    batchFailed: [],
  };
}

/** Adds one result to the tally. A refused file was never a model that failed, so the summary leaves it out: its
 *  toast says why it wasn't added. */
export function addUploadResult(tally: UploadTally, result: UploadResult): void {
  tally.uploaded += result.uploaded;
  tally.failed.push(...result.failed);
  tally.refused.push(...(result.refused ?? []));
  if (result.unchecked?.length) (tally.unchecked ??= []).push(...result.unchecked);
  if (result.prints) tally.prints.push(...result.prints);
  if (result.batched) {
    tally.batched = true;
    tally.batchPrintIds.push(...(result.prints ?? []).map((print) => print.id));
    tally.batchFailed.push(...result.failed);
  }
}

/** The toasts an upload ends with: what came in, then one naming what wasn't added, then one naming what failed. Each
 *  of the last two stays long enough to read which files they were, though the next is waiting (`keep`). */
export function uploadToasts(
  { uploaded, prints, refused, failed, unchecked = [] }: UploadOutcome,
  t: TFunction,
): ToastOptions[] {
  const toasts: ToastOptions[] = [];
  if (uploaded) {
    toasts.push({
      message:
        uploaded === 1 && prints.length === 1
          ? t("uploadBar.uploaded", { name: prints[0].title || prints[0].name })
          : t("uploadBar.uploadedMultiple", { count: uploaded }),
    });
  }
  if (refused.length) {
    toasts.push({
      message: t("uploadBar.notAdded", { count: refused.length, files: refused.join(", ") }),
      severity: "warning",
      autoHideMs: 10_000,
      keep: true,
    });
  }
  if (failed.length) {
    toasts.push({
      message: t("uploadBar.uploadFailed", { files: failed.join(", ") }),
      severity: "error",
      autoHideMs: 10_000,
      keep: true,
    });
  }
  if (unchecked.length) {
    toasts.push({
      message: t("uploadBar.archiveUnchecked", { files: unchecked.join(", ") }),
      severity: "info",
      autoHideMs: 10_000,
      keep: true,
    });
  }
  return toasts;
}
