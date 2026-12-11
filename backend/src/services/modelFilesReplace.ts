import { prisma } from "../db";
import { createLogger } from "../logger";
import { fileState } from "../modelFiles/storageFs";
import { HttpError } from "../utils/fileUtils";
import { afterLicenseChangeIn } from "./licenseService";
import { assertLane, type Lane } from "../modelFiles/lane";
import { filesStoodOn, KEPT_FILE_SELECT, modelFilesMissing } from "./missingFilesService";
import { assetTarget, galleryImageFile, legacyAssetPath, type AssetFile, type AssetHome } from "./modelAssets";
import {
  isGeneratorScript,
  keepGeneratorScriptsIn,
  refreshAutoPreparedMetadata,
  replacePlatesIn,
  type NewPlateInput,
} from "./printCreation";
import { lookAtPrintFiles, removeMissingPrintFilesIn } from "./printFileService";
import { removePlatePictures } from "./printService";
import type { Plate } from "@prisma/client";
import { standAloneFiles } from "../modelFiles/standAlone";

const log = createLogger("model-files");

// Swapping a model's files for freshly downloaded ones, for a model whose own are gone (see
// services/missingFilesService.ts). The rows that pointed at the missing files go and the new files take their
// place in one commit, so everything else about the model -- its name, tags, collections, favourite, counts, and the files it still
// has -- is untouched.
//
// Only the files: the pictures are importService's to put back, since it is what fetches them.

export type ReplacedPlates = {
  plates: Plate[];
  /** Whether every picture the model has is still on disk, so the gallery needn't be fetched again. */
  galleryWhole: boolean;
};

/** Whether the model still needs its files: none of its plates' files is there. Looked at in the repair's turn with
 *  every other file of the model, so a move can't carry one away under the look, and a disk that can't answer for any
 *  of them throws here, before the repair has removed anything. */
export async function modelStillBroken(lane: Lane, userId: string, printId: string): Promise<boolean> {
  assertLane(lane, printId);
  const [recorded, kept] = await Promise.all([
    prisma.plate.findMany({ where: { printId, print: { userId } }, select: { storagePath: true, sourcePath: true } }),
    prisma.printFile.findMany({ where: { printId, print: { userId } }, select: KEPT_FILE_SELECT }),
  ]);
  // A model standing on nothing has nothing to take away, so it is always worth the files.
  const standing = filesStoodOn(recorded, kept);
  if (standing.length > 0 && !(await modelFilesMissing(standing))) return false;
  await lookAtPrintFiles(printId);
  return true;
}

/** Replaces every plate of the model with `inputs` in one step, and drops the rows of its other files that are gone
 *  too. Throws when the download holds nothing to print, before anything is removed. The swap is one operation
 *  (`replacePlatesIn`): a failure, or a crash before its commit, leaves the old plates; one after it, the new. Never part of
 *  each, nor a model with no plates, which the scan would pass over and could never offer a repair again. */
