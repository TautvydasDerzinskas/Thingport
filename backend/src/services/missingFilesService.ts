import path from "node:path";
import type { PrintFile } from "@prisma/client";
import { STORAGE } from "../config";
import { prisma } from "../db";
import { kindOfStored } from "../files/kinds";
import { SITE_FILES_RESTORE } from "../import/siteFilesCoverage";
import { createLogger } from "../logger";
import { PENDING_STORAGE_PATH, withPlace } from "../modelFiles/pending";
import { standAloneFiles } from "../modelFiles/standAlone";
import { fileState } from "../modelFiles/storageFs";
import { mapWithConcurrency } from "../utils/concurrency";
import { isProviderId } from "../providers/index.generated";
import { PROVIDERS } from "../providers/registry";
import { buildImportSourceUrl } from "../sources/sourceUrls";
import { printFileThere } from "./printFileService";
import { getSiteFilesLimit, siteFilesLimitBytes } from "./settingsService";
import type { SupportingState } from "../dto";

// Finding the models whose files are gone. An instance moved without its storage volume, or a deleted folder,
// leaves every row in place with nothing behind it: the library lists models that can't be opened, printed or
// pictured. The repair the owner is then offered is in modelRepairService.ts.
//
// A model counts as broken only when it has files recorded and none of them is there -- where Thingport put it, or
// for a tool's plate, in the tool's folder. One plate of several missing is a lesser problem with its own answer
// (the model still opens), and a model whose pictures alone are gone isn't counted at all: its files still print.
// A supporting file gone from a model that still stands is counted apart, with how it can come back
// (siteFilesRestore.ts).

const log = createLogger("missing-files");

/** Enough at once to keep a network volume busy without opening thousands of handles. */
const STAT_CONCURRENCY = 32;
/** A scan walks every file of the library, so the answer is kept for this long. */
const CACHE_MS = 5 * 60 * 1000;
/** Below this, a lost file is one file rather than an accident worth interrupting over. */
const PROMPT_MIN_BROKEN = 3;
/** And it has to be a fair share of the library, so a handful of tidied-up models never prompts. */
const PROMPT_MIN_SHARE = 0.1;

/** How a broken model can get its files back. */
export type RepairRoute =
  /** Its provider's files download here. */
  | "server"
  /** Only Thingport Grab can fetch them, on the provider's own pages. */
  | "grab"
  /** An upload, or a model a tool brought: there is no source to fetch from. */
  | "none";

export type BrokenModel = {
  id: string;
  name: string;
  provider: string | null;
  /** The id its provider keeps it under, for fetching its files again. */
  externalId: string | null;
  sourceUrl: string | null;
  route: RepairRoute;
};

/** A model that still stands, and those of its supporting files that are gone, by how each can come back. */
export type MissingSupporting = {
  id: string;
  provider: string | null;
  /** From a site that lists its files: a restore of many models asks for them; or from one whose links only Thingport
   *  Grab gets, which that restore parks for Grab's next visit there. */
  restorable: string[];
  /** From a site's zip: restored from the model's page only, as each costs the zip's download again. */
  fromZip: string[];
  /** Added by someone, from a site that can't give them back, or past the admin's limit on a model's site files while
   *  it holds: they can only be removed. */
  lost: string[];
};

export type MissingFilesScan = {
  /** The user's models, counting only those with files recorded. */
  total: number;
  broken: BrokenModel[];
  supporting: MissingSupporting[];
  scannedAt: string;
};

export type MissingFilesSummary = {
  total: number;
  broken: number;
  /** Of the broken ones, by how they'd be repaired. */
  server: number;
  grab: number;
  noSource: number;
  byProvider: { provider: string | null; count: number }[];
  /** A few names, to show what kind of models these are. */
  sample: { id: string; name: string }[];
  scannedAt: string;
  /** Whether this looks like an accident worth asking the owner about, rather than a model or two. */
  prompt: boolean;
  /** The supporting files gone from models that still stand, never a reason to ask on its own. */
  supporting: {
    missing: number;
    restorable: number;
    fromZip: number;
    lost: number;
    /** The models they're in. */
    models: number;
    /** The sites the restorable ones come from. */
    sites: number;
  };
};

type CacheEntry = { scan: MissingFilesScan; at: number };
const cache = new Map<string, CacheEntry>();

type PlateFile = { storagePath: string; sourcePath: string | null };
type KeptFile = { id: string; filename: string; role: string; folder: string | null; storagePath: string };

/** What a model stands on, as the scan and a repair look at it: its plates; with none, the scripts and CAD files of a
 *  model with no plates (P0 3). A model of pictures alone stands on nothing, and is never offered a repair. */
export function filesStoodOn(plates: PlateFile[], files: readonly KeptFile[]): PlateFile[] {
  if (plates.length) return plates;
  const placed = withPlace(files);
  const standing = new Set(standAloneFiles({ plates: [], files: placed }).map((file) => file.id));
  return placed
    .filter((file) => standing.has(file.id))
    .map((file) => ({ storagePath: file.storagePath, sourcePath: null }));
}

