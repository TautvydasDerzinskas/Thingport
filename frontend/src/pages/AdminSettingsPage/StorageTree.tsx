import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Collapse from "@mui/material/Collapse";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import ListItemButton from "@mui/material/ListItemButton";
import Skeleton from "@mui/material/Skeleton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import type { StorageListing } from "../../api/admin";
import { formatFileSize } from "../../utils/fileSize";
import { sortFolders, type SortBy } from "./storageBrowserModel";

type Props = {
  /** The folders read so far, by path; "" is the top. */
  listings: ReadonlyMap<string, StorageListing>;
  /** The folders that couldn't be read, by path, each with why. */
  errors: ReadonlyMap<string, string>;
  /** The folder the list shows. */
  selected: string;
  expanded: ReadonlySet<string>;
  sortBy: SortBy;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  /** Reads a folder that couldn't be read again. */
  onRetry: (path: string) => void;
};

type Node = { path: string; name: string; bytes: number | null; openable: boolean };

/** The storage browser's sidebar (mock 8-1B): the folders as a tree, each with its size, read as they're opened. A
 *  folder opens in the list on a click; its arrow shows what's in it here without leaving the one listed. */
export default function StorageTree({
  listings,
  errors,
  selected,
  expanded,
  sortBy,
  onToggle,
  onSelect,
  onRetry,
}: Props) {
  const { t } = useTranslation(["app", "common"]);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const root = listings.get("");

  const renderNode = (node: Node, depth: number) => {
    const listing = listings.get(node.path);
    const error = errors.get(node.path);
    const open = expanded.has(node.path);
    const toggleLabel = t(open ? "adminSettings.storageBrowser.collapse" : "adminSettings.storageBrowser.expand", {
      name: node.name,
    });
    // Once read, a folder with no folders in it has nothing to open here.
    const leaf = listing !== undefined && listing.folders.length === 0;
    return (
      <Box key={node.path} component="li" sx={{ listStyle: "none" }}>
        {/* The arrow beside the folder's button, not in it, so each is a control of its own. */}
        <Box sx={{ display: "flex", alignItems: "center", pl: depth * 1.5 }}>
          {leaf || !node.openable ? (
            <Box sx={{ width: 28, flexShrink: 0 }} />
          ) : (
            <Tooltip title={toggleLabel} enterDelay={500}>
              <IconButton
                size="small"
                aria-label={toggleLabel}
                aria-expanded={open}
                onClick={() => onToggle(node.path)}
                sx={{ p: 0.25 }}
              >
                <ChevronRightIcon
                  fontSize="small"
                  sx={{
                    transform: open ? "rotate(90deg)" : "none",
                    transition: reduced ? "none" : "transform 150ms ease-out",
                  }}
                />
              </IconButton>
            </Tooltip>
          )}
          <ListItemButton
            dense
            selected={node.path === selected}
            aria-current={node.path === selected ? "true" : undefined}
            onClick={() => onSelect(node.path)}
            disabled={!node.openable}
            sx={{ px: 0.75, py: 0.25, borderRadius: 1, minWidth: 0 }}
          >
            <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }} title={node.name}>
              {node.name}
            </Typography>
            {node.bytes !== null && (
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, ml: 1 }}>
                {formatFileSize(node.bytes)}
              </Typography>
            )}
          </ListItemButton>
        </Box>
        {!leaf && node.openable && (
          <Collapse in={open} timeout={reduced ? 0 : 200} unmountOnExit>
            {listing ? (
              <Box component="ul" sx={{ p: 0, m: 0 }}>
                {sortFolders(listing.folders, sortBy).map((folder) =>
                  renderNode(
                    {
                      path: folder.path,
                      name: folder.label ?? folder.name,
                      bytes: folder.bytes,
                      // With nothing listed below a folder the disk couldn't list, there's nothing to open.
                      openable: !(folder.error_code !== null && !folder.files),
                    },
                    depth + 1,
                  ),
                )}
              </Box>
            ) : error ? (
              <Typography
                variant="caption"
                color="text.secondary"
                component="div"
                title={error}
                sx={{ pl: 4 + (depth + 1) * 1.5, pr: 1, py: 0.5 }}
              >
                {t("adminSettings.storageBrowser.cantReadFolder")} ·{" "}
                <Link component="button" type="button" variant="caption" onClick={() => onRetry(node.path)}>
                  {t("common:retry")}
                </Link>
              </Typography>
            ) : (
              <Skeleton height={28} sx={{ ml: 2 + (depth + 1) * 1.5, mr: 1 }} />
            )}
          </Collapse>
        )}
      </Box>
    );
  };

  return (
    <Box component="nav" aria-label={t("adminSettings.storageBrowser.tree")}>
      <Box component="ul" sx={{ p: 0.5, m: 0 }}>
        {renderNode(
          { path: "", name: t("adminSettings.storageBrowser.root"), bytes: root?.total.bytes ?? null, openable: true },
          0,
        )}
      </Box>
    </Box>
  );
}
