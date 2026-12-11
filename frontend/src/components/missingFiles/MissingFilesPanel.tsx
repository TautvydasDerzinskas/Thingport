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
import type { ModelRepairAction } from "../../api/modelRepair";
import HelpTip from "../HelpTip";
import ProviderBadge from "../ProviderBadge";
import { SectionLabel } from "../Layout/ConfigurationDialog/parts";
import { useConfirm } from "../ConfirmProvider";
import { useToast } from "../ToastProvider";
import { useModelRepair } from "../Layout/ModelRepairContext";
import { ActionTile, Stat } from "./parts";

// What the library is missing and the two ways out of it, shown both in the dialog that comes up on its own and in
// the models page's Repair section. Each action asks again before it starts: one fetches a library's worth of
// files from the sites it came from, the other deletes models for good.

/** Past this many, a re-import is a long haul the sites may rate-limit. */
const MANY = 50;

/** `onStarted` lets the host (the dialog) close itself once a run is going. */
export default function MissingFilesPanel({ onStarted }: { onStarted?: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const { summary, checkFailed, refresh, running, start } = useModelRepair();
  const confirm = useConfirm();
  const showToast = useToast();
  const [busy, setBusy] = useState<ModelRepairAction | "scan" | null>(null);

  const broken = summary?.broken ?? 0;

  const begin = async (action: ModelRepairAction) => {
    const reimport = action === "reimport";
    const waiting = summary?.grab ?? 0;
    // A re-import only speaks for the models this Thingport can fetch itself; the rest are parked for Grab.
    const count = reimport ? (summary?.server ?? 0) : broken;
    // With nothing to fetch here, all the run does is park what's left for Grab, so that is what it asks about
    // rather than offering to download none of them.
    const grabOnly = reimport && count === 0 && waiting > 0;
    const prompt = grabOnly
      ? {
          title: t("missingFiles.confirm.reimport.grabTitle"),
          message: t("missingFiles.confirm.reimport.grabMessage", { count: waiting }),
          confirmLabel: t("missingFiles.confirm.reimport.grabConfirm"),
        }
      : {
          title: t(`missingFiles.confirm.${action}.title`, { count }),
          message: reimport ? (
            <>
              {t("missingFiles.confirm.reimport.message", { count })}
              {waiting > 0 && ` ${t("missingFiles.confirm.reimport.queued", { count: waiting })}`}
            </>
          ) : (
            t("missingFiles.confirm.delete.message", { count })
          ),
          confirmLabel: t(`missingFiles.confirm.${action}.confirm`),
        };
    const confirmed = await confirm({
      ...prompt,
      destructive: !reimport,
    });
    if (!confirmed) return;
    setBusy(action);
    try {
      await start(action);
      onStarted?.();
    } catch (error) {
      showToast({ message: error instanceof Error ? error.message : t("missingFiles.startFailed"), severity: "error" });
    } finally {
      setBusy(null);
    }
  };

  const rescan = async () => {
    setBusy("scan");
    try {
      await refresh(true);
    } finally {
      setBusy(null);
    }
  };

  const retry = (
    <Button
      size="small"
      startIcon={busy === "scan" ? <CircularProgress size={14} /> : <RefreshIcon fontSize="small" />}
      disabled={busy !== null}
      onClick={() => void rescan()}
    >
      {t("missingFiles.checkAgain")}
    </Button>
  );

  // A look that couldn't be made says so, rather than spinning or passing an older answer off as this one's: an
  // unreadable storage folder answers neither way (services/missingFilesService.ts).
  const failed = checkFailed ? (
    <Alert severity="warning">{t(summary ? "missingFiles.checkFailedStale" : "missingFiles.checkFailed")}</Alert>
  ) : null;

  if (!summary && checkFailed) {
    return (
      <Stack spacing={1.5} sx={{ py: 2 }}>
        {failed}
        <Stack direction="row" justifyContent="center">
          {retry}
        </Stack>
      </Stack>
    );
  }

  if (!summary) {
    return (
      <Stack alignItems="center" spacing={1} sx={{ py: 4 }}>
        <CircularProgress size={22} />
        <Typography variant="caption" color="text.secondary">
          {t("missingFiles.checking")}
        </Typography>
      </Stack>
    );
  }

  if (!broken) {
    return (
      <Stack spacing={1.5}>
        {failed}
        <Stack alignItems="center" spacing={1.25} sx={{ py: failed ? 2 : 4, textAlign: "center" }}>
          <TaskAltIcon sx={{ fontSize: 34, color: "success.main" }} />
          <Typography variant="subtitle2">{t("missingFiles.allWell")}</Typography>
          <Typography variant="caption" color="text.secondary">
            {t("missingFiles.allWellDetail", { count: summary.total })}
          </Typography>
          {retry}
        </Stack>
      </Stack>
    );
  }

  // Thingport's own fetch first; failing that, what Grab will bring; failing that, there is nothing to fetch.
  const reimportDetail = summary.server
    ? t("missingFiles.actions.reimport.detail", { count: summary.server })
    : summary.grab
      ? t("missingFiles.actions.reimport.grabOnly", { count: summary.grab })
      : t("missingFiles.actions.reimport.none");

  return (
    <Stack spacing={2}>
      {failed}
      <Typography variant="body2">
        {t("missingFiles.lead", { count: broken })}
        <HelpTip text={t("missingFiles.leadHelp")} />
      </Typography>

      <Stack direction="row" spacing={1}>
        <Stat count={broken} label={t("missingFiles.stats.broken")} tone="error" />
        <Stat count={summary.server} label={t("missingFiles.stats.server")} />
        <Stat count={summary.grab} label={t("missingFiles.stats.grab")} tone="warning" />
        <Stat count={summary.no_source} label={t("missingFiles.stats.noSource")} tone="warning" />
      </Stack>

      {summary.by_provider.length > 0 && (
        <Box>
          <SectionLabel>{t("missingFiles.fromSites")}</SectionLabel>
          <Stack direction="row" spacing={1.5} useFlexGap flexWrap="wrap">
            {summary.by_provider.map(({ provider, count }) => (
              <Stack key={provider ?? "upload"} direction="row" spacing={0.75} alignItems="center">
                <ProviderBadge provider={provider} size={22} interactive={false} />
                <Typography variant="caption" color="text.secondary">
                  {count}
                </Typography>
              </Stack>
            ))}
          </Stack>
        </Box>
      )}

      {summary.server >= MANY && (
        <Alert severity="info">{t("missingFiles.manyWarning", { count: summary.server })}</Alert>
      )}
      {running && <Alert severity="info">{t("missingFiles.alreadyRunning")}</Alert>}

      <Box>
        <SectionLabel>{t("missingFiles.whatNow")}</SectionLabel>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
          <ActionTile
            icon={<CloudDownloadOutlinedIcon />}
            title={t("missingFiles.actions.reimport.title")}
            detail={reimportDetail}
            disabled={running || busy !== null || summary.server + summary.grab === 0}
            onClick={() => void begin("reimport")}
          />
          <ActionTile
            icon={<DeleteOutlineIcon />}
            title={t("missingFiles.actions.delete.title")}
            detail={t("missingFiles.actions.delete.detail", { count: broken })}
            destructive
            disabled={running || busy !== null}
            onClick={() => void begin("delete")}
          />
        </Stack>
      </Box>

      <Stack direction="row" justifyContent="flex-end">
        {retry}
      </Stack>
    </Stack>
  );
}
