import { useTranslation } from "react-i18next";
import Divider from "@mui/material/Divider";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DownloadIcon from "@mui/icons-material/Download";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import RestoreIcon from "@mui/icons-material/Restore";
import type { StorageFile } from "../../api/admin";
import { MANIFESTS, isProviderId } from "../../providers/index.generated";
import type { FileAction } from "./storageBrowserModel";

/** Where the menu opens: at its ⋮ button, or where the row was right-clicked. */
export type MenuAnchor = { element: HTMLElement } | { top: number; left: number };

type Props = {
  file: StorageFile;
  actions: FileAction[];
  anchor: MenuAnchor;
  onPick: (action: FileAction) => void;
  onClose: () => void;
};

const ICONS = {
  open: OpenInNewIcon,
  show: FolderOpenOutlinedIcon,
  download: DownloadIcon,
  restore: RestoreIcon,
  forget: LinkOffIcon,
  delete: DeleteOutlineIcon,
} as const;
// What changes the model goes after a divider.
const CHANGES: ReadonlySet<FileAction> = new Set(["forget", "delete"]);

export const siteName = (site: string | null) => (site && isProviderId(site) ? MANIFESTS[site].name : (site ?? ""));

/** A stored file's actions, from its ⋮ or a right-click on its row (mock 8-2A). */
export default function StorageFileMenu({ file, actions, anchor, onPick, onClose }: Props) {
  const { t } = useTranslation("app");
  return (
    <Menu
      open
      onClose={onClose}
      {...("element" in anchor
        ? { anchorEl: anchor.element }
        : { anchorReference: "anchorPosition" as const, anchorPosition: anchor })}
      slotProps={{ paper: { sx: { minWidth: 200 } } }}
    >
      {/* Flat, as a menu's list reads its own children: a Fragment would hide them from its keyboard focus. */}
      {actions.flatMap((action, index) => {
        const Icon = ICONS[action];
        const destructive = action === "delete";
        const divider = CHANGES.has(action) && index > 0 && !CHANGES.has(actions[index - 1]);
        return [
          ...(divider ? [<Divider key={`${action}-divider`} />] : []),
          <MenuItem
            key={action}
            onClick={() => {
              onClose();
              onPick(action);
            }}
            sx={destructive ? { color: "error.main" } : undefined}
          >
            <ListItemIcon sx={destructive ? { color: "error.main" } : undefined}>
              <Icon fontSize="small" />
            </ListItemIcon>
            <ListItemText>
              {t(`adminSettings.storageBrowser.actions.${action}`, { site: siteName(file.site) })}
            </ListItemText>
          </MenuItem>,
        ];
      })}
    </Menu>
  );
}
