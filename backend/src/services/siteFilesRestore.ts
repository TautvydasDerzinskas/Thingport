import type { PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { kindOfStored } from "../files/kinds";
import { createLogger } from "../logger";
import { disposeSiteFiles, type SkippedFile } from "../import/siteFiles";
import { SITE_FILES_RESTORE } from "../import/siteFilesCoverage";
import { withModel } from "../modelFiles/lane";
import { PENDING_STORAGE_PATH, withPlace } from "../modelFiles/pending";
import { standAloneFiles } from "../modelFiles/standAlone";
import { isProviderId, type ProviderId } from "../providers/index.generated";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { mapWithConcurrency } from "../utils/concurrency";
import { HttpError } from "../utils/fileUtils";
import { fetchSiteFilesAgain } from "./importService";
import { forgetMissingFilesScan } from "./missingFilesService";
import { printFileThere, refillFileRowIn, removeMissingPrintFilesIn } from "./printFileService";
import { assertUrlProviderEnabled } from "./providerSettingsService";
import { getSiteFilesLimit, siteFilesLimitBytes } from "./settingsService";

// A model's supporting files whose files are gone -- a folder deleted, storage restored without them -- while the model
// still stands on its own. The model page marks each, and offers to fetch the ones its site gave again, or to remove
// their entries. A model left with nothing to stand on is the library repair's (modelRepairService.ts).

const log = createLogger("site-files-restore");

const LOOK_CONCURRENCY = 16;

export type SiteFilesRestore = "listed" | "zip";

/** How a model's site files come back, by where it came from; null for an upload, or a site that keeps none. */
export function siteFilesRestoreOf(provider: string | null): SiteFilesRestore | null {
  return provider && isProviderId(provider) ? (SITE_FILES_RESTORE[provider] ?? null) : null;
}

type LookedAt = Pick<PrintFile, "id" | "role" | "storagePath">;

/** Which of a model's supporting files are gone, by id. One still being saved isn't, and nor is one the disk can't
 *  answer for: an unreadable volume says nothing of whether a file is there, and marking it gone would offer to remove
 *  an entry that may be fine. Given `strict`, as for a removal, that look throws instead (Fs 1). */
export async function missingSupportingIds(
  rows: readonly LookedAt[],
  { strict = false }: { strict?: boolean } = {},
): Promise<Set<string>> {
  const supporting = rows.filter((row) => row.role === "SUPPORTING" && row.storagePath !== PENDING_STORAGE_PATH);
  const looked = await mapWithConcurrency(supporting, LOOK_CONCURRENCY, async (row) => {
    try {
      return (await printFileThere(row, "missing.look")) ? null : row.id;
    } catch (error) {
      if (strict) throw error;
      log.warn("couldn't look at a supporting file, so it isn't marked missing", { file: row.id, error });
      return null;
    }
  });
  return new Set(looked.filter((id): id is string => id !== null));
}

/** The models whose files are being restored: a second restore of one would download its zip again. */
const restoring = new Set<string>();

export type RestoreOutcome = {
  /** The entries whose files are back. */
  restored: string[];
  /** The wanted files that didn't come back, by where each was on the site, and why. */
  left: SkippedFile[];
};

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
    select: { sourceProvider: true, sourceExternalId: true, files: true, plates: { select: { filename: true } } },
  });
  if (!print) throw new HttpError(404, "Print not found");
  const restore = siteFilesRestoreOf(print.sourceProvider);
  const url = buildImportSourceUrl(print.sourceProvider, print.sourceExternalId);
  if (!restore || !url || !print.sourceExternalId || !isProviderId(print.sourceProvider!)) {
    throw new HttpError(409, "This model's site can't give its files back", "no_site_files_restore");
  }
  const missing = await missingSupportingIds(print.files);
  const asked = fileIds ? new Set(fileIds) : null;
  const wanted = print.files.filter(
    (row) => missing.has(row.id) && row.importedFrom !== null && (!asked || asked.has(row.id)),
  );
  if (!wanted.length) return { restored: [], left: [] };
  await assertUrlProviderEnabled(url);
  if (restoring.has(printId)) {
    throw new HttpError(409, "This model's files are already being restored", "site_files_restoring");
  }
  restoring.add(printId);
  try {
    return await restoreWanted(
      userId,
      printId,
      {
        provider: print.sourceProvider,
        sourceExternalId: print.sourceExternalId,
        url,
        files: print.files,
        plates: print.plates,
      },
      missing,
      wanted,
    );
  } finally {
    restoring.delete(printId);
  }
}

async function restoreWanted(
  userId: string,
  printId: string,
  print: {
    provider: ProviderId;
    sourceExternalId: string;
    url: string;
    files: PrintFile[];
    plates: { filename: string }[];
  },
  missing: ReadonlySet<string>,
  wanted: readonly PrintFile[],
): Promise<RestoreOutcome> {
  // A zip with no mesh or laser file in it brought its CAD files as the model's own, kept beside it (importService's
  // cadBeside) whatever the limit; with one, they were the site's other files, within it. A listing site offers a CAD
  // file as one of its other files, within the limit, whatever else the model has.
  const meshPlate = print.plates.some((plate) => ["mesh", "laser"].includes(kindOfStored(plate.filename)));
  const own = new Set(
    meshPlate || siteFilesRestoreOf(print.provider) !== "zip"
      ? []
      : print.files.filter((row) => kindOfStored(row.filename) === "cad").map((row) => row.id),
  );
  const limit = siteFilesLimitBytes(await getSiteFilesLimit());
  // What the model keeps of its site's files counts against the limit, as it did when it was imported.
  const keeping = print.files
    .filter((row) => row.role === "SUPPORTING" && row.importedFrom !== null && !missing.has(row.id) && !own.has(row.id))
    .reduce((sum, row) => sum + row.size, 0);
  const left = limit - keeping;
  // With none of the limit left, the site's files aren't asked for: they'd all be left out, and a zip site would have
  // spent a download on them. The model's own still are.
  const fits = limit > 0 && left > 0;
  const outside: SkippedFile[] = fits
    ? []
    : wanted
        .filter((row) => !own.has(row.id))
        .map((row) => ({ name: row.importedFrom!, reason: limit <= 0 ? "off" : "limit", size: row.size }));
  const asking = fits ? wanted : wanted.filter((row) => own.has(row.id));
  if (!asking.length) return { restored: [], left: outside };

  const fetched = await fetchSiteFilesAgain(
    userId,
    { provider: print.provider, externalId: print.sourceExternalId, url: print.url },
    new Set(asking.map((row) => row.importedFrom!)),
    Math.max(left, 0),
    new Set(asking.filter((row) => own.has(row.id)).map((row) => row.importedFrom!)),
  );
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
    return { restored, left: [...outside, ...fetched.skipped] };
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
    await removeMissingPrintFilesIn(
      lane,
      printId,
      new Set(rows.filter((row) => !targets.has(row.id)).map((row) => row.id)),
      { strict: true },
    );
    // The sweep looks again and drops only what it finds gone.
    const left = new Set(
      (await prisma.printFile.findMany({ where: { id: { in: [...targets] } }, select: { id: true } })).map(
        (row) => row.id,
      ),
    );
    return [...targets].filter((id) => !left.has(id));
  });
  if (removed.length) forgetMissingFilesScan(userId);
  return removed;
}
