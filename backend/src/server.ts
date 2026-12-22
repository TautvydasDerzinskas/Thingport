import { createApp } from "./app";
import { API_PORT } from "./config";
import "./db"; // ensures storage directories exist before we start serving
import { startConsumeWatcher } from "./services/consumeService";
import { settleRestores } from "./services/backup/restore";
import { startBackupScheduler } from "./services/backup/schedule";
import { startCollectionSyncScheduler } from "./services/collectionSyncRunner";
import {
  holdImportWorker,
  recoverImportJobs,
  startImportWorker,
  startImportWorkerAfterRecovery,
} from "./services/importWorker";
import { seedFlaresolverrUrl, seedPublicUrl } from "./services/settingsService";
import { startNotificationCleanup } from "./services/notificationService";
import { startSystemNotificationSync } from "./services/systemNotificationService";
import { announceVersionUpdate } from "./services/releaseNotesService";
import { resumeStorageMove } from "./services/storageMoveService";
import { resumePublishJobs } from "./services/publish";
import { holdMigrations, settleMigrations } from "./services/migrate/runs";
import { resumeFileReuseBackfill } from "./services/fileReuseBackfill";
import { seedProviderCategoryIds } from "./services/categorySiteIds";
import { linkUnattributedPrints } from "./services/authorService";
import { startDeliveryWorker } from "./federation/delivery";
import { startLinks } from "./federation/links";
import { getFederationSettings } from "./federation/settings";
import { installShutdown } from "./lifecycle";
import { runAsApp } from "./modelFiles/context";
import { reconcileAtBoot } from "./modelFiles/journal";
import { disposeOtherBoots } from "./modelFiles/staging";
import { dropPendingRows } from "./services/printFileService";

const RECONCILE_TRIES = 5;

const app = createApp();

// Nothing is claimed until what the last process left RUNNING is settled, or a job just claimed would be taken for one.
holdImportWorker();
holdMigrations();
const bootedAt = new Date();

async function boot(): Promise<void> {
  // Before anything reads the library: a restore a stop cut off is finished, or cleared. Without that the files may
  // not be the database's, so it isn't served; the container's next start tries again.
  await settleRestores().catch((err) => {
    console.error("Failed to finish restoring a backup:", err);
    process.exit(1);
  });
  seedFlaresolverrUrl().catch((err) => console.error("Failed to seed the FlareSolverr URL setting:", err));
  seedPublicUrl().catch((err) => console.error("Failed to seed the public URL setting:", err));
  seedProviderCategoryIds().catch((err) => console.error("Failed to seed a new provider's starter category ids:", err));
  // Name-only models get the author another import has since saved, where only one fits. Nothing is fetched.
  linkUnattributedPrints().catch((err) => console.error("Failed to link models to their authors:", err));
  // Nothing can have started yet, so this takes all that's RUNNING. A machine without a clock battery can boot behind
  // the last thing it wrote, and "written before now" would leave that row RUNNING until the next restart.
  const recovered = await recoverImportJobs().then(
    () => true,
    (err) => {
      console.error("Failed to recover import jobs on startup:", err);
      return false;
    },
  );
  // Before serving: settling them clears the uploads folder, and a run started meanwhile would be taken for one the
  // last process left.
  await settleMigrations();
  // Before serving, and before the workers start: other boots' staging goes, and what their operations on models' files
  // left is settled (Journal 4) — a crash mid-save leaves nothing to clean by hand.
  await disposeOtherBoots().catch((err) => console.error("Failed to clear earlier boots' staging:", err));
  // A few tries, as nothing else settles them before the next start; each settles what the last left, so a try cut off
  // part-way is safe to repeat.
  for (let attempt = 1; attempt <= RECONCILE_TRIES; attempt++) {
    try {
      console.log(
        "Settled earlier operations on models' files:",
        await reconcileAtBoot({ dropPending: dropPendingRows }),
      );
      break;
    } catch (err) {
      console.error(
        `Failed to settle earlier operations on models' files (try ${attempt} of ${RECONCILE_TRIES}):`,
        err,
      );
      if (attempt < RECONCILE_TRIES) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
  const server = app.listen(API_PORT, () => {
    console.log(`Thingport API listening on port ${API_PORT}`);
    startConsumeWatcher();
    startCollectionSyncScheduler();
    startBackupScheduler();
    startNotificationCleanup();
    startSystemNotificationSync();
    // Only where an admin turned connected instances on; elsewhere Fedify is never even loaded.
    getFederationSettings()
      .then((settings) => {
        if (!settings.enabled) return;
        startDeliveryWorker();
        startLinks();
      })
      .catch((err) => console.error("Failed to start connected instances:", err));
    announceVersionUpdate().catch((err) => console.error("Failed to announce the version update:", err));
    resumePublishJobs().catch((err) => console.error("Failed to resume publishing models:", err));
    resumeStorageMove()
      .catch((err) => console.error("Failed to resume moving model files:", err))
      // After, so it sees a move that's carrying on and waits for it.
      .then(() => resumeFileReuseBackfill())
      .catch((err) => console.error("Failed to resume checking identical files:", err));
  });
  // A whole request may take up to an hour: a partner's file coming up its link, or a big upload, on a slow
  // connection. Headers still have to arrive within a minute (headersTimeout), and nginx in front has its own limits.
  server.requestTimeout = 60 * 60 * 1000;
  // A stop lets saves under way finish (lifecycle.ts).
  installShutdown(server);
  if (recovered) startImportWorker();
  else startImportWorkerAfterRecovery(bootedAt);
}

// Boot work, and the workers and timers it starts, is the app's own: its model writes are checked by the write guard.
void runAsApp(boot);
