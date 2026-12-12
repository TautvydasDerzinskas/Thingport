import fs from "node:fs/promises";
import type { PreviewImage } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { formatBytes } from "../utils/formatBytes";
import { galleryImageFile, galleryThumbFile, removeAssetFiles, removeFile } from "./modelAssets";
import { compressPreviewGlb, currentPreviewGlbs, isPreviewCompressed } from "./modelPreviewCache";
import { createNotification } from "./notificationService";
import { setPhotosPerModel, type PhotoKeep } from "./settingsService";
import { photosByModel, takeInventory } from "./storageInventory";
import { withModel } from "../modelFiles/lane";
import { carryOutSupportingCleanup, type SupportingFilter, type SupportingPlan } from "./supportingCleanup";

// Administration → Storage → Free up space: the clean-ups an admin picks, one after another in the background, with
// each one's progress for the dialog to follow. Every step is one file, so stopping part-way (a restart) leaves the
// rest as it was, and running it again picks up what's left.

const log = createLogger("storage-cleanup");

/** In the order they run: older versions go before the current previews are packed, so none is packed for nothing. */
export const CLEANUP_TASKS = ["old", "compress", "slicer", "photos", "supporting"] as const;
export type CleanupTaskKey = (typeof CLEANUP_TASKS)[number];

export type CleanupTask = {
  key: CleanupTaskKey;
  status: "queued" | "running" | "done" | "failed";
  /** Files done out of all it found; `failed` of them couldn't be done and were left as they were. */
  done: number;
  total: number;
  failed: number;
  freed: number;
};

export type StorageCleanupRun = {
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  tasks: CleanupTask[];
  /** How many photos each model keeps, when "photos" is one of them. */
  keepPhotos: PhotoKeep | null;
  /** Which supporting files go, when "supporting" is one of them. */
  supporting: SupportingFilter | null;
};

let current: StorageCleanupRun | null = null;
// The last run's end, for whoever must wait for it.
let settling: Promise<void> = Promise.resolve();

export function currentStorageCleanup(): StorageCleanupRun | null {
  return current;
}

/** Starts the clean-ups asked for; null while one is already going. Photos run only with how many to keep, supporting
 *  files only with their filter and the plan made of it. `onDone` runs once it's over, whatever happened. */
export function startStorageCleanup(
  userId: string | null,
  keys: CleanupTaskKey[],
  {
    keepPhotos = null,
    supporting = null,
  }: {
    keepPhotos?: PhotoKeep | null;
    supporting?: { filter: SupportingFilter; plan: SupportingPlan } | null;
  },
  onDone?: () => void,
): StorageCleanupRun | null {
  if (current?.running) return null;
  const run: StorageCleanupRun = {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    tasks: CLEANUP_TASKS.filter(
      (key) =>
        keys.includes(key) &&
        (key !== "photos" || keepPhotos !== null) &&
        (key !== "supporting" || supporting !== null),
    ).map((key) => ({ key, status: "queued", done: 0, total: 0, failed: 0, freed: 0 })),
    keepPhotos,
    supporting: supporting?.filter ?? null,
  };
  current = run;
  settling = execute(run, userId, supporting?.plan ?? null).finally(() => onDone?.());
  return run;
}

/** Resolves once the run started last is over, whatever happened; at once when none is going. */
export function storageCleanupSettled(): Promise<void> {
  return settling.then(
    () => undefined,
    () => undefined,
  );
}

async function execute(run: StorageCleanupRun, userId: string | null, plan: SupportingPlan | null): Promise<void> {
  try {
    // Read once, before anything changes: the old versions and slicer copies there are now.
    const inventory = run.tasks.some(({ key }) => key === "old" || key === "slicer") ? await takeInventory() : null;
    for (const task of run.tasks) {
      task.status = "running";
      try {
        if (task.key === "old") await removeAll(task, inventory?.oldFiles ?? []);
        else if (task.key === "slicer") await removeAll(task, inventory?.slicerFiles ?? []);
        else if (task.key === "compress") await compressPreviews(task);
        else if (task.key === "photos" && run.keepPhotos !== null) await trimPhotos(task, run.keepPhotos);
        else if (task.key === "supporting" && run.supporting && plan) {
          await carryOutSupportingCleanup(task, plan, run.supporting, userId);
        }
        task.status = "done";
      } catch (err) {
        log.error("clean-up failed", { task: task.key, error: err });
        task.status = "failed";
      }
    }
  } catch (err) {
    log.error("couldn't look over storage", { error: err });
    for (const task of run.tasks) if (task.status !== "done") task.status = "failed";
  } finally {
    run.running = false;
    run.finishedAt = new Date().toISOString();
  }
  const freed = run.tasks.reduce((sum, task) => sum + task.freed, 0);
  log.info("clean-up finished", { freed, tasks: run.tasks.map(({ key, status }) => `${key}:${status}`) });
  if (userId) {
    await createNotification(userId, {
      type: "general",
      title: `Freed ${formatBytes(freed)} of storage`,
      message: { key: "storageFreed", values: { size: formatBytes(freed) } },
      internalPath: "/admin-storage",
    }).catch(() => undefined);
  }
}

