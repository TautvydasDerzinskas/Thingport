import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { DISPLAY_FONT_STACK } from "../../theme";
import { achievementDef } from "../../constants/achievements";
import AchievementBadge from "../achievements/AchievementBadge";

// The New Year greeting's notification: a small night sky with the year's mascot. The sky is the illustration's, the
// same in both themes.

const twinkle = keyframes`
  0%, 100% { opacity: 0.15; transform: scale(0.6); }
  50% { opacity: 1; transform: scale(1.2); }
`;
const LIGHTS = [
  { left: "56%", top: "12%", color: "#ffcb30", delay: 0 },
  { left: "78%", top: "24%", color: "#ff6aa8", delay: 0.6 },
  { left: "86%", top: "74%", color: "#5fe0ff", delay: 1.2 },
];

export default function NewYearNotification({ year, title, time }: { year: number; title: string; time: string }) {
  const { t } = useTranslation("app");
  const def = achievementDef(`new-year:${year}`);
  return (
    <Box
      sx={{
        position: "relative",
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        minHeight: 84,
        width: "100%",
        py: 1,
        pl: 1,
        pr: 5,
        borderRadius: 1.5,
        color: "common.white",
        background: "radial-gradient(circle at 16% 60%, #3b3f8c, #181b48 58%, #0e1030)",
      }}
    >
      {LIGHTS.map(({ left, top, color, delay }) => (
        <Box
          key={left}
          aria-hidden
          sx={{
            position: "absolute",
            left,
            top,
            width: 5,
            height: 5,
            borderRadius: "50%",
            bgcolor: color,
            animation: `${twinkle} 2.2s ease-in-out ${delay}s infinite`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        />
      ))}
      {def && <AchievementBadge def={def} tier={0} size={68} />}
      <Box sx={{ position: "relative", minWidth: 0 }}>
        <Typography sx={{ fontFamily: DISPLAY_FONT_STACK, fontWeight: 700, fontSize: 17, lineHeight: 1.2 }}>
          {title}
        </Typography>
        <Typography variant="body2" sx={{ color: "#cfd3ff" }}>
          {t("newYear.reopen", { year: year - 1 })}
        </Typography>
        <Typography variant="caption" sx={{ color: "#a9aee0" }}>
          {time}
        </Typography>
      </Box>
    </Box>
  );
}
