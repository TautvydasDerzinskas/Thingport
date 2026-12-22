import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import LogoutIcon from "@mui/icons-material/Logout";
import RestoreIcon from "@mui/icons-material/Restore";
import type { Backup } from "../../api/backups";
import { k } from "./parts";

type Props = {
  backup: Backup;
  busy: boolean;
  onRestore: (options: { safety: boolean }) => void;
  onClose: () => void;
};

function Line({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Stack direction="row" spacing={1.5}>
      <Box sx={{ display: "flex", pt: "1px", color: "text.secondary" }} aria-hidden>
        {icon}
      </Box>
      <Typography variant="body2">{children}</Typography>
    </Stack>
  );
}

/** Asks before everything goes back to a backup's moment, with what that means and a backup of now first. */
export default function RestoreDialog({ backup, busy, onRestore, onClose }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const [safety, setSafety] = React.useState(true);
  const when = new Date(backup.created_at).toLocaleString(i18n.language, { dateStyle: "long", timeStyle: "short" });
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="restore-title">
      <DialogTitle id="restore-title">{t(k("restore.title"))}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          <Line icon={<RestoreIcon fontSize="small" />}>
            {t(k("restore.goesBack"), { time: when, models: t(k("list.models"), { count: backup.models }) })}
          </Line>
          <Line icon={<LogoutIcon fontSize="small" />}>{t(k("restore.signsOut"))}</Line>
          <Box
            component="label"
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              px: 1.5,
              py: 1,
              border: 1,
              borderColor: "divider",
              borderRadius: 2,
              cursor: "pointer",
            }}
          >
            <Box sx={{ flex: 1 }}>
              <Typography variant="body2" fontWeight={600}>
                {t(k("restore.safety"))}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t(k("restore.safetyHelp"))}
              </Typography>
            </Box>
            <Switch checked={safety} onChange={(event) => setSafety(event.target.checked)} disabled={busy} />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={busy}>
          {t("common:cancel")}
        </Button>
        <Button variant="contained" color="error" onClick={() => onRestore({ safety })} disabled={busy}>
          {t(k("restore.confirm"))}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
