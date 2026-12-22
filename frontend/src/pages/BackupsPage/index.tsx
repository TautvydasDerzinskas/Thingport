import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Divider from "@mui/material/Divider";
import LinearProgress from "@mui/material/LinearProgress";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import BackupOutlinedIcon from "@mui/icons-material/BackupOutlined";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import ScheduleIcon from "@mui/icons-material/Schedule";
import {
  type Backup,
  backupsApi,
  type BackupOverview,
  type BackupPlace,
  type BackupProgress,
  type CopyProgress,
  type RestoreProgress,
} from "../../api/backups";
import { UnauthorizedError } from "../../api/client";
import { useConfirm } from "../../components/ConfirmProvider";
import HelpTip from "../../components/HelpTip";
import { ListRowSkeletons } from "../../components/ListSkeleton";
import ToneChip from "../../components/ToneChip";
import { useToast } from "../../components/ToastProvider";
import { formatBytes, repeat } from "../MigratePage/parts";
import BackupRow from "./BackupRow";
import BackupSettingsDialog from "./BackupSettingsDialog";
import RestoreDialog from "./RestoreDialog";
import RestoreFile from "./RestoreFile";
import RestoringCard from "./RestoringCard";
import { errorText, IconTile, k, localZone, madeSince, progressText, requestCode, scheduleText } from "./parts";
import AddPlaceDialog from "./AddPlaceDialog";
import { PlaceIcon, placeName } from "./places";

const needsSignIn = (place: BackupPlace) =>
  place.error?.code === "drive_signed_out" || place.error?.code === "drive_project";

const POLL_MS = 1500;
/** With nothing running, now and then: an automatic backup may start while the page is open. */
const IDLE_POLL_MS = 30_000;

type Props = { onUnauthorized?: () => void };

function RunningCard({ progress, onCancel }: { progress: BackupProgress; onCancel: () => void }) {
  const { t, i18n } = useTranslation(["app", "common"]);
  return (
    <ProgressCard {...progressText(t, progress, i18n.language)} stopLabel={t("common:cancel")} onStop={onCancel} />
  );
}

/** A backup on its way to a place, once it's made. */
function CopyingCard({
  progress,
  place,
  onStop,
}: {
  progress: CopyProgress;
  place: BackupPlace | undefined;
  onStop: () => void;
}) {
  const { t, i18n } = useTranslation("app");
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  return (
    <ProgressCard
      title={t(k("copying.title"), { place: place ? placeName(t, place) : t(k("places.bucket")) })}
      count={t(k("restoring.bytes"), { done: size(progress.bytes), total: size(progress.total_bytes) })}
      detail={t(k("copying.safe"))}
      share={progress.total_bytes ? Math.min(100, (progress.bytes / progress.total_bytes) * 100) : null}
      stopLabel={t(k("copying.stop"))}
      onStop={onStop}
    />
  );
}

function ProgressCard({
  title,
  count,
  detail,
  share,
  stopLabel,
  onStop,
}: {
  title: string;
  count: string | null;
  detail: string;
  share: number | null;
  stopLabel: string;
  onStop: () => void;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2.5,
        "@keyframes backupRunIn": { from: { opacity: 0, transform: "translateY(-6px)" }, to: { opacity: 1 } },
        animation: "backupRunIn 200ms ease-out",
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <Stack direction="row" alignItems="baseline" spacing={1}>
        <Typography variant="body2" fontWeight={600} sx={{ flex: 1 }}>
          {title}
        </Typography>
        {count && (
          <Typography variant="body2" color="text.secondary">
            {count}
          </Typography>
        )}
      </Stack>
      <LinearProgress
        variant={share === null ? "indeterminate" : "determinate"}
        value={share ?? undefined}
        aria-label={title}
        sx={{ my: 1.25, height: 6, borderRadius: 1 }}
      />
      <Stack direction="row" alignItems="center" spacing={1}>
        <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
          {detail}
        </Typography>
        <Button size="small" onClick={onStop}>
          {stopLabel}
        </Button>
      </Stack>
    </Paper>
  );
}