export async function replaceModelPlates(
  lane: Lane,
  userId: string,
  printId: string,
  inputs: NewPlateInput[],
): Promise<ReplacedPlates> {
  assertLane(lane, printId);
  const print = await prisma.print.findFirst({
    where: { id: printId, userId },
    include: { plates: { orderBy: { position: "asc" } }, previewImages: { select: { id: true } } },
  });
  if (!print) throw new HttpError(404, "Model not found");
  // A generator script is never a plate (see printCreation.createPrint): it goes beside the model instead.
  const scripts = inputs.filter((input) => isGeneratorScript(input.filename));
  const plateInputs = inputs.filter((input) => !isGeneratorScript(input.filename));
  // A model with no plates stands on its scripts (P0 3): a source that gives them back repairs it.
  const scriptsOnly = !print.plates.length && !plateInputs.length && scripts.length > 0;
  if (!plateInputs.length && !scriptsOnly) throw new HttpError(400, "The source gave nothing to print");

  // Read before the swap: a failure here leaves the old plates, and the model the scan offers to repair again.
  const fromSite = await siteFileRows(printId);
  const plates = scriptsOnly ? [] : await replacePlatesIn(lane, print, plateInputs);

  // The old plates' pictures go once the new files are stored, not before, so an attempt that threw halfway takes
  // nothing with it.
  for (const plate of print.plates) await removePlatePictures(plate.id, print.assetsPath);
  // The prepared print keeps its place: its row goes below only when its file went too, and the slot empties with it.
  // Of the other files, only those that are gone go. A supporting file, prepared print or LICENSE.txt still on disk
  // stays -- the owner's own among them, which no source can give back -- and a new plate whose name one of them holds
  // landed beside it rather than over it (printService's freePlatePath reads them too). Best-effort: the plates are in,
  // so the scan won't offer this model again, and the steps after it must still run.
  //
  // A model with no plates stands on its scripts or CAD files (P0 3), and their rows stay until one it stands on is there
  // again: a script the source gives back is stored into its row, and the rest of them go only after. No failure, the
  // database's included, leaves it standing on nothing, which the scan would pass over.
  //
  // A file its site gave stays through it all, missing, for a restore of the model's site files to fill
  // (siteFilesRestore.ts): the library's own run of those, or the repair of a model with no plates, which gets its CAD
  // files back so.
  const standing = scriptsOnly ? await stoodOn(printId) : new Set<string>();
  const gone = await removeMissingPrintFilesIn(lane, printId, new Set([...standing, ...fromSite])).catch(
    (error: unknown) => {
      log.error("couldn't sweep a repaired model's missing files", { print: printId, error });
      return [];
    },
  );
  // After the sweep, so a script whose file went comes back, and one still there isn't stored twice.
  await keepGeneratorScriptsIn(lane, userId, printId, scripts, { into: gone });
  if (scriptsOnly) {
    await standsAgain(printId);
    // What else it stood on that's still gone goes now, as the sweep took everything else. A failure leaves those rows,
    // and a model that stands on a file that's there.
    await removeMissingPrintFilesIn(lane, printId, fromSite).catch((error: unknown) =>
      log.error("couldn't sweep a repaired model's missing files", { print: printId, error }),
    );
  }
  await refreshAutoPreparedMetadata(printId);
  // LICENSE.txt is written again when it went too.
  await afterLicenseChangeIn(lane, printId);

  // The pictures folder as it is now, in the model's turn, which a move of its folder takes too.
  const now = await prisma.print.findUnique({ where: { id: printId }, select: { assetsPath: true } });
  const whole = await galleryWhole(printId, now?.assetsPath ?? null, print.previewImages);
  return { plates, galleryWhole: whole };
}

/** A model with no plates stands on its scripts, which keepGeneratorScriptsIn stores best-effort: the repair fails
 *  unless a file it stands on is there now, with the rows of what it stood on still in place. A row the sweep couldn't
 *  look at stays, so its name was skipped: it counts only once its file is there, and a disk that can't answer counts as
 *  nothing stored. */
async function standsAgain(printId: string): Promise<void> {
  const files = await prisma.printFile.findMany({ where: { printId }, select: KEPT_FILE_SELECT });
  const standing = filesStoodOn([], files);
  if (standing.length && !(await modelFilesMissing(standing).catch(() => true))) return;
  throw new HttpError(500, "Couldn't store the script the model stands on", "script_not_kept");
}

/** The rows a model with no plates stands on: its scripts, else its CAD files (standAloneFiles). */
/** The model's supporting files a site gave, which a restore can fetch again (PrintFile.importedFrom). */
async function siteFileRows(printId: string): Promise<Set<string>> {
  const rows = await prisma.printFile.findMany({
    where: { printId, role: "SUPPORTING", importedFrom: { not: null } },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

async function stoodOn(printId: string): Promise<Set<string>> {
  const files = await prisma.printFile.findMany({ where: { printId }, select: KEPT_FILE_SELECT });
  return new Set(standAloneFiles({ plates: [], files }).map((file) => file.id));
}

/** Whether every picture of the gallery is on disk, in the model's folder or the old shared one. One the disk can't
 *  answer for counts as there: a gallery that isn't whole is replaced, the owner's own photos with it, and a photo that
 *  only couldn't be read may well be fine. */
/** Whether every picture of the model's gallery is there, looked at in its turn: none means none whole. */
export async function modelGalleryWhole(lane: Lane, printId: string): Promise<boolean> {
  assertLane(lane, printId);
  const print = await prisma.print.findUnique({
    where: { id: printId },
    select: { assetsPath: true, previewImages: { select: { id: true } } },
  });
  return galleryWhole(printId, print?.assetsPath ?? null, print?.previewImages ?? []);
}

async function galleryWhole(printId: string, home: AssetHome, images: { id: string }[]): Promise<boolean> {
  if (!images.length) return false;
  let whole = true;
  for (const image of images) {
    try {
      if (!(await pictureThere(home, galleryImageFile(image.id)))) whole = false;
    } catch (error) {
      log.warn("couldn't look at a repaired model's gallery, so it stays", { print: printId, image: image.id, error });
      return true;
    }
  }
  return whole;
}

async function pictureThere(home: AssetHome, file: AssetFile): Promise<boolean> {
  if (home && (await fileState(assetTarget(home, file), "repair.gallery")).state === "file") return true;
  return (await fileState(legacyAssetPath(file), "repair.gallery")).state === "file";
}
