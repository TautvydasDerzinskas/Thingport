import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LastPlateError, UnauthorizedError } from "../../api/client";
import {
  FilesRefusedError,
  outcomeUnknown,
  PlateSetChangedError,
  PrintApiError,
  printsApi,
  type AddedFileResult,
  type ContentKind,
  type ModelFileRole,
  type Print,
  type SiteFilesRestore,
} from "../../api/prints";
import type { SkipReason } from "../../api/imports";
import { isProviderId, MANIFESTS } from "../../providers/index.generated";
import { useConfirm } from "../../components/ConfirmProvider";
import { useToast } from "../../components/ToastProvider";
import { newLocalId } from "../../utils/localId";

type Target = { id: string; name: string };

/** The toast after an addition: where each file went, and which weren't added and why. */
export function addedToastText(
  results: AddedFileResult[],
  t: (key: string, options?: Record<string, unknown>) => string,
  platesAfter: number,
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
    // Undo only where it can't be mistaken for one of several, and not for the model's only plate, which stays one.
    undoPlate: results.length === 1 && platesAfter > 1 ? undoPlate : null,
  };
}

const REASON_KEY: Record<SkipReason, string> = {
  kind: "kind",
  off: "off",
  limit: "limit",
  "same-name": "sameName",
  gallery: "gallery",
  fetch: "fetch",
};

/** The toast after a restore of missing files: how many came back, or that they wait for Thingport Grab's next visit to
 *  `site`, and which didn't, grouped by why. */
export function restoredToastText(
  answer: { restored: readonly string[]; left: readonly { name: string; reason: SkipReason }[]; waiting?: boolean },
  t: (key: string, options?: Record<string, unknown>) => string,
  site: string | null = null,
): { message: string; severity: "success" | "info" | "warning" | "error" } {
  const parts: string[] = [];
  if (answer.waiting) parts.push(t("models:supporting.restoreWaiting", { site: site ?? "" }));
  if (answer.restored.length) parts.push(t("models:supporting.restored", { count: answer.restored.length }));
  const byReason = new Map<SkipReason, string[]>();
  for (const file of answer.left) byReason.set(file.reason, [...(byReason.get(file.reason) ?? []), file.name]);
  for (const [reason, names] of byReason) {
    parts.push(
      t("models:supporting.notRestored", {
        names: names.join(", "),
        reason: t(`app:importQueue.skipped.reason.${REASON_KEY[reason]}`),
      }),
    );
  }
  if (!parts.length) return { message: t("models:supporting.nothingToRestore"), severity: "success" };
  const severity =
    answer.left.length === 0 ? "success" : answer.restored.length || answer.waiting ? "warning" : "error";
  return { message: parts.join(". "), severity: answer.waiting && severity === "success" ? "info" : severity };
}

/** The model as a saved change left it: the server's answer, or read again when the answer couldn't carry it. */
export async function modelAfter(printId: string, answer: { print?: Print }): Promise<Print> {
  return answer.print ?? (await printsApi.get(printId));
}

/** An order asked for, put onto the plates there are now: those it names that are still there, in its order, then
 *  any it didn't name, in their own order at the end. */
export function orderOnto(asked: readonly string[], plates: readonly { id: string; position: number }[]): string[] {
  const current = plates.toSorted((a, b) => a.position - b.position).map((plate) => plate.id);
  const there = new Set(current);
  const kept = [...new Set(asked.filter((id) => there.has(id)))];
  const named = new Set(kept);
  return [...kept, ...current.filter((id) => !named.has(id))];
}

const REORDER_ATTEMPTS = 3;

/** Sends a plate order. When another editor added or removed a plate since, the model is read again (`onRead` gets
 *  it, so the page shows the plates there are) and the order asked for goes onto those, a few times at most: the one
 *  asked for each time, so a plate it didn't name keeps its place among the others whatever came in between. */
export async function sendPlateOrder(
  printId: string,
  plateIds: readonly string[],
  onRead: (print: Print) => void,
): Promise<Print> {
  let order = [...plateIds];
  for (let attempt = 1; ; attempt++) {
    try {
      return await modelAfter(printId, await printsApi.reorderPlates(printId, order));
    } catch (error) {
      if (!(error instanceof PlateSetChangedError)) throw error;
      const current = await printsApi.get(printId);
      onRead(current);
      if (attempt >= REORDER_ATTEMPTS) throw error;
      order = orderOnto(plateIds, current.plates);
    }
  }
}

/** A refused change that may be saved all the same: its names are, though a file didn't move (`rename_unfinished`), or
 *  its outcome is still being settled (`still_settling`). */
