import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import LinearProgress from "@mui/material/LinearProgress";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import { type RestoreProgress, restoreState } from "../../api/backups";
import { formatBytes, repeat } from "../MigratePage/parts";
import { k } from "./parts";

const POLL_MS = 1500;
const STEPS = ["safety", "checking", "files", "database", "restarting"] as const;

type Props = {
  progress: RestoreProgress;
  /** Whether it makes a backup first. */
  safety: boolean;
  onProgress: (progress: RestoreProgress) => void;
  /** It ended: `done` when the server came back after it, else it failed and the page says why. */
  onEnd: (done: boolean) => void;
};

/** What the page shows for as long as a restore runs, the server's restart included. */
export default function RestoringCard({ progress, safety, onProgress, onEnd }: Props) {
  const { t, i18n } = useTranslation("app");
  const [away, setAway] = React.useState(false);
  // From here a server that answers with no restore has finished it and started again.
  const closing = React.useRef(false);
  const last = away || progress.step === "placing" || progress.step === "restarting";
  React.useEffect(() => {
    if (last) closing.current = true;
  }, [last]);

  React.useEffect(
    () =>
      repeat(async (stopped) => {
        const state = await restoreState();
        if (stopped()) return;
        if (state === "away") {
          setAway(true);
          return;
        }
        setAway(false);
        if (state.restoring) onProgress(state.restoring);
        else onEnd(closing.current);
      }, POLL_MS),
    [onEnd, onProgress],
  );

  const step = last ? "restarting" : progress.step;
  const steps = STEPS.filter((name) => safety || name !== "safety");
  const at = steps.findIndex((name) => name === step);
  const share = progress.total_bytes ? Math.min(100, (progress.bytes / progress.total_bytes) * 100) : null;

  return (
    <Paper variant="outlined" sx={{ p: 3, maxWidth: 560, mx: "auto", mt: { xs: 0, sm: 4 } }} aria-live="polite">
      <Typography variant="h6" component="h2">
        {t(k("restoring.title"))}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t(k("restoring.text"))}
      </Typography>
      <Stack spacing={1.5}>
        {steps.map((name, index) => (
          <Box key={name}>
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Box sx={{ width: 20, height: 20, display: "grid", placeItems: "center" }} aria-hidden>
                {index < at ? (
                  <CheckCircleIcon fontSize="small" color="primary" />
                ) : index === at ? (
                  <CircularProgress size={16} thickness={5} />
                ) : (
                  <RadioButtonUncheckedIcon fontSize="small" color="disabled" />
                )}
              </Box>
              <Typography
                variant="body2"
                sx={{ flex: 1 }}
                fontWeight={index === at ? 600 : 400}
                color={index > at ? "text.secondary" : "text.primary"}
              >
                {t(k(`restoring.${name}`))}
              </Typography>
              {index === at && share !== null && (
                <Typography variant="caption" color="text.secondary">
                  {t(k("restoring.bytes"), {
                    done: formatBytes(progress.bytes, i18n.language),
                    total: formatBytes(progress.total_bytes, i18n.language),
                  })}
                </Typography>
              )}
            </Stack>
            {index === at && share !== null && (
              <LinearProgress
                variant="determinate"
                value={share}
                aria-label={t(k(`restoring.${name}`))}
                sx={{ mt: 1, ml: 4.25, height: 6, borderRadius: 1 }}
              />
            )}
          </Box>
        ))}
      </Stack>
    </Paper>
  );
}
