import type { TFunction } from "i18next";
import type { Print } from "../../api/prints";
import type { ToastOptions } from "../ToastProvider";

/** What an upload of several requests came to. `refused`: files that make no model on their own, such as a document
 *  or picture, apart from those that `failed`. */
export type UploadOutcome = { uploaded: number; prints: Print[]; refused: string[]; failed: string[] };

/** The toasts an upload ends with: what came in, then one naming what wasn't added, then one naming what failed. Each
 *  of the last two stays long enough to read which files they were, though the next is waiting (`keep`). */
export function uploadToasts({ uploaded, prints, refused, failed }: UploadOutcome, t: TFunction): ToastOptions[] {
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
  return toasts;
}
