import React, { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { UnauthorizedError } from "../../api/client";
import type { ImportOutcome, MakerworldProfileScope } from "../../api/imports";
import { printsApi, type Print } from "../../api/prints";
import { newUploadTally, uploadToasts } from "./uploadToasts";
import { useNotifications } from "../Layout/NotificationsContext";
import { entriesFromFileList, isSystemFile, type UploadEntry } from "../../utils/uploadTree";
import { useCollectionImportPrompt } from "./CollectionImportModal";
import { useImportAsPrompt } from "./ImportAsDialog";
import { createUploadFlow } from "./uploadFlow";
import { useImportQueue } from "../importQueue/ImportQueueContext";
import { createImportSubmit, createPromptChain } from "./importSubmit";
import { useToast } from "../ToastProvider";

type Props = {
  onUploaded: () => void;
  categoryId?: string | null;
  onUnauthorized?: () => void;
  /** A submitted link failed, and its toast offers the import dialog back, with what was in it. */
  onTryAgain: (links: string, scope: MakerworldProfileScope) => void;
};

/** `modals` must be rendered by the caller alongside the menu. */
export function useUploadImport({ onUploaded, categoryId, onUnauthorized, onTryAgain }: Props) {
  const { t } = useTranslation("app");
  const showToast = useToast();
  const { refresh: refreshNotifications } = useNotifications();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  // Links on their way: the dialog has closed, and nothing else shows it until the server answers.
  const [submitting, setSubmitting] = useState(0);
  const importAsPrompt = useImportAsPrompt();
  const collectionPrompt = useCollectionImportPrompt();
  const showPrompt = useMemo(() => createPromptChain(), []);
  const queue = useImportQueue();
  const isBusy = uploading || importAsPrompt.isOpen || collectionPrompt.isOpen;

  // A plain upload has no metadata yet, so open it straight in edit mode.
  const openForEditing = (print: Print) => {
    navigate(`/models/${print.id}?edit=${print.id}`);
  };

  // Only what was imported before the server answered: anything that waits its turn doesn't jump.
  const openForViewing = (print: Print) => {
    navigate(`/models/${print.id}`);
  };

  const flow = createUploadFlow({
    categoryId,
    t,
    ask: (config) => showPrompt(() => importAsPrompt.prompt(config)),
    onUnauthorized,
  });

  const uploadEntries = async (entries: UploadEntry[]) => {
    if (!entries.length) return;
    setUploading(true);
    // Files that make no model, such as a document or picture alone, are tallied apart: one toast names them.
    const tally = newUploadTally();
    let signedOut = false;
    try {
      await flow.uploadPlanned(entries, tally);
      if (tally.batched) {
        await printsApi.uploadSummary(tally.batchPrintIds, tally.batchFailed).catch((err) => {
          if (err instanceof UnauthorizedError) throw err;
          console.error("Upload summary failed", err);
        });
      }
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) throw err;
      signedOut = true;
      onUnauthorized?.();
    } finally {
      setUploading(false);
    }
    // Signed out part-way: what came in before still came in, so it's still named.
    if (signedOut) {
      for (const toast of uploadToasts(tally, t)) showToast(toast);
      return;
    }
    void refreshNotifications();
    if (tally.uploaded) {
      onUploaded();
      if (tally.uploaded === 1 && tally.prints.length === 1) openForEditing(tally.prints[0]);
    }
    for (const toast of uploadToasts(tally, t)) showToast(toast);
  };

  const onFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const entries = entriesFromFileList(e.target.files || []);
    if (entries.length) await uploadEntries(entries);
    if (inputRef.current) inputRef.current.value = "";
  };

  const onFolderPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const entries = entriesFromFileList(e.target.files || []).filter((entry) => !isSystemFile(entry.file.name));
    if (entries.length) await uploadEntries(entries);
    if (folderInputRef.current) folderInputRef.current.value = "";
  };

  const triggerUpload = () => inputRef.current?.click();
  const triggerFolderUpload = () => folderInputRef.current?.click();

  const fileInput = <input ref={inputRef} type="file" onChange={onFilePick} multiple hidden />;

  // One picker can't take both files and folders: `webkitdirectory` makes it folder-only. React has no
  // typed prop for it, so it's set on the element.
  const folderInput = (
    <input
      ref={(el) => {
        folderInputRef.current = el;
        el?.setAttribute("webkitdirectory", "");
      }}
      type="file"
      onChange={onFolderPick}
      hidden
    />
  );

  const showImportedToast = (imported: Print & { import_outcome?: ImportOutcome }) => {
    const name = imported.title || imported.name;
    const key =
      imported.import_outcome === "profile_added"
        ? "uploadBar.profileAdded"
        : imported.import_outcome === "already_imported"
          ? "uploadBar.alreadyInLibrary"
          : "uploadBar.imported";
    showToast({ message: t(key, { name }) });
  };

  const links = createImportSubmit({
    queue,
    categoryId,
    t,
    toast: showToast,
    chooseImportAs: flow.choose,
    showCollectionPrompt: (config) => showPrompt(() => collectionPrompt.prompt(config)),
    onImported: (imported) => {
      showImportedToast(imported);
      onUploaded();
      openForViewing(imported);
    },
    onUnauthorized,
    onTryAgain,
    // An import that ran at once has written its notification: show it on the bell now, not at the next poll.
    onSettled: () => void refreshNotifications(),
  });

  const tracked =
    <Args extends unknown[]>(submit: (...args: Args) => Promise<void>) =>
    async (...args: Args) => {
      setSubmitting((count) => count + 1);
      try {
        await submit(...args);
      } finally {
        setSubmitting((count) => count - 1);
      }
    };

  return {
    fileInput,
    folderInput,
    uploading,
    submitting: submitting > 0,
    isBusy,
    triggerUpload,
    triggerFolderUpload,
    submitImport: tracked(links.submitImport),
    submitImportMany: tracked(links.submitImportMany),
    modals: (
      <>
        {importAsPrompt.modal}
        {collectionPrompt.modal}
      </>
    ),
  };
}
