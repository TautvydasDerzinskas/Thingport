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
import { lookAtPrintFiles, putSweptRowsBackIn, removeMissingPrintFilesIn } from "./printFileService";
import { removePlatePictures } from "./printService";
import type { Plate, PrintFile } from "@prisma/client";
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

  const plates = scriptsOnly ? [] : await replacePlatesIn(lane, print, plateInputs);

  // The old plates' pictures go once the new files are stored, not before, so an attempt that threw halfway takes
  // nothing with it.
  for (const plate of print.plates) await removePlatePictures(plate.id, print.assetsPath);
  // The prepared print keeps its place: its row goes below only when its file went too, and the slot empties with it.
  // Of the other files, only those that are gone go. A supporting file, prepared print or LICENSE.txt still on disk
  // stays -- the owner's own among them, which no source can give back -- and a new plate whose name one of them holds
  // landed beside it rather than over it (printService's freePlatePath reads them too). Best-effort: the plates are in,
  // so the scan won't offer this model again, and the steps after it must still run.
  const swept = await removeMissingPrintFilesIn(lane, printId).catch((error: unknown) => {
    log.error("couldn't sweep a repaired model's missing files", { print: printId, error });
    return [];
  });
  // After the sweep, so a script whose file went comes back, and one still there isn't stored twice.
  try {
    await keepGeneratorScriptsIn(lane, userId, printId, scripts);
    if (scriptsOnly) await standsAgainOrPutBack(printId);
  } catch (error) {
    // A model with no plates stands on its scripts: the rows of what it stood on go back, their files still missing, so
    // the scan offers it again rather than passing over a model that stands on nothing.
    if (scriptsOnly) {
      await putBackStoodOn(lane, printId, swept).catch((putBack: unknown) =>
        log.error("couldn't put back a failed repair's rows", { print: printId, error: putBack }),
      );
    }
    throw error;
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
 *  unless a file it stands on is there now. A row the sweep couldn't look at stays, so its name was skipped: it counts
 *  only once its file is there, and a disk that can't answer counts as nothing stored. */
async function standsAgainOrPutBack(printId: string): Promise<void> {
  const files = await prisma.printFile.findMany({ where: { printId }, select: KEPT_FILE_SELECT });
  const standing = filesStoodOn([], files);
  if (standing.length && !(await modelFilesMissing(standing).catch(() => true))) return;
  throw new HttpError(500, "Couldn't store the script the model stands on", "script_not_kept");
}

/** Puts back the swept rows a model with no plates stood on (its scripts and CAD files), their files still missing. */
function putBackStoodOn(lane: Lane, printId: string, swept: PrintFile[]): Promise<void> {
  const stoodOn = new Set(standAloneFiles({ plates: [], files: swept }).map((file) => file.id));
  return putSweptRowsBackIn(
    lane,
    printId,
    swept.filter((row) => stoodOn.has(row.id)),
  );
}

/** Whether every picture of the gallery is on disk, in the model's folder or the old shared one. One the disk can't
 *  answer for counts as there: a gallery that isn't whole is replaced, the owner's own photos with it, and a photo that
 *  only couldn't be read may well be fine. */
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
