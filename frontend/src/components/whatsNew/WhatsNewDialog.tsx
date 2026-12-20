import React from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Dialog from "@mui/material/Dialog";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, useTheme, type Theme } from "@mui/material/styles";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import BoltOutlinedIcon from "@mui/icons-material/BoltOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import HistoryIcon from "@mui/icons-material/History";
import NewReleasesOutlinedIcon from "@mui/icons-material/NewReleasesOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import StarRoundedIcon from "@mui/icons-material/StarRounded";
import WarningAmberRoundedIcon from "@mui/icons-material/WarningAmberRounded";
import {
  releaseNotesApi,
  type EarlierRelease,
  type ReleaseNoteItem,
  type ReleaseNoteKind,
  type ReleaseNotes,
} from "../../api/releaseNotes";
import { DISPLAY_FONT_STACK } from "../../theme";
import CodeBlock from "../CodeBlock";
import { ListRowSkeletons } from "../ListSkeleton";
import SupportLink from "../SupportLink";
import { SetupNoticeBand } from "../SetupNotice";
import ReleaseContributors from "./ReleaseContributors";
import ReleaseVideo from "./ReleaseVideo";
import { WinterHeaderSnow, WinterIconCap } from "./WinterDecor";

export type WhatsNewRequest = {
  /** This instance's version when null. */
  version: string | null;
  /** The version updated from, to cover every release since. */
  since: string | null;
};

const KINDS: ReleaseNoteKind[] = ["breaking", "feature", "improvement", "fix"];
const KIND_STYLE: Record<ReleaseNoteKind, { Icon: typeof BoltOutlinedIcon; color: (theme: Theme) => string }> = {
  breaking: { Icon: WarningAmberRoundedIcon, color: (theme) => theme.palette.error.main },
  feature: { Icon: AutoAwesomeOutlinedIcon, color: (theme) => theme.palette.primary.main },
  improvement: { Icon: BoltOutlinedIcon, color: (theme) => theme.palette.info.main },
  fix: { Icon: BuildOutlinedIcon, color: (theme) => theme.palette.success.main },
};
const SHOT_HEIGHT = 280;
// A long list of one-line fixes is cut short until asked for.
const FIXES_SHOWN = 6;

const fadeUp = keyframes`
  from { transform: translateY(6px); opacity: 0; }
  to { transform: none; opacity: 1; }
`;
const enter = (index: number) => ({
  animation: `${fadeUp} 220ms ease-out both`,
  animationDelay: `${Math.min(index, 10) * 30}ms`,
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
});
// Once across the top feature's badge, after its card has faded in.
const sheen = keyframes`
  from { transform: translateX(-100%); }
  to { transform: translateX(100%); }
`;

