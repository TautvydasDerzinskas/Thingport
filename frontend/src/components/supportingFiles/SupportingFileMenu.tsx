import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import DriveFileRenameOutlineIcon from "@mui/icons-material/DriveFileRenameOutline";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import PrintDisabledOutlinedIcon from "@mui/icons-material/PrintDisabledOutlined";
import PrintOutlinedIcon from "@mui/icons-material/PrintOutlined";
import RestoreRoundedIcon from "@mui/icons-material/RestoreRounded";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import LinkIcon from "@mui/icons-material/Link";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import { useTranslation } from "react-i18next";
import type { SendTargetSummary } from "../../api/sendTargets";
import { SendKindIcon, kindOf } from "../sendTo/sendKinds";

/** Where the menu opens: beside the ⋮ that opened it, or at the pointer for a right-click. */
export type FileMenuAnchor = { element: HTMLElement } | { top: number; left: number };

const NO_TARGETS: SendTargetSummary[] = [];

/** What the model's owner may do to the file, each left out where it doesn't apply. */
export type FileManageActions = {
  /** Fetches a missing file again from the site that gave it. */
  onRestore?: () => void;
  onRename?: () => void;
  /** Makes a sliced file the model's prepared print. */
  onMakePrint?: () => void;
  /** Keeps the prepared print as a supporting file, leaving the model without one. */
  onStopPrint?: () => void;
  /** Moves a file that makes a plate on its own to the model files. */
  onMakePlate?: () => void;
  onRemove?: () => void;
};

/** A supporting file's actions: opening, downloading and linking to it, then each of the user's Send to places that
 *  takes it, then what its owner may change. */
export default function SupportingFileMenu({
  anchor,
  onClose,
  onOpen,
  onDownload,
  onCopyLink,
  sendTargets = NO_TARGETS,
  sending,
  onSend,
  manage,
}: {
  anchor: FileMenuAnchor | null;
  onClose: () => void;
  /** Left out where there's no viewer, as on a partner's model. */
  onOpen?: () => void;
  /** Left out where there's nothing to download, as for a partner's file it gave no address for. */
  onDownload?: () => void;
  /** Left out where there's no page of the file's to link to, as on a partner's model. */
  onCopyLink?: () => void;
  sendTargets?: SendTargetSummary[];
  sending?: ReadonlySet<string>;
  onSend?: (target: SendTargetSummary) => void;
  manage?: FileManageActions;
}) {
  const { t } = useTranslation(["common", "models"]);
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Menu
      open={Boolean(anchor)}
      onClose={onClose}
      anchorEl={anchor && "element" in anchor ? anchor.element : undefined}
      anchorReference={anchor && "top" in anchor ? "anchorPosition" : "anchorEl"}
      anchorPosition={anchor && "top" in anchor ? anchor : undefined}
      // Under the ⋮, opening inwards from the row's edge; a right-click's opens from the pointer, as a context menu does.
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      transformOrigin={{ vertical: "top", horizontal: anchor && "top" in anchor ? "left" : "right" }}
      // A right-click on the menu itself is the browser's, not another of ours.
      onContextMenu={(event) => event.preventDefault()}
      slotProps={{ paper: { sx: { minWidth: 220 } } }}
    >
      {onOpen && (
        <MenuItem onClick={run(onOpen)}>
          <ListItemIcon>
            <VisibilityOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.open")}</ListItemText>
        </MenuItem>
      )}
      {onDownload && (
        <MenuItem onClick={run(onDownload)}>
          <ListItemIcon>
            <DownloadOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("common:download")}</ListItemText>
        </MenuItem>
      )}
      {onCopyLink && (
        <MenuItem onClick={run(onCopyLink)}>
          <ListItemIcon>
            <LinkIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.copyLink")}</ListItemText>
        </MenuItem>
      )}
      {(onOpen || onDownload || onCopyLink) && sendTargets.length > 0 && <Divider />}
      {sendTargets.map((target) => (
        <MenuItem key={target.id} disabled={sending?.has(target.id)} onClick={run(() => onSend?.(target))}>
          <ListItemIcon>
            {sending?.has(target.id) ? (
              <CircularProgress size={16} color="inherit" />
            ) : (
              <SendKindIcon kind={kindOf(target)} size={22} />
            )}
          </ListItemIcon>
          <ListItemText primaryTypographyProps={{ variant: "body2" }}>{target.name}</ListItemText>
        </MenuItem>
      ))}
      {(onOpen || onDownload || onCopyLink || sendTargets.length > 0) &&
      (manage?.onRestore || manage?.onRename || manage?.onMakePrint || manage?.onStopPrint || manage?.onMakePlate) ? (
        <Divider />
      ) : null}
      {manage?.onRestore && (
        <MenuItem onClick={run(manage.onRestore)}>
          <ListItemIcon>
            <RestoreRoundedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.restore")}</ListItemText>
        </MenuItem>
      )}
      {manage?.onRename && (
        <MenuItem onClick={run(manage.onRename)}>
          <ListItemIcon>
            <DriveFileRenameOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.rename")}</ListItemText>
        </MenuItem>
      )}
      {manage?.onMakePrint && (
        <MenuItem onClick={run(manage.onMakePrint)}>
          <ListItemIcon>
            <PrintOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.makePrint")}</ListItemText>
        </MenuItem>
      )}
      {manage?.onStopPrint && (
        <MenuItem onClick={run(manage.onStopPrint)}>
          <ListItemIcon>
            <PrintDisabledOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.stopPrint")}</ListItemText>
        </MenuItem>
      )}
      {manage?.onMakePlate && (
        <MenuItem onClick={run(manage.onMakePlate)}>
          <ListItemIcon>
            <ViewInArOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.makePlate")}</ListItemText>
        </MenuItem>
      )}
      {manage?.onRemove &&
      (onOpen ||
        onDownload ||
        onCopyLink ||
        sendTargets.length > 0 ||
        manage.onRestore ||
        manage.onRename ||
        manage.onMakePrint ||
        manage.onStopPrint ||
        manage.onMakePlate) ? (
        <Divider />
      ) : null}
      {manage?.onRemove && (
        <MenuItem onClick={run(manage.onRemove)} sx={{ color: "error.main" }}>
          <ListItemIcon sx={{ color: "inherit" }}>
            <DeleteOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:supporting.remove")}</ListItemText>
        </MenuItem>
      )}
    </Menu>
  );
}