/** Administration > Backups: a card for one backup now and one for automatic ones, then the backups there are. */
export default function BackupsPage({ onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const confirm = useConfirm();
  const showToast = useToast();
  const [overview, setOverview] = React.useState<BackupOverview | null>(null);
  const [library, setLibrary] = React.useState<{ models: number; bytes: number } | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [settingUp, setSettingUp] = React.useState(false);
  /** The Google Drive to sign in to again. */
  const [signingIn, setSigningIn] = React.useState<BackupPlace | null>(null);
  const [asking, setAsking] = React.useState<Backup | null>(null);
  const [restoring, setRestoring] = React.useState<{ progress: RestoreProgress; safety: boolean } | null>(null);

  /** Counts the overviews asked for, so one that answers after a later one is dropped. */
  const asked = React.useRef(0);
  /** Whether this page's own backup is under way, to offer its file once it's made: the backups there were before it. */
  const startedHere = React.useRef<Backup[] | null>(null);
  /** Shows a restore started elsewhere, or before this page was opened. */
  const follow = React.useCallback((under: RestoreProgress) => {
    setRestoring((previous) => previous ?? { progress: under, safety: under.step === "safety" });
  }, []);
  const load = React.useCallback(async () => {
    const mine = ++asked.current;
    try {
      const next = await backupsApi.overview();
      if (mine !== asked.current) return;
      setOverview(next);
      setLoadFailed(false);
      if (next.restoring) follow(next.restoring);
    } catch (err) {
      if (mine !== asked.current) return;
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setLoadFailed(true);
    }
  }, [follow, onUnauthorized]);

  React.useEffect(() => {
    void load();
    // Only a size on a card: the page does without it.
    backupsApi.library().then(setLibrary, () => undefined);
  }, [load]);

  const running = overview?.running ?? null;
  const busy = running !== null;
  const changes = overview?.changes ?? null;
  const copying = overview?.copying ?? null;
  const places = overview?.places ?? [];
  const watching = busy || Boolean(overview?.copies_active);
  React.useEffect(
    () =>
      repeat(
        async (stopped) => {
          const answer = await backupsApi.progress().catch((err: unknown) => {
            if (stopped()) return null;
            // A whole restore may have come and gone since the last look: everyone is signed out.
            if (err instanceof UnauthorizedError) onUnauthorized?.();
            // Its last step, when nobody is served.
            else if (requestCode(err) === "restoring") follow({ step: "placing", bytes: 0, total_bytes: 0 });
            return null;
          });
          if (!answer || stopped()) return;
          const { running: next, copying: sent, copies_active: active, restoring: under, changes: now } = answer;
          if (under) return follow(under);
          // Started or ended, even both since the last look: the list, the folder and the last error changed with it. Or
          // the settings changed, or none of it could be read before.
          if (Boolean(next) !== busy || now !== changes) await load();
          else
            setOverview((previous) => previous && { ...previous, running: next, copying: sent, copies_active: active });
        },
        watching ? POLL_MS : IDLE_POLL_MS,
      ),
    [busy, watching, changes, follow, load, onUnauthorized],
  );

  React.useEffect(() => {
    if (!startedHere.current || !overview || overview.running) return;
    const made = madeSince(startedHere.current, overview.backups);
    startedHere.current = null;
    if (overview.error || !made) return;
    showToast({
      message: t(k("ready")),
      severity: "success",
      action: {
        label: t(k("list.download")),
        onClick: () => window.location.assign(backupsApi.downloadUrl(made.id)),
      },
      autoHideMs: 12_000,
    });
  }, [overview, showToast, t]);

  const act = async (task: () => Promise<void>) => {
    try {
      await task();
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: errorText(t, requestCode(err)), severity: "error" });
    }
  };

  const start = () => {
    setStarting(true);
    void act(async () => {
      const before = overview?.backups ?? [];
      await backupsApi.start();
      startedHere.current = before;
      await load();
    }).finally(() => setStarting(false));
  };

  const cancel = () =>
    void act(async () => {
      startedHere.current = null;
      await backupsApi.cancel().catch((err: unknown) => {
        // It ended just before.
        if (requestCode(err) !== "not_running") throw err;
      });
      await load();
    });

  const stopCopy = () =>
    void act(async () => {
      await backupsApi.cancelCopy().catch((err: unknown) => {
        if (requestCode(err) !== "not_running") throw err;
      });
      showToast({ message: t(k("copying.stopped")), severity: "info" });
      await load();
    });

  const copyAgain = (place: BackupPlace) =>
    void act(async () => {
      await backupsApi.copyNow(place.id, place.error?.code === "place_taken");
      await load();
    });

  const remove = async (backup: Backup) => {
    const ok = await confirm({
      title: t(k("list.deleteTitle")),
      message: t(k(backup.places.length ? "list.deleteEverywhere" : "list.deleteConfirm")),
      confirmLabel: t("common:delete"),
      destructive: true,
    });
    if (!ok) return;
    await act(async () => {
      await backupsApi.remove(backup.id);
      await load();
    });
  };

  const restore = ({ safety }: { safety: boolean }) => {
    if (!asking) return;
    setStarting(true);
    void act(async () => {
      const { restoring: progress } = await backupsApi.restore(asking.id, { safety });
      setAsking(null);
      setRestoring({ progress, safety });
    }).finally(() => setStarting(false));
  };

  const onRestoring = React.useCallback(
    (progress: RestoreProgress) => setRestoring((previous) => previous && { ...previous, progress }),
    [],
  );
  const onRestored = React.useCallback(
    (done: boolean) => {
      // The app starts over too, on the library it has now: at the sign-in page, as everyone is signed out.
      if (done) window.location.reload();
      else void load().then(() => setRestoring(null));
    },
    [load],
  );

  const settings = overview?.settings;
  const automatic = Boolean(settings && settings.schedule !== "off");
  const backups = overview?.backups;
  const inUse = automatic || Boolean(backups?.length);

  if (restoring) {
    return (
      <RestoringCard
        progress={restoring.progress}
        safety={restoring.safety}
        onProgress={onRestoring}
        onEnd={onRestored}
      />
    );
  }

  return (
    <Stack spacing={3} sx={{ maxWidth: 1040 }}>
      {running && <RunningCard progress={running} onCancel={cancel} />}
      {copying && (
        <CopyingCard progress={copying} place={places.find((place) => place.id === copying.place)} onStop={stopCopy} />
      )}
      {overview?.error && !running && (
        <Alert severity="error">
          {t(k("failed"), {
            time: new Date(overview.error.at).toLocaleString(i18n.language, {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })}{" "}
          {errorText(t, overview.error.code)}
        </Alert>
      )}
      {places
        .filter((place) => place.enabled && place.error && place.id !== copying?.place)
        .map((place) => (
          <Alert
            key={place.id}
            severity="warning"
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => (needsSignIn(place) ? setSigningIn(place) : copyAgain(place))}
              >
                {t(
                  k(
                    needsSignIn(place)
                      ? "drive.again"
                      : place.error?.code === "place_taken"
                        ? "places.takeOver"
                        : "copying.again",
                  ),
                )}
              </Button>
            }
          >
            {t(k("copying.failed"), { place: placeName(t, place) })} {errorText(t, place.error?.code ?? null)}
          </Alert>
        ))}

      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", md: "repeat(2, minmax(0, 1fr))" } }}>
        <Paper variant="outlined" sx={{ p: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <IconTile icon={<FileDownloadOutlinedIcon />} />
            <Typography variant="subtitle1" fontWeight={600} component="h2">
              {t(k("file.title"))}
              <HelpTip text={t(k("file.help"))} />
            </Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {t(k("file.text"))}
          </Typography>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ minHeight: 24 }}>
            {library && <Chip size="small" variant="outlined" label={t(k("list.models"), { count: library.models })} />}
            {/* Measured now and then, so it's 0 just after the first models came. */}
            {library && library.bytes > 0 && (
              <Chip
                size="small"
                variant="outlined"
                label={t(k("file.about"), { size: formatBytes(library.bytes, i18n.language) })}
              />
            )}
          </Stack>
          <Box sx={{ mt: "auto", pt: 0.5 }}>
            <Button
              variant="contained"
              startIcon={<BackupOutlinedIcon />}
              onClick={start}
              disabled={!overview || busy || starting}
            >
              {t(k("file.create"))}
            </Button>
          </Box>
        </Paper>

        <Paper variant="outlined" sx={{ p: 2.5, display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <IconTile icon={<ScheduleIcon />} />
            <Typography variant="subtitle1" fontWeight={600} component="h2" sx={{ flex: 1 }}>
              {t(k("auto.title"))}
            </Typography>
            {settings ? (
              <ToneChip tone={automatic ? "success" : "neutral"} label={t(k(automatic ? "auto.on" : "auto.off"))} />
            ) : (
              <Skeleton variant="rounded" width={34} height={22} />
            )}
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {t(k(places.length ? "auto.textPlaces" : "auto.text"))}
          </Typography>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ minHeight: 24 }}>
            {settings && automatic && (
              <>
                <Chip size="small" variant="outlined" label={scheduleText(t, settings, i18n.language, localZone())} />
                <Chip size="small" variant="outlined" label={t(k("auto.keeps"), { number: settings.keep })} />
              </>
            )}
            {places.length > 0 && (settings?.keep_here ?? true) && (
              <Chip size="small" variant="outlined" icon={<DnsOutlinedIcon />} label={t(k("places.server"))} />
            )}
            {places
              .filter((place) => place.enabled)
              .map((place) => (
                <Chip
                  key={place.id}
                  size="small"
                  variant="outlined"
                  color={place.error ? "warning" : "default"}
                  icon={<PlaceIcon place={place} />}
                  label={placeName(t, place)}
                />
              ))}
          </Stack>
          <Box sx={{ mt: "auto", pt: 0.5 }}>
            <Button
              variant={automatic ? "outlined" : "contained"}
              onClick={() => setSettingUp(true)}
              disabled={!overview}
            >
              {t(k(automatic ? "auto.settings" : "auto.setUp"))}
            </Button>
          </Box>
        </Paper>
      </Box>

      <RestoreFile
        disabled={!overview || busy || starting}
        onReady={() => {
          showToast({ message: t(k("restore.added")), severity: "success" });
          void load();
        }}
        onUnauthorized={onUnauthorized}
      />

      {overview?.folder.same_disk && inUse && !places.some((place) => place.enabled) && (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" size="small" onClick={() => setSettingUp(true)}>
              {t(k("sameDisk.add"))}
            </Button>
          }
        >
          {t(k("sameDisk.text"))}
        </Alert>
      )}

      <Stack spacing={1}>
        <Stack direction="row" alignItems="baseline" spacing={1}>
          <Typography variant="subtitle1" fontWeight={600} component="h2" sx={{ flex: 1 }}>
            {t(k("heading"))}
          </Typography>
          {overview && backups && backups.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              {t(k("list.used"), { size: formatBytes(overview.folder.used_bytes, i18n.language) })}
            </Typography>
          )}
        </Stack>
        <Paper variant="outlined" sx={{ py: 0.5 }}>
          {loadFailed && !overview ? (
            <Alert severity="error" sx={{ mx: 1.5, my: 1 }}>
              {t(k("loadFailed"))}
            </Alert>
          ) : !backups ? (
            <Box sx={{ p: 1.5 }}>
              <ListRowSkeletons count={2} twoLines trailing />
            </Box>
          ) : backups.length === 0 ? (
            <Stack alignItems="center" spacing={1} sx={{ py: 4, px: 2, color: "text.secondary" }}>
              <BackupOutlinedIcon sx={{ fontSize: 36, opacity: 0.6 }} aria-hidden />
              <Typography variant="body2">{t(k("list.empty"))}</Typography>
            </Stack>
          ) : (
            <Stack divider={<Divider flexItem sx={{ mx: 2 }} />}>
              {backups.map((backup) => (
                <BackupRow
                  key={backup.id}
                  backup={backup}
                  places={places}
                  busy={busy || starting}
                  onRestore={setAsking}
                  onDelete={(item) => void remove(item)}
                />
              ))}
            </Stack>
          )}
        </Paper>
      </Stack>

      {asking && <RestoreDialog backup={asking} busy={starting} onRestore={restore} onClose={() => setAsking(null)} />}
      {signingIn && (
        <AddPlaceDialog
          place={signingIn}
          onSaved={() => void load()}
          onClose={() => setSigningIn(null)}
          onUnauthorized={onUnauthorized}
        />
      )}
      {settingUp && overview && (
        <BackupSettingsDialog
          settings={overview.settings}
          folder={overview.folder}
          places={places}
          onPlaces={() => void load()}
          onSaved={(saved) => {
            setOverview((previous) => previous && { ...previous, settings: saved });
            // The folder's own state may have changed with what's kept.
            void load();
          }}
          onClose={() => setSettingUp(false)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </Stack>
  );
}
