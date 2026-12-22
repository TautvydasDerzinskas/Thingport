import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Divider from "@mui/material/Divider";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { UnauthorizedError } from "../../api/client";
import { BACKUP_KEEP_OPTIONS, backupsApi, type BackupOverview, type BackupSettings } from "../../api/backups";
import HelpTip from "../../components/HelpTip";
import Segmented from "../../components/controls/Segmented";
import { formatBytes } from "../MigratePage/parts";
import { BACKUP_GUIDE, errorText, k, localZone, requestCode, settingsToSave, weekdayName } from "./parts";

type Props = {
  settings: BackupSettings;
  folder: BackupOverview["folder"];
  onSaved: (settings: BackupSettings) => void;
  onClose: () => void;
  onUnauthorized?: () => void;
};

// From Monday, as most of the app's languages have it.
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

function Row({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }} sx={{ py: 1.5 }}>
      <Typography variant="body2" fontWeight={600} component="div" sx={{ flex: "1 0 auto" }}>
        {label}
        {help && <HelpTip text={help} />}
      </Typography>
      {children}
    </Stack>
  );
}

/** When automatic backups run and how many are kept. Off until it's saved with a schedule. */
export default function BackupSettingsDialog({ settings, folder, onSaved, onClose, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  // Opened from "Set up", daily is what's offered; nothing is on until it's saved.
  const [draft, setDraft] = React.useState<BackupSettings>(
    settings.schedule === "off" ? { ...settings, schedule: "daily" } : settings,
  );
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const change = (patch: Partial<BackupSettings>) => setDraft((previous) => ({ ...previous, ...patch }));
  const off = draft.schedule === "off";
  const toSave = settingsToSave(settings, draft, localZone());

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await backupsApi.saveSettings(toSave));
      onClose();
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(errorText(t, requestCode(err)));
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="backup-settings-title">
      <DialogTitle id="backup-settings-title">{t(k("auto.title"))}</DialogTitle>
      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 1 }}>
            {error}
          </Alert>
        )}
        <Stack divider={<Divider flexItem />}>
          <Row label={t(k("settings.schedule"))} help={t(k("settings.scheduleHelp"))}>
            <Segmented
              label={t(k("settings.schedule"))}
              value={draft.schedule}
              options={(["off", "daily", "weekly"] as const).map((value) => ({
                value,
                label: t(k(`settings.${value}`)),
              }))}
              onChange={(schedule) => change({ schedule })}
            />
          </Row>
          {draft.schedule === "weekly" && (
            <Row label={t(k("settings.day"))}>
              <Segmented
                label={t(k("settings.day"))}
                value={String(draft.weekday)}
                options={WEEKDAYS.map((day) => ({
                  value: String(day),
                  label: weekdayName(day, i18n.language, "short"),
                }))}
                onChange={(day) => change({ weekday: Number(day) })}
              />
            </Row>
          )}
          {!off && (
            <Row label={t(k("settings.time"))}>
              <Typography variant="caption" color="text.secondary">
                {toSave.time_zone}
              </Typography>
              <TextField
                type="time"
                size="small"
                value={draft.time}
                onChange={(event) => change({ time: event.target.value })}
                slotProps={{ htmlInput: { "aria-label": t(k("settings.time")) } }}
              />
            </Row>
          )}
          {!off && (
            <Row label={t(k("settings.keep"))} help={t(k("settings.keepHelp"))}>
              <Segmented
                label={t(k("settings.keep"))}
                value={String(draft.keep)}
                options={BACKUP_KEEP_OPTIONS.map((keep) => ({ value: String(keep), label: String(keep) }))}
                onChange={(keep) => change({ keep: Number(keep) })}
              />
            </Row>
          )}
          <Row label={t(k("settings.folder"))} help={t(k("settings.folderHelp"))}>
            <Box sx={{ textAlign: { sm: "right" }, minWidth: 0 }}>
              <Typography variant="body2" component="code" sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>
                {folder.path}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="div">
                {folder.free_bytes !== null &&
                  t(k("settings.free"), { size: formatBytes(folder.free_bytes, i18n.language) })}{" "}
                <Link href={`${BACKUP_GUIDE}#another-disk`} target="_blank" rel="noopener noreferrer">
                  {t(k("sameDisk.action"))}
                </Link>
              </Typography>
            </Box>
          </Row>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving}>
          {t("common:cancel")}
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={saving || (!off && !draft.time)}>
          {t("common:save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
