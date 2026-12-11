import { useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import RefreshIcon from "@mui/icons-material/Refresh";
import TaskAltIcon from "@mui/icons-material/TaskAlt";
import type { MissingFilesSummary } from "../../api/modelRepair";
import HelpTip from "../HelpTip";
import { SectionLabel } from "../Layout/ConfigurationDialog/parts";
import { useConfirm } from "../ConfirmProvider";
import { useToast } from "../ToastProvider";
import { useModelRepair } from "../Layout/ModelRepairContext";
import { ActionTile, Stat } from "./parts";

// The supporting files gone from models that still open, and the two ways out: fetching those a site that lists its
// files gave again, or removing the entries of those that can't come back. A file from a site's zip is restored from its
// model's page, as that downloads the zip again (backend services/modelRepairService.ts).

/** `onStarted` lets the host (the dialog) close itself once a run is going. */
export default function MissingSupportingPanel({
  supporting,
  onStarted,
}: {
  supporting: MissingFilesSummary["supporting"];
  onStarted?: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const { running, start, checkFailed, refresh } = useModelRepair();
  const confirm = useConfirm();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const { missing, restorable, from_zip: fromZip, lost, sites } = supporting;

  const begin = async (action: "restore" | "remove") => {
    const count = action === "restore" ? restorable : lost;
    const confirmed = await confirm({
      title: t(`missingFiles.supporting.confirm.${action}.title`, { count }),
      message: t(`missingFiles.supporting.confirm.${action}.message`, { count }),
      confirmLabel: t(`missingFiles.supporting.confirm.${action}.confirm`),
      destructive: action === "remove",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await start(action);
      onStarted?.();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : t("missingFiles.startFailed"), severity: "error" });
    } finally {
      setBusy(false);
    }
  };

  const rescan = async () => {
    setScanning(true);
    try {
      await refresh(true);
    } finally {
      setScanning(false);
    }
  };
  // Always there, as the counts may be the server's from a few minutes ago.
  const retry = (
    <Button
      size="small"
      sx={{ flexShrink: 0 }}
      startIcon={scanning ? <CircularProgress size={14} /> : <RefreshIcon fontSize="small" />}
      disabled={scanning}
      onClick={() => void rescan()}
    >
      {t("missingFiles.checkAgain")}
    </Button>
  );
  // The counts are from the last look that worked: one since that failed says so.
  const stale = checkFailed && <Alert severity="warning">{t("missingFiles.checkFailedStale")}</Alert>;

  if (!missing) {
    return (
      <Stack spacing={2}>
        {stale}
        <Stack alignItems="center" spacing={1.25} sx={{ py: 4, textAlign: "center" }}>
          <TaskAltIcon sx={{ fontSize: 34, color: "success.main" }} />
          <Typography variant="subtitle2">{t("missingFiles.supporting.allWell")}</Typography>
          {retry}
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack spacing={2}>
      {stale}
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
        <Typography variant="body2">
          {t("missingFiles.supporting.lead", { count: missing })}
          <HelpTip text={t("missingFiles.supporting.leadHelp")} />
        </Typography>
        {retry}
      </Stack>

      <Stack direction="row" spacing={1}>
        <Stat count={missing} label={t("missingFiles.supporting.stats.missing")} tone="error" />
        <Stat count={restorable} label={t("missingFiles.supporting.stats.restorable")} />
        <Stat count={lost} label={t("missingFiles.supporting.stats.lost")} tone="warning" />
      </Stack>

      {fromZip > 0 && <Alert severity="info">{t("missingFiles.supporting.fromZip", { count: fromZip })}</Alert>}
      {running && <Alert severity="info">{t("missingFiles.alreadyRunning")}</Alert>}

      <Box>
        <SectionLabel>{t("missingFiles.whatNow")}</SectionLabel>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
          <ActionTile
            icon={<CloudDownloadOutlinedIcon />}
            title={t("missingFiles.supporting.actions.restore.title")}
            detail={
              restorable
                ? t("missingFiles.supporting.actions.restore.detail", {
                    count: restorable,
                    sites: t("missingFiles.supporting.sites", { count: sites }),
                  })
                : t("missingFiles.supporting.actions.restore.none")
            }
            disabled={running || busy || !restorable}
            onClick={() => void begin("restore")}
          />
          <ActionTile
            icon={<DeleteOutlineIcon />}
            title={t("missingFiles.supporting.actions.remove.title")}
            detail={
              lost
                ? t("missingFiles.supporting.actions.remove.detail", { count: lost })
                : t("missingFiles.supporting.actions.remove.none")
            }
            destructive
            disabled={running || busy || !lost}
            onClick={() => void begin("remove")}
          />
        </Stack>
      </Box>
    </Stack>
  );
}
