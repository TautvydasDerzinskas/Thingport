import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Collapse from "@mui/material/Collapse";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RefreshIcon from "@mui/icons-material/Refresh";
import type { BackupOverview, BackupPlace } from "../../api/backups";
import HelpTip from "../../components/HelpTip";
import { formatBytes } from "../MigratePage/parts";
import { BACKUP_GUIDE, errorText, k } from "./parts";
import { placeDetail, PlaceIcon, placeName } from "./places";

type Props = {
  folder: BackupOverview["folder"];
  places: BackupPlace[];
  /** Whether backups stay on this server too; only with a place on may they not. */
  keepHere: boolean;
  onKeepHere: (keep: boolean) => void;
  isOn: (place: BackupPlace) => boolean;
  onSwitch: (place: BackupPlace, on: boolean) => void;
  onAdd: () => void;
  onChange: (place: BackupPlace) => void;
  onCopy: (place: BackupPlace) => void;
  onRemove: (place: BackupPlace) => void;
};

function PlaceRow({
  icon,
  name,
  detail,
  onContextMenu,
  children,
}: {
  icon: React.ReactNode;
  name: React.ReactNode;
  detail: React.ReactNode;
  onContextMenu?: (event: React.MouseEvent) => void;
  children?: React.ReactNode;
}) {
  return (
    <Stack direction="row" spacing={1.5} alignItems="center" sx={{ py: 1 }} onContextMenu={onContextMenu}>
      <Box sx={{ display: "flex", color: "text.secondary" }} aria-hidden>
        {icon}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" fontWeight={600} component="div">
          {name}
        </Typography>
        <Typography variant="caption" component="div" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
          {detail}
        </Typography>
      </Box>
      {children}
    </Stack>
  );
}

/** Where backups go: the folder on this server, and the places each one is copied to. */
export default function SaveTo({
  folder,
  places,
  keepHere,
  onKeepHere,
  isOn,
  onSwitch,
  onAdd,
  onChange,
  onCopy,
  onRemove,
}: Props) {
  const { t, i18n } = useTranslation("app");
  const [menu, setMenu] = React.useState<{
    /** Its button, or where it was right-clicked. */
    at: HTMLElement | { left: number; top: number };
    place: BackupPlace;
  } | null>(null);
  const act = (action: (place: BackupPlace) => void) => () => {
    const place = menu?.place;
    setMenu(null);
    if (place) action(place);
  };
  return (
    <Box sx={{ pt: 1.5 }}>
      <Typography variant="body2" fontWeight={600} component="h3">
        {t(k("places.title"))}
        <HelpTip text={t(k("places.help"))} />
      </Typography>
      <PlaceRow
        icon={<DnsOutlinedIcon fontSize="small" />}
        name={
          <>
            {t(k("places.server"))}
            <HelpTip text={t(k("settings.folderHelp"))} />
          </>
        }
        detail={
          <>
            <Box component="code" sx={{ fontFamily: "monospace" }}>
              {folder.path}
            </Box>{" "}
            {folder.free_bytes !== null &&
              t(k("settings.free"), { size: formatBytes(folder.free_bytes, i18n.language) })}{" "}
            <Link href={`${BACKUP_GUIDE}#another-disk`} target="_blank" rel="noopener noreferrer">
              {t(k("sameDisk.action"))}
            </Link>
          </>
        }
      >
        {places.length > 0 && (
          <Switch
            checked={keepHere || !places.some(isOn)}
            disabled={!places.some(isOn)}
            onChange={(event) => onKeepHere(event.target.checked)}
            slotProps={{ input: { "aria-label": t(k("places.server")) } }}
          />
        )}
      </PlaceRow>
      <Collapse in={!keepHere && places.some(isOn)}>
        <Typography variant="caption" component="p" color="warning.main" sx={{ m: 0, pb: 1 }}>
          {t(k("places.notHere"))}
        </Typography>
      </Collapse>
      {places.map((place) => (
        <PlaceRow
          key={place.id}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ at: { left: event.clientX, top: event.clientY }, place });
          }}
          icon={<PlaceIcon place={place} fontSize="small" />}
          name={
            <Stack direction="row" spacing={0.5} alignItems="center">
              <span>{placeName(t, place)}</span>
              {place.encrypted && (
                <Tooltip title={t(k("places.encrypted"))}>
                  <LockOutlinedIcon sx={{ fontSize: 15 }} color="action" titleAccess={t(k("places.encrypted"))} />
                </Tooltip>
              )}
            </Stack>
          }
          detail={
            <>
              {placeDetail(place)}
              {place.error && (
                <Box component="span" sx={{ display: "block", color: "warning.main" }}>
                  {errorText(t, place.error.code)}
                </Box>
              )}
            </>
          }
        >
          <Tooltip title={t(k("places.actions"))}>
            <IconButton
              size="small"
              aria-label={t(k("places.actions"))}
              onClick={(event) => setMenu({ at: event.currentTarget, place })}
            >
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Switch
            checked={isOn(place)}
            onChange={(event) => onSwitch(place, event.target.checked)}
            slotProps={{ input: { "aria-label": placeName(t, place) } }}
          />
        </PlaceRow>
      ))}
      <Button size="small" startIcon={<AddIcon />} onClick={onAdd} sx={{ mt: 0.5 }}>
        {t(k("places.add"))}
      </Button>
      <Menu
        open={menu !== null}
        onClose={() => setMenu(null)}
        {...(menu && !(menu.at instanceof HTMLElement)
          ? { anchorReference: "anchorPosition" as const, anchorPosition: menu.at }
          : { anchorEl: (menu?.at as HTMLElement | undefined) ?? null })}
      >
        <MenuItem onClick={act(onCopy)} disabled={!menu?.place.enabled}>
          <ListItemIcon>
            <RefreshIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>
            {/* Its row says another instance uses it, and what this does to that one. */}
            {t(k(menu?.place.error?.code === "place_taken" ? "places.takeOver" : "places.copyNow"))}
          </ListItemText>
        </MenuItem>
        <MenuItem onClick={act(onChange)}>
          <ListItemIcon>
            <EditOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t(k(menu?.place.kind === "drive" ? "drive.again" : "places.change"))}</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={act(onRemove)}>
          <ListItemIcon>
            <LinkOffIcon fontSize="small" color="error" />
          </ListItemIcon>
          <ListItemText>{t(k("places.disconnect"))}</ListItemText>
        </MenuItem>
      </Menu>
    </Box>
  );
}
