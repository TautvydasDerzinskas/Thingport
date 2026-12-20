import type { PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { disposeSiteFiles, SiteFilesSession, type OfferedFile, type SkippedFile } from "../import/siteFiles";
import { withModel } from "../modelFiles/lane";
import { PENDING_STORAGE_PATH, withPlace } from "../modelFiles/pending";
import { standAloneFiles } from "../modelFiles/standAlone";
import { isProviderId } from "../providers/index.generated";
import { PROVIDERS } from "../providers/registry";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { HttpError } from "../utils/fileUtils";
import { fetchSiteFilesAgain } from "./importService";
import {
  forgetMissingFilesScan,
  missingSupportingIds,
  siteFilesAskable,
  siteFilesRestoreOf,
} from "./missingFilesService";
import { printFileThere, refillFileRowIn, removeMissingPrintFilesIn } from "./printFileService";
import { assertUrlProviderEnabled } from "./providerSettingsService";
import { getSiteFilesLimit, siteFilesLimitBytes } from "./settingsService";

// A model's supporting files whose files are gone -- a folder deleted, storage restored without them -- while the model
// still stands on its own. The model page marks each, and offers to fetch the ones its site gave again, or to remove
// their entries. A model left with nothing to stand on is the library repair's (modelRepairService.ts).

const log = createLogger("site-files-restore");

/** The models whose files are being restored: a second restore of one would download its zip again. */
const restoring = new Set<string>();

export type RestoreOutcome = {
  /** The entries whose files are back. */
  restored: string[];
  /** The wanted files that didn't come back, by where each was on the site, and why. */
  left: SkippedFile[];
  /** The site turned a request away for coming too often, or challenged it, so the files after it weren't asked for. */
  blocked?: boolean;
  /** What the site's signer threw otherwise, as a sign-in it turned down, so no links came for the files; or what it
   *  said to one of the model's profiles asked for after the first, which ended the asking. */
  refused?: unknown;
  /** The files wait for Thingport Grab's next visit to the site, whose links only it can get ("grab"). */
  waiting?: boolean;
};

/** The wanted files fetched again (`asked`, by where each was on the site; `own`, those that come whatever the limit),
 *  up to `limitBytes`; or "waiting" where they come only with Grab, which has been asked to bring them. */
type SiteFilesFetch = (
  asked: ReadonlySet<string>,
  limitBytes: number,
  own: ReadonlySet<string>,
) => Promise<Awaited<ReturnType<typeof fetchSiteFilesAgain>> | "waiting">;

/**
 * Fetches the model's missing site files again and stores each into its entry, which keeps its id, name and folder:
 * those `fileIds` names, else every missing one its site gave (PrintFile.importedFrom). Within the admin's limit on
 * a site's files, less what the model keeps of them still; a CAD file a zip with no mesh brought is the model's own,
 * which its import kept whatever the limit, and so does this. A site that lists them is asked for those files alone;
 * for a zip site the zip is downloaded again. One restore of a model at a time: a second answers 409. A provider's
 * refusal throws, as an import's does; a file that doesn't come is in `left`.
 */
export async function restoreMissingSiteFiles(
  userId: string,
  printId: string,
  fileIds?: readonly string[],
): Promise<RestoreOutcome> {
  const print = await prisma.print.findFirst({
    where: { id: printId, userId },
    select: {
      sourceProvider: true,
      sourceExternalId: true,
      files: true,
      plates: { select: { filename: true, sourceInstanceId: true }, orderBy: { position: "asc" } },
    },
  });
  if (!print) throw new HttpError(404, "Print not found");
  const restore = siteFilesRestoreOf(print.sourceProvider);
  const url = buildImportSourceUrl(print.sourceProvider, print.sourceExternalId);
  if (!restore || !url || !print.sourceExternalId || !isProviderId(print.sourceProvider!)) {
    throw new HttpError(409, "This model's site can't give its files back", "no_site_files_restore");
  }
  if (restoring.has(printId)) {
    throw new HttpError(409, "This model's files are already being restored", "site_files_restoring");
  }
  restoring.add(printId);
  try {
    const missing = await missingSupportingIds(print.files);
    const asked = fileIds ? new Set(fileIds) : null;
    const wanted = print.files.filter(
      (row) => missing.has(row.id) && row.importedFrom !== null && (!asked || asked.has(row.id)),
    );
    if (!wanted.length) return { restored: [], left: [] };
    await assertUrlProviderEnabled(url);
    const provider = print.sourceProvider;
    const externalId = print.sourceExternalId;
    // A site whose links only Grab can get: the model waits for its next visit there, which brings these files.
    const grab = PROVIDERS[provider].grabQueue;
    const fetch: SiteFilesFetch =
      restore === "grab" && grab
        ? async () => {
            // Under a profile it has, so the visit adds none it hasn't: only these files come back.
            const profileId = print.plates.find((plate) => plate.sourceInstanceId)?.sourceInstanceId ?? null;
            await grab.queue(userId, url, { includeSupportingFiles: true, profileId, restore: true });
            return "waiting";
          }
        : (places, limitBytes, own) =>
            fetchSiteFilesAgain(
              userId,
              { provider, externalId, url },
              places,
              limitBytes,
              own,
              // Its profiles, in its plates' order: each brought its own other files.
              [...new Set(print.plates.flatMap((plate) => plate.sourceInstanceId ?? []))],
            );
    return await restoreWanted(userId, printId, print, missing, wanted, fetch);
  } finally {
    restoring.delete(printId);
  }
}

/**
 * The model's kept site files that are gone put back into their entries from `offered`, the links Grab signed for them
 * (PipelineKit.restoreSiteFiles), as restoreMissingSiteFiles puts them back. Skipped while a restore of the model is
 * under way. True when any came back; never throws, as the import that brought them is done either way.
 */
export async function restoreOfferedSiteFiles(
  userId: string,
  printId: string,
  offered: readonly OfferedFile[],
): Promise<boolean> {
  if (restoring.has(printId)) return false;
  restoring.add(printId);
  try {
    const print = await prisma.print.findFirst({
      where: { id: printId, userId },
      select: {
        files: true,
        plates: { select: { filename: true, sourceInstanceId: true }, orderBy: { position: "asc" } },
      },
    });
    if (!print) return false;
    const missing = await missingSupportingIds(print.files);
    const wanted = print.files.filter((row) => missing.has(row.id) && row.importedFrom !== null);
    if (!wanted.length) return false;
    const outcome = await restoreWanted(userId, printId, print, missing, wanted, async (asked, limitBytes, own) => {
      const session = new SiteFilesSession(limitBytes, { only: asked, own });
      session.offer(offered);
      try {
        return await session.collect();
      } finally {
        await session.dispose();
      }
    });
    return outcome.restored.length > 0;
  } catch (error) {
    log.warn("couldn't restore a model's site files from the links Grab brought", { print: printId, error });
    return false;
  } finally {
    restoring.delete(printId);
  }
}

const RESTORE_FAILURE = Symbol("restoreFailure");

/** A restore that failed while storing what came: the entries already back, those it knew it was leaving out, and
 *  what the site said before it (`blocked`, `refused`), which a run of many models stops on too. */
export type RestoreFailure = Pick<RestoreOutcome, "restored" | "left" | "blocked" | "refused">;

export function restoreFailureOf(error: unknown): RestoreFailure | null {
  if (typeof error !== "object" || error === null) return null;
  return ((error as Record<symbol, unknown>)[RESTORE_FAILURE] as RestoreFailure | undefined) ?? null;
}

async function restoreWanted(
  userId: string,
  printId: string,
  print: { files: PrintFile[]; plates: { filename: string }[] },
  missing: ReadonlySet<string>,
  wanted: readonly PrintFile[],
  fetch: SiteFilesFetch,
): Promise<RestoreOutcome> {
  // A design with no mesh or laser file brought its CAD files as the model's own (K3), whatever the limit: from its zip
  // (importService's cadBeside) or as its site lists them. With one, they were the site's other files, within it.
  const limit = siteFilesLimitBytes(await getSiteFilesLimit());
  const { own, fits, left } = siteFilesAskable(print.files, print.plates, missing, limit);
  // With none of the limit left, the site's files aren't asked for: they'd all be left out, and a zip site would have
  // spent a download on them. The model's own still are.
  const outside: SkippedFile[] = fits
    ? []
    : wanted
        .filter((row) => !own.has(row.id))
        .map((row) => ({ name: row.importedFrom!, reason: limit <= 0 ? "off" : "limit", size: row.size }));
  const asking = fits ? wanted : wanted.filter((row) => own.has(row.id));
  if (!asking.length) return { restored: [], left: outside };

  const fetched = await fetch(
    new Set(asking.map((row) => row.importedFrom!)),
    Math.max(left, 0),
    new Set(asking.filter((row) => own.has(row.id)).map((row) => row.importedFrom!)),
  );
  if (fetched === "waiting") return { restored: [], left: outside, waiting: true };
  const restored: string[] = [];
  try {
    await withModel(printId, "restore-site-files", async (lane) => {
      // Read again in the model's turn: an entry removed, renamed or filled while the site was asked isn't one to fill.
      const rows = await prisma.printFile.findMany({ where: { printId, id: { in: wanted.map((row) => row.id) } } });
      for (const file of fetched.files) {
        const row = rows.find((one) => one.importedFrom === file.importedFrom && !restored.includes(one.id));
        if (!row || row.storagePath === PENDING_STORAGE_PATH || (await printFileThere(row, "missing.look"))) continue;
        await refillFileRowIn(lane, userId, printId, row, file.tempFilePath, file.mime);
        restored.push(row.id);
      }
    });
    log.info("restored a model's site files", {
      print: printId,
      restored: restored.length,
      left: fetched.skipped.length,
    });
    return { restored, left: [...outside, ...fetched.skipped], blocked: fetched.blocked, refused: fetched.refused };
  } catch (error) {
    // Storing one failed: the failure goes up as it is, with those stored before it and what the site said to stop.
    if (typeof error === "object" && error !== null) {
      const failure: RestoreFailure = {
        restored: [...restored],
        left: [...outside, ...fetched.skipped],
        blocked: fetched.blocked,
        refused: fetched.refused,
      };
      Object.defineProperty(error, RESTORE_FAILURE, { value: failure });
    }
    throw error;
  } finally {
    // Those filled before a later one failed are back too, and may be what the model stands on.
    if (restored.length) forgetMissingFilesScan(userId);
    await disposeSiteFiles(fetched.files);
  }
}

/**
 * Removes the entries of the model's supporting files that are gone: those `fileIds` names, else all of them. A model
 * with no plates keeps what it stands on when every one of those is gone, since nothing would be left of it: that is the
 * library repair's to fetch or delete. Answers the entries removed.
 */
export async function removeMissingSupportingFiles(
  userId: string,
  printId: string,
  fileIds?: readonly string[],
): Promise<string[]> {
  if (!(await prisma.print.count({ where: { id: printId, userId } }))) throw new HttpError(404, "Print not found");
  const removed = await withModel(printId, "drop-missing-files", async (lane) => {
    const [plates, rows] = await Promise.all([
      prisma.plate.count({ where: { printId } }),
      prisma.printFile.findMany({ where: { printId }, orderBy: { id: "asc" } }),
    ]);
    // A file the disk can't answer for stops the removal before it takes any entry away (Fs 1).
    const missing = await missingSupportingIds(rows, { strict: true });
    const asked = fileIds ? new Set(fileIds) : null;
    const targets = new Set([...missing].filter((id) => !asked || asked.has(id)));
    if (!plates) {
      const standing = standAloneFiles({ plates: [], files: withPlace(rows) }).map((file) => file.id);
      if (standing.length && standing.every((id) => targets.has(id))) for (const id of standing) targets.delete(id);
    }
    if (!targets.size) return [];
    // The sweep looks again and drops only what it finds gone, which it says.
    const dropped: string[] = [];
    await removeMissingPrintFilesIn(
      lane,
      printId,
      new Set(rows.filter((row) => !targets.has(row.id)).map((row) => row.id)),
      { strict: true, dropped },
    );
    return dropped;
  });
  if (removed.length) forgetMissingFilesScan(userId);
  return removed;
}