export type SiteFilesRestore = "listed" | "zip" | "grab";

/** How a model's site files come back, by where it came from; null for an upload, or a site that keeps none. */
export function siteFilesRestoreOf(provider: string | null): SiteFilesRestore | null {
  return provider && isProviderId(provider) ? (SITE_FILES_RESTORE[provider] ?? null) : null;
}

type SiteFileRow = Pick<PrintFile, "id" | "filename" | "role" | "importedFrom" | "size">;

/**
 * Which of a model's missing site files a restore asks for (siteFilesRestore.ts): the CAD files a design with no mesh or
 * laser plate brought, its `own`, whatever the limit (K3); the rest only while the model keeps less of its site's files
 * than the admin's limit (`fits`), with `left` of it to fill; `count`, how many of them it keeps.
 */
export function siteFilesAskable(
  files: readonly SiteFileRow[],
  plates: readonly { filename: string }[],
  missing: ReadonlySet<string>,
  limitBytes: number,
): { own: Set<string>; fits: boolean; left: number; count: number } {
  const meshPlate = plates.some((plate) => ["mesh", "laser"].includes(kindOfStored(plate.filename)));
  const own = new Set(
    meshPlate ? [] : files.filter((row) => kindOfStored(row.filename) === "cad").map((row) => row.id),
  );
  // What the model keeps of its site's files counts against the limit, as it did when it was imported.
  const kept = files.filter(
    (row) => row.role === "SUPPORTING" && row.importedFrom !== null && !missing.has(row.id) && !own.has(row.id),
  );
  const left = limitBytes - kept.reduce((sum, row) => sum + row.size, 0);
  return { own, fits: limitBytes > 0 && left > 0, left, count: kept.length };
}

type LookedAt = Pick<PrintFile, "id" | "role" | "storagePath">;

/** Which of these supporting files are gone, by id, whichever models they're of. One still being saved isn't, and nor
 *  is one the disk can't answer for: an unreadable volume says nothing of whether a file is there, and marking it gone
 *  would offer to remove an entry that may be fine. Given `strict`, as for a removal, that look throws instead (Fs 1). */
