import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Tooltip from "@mui/material/Tooltip";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import { hasProviderLogo, ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import { visuallyHiddenSx } from "../importQueue/queueParts";
import ProviderBadge from "../ProviderBadge";
import ProviderRing from "../ProviderRing";
import { MAX_SITE_ICONS, siteAccent, siteList, siteStack } from "./sites";

type Props = {
  /** The model's source provider; null for a direct upload, shown with Thingport's own mark. */
  provider: string | null | undefined;
  /** The sites of its links, one per link. */
  links?: string[];
  size?: number;
  /** Off while the card is a selectable checkbox: clicks reach the card. */
  interactive?: boolean;
  sx?: SxProps<Theme>;
};

const circle = (size: number) =>
  ({
    width: size,
    height: size,
    display: "grid",
    placeItems: "center",
    borderRadius: "50%",
    bgcolor: "background.paper",
    border: 1,
    borderColor: "divider",
    boxShadow: 2,
  }) as const;

const NO_LINKS: string[] = [];

/** The ring and the links' icons are buttons, so a keyboard reaches them and their tooltips name the sites. */
const focusable = {
  "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
} as const;

/** Where a model is, on its card: its source's badge alone, as before it had links; with them, up to three icons
 *  overlapping, the source's in front, or past that one ring of the sites' colours with how many. A click on the ring
 *  or the links' icons, or Enter on them, reaches the card, which opens the model. */
export default function CardSiteBadges({ provider, links = NO_LINKS, size = 28, interactive = true, sx }: Props) {
  const { t, i18n } = useTranslation("models");
  const theme = useTheme();
  const outer = Array.isArray(sx) ? sx : [sx];
  if (!links.length) return <ProviderBadge provider={provider} size={size} interactive={interactive} sx={sx} />;

  const { sites, merged } = siteStack(provider, links);
  const quiet = !interactive && ({ pointerEvents: "none" } as const);
  if (merged) {
    const label = t("siteLinks.sitesList", { count: sites.length, sites: siteList(sites, i18n.language) });
    const ring = (
      <ProviderRing
        colours={sites.map((site) => siteAccent(site) ?? theme.palette.text.secondary)}
        size={Math.round(size * 0.8)}
        countSize={Math.round(size * 0.37)}
        hole={theme.palette.background.paper}
      />
    );
    return (
      <Tooltip title={label}>
        {interactive ? (
          <ButtonBase
            aria-label={`${label}. ${t("siteLinks.openModel")}`}
            sx={[
              circle(size),
              focusable,
              {
                transition: "transform 150ms ease",
                "&:hover, &.Mui-focusVisible": { transform: "scale(1.08)" },
                "@media (prefers-reduced-motion: reduce)": {
                  transition: "none",
                  "&:hover, &.Mui-focusVisible": { transform: "none" },
                },
              },
              ...outer,
            ]}
          >
            {ring}
          </ButtonBase>
        ) : (
          <Box sx={[circle(size), { ...quiet }, ...outer]}>
            <Box component="span" sx={visuallyHiddenSx}>
              {label}
            </Box>
            {ring}
          </Box>
        )}
      </Tooltip>
    );
  }
  const label = t("siteLinks.alsoOn", { sites: siteList(links, i18n.language) });
  // A site can hold more than one of the model's pages: the second of them is its second key.
  const seen = new Map<string, number>();
  const keys = links.map((site) => {
    const nth = (seen.get(site) ?? 0) + 1;
    seen.set(site, nth);
    return `${site}#${nth}`;
  });
  const icons = links.map((site, index) => (
    <Box
      key={keys[index]}
      aria-hidden
      sx={{
        ...circle(size),
        position: "relative",
        ml: `-${Math.round(size * 0.3)}px`,
        // Each behind the one before, as the source is in front of them all.
        zIndex: MAX_SITE_ICONS - 1 - index,
      }}
    >
      {hasProviderLogo(site) && <ProviderLogo id={site} size={Math.round(size * 0.6)} />}
    </Box>
  ));
  return (
    <Box sx={[{ display: "flex", alignItems: "center" }, ...outer]}>
      <ProviderBadge
        provider={provider}
        size={size}
        interactive={interactive}
        sx={{ position: "relative", zIndex: MAX_SITE_ICONS }}
      />
      <Tooltip title={label}>
        {interactive ? (
          <ButtonBase
            aria-label={`${label}. ${t("siteLinks.openModel")}`}
            sx={[{ display: "flex", borderRadius: `${size / 2}px` }, focusable]}
          >
            {icons}
          </ButtonBase>
        ) : (
          <Box sx={{ display: "flex", ...quiet }}>
            <Box component="span" sx={visuallyHiddenSx}>
              {label}
            </Box>
            {icons}
          </Box>
        )}
      </Tooltip>
    </Box>
  );
}
