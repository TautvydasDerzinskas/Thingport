import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Tooltip from "@mui/material/Tooltip";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import iconColor from "../assets/logos/thingport-icon-color.svg?raw";
import iconOnDark from "../assets/logos/thingport-icon-on-dark.svg?raw";
import { useTintedSvg } from "../hooks/useBrandLogo";
import { useSeasonalOverlay } from "../hooks/useSeasonalOverlay";
import { formatSeasonDays, type Season, type SeasonDays } from "../utils/season";
import { composeSeasonalMark, SEASONAL_PLACEMENT } from "../utils/seasonalMark";

/** The icon in the season's dress, as Grab's popup wears it. */
function SeasonPicture({ season }: { season: Season }) {
  const { palette } = useTheme();
  const overlay = useSeasonalOverlay(season);
  const icon = useTintedSvg(palette.mode === "dark" ? iconOnDark : iconColor);
  const dress = useTintedSvg(overlay && composeSeasonalMark(season, overlay));
  return (
    <Box
      sx={{
        flexShrink: 0,
        width: 46,
        height: 46,
        display: "grid",
        placeItems: "center",
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        bgcolor: "background.paper",
      }}
    >
      <Box sx={{ position: "relative", width: 26, height: 26 }}>
        <Box
          component="img"
          src={icon ?? undefined}
          alt=""
          sx={{
            display: "block",
            width: 1,
            height: 1,
            ...(season === "aprilFools" && { transform: "rotate(180deg)" }),
          }}
        />
        {dress && (
          <Box
            component="img"
            src={dress}
            alt=""
            sx={{ position: "absolute", maxWidth: "none", ...SEASONAL_PLACEMENT }}
          />
        )}
      </Box>
    </Box>
  );
}

type Props = {
  /** Today's season (useTodaysSeason); with none, `children` is shown as it is. */
  today: SeasonDays | null;
  /** What's dressed up for it: the card opens on hovering or focusing it, and describes it to a screen reader. */
  children: ReactElement;
};

/** A card saying which day the logo is dressed up for, what that day is, and the days it's on. */
export default function SeasonTooltip({ today, children }: Props) {
  const { t, i18n } = useTranslation("app");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  if (!today) return children;
  const { season } = today;
  return (
    <Tooltip
      describeChild
      placement="bottom-start"
      slotProps={{
        tooltip: {
          sx: { p: 1.25, maxWidth: 290, border: 1, borderColor: "divider", boxShadow: 4, fontSize: "0.75rem" },
        },
        transition: reducedMotion ? { timeout: 0 } : undefined,
      }}
      title={
        <Box sx={{ display: "flex", gap: 1.25, lineHeight: 1.4 }}>
          <SeasonPicture season={season} />
          <Box sx={{ minWidth: 0 }}>
            <Box
              component="strong"
              sx={{ display: "block", mb: 0.25, fontSize: "0.8125rem", color: (theme) => theme.thingport.headingText }}
            >
              {t(`season.${season}.name`)}
            </Box>
            {t(`season.${season}.about`)}
            {/* In the heading's colour: the accent is too pale on white for words this small. */}
            <Box
              sx={{ mt: 0.75, fontSize: "0.6875rem", fontWeight: 600, color: (theme) => theme.thingport.headingText }}
            >
              {formatSeasonDays(today, i18n.language)}
            </Box>
          </Box>
        </Box>
      }
    >
      {children}
    </Tooltip>
  );
}
