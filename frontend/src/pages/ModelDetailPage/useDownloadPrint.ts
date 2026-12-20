import { useState } from "react";
import { useTranslation } from "react-i18next";
import { UnauthorizedError } from "../../api/client";
import { type Plate, type Print, printsApi, ZipTooLargeError } from "../../api/prints";
import { useToast } from "../../components/ToastProvider";
import { saveResponseToDisk } from "../../utils/downloadResponse";

/** How many files "Download all" puts in a model's zip: its plates, supporting files (not the missing ones, which it
 *  leaves out) and prepared print, and the LICENSE.txt written for its licence. None for a model with only one file of
 *  its own, as there's nothing to put with it. */
export function zipFileCount(print: {
  plates: readonly unknown[];
  supporting_file_count?: number;
  supporting_files?: readonly { missing?: boolean }[];
  prepared_print?: { removable: boolean } | null;
  license?: object | null;
}): number {
  const missing = print.supporting_files?.filter((file) => file.missing).length ?? 0;
  const supporting = Math.max(0, (print.supporting_file_count ?? 0) - missing);
  // A prepared print that isn't removable is the first plate itself, sliced: already counted, and not in prepared/.
  const own = print.plates.length + supporting + (print.prepared_print?.removable ? 1 : 0);
  return own > 1 ? own + (print.license ? 1 : 0) : 0;
}

/** A single-plate model downloads directly; multi-plate opens a picker. `recordUse` records an
 *  Open in {Slicer}. */
export function useDownloadPrint(print: Print, onUnauthorized?: () => void, onRecorded?: (print: Print) => void) {
  const { t } = useTranslation(["models"]);
  const showToast = useToast();
  // The page header keeps this across models: the picker is open for the model it was opened on, leaving that model
  // closes it, and a download of that model finishing later closes only its own.
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  if (pickerFor !== null && pickerFor !== print.id) setPickerFor(null);
  const pickerOpen = pickerFor === print.id;
  const setPickerOpen = (open: boolean) =>
    setPickerFor((current) => (open ? print.id : current === print.id ? null : current));
  const [downloading, setDownloading] = useState(false);

  const handleDownloadError = (err: unknown) => {
    if (err instanceof UnauthorizedError) {
      onUnauthorized?.();
      return;
    }
    console.error(err);
    const message =
      err instanceof ZipTooLargeError ? t("models:downloadZip.tooLarge") : t("models:detail.downloadFailed");
    showToast({ message, severity: "error" });
  };

  // Fire-and-forget. Only a real print is passed on: an older backend answers `{ ok: true }`.
  const record = (kind: "download" | "slicer") => {
    printsApi
      .recordDownload(print.id, kind)
      .then((updated) => {
        if (updated && typeof updated === "object" && updated.id === print.id) onRecorded?.(updated);
      })
      .catch(() => {});
  };
  const recordUse = () => record("slicer");
  /** A download made elsewhere, such as an adapted copy's. */
  const recordDownload = () => record("download");

  /** A plate, or any other of the model's files, such as its prepared print. */
  const download = async (file: Pick<Plate, "url" | "filename">, counted: boolean) => {
    setDownloading(true);
    try {
      // Asked again rather than taken from the cache the 3D viewer filled, which may hold an older name for it.
      const res = await fetch(printsApi.fileUrl(file.url), { cache: "no-cache" });
      if (res.status === 401) throw new UnauthorizedError();
      if (!res.ok) throw new Error("Download failed");
      await saveResponseToDisk(res, file.filename || "download");
      setPickerOpen(false);
      if (counted) record("download");
    } catch (err) {
      handleDownloadError(err);
    } finally {
      setDownloading(false);
    }
  };

  const downloadFile = (file: Pick<Plate, "url" | "filename">) => download(file, true);
  /** A file kept beside the plates: saved like any other, but not a download of the model. */
  const downloadSupportingFile = (file: Pick<Plate, "url" | "filename">) => download(file, false);

  /** `folder`: only the files in that folder of the model (Plate.folder) and the folders in it. */
  const downloadAllZip = async (folder?: string) => {
    setDownloading(true);
    try {
      const name = print.name || "model";
      // Named by the server, which otherwise calls every zip "thingport.zip".
      const filename = folder ? `${name} - ${folder.split("/").pop()}.zip` : `${name}.zip`;
      const res = await printsApi.downloadZip({ print_ids: [print.id], filename, ...(folder ? { folder } : {}) });
      await saveResponseToDisk(res, filename);
      setPickerOpen(false);
      record("download");
    } catch (err) {
      handleDownloadError(err);
    } finally {
      setDownloading(false);
    }
  };

  const handleDownload = () => {
    if (print.plates.length <= 1) {
      // A model with no plates downloads the script or CAD file it stands on, as a download of the model.
      const file = print.plates[0] ?? print.primary_file;
      if (file) void downloadFile(file);
      return;
    }
    setPickerOpen(true);
  };

  const sortedPlates = print.plates.toSorted((a, b) => a.position - b.position);
  return {
    pickerOpen,
    setPickerOpen,
    downloading,
    handleDownload,
    downloadFile,
    downloadPlate: downloadFile,
    downloadSupportingFile,
    downloadAllZip,
    sortedPlates,
    zipFileCount: zipFileCount(print),
    recordUse,
    recordDownload,
  };
}
