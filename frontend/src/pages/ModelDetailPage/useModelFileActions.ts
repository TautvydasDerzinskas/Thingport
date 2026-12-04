import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { LastPlateError, UnauthorizedError } from "../../api/client";
import { printsApi, type AddedFileResult, type ModelFileRole, type Print } from "../../api/prints";
import { useConfirm } from "../../components/ConfirmProvider";
import { useToast } from "../../components/ToastProvider";
import { newLocalId } from "../../utils/localId";

type Target = { id: string; name: string };

/** The toast after an addition: where each file went, and which weren't added and why. */
export function addedToastText(
  results: AddedFileResult[],
  t: (key: string, options?: Record<string, unknown>) => string,
): { message: string; severity: "success" | "warning" | "error"; undoPlate: Target | null } {
  const added = results.filter((result) => result.ok);
  const failed = results.filter((result) => !result.ok);
  const parts: string[] = [];
  let undoPlate: Target | null = null;
  if (added.length === 1) {
    const [one] = added;
    if (one.kind === "plate") {
      parts.push(t("models:supporting.addedPlate", { name: one.filename }));
      undoPlate = { id: one.id, name: one.filename };
    } else if (one.kind === "prepared") parts.push(t("models:supporting.addedPrint", { name: one.filename }));
    else parts.push(t("models:supporting.addedSupporting", { name: one.filename }));
  } else if (added.length > 1) {
    const plates = added.filter((one) => one.kind === "plate").length;
    parts.push(
      plates
        ? t("models:supporting.addedManyPlates", { n: added.length, plates })
        : t("models:supporting.addedMany", { n: added.length }),
    );
  }
  if (failed.length === 1)
    parts.push(t("models:supporting.notAdded", { name: failed[0].name, error: failed[0].error }));
  else if (failed.length > 1)
    parts.push(t("models:supporting.notAddedMany", { n: failed.length, names: failed.map((f) => f.name).join(", ") }));
  return {
    message: parts.join(". "),
    severity: failed.length === 0 ? "success" : added.length ? "warning" : "error",
    // Undo only where it can't be mistaken for one of several.
    undoPlate: results.length === 1 ? undoPlate : null,
  };
}

/** What a model's owner does to its files, on the model page and in Edit model: add them (each where its kind says,
 *  or as supporting files), rename one, make it the print, a model file or a supporting file, remove it, or put the
 *  plates in order. Each saves at once and hands the server's model to `onUpdated`. */
/** The model as a saved change left it: the server's answer, or read again when the answer couldn't carry it. */
export async function modelAfter(printId: string, answer: { print?: Print }): Promise<Print> {
  return answer.print ?? (await printsApi.get(printId));
}

export function useModelFileActions(print: Print, onUpdated: (print: Print) => void, onUnauthorized?: () => void) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);

  const failed = useCallback(
    (error: unknown) => {
      if (error instanceof UnauthorizedError) return onUnauthorized?.();
      showToast({ message: error instanceof Error ? error.message : t("models:edit.updateFailed"), severity: "error" });
    },
    [onUnauthorized, showToast, t],
  );

  const change = useCallback(
    async (file: Target, role: ModelFileRole, done: string) => {
      try {
        onUpdated(await modelAfter(print.id, await printsApi.changeFile(print.id, file.id, { role })));
        showToast({ message: done });
      } catch (error) {
        failed(error);
      }
    },
    [print.id, onUpdated, showToast, failed],
  );

  const add = useCallback(
    async (files: File[], as?: "supporting") => {
      if (!files.length || adding) return;
      setAdding(true);
      try {
        const answer = await printsApi.addFiles(print.id, files, { opId: newLocalId(), as });
        const { results } = answer;
        onUpdated(await modelAfter(print.id, answer));
        const toast = addedToastText(results, t);
        const undo = toast.undoPlate;
        showToast({
          message: toast.message,
          severity: toast.severity,
          ...(undo
            ? {
                action: {
                  label: t("models:supporting.undo"),
                  onClick: () =>
                    void change(undo, "supporting", t("models:supporting.addedSupporting", { name: undo.name })),
                },
                autoHideMs: 8000,
              }
            : {}),
        });
      } catch (error) {
        failed(error);
      } finally {
        setAdding(false);
      }
    },
    [adding, print.id, onUpdated, showToast, t, change, failed],
  );

  /** For the rename dialog: it stays open on a refusal and shows its reason. */
  const rename = useCallback(
    async (file: Target, name: string) => {
      if (name === file.name) return;
      try {
        onUpdated(await modelAfter(print.id, await printsApi.changeFile(print.id, file.id, { name })));
      } catch (error) {
        if (error instanceof UnauthorizedError) onUnauthorized?.();
        throw error;
      }
    },
    [print.id, onUpdated, onUnauthorized],
  );

  const remove = useCallback(
    async (file: Target) => {
      const ok = await confirm({
        title: t("models:supporting.removeTitle"),
        message: t("models:supporting.removeConfirm", { name: file.name }),
        confirmLabel: t("models:supporting.remove"),
        destructive: true,
      });
      if (!ok) return;
      try {
        onUpdated((await printsApi.deleteFile(print.id, file.id)).print);
        showToast({ message: t("models:supporting.removed", { name: file.name }) });
      } catch (error) {
        failed(error);
      }
    },
    [confirm, print.id, onUpdated, showToast, t, failed],
  );

  const removePlate = useCallback(
    async (plate: Target) => {
      const ok = await confirm({
        title: t("models:supporting.removeTitle"),
        message: t("models:supporting.removeConfirm", { name: plate.name }),
        confirmLabel: t("models:supporting.remove"),
        destructive: true,
      });
      if (!ok) return;
      try {
        onUpdated((await printsApi.deletePlate(print.id, plate.id)).print);
        showToast({ message: t("models:supporting.removed", { name: plate.name }) });
      } catch (error) {
        if (error instanceof LastPlateError) showToast({ message: t("models:edit.lastPlate"), severity: "error" });
        else failed(error);
      }
    },
    [confirm, print.id, onUpdated, showToast, t, failed],
  );

  const reorderPlates = useCallback(
    async (plateIds: string[]) => {
      try {
        onUpdated(await modelAfter(print.id, await printsApi.reorderPlates(print.id, plateIds)));
      } catch (error) {
        failed(error);
      }
    },
    [print.id, onUpdated, failed],
  );

  return {
    adding,
    add,
    rename,
    remove,
    removePlate,
    reorderPlates,
    makeSupporting: (file: Target) =>
      change(file, "supporting", t("models:supporting.madeSupporting", { name: file.name })),
    makePrint: (file: Target) => change(file, "prepared", t("models:supporting.madePrint", { name: file.name })),
    makePlate: (file: Target) => change(file, "plate", t("models:supporting.madePlate", { name: file.name })),
  };
}
