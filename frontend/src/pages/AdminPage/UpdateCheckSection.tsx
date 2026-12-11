import React from "react";
import { useTranslation } from "react-i18next";
import Stack from "@mui/material/Stack";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import CircularProgress from "@mui/material/CircularProgress";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import NewReleasesOutlinedIcon from "@mui/icons-material/NewReleasesOutlined";
import { UnauthorizedError } from "../../api/client";
import { settingsApi, FRONTEND_GIT_SHA, FRONTEND_VERSION, type VersionCheck } from "../../api/settings";
import SectionHeader from "../../components/SectionHeader";
import { SETUP_NOTICE_SEVERITY, SetupNoticeAlert } from "../../components/SetupNotice";
import { AnimatedTile } from "../../components/storageAnimations/parts";
import UpdateCheckAnimation, { type UpdateCheckState } from "../../components/adminAnimations/UpdateCheckAnimation";
import { useWhatsNew } from "../../components/whatsNew/WhatsNewProvider";

type Props = {
  onUnauthorized?: () => void;
};

type Part = "app" | "backend" | "frontend";

export type Status =
  | { kind: "checking" }
  | { kind: "unknown" }
  | { kind: "error" }
  | { kind: "up-to-date" }
  | { kind: "outdated"; parts: Part[] };

const OUTDATED_TEXT: Record<Part, string> = {
  app: "adminSettings.updateCheck.appOutdated",
  backend: "adminSettings.updateCheck.backendOutdated",
  frontend: "adminSettings.updateCheck.frontendOutdated",
};

/** Whether a newer build is out. One container is one build, of its own workflow; two containers are two, and the
 *  frontend knows its own commit. A build without commits (dev, a local docker build) can't be checked, and no newest
 *  build from GitHub (offline, or no answer) is a failed check, not an up-to-date one. */
export function updateStatus(check: VersionCheck, frontendSha: string | null): Status {
  const newer = (latest: string | null | undefined, own: string | null) => latest != null && latest !== own;
  if (check.setup === "single") {
    if (!check.backend_sha) return { kind: "unknown" };
    if (check.latest_app_sha == null) return { kind: "error" };
    return newer(check.latest_app_sha, check.backend_sha)
      ? { kind: "outdated", parts: ["app"] }
      : { kind: "up-to-date" };
  }
  if (!check.backend_sha || !frontendSha) return { kind: "unknown" };
  const parts: Part[] = [];
  if (newer(check.latest_backend_sha, check.backend_sha)) parts.push("backend");
  if (newer(check.latest_frontend_sha, frontendSha)) parts.push("frontend");
  if (parts.length) return { kind: "outdated", parts };
  // Up to date only when both halves were checked: the one GitHub didn't answer for may be behind.
  return check.latest_backend_sha == null || check.latest_frontend_sha == null
    ? { kind: "error" }
    : { kind: "up-to-date" };
}

/** "Running Thingport 1.10.0", or each half's version when two containers run different ones. */
export function runningText(
  check: VersionCheck | null,
  frontendVersion: string,
): { key: string; values: Record<string, string> } {
  const version = check?.backend_version ?? null;
  // Before the check answers, the frontend's, which is the usual answer.
  if (!check || check.setup === "single" || version === frontendVersion)
    return { key: "adminSettings.updateCheck.runningVersion", values: { version: version ?? frontendVersion } };
  return { key: "adminSettings.updateCheck.running", values: { backend: version ?? "—", frontend: frontendVersion } };
}

const ANIMATION_STATE: Record<Status["kind"], UpdateCheckState> = {
  checking: "checking",
  unknown: "unknown",
  error: "unknown",
  "up-to-date": "current",
  outdated: "outdated",
};

// Dev builds have no commit SHAs, so the check reports "unknown" rather than "outdated".
export default function UpdateCheckSection({ onUnauthorized }: Props) {
  const { t } = useTranslation("app");
  const [status, setStatus] = React.useState<Status>({ kind: "checking" });
  const [check, setCheck] = React.useState<VersionCheck | null>(null);
  const openWhatsNew = useWhatsNew();

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const data = await settingsApi.getVersionCheck();
        if (!active) return;
        setCheck(data);
        setStatus(updateStatus(data, FRONTEND_GIT_SHA));
      } catch (err) {
        if (!active) return;
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        else setStatus({ kind: "error" });
      }
    })();
    return () => {
      active = false;
    };
  }, [onUnauthorized]);

  const single = check?.setup === "single";
  const notice = check?.setup_notice ?? null;
  const running = runningText(check, FRONTEND_VERSION);

  return (
    <Stack spacing={3}>
      <SectionHeader
        title={t("adminSettings.updateCheck.heading")}
        subtitle={t("adminSettings.updateCheck.subtitle")}
        actions={
          <Button variant="outlined" startIcon={<NewReleasesOutlinedIcon />} onClick={() => openWhatsNew()}>
            {t("whatsNew.label")}
          </Button>
        }
      />
      <Paper variant="outlined" sx={{ p: 2.5 }}>
        <Stack direction="row" spacing={2.5} alignItems="center">
          <AnimatedTile>
            <UpdateCheckAnimation size={76} state={ANIMATION_STATE[status.kind]} />
          </AnimatedTile>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Stack direction="row" alignItems="center" spacing={1} useFlexGap sx={{ mb: 1.5, flexWrap: "wrap" }}>
              <Typography variant="body2" color="text.secondary">
                {t(running.key, running.values)}
              </Typography>
              {check && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={t(single ? "adminSettings.updateCheck.setupSingle" : "adminSettings.updateCheck.setupSplit")}
                  color={notice ? SETUP_NOTICE_SEVERITY[notice.status] : "default"}
                />
              )}
            </Stack>
            {status.kind === "checking" && (
              <Stack direction="row" alignItems="center" spacing={1}>
                <CircularProgress size={14} />
                <Typography variant="body2" color="text.secondary">
                  {t("adminSettings.updateCheck.checking")}
                </Typography>
              </Stack>
            )}
            {status.kind === "unknown" && (
              <Typography variant="body2" color="text.secondary">
                {t("adminSettings.updateCheck.unknown")}
              </Typography>
            )}
            {status.kind === "error" && (
              <Typography variant="body2" color="text.secondary">
                {t("adminSettings.updateCheck.failed")}
              </Typography>
            )}
            {status.kind === "up-to-date" && (
              <Alert severity="success" variant="outlined">
                {t("adminSettings.updateCheck.upToDate")}
              </Alert>
            )}
            {status.kind === "outdated" && (
              <Alert severity="info">
                <AlertTitle>{t("adminSettings.updateCheck.availableTitle")}</AlertTitle>
                <Box component="ul" sx={{ mt: 0.5, mb: 1, pl: 2.5 }}>
                  {status.parts.map((part) => (
                    <li key={part}>
                      <Typography variant="body2">{t(OUTDATED_TEXT[part])}</Typography>
                    </li>
                  ))}
                </Box>
                <Typography variant="body2">{t("adminSettings.updateCheck.howTo")}</Typography>
              </Alert>
            )}
            {notice && (
              <Box sx={{ mt: 1.5 }}>
                <SetupNoticeAlert notice={notice} />
              </Box>
            )}
          </Box>
        </Stack>
      </Paper>
    </Stack>
  );
}
