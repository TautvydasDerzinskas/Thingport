import { IMPORT_COLLECTION_DELAY_MS } from "../config";
import { prisma } from "../db";
import { kindOfStored } from "../files/kinds";
import { createLogger } from "../logger";
import { sleep } from "../utils/concurrency";
import { HttpError } from "../utils/fileUtils";
import { isProviderId, type ProviderId } from "../providers/index.generated";
import { PROVIDERS, withLinkAuth } from "../providers/registry";
import { siteHost } from "../providers/names";
import { createLog } from "./auditLog";
import { createNotification } from "./notificationService";
import {
  downloadLinkedModelFiles,
  downloadSourcedModelFiles,
  replaceModelFiles,
  type ImportRequestBody,
} from "./importService";
import { classifyImportFailure, type ImportFailureReason, type StopReason } from "./importJobRunner";
import {
  filesStoodOn,
  forgetMissingFilesScan,
  KEPT_FILE_SELECT,
  missingFilesScan,
  modelFilesMissing,
  siteFilesRestoreOf,
  type BrokenModel,
  type MissingSupporting,
} from "./missingFilesService";
import { deletePrint, pruneWhatModelsLeft } from "./printEditService";
import { lookAtPrintFiles } from "./printFileService";
import { assertUrlProviderEnabled } from "./providerSettingsService";
import {
  removeMissingSupportingFiles,
  restoreMissingSiteFiles,
  restoreFailureOf,
  type RestoreOutcome,
} from "./siteFilesRestore";

// Putting a library back together once its files are gone (what missingFilesService.ts found): either fetching
// every broken model's files from the site it came from, or deleting the models whose files aren't coming back.
// One run per user at a time, in the background with a bar at the bottom of the app, like the AI runs.
//
// A re-import keeps the row and replaces only its files, so everything the owner curated -- tags, collections,
// favourites, the name -- survives, and a provider that can't be reached leaves the model exactly as broken as it
// was rather than deleted. Models whose files only Thingport Grab can fetch are parked for its next visit to the
// site, where the files it brings replace theirs the same way (see providers/makeronline, providers/owlcad).
//
// The supporting files gone from models that still stand have two runs of their own: one fetches those the sites that
// list their files gave again (siteFilesRestore.ts), the other removes the entries of those that can't come back. A
// zip site's are restored from each model's page, as each costs the zip's download again.

const log = createLogger("model-repair");

/** Between models, so a library's worth of re-imports doesn't read as an attack to the provider. */
const ITEM_DELAY_MS = IMPORT_COLLECTION_DELAY_MS;
/** A provider failing this many times in a row has stopped answering; the rest would only fail too. */
const FAILURE_LIMIT = 5;

export type RepairAction = "reimport" | "delete" | "restore" | "remove";

export type ModelRepairRun = {
  action: RepairAction;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  done: number;
  /** Models whose files came back. */
  repaired: number;
  /** Models parked for Thingport Grab's next visit to their site. */
  queued: number;
  deleted: number;
  /** Models with nothing to fetch from: an upload, or a provider an admin turned off. */
  skipped: number;
  failed: number;
  /** Supporting files restored, or entries removed. */
  files: number;
  /** Supporting files a restore asked for that didn't come back: over the limit, or not on the site any more. */
  left: number;
  cancelled: boolean;
  /** Why it left the rest: a rate limit, the day's download allowance, a sign-in or a block. */
  stopReason: StopReason | null;
  lastError: string | null;
};

const runs = new Map<string, ModelRepairRun>();
// Each user's last run as it works, for modelRepairRunSettled.
const working = new Map<string, Promise<void>>();

export function currentModelRepairRun(userId: string): ModelRepairRun | null {
  return runs.get(userId) ?? null;
}

/** Null when one is already going for this user. */
export function startModelRepairRun(userId: string, action: RepairAction): ModelRepairRun | null {
  if (runs.get(userId)?.running) return null;
  const run: ModelRepairRun = {
    action,
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: 0,
    done: 0,
    repaired: 0,
    queued: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
    files: 0,
    left: 0,
    cancelled: false,
    stopReason: null,
    lastError: null,
  };
  runs.set(userId, run);
  log.info("run started", { user: userId, action });
  const work = RUNS[action](userId, run)
    .catch((error) => {
      run.failed++;
      run.lastError = messageOf(error);
      log.error("run crashed", { user: userId, error });
    })
    .finally(() => {
      run.running = false;
      run.finishedAt = new Date().toISOString();
      // What the run left behind is what the next look should report.
      forgetMissingFilesScan(userId);
      const summary = { user: userId, ...run, lastError: run.lastError ?? undefined };
      if (run.failed) log.warn("run finished with failures", summary);
      else log.info("run finished", summary);
      void createLog({ userId, action: "models_repaired", details: { ...run } });
      void notifyRunFinished(userId, run).catch((error) =>
        log.warn("could not notify the repair run", { user: userId, error }),
      );
    });
  working.set(userId, work);
  return run;
}

