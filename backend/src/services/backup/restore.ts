import crypto from "node:crypto";
import path from "node:path";
import { prisma } from "../../db";
import { createLogger } from "../../logger";
import { pauseTurns, startDetached } from "../../modelFiles/lane";
import { removeTree } from "../../modelFiles/storageFs";
import { HttpError } from "../../utils/fileUtils";
import { createLog } from "../auditLog";
import { holdImportWorker, resumeImportWorker } from "../importWorker";
import { migrationBusy } from "../migrate/busy";
import { createNotification } from "../notificationService";
import { beginBackup, holdBackup } from "./busy";
import { pauseCopies } from "./copies";
import { backupMigrations, buildDatabase, dropBuilt, RESTORED_KEY, swapDatabase } from "./database";
import { asBackupError, BackupError } from "./errors";
import { closeGate, restoreProgress, setRestoreProgress } from "./gate";
import { canHold, carryOut, finishFiles, leftRestores, RestoreStaging, sha256Of } from "./restoreFiles";
import { openStore, startBackup } from "./runs";
import { saveBackupError } from "./settings";
import { fetchDump, openBackup } from "./source";

// Restoring a backup: everything goes back to its moment. Its files are made ready first, while people go on working.
// So is its database, beside the live one (database.ts). Then the app answers nobody for the moments both take their
// places in (restoreFiles.ts), and the process ends for its container to start it again, as much of what it holds in memory is
// of the library before.

const log = createLogger("restore");
const PAUSE_MS = 60_000;

export const restoreEnd = {
  /** Ends the process: not 0, so a restart policy of on-failure starts it again too. A test puts its own here. */
  exit: (): void => {
    // Long enough for the page to read that it's restarting.
    setTimeout(() => process.exit(1), 2500);
  },
};

async function restoredMarker(): Promise<string | null> {
  // On a new connection: one from before a swap holds statements prepared for the tables that went.
  await prisma.$disconnect();
  const row = await prisma.setting.findUnique({ where: { key: RESTORED_KEY } });
  return typeof row?.value === "string" ? row.value : null;
}

/** Starts restoring a backup, and returns once it's under way. Resolves `finished` to why it failed, with nothing
 *  changed, or to null once everything is in place. */
export function startRestore(
  id: string,
  { safety }: { safety: boolean },
  adminId: string,
): { finished: Promise<BackupError | null> } {
  if (migrationBusy()) throw new HttpError(409, "A migration is under way. Let it finish first.", "migrating");
  if (restoreProgress()) throw new HttpError(409, "A restore is running already.", "busy");
  // Taken here for the refusal; a safety backup takes it for itself.
  const place = beginBackup();
  if (!place) throw new HttpError(409, "A backup is running. Restore once it's done.", "busy");
  if (safety) place.done();
  setRestoreProgress({ step: safety ? "safety" : "checking", bytes: 0, total_bytes: 0 });
  const release = holdBackup(id);
  let settle!: (failure: BackupError | null) => void;
  const finished = new Promise<BackupError | null>((resolve) => {
    settle = resolve;
  });
  const safetyRun = safety ? startBackup(adminId) : null;
  startDetached("restore", async () => {
    let mine = safety ? null : place;
    // Reading the same folder, and cut off by the restart anyway. A failed restore lets it go on.
    const resumeCopies = await pauseCopies();
    try {
      if (safetyRun) {
        const made = await safetyRun.finished;
        // The backup said why, unless it was stopped.
        if (!made) throw new BackupError("safety_failed", "The current library couldn't be backed up first.");
        mine = beginBackup();
      }
      if (!mine) {
        throw new BackupError("unexpected", "Another backup started first.");
      }
      await restore(id, mine.signal, adminId);
      settle(null);
    } catch (err) {
      const error = asBackupError(err);
      setRestoreProgress(null);
      settle(error);
      if (error.code === "stopped") return;
      log.error("a restore failed", { id, code: error.code, error: err });
      await saveBackupError({ code: error.code, message: error.message, at: new Date().toISOString() });
      await createNotification(adminId, {
        type: "general",
        title: "A restore failed",
        message: { key: "restoreFailed" },
        body: null,
        internalPath: "/admin-backups",
      }).catch((cause: unknown) => log.warn("couldn't tell an admin about a restore", { error: cause }));
    } finally {
      release();
      mine?.done();
      resumeCopies();
    }
  });
  return { finished };
}

