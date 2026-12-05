import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Paper from "@mui/material/Paper";
import Portal from "@mui/material/Portal";
import Slide from "@mui/material/Slide";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CloseIcon from "@mui/icons-material/Close";
import type { Print } from "../../api/prints";
import { useBottomBarsHeight } from "../../components/Layout/useBottomBarsHeight";
import { ModelThumb } from "../../components/ModelPickerDialog";
import { relativeTime } from "../../utils/relativeTime";
import type { PrintAskMode } from "./printAsk";

/** How long "Marked as printed" stays, unless the pointer or focus is on it. */
const DONE_MS = 8000;

type Props = {
  print: Print;
  /** What it shows; null slides it away. */
  mode: PrintAskMode | null;
  busy: boolean;
  onNo: () => void;
  onYes: () => void;
  /** × or Escape: away for this visit, asked again on the next. */
  onLater: () => void;
  /** "Add details" on the confirmation. */
  onDetails: () => void;
  /** The confirmation has been up long enough. */
  onDoneExpired: () => void;
};

/** "Did you print it?" in the bottom right corner of the model page, after a download or slicer open of a model not
 *  printed yet; after "Yes", the confirmation with a way into the record's details. Left of the back-to-top button
 *  and above the progress bars along the bottom, under dialogs. */
export default function PrintAskToast({ print, mode, busy, onNo, onYes, onLater, onDetails, onDoneExpired }: Props) {
  const { t, i18n } = useTranslation("models");
  const barsHeight = useBottomBarsHeight();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  // Kept while it slides away, so it doesn't empty first.
  const [shown, setShown] = useState(mode);
  if (mode && mode !== shown) setShown(mode);
  const [held, setHeld] = useState(false);
  const expired = useRef(onDoneExpired);
  useEffect(() => {
    expired.current = onDoneExpired;
  });

  const done = mode?.kind === "done";
  // "Yes" pressed from the keyboard hands focus to "Add details", as "Yes" goes.
  const yesByKeyboard = useRef(false);
  const detailsButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!done || !yesByKeyboard.current) return;
    yesByKeyboard.current = false;
    detailsButton.current?.focus();
  }, [done]);
  useEffect(() => {
    if (!done || held) return;
    const timer = window.setTimeout(() => expired.current(), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [done, held]);

  const thumb = print.thumb_url || print.preview_images[0]?.url;
  const titleId = `print-ask-${print.id}`;
  return (
    <Portal>
      <Slide
        in={Boolean(mode)}
        direction="up"
        appear
        mountOnEnter
        unmountOnExit
        timeout={reducedMotion ? 0 : { enter: 240, exit: 180 }}
        onExited={() => setShown(null)}
      >
        <Paper
          component="section"
          aria-labelledby={titleId}
          aria-live="polite"
          elevation={8}
          onMouseEnter={() => setHeld(true)}
          onMouseLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            if (shown?.kind === "done") onDoneExpired();
            else onLater();
          }}
          sx={(theme) => ({
            position: "fixed",
            zIndex: theme.zIndex.appBar,
            bottom: { xs: 8 + barsHeight, sm: 24 + barsHeight },
            left: { xs: 8, sm: "auto" },
            right: { xs: 8, sm: 88 },
            width: { sm: shown?.kind === "done" ? 300 : 340 },
            display: "flex",
            alignItems: shown?.kind === "done" ? "center" : "flex-start",
            gap: 1.5,
            p: 1.5,
            border: "1px solid",
            borderColor: "divider",
            ...(shown?.kind === "done" && {
              borderLeft: `3px solid ${theme.palette.primary.main}`,
            }),
          })}
        >
          {shown?.kind === "done" ? (
            <>
              <CheckCircleIcon sx={(theme) => ({ color: theme.thingport.selectedNavText })} />
              <Typography
                id={titleId}
                variant="body2"
                fontWeight={600}
                sx={(theme) => ({ flex: 1, color: theme.thingport.headingText })}
              >
                {t("printRecord.marked")}
              </Typography>
              <Button size="small" ref={detailsButton} onClick={onDetails}>
                {t("printRecord.askDetails")}
              </Button>
            </>
          ) : shown?.kind === "ask" ? (
            <>
              <ModelThumb url={thumb} size={44} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography
                  id={titleId}
                  variant="body2"
                  fontWeight={700}
                  sx={(theme) => ({ color: theme.thingport.headingText })}
                >
                  {t("printRecord.askTitle")}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="p">
                  {t(shown.ask.kind === "slicer" ? "printRecord.askOpened" : "printRecord.askDownloaded", {
                    when: relativeTime(shown.ask.at, i18n.language),
                  })}
                </Typography>
                <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.5, mt: 1 }}>
                  <Button size="small" color="inherit" disabled={busy} onClick={onNo}>
                    {t("printRecord.askNo")}
                  </Button>
                  <Button
                    size="small"
                    variant="contained"
                    disableElevation
                    disabled={busy}
                    onClick={(event) => {
                      yesByKeyboard.current = event.detail === 0;
                      onYes();
                    }}
                  >
                    {t("printRecord.askYes")}
                  </Button>
                </Box>
              </Box>
              <Tooltip title={t("printRecord.askLater")}>
                <IconButton
                  size="small"
                  aria-label={t("printRecord.askLater")}
                  onClick={onLater}
                  sx={{ mt: -0.5, mr: -0.5 }}
                >
                  <CloseIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </>
          ) : null}
        </Paper>
      </Slide>
    </Portal>
  );
}
