import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import type { Theme } from "@mui/material/styles";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Dialog from "@mui/material/Dialog";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import CloseIcon from "@mui/icons-material/Close";
import type { NewYearSummary } from "../../api/newYear";
import { achievementDef, achievementName } from "../../constants/achievements";
import { DISPLAY_FONT_STACK } from "../../theme";
import AchievementBadge from "../achievements/AchievementBadge";
import { PartyFigure } from "../achievements/glyphs";
import ModelThumb from "../media/ModelThumb";
import { startBackdrop, startSky } from "./fireworks";
import Skyline from "./Skyline";

// The New Year greeting: fireworks write the year over a skyline of prints, and under it the wish and what the user
// did in the year that ended. The night is the illustration's, the same in both themes.

const SKY = "linear-gradient(#0a0c26 0%, #1a1d55 62%, #4a2f7d 100%)";
const NIGHT_VEIL = "rgba(8, 10, 30, 0.84)";

const rise = keyframes`
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: none; }
`;
const fizz = keyframes`
  0% { transform: rotate(0) scale(1); }
  50% { transform: rotate(24deg) scale(0.82); }
  100% { transform: rotate(45deg) scale(1.08); }
`;
const heading = (theme: Theme) => theme.thingport.headingText;
const risen = (delayMs: number) => ({
  animation: `${rise} 300ms ease-out ${delayMs}ms both`,
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
});

const canvasStyle = { position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" } as const;

function Sky({ year, still }: { year: number; still: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? startSky(canvas.current, year, still) : undefined), [year, still]);
  return <canvas ref={canvas} aria-hidden style={canvasStyle} />;
}

/** The shells behind the window. */
function BackdropFireworks() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? startBackdrop(canvas.current) : undefined), []);
  return <canvas ref={canvas} style={canvasStyle} />;
}

