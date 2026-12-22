import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Divider from "@mui/material/Divider";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { UnauthorizedError } from "../../api/client";
import {
  BACKUP_KEEP_OPTIONS,
  type BackupPlace,
  backupsApi,
  type BackupOverview,
  type BackupSettings,
} from "../../api/backups";
import { useConfirm } from "../../components/ConfirmProvider";
import { useToast } from "../../components/ToastProvider";
import HelpTip from "../../components/HelpTip";
import Segmented from "../../components/controls/Segmented";
import AddPlaceDialog from "./AddPlaceDialog";
import { placeName } from "./places";
import SaveTo from "./SaveTo";
import { errorText, k, localZone, requestCode, settingsToSave, weekdayName } from "./parts";

type Props = {
  settings: BackupSettings;
  folder: BackupOverview["folder"];
  places: BackupPlace[];
  onSaved: (settings: BackupSettings) => void;
  /** Places changed at once, without saving the rest. */
  onPlaces: () => void;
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

/** When automatic backups run, how many are kept and where they go. Off until it's saved with a schedule. Connecting a
 *  place is saved as it's done, as it's tried out then; the switches are saved with the rest. */
export default function BackupSettingsDialog({
  settings,
  folder,
  places,
  onSaved,
  onPlaces,
  onClose,
  onUnauthorized,
}: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  // Opened from "Set up", daily is what's offered; nothing is on until it's saved.
  const [draft, setDraft] = React.useState<BackupSettings>(
    settings.schedule === "off" ? { ...settings, schedule: "daily" } : settings,
  );
  const confirm = useConfirm();
  const showToast = useToast();
  const [switched, setSwitched] = React.useState<Record<string, boolean>>({});
  /** The place whose form is open; null for a new one. */
  const [editing, setEditing] = React.useState<BackupPlace | null | undefined>(undefined);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const change = (patch: Partial<BackupSettings>) => setDraft((previous) => ({ ...previous, ...patch }));
  const off = draft.schedule === "off";
  const somewhere = places.some((place) => switched[place.id] ?? place.enabled);
  const toSave = settingsToSave(settings, { ...draft, keep_here: draft.keep_here || !somewhere }, localZone());

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      for (const place of places) {
        const on = switched[place.id] ?? place.enabled;
        if (on !== place.enabled) await backupsApi.switchPlace(place.id, on);
      }
      onSaved(await backupsApi.saveSettings(toSave));
      onClose();
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(errorText(t, requestCode(err)));
      setSaving(false);
    }
  };

  const act = async (task: () => Promise<void>) => {
    try {
      await task();
      onPlaces();
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(errorText(t, requestCode(err)));
    }
  };

  const disconnect = async (place: BackupPlace) => {
    const ok = await confirm({
      title: t(k("places.disconnectTitle"), { place: placeName(t, place) }),
      message: t(k(place.encrypted ? "places.disconnectEncrypted" : "places.disconnectConfirm")),
      confirmLabel: t(k("places.disconnect")),
      destructive: true,
    });
    if (ok) await act(() => backupsApi.removePlace(place.id));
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
          <SaveTo
            folder={folder}
            places={places}
            keepHere={draft.keep_here}
            onKeepHere={(keep) => change({ keep_here: keep })}
            isOn={(place) => switched[place.id] ?? place.enabled}
            onSwitch={(place, on) => setSwitched((previous) => ({ ...previous, [place.id]: on }))}
            onAdd={() => setEditing(null)}
            onChange={setEditing}
            onCopy={(place) => void act(() => backupsApi.copyNow(place.id, place.error?.code === "place_taken"))}
            onRemove={(place) => void disconnect(place)}
          />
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
      {editing !== undefined && (
        <AddPlaceDialog
          place={editing}
          onSaved={(place) => {
            showToast({
              message: place.backups
                ? t(k("places.connectedFound"), { count: place.backups })
                : t(k("places.connected"), { place: placeName(t, place) }),
              severity: "success",
            });
            onPlaces();
          }}
          onClose={() => setEditing(undefined)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </Dialog>
  );
}
