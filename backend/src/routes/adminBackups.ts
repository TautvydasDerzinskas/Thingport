import { Router } from "express";
import { z } from "zod";
import { clearHere } from "../services/backup/away";
import { backupChanges, noteBackupChange } from "../services/backup/busy";
import { createLog } from "../services/auditLog";
import {
  cancelUpload,
  finishUpload,
  PART_MAX_BYTES,
  startUpload,
  takePart,
  uploadState,
} from "../services/backup/archive";
import { sendBackup } from "../services/backup/download";
import { restoreProgress } from "../services/backup/gate";
import { startDetached } from "../modelFiles/lane";
import { startRestore } from "../services/backup/restore";
import { backupFolder, backupProgress, cancelBackup, deleteBackup, startBackup } from "../services/backup/runs";
import { changeBackupSettings } from "../services/backup/schedule";
import {
  BACKUP_KEEP_OPTIONS,
  BACKUP_SCHEDULES,
  isTimeZone,
  readBackupSettings,
  readBackupState,
} from "../services/backup/settings";
import { allBackups, type Placed } from "../services/backup/source";
import { isBackupId } from "../services/backup/store";
import { cancelCopies, copiesActive, copyProgress } from "../services/backup/copies";
import { BackupError } from "../services/backup/errors";
import { readPlaces } from "../services/backup/places";
import { getStorageUsage } from "../services/adminService";
import { asyncHandler } from "../utils/asyncHandler";
import placesRouter, { placeOut } from "./adminBackupPlaces";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";

// Administration > Backups: mounted by admin.ts behind its admin-only guards, so an API token never reaches it.
const router = Router();

// Places backups are copied to.
router.use("/places", placesRouter);

const toOut = (backup: Placed) => ({
  id: backup.id,
  created_at: backup.createdAt,
  trigger: backup.trigger,
  version: backup.version,
  models: backup.models,
  files: backup.files,
  bytes: backup.bytes,
  added_bytes: backup.addedBytes,
  unreadable: backup.unreadable,
  on_server: backup.onServer,
  places: backup.places,
});

const settingsOut = (settings: Awaited<ReturnType<typeof readBackupSettings>>) => ({
  schedule: settings.schedule,
  time: settings.time,
  weekday: settings.weekday,
  time_zone: settings.timeZone,
  keep: settings.keep,
  keep_here: settings.keepHere,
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

function copyingOut() {
  const copying = copyProgress();
  return (
    copying && {
      place: copying.place,
      backup: copying.backup,
      bytes: copying.bytes,
      total_bytes: copying.totalBytes,
    }
  );
}

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    // Read first, so one that ends meanwhile still shows as running, and the page looks again: the list may be of before.
    const changes = backupChanges();
    const running = progressOut();
    const copying = copyingOut();
    const active = copiesActive();
    const places = await readPlaces();
    const [settings, state, folder, backups] = await Promise.all([
      readBackupSettings(),
      readBackupState(),
      backupFolder(),
      allBackups(places),
    ]);
    res.json({
      settings: settingsOut(settings),
      folder,
      running,
      copying,
      copies_active: active,
      places: places.map(placeOut),
      restoring: restoreProgress(),
      changes,
      error: state.error,
      backups: backups.map(toOut),
    });
  }),
);

// How far it is, for the page to ask every second or two without reading the folder.
router.get("/progress", (_req, res) => {
  res.json({
    running: progressOut(),
    copying: copyingOut(),
    copies_active: copiesActive(),
    restoring: restoreProgress(),
    changes: backupChanges(),
  });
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
  keep_here: z.boolean().default(true),
});

router.put(
  "/settings",
  asyncHandler(async (req, res) => {
    const { time_zone: timeZone, keep_here: keepHere, ...rest } = parseBody(settingsSchema, req.body);
    if (!keepHere && !(await readPlaces()).some((place) => place.enabled)) {
      throw new HttpError(400, "Backups have to be kept somewhere.", "nowhere");
    }
    const settings = { ...rest, timeZone, keepHere };
    await changeBackupSettings(settings);
    noteBackupChange();
    void createLog({
      userId: req.userId!,
      action: "backup_settings_changed",
      details: { schedule: settings.schedule, keep: settings.keep },
    });
    startDetached("clear backups kept here", clearHere);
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

// Only the copying to a place: the backup itself is made. The next one starts it again.
router.post(
  "/copying/cancel",
  asyncHandler(async (_req, res) => {
    if (!(await cancelCopies())) throw new HttpError(409, "Nothing is being copied.", "not_running");
    res.status(204).end();
  }),
);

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
    // One only in a place may not be reached.
    await sendBackup(res, id).catch((err: unknown) => {
      throw err instanceof BackupError ? new HttpError(409, err.message, err.code) : err;
    });
  }),
);

// A downloaded backup, sent back in parts (services/backup/archive.ts).
router.post(
  "/uploads",
  asyncHandler(async (req, res) => {
    const { size } = parseBody(z.object({ size: z.number().int().positive() }), req.body);
    res.status(201).json(await startUpload(size));
  }),
);

router.get("/uploads/:id", (req, res) => {
  res.json(uploadState(req.params.id));
});

router.put(
  "/uploads/:id",
  asyncHandler(async (req, res) => {
    const { offset } = parseBody(z.object({ offset: z.coerce.number().int().nonnegative() }), req.query);
    if (Number(req.headers["content-length"] ?? 0) > PART_MAX_BYTES) throw new HttpError(413, "The part is too large.");
    res.json(await takePart(req.params.id, offset, req));
  }),
);

router.post(
  "/uploads/:id/finish",
  asyncHandler(async (req, res) => {
    const id = await finishUpload(req.params.id);
    void createLog({ userId: req.userId!, action: "backup_uploaded", details: { id } });
    res.json({ id });
  }),
);

router.delete("/uploads/:id", (req, res) => {
  cancelUpload(req.params.id);
  res.status(204).end();
});

router.post(
  "/:id/restore",
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const { safety } = parseBody(z.object({ safety: z.boolean() }), req.body);
    if (!(await allBackups()).some((backup) => backup.id === id)) {
      throw new HttpError(404, "No such backup");
    }
    startRestore(id, { safety }, req.userId!);
    res.status(202).json({ restoring: restoreProgress() });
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
