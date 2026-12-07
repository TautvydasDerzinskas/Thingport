import { useRef } from "react";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/Add";

/** A dashed row closing a list of files: it opens the file picker, and with `busy` shows that files are being added. */
export default function AddFilesRow({
  label,
  onFiles,
  busy,
  accept,
}: {
  label: string;
  onFiles: (files: File[]) => void;
  busy?: boolean;
  /** The picker's file types; any file when left out. */
  accept?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={accept}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
      <ButtonBase
        onClick={() => input.current?.click()}
        disabled={busy}
        aria-busy={busy}
        sx={(theme) => ({
          width: "100%",
          mt: 0.5,
          py: 0.75,
          px: 1,
          gap: 0.75,
          justifyContent: "flex-start",
          borderRadius: 1,
          border: `1px dashed ${theme.palette.divider}`,
          color: "text.secondary",
          transition: theme.transitions.create(["border-color", "background-color", "color"], { duration: 150 }),
          "&:hover": {
            borderColor: theme.palette.primary.main,
            color: "primary.main",
            bgcolor: alpha(theme.palette.primary.main, 0.04),
          },
          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
          "@media (prefers-reduced-motion: reduce)": { transition: "none" },
        })}
      >
        {busy ? <CircularProgress size={16} /> : <AddIcon fontSize="small" />}
        <Typography variant="body2">{label}</Typography>
      </ButtonBase>
    </>
  );
}
