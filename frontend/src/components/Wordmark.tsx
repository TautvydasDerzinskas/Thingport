import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import { useBrandLockup, useTintedSvg } from "../hooks/useBrandLogo";
import { useSeasonalOverlay } from "../hooks/useSeasonalOverlay";
import type { Season } from "../utils/season";

type Props = {
  size?: "lg" | "md" | "sm";
  /** Dresses the logo up for this season, as useTodaysSeason gives it. */
  season?: Season | null;
};

const HEIGHTS: Record<NonNullable<Props["size"]>, string> = {
  lg: "2.25rem",
  md: "1.5rem",
  sm: "1.125rem",
};

// Upside down all day, with a wobble now and then as if it noticed.
const upsideDown = keyframes`
  0%, 70%, 100% { transform: rotate(180deg); }
  76% { transform: rotate(168deg); }
  82% { transform: rotate(191deg); }
  88% { transform: rotate(176deg); }
  94% { transform: rotate(183deg); }
`;

export default function Wordmark({ size = "md", season = null }: Props) {
  const overlay = useTintedSvg(useSeasonalOverlay(season));
  const src = useBrandLockup();
  const height = HEIGHTS[size];

  const logo = (
    <Box
      component="img"
      src={src}
      alt="Thingport"
      sx={{
        height,
        width: "auto",
        display: "block",
        ...(season === "aprilFools" && {
          transform: "rotate(180deg)",
          animation: `${upsideDown} 5s ease-in-out infinite`,
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }),
      }}
    />
  );
  if (!overlay) return logo;
  return (
    <Box sx={{ position: "relative", lineHeight: 0 }}>
      {logo}
      {/* The overlay's viewBox (-30 -45 530 175) is the logo's (0 0 411 100) with room around it, so it lines up
          at any size and may spill a little past the logo. */}
      <Box
        component="img"
        src={overlay}
        alt=""
        aria-hidden
        sx={{
          position: "absolute",
          left: `calc(${height} * -0.3)`,
          top: `calc(${height} * -0.45)`,
          height: `calc(${height} * 1.75)`,
          width: "auto",
          pointerEvents: "none",
        }}
      />
    </Box>
  );
}
