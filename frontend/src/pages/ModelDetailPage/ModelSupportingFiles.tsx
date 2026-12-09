import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { Print } from "../../api/prints";
import FileDropZone from "../../components/FileDropZone";
import RenameDialog from "../../components/RenameDialog";
import AddFilesRow from "../../components/supportingFiles/AddFilesRow";
import SupportingFileViewer from "../../components/supportingFiles/SupportingFileViewer";
import SupportingFilesList, { type SupportingItem } from "../../components/supportingFiles/SupportingFilesList";
import { supportingItems } from "../../components/supportingFiles/supportingItems";
import { useDownloadPrint } from "./useDownloadPrint";
import MissingFilesBand from "../../components/supportingFiles/MissingFilesBand";
import { canBePlate, missingActions, useModelFileActions } from "./useModelFileActions";
import { useViewedFile } from "./useViewedFile";

type Props = { print: Print; onUnauthorized?: () => void };

/** The files the viewer shows: a missing one has nothing to show. */
function useViewable(files: NonNullable<Print["supporting_files"]>) {
  return useMemo(() => (files.some((file) => file.missing) ? files.filter((file) => !file.missing) : files), [files]);
}

const NO_FILES: NonNullable<Print["supporting_files"]> = [];
const NAME_MAX = 255;

/** The model page's Supporting files tab: the files kept beside its plates, to open, download, link to or send, and
 *  for the model's owner (`onUpdated`) to add, rename, move or remove, each saved at once. */
export default function ModelSupportingFiles({
  print,
  onUnauthorized,
  onUpdated,
}: Props & { onUpdated?: (print: Print) => void }) {
  const { t } = useTranslation(["models"]);
  const files = print.supporting_files ?? NO_FILES;
  const { downloadSupportingFile } = useDownloadPrint(print, onUnauthorized);
  const viewer = useViewedFile(useViewable(files));
  const actions = useModelFileActions(print, onUpdated ?? (() => {}), onUnauthorized);
  const [renaming, setRenaming] = useState<SupportingItem | null>(null);
  const items = useMemo(
    () => supportingItems({ id: print.id, supporting_files: files, prepared_print: print.prepared_print }),
    [print.id, files, print.prepared_print],
  );
  const sendTo = useMemo(() => ({ printId: print.id, onUnauthorized }), [print.id, onUnauthorized]);
  const target = (item: SupportingItem) => ({ id: item.key, name: item.name });

  const list = (
    <SupportingFilesList
      items={items}
      onOpen={(item) => viewer.open(item.key)}
      onDownload={(item) => {
        if (item.url) void downloadSupportingFile({ url: item.url, filename: item.name });
      }}
      onCopyLink={(item) => viewer.copyLink(item.key)}
      sendTo={sendTo}
      manage={
        onUpdated
          ? (item) =>
              item.missing
                ? missingActions(actions, item)
                : item.print
                  ? {
                      onRename: () => setRenaming(item),
                      onStopPrint: () => void actions.makeSupporting(target(item)),
                      onRemove: () => void actions.remove(target(item)),
                    }
                  : {
                      onRename: () => setRenaming(item),
                      onMakePrint: item.kind === "sliced" ? () => void actions.makePrint(target(item)) : undefined,
                      onMakePlate: canBePlate(item) ? () => void actions.makePlate(target(item)) : undefined,
                      onRemove: () => void actions.remove(target(item)),
                    }
          : undefined
      }
    />
  );
  const band = (
    <MissingFilesBand
      items={items}
      provider={print.source_provider}
      busy={actions.missingBusy}
      onRestore={onUpdated ? () => void actions.restoreMissing() : undefined}
      onRemove={onUpdated ? () => void actions.removeMissing() : undefined}
    />
  );
  if (!onUpdated) {
    return (
      <>
        {band}
        {list}
      </>
    );
  }

  return (
    <FileDropZone
      onFiles={(dropped) => void actions.add(dropped)}
      title={t("models:supporting.dropTitle", { title: print.title || print.name })}
      hint={t("models:supporting.dropHint")}
      disabled={actions.adding}
    >
      {band}
      {items.length > 0 ? (
        list
      ) : (
        <Box sx={{ textAlign: "center", pt: 2, pb: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {t("models:supporting.empty")}
          </Typography>
        </Box>
      )}
      <AddFilesRow
        label={t("models:supporting.add")}
        onFiles={(picked) => void actions.add(picked)}
        busy={actions.adding}
      />
      <RenameDialog
        value={renaming?.name ?? null}
        title={t("models:supporting.renameTitle")}
        maxLength={NAME_MAX}
        selectOnOpen
        onClose={() => setRenaming(null)}
        onSave={(name) => (renaming ? actions.rename(target(renaming), name) : undefined)}
      />
    </FileDropZone>
  );
}

/** The viewer, on the page itself rather than in the tab, so a link to a file opens it whichever tab is showing. */
export function ModelSupportingFileViewer({ print, onUnauthorized }: Props) {
  const files = useViewable(print.supporting_files ?? NO_FILES);
  const { downloadSupportingFile } = useDownloadPrint(print, onUnauthorized);
  const viewer = useViewedFile(files);
  return (
    <SupportingFileViewer
      open={Boolean(viewer.viewing)}
      files={files}
      selectedId={viewer.viewing}
      onSelect={viewer.open}
      onClose={viewer.close}
      onDownload={(file) => void downloadSupportingFile({ url: file.url, filename: file.filename })}
      onCopyLink={(file) => viewer.copyLink(file.id)}
    />
  );
}
