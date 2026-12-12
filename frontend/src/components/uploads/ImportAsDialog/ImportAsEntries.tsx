import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Checkbox from "@mui/material/Checkbox";
import Typography from "@mui/material/Typography";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import { alpha } from "@mui/material/styles";
import { formatFileSize } from "../../../utils/fileSize";
import { extensionTag, folderState, mixedState, treeRows, type ImportAsEntry } from "./importAs";

type Props = {
  entries: readonly ImportAsEntry[];
  selected: ReadonlySet<string>;
  /** The files that make a model on their own, as the server says: their tags stand out. */
  standing: ReadonlySet<string>;
  disabled: boolean;
  onToggleFile: (path: string) => void;
  onToggleFolder: (files: readonly string[]) => void;
};

const INDENT = 2.25;

/** The files to import as a tree, each with its checkbox; a folder's ticks or unticks everything below it. */
export default function ImportAsEntries({
  entries,
  selected,
  standing,
  disabled,
  onToggleFile,
  onToggleFolder,
}: Props) {
  const { t } = useTranslation("app");
  const rows = useMemo(() => treeRows(entries), [entries]);

  return (
    <Box
      sx={{ border: 1, borderColor: "divider", borderRadius: 1, maxHeight: 320, overflow: "auto", py: 0.5 }}
      data-testid="import-as-entries"
    >
      {rows.map((row) => {
        const isFolder = row.type === "folder";
        const state = isFolder ? folderState(row.files, selected) : selected.has(row.path) ? "all" : "none";
        const tag = row.type === "file" ? extensionTag(row.path) : "";
        return (
          <Box
            key={`${row.type}:${row.path}`}
            component="label"
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              minWidth: 0,
              pl: 0.5 + row.depth * INDENT,
              pr: 1.5,
              cursor: disabled ? "default" : "pointer",
              "&:hover": { bgcolor: disabled ? undefined : "action.hover" },
            }}
          >
            <Checkbox
              size="small"
              checked={state === "all"}
              indeterminate={state === "some"}
              inputRef={mixedState(state === "some")}
              disabled={disabled}
              onChange={() => (row.type === "folder" ? onToggleFolder(row.files) : onToggleFile(row.path))}
              sx={{ p: 0.75 }}
            />
            {isFolder ? (
              <FolderOutlinedIcon fontSize="small" sx={{ color: "text.secondary" }} />
            ) : (
              <Box
                component="span"
                data-stands-alone={standing.has(row.path) || undefined}
                sx={(theme) => {
                  const lead = standing.has(row.path);
                  return {
                    flex: "none",
                    minWidth: 38,
                    px: 0.5,
                    py: 0.125,
                    borderRadius: 0.75,
                    textAlign: "center",
                    fontSize: "0.65rem",
                    fontWeight: 700,
                    letterSpacing: 0.3,
                    color: lead ? "primary.main" : "text.secondary",
                    bgcolor: alpha(lead ? theme.palette.primary.main : theme.palette.text.primary, lead ? 0.12 : 0.06),
                  };
                }}
              >
                {tag || "—"}
              </Box>
            )}
            <Typography
              variant="body2"
              noWrap
              title={row.path}
              sx={{ flex: 1, minWidth: 0, fontWeight: isFolder ? 600 : undefined }}
            >
              {isFolder ? `${row.name}/` : row.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ flex: "none" }}>
              {row.type === "folder"
                ? t("importAs.files", { count: row.files.length })
                : formatFileSize(row.entry.size)}
            </Typography>
          </Box>
        );
      })}
    </Box>
  );
}