export function maybeSaved(error: unknown): boolean {
  return error instanceof PrintApiError && (error.code === "rename_unfinished" || error.code === "still_settling");
}

const PLATE_KINDS: ReadonlySet<ContentKind> = new Set(["mesh", "laser", "sliced"]);

/** Whether a supporting file can move to the model files, as the server takes one: a mesh, laser or sliced file, or
 *  an F3D, the one CAD file that can be a plate, and never junk ("._part.f3d") or a .gltf, which needs the files it
 *  names and is packed into a GLB only as it arrives. */
export function canBePlate(file: { kind?: ContentKind | null; name: string }): boolean {
  if (file.kind === "junk" || file.name.toLowerCase().endsWith(".gltf")) return false;
  return (!!file.kind && PLATE_KINDS.has(file.kind)) || file.name.toLowerCase().endsWith(".f3d");
}

/** Whether a model file can move to the supporting files, as the server lets one: another plate stays, and it isn't
 *  a print profile's. */
export function canBeSupporting(plate: { profile_id?: string | null }, plateCount: number): boolean {
  return plateCount > 1 && !plate.profile_id;
}

/** A batch of files to add and the key it goes under. */
export type AddKey = { batch: string; files: readonly File[]; opId: string };

/** The key to add `files` under: an unsettled try's (no answer came, or the model couldn't be read after it) when it
 *  sent the same files, byte for byte, in the same order, so the server answers with what that try saved rather than
 *  save them twice; a new one otherwise, which leaves other tries' keys be. */
export async function addKeyFor(
  files: readonly File[],
  as: string | undefined,
  unsettled: readonly AddKey[],
  newId: () => string,
): Promise<AddKey> {
  const batch = batchOf(files, as);
  for (const key of unsettled) if (key.batch === batch && (await sameBytes(key.files, files))) return key;
  return { batch, files, opId: newId() };
}

/** What tells one batch from another: its files, in order, by name, size and date, and the role asked for. */
function batchOf(files: readonly File[], as: string | undefined): string {
  return JSON.stringify([as ?? null, ...files.map((file) => [file.name, file.size, file.lastModified])]);
}

// Every addition not known to have settled, by model, for as long as the page is open: whichever view sent it, and
// however many went since, the same files sent again go under its key.
const unsettledAdds = new Map<string, AddKey[]>();

// The views each unsettled key is kept for: every one that has had an answer under it and not shown the model since,
// whichever send it came from. One that couldn't read the model keeps it, open or closed, until it has.
const keptFor = new Map<AddKey, Set<object>>();

// Calls that don't say which view they come from count as one.
const SOME_VIEW = {};

// Views closed since: one can't show the model any more, so its hold lasts only until another view that had the latest
// answer under the same key has shown it. The key is still kept across the close, for the same files sent again.
const closedViews = new WeakSet<object>();

/** Tells the additions' keys a view is open or closed (setViewClosed in an effect's cleanup). */
export function setViewClosed(view: object, closed: boolean): void {
  if (closed) closedViews.add(view);
  else closedViews.delete(view);
}

// Each addition on its way, by model and batch: the same files sent again meanwhile, from any view, wait for its answer
// rather than go on their own, which could each start again under a new key and save the files twice.
type Sending = { files: readonly File[]; run: Promise<{ answer: unknown; key: AddKey }> };
const sendingAdds = new Map<string, Sending>();

// The send each unsettled key last had an answer from.
const lastAnswered = new Map<AddKey, Sending>();

const PIECE = 1 << 20;

/** Whether two lists of files that look the same (batchOf) hold the same bytes, read a piece at a time. Files that
 *  can't be read any more (moved or changed on disk since) count as other files. */
