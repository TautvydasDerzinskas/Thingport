import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { LastPlateError, UnauthorizedError } from "../../api/client";
import {
  FilesRefusedError,
  printsApi,
  type AddedFileResult,
  type ContentKind,
  type ModelFileRole,
  type Print,
} from "../../api/prints";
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

/** The model as a saved change left it: the server's answer, or read again when the answer couldn't carry it. */
export async function modelAfter(printId: string, answer: { print?: Print }): Promise<Print> {
  return answer.print ?? (await printsApi.get(printId));
}

const PLATE_KINDS: ReadonlySet<ContentKind> = new Set(["mesh", "laser", "sliced"]);

/** Whether a supporting file can move to the model files, as the server takes one: a mesh, laser or sliced file, or
 *  an F3D, the one CAD file that can be a plate. */
export function canBePlate(file: { kind?: ContentKind | null; name: string }): boolean {
  return (!!file.kind && PLATE_KINDS.has(file.kind)) || file.name.toLowerCase().endsWith(".f3d");
}

/** A batch of files to add and the key it goes under. */
export type AddKey = { batch: string; opId: string };

/** The key to add `files` under: an unsettled try's (no answer came, or the model couldn't be read after it) when it
 *  sent the same files in the same order, so the server answers with what that try saved rather than save them twice;
 *  a new one otherwise. */
export function addKeyFor(
  files: readonly File[],
  as: string | undefined,
  unsettled: readonly AddKey[],
  newId: () => string,
): AddKey {
  const batch = batchOf(files, as);
  return unsettled.find((key) => key.batch === batch) ?? { batch, opId: newId() };
}

/** What tells one batch from another: its files, in order, by name, size and date, and the role asked for. */
function batchOf(files: readonly File[], as: string | undefined): string {
  return JSON.stringify([as ?? null, ...files.map((file) => [file.name, file.size, file.lastModified])]);
}

// Every addition not known to have settled, by model, for as long as the page is open: whichever view sent it, and
// however many went since, the same files sent again go under its key.
const unsettledAdds = new Map<string, AddKey[]>();

// Each addition on its way, by model and batch: the same files sent again meanwhile, from any view, wait for its answer
// rather than go on their own, which could each start again under a new key and save the files twice.
const sendingAdds = new Map<string, Promise<{ answer: unknown; key: AddKey }>>();

// Refusals that say a key can't serve these files any more: it saved other files, or what it saved is gone since.
const STALE_KEY = new Set(["operation_key_reused", "operation_result_gone"]);

/** Sends an addition under its key (addKeyFor), kept until `settle` is called once its answer is in. Files refused
 *  under a key that can't serve them any more (other files that only look like an unsettled try's, or the same ones
 *  after what it saved was removed) go again at once under one of their own. The same files sent again while one is
 *  on its way share its answer, and the first sender settles it. */
export async function addUnderKey<T>(
  printId: string,
  files: readonly File[],
  as: string | undefined,
  send: (opId: string) => Promise<T>,
  newId: () => string = newLocalId,
): Promise<{ answer: T; settle: () => void }> {
  const keep = () => {
    const pending = unsettledAdds.get(printId) ?? [];
    const key = addKeyFor(files, as, pending, newId);
    if (!pending.includes(key)) unsettledAdds.set(printId, [...pending, key]);
    return key;
  };
  const forget = (key: AddKey) => {
    const left = (unsettledAdds.get(printId) ?? []).filter((one) => one !== key);
    if (left.length) unsettledAdds.set(printId, left);
    else unsettledAdds.delete(printId);
  };
  const id = JSON.stringify([printId, batchOf(files, as)]);
  const running = sendingAdds.get(id);
  if (running) return { answer: (await running).answer as T, settle: () => undefined };
  const run = (async () => {
    let key = keep();
    let answer: T;
    try {
      answer = await send(key.opId);
    } catch (error) {
      if (!(error instanceof FilesRefusedError) || !STALE_KEY.has(error.code ?? "")) throw error;
      forget(key);
      key = keep();
      answer = await send(key.opId);
    }
    return { answer, key };
  })();
  sendingAdds.set(id, run);
  try {
    const { answer, key } = await run;
    return { answer, settle: () => forget(key) };
  } finally {
    sendingAdds.delete(id);
  }
}

/** What a model's owner does to its files, on the model page and in Edit model: add them (each where its kind says,
 *  or as supporting files), rename one, make it the print, a model file or a supporting file, remove it, or put the
 *  plates in order. Each saves at once and hands the server's model to `onUpdated`. */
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
        const { answer, settle } = await addUnderKey(print.id, files, as, (opId) =>
          printsApi.addFiles(print.id, files, { opId, as }),
        );
        const { results } = answer;
        onUpdated(await modelAfter(print.id, answer));
        settle();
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
