import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import LinearProgress from "@mui/material/LinearProgress";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import UploadFileOutlinedIcon from "@mui/icons-material/UploadFileOutlined";
import { uploadBackup } from "../../api/backups";
import { UnauthorizedError } from "../../api/client";
import HelpTip from "../../components/HelpTip";
import { useToast } from "../../components/ToastProvider";
import { formatBytes } from "../MigratePage/parts";
import { errorText, IconTile, k, requestCode } from "./parts";

type Props = {
  disabled: boolean;
  /** The file is in the list now, under this id. */
  onReady: (id: string) => void;
  onUnauthorized?: () => void;
};

/** The strip that takes a downloaded backup file back, and shows how far it is. */
export default function RestoreFile({ disabled, onReady, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const showToast = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [upload, setUpload] = React.useState<{ sent: number; size: number } | null>(null);
  const stop = React.useRef<AbortController | null>(null);

  // Leaving the page ends it: nothing would send the rest.
  React.useEffect(() => () => stop.current?.abort(), []);
  const sending = upload !== null;
  React.useEffect(() => {
    if (!sending) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [sending]);

  const take = async (file: File) => {
    const mine = new AbortController();
    stop.current = mine;
    setUpload({ sent: 0, size: file.size });
    try {
      const id = await uploadBackup(file, (sent) => setUpload({ sent, size: file.size }), mine.signal);
      if (!mine.signal.aborted) onReady(id);
    } catch (err) {
      if (mine.signal.aborted) return;
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: errorText(t, requestCode(err)), severity: "error" });
    } finally {
      setUpload(null);
    }
  };

  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", flexWrap: { xs: "wrap", sm: "nowrap" }, gap: 1.5 }}>
        <IconTile icon={<UploadFileOutlinedIcon />} />
        <Box sx={{ flex: 1, minWidth: 180 }}>
          <Typography variant="body2" fontWeight={600} component="div">
            {t(k("restore.fileTitle"))}
            <HelpTip text={t(k("restore.fileHelp"))} />
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {!upload
              ? t(k("restore.fileText"))
              : upload.sent < upload.size
                ? t(k("restore.uploading"), {
                    done: formatBytes(upload.sent, i18n.language),
                    total: formatBytes(upload.size, i18n.language),
                  })
                : t(k("restore.checkingFile"))}
          </Typography>
        </Box>
        {upload ? (
          <Button size="small" onClick={() => stop.current?.abort()}>
            {t("common:cancel")}
          </Button>
        ) : (
          <Button size="small" variant="outlined" disabled={disabled} onClick={() => input.current?.click()}>
            {t(k("restore.choose"))}
          </Button>
        )}
        <input
          ref={input}
          type="file"
          accept=".tar,application/x-tar"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Emptied, so the same file can be picked again after an error.
            event.target.value = "";
            if (file) void take(file);
          }}
        />
      </Box>
      {upload && (
        <LinearProgress
          variant={upload.sent < upload.size ? "determinate" : "indeterminate"}
          value={(upload.sent / upload.size) * 100}
          aria-label={t(k("restore.fileTitle"))}
          sx={{ mt: 1.5, height: 6, borderRadius: 1 }}
        />
      )}
    </Paper>
  );
}
