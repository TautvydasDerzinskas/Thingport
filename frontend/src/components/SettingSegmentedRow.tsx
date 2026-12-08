import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { keyframes } from "@mui/material/styles";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import HelpTip from "./HelpTip";
import Segmented from "./controls/Segmented";
import type { SettingRowState } from "./settingRow";

// Read out, not shown.
const visuallyHidden = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;

// Shows once a pick is saved, then fades.
const savedTick = keyframes`
  0% { opacity: 0; }
  15% { opacity: 1; }
  70% { opacity: 1; }
  100% { opacity: 0; }
`;

type Props<T extends string> = {
  label: string;
  help: string;
  options: { value: T; label: string }[];
  /** The row's state (useSettingRow), its value as one of `options`. */
  state: SettingRowState<T>;
  /** Shown in place of the choice when the setting couldn't be read. */
  failedText: string;
  onPick: (value: T) => void;
};

/** An admin setting picked from a few choices and saved as it's picked: dimmed, with a spinner beside it, while the
 *  pick saves, and a tick once it's saved. */
export default function SettingSegmentedRow<T extends string>({
  label,
  help,
  options,
  state,
  failedText,
  onPick,
}: Props<T>) {
  const { t } = useTranslation("app");
  const { value, failed, saving, saves, saved } = state;

  return (
    <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} alignItems={{ sm: "center" }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="subtitle1" fontWeight={600} component="div" sx={{ display: "flex", alignItems: "center" }}>
          {label}
          <HelpTip text={help} />
        </Typography>
      </Box>
      {failed ? (
        <Typography variant="body2" color="text.secondary">
          {failedText}
        </Typography>
      ) : value === undefined ? (
        <Skeleton variant="rounded" width={220} height={36} />
      ) : (
        <Stack direction="row" spacing={1} alignItems="center">
          <Box
            sx={{
              opacity: saving ? 0.55 : 1,
              transition: "opacity 150ms",
              "@media (prefers-reduced-motion: reduce)": { transition: "none" },
            }}
          >
            <Segmented label={label} value={value} options={options} disabled={saving} onChange={onPick} />
          </Box>
          {/* The spinner and the tick share one place, so the row doesn't move. */}
          <Box sx={{ width: 18, height: 18, display: "grid", placeItems: "center" }} aria-hidden>
            {saving ? (
              <CircularProgress size={16} thickness={5} />
            ) : (
              saved && (
                <CheckRoundedIcon
                  key={saves}
                  sx={{
                    fontSize: 18,
                    color: "success.main",
                    opacity: 0,
                    animation: `${savedTick} 1.4s ease-out`,
                    "@media (prefers-reduced-motion: reduce)": { animationTimingFunction: "step-end" },
                  }}
                />
              )
            )}
          </Box>
          <Box component="output" aria-live="polite" sx={visuallyHidden}>
            {saving ? t("settingRow.saving") : saved ? t("settingRow.saved") : ""}
          </Box>
        </Stack>
      )}
    </Stack>
  );
}
