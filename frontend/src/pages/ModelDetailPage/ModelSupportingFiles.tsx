import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import type { ContentKind, Print } from "../../api/prints";
import FileDropZone from "../../components/FileDropZone";
import RenameDialog from "../../components/RenameDialog";
import AddFilesRow from "../../components/supportingFiles/AddFilesRow";
import SupportingFileViewer from "../../components/supportingFiles/SupportingFileViewer";
import SupportingFilesList, { type SupportingItem } from "../../components/supportingFiles/SupportingFilesList";
import { useDownloadPrint } from "./useDownloadPrint";
import { useModelFileActions } from "./useModelFileActions";
import { useViewedFile } from "./useViewedFile";

type Props = { print: Print; onUnauthorized?: () => void };

const NO_FILES: NonNullable<Print["supporting_files"]> = [];
/** Kinds that make a plate on their own, so may move to the model files. */
const PLATE_KINDS: ReadonlySet<ContentKind> = new Set(["mesh", "laser", "sliced"]);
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
  const viewer = useViewedFile(files);
  const actions = useModelFileActions(print, onUpdated ?? (() => {}), onUnauthorized);
  const [renaming, setRenaming] = useState<SupportingItem | null>(null);
  const items = useMemo<SupportingItem[]>(
    () =>
      files.map((file) => ({
        key: file.id,
        name: file.filename,
        folder: file.folder ?? null,
        size: file.size,
        url: file.url,
        kind: file.content_kind,
        caps: file.caps,
      })),
    [files],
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
          ? (item) => ({
              onRename: () => setRenaming(item),
              onMakePrint: item.kind === "sliced" ? () => void actions.makePrint(target(item)) : undefined,
              onMakePlate:
                item.kind && PLATE_KINDS.has(item.kind) ? () => void actions.makePlate(target(item)) : undefined,
              onRemove: () => void actions.remove(target(item)),
            })
          : undefined
      }
    />
  );
  if (!onUpdated) return list;

  return (
    <FileDropZone
      onFiles={(dropped) => void actions.add(dropped)}
      title={t("models:supporting.dropTitle", { title: print.title || print.name })}
      hint={t("models:supporting.dropHint")}
      disabled={actions.adding}
    >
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
  const files = print.supporting_files ?? NO_FILES;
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