export async function missingSupportingIds(
  rows: readonly LookedAt[],
  { strict = false }: { strict?: boolean } = {},
): Promise<Set<string>> {
  const supporting = rows.filter((row) => row.role === "SUPPORTING" && row.storagePath !== PENDING_STORAGE_PATH);
  const looked = await mapWithConcurrency(supporting, STAT_CONCURRENCY, async (row) => {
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

/** A model's supporting files as its page shows them: which are missing, and which of those its site can give back now,
 *  as a restore asks (siteFilesRestore.ts) and the library's scan counts them: one past the admin's limit can't. */
export async function supportingStateOf(
  files: readonly (SiteFileRow & LookedAt)[],
  plates: readonly { filename: string }[],
  provider: string | null,
): Promise<SupportingState> {
  const missing = await missingSupportingIds(files);
  const restore = siteFilesRestoreOf(provider);
  if (!restore || !missing.size) return { missing, restore, restorable: new Set() };
  const { own, fits } = siteFilesAskable(files, plates, missing, siteFilesLimitBytes(await getSiteFilesLimit()));
  const restorable = files.filter(
    (row) => missing.has(row.id) && row.importedFrom !== null && (fits || own.has(row.id)),
  );
  return { missing, restore, restorable: new Set(restorable.map((row) => row.id)) };
}

/** The columns filesStoodOn reads of a model's other files. */
export const KEPT_FILE_SELECT = { id: true, filename: true, role: true, folder: true, storagePath: true } as const;

/** Whether the plate's file is there: under storage, or a tool's plate's at its sourcePath only. A folder in its place
 *  isn't the file. Absent, rather than unreadable: a flaky or unmounted network volume answers EIO or EACCES for a
 *  file that is very much there, and taking that for "gone" would offer to fetch or delete a whole library that is
 *  fine. Those throw instead, so the scan fails and nothing is offered. */
async function plateFileThere(plate: PlateFile): Promise<boolean> {
  const abs = plate.sourcePath ?? path.join(STORAGE, plate.storagePath);
  return (await fileState(abs, "scan.plate")).state === "file";
}

function routeOf(print: { sourceProvider: string | null; sourceExternalId: string | null }) {
  if (!print.sourceProvider || !print.sourceExternalId || !isProviderId(print.sourceProvider)) return "none" as const;
  return PROVIDERS[print.sourceProvider].grabQueue ? ("grab" as const) : ("server" as const);
}

/** The rule the scan goes by, for one model: it has files recorded to stand on (filesStoodOn) and not one of them is
 *  there. Shared with the
 *  import paths that repair a model when Thingport Grab brings its files (providers/makeronline, providers/owlcad). */
export async function modelFilesMissing(plates: PlateFile[]): Promise<boolean> {
  if (!plates.length) return false;
  for (const plate of plates) if (await plateFileThere(plate)) return false;
  return true;
}

/** Every model of the user's whose files are all missing. Reads the recorded paths rather than walking storage, so
 *  it only ever asks about files a model claims to have. */
export async function scanMissingFiles(userId: string): Promise<MissingFilesScan> {
  const started = Date.now();
  const prints = await prisma.print.findMany({
    // A tool's models are the tool's to bring back (services/toolsService.ts), not a repair's.
    where: { userId, toolId: null },
    select: {
      id: true,
      name: true,
      title: true,
      sourceProvider: true,
      sourceExternalId: true,
      plates: { select: { storagePath: true, sourcePath: true, filename: true } },
      files: { select: { ...KEPT_FILE_SELECT, importedFrom: true, size: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const withFiles = prints
    .map((print) => ({ ...print, standing: filesStoodOn(print.plates, print.files) }))
    .filter((print) => print.standing.length > 0);
  const checked = await mapWithConcurrency(withFiles, STAT_CONCURRENCY, async (print) => ({
    print,
    broken: await modelFilesMissing(print.standing),
  }));

  const broken: BrokenModel[] = [];
  for (const { print, broken: isBroken } of checked) {
    if (!isBroken) continue;
    broken.push({
      id: print.id,
      name: print.title?.trim() || print.name,
      provider: print.sourceProvider,
      externalId: print.sourceExternalId,
      sourceUrl: buildImportSourceUrl(print.sourceProvider, print.sourceExternalId),
      route: routeOf(print),
    });
  }

  // A broken model's supporting files come back with its repair, or go with it.
  const brokenIds = new Set(broken.map((model) => model.id));
  const standing = prints.filter((print) => !brokenIds.has(print.id));
  const missing = await missingSupportingIds(standing.flatMap((print) => print.files));
  const supporting: MissingSupporting[] = [];
  const limit = siteFilesLimitBytes(await getSiteFilesLimit());
  for (const print of standing) {
    const gone = print.files.filter((row) => missing.has(row.id));
    if (!gone.length) continue;
    const restore = siteFilesRestoreOf(print.sourceProvider);
    // As a restore would ask: one past the limit can't come back while it holds.
    const { own, fits } = siteFilesAskable(print.files, print.plates, missing, limit);
    const from = (row: (typeof gone)[number]) =>
      row.importedFrom === null || !(fits || own.has(row.id)) ? null : restore;
    supporting.push({
      id: print.id,
      provider: print.sourceProvider,
      restorable: gone.filter((row) => from(row) === "listed" || from(row) === "grab").map((row) => row.id),
      fromZip: gone.filter((row) => from(row) === "zip").map((row) => row.id),
      lost: gone.filter((row) => from(row) === null).map((row) => row.id),
    });
  }

  const scan: MissingFilesScan = {
    total: withFiles.length,
    broken,
    supporting,
    scannedAt: new Date().toISOString(),
  };
  log.info("scanned", {
    user: userId,
    models: withFiles.length,
    broken: broken.length,
    missingSupporting: missing.size,
    ms: Date.now() - started,
  });
  return scan;
}

/** The last scan, scanning afresh when there is none, it has gone stale, or `refresh` asks for one. */
export async function missingFilesScan(userId: string, { refresh = false } = {}): Promise<MissingFilesScan> {
  const cached = cache.get(userId);
  if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return cached.scan;
  const scan = await scanMissingFiles(userId);
  cache.set(userId, { scan, at: Date.now() });
  return scan;
}

/** After a repair, so the next look reports what it left. */
export function forgetMissingFilesScan(userId: string): void {
  cache.delete(userId);
}

export function summarize(scan: MissingFilesScan): MissingFilesSummary {
  const counts = new Map<string | null, number>();
  for (const model of scan.broken) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  const broken = scan.broken.length;
  return {
    total: scan.total,
    broken,
    server: scan.broken.filter((model) => model.route === "server").length,
    grab: scan.broken.filter((model) => model.route === "grab").length,
    noSource: scan.broken.filter((model) => model.route === "none").length,
    byProvider: [...counts.entries()]
      .map(([provider, count]) => ({ provider, count }))
      .toSorted((a, b) => b.count - a.count || (a.provider ?? "").localeCompare(b.provider ?? "")),
    sample: scan.broken.slice(0, 5).map((model) => ({ id: model.id, name: model.name })),
    scannedAt: scan.scannedAt,
    prompt: broken >= PROMPT_MIN_BROKEN && broken >= scan.total * PROMPT_MIN_SHARE,
    supporting: summarizeSupporting(scan.supporting),
  };
}

function summarizeSupporting(models: readonly MissingSupporting[]): MissingFilesSummary["supporting"] {
  const count = (pick: (model: MissingSupporting) => readonly string[]) =>
    models.reduce((sum, model) => sum + pick(model).length, 0);
  const restorable = count((model) => model.restorable);
  const fromZip = count((model) => model.fromZip);
  const lost = count((model) => model.lost);
  return {
    missing: restorable + fromZip + lost,
    restorable,
    fromZip,
    lost,
    models: models.length,
    sites: new Set(models.filter((model) => model.restorable.length).map((model) => model.provider)).size,
  };
}
