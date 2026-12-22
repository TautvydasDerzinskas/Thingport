import type { TFunction } from "i18next";
import Box from "@mui/material/Box";
import { alpha } from "@mui/material/styles";
import { type Backup, BackupApiError, type BackupProgress, type BackupSettings } from "../../api/backups";
import { formatBytes } from "../MigratePage/parts";

export const k = (key: string) => `adminSettings.backups.${key}`;

export const BACKUP_GUIDE = "https://thingport.net/docs/guides/backups/";

/** The tinted square a card leads with. */
export function IconTile({ icon }: { icon: React.ReactNode }) {
  return (
    <Box
      aria-hidden
      sx={{
        width: 40,
        height: 40,
        flexShrink: 0,
        borderRadius: 2,
        display: "grid",
        placeItems: "center",
        color: "primary.main",
        bgcolor: (theme) => alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.18 : 0.1),
      }}
    >
      {icon}
    </Box>
  );
}

const KNOWN_ERRORS = new Set([
  "no_database",
  "no_dump_tool",
  "dump_failed",
  "no_space",
  "not_writable",
  "models_busy",
  "migrating",
  "busy",
  "in_use",
  "damaged",
  "not_a_backup",
  "already_here",
  "newer",
  "restore_failed",
  "safety_failed",
  "storage_unreadable",
  "upload_gone",
  "place_unreachable",
  "place_denied",
  "place_no_bucket",
  "place_region",
  "place_clock",
  "place_full",
  "place_failed",
  "place_changed",
  "place_already",
  "place_taken",
  "place_password_needed",
  "place_password",
  "place_not_encrypted",
  "place_address",
  "drive_signed_out",
  "drive_project",
  "drive_off",
  "drive_refused",
  "drive_address",
  "drive_expired",
  "drive_folder_gone",
  "nowhere",
]);

/** What went wrong, translated where it's one of the server's known reasons. */
export function errorText(t: TFunction, code: string | null): string {
  return t(k(`errors.${code && KNOWN_ERRORS.has(code) ? code : "unexpected"}`));
}

export const requestCode = (err: unknown): string | null => (err instanceof BackupApiError ? err.code : null);

/** A weekday's name, 0 for Sunday. */
export function weekdayName(weekday: number, locale: string, style: "short" | "long" = "long"): string {
  // 2023-01-01 was a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + weekday));
}

/** "03:00" as `locale` writes a time. */
export function timeText(time: string, locale: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(
    Date.UTC(2023, 0, 1, hours, minutes),
  );
}

/** This computer's time zone. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** When automatic backups run: "Daily at 03:00", "Every Monday at 03:00", with the time zone when it isn't `here`. */
export function scheduleText(t: TFunction, settings: BackupSettings, locale: string, here: string): string {
  const at = timeText(settings.time, locale);
  const time = settings.time_zone === here ? at : `${at} (${settings.time_zone})`;
  return settings.schedule === "weekly"
    ? t(k("auto.weeklyAt"), { day: weekdayName(settings.weekday, locale), time })
    : t(k("auto.dailyAt"), { time });
}

/** How far a backup is, as a share for the bar and words beside it. The share is null while there's no telling. */
export function progressText(
  t: TFunction,
  progress: BackupProgress,
  locale: string,
): { title: string; count: string | null; detail: string; share: number | null } {
  const title = t(k(`running.${progress.step}`));
  if (progress.step === "sending") {
    return {
      title,
      count: t(k("restoring.bytes"), {
        done: formatBytes(progress.bytes, locale),
        total: formatBytes(progress.total_bytes, locale),
      }),
      detail: t(k("running.leave")),
      share: progress.total_bytes ? Math.min(100, (progress.bytes / progress.total_bytes) * 100) : null,
    };
  }
  if (progress.step !== "files") return { title, count: null, detail: t(k("running.leave")), share: null };
  const number = new Intl.NumberFormat(locale);
  return {
    title,
    count: t(k("running.count"), {
      done: number.format(progress.files),
      total: number.format(progress.total_files),
    }),
    detail: `${t(k("running.bytes"), {
      done: formatBytes(progress.bytes, locale),
      total: formatBytes(progress.total_bytes, locale),
    })} ${t(k("running.leave"))}`,
    // By size, as one big file takes as long as many small ones.
    share: progress.total_bytes ? Math.min(100, (progress.bytes / progress.total_bytes) * 100) : null,
  };
}

/** What the settings dialog saves. The time zone is `here`, this computer's, whose clock the time was set by, as the
 *  server's is most often on UTC; a schedule whose time wasn't changed stays in the zone it was set in. Turned off with
 *  its time cleared, it keeps the one it had. */
export function settingsToSave(saved: BackupSettings, draft: BackupSettings, here: string): BackupSettings {
  const same =
    saved.schedule !== "off" &&
    saved.schedule === draft.schedule &&
    saved.time === draft.time &&
    saved.weekday === draft.weekday;
  return { ...draft, time: draft.time || saved.time, time_zone: same ? saved.time_zone : here };
}

/** The backup made since `before` was listed; null when there's none, as when it was cancelled in another tab. */
export function madeSince(before: Backup[], now: Backup[]): Backup | null {
  const known = new Set(before.map(({ id }) => id));
  return now.find(({ id }) => !known.has(id)) ?? null;
}
