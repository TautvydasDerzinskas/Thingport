import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RestoreIcon from "@mui/icons-material/Restore";
import WarningAmberRoundedIcon from "@mui/icons-material/WarningAmberRounded";
import { type Backup, type BackupPlace, backupsApi } from "../../api/backups";
import { formatBytes } from "../MigratePage/parts";
import { k } from "./parts";
import { WhereIcons } from "./places";

type Props = {
  backup: Backup;
  places: BackupPlace[];
  /** Something is running, so nothing may be restored. */ busy: boolean;
  onRestore: (backup: Backup) => void;
  onDelete: (backup: Backup) => void;
};

/** One backup in the page's list: when it was made, what it holds, and its actions. */
export default function BackupRow({ backup, places, busy, onRestore, onDelete }: Props) {
  const { t, i18n } = useTranslation("app");
  const [menu, setMenu] = React.useState<{ anchor: HTMLElement | null; at?: { left: number; top: number } } | null>(
    null,
  );
  const close = () => setMenu(null);
  const incomplete = backup.unreadable > 0;
  const when = new Date(backup.created_at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const line = [
    t(k("list.models"), { count: backup.models }),
    formatBytes(backup.bytes, i18n.language),
    t(k(`list.${backup.trigger}`)),
  ].join(" · ");
  const status = incomplete ? t(k("list.unreadable"), { count: backup.unreadable }) : t(k("list.complete"));

  return (
    <Box
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ anchor: null, at: { left: event.clientX, top: event.clientY } });
      }}
      sx={{
        display: "flex",
        alignItems: "center",
        flexWrap: { xs: "wrap", sm: "nowrap" },
        gap: 1.5,
        px: 2,
        py: 1.25,
        "@keyframes backupRowIn": { from: { opacity: 0, transform: "translateY(4px)" }, to: { opacity: 1 } },
        animation: "backupRowIn 200ms ease-out",
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <Tooltip title={status}>
        {incomplete ? (
          <WarningAmberRoundedIcon fontSize="small" color="warning" titleAccess={status} />
        ) : (
          <CheckCircleIcon fontSize="small" color="primary" titleAccess={status} />
        )}
      </Tooltip>
      <Stack sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" fontWeight={600}>
          {when}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {line}
        </Typography>
        {incomplete && (
          <Typography variant="caption" color="warning.main">
            {status}
          </Typography>
        )}
      </Stack>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: { xs: "none", sm: "block" }, whiteSpace: "nowrap" }}
      >
        {t(k("list.added"), { size: formatBytes(backup.added_bytes, i18n.language) })}
      </Typography>
      <WhereIcons backup={backup} places={places} />
      <Button
        size="small"
        variant="outlined"
        startIcon={<RestoreIcon />}
        onClick={() => onRestore(backup)}
        disabled={busy}
        sx={{ flexShrink: 0 }}
      >
        {t(k("list.restore"))}
      </Button>
      <Tooltip title={t(k("list.actions"))}>
        <IconButton
          size="small"
          aria-label={t(k("list.actions"))}
          onClick={(event) => setMenu({ anchor: event.currentTarget })}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu
        open={menu !== null}
        anchorEl={menu?.anchor ?? null}
        anchorReference={menu?.at ? "anchorPosition" : "anchorEl"}
        anchorPosition={menu?.at}
        onClose={close}
      >
        <MenuItem component="a" href={backupsApi.downloadUrl(backup.id)} download onClick={close}>
          <ListItemIcon>
            <FileDownloadOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t(k("list.download"))}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem
          onClick={() => {
            close();
            onDelete(backup);
          }}
        >
          <ListItemIcon>
            <DeleteOutlineIcon fontSize="small" color="error" />
          </ListItemIcon>
          <ListItemText>{t(k("list.delete"))}</ListItemText>
        </MenuItem>
      </Menu>
    </Box>
  );
}
