import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import { supportingFilesOut, toPrintOut, type PrintOut } from "../dto";
import { remoteOriginOut } from "../federation/remoteExplore";
import { aiCategoryPaths, aiSuggestionOut, aiSuggestionsShown } from "./aiCategorizationService";
import { aiDescriptionOut } from "./aiDescriptionService";
import { printProfilesOut, profileFillRunning } from "./printProfileService";
import { licenseFillRunning, licensePending, licenseReadFailed } from "./licenseService";
import { siteLinkProvidersOf, siteLinksOf, type SiteLinkOut } from "./siteLinkService";
import { missingSupportingIds, siteFilesRestoreOf } from "./missingFilesService";
import {
  Prisma,
  type Author,
  type Category,
  type Plate,
  type PreviewImage,
  type Print,
  type PrintFile,
} from "@prisma/client";
import { checkpoint } from "../modelFiles/checkpoints";

export type FullPrint = {
  print: Print & { author: Author | null; category: Category | null };
  plates: Plate[];
  files: PrintFile[];
  preparedFile: PrintFile | null;
  previewImages: PreviewImage[];
  /** Its site links, read with its revision: a change to them raises it. */
  siteLinks: SiteLinkOut[];
};

/** `scope` widens which models may be loaded, from the user's own (as services/socialService.ts readablePrintWhere). */
export async function loadFullPrint(
  userId: string,
  printId: string,
  scope: Prisma.PrintWhereInput = { userId },
): Promise<FullPrint> {
  // One snapshot, read-only and short: the row's revision says what the plates, files and pictures read with it are, so
  // the page can tell this answer from an older or newer one.
  return prisma.$transaction(
    async (tx) => {
      const print = await tx.print.findFirst({
        where: { id: printId, AND: [scope] },
        include: { author: true, category: true },
      });
      if (!print) throw new HttpError(404, "Print not found");
      await checkpoint("read:print", { path: printId });
      const plates = await tx.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
      const files = await tx.printFile.findMany({ where: { printId } });
      const previewImages = await tx.previewImage.findMany({ where: { printId }, orderBy: { position: "asc" } });
      const preparedFile = print.preparedFileId
        ? (files.find((file) => file.id === print.preparedFileId) ?? null)
        : null;
      const siteLinks = await siteLinksOf(printId, tx);
      return { print, plates, files, preparedFile, previewImages, siteLinks };
    },
    // Waits for a connection as long as a plain read would, rather than failing an action's answer after its commit.
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 10_000 },
  );
}

export async function printOutById(
  userId: string,
  printId: string,
  scope: Prisma.PrintWhereInput = { userId },
): Promise<PrintOut> {
  // Before its plates are read: see printProfilesOut.
  const filling = profileFillRunning(printId);
  const [full, categoryPaths, suggestionsShown] = await Promise.all([
    loadFullPrint(userId, printId, scope),
    aiCategoryPaths(userId),
    aiSuggestionsShown(),
  ]);
  const out = toPrintOut(
    full.print,
    full.plates,
    full.files,
    full.preparedFile,
    full.print.author,
    full.previewImages,
    full.print.category,
    await aiSuggestionOut(userId, full.print.aiSuggestion, categoryPaths, suggestionsShown),
    await aiDescriptionOut(full.print),
  );
  const profiles = await printProfilesOut(full.print, full.plates, filling);
  const { siteLinks } = full;
  // Also while nothing is shown yet: an uploaded 3MF is a profile only once its file is read, which the page starts.
  const withProfiles =
    Object.keys(profiles.profiles).length || profiles.pending || profiles.filling
      ? {
          plates: out.plates.map((plate) => ({ ...plate, profile: profiles.profiles[plate.id] ?? null })),
          profiles_pending: profiles.pending,
          profiles_filling: profiles.filling,
        }
      : {};
  return {
    ...out,
    ...withProfiles,
    supporting_files: supportingFilesOut(full.files, {
      missing: await missingSupportingIds(full.files),
      restore: siteFilesRestoreOf(full.print.sourceProvider),
    }),
    license_pending: licensePending(full.print),
    license_filling: licenseFillRunning(full.print.id),
    license_failed: !licenseFillRunning(full.print.id) && licenseReadFailed(full.print.id),
    copied_from_remote: await remoteOriginOut(full.print.remoteSource),
    site_links: siteLinks,
    site_link_providers: siteLinks.map((link) => link.provider),
  };
}

function groupByPrintId<T extends { printId: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.printId);
    if (list) list.push(row);
    else map.set(row.printId, [row]);
  }
  return map;
}

/** A few `IN` queries instead of one load per id. Ids not owned by `userId` (or outside `scope`) are omitted. */
export async function printOutsByIds(
  userId: string,
  printIds: string[],
  scope: Prisma.PrintWhereInput = { userId },
): Promise<Map<string, PrintOut>> {
  const out = new Map<string, PrintOut>();
  if (!printIds.length) return out;
  const [prints, plates, files, previewImages, categoryPaths, suggestionsShown, sites] = await Promise.all([
    prisma.print.findMany({
      where: { id: { in: printIds }, AND: [scope] },
      include: { author: true, category: true },
    }),
    prisma.plate.findMany({ where: { printId: { in: printIds } }, orderBy: { position: "asc" } }),
    prisma.printFile.findMany({ where: { printId: { in: printIds } } }),
    prisma.previewImage.findMany({ where: { printId: { in: printIds } }, orderBy: { position: "asc" } }),
    aiCategoryPaths(userId),
    aiSuggestionsShown(),
    siteLinkProvidersOf(printIds),
  ]);
  const platesByPrint = groupByPrintId(plates);
  const filesByPrint = groupByPrintId(files);
  const previewsByPrint = groupByPrintId(previewImages);
  for (const print of prints) {
    const printFiles = filesByPrint.get(print.id) || [];
    const preparedFile = print.preparedFileId ? (printFiles.find((f) => f.id === print.preparedFileId) ?? null) : null;
    out.set(print.id, {
      ...toPrintOut(
        print,
        platesByPrint.get(print.id) || [],
        printFiles,
        preparedFile,
        print.author,
        previewsByPrint.get(print.id) || [],
        // The search palette shows it under each model.
        print.category,
        await aiSuggestionOut(userId, print.aiSuggestion, categoryPaths, suggestionsShown),
      ),
      site_link_providers: sites.get(print.id) ?? [],
    });
  }
  return out;
}
