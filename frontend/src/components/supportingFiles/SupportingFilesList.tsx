import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Tooltip from "@mui/material/Tooltip";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import { useTranslation } from "react-i18next";
import type { ContentKind, FileCaps } from "../../api/prints";
import type { ModelFile } from "../../pages/ModelDetailPage/useOpenInSlicer";
import { useSendTo } from "../../pages/ModelDetailPage/useSendTo";
import { legacyCaps } from "../../utils/fileCaps";
import { formatFileSize } from "../../utils/fileSize";
import SupportingFileMenu, { type FileManageActions, type FileMenuAnchor } from "./SupportingFileMenu";
import TypeTile from "./TypeTile";

/** One of the files kept beside a model's plates, as the list shows it. */
export type SupportingItem = {
  key: string;
  name: string;
  folder: string | null;
  size: number | null;
  /** API-relative; null where there's nothing to download, as for a partner's file it gave no address for. */
  url: string | null;
  kind?: ContentKind;
  caps?: FileCaps;
  /** The model's prepared print: marked as it, and not opened in the viewer, which shows the supporting files. */
  print?: boolean;
};

/** As Send to takes a file: by the key it sends (the file's own id, or "prepared" for the print, as the send route names
 *  it) and the name each place's file types are read from. */
export function toModelFile(item: SupportingItem): ModelFile {
  return {
    key: item.print ? "prepared" : item.key,
    url: item.url ?? "",
    filename: item.name,
    launchFilename: item.name,
    index: -1,
    plate: null,
    folder: item.folder,
    caps: item.caps ?? legacyCaps(item.name, "supporting"),
  };
}

/** A row's type tile, name (marked when it's the print) and details. */
function row(item: SupportingItem, details: string, printLabel: string) {
  return (
    <>
      <ListItemIcon sx={{ minWidth: 44 }}>
        <TypeTile kind={item.kind} view={item.caps?.view} size={32} />
      </ListItemIcon>
      <ListItemText
        primary={
          item.print ? (
            <Box component="span" sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
              <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {item.name}
              </Box>
              <Chip
                component="span"
                label={printLabel}
                size="small"
                color="primary"
                variant="outlined"
                sx={{ height: 20, flexShrink: 0, fontWeight: 600 }}
              />
            </Box>
          ) : (
            item.name
          )
        }
        secondary={details || undefined}
        primaryTypographyProps={{ noWrap: true, title: item.name }}
      />
    </>
  );
}

/** A model's supporting files: each with its type, folder and size, and a menu (also on right-click) to download it or,
 *  with `sendTo`, send it to one of the user's places. */
export default function SupportingFilesList({
  items,
  onOpen,
  onDownload,
  onCopyLink,
  sendTo,
  manage,
}: {
  items: SupportingItem[];
  /** Where there's a viewer: a row's click opens its file there too. */
  onOpen?: (item: SupportingItem) => void;
  onDownload: (item: SupportingItem) => void;
  onCopyLink?: (item: SupportingItem) => void;
  sendTo?: { printId: string; onUnauthorized?: () => void };
  /** For the model's owner: what the open menu's file may have done to it. */
  manage?: (item: SupportingItem) => FileManageActions;
}) {
  const { t } = useTranslation(["models"]);
  const [menu, setMenu] = useState<{ item: SupportingItem; anchor: FileMenuAnchor } | null>(null);
  // Only the open menu's file is offered to the places, each filtering by its own file types.
  const entry = useMemo(() => (menu && sendTo && menu.item.url ? toModelFile(menu.item) : null), [menu, sendTo]);
  const send = useSendTo(sendTo?.printId ?? "", entry, sendTo?.onUnauthorized);
  const targets = useMemo(() => [...send.menu, ...send.buttons], [send.menu, send.buttons]);
  const opened = menu?.item;
  const printLabel = t("models:supporting.printChip");

  return (
    <>
      <List dense disablePadding>
        {items.map((item) => {
          const label = t("models:supporting.actionsFor", { name: item.name });
          const details = [item.folder, item.size == null ? null : formatFileSize(item.size)]
            .filter(Boolean)
            .join(" · ");
          return (
            <ListItem
              key={item.key}
              disableGutters
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ item, anchor: { top: event.clientY, left: event.clientX } });
              }}
              secondaryAction={
                <Tooltip title={label}>
                  <IconButton
                    edge="end"
                    size="small"
                    aria-label={label}
                    aria-haspopup="menu"
                    onClick={(event) => setMenu({ item, anchor: { element: event.currentTarget } })}
                  >
                    <MoreVertIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              }
            >
              {onOpen && !item.print ? (
                <ListItemButton onClick={() => onOpen(item)} sx={{ borderRadius: 1, pl: 1 }}>
                  {row(item, details, printLabel)}
                </ListItemButton>
              ) : onOpen ? (
                // In line with the rows that open.
                <Box sx={{ display: "flex", alignItems: "center", flex: 1, minWidth: 0, pl: 1, py: 0.5 }}>
                  {row(item, details, printLabel)}
                </Box>
              ) : (
                row(item, details, printLabel)
              )}
            </ListItem>
          );
        })}
      </List>
      <SupportingFileMenu
        anchor={menu?.anchor ?? null}
        onClose={() => setMenu(null)}
        onOpen={opened && onOpen && !opened.print ? () => onOpen(opened) : undefined}
        onDownload={opened?.url ? () => onDownload(opened) : undefined}
        onCopyLink={opened && onCopyLink && !opened.print ? () => onCopyLink(opened) : undefined}
        sendTargets={targets}
        sending={send.sending}
        onSend={(target) => void send.send(target)}
        manage={opened && manage ? manage(opened) : undefined}
      />
    </>
  );
}
