import { Router } from "express";
import { z } from "zod";
import { backupChanges, noteBackupChange } from "../services/backup/busy";
import { createLog } from "../services/auditLog";
import { sendBackup } from "../services/backup/download";
import {
  backupFolder,
  backupProgress,
  cancelBackup,
  deleteBackup,
  openStore,
  startBackup,
} from "../services/backup/runs";
import { changeBackupSettings } from "../services/backup/schedule";
import {
  BACKUP_KEEP_OPTIONS,
  BACKUP_SCHEDULES,
  isTimeZone,
  readBackupSettings,
  readBackupState,
} from "../services/backup/settings";
import { type BackupInfo, isBackupId } from "../services/backup/store";
import { getStorageUsage } from "../services/adminService";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";

// Administration > Backups: mounted by admin.ts behind its admin-only guards, so an API token never reaches it.
const router = Router();

const toOut = (backup: BackupInfo) => ({
  id: backup.id,
  created_at: backup.createdAt,
  trigger: backup.trigger,
  version: backup.version,
  models: backup.models,
  files: backup.files,
  bytes: backup.bytes,
  added_bytes: backup.addedBytes,
  unreadable: backup.unreadable,
});

const settingsOut = (settings: Awaited<ReturnType<typeof readBackupSettings>>) => ({
  schedule: settings.schedule,
  time: settings.time,
  weekday: settings.weekday,
  time_zone: settings.timeZone,
  keep: settings.keep,
});

function progressOut() {
  const progress = backupProgress();
  return (
    progress && {
      step: progress.step,
      files: progress.files,
      total_files: progress.totalFiles,
      bytes: progress.bytes,
      total_bytes: progress.totalBytes,
    }
  );
}

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    // Read first, so one that ends meanwhile still shows as running, and the page looks again: the list may be of before.
    const changes = backupChanges();
    const running = progressOut();
    const [settings, state, folder, backups] = await Promise.all([
      readBackupSettings(),
      readBackupState(),
      backupFolder(),
      openStore().then((store) => store.list()),
    ]);
    res.json({
      settings: settingsOut(settings),
      folder,
      running,
      changes,
      error: state.error,
      backups: backups.map(toOut),
    });
  }),
);

// How far it is, for the page to ask every second or two without reading the folder.
router.get("/progress", (_req, res) => {
  res.json({ running: progressOut(), changes: backupChanges() });
});

// About how big a whole backup would be: apart, as a big library takes a while to measure.
router.get(
  "/library",
  asyncHandler(async (_req, res) => {
    const usage = await getStorageUsage();
    res.json({ models: usage.modelCount, bytes: Math.max(0, usage.totalBytes - usage.breakdown.slicer) });
  }),
);

const settingsSchema = z.object({
  schedule: z.enum(BACKUP_SCHEDULES),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  weekday: z.number().int().min(0).max(6),
  time_zone: z.string().max(64).refine(isTimeZone, "Not a time zone"),
  keep: z.number().refine((value) => (BACKUP_KEEP_OPTIONS as readonly number[]).includes(value)),
});

router.put(
  "/settings",
  asyncHandler(async (req, res) => {
    const { time_zone: timeZone, ...rest } = parseBody(settingsSchema, req.body);
    const settings = { ...rest, timeZone };
    await changeBackupSettings(settings);
    noteBackupChange();
    void createLog({
      userId: req.userId!,
      action: "backup_settings_changed",
      details: { schedule: settings.schedule, keep: settings.keep },
    });
    res.json(settingsOut(settings));
  }),
);

router.post("/", (req, res) => {
  startBackup(req.userId!);
  res.status(202).json({ running: progressOut() });
});

router.post("/cancel", (_req, res) => {
  cancelBackup();
  res.status(204).end();
});

const idOf = (value: unknown): string => {
  const id = String(value);
  if (!isBackupId(id)) throw new HttpError(404, "No such backup");
  return id;
};

// A plain link, for the browser to save a file of any size itself, so the token may come as ?token=.
router.get(
  "/:id/download",
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    void createLog({ userId: req.userId!, action: "backup_downloaded", details: { id } });
    await sendBackup(res, id);
  }),
);

router.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    await deleteBackup(idOf(req.params.id), req.userId!);
    res.status(204).end();
  }),
);

export default router;