function Screenshots({
  item,
  onZoom,
}: {
  item: ReleaseNoteItem;
  onZoom: (image: ReleaseNoteItem["images"][0]) => void;
}) {
  const { t } = useTranslation("app");
  if (!item.images.length) return null;
  return (
    <Box
      sx={{
        display: "grid",
        alignItems: "start",
        gap: 1,
        mt: 1,
        // One picture keeps to its own width, so a dialog cut-out isn't blown up to fill the row.
        gridTemplateColumns:
          item.images.length === 1 ? "minmax(0, max-content)" : "repeat(auto-fit, minmax(220px, 1fr))",
      }}
    >
      {item.images.map((image) => (
        <ButtonBase
          key={image.url}
          aria-label={image.caption ?? t("whatsNew.zoom")}
          onClick={() => onZoom(image)}
          sx={{
            display: "block",
            borderRadius: 1.5,
            overflow: "hidden",
            border: 1,
            borderColor: "divider",
            textAlign: "left",
            "& img": { transition: "transform 200ms ease-out" },
            "&:hover img": { transform: "scale(1.02)" },
            "&:focus-visible": { outline: (theme) => `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
            "@media (prefers-reduced-motion: reduce)": { "&:hover img": { transform: "none" } },
          }}
        >
          <Box
            component="img"
            src={image.url}
            alt={image.caption ?? item.title}
            loading="lazy"
            sx={{
              display: "block",
              width: item.images.length === 1 ? "auto" : "100%",
              maxWidth: "100%",
              height: "auto",
              maxHeight: SHOT_HEIGHT,
              objectFit: "contain",
              bgcolor: "action.hover",
            }}
          />
          {image.caption && (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 1, py: 0.5 }}>
              {image.caption}
            </Typography>
          )}
        </ButtonBase>
      ))}
    </Box>
  );
}

const badgeSx = {
  display: "inline-flex",
  alignItems: "center",
  gap: 0.5,
  px: 1,
  py: 0.25,
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
} as const;

/** "Top feature" in gold, with a sheen crossing it once. */
function TopFeatureBadge() {
  const { t } = useTranslation("app");
  return (
    <Box
      sx={({ thingport: { gold } }) => ({
        ...badgeSx,
        position: "relative",
        overflow: "hidden",
        fontWeight: 800,
        color: gold.ink,
        background: gold.gradient,
        "&::after": {
          content: '""',
          position: "absolute",
          inset: 0,
          background: `linear-gradient(100deg, transparent 30%, ${gold.sheen} 50%, transparent 70%)`,
          animation: `${sheen} 650ms ease-in-out 300ms both`,
          "@media (prefers-reduced-motion: reduce)": { display: "none" },
        },
      })}
    >
      <StarRoundedIcon sx={{ fontSize: 14 }} />
      {t("whatsNew.topFeature")}
    </Box>
  );
}

/** A release's headline change, above the grouped list. `top` is the release's top feature: framed in gold, with a
 *  larger title. */
function HighlightCard({
  item,
  index,
  top = false,
  onZoom,
}: {
  item: ReleaseNoteItem;
  index: number;
  top?: boolean;
  onZoom: (image: ReleaseNoteItem["images"][0]) => void;
}) {
  const { t } = useTranslation("app");
  const { Icon, color } = KIND_STYLE[item.kind];
  return (
    <Box
      component="article"
      sx={(theme) => ({
        ...enter(index),
        p: 2,
        borderRadius: 2,
        ...(top
          ? {
              // The gradient shows only in the transparent border, the paper filling the rest.
              border: "2px solid transparent",
              background: `linear-gradient(${theme.palette.background.paper}, ${theme.palette.background.paper}) padding-box, ${theme.thingport.gold.gradient} border-box`,
              boxShadow: `0 10px 30px ${alpha(theme.thingport.gold.glow, theme.palette.mode === "dark" ? 0.18 : 0.28)}`,
            }
          : {
              border: `1px solid ${alpha(color(theme), 0.35)}`,
              background: `linear-gradient(150deg, ${alpha(color(theme), 0.12)} 0%, ${alpha(color(theme), 0.02)} 60%)`,
            }),
      })}
    >
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.75 }}>
        {top ? (
          <TopFeatureBadge />
        ) : (
          <Box sx={(theme) => ({ ...badgeSx, color: color(theme), bgcolor: alpha(color(theme), 0.14) })}>
            <Icon sx={{ fontSize: 13 }} />
            {t("whatsNew.highlight")}
          </Box>
        )}
      </Stack>
      <Typography
        variant="subtitle1"
        fontWeight={700}
        sx={{
          lineHeight: top ? 1.25 : 1.3,
          color: (muiTheme) => muiTheme.thingport.headingText,
          ...(top && { fontFamily: DISPLAY_FONT_STACK, fontSize: 20 }),
        }}
      >
        {item.title}
      </Typography>
      {item.description && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {item.description}
        </Typography>
      )}
      {item.code && <CodeBlock code={item.code} />}
      <Screenshots item={item} onZoom={onZoom} />
      {item.url && (
        <Link
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          variant="caption"
          underline="hover"
          sx={{ display: "inline-flex", alignItems: "center", gap: 0.25, mt: 1 }}
        >
          {t("whatsNew.learnMore")}
          <OpenInNewIcon sx={{ fontSize: 12 }} />
        </Link>
      )}
    </Box>
  );
}

function NoteRow({
  item,
  index,
  curated,
  onZoom,
}: {
  item: ReleaseNoteItem;
  index: number;
  curated: boolean;
  onZoom: (image: ReleaseNoteItem["images"][0]) => void;
}) {
  const { t } = useTranslation("app");
  const { color } = KIND_STYLE[item.kind];
  return (
    <Box
      component="li"
      sx={{
        ...enter(index),
        position: "relative",
        listStyle: "none",
        pl: 2,
        py: 0.5,
        "&::before": {
          content: '""',
          position: "absolute",
          left: 2,
          top: 13,
          width: 6,
          height: 6,
          borderRadius: "50%",
          bgcolor: color,
        },
      }}
    >
      <Typography variant="body2" fontWeight={item.description || item.images.length ? 600 : 400}>
        {item.scope && (
          <Box component="span" sx={{ color: "text.secondary", fontWeight: 600, mr: 0.75 }}>
            {item.scope}
          </Box>
        )}
        {item.title}
      </Typography>
      {item.description && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          {item.description}
        </Typography>
      )}
      {curated && item.url && (
        <Link
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          variant="caption"
          underline="hover"
          sx={{ display: "inline-flex", alignItems: "center", gap: 0.25, mt: 0.25 }}
        >
          {t("whatsNew.learnMore")}
          <OpenInNewIcon sx={{ fontSize: 12 }} />
        </Link>
      )}
      {item.code && <CodeBlock code={item.code} />}
      <Screenshots item={item} onZoom={onZoom} />
    </Box>
  );
}

function Section({
  kind,
  items,
  curated,
  offset,
  onZoom,
}: {
  kind: ReleaseNoteKind;
  items: ReleaseNoteItem[];
  curated: boolean;
  offset: number;
  onZoom: (image: ReleaseNoteItem["images"][0]) => void;
}) {
  const { t } = useTranslation("app");
  const [expanded, setExpanded] = React.useState(false);
  const { Icon, color } = KIND_STYLE[kind];
  const cut = kind === "fix" && !expanded && items.length > FIXES_SHOWN + 1;
  const shown = cut ? items.slice(0, FIXES_SHOWN) : items;
  return (
    <Box component="section" aria-labelledby={`whats-new-${kind}`}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.5 }}>
        <Box
          sx={(theme) => ({
            width: 24,
            height: 24,
            borderRadius: "7px",
            display: "grid",
            placeItems: "center",
            color: color(theme),
            bgcolor: alpha(color(theme), 0.14),
          })}
        >
          <Icon sx={{ fontSize: 15 }} />
        </Box>
        <Typography id={`whats-new-${kind}`} variant="subtitle2" fontWeight={700}>
          {t(`whatsNew.kinds.${kind}`)}
        </Typography>
        <Typography variant="caption" color="text.disabled">
          {items.length}
        </Typography>
      </Stack>
      <Box component="ul" sx={{ m: 0, p: 0 }}>
        {shown.map((item, index) => (
          <NoteRow key={item.url ?? item.title} item={item} index={offset + index} curated={curated} onZoom={onZoom} />
        ))}
      </Box>
      {kind === "fix" && items.length > FIXES_SHOWN + 1 && (
        <Button size="small" onClick={() => setExpanded((value) => !value)} sx={{ ml: 1, mt: 0.25 }}>
          {expanded ? t("whatsNew.showFewer") : t("whatsNew.showAll", { total: items.length })}
        </Button>
      )}
    </Box>
  );
}

/** The notes themselves: the release's video, the summary, the highlights with the release's top feature in gold, the
 *  rest grouped by kind, and thanks to whoever helped. */
export function WhatsNewContent({
  notes,
  onZoom,
}: {
  notes: ReleaseNotes;
  onZoom: (image: ReleaseNoteItem["images"][0]) => void;
}) {
  const highlights = notes.items.filter((item) => item.highlight);
  // The first highlighted feature: a breaking change, sorted ahead of it, is no feature.
  const top = highlights.find((item) => item.kind === "feature");
  const sections = KINDS.map((kind) => ({
    kind,
    items: notes.items.filter((item) => item.kind === kind && !item.highlight),
  })).filter((section) => section.items.length > 0);
  const offsets = sections.map((_, index) =>
    sections
      .slice(0, index)
      .reduce((sum, section) => sum + Math.min(section.items.length, FIXES_SHOWN), highlights.length),
  );
  return (
    <Stack spacing={2}>
      {notes.video && (
        <ReleaseVideo
          key={`${notes.version}-${notes.video.youtube_id}`}
          video={notes.video}
          version={notes.version}
          sx={enter(0)}
        />
      )}
      {notes.summary && (
        <Typography variant="body2" color="text.secondary" sx={enter(0)}>
          {notes.summary}
        </Typography>
      )}
      {highlights.map((item, index) => (
        <HighlightCard
          key={`${notes.version}-${item.title}`}
          item={item}
          index={index}
          top={item === top}
          onZoom={onZoom}
        />
      ))}
      {sections.map((section, index) => (
        <Section
          key={`${notes.version}-${section.kind}`}
          kind={section.kind}
          items={section.items}
          curated={notes.source === "curated"}
          offset={offsets[index]}
          onZoom={onZoom}
        />
      ))}
      <ReleaseContributors version={notes.version} logins={notes.contributors ?? []} sx={enter(10)} />
    </Stack>
  );
}

type Props = {
  /** What to show, or null when closed. */
  request: WhatsNewRequest | null;
  onClose: () => void;
};

/** The changes in this version: the hand-written notes when there are some for it, otherwise its changelog. Earlier
 *  releases' notes open from the history menu, and Back to latest returns to the ones it opened on. */
export default function WhatsNewDialog({ request, onClose }: Props) {
  const { t } = useTranslation(["app", "common"]);
  const theme = useTheme();
  const [notes, setNotes] = React.useState<ReleaseNotes | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [zoomed, setZoomed] = React.useState<ReleaseNoteItem["images"][0] | null>(null);
  // Both kept with the request they belong to, so opening the dialog again starts on its own notes, menu and all.
  const [opened, setOpened] = React.useState<{ request: WhatsNewRequest; version: string } | null>(null);
  const [offered, setOffered] = React.useState<{
    request: WhatsNewRequest;
    latest: string;
    earlier: EarlierRelease[];
  } | null>(null);
  const earlierVersion = request && opened?.request === request ? opened.version : null;
  const menu = request && offered?.request === request ? offered : null;
  const [menuAnchor, setMenuAnchor] = React.useState<HTMLElement | null>(null);
  const body = React.useRef<HTMLDivElement>(null);

  // Before paint, so reopening shows the loading state rather than the last notes for a frame.
  React.useLayoutEffect(() => {
    if (!request) return;
    let active = true;
    setNotes(null);
    setFailed(false);
    body.current?.scrollTo({ top: 0 });
    releaseNotesApi
      .get(earlierVersion ? { version: earlierVersion } : request)
      .then((result) => {
        if (!active) return;
        setNotes(result);
        // The menu is the opened notes' list, so it stays the same while an earlier release is shown.
        if (!earlierVersion) setOffered({ request, latest: result.version, earlier: result.earlier ?? [] });
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [request, earlierVersion]);

  const show = (version: string | null) => {
    setMenuAnchor(null);
    setOpened(version && request ? { request, version } : null);
  };

  const accent = theme.palette.primary.main;
  const loading = !notes && !failed;
  const empty = failed || (notes !== null && notes.items.length === 0);
  // Screenshots and a video need the room; a plain list of changes reads better narrow.
  const wide = Boolean(notes?.video) || (notes?.items.some((item) => item.images.length > 0) ?? false);
  const winter = notes?.decor === "winter";
  const releasesUrl = notes?.releases_url ?? "https://github.com/TautvydasDerzinskas/Thingport/releases";

  return (
    <>
      <Dialog
        open={Boolean(request)}
        onClose={onClose}
        fullWidth
        maxWidth={wide ? "md" : "sm"}
        aria-labelledby="whats-new-title"
        slotProps={{ paper: { sx: { overflow: "hidden" } } }}
      >
        <Box
          sx={{
            position: "relative",
            flexShrink: 0,
            px: 3,
            pt: 2.5,
            pb: 2,
            background: `linear-gradient(160deg, ${alpha(accent, 0.2)} 0%, ${alpha(accent, 0.03)} 70%)`,
            borderBottom: `1px solid ${alpha(accent, 0.25)}`,
            overflow: "hidden",
          }}
        >
          {winter && <WinterHeaderSnow />}
          <Stack direction="row" spacing={0.5} sx={{ position: "absolute", right: 12, top: 12 }}>
            {menu && menu.earlier.length > 0 && (
              <Tooltip title={t("whatsNew.earlier")}>
                <IconButton
                  aria-label={t("whatsNew.earlier")}
                  aria-haspopup="menu"
                  aria-expanded={Boolean(menuAnchor)}
                  onClick={(event) => setMenuAnchor(event.currentTarget)}
                  size="small"
                >
                  <HistoryIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            <IconButton aria-label={t("common:close")} onClick={onClose} size="small">
              <CloseIcon fontSize="small" />
            </IconButton>
          </Stack>
          <Stack
            direction="row"
            spacing={1.5}
            alignItems="center"
            // Above the snow, which drifts behind the title.
            sx={{ position: "relative", zIndex: 1, pr: menu?.earlier.length ? 9 : 5 }}
          >
            <Box
              sx={{
                position: "relative",
                width: 40,
                height: 40,
                flexShrink: 0,
                borderRadius: "11px",
                display: "grid",
                placeItems: "center",
                color: "primary.contrastText",
                bgcolor: "primary.main",
                boxShadow: `0 2px 8px ${alpha(accent, 0.35)}`,
              }}
            >
              <NewReleasesOutlinedIcon />
              {winter && <WinterIconCap />}
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6, letterSpacing: "0.08em" }}>
                {notes ? t("whatsNew.versionLabel", { version: notes.version }) : t("whatsNew.label")}
              </Typography>
              <Typography
                id="whats-new-title"
                variant="h6"
                fontWeight={700}
                sx={{ lineHeight: 1.25, color: (muiTheme) => muiTheme.thingport.headingText }}
              >
                {notes?.title ?? t("whatsNew.label")}
              </Typography>
            </Box>
          </Stack>
          {earlierVersion && (
            <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => show(null)} sx={{ mt: 1, ml: -0.5 }}>
              {t("whatsNew.backToLatest")}
            </Button>
          )}
        </Box>

        {notes?.setup_notice && <SetupNoticeBand notice={notes.setup_notice} />}

        <Box ref={body} sx={{ px: 3, pt: 2, pb: 2, overflowY: "auto", flex: "1 1 auto", minHeight: 0 }}>
          {loading && <ListRowSkeletons count={5} lead="circle" leadSize={24} twoLines />}
          {empty && (
            <Stack alignItems="center" spacing={1.5} sx={{ py: 3, textAlign: "center", ...enter(0) }}>
              <Typography variant="body2" color="text.secondary">
                {failed || notes?.source === "none" ? t("whatsNew.unavailable") : t("whatsNew.empty")}
              </Typography>
              <Button
                size="small"
                variant="outlined"
                href={releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                endIcon={<OpenInNewIcon sx={{ fontSize: 14 }} />}
              >
                {t("whatsNew.openGithub")}
              </Button>
            </Stack>
          )}
          {notes && !empty && <WhatsNewContent notes={notes} onZoom={setZoomed} />}
        </Box>

        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ px: 3, py: 1.5, borderTop: 1, borderColor: "divider", flexShrink: 0 }}
        >
          <Stack direction="row" alignItems="center" spacing={1.25} useFlexGap sx={{ flexWrap: "wrap", rowGap: 0.5 }}>
            <Link
              href={releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              variant="body2"
              underline="hover"
              sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}
            >
              {t("whatsNew.allReleases")}
              <OpenInNewIcon sx={{ fontSize: 14 }} />
            </Link>
            <Typography
              component="span"
              variant="body2"
              color="text.disabled"
              aria-hidden
              sx={{ display: { xs: "none", sm: "inline" } }}
            >
              |
            </Typography>
            <SupportLink />
          </Stack>
          <Button variant="contained" onClick={onClose} sx={{ flexShrink: 0 }}>
            {t("whatsNew.gotIt")}
          </Button>
        </Stack>
      </Dialog>

      <Menu
        anchorEl={menuAnchor}
        open={Boolean(menuAnchor)}
        onClose={() => setMenuAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { sx: { maxWidth: 360 } }, list: { "aria-label": t("whatsNew.earlier") } }}
      >
        {menu && (
          <MenuItem selected={!earlierVersion} onClick={() => show(null)}>
            <ListItemIcon>{!earlierVersion && <CheckIcon fontSize="small" />}</ListItemIcon>
            <ListItemText
              primary={t("whatsNew.versionLabel", { version: menu.latest })}
              secondary={t("whatsNew.latest")}
            />
          </MenuItem>
        )}
        <Divider />
        {menu?.earlier.map((release) => (
          <MenuItem
            key={release.version}
            selected={earlierVersion === release.version}
            onClick={() => show(release.version)}
          >
            <ListItemIcon>{earlierVersion === release.version && <CheckIcon fontSize="small" />}</ListItemIcon>
            <ListItemText
              primary={t("whatsNew.versionLabel", { version: release.version })}
              secondary={release.title}
              slotProps={{ secondary: { noWrap: true } }}
            />
          </MenuItem>
        ))}
      </Menu>

      <Dialog
        open={Boolean(zoomed)}
        onClose={() => setZoomed(null)}
        maxWidth="lg"
        aria-label={zoomed?.caption ?? t("whatsNew.zoom")}
        slotProps={{ paper: { sx: { overflow: "hidden", position: "relative" } } }}
      >
        <IconButton
          aria-label={t("common:close")}
          onClick={() => setZoomed(null)}
          size="small"
          sx={{
            position: "absolute",
            right: 8,
            top: 8,
            bgcolor: (muiTheme) => alpha(muiTheme.palette.background.paper, 0.8),
            "&:hover": { bgcolor: "background.paper" },
          }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
        {zoomed && (
          <Box
            component="img"
            src={zoomed.url}
            alt={zoomed.caption ?? ""}
            sx={{ display: "block", maxWidth: "100%", maxHeight: "85vh", objectFit: "contain" }}
          />
        )}
        {zoomed?.caption && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>
            {zoomed.caption}
          </Typography>
        )}
      </Dialog>
    </>
  );
}
