import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Button from "@mui/material/Button";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import type { SetupNotice } from "../api/settings";
import HelpTip from "./HelpTip";

/** How strongly each stage of the two-container setup's retirement is put. */
export const SETUP_NOTICE_SEVERITY = { available: "info", deprecated: "warning", ended: "error" } as const;

const BAND_ICON = { available: InfoOutlinedIcon, deprecated: ReportProblemOutlinedIcon, ended: ErrorOutlineIcon };

const appear = keyframes`
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
`;
const entrance = {
  animation: `${appear} 200ms ease-out both`,
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
};

type Props = { notice: SetupNotice };

/** In Administration's update check: where the two-container setup stands, and the guide to moving to one. */
export function SetupNoticeAlert({ notice }: Props) {
  const { t } = useTranslation("app");
  const text = `adminSettings.updateCheck.oneContainer.${notice.status}`;
  return (
    <Alert severity={SETUP_NOTICE_SEVERITY[notice.status]} sx={entrance}>
      <AlertTitle>
        {t(`${text}Title`)}
        <HelpTip text={t("adminSettings.updateCheck.oneContainer.help")} />
      </AlertTitle>
      <Typography variant="body2">
        {notice.status === "ended" && notice.last_version
          ? t("adminSettings.updateCheck.oneContainer.endedBodyVersion", { version: notice.last_version })
          : t(`${text}Body`)}
      </Typography>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        href={notice.guide}
        target="_blank"
        rel="noopener noreferrer"
        endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
        sx={{ mt: 1.25 }}
      >
        {t("adminSettings.updateCheck.oneContainer.howToMove")}
      </Button>
    </Alert>
  );
}

/** One line under What's New's title, in view while the notes scroll: a reminder with every release. */
export function SetupNoticeBand({ notice }: Props) {
  const { t } = useTranslation("app");
  const severity = SETUP_NOTICE_SEVERITY[notice.status];
  const Icon = BAND_ICON[notice.status];
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={1}
      useFlexGap
      sx={(theme) => ({
        flexShrink: 0,
        flexWrap: "wrap",
        rowGap: 0.25,
        px: 3,
        py: 0.75,
        color: theme.palette.mode === "dark" ? theme.palette[severity].light : theme.palette[severity].dark,
        bgcolor: alpha(theme.palette[severity].main, theme.palette.mode === "dark" ? 0.16 : 0.1),
        borderBottom: `1px solid ${alpha(theme.palette[severity].main, 0.3)}`,
        ...entrance,
      })}
    >
      <Icon sx={{ fontSize: 18 }} aria-hidden />
      <Typography variant="body2" sx={{ flex: "1 1 auto", minWidth: 0 }}>
        {t(`whatsNew.oneContainer.${notice.status}`)}
      </Typography>
      <Link
        href={notice.guide}
        target="_blank"
        rel="noopener noreferrer"
        variant="body2"
        color="inherit"
        underline="hover"
        sx={{ display: "inline-flex", alignItems: "center", fontWeight: 600, whiteSpace: "nowrap" }}
      >
        {t("whatsNew.oneContainer.move")}
        <ChevronRightIcon sx={{ fontSize: 18, mr: -0.5 }} aria-hidden />
      </Link>
    </Stack>
  );
}
