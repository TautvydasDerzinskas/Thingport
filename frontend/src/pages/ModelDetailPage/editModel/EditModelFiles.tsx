import { useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import NoteAddOutlinedIcon from "@mui/icons-material/NoteAddOutlined";
import type { Plate, Print } from "../../../api/prints";
import FileDropZone from "../../../components/FileDropZone";
import HelpTip from "../../../components/HelpTip";
import RenameDialog from "../../../components/RenameDialog";
import AddFilesRow from "../../../components/supportingFiles/AddFilesRow";
import SupportingFilesList, { type SupportingItem } from "../../../components/supportingFiles/SupportingFilesList";
import { supportingItems } from "../../../components/supportingFiles/supportingItems";
import type { FileMenuAnchor } from "../../../components/supportingFiles/SupportingFileMenu";
import TypeTile from "../../../components/supportingFiles/TypeTile";
import { folderLabel } from "../../../utils/fileFolders";
import { formatFileSize } from "../../../utils/fileSize";
import { useDownloadPrint } from "../useDownloadPrint";
import MissingFilesBand from "../../../components/supportingFiles/MissingFilesBand";
import { canBePlate, canBeSupporting, missingActions, useModelFileActions } from "../useModelFileActions";

const NAME_MAX = 255;

type Renaming = { id: string; name: string };

/** Edit model's Files: the model files in their order and the supporting files beside them, each change saved as it's
 *  made. Files added go where their kind says, with a toast saying where; dropped on the section, the same. */
export default function EditModelFiles({
  print,
  onUpdated,
  onUnauthorized,
}: {
  print: Print;
  onUpdated: (print: Print) => void;
  onUnauthorized?: () => void;
}) {
  const { t } = useTranslation(["models", "common"]);
  const actions = useModelFileActions(print, onUpdated, onUnauthorized);
  const { downloadSupportingFile } = useDownloadPrint(print, onUnauthorized);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [menu, setMenu] = useState<{ plate: Plate; anchor: FileMenuAnchor } | null>(null);
  const [moving, setMoving] = useState(false);
  const plates = print.plates.toSorted((a, b) => a.position - b.position);
  // The last plate can go while a script or CAD file stays for the model to stand on (Q1).
  const standsWithout = (print.supporting_files ?? []).some(
    (file) => file.content_kind === "script" || file.content_kind === "cad",
  );
  const supporting = supportingItems(print);
  const target = (item: SupportingItem) => ({ id: item.key, name: item.name });

  const move = async (at: number, dir: -1 | 1) => {
    const ids = plates.map((plate) => plate.id);
    const to = at + dir;
    if (to < 0 || to >= ids.length || moving) return;
    [ids[at], ids[to]] = [ids[to], ids[at]];
    setMoving(true);
    try {
      await actions.reorderPlates(ids);
    } finally {
      setMoving(false);
    }
  };
  const opened = menu?.plate;
  const run = (action: () => void) => () => {
    setMenu(null);
    action();
  };

  return (
    <FileDropZone
      onFiles={(files) => void actions.add(files)}
      title={t("models:supporting.dropTitle", { title: print.title || print.name })}
      hint={t("models:supporting.dropHint")}
      disabled={actions.adding}
    >
      <Stack spacing={2.5}>
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 0.5, display: "flex", alignItems: "center", gap: 0.5 }}>
            {t("models:edit.modelFiles")}
            <HelpTip text={t("models:edit.modelFilesHelp")} />
          </Typography>
          <Stack spacing={0.5}>
            {plates.map((plate, at) => {
              const actionsLabel = t("models:supporting.actionsFor", { name: plate.filename });
              const details = [plate.folder ? folderLabel(plate.folder) : null, formatFileSize(plate.size)]
                .filter(Boolean)
                .join(" · ");
              return (
                <Stack
                  key={plate.id}
                  direction="row"
                  alignItems="center"
                  spacing={1}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ plate, anchor: { top: event.clientY, left: event.clientX } });
                  }}
                  sx={{ border: 1, borderColor: "divider", borderRadius: 1, pl: 1, pr: 0.5, py: 0.5 }}
                >
                  <TypeTile kind={plate.content_kind} view={plate.caps?.view} size={28} />
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" noWrap title={plate.filename}>
                      {plate.filename}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      noWrap
                      component="div"
                      sx={{ display: "flex", alignItems: "center", gap: 0.5 }}
                    >
                      {plate.folder && <FolderOutlinedIcon aria-hidden sx={{ fontSize: 13, flexShrink: 0 }} />}
                      {details}
                    </Typography>
                  </Box>
                  <Tooltip title={t("models:edit.moveFileUp")}>
                    <span>
                      <IconButton
                        size="small"
                        aria-label={t("models:edit.moveFileUp")}
                        disabled={moving || at === 0}
                        onClick={() => void move(at, -1)}
                      >
                        <ArrowUpwardIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={t("models:edit.moveFileDown")}>
                    <span>
                      <IconButton
                        size="small"
                        aria-label={t("models:edit.moveFileDown")}
                        disabled={moving || at === plates.length - 1}
                        onClick={() => void move(at, 1)}
                      >
                        <ArrowDownwardIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={actionsLabel}>
                    <IconButton
                      size="small"
                      aria-label={actionsLabel}
                      aria-haspopup="menu"
                      onClick={(event) => setMenu({ plate, anchor: { element: event.currentTarget } })}
                    >
                      <MoreVertIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              );
            })}
          </Stack>
          <AddFilesRow
            label={t("models:supporting.add")}
            onFiles={(files) => void actions.add(files)}
            busy={actions.adding}
          />
        </Box>

        <Box>
          <Typography variant="subtitle2" sx={{ mb: 0.5, display: "flex", alignItems: "center", gap: 0.5 }}>
            {t("models:supporting.title")}
            <HelpTip text={t("models:edit.supportingFilesHelp")} />
          </Typography>
          <MissingFilesBand
            items={supporting}
            provider={print.source_provider}
            busy={actions.missingBusy}
            onRestore={() => void actions.restoreMissing()}
            onRemove={() => void actions.removeMissing()}
          />
          {supporting.length > 0 ? (
            <SupportingFilesList
              items={supporting}
              onDownload={(item) => {
                if (item.url) void downloadSupportingFile({ url: item.url, filename: item.name });
              }}
              manage={(item) =>
                item.missing
                  ? missingActions(actions, item)
                  : item.print
                    ? {
                        onRename: () => setRenaming(target(item)),
                        onStopPrint: () => void actions.makeSupporting(target(item)),
                        onRemove: () => void actions.remove(target(item)),
                      }
                    : {
                        onRename: () => setRenaming(target(item)),
                        onMakePrint: item.kind === "sliced" ? () => void actions.makePrint(target(item)) : undefined,
                        onMakePlate: canBePlate(item) ? () => void actions.makePlate(target(item)) : undefined,
                        onRemove: () => void actions.remove(target(item)),
                      }
              }
            />
          ) : (
            <Typography variant="body2" color="text.secondary" sx={{ py: 0.5 }}>
              {t("models:supporting.empty")}
            </Typography>
          )}
          <AddFilesRow
            label={t("models:supporting.addSupporting")}
            onFiles={(files) => void actions.add(files, "supporting")}
            busy={actions.adding}
          />
        </Box>
      </Stack>

      <Menu
        open={Boolean(menu)}
        onClose={() => setMenu(null)}
        anchorEl={menu && "element" in menu.anchor ? menu.anchor.element : undefined}
        anchorReference={menu && "top" in menu.anchor ? "anchorPosition" : "anchorEl"}
        anchorPosition={menu && "top" in menu.anchor ? menu.anchor : undefined}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: menu && "top" in menu.anchor ? "left" : "right" }}
        onContextMenu={(event) => event.preventDefault()}
        slotProps={{ paper: { sx: { minWidth: 220 } } }}
      >
        <MenuItem onClick={run(() => opened && setRenaming({ id: opened.id, name: opened.filename }))}>
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.rename")}</ListItemText>
        </MenuItem>
        <MenuItem
          disabled={!opened || !canBeSupporting(opened, plates.length)}
          onClick={run(() => opened && void actions.makeSupporting({ id: opened.id, name: opened.filename }))}
        >
          <ListItemIcon>
            <NoteAddOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.makeSupporting")}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem
          disabled={plates.length <= 1 && !standsWithout}
          onClick={run(() => opened && void actions.removePlate({ id: opened.id, name: opened.filename }))}
          sx={{ color: "error.main" }}
        >
          <ListItemIcon sx={{ color: "inherit" }}>
            <DeleteOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.remove")}</ListItemText>
        </MenuItem>
      </Menu>
      <RenameDialog
        value={renaming?.name ?? null}
        title={t("models:supporting.renameTitle")}
        maxLength={NAME_MAX}
        selectOnOpen
        onClose={() => setRenaming(null)}
        onSave={(name) => (renaming ? actions.rename(renaming, name) : undefined)}
      />
    </FileDropZone>
  );
}
