import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import DialogContent from "@mui/material/DialogContent";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import type { PublishJob } from "../../api/publish";
import InlineNote from "../InlineNote";
import { isOpenJob, jobStep } from "./publishSteps";

const pop = keyframes`
  from { opacity: 0; transform: scale(0.6); }
  to { opacity: 1; transform: none; }
`;

type Props = { job: PublishJob; site: string; onCancel: () => void };

/** A run's progress: the step it's on, and once it ends, its page on the site or why it stopped. */
export default function PublishProgress({ job, site, onCancel }: Props) {
  const { t } = useTranslation("models");
  const open = isOpenJob(job);
  const { key, values } = jobStep(job);
  const draft = job.visibility === "draft";
  const iconSx = {
    fontSize: 48,
    animation: `${pop} 250ms ease-out`,
    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
  };
  return (
    <DialogContent>
      <Stack spacing={2} alignItems="center" sx={{ py: 3, textAlign: "center" }} aria-live="polite">
        {open && <CircularProgress size={44} />}
        {job.status === "done" && <CheckCircleIcon color="success" sx={iconSx} />}
        {(job.status === "failed" || job.status === "cancelled") && <ErrorOutlineIcon color="error" sx={iconSx} />}
        <Typography variant="h6">
          {job.status === "done"
            ? t(draft ? "publish.progress.doneDraft" : "publish.progress.done", { site })
            : t(`publish.progress.${key}`, { site, ...values })}
        </Typography>
        {open && (
          <Typography variant="body2" color="text.secondary">
            {t(job.status === "reviewing" ? "publish.progress.reviewNote" : "publish.progress.closeNote", { site })}
          </Typography>
        )}
        {(job.status === "failed" || job.status === "done") && job.error && (
          <>
            {job.status === "failed" ? (
              <Typography variant="body2" color="text.secondary">
                {t([`publish.errors.${job.error.code}`, "publish.errors.failed"], { site })}
              </Typography>
            ) : (
              // Done with something left undone: its page not among the model's links.
              <InlineNote tone="warning" sx={{ textAlign: "left" }}>
                {t([`publish.errors.${job.error.code}`, "publish.errors.failed"], { site })}
              </InlineNote>
            )}
            {/* The site's own words, set off as a quote. */}
            {job.error.message && (
              <Box
                component="figure"
                sx={{ m: 0, width: "100%", textAlign: "left", borderLeft: 3, borderColor: "divider", pl: 1.5, py: 0.5 }}
              >
                <Typography variant="caption" component="figcaption" color="text.secondary">
                  {t("publish.errors.siteSaid", { site })}
                </Typography>
                <Typography variant="body2" component="blockquote" sx={{ m: 0, overflowWrap: "anywhere" }}>
                  {job.error.message}
                </Typography>
              </Box>
            )}
          </>
        )}
        {job.url && (
          <Button
            variant="contained"
            href={job.url}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<OpenInNewIcon />}
          >
            {t(draft ? "publish.progress.openDraft" : "publish.progress.open", { site })}
          </Button>
        )}
        {open && (
          <Button color="error" onClick={onCancel}>
            {t("publish.progress.stop")}
          </Button>
        )}
      </Stack>
    </DialogContent>
  );
}