/** `to`, counted up to from 0 as the window opens; read out as itself all along. */
function CountUp({ to, still }: { to: number; still: boolean }) {
  const { i18n } = useTranslation();
  const [shown, setShown] = useState(still ? to : 0);
  useEffect(() => {
    if (still) {
      setShown(to);
      return;
    }
    let frame = 0;
    const from = performance.now() + 400;
    const step = (now: number) => {
      const done = Math.min(1, Math.max(0, (now - from) / 1300));
      setShown(Math.round(to * (1 - (1 - done) ** 3)));
      if (done < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to, still]);
  const format = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  return (
    <Typography
      component="dd"
      sx={{ m: 0, fontFamily: DISPLAY_FONT_STACK, fontWeight: 700, fontSize: 34, lineHeight: 1 }}
    >
      <Box component="span" aria-hidden sx={{ fontVariantNumeric: "tabular-nums", color: heading }}>
        {format(shown)}
      </Box>
      <Box
        component="span"
        sx={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}
      >
        {format(to)}
      </Box>
    </Typography>
  );
}

/** Sends the window into the bell, where its notification waits, and rings it. Resolves once it's there; false
 *  where the bell can't be seen, with nothing done. */
async function flyToBell(paper: HTMLElement, backdrop: Element | null): Promise<boolean> {
  const bell = document.querySelector("[data-notification-bell]");
  const to = bell?.getBoundingClientRect();
  if (!bell || !to || !to.width || to.bottom < 0 || to.top > window.innerHeight) return false;
  const from = paper.getBoundingClientRect();
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const timing = { duration: 480, easing: "cubic-bezier(.6,-.05,.7,.4)", fill: "forwards" } as const;
  backdrop?.animate([{ opacity: 1 }, { opacity: 0 }], timing);
  await paper
    .animate(
      [
        { transform: "none", opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.04)`, opacity: 0.2 },
      ],
      timing,
    )
    .finished.catch(() => undefined);
  bell.animate(
    [0, 20, -16, 11, -6, 0].map((degrees) => ({ transform: `rotate(${degrees}deg)` })),
    { duration: 800, easing: "ease-out" },
  );
  return true;
}

type Props = {
  summary: NewYearSummary;
  /** The user's display name, where they have one. */
  name: string | null;
  /** The first showing, which leaves a notification: it closes into the bell. */
  first: boolean;
  onOpenModel: (id: string) => void;
  onClose: () => void;
};

export default function NewYearDialog({ summary, name, first, onOpenModel, onClose }: Props) {
  const { t } = useTranslation(["app", "common"]);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  const paper = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const [open, setOpen] = useState(true);
  const { year, top_download: top } = summary;
  const past = year - 1;
  const counts = (["imported", "uploaded", "created"] as const).filter((key) => summary[key] > 0);
  const badge = summary.badge ? achievementDef(`new-year:${year}`) : undefined;

  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    if (first && !still && paper.current) {
      const backdrop = paper.current.closest(".MuiDialog-root")?.querySelector(".MuiBackdrop-root") ?? null;
      if (await flyToBell(paper.current, backdrop)) return onClose();
    }
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onClose={() => void close()}
      TransitionProps={{ onExited: onClose }}
      aria-labelledby="new-year-title"
      aria-describedby="new-year-wish"
      slotProps={{
        backdrop: { sx: { backgroundColor: NIGHT_VEIL }, children: still ? null : <BackdropFireworks /> },
        paper: { ref: paper, sx: { width: 720, maxWidth: "calc(100% - 24px)", mx: 1.5, overflowX: "hidden" } },
      }}
    >
      <Box
        sx={{ position: "relative", height: { xs: 250, sm: 340 }, flexShrink: 0, overflow: "hidden", background: SKY }}
      >
        <Sky year={year} still={still} />
        <Skyline sx={{ position: "absolute", left: 0, bottom: -1, width: "100%", height: 112 }} />
        <Box
          component="svg"
          viewBox="0 -34 116 138"
          aria-hidden
          sx={{
            position: "absolute",
            right: { xs: 18, sm: 52 },
            bottom: { xs: 38, sm: 40 },
            width: { xs: 66, sm: 86 },
            overflow: "visible",
            "& .tpb-fizz": {
              transformBox: "fill-box",
              transformOrigin: "center",
              animation: still ? "none" : `${fizz} 0.45s steps(3) infinite`,
            },
          }}
        >
          <PartyFigure year={year} />
        </Box>
        <Tooltip title={t("common:close")}>
          <IconButton
            aria-label={t("common:close")}
            onClick={() => void close()}
            sx={{ position: "absolute", right: 10, top: 10, color: "common.white" }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ px: { xs: 2.25, sm: 3.5 }, pt: 2.5, pb: 2.75 }}>
        <Typography
          id="new-year-title"
          component="h2"
          sx={{
            ...risen(0),
            fontFamily: DISPLAY_FONT_STACK,
            fontWeight: 700,
            fontSize: { xs: 25, sm: 30 },
            lineHeight: 1.15,
            color: heading,
            overflowWrap: "anywhere",
          }}
        >
          {name ? t("newYear.title", { name }) : t("newYear.titleNoName")}
        </Typography>
        <Typography id="new-year-wish" sx={{ ...risen(100), mt: 0.5, fontSize: 16 }}>
          {t("newYear.wish", { year })}
        </Typography>

        <Box sx={{ ...risen(250), my: 2.25 }}>
          <Typography variant="overline" component="h3" color="text.secondary" sx={{ lineHeight: 2 }}>
            {t("newYear.yours", { year: past })}
          </Typography>
          {counts.length || top ? (
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: counts.length && top ? "auto minmax(0, 1fr)" : "1fr" },
                gap: { xs: 2, sm: 4 },
                alignItems: "center",
              }}
            >
              {counts.length > 0 && (
                <Stack component="dl" direction="row" sx={{ m: 0, gap: 3.5, flexWrap: "wrap" }}>
                  {counts.map((key) => (
                    <Box
                      key={key}
                      sx={{ position: "relative", display: "flex", flexDirection: "column-reverse", gap: 0.5 }}
                    >
                      <Typography component="dt" variant="body2" color="text.secondary">
                        {t(`newYear.${key}`)}
                      </Typography>
                      <CountUp to={summary[key]} still={still} />
                    </Box>
                  ))}
                </Stack>
              )}
              {top && (
                <ButtonBase
                  onClick={() => onOpenModel(top.id)}
                  sx={{
                    justifyContent: "flex-start",
                    textAlign: "left",
                    gap: 1.5,
                    p: 1,
                    pr: 1.75,
                    minWidth: 0,
                    borderRadius: 1,
                    bgcolor: "action.hover",
                    "&:hover": { bgcolor: "action.selected" },
                    "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
                  }}
                >
                  <Box sx={{ flexShrink: 0 }}>
                    <ModelThumb model={top} size={58} />
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" color="text.secondary" component="div">
                      {t("newYear.topDownload")}
                    </Typography>
                    <Typography noWrap fontWeight={700} sx={{ color: heading }}>
                      {top.name}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" component="div">
                      {t("newYear.downloads", { count: top.downloads })}
                    </Typography>
                  </Box>
                </ButtonBase>
              )}
            </Box>
          ) : (
            <Typography variant="body2">{t("newYear.empty", { year: past })}</Typography>
          )}
        </Box>

        <Stack direction="row" sx={{ ...risen(400), alignItems: "center", flexWrap: "wrap", gap: 1.5 }}>
          {badge && (
            <Stack direction="row" alignItems="center" spacing={1}>
              <AchievementBadge def={badge} tier={0} size={48} />
              <Typography variant="body2" fontWeight={700}>
                {t("newYear.badge", { name: achievementName(badge, t) })}
              </Typography>
            </Stack>
          )}
          <Button variant="contained" onClick={() => void close()} sx={{ ml: "auto" }}>
            {t("newYear.start", { year })}
          </Button>
        </Stack>
      </Box>
    </Dialog>
  );
}