async function sameBytes(these: readonly File[], those: readonly File[]): Promise<boolean> {
  try {
    for (const [i, file] of these.entries()) {
      const other = those[i];
      if (file === other) continue;
      for (let at = 0; at < file.size; at += PIECE) {
        const [a, b] = await Promise.all([
          file.slice(at, at + PIECE).arrayBuffer(),
          other.slice(at, at + PIECE).arrayBuffer(),
        ]);
        const x = new Uint8Array(a);
        const y = new Uint8Array(b);
        if (x.length !== y.length || x.some((byte, j) => byte !== y[j])) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

// Refusals that say a key can't serve these files any more: it saved other files, or what it saved is gone since.
const STALE_KEY = new Set(["operation_key_reused", "operation_result_gone"]);

/** Sends an addition under its key (addKeyFor), kept until every `view` that had an answer under it has called its
 *  `settle`, once it has shown the model. Files refused under a key that can't serve them any more (other files that
 *  only look like an unsettled try's, or the same ones after what it saved was removed) go again at once under one of
 *  their own. The same files sent again while one is on its way share its answer; other files that only look the same
 *  go after it, as they would had it finished. */
export async function addUnderKey<T>(
  printId: string,
  files: readonly File[],
  as: string | undefined,
  send: (opId: string) => Promise<T>,
  { view = SOME_VIEW, newId = newLocalId }: { view?: object; newId?: () => string } = {},
): Promise<{ answer: T; settle: () => void }> {
  const keep = async () => {
    const key = await addKeyFor(files, as, unsettledAdds.get(printId) ?? [], newId);
    const pending = unsettledAdds.get(printId) ?? [];
    if (!pending.includes(key)) unsettledAdds.set(printId, [...pending, key]);
    return key;
  };
  const forget = (key: AddKey) => {
    keptFor.delete(key);
    lastAnswered.delete(key);
    const left = (unsettledAdds.get(printId) ?? []).filter((one) => one !== key);
    if (left.length) unsettledAdds.set(printId, left);
    else unsettledAdds.delete(printId);
  };
  const shared = async (sending: Sending) => {
    const { answer, key } = await sending.run;
    lastAnswered.set(key, sending);
    // Held from the answer on, and put back should the other views have let go of it meanwhile.
    keptFor.set(key, (keptFor.get(key) ?? new Set()).add(view));
    const pending = unsettledAdds.get(printId) ?? [];
    if (!pending.includes(key)) unsettledAdds.set(printId, [...pending, key]);
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      const holding = keptFor.get(key);
      holding?.delete(view);
      // Shown the model after the latest answer under the key, this view stands for any closed one that couldn't. Not
      // after an older one: a closed view may hold a later answer, one whose outcome isn't known.
      if (lastAnswered.get(key) === sending) {
        for (const one of holding ?? []) if (closedViews.has(one)) holding?.delete(one);
      }
      if (!holding?.size) forget(key);
    };
    return { answer: answer as T, settle };
  };
  const id = JSON.stringify([printId, batchOf(files, as)]);
  const running = sendingAdds.get(id);
  if (running) {
    if (await sameBytes(running.files, files)) return shared(running);
    await running.run.catch(() => undefined);
    return addUnderKey(printId, files, as, send, { view, newId });
  }
  const sending: Sending = {
    files,
    run: (async () => {
      let key = await keep();
      let answer: T;
      try {
        answer = await send(key.opId);
      } catch (error) {
        if (!(error instanceof FilesRefusedError) || !STALE_KEY.has(error.code ?? "")) throw error;
        forget(key);
        key = await keep();
        answer = await send(key.opId);
      }
      return { answer, key };
    })().finally(() => {
      if (sendingAdds.get(id) === sending) sendingAdds.delete(id);
    }),
  };
  sendingAdds.set(id, sending);
  return shared(sending);
}

/** Whether an addition's answer says what became of each file: none failed in a way that may still have saved it,
 *  which only the same key sent again can find out without saving it twice. */
export function eachOutcomeKnown(results: readonly AddedFileResult[]): boolean {
  return !results.some((one) => !one.ok && outcomeUnknown(one));
}

/** A missing file's menu, for its owner: fetching it again where its site can give it, or removing its entry. */
export function missingActions(
  actions: Pick<ReturnType<typeof useModelFileActions>, "restoreMissing" | "removeMissing">,
  item: { key: string; name: string; restore?: SiteFilesRestore },
): { onRestore?: () => void; onRemove: () => void } {
  return {
    onRestore: item.restore ? () => void actions.restoreMissing([item.key]) : undefined,
    onRemove: () => void actions.removeMissing([item.key], item.name),
  };
}

/** What a model's owner does to its files, on the model page and in Edit model: add them (each where its kind says,
 *  or as supporting files), rename one, make it the print, a model file or a supporting file, remove it, or put the
 *  plates in order. Each saves at once and hands the server's model to `onUpdated`. */
export function useModelFileActions(print: Print, onUpdated: (print: Print) => void, onUnauthorized?: () => void) {
  const { t } = useTranslation(["models", "common", "app"]);
  const showToast = useToast();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [missingBusy, setMissingBusy] = useState<"restore" | "remove" | null>(null);
  const view = useRef({});
  useEffect(() => {
    const mine = view.current;
    // Open again on a remount, as a strict render's second mount is.
    setViewClosed(mine, false);
    return () => setViewClosed(mine, true);
  }, []);

  const failed = useCallback(
    (error: unknown) => {
      if (error instanceof UnauthorizedError) return onUnauthorized?.();
      showToast({ message: error instanceof Error ? error.message : t("models:edit.updateFailed"), severity: "error" });
    },
    [onUnauthorized, showToast, t],
  );

  /** After a refusal that may have saved all the same, the model as the server has it now. */
  const rereadIfSaved = useCallback(
    async (error: unknown) => {
      // A read that fails leaves the page as it was, and the refusal is shown either way.
      if (maybeSaved(error)) await printsApi.get(print.id).then(onUpdated, () => undefined);
    },
    [print.id, onUpdated],
  );

  const change = useCallback(
    async (file: Target, role: ModelFileRole, done: string) => {
      try {
        onUpdated(await modelAfter(print.id, await printsApi.changeFile(print.id, file.id, { role })));
        showToast({ message: done });
      } catch (error) {
        await rereadIfSaved(error);
        failed(error);
      }
    },
    [print.id, onUpdated, showToast, failed, rereadIfSaved],
  );

  const add = useCallback(
    async (files: File[], as?: "supporting") => {
      if (!files.length || adding) return;
      setAdding(true);
      try {
        const { answer, settle } = await addUnderKey(
          print.id,
          files,
          as,
          (opId) => printsApi.addFiles(print.id, files, { opId, as }),
          { view: view.current },
        );
        const { results } = answer;
        const after = await modelAfter(print.id, answer);
        onUpdated(after);
        if (eachOutcomeKnown(results)) settle();
        const toast = addedToastText(results, t, after.plates.length);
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
        await rereadIfSaved(error);
        throw error;
      }
    },
    [print.id, onUpdated, onUnauthorized, rereadIfSaved],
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

  /** Fetches the missing files `fileIds` names, else every one the model's site gave, again from that site. */
  const restoreMissing = useCallback(
    async (fileIds?: string[]) => {
      if (missingBusy) return;
      setMissingBusy("restore");
      try {
        const answer = await printsApi.restoreMissingFiles(print.id, fileIds);
        // What came back is known even when the model can't be read after it, which is said on its own.
        const provider = print.source_provider;
        const site = provider && isProviderId(provider) ? MANIFESTS[provider].name : null;
        showToast({ ...restoredToastText(answer, t, site), keep: true });
        await modelAfter(print.id, answer).then(onUpdated, failed);
      } catch (error) {
        // A restore the gateway gave up waiting for goes on, so what's back already is shown.
        if (!(error instanceof UnauthorizedError)) await printsApi.get(print.id).then(onUpdated, () => undefined);
        failed(error);
      } finally {
        setMissingBusy(null);
      }
    },
    [missingBusy, print.id, print.source_provider, onUpdated, showToast, t, failed],
  );

  /** Removes the entries of the missing files `fileIds` names (one is `name`), else of every missing one, once the
   *  owner confirms. */
  const removeMissing = useCallback(
    async (fileIds?: string[], name?: string) => {
      if (missingBusy) return;
      const count = fileIds?.length ?? (print.supporting_files ?? []).filter((file) => file.missing).length;
      // A model with no plates keeps the entries of what it stands on while all of it is missing.
      const standing = !print.plates.length;
      const asked = name
        ? t("models:supporting.removeMissingOne", { name })
        : t("models:supporting.removeMissingConfirm", { count });
      const ok = await confirm({
        title: t("models:supporting.removeMissingTitle"),
        message: standing ? `${asked} ${t("models:supporting.removeMissingKeeps")}` : asked,
        confirmLabel: t("models:supporting.remove"),
        destructive: true,
      });
      if (!ok) return;
      setMissingBusy("remove");
      try {
        const answer = await printsApi.removeMissingFiles(print.id, fileIds);
        const removed = t("models:supporting.removedMissing", { count: answer.removed.length });
        const kept = standing ? count - answer.removed.length : 0;
        showToast({
          message: kept > 0 ? `${removed}. ${t("models:supporting.keptMissing", { count: kept })}` : removed,
          keep: true,
        });
        await modelAfter(print.id, answer).then(onUpdated, failed);
      } catch (error) {
        // A removal whose answer was lost may have gone through, so the entries left are shown.
        if (!(error instanceof UnauthorizedError)) await printsApi.get(print.id).then(onUpdated, () => undefined);
        failed(error);
      } finally {
        setMissingBusy(null);
      }
    },
    [missingBusy, print.id, print.supporting_files, print.plates, confirm, onUpdated, showToast, t, failed],
  );

  const reorderPlates = useCallback(
    async (plateIds: string[]) => {
      try {
        onUpdated(await sendPlateOrder(print.id, plateIds, onUpdated));
      } catch (error) {
        failed(error);
      }
    },
    [print.id, onUpdated, failed],
  );

  return {
    adding,
    add,
    missingBusy,
    restoreMissing,
    removeMissing,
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
