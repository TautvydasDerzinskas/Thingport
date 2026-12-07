import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { alpha, type SxProps, type Theme } from "@mui/material/styles";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import type { ReleaseVideo as Video } from "../../api/releaseNotes";

/** The pictures to try as the poster, in order: the release's own, then YouTube's large and small thumbnails. */
export function posterSources(video: Video): string[] {
  const thumbnails = ["maxresdefault", "hqdefault"].map(
    (size) => `https://i.ytimg.com/vi/${video.youtube_id}/${size}.jpg`,
  );
  return video.poster_url ? [video.poster_url, ...thumbnails] : thumbnails;
}

/** YouTube answers a thumbnail it doesn't have with a 120 px wide stand-in, which loads like any picture. */
export function isStandIn(src: string, naturalWidth: number): boolean {
  return src.startsWith("https://i.ytimg.com/") && naturalWidth <= 120;
}

export const watchUrl = (video: Video) => `https://www.youtube.com/watch?v=${video.youtube_id}`;
// youtube-nocookie sets no cookies until the video plays; it's only loaded once someone presses play.
export const embedUrl = (video: Video) => `https://www.youtube-nocookie.com/embed/${video.youtube_id}?autoplay=1&rel=0`;

const frameSx = {
  position: "relative",
  aspectRatio: "16 / 9",
  borderRadius: 1.5,
  overflow: "hidden",
  border: 1,
  borderColor: "divider",
  bgcolor: "action.hover",
} as const;

/** The release's video above its notes: a poster that plays it in place. With no poster to show, which is how an
 *  instance without internet sees it, a tile that opens it on YouTube instead, so nothing is a dead button. */
export default function ReleaseVideo({ video, version, sx }: { video: Video; version: string; sx?: SxProps<Theme> }) {
  const { t } = useTranslation("app");
  const sources = React.useMemo(() => posterSources(video), [video]);
  const [tried, setTried] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const player = React.useRef<HTMLIFrameElement>(null);
  const title = video.title ?? t("whatsNew.video.title", { version });
  const offline = tried >= sources.length;
  const next = () => setTried((count) => count + 1);

  React.useEffect(() => {
    if (playing) player.current?.focus();
  }, [playing]);

  const sxList = Array.isArray(sx) ? sx : [sx];

  if (playing) {
    return (
      <Box sx={[frameSx, ...sxList]}>
        <Box
          component="iframe"
          ref={player}
          src={embedUrl(video)}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          sx={{ display: "block", width: "100%", height: "100%", border: 0 }}
        />
      </Box>
    );
  }

  const playCircle = (size: number) => (
    <Box
      className="release-video-play"
      aria-hidden
      sx={(theme) => ({
        width: size,
        height: size,
        borderRadius: "50%",
        display: "grid",
        placeItems: "center",
        color: "primary.contrastText",
        bgcolor: "primary.main",
        boxShadow: `0 6px 24px ${alpha(theme.palette.common.black, 0.35)}`,
        transition: "transform 150ms ease-out",
        "@media (prefers-reduced-motion: reduce)": { transition: "none" },
      })}
    >
      <PlayArrowRoundedIcon sx={{ fontSize: size * 0.6 }} />
    </Box>
  );
  const hoverSx = {
    "&:hover .release-video-play, &:focus-visible .release-video-play": { transform: "scale(1.08)" },
    "&:focus-visible": { outline: (theme: Theme) => `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
    "@media (prefers-reduced-motion: reduce)": {
      "&:hover .release-video-play, &:focus-visible .release-video-play": { transform: "none" },
    },
  } as const;

  if (offline) {
    return (
      <ButtonBase
        component="a"
        href={watchUrl(video)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("whatsNew.video.openYoutube", { title })}
        sx={[
          frameSx,
          hoverSx,
          (theme) => ({
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 1.5,
            width: "100%",
            textAlign: "center",
            background: `linear-gradient(160deg, ${alpha(theme.palette.primary.main, 0.22)} 0%, ${alpha(theme.palette.primary.main, 0.04)} 75%)`,
          }),
          ...sxList,
        ]}
      >
        {playCircle(56)}
        <Typography variant="subtitle1" fontWeight={700} sx={{ px: 2, color: (theme) => theme.thingport.headingText }}>
          {title}
        </Typography>
        <Typography
          variant="body2"
          color="primary"
          sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, fontWeight: 600 }}
        >
          {t("whatsNew.video.watchOnYoutube")}
          {video.length && ` · ${video.length}`}
          <OpenInNewIcon sx={{ fontSize: 14 }} />
        </Typography>
      </ButtonBase>
    );
  }

  return (
    <Box sx={[frameSx, ...sxList]}>
      <ButtonBase
        onClick={() => setPlaying(true)}
        aria-label={t("whatsNew.video.play", { title })}
        sx={[
          hoverSx,
          { position: "absolute", inset: 0, display: "block", width: "100%", height: "100%" },
          { "& img": { transition: "transform 200ms ease-out" }, "&:hover img": { transform: "scale(1.02)" } },
          { "@media (prefers-reduced-motion: reduce)": { "&:hover img": { transform: "none" } } },
        ]}
      >
        <Box
          key={sources[tried]}
          component="img"
          src={sources[tried]}
          alt=""
          referrerPolicy="no-referrer"
          onError={next}
          onLoad={(event: React.SyntheticEvent<HTMLImageElement>) => {
            if (isStandIn(event.currentTarget.src, event.currentTarget.naturalWidth)) next();
          }}
          sx={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }}
        />
        <Box
          aria-hidden
          sx={(theme) => ({
            position: "absolute",
            inset: 0,
            background: `linear-gradient(180deg, transparent 50%, ${alpha(theme.palette.common.black, 0.65)})`,
          })}
        />
        <Box sx={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)" }}>
          {playCircle(64)}
        </Box>
        <Box
          aria-hidden
          sx={{
            position: "absolute",
            left: 12,
            bottom: 10,
            right: 110,
            display: "flex",
            alignItems: "center",
            gap: 1,
            color: "common.white",
            textAlign: "left",
          }}
        >
          <Typography variant="body2" fontWeight={700} noWrap>
            {title}
          </Typography>
          {video.length && (
            <Typography
              variant="caption"
              sx={(theme) => ({
                flexShrink: 0,
                px: 0.75,
                borderRadius: 0.5,
                bgcolor: alpha(theme.palette.common.black, 0.55),
              })}
            >
              {video.length}
            </Typography>
          )}
        </Box>
      </ButtonBase>
      <Link
        href={watchUrl(video)}
        target="_blank"
        rel="noopener noreferrer"
        variant="caption"
        underline="hover"
        aria-label={t("whatsNew.video.openYoutube", { title })}
        sx={(theme) => ({
          position: "absolute",
          right: 12,
          bottom: 10,
          display: "inline-flex",
          alignItems: "center",
          gap: 0.25,
          color: alpha(theme.palette.common.white, 0.9),
          "&:focus-visible": { outline: `2px solid ${theme.palette.common.white}`, outlineOffset: 2 },
        })}
      >
        YouTube
        <OpenInNewIcon sx={{ fontSize: 12 }} />
      </Link>
    </Box>
  );
}