async function removeAll(task: CleanupTask, files: string[]): Promise<void> {
  task.total = files.length;
  for (const file of files) {
    const freed = await removeFile(file);
    if (freed === null) task.failed += 1;
    else task.freed += freed;
    task.done += 1;
  }
}

async function compressPreviews(task: CleanupTask): Promise<void> {
  const unpacked: string[] = [];
  for (const { file } of await currentPreviewGlbs()) {
    const stats = await fs.stat(file).catch(() => null);
    if (stats && (await isPreviewCompressed(file, stats)) === false) unpacked.push(file);
  }
  task.total = unpacked.length;
  for (const file of unpacked) {
    const outcome = await compressPreviewGlb(file);
    if (outcome.status === "compressed") task.freed += outcome.before - outcome.after;
    else if (outcome.status === "failed") task.failed += 1;
    task.done += 1;
  }
}

type Photo = { id: string; generated: boolean };

/** Every photo past the first `keep` of each model, the cover always kept; imports keep as many from now on. Each
 *  model's are locked, read again in their order and the extra rows deleted in one short transaction, and only then
 *  are their files removed: a file goes once nothing points at it, so no reorder, however late, can make the cover of
 *  a photo that's going. A photo whose file couldn't be removed gets its row back, at the end, for another run. */
async function trimPhotos(task: CleanupTask, keep: PhotoKeep): Promise<void> {
  await setPhotosPerModel(keep);
  const beyond = <T extends Photo>(images: T[]) => images.slice(keep).filter((image) => !image.generated);
  const byModel = [...(await photosByModel()).entries()]
    .map(([printId, images]) => ({ printId, planned: beyond(images).length }))
    .filter(({ planned }) => planned > 0);
  task.total = byModel.reduce((sum, { planned }) => sum + planned, 0);
  for (const { printId, planned } of byModel) {
    // One model at a time, each in a turn of its lane.
    await withModel(printId, "trim-photos", () => trimModel(task, keep, printId, planned));
  }
}

async function trimModel(task: CleanupTask, keep: PhotoKeep, printId: string, planned: number): Promise<void> {
  const beyond = <T extends Photo>(images: T[]) => images.slice(keep).filter((image) => !image.generated);
  // Read before any row goes, so a failed read leaves the model's photos as they are.
  const print = await prisma.print.findUnique({ where: { id: printId }, select: { assetsPath: true } });
  const extra = await prisma.$transaction(async (tx) => {
    // Locked first and read in a second statement: one `ORDER BY … FOR UPDATE` sorts before it waits for a
    // reorder's locks, and so would hand back the order from before it, the new cover among the extra.
    await tx.$queryRaw`SELECT "id" FROM "PreviewImage" WHERE "printId" = ${printId} FOR UPDATE`;
    const images = await tx.previewImage.findMany({ where: { printId }, orderBy: { position: "asc" } });
    const going = beyond(images);
    if (going.length) await tx.previewImage.deleteMany({ where: { id: { in: going.map(({ id }) => id) } } });
    return going;
  });
  task.total += extra.length - planned;
  for (const image of extra) {
    const freed = await removeAssetFiles(print?.assetsPath, galleryImageFile(image.id));
    if (freed === null) {
      task.failed += 1;
      await restorePhoto(image).catch((error: unknown) => {
        log.error("couldn't give back the row of a photo whose file stayed", { printId, id: image.id, error });
      });
    } else {
      // Its card-sized copy, if it was ever first; one left behind is only a few kilobytes.
      task.freed += freed + ((await removeAssetFiles(print?.assetsPath, galleryThumbFile(image.id))) ?? 0);
    }
    task.done += 1;
  }
}

/** Puts back the row of a photo whose file is still there, after the model's other photos. */
async function restorePhoto(image: PreviewImage): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const last = await tx.previewImage.aggregate({ where: { printId: image.printId }, _max: { position: true } });
    await tx.previewImage.create({ data: { ...image, position: (last._max.position ?? -1) + 1 } });
  });
}