async function restore(id: string, signal: AbortSignal, adminId: string): Promise<void> {
  setRestoreProgress({ step: "checking", bytes: 0, total_bytes: 0 });
  const source = await openBackup(id, signal);
  const manifest = source?.manifest;
  if (!source || !manifest) throw new BackupError("damaged", "The backup's manifest can't be read.");
  if (!canHold(manifest.files)) {
    throw new BackupError("damaged", "The backup names files that can't be in the storage folder.");
  }
  const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
  const staging = new RestoreStaging(
    `${id}-${crypto.randomBytes(4).toString("hex")}`,
    (await openStore()).root,
    source,
    manifest,
  );
  // Whether the database is, or may be, the backup's by now: from there the files only go forward.
  let kept = false;
  let built = false;
  let open: (() => void) | null = null;
  let resume: (() => void) | null = null;
  try {
    const dump = source.dump ?? path.join(await staging.makeFolder(), "database.dump");
    if (!source.dump) {
      const size = manifest.database.size;
      let came = 0;
      await fetchDump(source, dump, signal, (more) => {
        came += more;
        setRestoreProgress({ step: "checking", bytes: came, total_bytes: size });
      });
    }
    if ((await sha256Of(dump, signal)) !== manifest.database.sha256) {
      throw new BackupError("damaged", "The backup's database is damaged.");
    }
    const applied = await backupMigrations(dump, signal);

    let done = 0;
    setRestoreProgress({ step: "files", bytes: 0, total_bytes: total });
    await staging.prepare(signal, (size) => {
      done += size;
      setRestoreProgress({ step: "files", bytes: done, total_bytes: total });
    });

    setRestoreProgress({ step: "database", bytes: 0, total_bytes: 0 });
    built = true;
    await buildDatabase(dump, applied, signal);

    // From here nobody is served, and no work of the app's own touches the library.
    open = closeGate();
    holdImportWorker();
    setRestoreProgress({ step: "placing", bytes: 0, total_bytes: 0 });
    resume = await pauseTurns(PAUSE_MS, signal);
    if (!resume) {
      signal.throwIfAborted();
      throw new BackupError("models_busy", "Models' files were being saved the whole time.");
    }
    if (migrationBusy()) throw new BackupError("migrating", "A migration is under way.");
    await staging.prepare(signal);
    const marker = crypto.randomUUID();
    const plan = await staging.commit(marker);
    try {
      await swapDatabase(marker, signal);
    } catch (err) {
      // The commit's answer may be what was lost: the database says which it was.
      const found = await restoredMarker().catch(() => undefined);
      if (found === undefined) {
        // Nor does it answer that: the next start asks again, so all of it stays as it is until then.
        kept = true;
        log.error("couldn't tell whether the database was restored; restarting to find out", { id, error: err });
        restoreEnd.exit();
        return;
      }
      if (found !== marker) throw err;
    }
    kept = true;
    // Whatever fails from here, the process ends: this one can't serve the database it now has, and the next start
    // finishes what's left before it serves.
    try {
      await prisma.$disconnect();
      await settleFiles(staging.folder, plan);
      // In the restored log, if whoever asked had an account by then.
      if (await prisma.user.count({ where: { id: adminId } })) {
        await createLog({ userId: adminId, action: "backup_restored", details: { id } });
      }
      log.info("backup restored", { id, files: plan.steps.length });
    } catch (err) {
      log.error("a restored backup isn't all in place; restarting to finish it", { id, error: err });
    }
  } finally {
    if (!kept) {
      await staging.discard().catch((err: unknown) => log.warn("couldn't clear a restore's files", { error: err }));
      if (built)
        await dropBuilt().catch((err: unknown) => log.warn("couldn't clear a restore's tables", { error: err }));
      resume?.();
      open?.();
      if (open) resumeImportWorker();
    }
  }
  // The gate stays closed and the models held: this process knows the library from before.
  setRestoreProgress({ step: "restarting", bytes: 0, total_bytes: 0 });
  restoreEnd.exit();
}

async function settleFiles(folder: string, plan: Parameters<typeof carryOut>[1]): Promise<void> {
  const failed = await carryOut(folder, plan);
  // The plan and its files are kept, for the next start to try again.
  if (failed.length) {
    throw new Error(`${failed.length} files of a restored backup couldn't be put back, the first ${failed[0]}`);
  }
  await finishFiles(folder);
  await prisma.setting.deleteMany({ where: { key: RESTORED_KEY } });
  await saveBackupError(null);
}

/** At start-up, before anything reads the library: finishes a restore whose database is in place, and clears one that
 *  hadn't got that far. Throws while files can't be put back, as the library mustn't be served without them. */
export async function settleRestores(): Promise<void> {
  const left = await leftRestores();
  if (!left.length) return;
  const marker = await restoredMarker();
  for (const { folder, plan } of left) {
    if (plan && plan.marker === marker) await settleFiles(folder, plan);
    else await removeTree(folder);
  }
  await dropBuilt().catch((err: unknown) => log.warn("couldn't clear a restore's tables", { error: err }));
}
