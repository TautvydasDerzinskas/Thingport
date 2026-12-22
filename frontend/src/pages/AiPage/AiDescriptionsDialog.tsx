import { useState } from "react";
import { useTranslation } from "react-i18next";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import TuneIcon from "@mui/icons-material/Tune";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { UnauthorizedError } from "../../api/client";
import { aiDescriptionsApi, type AiDescriptionSettings } from "../../api/aiDescriptions";
import type { AiConnection } from "../../api/aiConnections";
import HelpTip from "../../components/HelpTip";
import SectionedDialog from "../../components/SectionedDialog";
import AiDescriptionActionsList from "./AiDescriptionActionsList";
import AiDescriptionsPanel from "./AiDescriptionsPanel";
import type { FeatureSection } from "./FeatureTile";
import UseAiSelect from "./UseAiSelect";

type Props = {
  settings: AiDescriptionSettings;
  /** Switched on with a model to use; Manage can only be opened then, as nothing can run otherwise. */
  active: boolean;
  initialSection?: FeatureSection;
  connections: AiConnection[];
  onClose: () => void;
  onSaved: (settings: AiDescriptionSettings) => void;
  onUnauthorized?: () => void;
};

type Draft = Omit<AiDescriptionSettings, "enabled">;

/** Improved descriptions' settings, and its library run with the rewrites to review. Turning it on and off is the
 *  switch on its tile. */
export default function AiDescriptionsDialog({
  settings,
  active,
  initialSection = "settings",
  connections,
  onClose,
  onSaved,
  onUnauthorized,
}: Props) {
  const { t } = useTranslation("app");
  const [section, setSection] = useState<FeatureSection>(initialSection);
  const [draft, setDraft] = useState<Draft>({
    mode: settings.mode,
    on_import: settings.on_import,
    send_image: settings.send_image,
    ai_connection_id: settings.ai_connection_id,
    actions: settings.actions,
    options: settings.options,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      onSaved(await aiDescriptionsApi.updateSettings(draft));
      setSaved(true);
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(err instanceof Error ? err.message : t("adminSettings.aiDescriptions.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionedDialog
      open
      onClose={saving ? () => undefined : onClose}
      title={t("adminSettings.aiFeatures.descriptions")}
      sections={[
        { id: "settings" as const, label: t("adminSettings.aiFeatures.settings"), icon: <TuneIcon fontSize="small" /> },
        {
          id: "manage" as const,
          label: t("adminSettings.aiFeatures.manage"),
          icon: <AutoAwesomeOutlinedIcon fontSize="small" />,
          disabled: !active,
        },
      ]}
      section={active ? section : "settings"}
      onSectionChange={setSection}
      size="large"
    >
      {section === "manage" && active ? (
        <AiDescriptionsPanel onUnauthorized={onUnauthorized} onRunStarted={onClose} />
      ) : (
        <Stack spacing={2}>
          {!connections.length && <Alert severity="warning">{t("adminSettings.aiCategorization.noAi")}</Alert>}
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" }, gap: 2 }}>
            <UseAiSelect
              value={draft.ai_connection_id}
              connections={connections}
              onChange={(id) => update("ai_connection_id", id)}
              disabled={saving}
            />
            <FormControl fullWidth>
              <InputLabel id="ai-descriptions-mode-label">{t("adminSettings.aiCategorization.mode")}</InputLabel>
              <Select
                labelId="ai-descriptions-mode-label"
                label={t("adminSettings.aiCategorization.mode")}
                value={draft.mode}
                onChange={(event) => update("mode", event.target.value as Draft["mode"])}
                disabled={saving}
              >
                <MenuItem value="suggest">{t("adminSettings.aiCategorization.suggest")}</MenuItem>
                <MenuItem value="auto">{t("adminSettings.aiCategorization.auto")}</MenuItem>
              </Select>
            </FormControl>
          </Box>
          {draft.mode === "auto" && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: -1 }}>
              {t("adminSettings.aiDescriptions.autoHint")}
            </Typography>
          )}
          <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 2 }}>
            <FormControlLabel
              control={
                <Switch
                  checked={draft.on_import}
                  onChange={(event) => update("on_import", event.target.checked)}
                  disabled={saving}
                />
              }
              label={t("adminSettings.aiDescriptions.onImport")}
            />
            <FormControlLabel
              control={
                <Switch
                  checked={draft.send_image}
                  onChange={(event) => update("send_image", event.target.checked)}
                  disabled={saving}
                />
              }
              label={
                <>
                  {t("adminSettings.aiCategorization.sendImage")}
                  <HelpTip text={t("adminSettings.aiFeatures.privacy")} />
                </>
              }
            />
          </Box>
          <Box>
            <Typography variant="body2" fontWeight={600} sx={{ mb: 0.5 }}>
              {t("adminSettings.aiDescriptions.whatAiDoes")}
            </Typography>
            <AiDescriptionActionsList
              actions={draft.actions}
              options={draft.options}
              sendImage={draft.send_image}
              disabled={saving}
              onActionsChange={(actions) => update("actions", actions)}
              onOptionsChange={(options) => update("options", options)}
            />
          </Box>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <Button
              variant="contained"
              onClick={() => void save()}
              disabled={saving}
              startIcon={saving ? <CircularProgress size={14} color="inherit" /> : undefined}
            >
              {t("adminSettings.aiCategorization.save")}
            </Button>
          </Stack>
          {saved && <Alert severity="success">{t("adminSettings.aiDescriptions.saved")}</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      )}
    </SectionedDialog>
  );
}