/** Waits for the user's last run to finish. For tests. */
export async function modelRepairRunSettled(userId: string): Promise<void> {
  await working.get(userId);
}

export function cancelModelRepairRun(userId: string): ModelRepairRun | null {
  const run = runs.get(userId);
  // The last run is kept for the bar to read, so a stop that arrives after it ended says what it did, rather than
  // marking a finished run cancelled and disagreeing with what the log already recorded.
  if (!run || !run.running) return run ?? null;
  run.cancelled = true;
  return run;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const RUNS: Record<RepairAction, (userId: string, run: ModelRepairRun) => Promise<void>> = {
  reimport: (userId, run) => reimportBroken(userId, run),
  delete: (userId, run) => deleteBroken(userId, run),
  restore: (userId, run) => restoreSupporting(userId, run),
  remove: (userId, run) => removeSupporting(userId, run),
};

/** The models to work through: scanned afresh, so a run never acts on a list that has moved on. */
async function brokenNow(userId: string, run: ModelRepairRun): Promise<BrokenModel[]> {
  const scan = await missingFilesScan(userId, { refresh: true });
  run.total = scan.broken.length;
  return scan.broken;
}

// ---- Deleting ----

async function deleteBroken(userId: string, run: ModelRepairRun): Promise<void> {
  const broken = await brokenNow(userId, run);
  // Authors and tags left with nothing are read once at the end: after every model it would be a scan of the
  // library per deletion.
  const went: { authorId: string | null; tags: string[] }[] = [];
  for (const model of broken) {
    if (run.cancelled) break;
    try {
      const print = await prisma.print.findFirst({
        where: { id: model.id, userId },
        select: {
          authorId: true,
          tags: true,
          plates: { select: { storagePath: true, sourcePath: true } },
          files: { select: KEPT_FILE_SELECT },
        },
      });
      if (!print) {
        run.skipped++;
      } else if (!(await modelFilesMissing(filesStoodOn(print.plates, print.files)))) {
        // Its files came back while the run worked through the rest -- the volume mounted again, or they were
        // uploaded. A model that is whole again is not this run's to delete.
        run.skipped++;
      } else {
        await deletePrint(userId, model.id, { quiet: true, prune: false });
        went.push(print);
        run.deleted++;
      }
    } catch (error) {
      run.failed++;
      run.lastError = messageOf(error);
      log.warn("couldn't delete a model", { user: userId, print: model.id, error });
    }
    run.done++;
  }
  if (went.length) await pruneWhatModelsLeft(userId, went).catch(() => undefined);
}

// ---- Re-importing ----

async function reimportBroken(userId: string, run: ModelRepairRun): Promise<void> {
  const broken = await brokenNow(userId, run);
  /** Parked models per provider, so one heads-up names each site once. */
  const parked = new Map<ProviderId, number>();
  let consecutiveFailures = 0;

  for (const model of broken) {
    if (run.cancelled) break;
    const provider = model.provider;
    if (model.route === "none" || !model.sourceUrl || !model.externalId || !provider || !isProviderId(provider)) {
      run.skipped++;
      run.done++;
      continue;
    }
    if (run.done) await sleep(ITEM_DELAY_MS);
    // Stopped during the pause: the next model isn't asked of its site.
    if (run.cancelled) break;
    try {
      const { outcome, stop } = await repairModel(userId, provider, model);
      if (outcome === "repaired") {
        run.repaired++;
      } else if (outcome === "queued") {
        run.queued++;
        parked.set(provider, (parked.get(provider) ?? 0) + 1);
      } else {
        // Whole again while the download was on its way: nothing of its own was taken away for these files.
        run.skipped++;
      }
      consecutiveFailures = 0;
      // Repaired, but the site said something on the way that the models after it would hear too.
      if (stop) {
        run.stopReason = stop;
        run.done++;
        break;
      }
    } catch (error) {
      const reason = classifyImportFailure(error);
      run.lastError = messageOf(error);
      // A provider an admin turned off is nothing this model did: there was never going to be a fetch.
      if (reason === "disabled") {
        run.skipped++;
      } else {
        run.failed++;
        consecutiveFailures++;
      }
      log.warn("couldn't repair a model", { user: userId, print: model.id, reason, error });
      const stop = stopOfFailure(error);
      if (stop || consecutiveFailures >= FAILURE_LIMIT) {
        run.stopReason = stop;
        if (!stop) run.lastError = `stopped after ${FAILURE_LIMIT} models in a row failed: ${run.lastError}`;
        run.done++;
        break;
      }
    }
    run.done++;
  }

  await sayParked(userId, parked);
}

/** One heads-up per site for the models a run parked for Thingport Grab, so the user knows to open it. */
async function sayParked(userId: string, parked: ReadonlyMap<ProviderId, number>): Promise<void> {
  for (const [provider, count] of parked) {
    try {
      await PROVIDERS[provider].grabQueue?.notifyQueued(userId, count, {
        externalUrl: `https://${siteHost(provider)}/`,
        internalPath: "/models",
      });
    } catch (error) {
      log.warn("could not say what waits for Grab", { user: userId, provider, error });
    }
  }
}

// ---- Supporting files ----

/** The models whose supporting files `pick` takes, scanned afresh. */
async function supportingNow(
  userId: string,
  run: ModelRepairRun,
  pick: (model: MissingSupporting) => string[],
): Promise<{ id: string; provider: string | null; files: string[] }[]> {
  const scan = await missingFilesScan(userId, { refresh: true });
  const models = scan.supporting.flatMap((model) =>
    pick(model).length ? [{ id: model.id, provider: model.provider, files: pick(model) }] : [],
  );
  run.total = models.length;
  return models;
}

async function restoreSupporting(userId: string, run: ModelRepairRun): Promise<void> {
  const models = await supportingNow(userId, run, (model) => model.restorable);
  let consecutiveFailures = 0;
  // Those parked for Grab, by site, to say once at the end.
  const parked = new Map<ProviderId, number>();
  for (const model of models) {
    if (run.cancelled) break;
    if (run.done) await sleep(ITEM_DELAY_MS);
    // Stopped during the pause: the next model isn't asked of its site.
    if (run.cancelled) break;
    try {
      const outcome = await restoreMissingSiteFiles(userId, model.id, model.files);
      run.files += outcome.restored.length;
      run.left += outcome.left.length;
      if (outcome.waiting && model.provider && isProviderId(model.provider)) {
        run.queued++;
        parked.set(model.provider, (parked.get(model.provider) ?? 0) + 1);
      } else if (outcome.restored.length) run.repaired++;
      else run.skipped++;
      consecutiveFailures = 0;
      const stop = stopOfRestore(outcome);
      if (stop) {
        run.stopReason = stop;
        run.done++;
        break;
      }
    } catch (error) {
      const reason = classifyImportFailure(error);
      run.lastError = messageOf(error);
      // Its own restore already going, or its site turned off by an admin: nothing this run did.
      if (reason === "disabled" || (error instanceof HttpError && error.status === 409)) {
        run.skipped++;
      } else {
        run.failed++;
        consecutiveFailures++;
      }
      // Those stored before the one that failed are back all the same, and those it left out still are.
      const failure = restoreFailureOf(error);
      run.files += failure?.restored.length ?? 0;
      run.left += failure?.left.length ?? 0;
      log.warn("couldn't restore a model's supporting files", { user: userId, print: model.id, reason, error });
      const stop = stopOfFailure(error);
      if (stop || consecutiveFailures >= FAILURE_LIMIT) {
        run.stopReason = stop;
        if (!stop) run.lastError = `stopped after ${FAILURE_LIMIT} models in a row failed: ${run.lastError}`;
        run.done++;
        break;
      }
    }
    run.done++;
  }
  await sayParked(userId, parked);
}

async function removeSupporting(userId: string, run: ModelRepairRun): Promise<void> {
  const models = await supportingNow(userId, run, (model) => model.lost);
  for (const model of models) {
    if (run.cancelled) break;
    try {
      // Only those that are still gone, looked at again in the model's turn.
      const removed = await removeMissingSupportingFiles(userId, model.id, model.files);
      run.files += removed.length;
      if (removed.length) run.repaired++;
      else run.skipped++;
    } catch (error) {
      run.failed++;
      run.lastError = messageOf(error);
      log.warn("couldn't remove a model's missing supporting files", { user: userId, print: model.id, error });
    }
    run.done++;
  }
}

/** Once a provider turns the sign-in down, runs out of downloads for the day or blocks us, the models after this
 *  one would only fail the same way, so the run stops and says which of the four it was. */
function stopReasonOf(reason: ImportFailureReason): StopReason | null {
  const stopping: ImportFailureReason[] = ["rateLimited", "downloadLimit", "auth", "blocked"];
  return stopping.includes(reason) ? (reason as StopReason) : null;
}

/** A restore that came back, for the models after it: a site that turned a request away, or a sign-in it turned down,
 *  would do the same to them. */
function stopOfRestore({ blocked, refused }: Pick<RestoreOutcome, "blocked" | "refused">): StopReason | null {
  if (blocked) return "rateLimited";
  return refused === undefined ? null : stopReasonOf(classifyImportFailure(refused));
}

/** What stops a run in a failure: its own reason, else what the site said before it (a restore's store that failed). */
function stopOfFailure(error: unknown): StopReason | null {
  const failure = restoreFailureOf(error);
  return stopReasonOf(classifyImportFailure(error)) ?? (failure ? stopOfRestore(failure) : null);
}

/** What became of one model: its files fetched and put in place of the missing ones, parked for Thingport Grab's
 *  next visit to the site, or whole again by the time the files were in -- a Grab import of the same model, or an
 *  upload, got there first, and importService leaves such a model exactly as it found it. `stop`: the run stops
 *  after it, for what the site said on the way. */
type RepairOutcome = "repaired" | "queued" | "whole";
type RepairResult = { outcome: RepairOutcome; stop?: StopReason | null };

async function repairModel(userId: string, provider: ProviderId, model: BrokenModel): Promise<RepairResult> {
  const url = model.sourceUrl!;
  await assertUrlProviderEnabled(url);
  const backend = PROVIDERS[provider];
  if (backend.grabQueue) {
    await backend.grabQueue.queue(userId, url);
    return { outcome: "queued" };
  }
  // A disk that can't answer for one of the model's other files stops the repair before it removes anything, so the
  // download would be spent for nothing: sites count them against a daily allowance.
  await lookAtPrintFiles(model.id);
  // A model with no plates stands on its scripts and CAD files. A download never brings the CAD files, as they're
  // never plates: the site gives them back through a restore of the model's missing files, whatever the limit.
  const plateless = !(await prisma.plate.count({ where: { printId: model.id } }));
  const restores = plateless && siteFilesRestoreOf(provider) !== null;
  if (restores && !(await hasScripts(model.id))) {
    const restore = await restoreMissingSiteFiles(userId, model.id);
    const { restored, left } = restore;
    const stop = stopOfRestore(restore);
    if (restored.length && (await standsAgain(model.id))) return { outcome: "repaired", stop };
    if (stop) {
      throw restore.blocked
        ? new HttpError(429, "The site asked Thingport to wait before it gives more files")
        : restore.refused;
    }
    // Asked of the site and not given back: a download wouldn't bring a CAD file either, and a zip site's would cost
    // another of the day's downloads.
    if (restored.length || left.length) {
      throw new HttpError(502, "The site didn't give back the CAD files this model stands on");
    }
    // None to ask for, as for a model kept before its files remembered their places: the download says what it can.
  }
  // The provider's own pick of files, as a fresh import of the model's page would get: a model that had several of
  // its print profiles comes back with that pick, and the others are added by importing their links again.
  const files = backend.sourcedImport
    ? await downloadSourcedModelFiles(userId, model.externalId!, backend.sourcedImport)
    : await downloadLinkedModelFiles(url, await withLinkAuth<ImportRequestBody>(userId, { url }), {
        // One with no plates stands on its scripts, and a repair never gives it a plate it didn't have.
        plateless,
      });
  if (!(await replaceModelFiles(userId, model.id, files))) return { outcome: "whole" };
  // Its scripts are back; the CAD files beside them come back as a restore brings them. One that doesn't is left
  // missing on the model's page, which still stands on its scripts, but what the site said on the way stops the run.
  if (restores) {
    try {
      return { outcome: "repaired", stop: stopOfRestore(await restoreMissingSiteFiles(userId, model.id)) };
    } catch (error) {
      log.warn("couldn't restore a repaired model's CAD files", { user: userId, print: model.id, error });
      return { outcome: "repaired", stop: stopOfFailure(error) };
    }
  }
  return { outcome: "repaired" };
}

/** Whether one of the files a model stands on is there again. */
async function standsAgain(printId: string): Promise<boolean> {
  const [plates, files] = await Promise.all([
    prisma.plate.findMany({ where: { printId }, select: { storagePath: true, sourcePath: true } }),
    prisma.printFile.findMany({ where: { printId }, select: KEPT_FILE_SELECT }),
  ]);
  const standing = filesStoodOn(plates, files);
  return standing.length > 0 && !(await modelFilesMissing(standing));
}

/** Whether a model with no plates stands on a script, which a download brings back. */
async function hasScripts(printId: string): Promise<boolean> {
  const files = await prisma.printFile.findMany({ where: { printId, role: "SUPPORTING" }, select: { filename: true } });
  return files.some((file) => kindOfStored(file.filename) === "script");
}

// ---- Telling the owner ----

const models = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const files = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

/** How a run over models' supporting files went. */
async function notifySupportingFinished(userId: string, run: ModelRepairRun): Promise<void> {
  const restoring = run.action === "restore";
  const parts = restoring
    ? [
        // Files, not models: a model whose second file failed to store still got its first back.
        run.files && `${files(run.files)} came back`,
        run.left && `${files(run.left)} didn't: over the limit for a site's files, or gone from the site`,
        run.failed && models(run.failed, "model's site couldn't be asked", "models' sites couldn't be asked"),
      ]
    : [
        run.files && `${files(run.files)} removed from ${models(run.repaired, "model", "models")}`,
        run.failed && models(run.failed, "model couldn't be changed", "models couldn't be changed"),
      ];
  const said = parts.filter(Boolean);
  const stopped = run.stopReason ? ` ${stopText(run.stopReason)}` : "";
  const lastError = run.failed && run.lastError ? ` Last error: ${run.lastError}` : "";
  await createNotification(userId, {
    type: restoring ? "import" : "general",
    title: run.cancelled
      ? `Stopped after ${run.done} of ${run.total} ${run.total === 1 ? "model" : "models"}`
      : restoring
        ? "Restoring missing supporting files finished"
        : "Removed the entries of missing supporting files",
    body: said.length ? `${said.join(". ")}.${stopped}${lastError}` : null,
    internalPath: "/models",
  });
}

async function notifyRunFinished(userId: string, run: ModelRepairRun): Promise<void> {
  if (!run.total) return;
  if (run.action === "restore" || run.action === "remove") return notifySupportingFinished(userId, run);
  const deleting = run.action === "delete";
  const parts = [
    run.repaired && models(run.repaired, "model got its files back", "models got their files back"),
    run.queued &&
      `${models(run.queued, "model waits", "models wait")} for Thingport Grab to visit the site its files come from`,
    run.deleted && models(run.deleted, "model was deleted", "models were deleted"),
    run.skipped && models(run.skipped, "model had nothing to fetch from", "models had nothing to fetch from"),
    run.failed && models(run.failed, "model couldn't be repaired", "models couldn't be repaired"),
  ].filter(Boolean);
  const stopped = run.stopReason ? ` ${stopText(run.stopReason)}` : "";
  const lastError = run.failed && run.lastError ? ` Last error: ${run.lastError}` : "";
  await createNotification(userId, {
    type: deleting ? "general" : "import",
    title: run.cancelled
      ? `Repairing models stopped after ${run.done} of ${run.total}`
      : deleting
        ? "Deleted the models whose files were missing"
        : `Fetching missing files finished ${run.total} ${run.total === 1 ? "model" : "models"}`,
    body: parts.length ? `${parts.join(". ")}.${stopped}${lastError}` : null,
    internalPath: "/models",
  });
}

function stopText(reason: StopReason): string {
  if (reason === "downloadLimit") return "The rest were left: the day's download allowance ran out.";
  if (reason === "auth") return "The rest were left: the site turned the sign-in down.";
  if (reason === "blocked") return "The rest were left: the site blocked the requests.";
  return "The rest were left: the site asked for a pause. Try them again later.";
}
