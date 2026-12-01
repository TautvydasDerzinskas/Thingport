import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { setInterval as intervals } from "node:timers/promises";
import { prisma } from "../db";
import { removeModel } from "../modelFiles/removeModel";
import { STORAGE, PARAMETRIC_SOURCE_EXTS } from "../config";
import { withStorageLock } from "../utils/storageLock";
import { assertLane, withModel, type Lane } from "../modelFiles/lane";
import { HttpError, guessMimeFromPath, mimeFromContentType } from "../utils/fileUtils";
import { LEGACY } from "../files/kinds";
import { nameKey, normalizeFileName, preservesFileExtension } from "../files/names";
import { normalizeFolder } from "../utils/fileFolder";
import { normalizeTags } from "../utils/tagNormalization";
import { fileState, fileStateSync, isMissingError, type FileState, type StorageSite } from "../modelFiles/storageFs";
import { inspectPreparedPrint } from "./preparedPrint";
import {
  availableModelName,
  availablePlateFilename,
  freePlateFilename,
  ensureAssetHome,
  ensurePlateThumbnail,
  managedPlatePath,
  pruneEmptyStorageDirs,
  isWaitingAside,
  relocateRenamedPlates,
  removePlatePictures,
  renderPlateStoragePath,
  saveThumbFromFile,
  settleMove,
  settleMoveLocked,
} from "./printService";
import { generateModelPreviewGlb, canRenderModelImage } from "./modelPreviewCache";
import { generateCardRender } from "./previewImageService";
import { deleteAdapted3mfs } from "./adapted3mfCache";
import { storePlateFormat } from "./threeMfFormat";
import { getPreviewMode } from "./settingsService";
import { reuseMarker, sha256OfRegularFile, shareStoredCopy, type ReuseMarker } from "./fileReuse";
import { findStoredCopies } from "./storedContent";
import { Prisma } from "@prisma/client";
import type { CategorySource, Plate, Print } from "@prisma/client";
import { enqueueAiCategorization } from "./aiCategorizationService";
import { enqueueAiDescription } from "./aiDescriptionService";
import { saveFileFromTempIn } from "./printFileService";
import { importingQuietly } from "../utils/quietImport";
import { authorIdByName } from "./authorService";
import { afterLicenseChangeIn, scheduleLicenseFill } from "./licenseService";

const IMAGE_EXTS = LEGACY.photo;

export type NewPlateInput = {
  /** Untrusted; will be sanitized. */
  filename: string;
  /** Stable client ID for a retryable upload; used to deduplicate uncertain requests. */
  clientUploadId?: string;
  mime?: string | null;
  size?: number;
  /** Exactly one of tempFilePath / copyFromPath / sourcePath should be set. */
  tempFilePath?: string; // moved (renamed) into managed storage, source is deleted
  copyFromPath?: string; // copied into managed storage, source left intact
  sourcePath?: string; // no-copy: file stays at this path, storagePath is still rendered/recorded
  sourceInstanceId?: string | null;
  /** What was read of the print profile it is (Plate.profile), carried over by a copy so it isn't read again. */
  profile?: Prisma.JsonValue | null;
  /** The folder its source kept it in (Plate.folder); untrusted, normalized here. */
  folder?: string | null;
};

/** A file that is a script a model can be generated from, rather than geometry to print. */
export function isGeneratorScript(filename: string): boolean {
  return PARAMETRIC_SOURCE_EXTS.has(path.extname(filename).toLowerCase());
}

export type PrintMetaInput = {
  title?: string | null;
  notes?: string | null;
  tags?: string[];
  categoryId?: string | null;
  categorySource?: CategorySource | null;
  creator?: string | null;
  authorId?: string | null;
  /** Backs de-duplication of future imports of the same source model. */
  sourceProvider?: string | null;
  sourceExternalId?: string | null;
  /** What its source had nothing for at the last fill (Print.unfillableGaps), carried over by a copy. */
  unfillableGaps?: string[];
  /** The source has the script this model is generated from, but its creator chose not to share it. */
  generatorScriptWithheld?: boolean;
  /** Another user's model this one is a copy of (services/modelCopyService.ts), and the first original behind it. */
  copiedFromId?: string | null;
  originalId?: string | null;
  /** A copy of a partner instance's model: where it came from (federation/remoteCopy.ts). */
  remoteSource?: Prisma.InputJsonValue | null;
  /** What made it, when Thingport did (Print.createdWith): one of the Tools, by slug, or a Studio design, by id. */
  createdWith?: { kind: "tool" | "studio"; ref: string } | null;
  /** Its licence's columns (services/licenseService.ts): what an import read, or what a copy carries over. Absent on an
   *  import that didn't look, whose licence is then read once it has settled. */
  licenseColumns?: Partial<Pick<Prisma.PrintUncheckedCreateInput, "license" | "licenseAllows" | "licenseReadAt">>;
};

/** Never over another file: a link fails on one that's there, where a rename would replace it. Only the placing is
 *  under the storage lock (the file reuse backfill's swap renames over a path it has just checked, and mustn't land
 *  after a file saved at a path its row just freed); removing the temp file is not. */
async function placeFile(input: NewPlateInput, destAbsPath: string): Promise<string | null> {
  // Nothing is placed for a tool's plate, which reads the tool's file: no folder is made for it either.
  if (input.tempFilePath || input.copyFromPath) await fs.mkdir(path.dirname(destAbsPath), { recursive: true });
  try {
    if (input.tempFilePath) {
      const tempFilePath = input.tempFilePath;
      await withStorageLock(async () => {
        try {
          await fs.link(tempFilePath, destAbsPath);
        } catch (err: any) {
          if (err?.code === "EEXIST") throw err;
          // Another disk, or one without hard links.
          await fs.copyFile(tempFilePath, destAbsPath, fsSync.constants.COPYFILE_EXCL);
        }
      });
      return destAbsPath;
    }
    if (input.copyFromPath) {
      const copyFromPath = input.copyFromPath;
      await withStorageLock(() => fs.copyFile(copyFromPath, destAbsPath, fsSync.constants.COPYFILE_EXCL));
      return destAbsPath;
    }
  } catch (err: any) {
    if (err?.code === "EEXIST") throw new PlatePathTakenError();
    throw err;
  }
  return input.sourcePath ?? null;
}

/** Stores the file, sharing a stored copy of it when the admin setting allows. Returns where it is and, when it was
 *  hashed for that, its SHA-256 -- recorded either way so a later identical file finds it. */
async function placePlateFile(
  input: NewPlateInput,
  destAbsPath: string,
): Promise<{ effectivePath: string | null; contentSha256: string | null; marker: ReuseMarker }> {
  const fromPath = input.tempFilePath ?? input.copyFromPath;
  if (!fromPath) return { effectivePath: await placeFile(input, destAbsPath), contentSha256: null, marker: {} };
  const { contentSha256, shared } = await shareStoredCopy(fromPath, destAbsPath, findStoredCopies);
  if (!shared) return { effectivePath: await placeFile(input, destAbsPath), contentSha256, marker: {} };
  return { effectivePath: destAbsPath, contentSha256, marker: await reuseMarker(destAbsPath, true, contentSha256) };
}

async function resolveSize(input: NewPlateInput, effectivePath: string | null): Promise<number> {
  if (typeof input.size === "number") return input.size;
  if (!effectivePath) return 0;
  try {
    const stat = await fs.stat(effectivePath);
    return stat.size;
  } catch {
    return 0;
  }
}

async function thumbnailAndSniff(
  lane: Lane,
  plateId: string,
  filename: string,
  mime: string,
  effectivePath: string | null,
) {
  if (!effectivePath || !fsSync.existsSync(effectivePath)) return;
  const ext = path.extname(filename).toLowerCase();
  if (mime.toLowerCase().startsWith("image/") && IMAGE_EXTS.has(ext)) {
    await saveThumbFromFile(plateId, effectivePath, lane);
  } else if (ext === ".3mf") {
    await storePlateFormat(plateId, filename, effectivePath, lane);
    await ensurePlateThumbnail(plateId, effectivePath, lane);
    // "on-demand" builds the preview on first view, "disabled" never. After the turn: it can be slow.
    if ((await getPreviewMode()) === "automatic") {
      lane.afterCommit("preview", () => generateModelPreviewGlb(plateId, effectivePath));
    }
  }
  // Queued behind the GLB, which the model page needs first.
  if (canRenderModelImage(filename) && (await getPreviewMode()) === "automatic") {
    lane.afterCommit("card render", () => generateCardRender(plateId, effectivePath, filename));
  }
}

/** The plate's file, or null when no file is there. A plate with a sourcePath (a tool's) is read there only: the file
 *  is the tool's, and its path under storage is only reserved. An error other than a missing file throws (Fs 1), so a
 *  caller never takes a disk that failed to answer for a file that's gone. */
export function resolvePlateFilePath(
  plate: Pick<Plate, "storagePath" | "sourcePath">,
  site: StorageSite = "plate.file",
): string | null {
  const abs = plate.sourcePath ?? managedPlatePath(plate);
  return fileStateSync(abs, site).state === "file" ? abs : null;
}

export async function refreshAutoPreparedMetadata(printId: string): Promise<void> {
  const plate0 = await prisma.plate.findFirst({ where: { printId }, orderBy: { position: "asc" } });
  let metadata: Prisma.InputJsonValue | null = null;
  if (plate0) {
    let filePath: string | null;
    try {
      filePath = resolvePlateFilePath(plate0);
    } catch (err) {
      // An error says nothing of what the file holds, so the reading stays. The caller's change is saved already.
      console.warn(`Couldn't look at plate ${plate0.id}'s file; the model's print facts stay as they were:`, err);
      return;
    }
    if (filePath) {
      const sniffed = await inspectPreparedPrint(filePath, plate0.filename);
      if (sniffed) metadata = sniffed as unknown as Prisma.InputJsonValue;
    }
  }
  await prisma.print.update({
    where: { id: printId },
    data: { preparedMetadata: metadata === null ? Prisma.JsonNull : metadata },
  });
}

type CreatedPlate = { record: Plate; effectivePath: string | null };
type PlateUploadClaim = { printId: string; clientUploadId: string; claimToken: string };

/** Serialises every change to a model's plate list (names, positions, additions and removals), so none of them reads
 *  another's half: a temporary position, or a name about to be taken. */
function lockPlateList(tx: Prisma.TransactionClient, printId: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('plate-names'), hashtext(${printId}))`;
}

/** Whether a committed plate of the model names this storage path, read under lockPlateList so a transaction whose
 *  commit was in doubt has ended. True when the read fails: the file is kept rather than taken from a plate. */
async function plateMayName(printId: string, storagePath: string): Promise<boolean> {
  try {
    return await prisma.$transaction(async (tx) => {
      await lockPlateList(tx, printId);
      return (await tx.plate.count({ where: { printId, storagePath } })) > 0;
    });
  } catch {
    return true;
  }
}

/** Removes a file a plate's creation placed when its transaction failed. One that reached its commit may have committed
 *  all the same, and its plate been moved on since, with another file put at the path: so under the storage lock, which
 *  every move holds, the file goes only once a locked read finds no plate naming the path and it's still the one
 *  `placed` describes. */
async function takeBackPlacedPlate(
  printId: string,
  storagePath: string,
  file: string,
  placed: FileState | undefined | "rolled back",
): Promise<void> {
  await withStorageLock(async () => {
    if (placed !== "rolled back") {
      if (placed?.state !== "file" || (await plateMayName(printId, storagePath))) return;
      const there = await fileState(file, "plate.placed");
      if (there.state !== "file" || there.size !== placed.size || there.mtimeNs !== placed.mtimeNs) return;
    }
    await fs.rm(file, { force: true });
  }).catch((error) => console.warn(`Couldn't take back the file a failed plate save placed at ${file}:`, error));
}

/** The name or position a plate was prepared with stopped being the model's next while its file was placed. */
class PlateListChangedError extends Error {}

/** Another save placed a file at the path this one chose, after both found it free. That file stays. */
class PlatePathTakenError extends HttpError {
  constructor() {
    super(409, "Another file was just saved at the same path; try again");
  }
}

/** Through negative positions first, so no step collides with another plate's on (printId, position). The caller holds
 *  lockPlateList. */
async function renumberPlates(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  await Promise.all(ids.map((id, idx) => tx.plate.update({ where: { id }, data: { position: -(idx + 1) } })));
  await Promise.all(ids.map((id, idx) => tx.plate.update({ where: { id }, data: { position: idx } })));
}

async function createPlateAtPosition(
  lane: Lane,
  print: Pick<Print, "id" | "name" | "creator" | "tags" | "categoryId" | "userId" | "authorId" | "sourceProvider">,
  input: NewPlateInput,
  position: number,
  claim?: PlateUploadClaim,
): Promise<CreatedPlate> {
  assertLane(lane, print.id);
  const sanitized = normalizeFileName(input.filename);
  const folder = normalizeFolder(input.folder);
  const desiredFilename = await availablePlateFilename(print.id, sanitized, undefined, folder);
  const storagePath = await renderPlateStoragePath(print, desiredFilename, position, folder);
  const destAbsPath = path.join(STORAGE, storagePath);
  const { effectivePath, contentSha256, marker } = await placePlateFile(input, destAbsPath);
  const size = await resolveSize(input, effectivePath);
  const mime = input.mime || guessMimeFromPath(desiredFilename) || "application/octet-stream";

  let record: Plate;
  // What this attempt placed, by size and modified time, and whether its transaction reached its commit, whose outcome
  // a failure then leaves unread.
  const own = effectivePath && !input.sourcePath ? effectivePath : null;
  let placedAs: FileState | undefined;
  let reachedCommit = false;
  try {
    if (own) placedAs = await fileState(own, "plate.placed");
    const data: Prisma.PlateUncheckedCreateInput = {
      printId: print.id,
      position,
      filename: desiredFilename,
      folder,
      mime,
      size,
      storagePath,
      sourcePath: input.sourcePath ?? null,
      sourceInstanceId: input.sourceInstanceId ?? null,
      profile: input.profile == null ? undefined : (input.profile as Prisma.InputJsonValue),
      contentSha256,
      ...marker,
    };
    record = await lane.tx(async (tx) => {
      await lockPlateList(tx, print.id);
      // The storage path was prepared outside the lock from this name and position: both must still be the model's
      // next before they're published.
      const last = await tx.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
      if (
        (last._max.position ?? -1) + 1 !== position ||
        (await availablePlateFilename(print.id, sanitized, undefined, folder, tx)) !== desiredFilename
      ) {
        throw new PlateListChangedError();
      }
      const plate = await tx.plate.create({ data });
      if (claim) await completePlateUpload(tx, claim, plate.id);
      reachedCommit = true;
      return plate;
    });
  } catch (err) {
    // e.g. a concurrent import of the same profile won; don't orphan the placed file.
    if (own) await takeBackPlacedPlate(print.id, storagePath, own, reachedCommit ? placedAs : "rolled back");
    throw err;
  }

  // Keep the submitted file until the row commits, so an append collision can be retried under the same claim.
  if (input.tempFilePath) await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
  // Best-effort once the row is in: a picture or format that can't be made is no reason to fail the save, which would
  // leave the plate in the model behind a failed request (and a retry would add it twice).
  await thumbnailAndSniff(lane, record.id, desiredFilename, mime, effectivePath).catch((error: unknown) =>
    console.warn(`Couldn't make plate ${record.id}'s thumbnail or read its format; the plate is saved:`, error),
  );
  // A print profile's facts are read once its import has settled. Loaded when used: the service reaches this file.
  if (record.sourceInstanceId) {
    lane.afterCommit("profile fill", async () => {
      const { scheduleProfileFill } = await import("./printProfileService");
      scheduleProfileFill(print.id);
    });
  }
  return { record, effectivePath };
}

/**
 * Generator scripts kept beside a model as supporting files, which is the only way one ever reaches a model: it
 * describes a shape but holds none, so it is never a plate.
 *
 * Best-effort -- a script that won't store leaves the model itself there, since its plates are what the user asked
 * for. Line endings are put right by saveFileFromTemp, wherever a script comes from.
 */
export async function keepGeneratorScripts(userId: string, printId: string, inputs: NewPlateInput[]): Promise<void> {
  if (!inputs.length) return;
  await withModel(printId, "keep-scripts", (lane) => keepGeneratorScriptsIn(lane, userId, printId, inputs));
}

/** keepGeneratorScripts, in a turn of the model's lane. */
export async function keepGeneratorScriptsIn(
  lane: Lane,
  userId: string,
  printId: string,
  inputs: NewPlateInput[],
): Promise<void> {
  assertLane(lane, printId);
  if (!inputs.length) return;
  // A model's own script comes down again with every profile imported after the first (see importService's
  // addProfiles), and storing it each time would leave the model holding "model.scad", "model (1).scad" and on.
  const keyOf = (filename: string, folder: string | null | undefined) =>
    nameKey(normalizeFolder(folder), normalizeFileName(filename));
  const stored = new Set(
    (await prisma.printFile.findMany({ where: { printId }, select: { filename: true, folder: true } })).map((file) =>
      keyOf(file.filename, file.folder),
    ),
  );
  for (const input of inputs) {
    if (!input.tempFilePath) {
      // Nothing reaches here today -- every caller that passes a script passes a temp file, and the ones that
      // build inputs another way can't carry a script at all -- so a skip means a new caller needs handling.
      console.warn(`Couldn't keep the generator script ${input.filename}: it came with no temporary file.`);
      continue;
    }
    // Compared as it will be stored, since that is the name a second copy would collide with.
    const key = keyOf(input.filename, input.folder);
    if (stored.has(key)) continue;
    try {
      // Plain text, which no mime table knows .scad for, so it is given rather than guessed.
      await saveFileFromTempIn(lane, userId, printId, input.tempFilePath, input.filename, "text/plain", {
        folder: input.folder,
      });
      stored.add(key);
    } catch (err) {
      console.warn(`Couldn't keep the generator script ${input.filename}:`, err);
    }
  }
}

/** `describe: false` leaves the AI description check to the caller: an import's description is rewritten after this,
 *  when its images are stored locally, and a check started before then would come back to a changed description.
 *  `classify: false` keeps it out of AI categorization too, as for a tool's own models, which no one may change. */
export async function createPrint(
  userId: string,
  meta: PrintMetaInput,
  nameHint: string,
  plateInputs: NewPlateInput[],
  { describe = true, classify = true } = {},
): Promise<{ print: Print; plates: Plate[] }> {
  // A generator script holds no geometry until something runs it, so it is never a plate: it comes along as a
  // SUPPORTING file instead. Split here rather than in each caller, so a script reaches a model the same way
  // whether it was imported, uploaded beside it, or unpacked from a provider's zip.
  const sourceInputs = plateInputs.filter((input) => isGeneratorScript(input.filename));
  const plateInputs2 = plateInputs.filter((input) => !isGeneratorScript(input.filename));
  if (!plateInputs2.length) {
    // A script on its own is answerable, not a bug: it describes a model but holds none, so there is nothing to
    // show, print or render until something runs it. Attach it to a model instead.
    if (sourceInputs.length)
      throw new HttpError(400, "A generator script needs a model to go with: it holds no shape of its own");
    throw new Error("createPrint requires at least one plate");
  }
  // categoryId may come straight from a request body, so verify ownership here.
  if (meta.categoryId) {
    const category = await prisma.category.findFirst({ where: { id: meta.categoryId, userId } });
    if (!category) throw new HttpError(400, "Category not found");
  }
  const baseName = (meta.title || "").trim() || nameHint;
  const finalName = await availableModelName(userId, baseName, meta.categoryId ?? null);
  // An import that couldn't fetch the author still has their name: the author another import saved, if only one goes
  // by it. Never fails the import.
  const creator = meta.creator?.trim() || null;
  const authorId =
    meta.authorId ??
    (creator && meta.sourceProvider ? await authorIdByName(meta.sourceProvider, creator).catch(() => null) : null);

  const print = await prisma.print.create({
    data: {
      userId,
      name: finalName,
      nameNormalized: finalName.trim().toLowerCase(),
      title: meta.title ?? null,
      notes: meta.notes ?? null,
      creator,
      tags: normalizeTags(meta.tags || []),
      categoryId: meta.categoryId ?? null,
      categorySource: meta.categoryId ? (meta.categorySource ?? "MANUAL") : null,
      authorId,
      sourceProvider: meta.sourceProvider ?? null,
      sourceExternalId: meta.sourceExternalId ?? null,
      unfillableGaps: meta.unfillableGaps ?? [],
      generatorScriptWithheld: meta.generatorScriptWithheld ?? false,
      copiedFromId: meta.copiedFromId ?? null,
      originalId: meta.originalId ?? null,
      remoteSource: meta.remoteSource ?? undefined,
      ...meta.licenseColumns,
    },
  });
  // Its lane from here: nothing else knows it yet, and what follows is written in one turn of it.
  try {
    return await withModel(print.id, "create", (lane) =>
      fillNewModel(lane, userId, print, meta, plateInputs2, sourceInputs, { describe, classify }),
    );
  } catch (err) {
    // After the turn: the model's delete takes its own.
    await discardPrint(print.id);
    throw err;
  }
}

/** createPrint's plates, files and facts, in the new model's turn. */
async function fillNewModel(
  lane: Lane,
  userId: string,
  print: Print,
  meta: PrintMetaInput,
  plateInputs: NewPlateInput[],
  sourceInputs: NewPlateInput[],
  { describe, classify }: { describe: boolean; classify: boolean },
): Promise<{ print: Print; plates: Plate[] }> {
  assertLane(lane, print.id);
  // Chosen now, though nothing is in it yet, so a null assetsPath only ever means a model from before (see
  // storageMoveService). Failing here isn't fatal: the first picture tries again.
  await ensureAssetHome(print.id, lane).catch((err) =>
    console.error("Couldn't choose a pictures folder", print.id, err),
  );

  const plates: Plate[] = [];
  let firstEffectivePath: string | null = null;
  let firstFilename = "";
  for (let i = 0; i < plateInputs.length; i++) {
    const { record, effectivePath } = await createPlateAtPosition(lane, print, plateInputs[i], i);
    plates.push(record);
    if (i === 0) {
      firstEffectivePath = effectivePath;
      firstFilename = record.filename;
    }
  }

  if (firstEffectivePath) {
    const sniffed = await inspectPreparedPrint(firstEffectivePath, firstFilename);
    if (sniffed) {
      await prisma.print.update({
        where: { id: print.id },
        data: { preparedMetadata: sniffed as unknown as Prisma.InputJsonValue },
      });
    }
  }

  await keepGeneratorScriptsIn(lane, userId, print.id, sourceInputs);
  // Once the files are in place, so LICENSE.txt lands in the folder they chose.
  if (meta.licenseColumns?.licenseReadAt) await afterLicenseChangeIn(lane, print.id);
  else if (print.sourceProvider) lane.afterCommit("licence fill", () => scheduleLicenseFill(print.id));
  // What made it goes on last, once nothing above can discard it: achievements count models by it, and a badge
  // given for one that never finished would stay.
  const made = meta.createdWith
    ? await prisma.print.update({
        where: { id: print.id },
        data: { createdWith: meta.createdWith.kind, createdWithRef: meta.createdWith.ref },
      })
    : print;

  // Background classification is intentionally detached: importing a model must not wait for,
  // or fail because of, a third-party AI provider.
  const quiet = importingQuietly();
  if (!print.categoryId && classify && !quiet) {
    lane.afterCommit("AI categorization", () => enqueueAiCategorization(userId, print.id));
  }
  if (describe && !quiet) lane.afterCommit("AI description", () => enqueueAiDescription(userId, print.id));
  return { print: made, plates };
}

/** Undoes a half-created print, so a failure doesn't leave a model with only some of its files. */
export async function discardPrint(printId: string): Promise<void> {
  try {
    await discardPrintOrThrow(printId);
  } catch (err) {
    console.error("Failed to discard half-created print", printId, err);
  }
}

/** The same, failing when the print couldn't be removed, for a caller that must know it's gone. One that isn't there
 *  is gone already. */
export async function discardPrintOrThrow(printId: string): Promise<void> {
  const went = await removeModel(printId);
  if (!went) return;
  // An author or tag only this model brought, as an import's can be, goes with it. Loaded here: the tag services lead
  // back to the provider registry, which loads this module.
  const { pruneWhatModelsLeft } = await import("./printEditService");
  await pruneWhatModelsLeft(went.userId, [went]);
}

export async function addPlatesToPrint(
  userId: string,
  printId: string,
  plateInputs: NewPlateInput[],
): Promise<Plate[]> {
  // Whose it is is checked before the lane (Lane 5).
  const print = await prisma.print.findFirst({ where: { id: printId, userId } });
  if (!print) throw new Error("Print not found");
  return withModel(print.id, "add-plates", (lane) => addPlatesIn(lane, print, plateInputs));
}

/** addPlatesToPrint, in a turn of the model's lane: each plate after the model's last, in order. */
export async function addPlatesIn(lane: Lane, print: Print, plateInputs: NewPlateInput[]): Promise<Plate[]> {
  assertLane(lane, print.id);
  const created: Plate[] = [];
  for (const input of plateInputs) {
    created.push(
      input.clientUploadId
        ? await createPlateIdempotently(lane, print, input, input.clientUploadId)
        : await appendPlate(lane, print, input),
    );
  }
  return created;
}

const MAX_PLATE_APPEND_ATTEMPTS = 5;

type PlateOwner = Parameters<typeof createPlateAtPosition>[1];

async function appendPlate(
  lane: Lane,
  print: PlateOwner,
  input: NewPlateInput,
  claim?: PlateUploadClaim,
): Promise<Plate> {
  for (let attempt = 0; attempt < MAX_PLATE_APPEND_ATTEMPTS; attempt++) {
    // A replay may have waited for a request that appended other files as well as the one it was waiting for.
    const maxPosition = await prisma.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
    const position = (maxPosition._max.position ?? -1) + 1;
    try {
      return (await createPlateAtPosition(lane, print, input, position, claim)).record;
    } catch (error) {
      // Each attempt chooses its name, position and path again.
      if (error instanceof PlateListChangedError || error instanceof PlatePathTakenError) continue;
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      const target = error.meta?.target;
      if (!Array.isArray(target) || !target.includes("printId") || !target.includes("position")) throw error;
    }
  }
  throw new HttpError(409, "The plate name or position changed during upload; try again");
}

const UPLOAD_LEASE_SECONDS = 30;
const UPLOAD_HEARTBEAT_MS = 5_000;

function uploadMarker(clientUploadId: string): string {
  return `thingport-upload-${clientUploadId}-`;
}

/** A plate an older server stored under this upload's marker with these bytes. The caller holds the model's turn, so a
 *  rename moving these files can't make one look missing. */
async function findPlateForUpload(
  printId: string,
  clientUploadId: string,
  contentSha256: string,
): Promise<Plate | undefined> {
  const named = await prisma.plate.findMany({
    where: { printId, filename: { startsWith: uploadMarker(clientUploadId) } },
  });
  // A plate another upload's receipt names is that upload's, whatever it's called now; one an older server saved has
  // no receipt, and is found by its marker and bytes.
  const owned = new Set(
    (
      await prisma.plateUploadAttempt.findMany({
        where: {
          printId,
          status: "complete",
          plateId: { in: named.map((plate) => plate.id) },
          clientUploadId: { not: clientUploadId },
        },
        select: { plateId: true },
      })
    ).map((attempt) => attempt.plateId),
  );
  const candidates = named.filter((plate) => !owned.has(plate.id));
  const matches: Plate[] = [];
  for (const candidate of candidates) {
    const stored = resolvePlateFilePath(candidate);
    if (!stored) continue;
    try {
      if ((await sha256OfRegularFile(stored)) === contentSha256) matches.push(candidate);
    } catch (error) {
      if (!isMissingError(error)) throw error;
    }
  }
  if (matches.length > 1) throw new HttpError(409, "Multiple plates match this upload attempt");
  return matches[0];
}

function plateUploadOutcomeRecordingError(uploadError: unknown, attemptError: unknown): AggregateError {
  return new AggregateError([uploadError, attemptError], "Failed to record the plate upload outcome", {
    cause: uploadError,
  });
}

async function claimPlateUpload(
  { printId, clientUploadId, claimToken }: PlateUploadClaim,
  contentSha256: string,
): Promise<boolean> {
  // The first claim records the bytes; a later one only takes over an attempt for the same bytes. Its lease runs from
  // when it got the row, not from when the statement began: a wait for another's lock on the row isn't the lease's.
  const count = await prisma.$executeRaw`
    INSERT INTO "PlateUploadAttempt"
      ("id", "printId", "clientUploadId", "status", "contentSha256", "claimToken", "leaseExpiresAt")
    VALUES (${claimToken}, ${printId}, ${clientUploadId}, 'pending', ${contentSha256}, ${claimToken},
            (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + make_interval(secs => ${UPLOAD_LEASE_SECONDS}::int))
    ON CONFLICT ("printId", "clientUploadId") DO UPDATE
      SET "status" = 'pending', "plateId" = NULL, "claimToken" = EXCLUDED."claimToken",
          "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + make_interval(secs => ${UPLOAD_LEASE_SECONDS}::int)
      WHERE "PlateUploadAttempt"."contentSha256" = EXCLUDED."contentSha256"
        AND ("PlateUploadAttempt"."status" = 'failed'
             OR ("PlateUploadAttempt"."status" = 'pending'
                 AND ("PlateUploadAttempt"."leaseExpiresAt" IS NULL
                      OR "PlateUploadAttempt"."leaseExpiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))))
  `;
  return count === 1;
}

async function renewPlateUploadClaim(claim: PlateUploadClaim, signal: AbortSignal): Promise<void> {
  try {
    for await (const _ of intervals(UPLOAD_HEARTBEAT_MS, undefined, { signal, ref: false })) {
      try {
        const count = await prisma.$executeRaw`
          UPDATE "PlateUploadAttempt"
          SET "leaseExpiresAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + make_interval(secs => ${UPLOAD_LEASE_SECONDS}::int)
          WHERE "printId" = ${claim.printId} AND "clientUploadId" = ${claim.clientUploadId}
            AND "claimToken" = ${claim.claimToken} AND "status" = 'pending'
            AND "leaseExpiresAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        `;
        if (count === 0) return;
      } catch (error) {
        console.warn("Couldn't renew the plate upload claim:", error);
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

async function completePlateUpload(db: Prisma.TransactionClient, claim: PlateUploadClaim, plateId: string) {
  const completed = await db.plateUploadAttempt.updateMany({
    where: { ...claim, status: "pending" },
    data: { status: "complete", plateId, claimToken: null, leaseExpiresAt: null },
  });
  // A worker whose lease was reclaimed must roll back its plate insert.
  if (completed.count !== 1) throw new HttpError(409, "The plate upload claim was lost; try again");
}

async function createClaimedPlateUpload(
  lane: Lane,
  print: PlateOwner,
  input: NewPlateInput,
  claim: PlateUploadClaim,
  contentSha256: string,
): Promise<Plate> {
  const controller = new AbortController();
  const heartbeat = renewPlateUploadClaim(claim, controller.signal);
  try {
    // Older servers could store the plate before recording that the attempt completed. Found and recorded in the
    // model's turn, so a removal can't take the plate between the two.
    const existing = await findPlateForUpload(print.id, claim.clientUploadId, contentSha256);
    if (existing) {
      await completePlateUpload(prisma, claim, existing.id);
      return existing;
    }
    return await appendPlate(lane, print, input, claim);
  } catch (error) {
    try {
      await prisma.plateUploadAttempt.updateMany({
        where: { ...claim, status: "pending" },
        data: { status: "failed", plateId: null, claimToken: null, leaseExpiresAt: null },
      });
    } catch (attemptError) {
      throw plateUploadOutcomeRecordingError(error, attemptError);
    }
    throw error;
  } finally {
    controller.abort();
    await heartbeat;
  }
}

async function createPlateIdempotently(
  lane: Lane,
  print: PlateOwner,
  input: NewPlateInput,
  clientUploadId: string,
): Promise<Plate> {
  const submitted = input.tempFilePath ?? input.copyFromPath ?? input.sourcePath;
  if (!submitted) throw new HttpError(400, "An upload ID needs the uploaded file");
  // Read from what was sent, never from the stored plate, which may have been edited since or be moving.
  const contentSha256 = await sha256OfRegularFile(submitted);
  const where = { printId_clientUploadId: { printId: print.id, clientUploadId } };
  const claim = { ...where.printId_clientUploadId, claimToken: randomUUID() };

  const attempt = await prisma.plateUploadAttempt.findUnique({ where });
  // An upload ID names one file: other bytes under it are another file, which a replay would report as saved.
  if (attempt && attempt.contentSha256 !== contentSha256) {
    throw new HttpError(409, "This upload ID was already used for a different file");
  }
  if (attempt?.status === "complete") {
    const completedPlate = attempt.plateId
      ? await prisma.plate.findFirst({ where: { id: attempt.plateId, printId: print.id } })
      : null;
    if (!completedPlate) throw new HttpError(409, "The original plate upload is no longer available");
    return completedPlate;
  }

  if (attempt && attempt.status !== "pending" && attempt.status !== "failed") {
    throw new HttpError(409, "The plate upload attempt has an invalid status");
  }

  if (await claimPlateUpload(claim, contentSha256)) {
    return createClaimedPlateUpload(lane, print, input, claim, contentSha256);
  }
  // Not waited for in the turn: no other upload of this model can finish while it's held, so a live claim is one a
  // stopped process left, and the client retries once its lease has run out.
  throw new HttpError(409, "The matching plate upload is still processing");
}

/** Removes one of the model's plates and its file. The only plate can't go: the model is deleted instead. */
export async function removePlate(print: Pick<Print, "id" | "assetsPath">, plateId: string): Promise<void> {
  // A rename moves its files after its names commit, in its turn: so the file this row names is the one removed.
  await withModel(print.id, "remove-plate", (lane) => removePlateIn(lane, print, plateId));
}

/** removePlate, in a turn of the model's lane. */
export async function removePlateIn(
  lane: Lane,
  print: Pick<Print, "id" | "assetsPath">,
  plateId: string,
): Promise<void> {
  assertLane(lane, print.id);
  // Only this model's plate: another's unsettled move is that model's to settle.
  if (!(await prisma.plate.count({ where: { id: plateId, printId: print.id } }))) {
    throw new HttpError(404, "Plate not found");
  }
  // Under the storage lock from the settling to the file's removal: a move of the model's files under way finishes
  // first, and one queued behind holding the row read before finds the file gone, rather than move it away from the
  // removal and back once its own save fails.
  const target = await withStorageLock(async () => {
    // Its file may be where an earlier move left it, unrecorded: put right first, or the row stays to try again.
    await settleMoveLocked(`plate:${plateId}`);
    // The removal and the renumbering commit together, so a failure leaves the plates as they were.
    const found = await lane.tx(async (tx) => {
      await lockPlateList(tx, print.id);
      const plates = await tx.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
      const row = plates.find((p) => p.id === plateId);
      if (!row) throw new HttpError(404, "Plate not found");
      if (plates.length <= 1) {
        throw new HttpError(409, "Cannot remove the only plate of a print; delete the print instead.");
      }
      await tx.plate.delete({ where: { id: row.id } });
      await renumberPlates(
        tx,
        plates.filter((p) => p.id !== row.id).map((p) => p.id),
      );
      return row;
    });
    await deletePlateFiles(found);
    return found;
  }, print.id);
  await removePlatePictures(target.id, print.assetsPath);
  if (target.position === 0) await refreshAutoPreparedMetadata(print.id);
}

/** Puts the model's plates in this order; `plateIds` must be exactly its plates. */
export async function reorderPlates(printId: string, plateIds: string[]): Promise<void> {
  // In the model's turn: a rename's file paths are rendered from the positions it read, and the prepared print's facts
  // are read in the same turn, so a rename can't move the new first file while they're read.
  // Read after every reorder, not only one that changed the first plate: an earlier one's may have failed after its
  // order committed, and a retry or a later order can keep that first plate.
  await withModel(printId, "reorder-plates", async (lane) => {
    await reorderPlatesIn(lane, printId, plateIds);
    await refreshAutoPreparedMetadata(printId);
  });
}

async function reorderPlatesIn(lane: Lane, printId: string, plateIds: string[]): Promise<void> {
  assertLane(lane, printId);
  await lane.tx(async (tx) => {
    await lockPlateList(tx, printId);
    const plates = await tx.plate.findMany({ where: { printId }, orderBy: { position: "asc" }, select: { id: true } });
    if (new Set(plateIds).size !== plateIds.length) throw new HttpError(400, "plate_ids lists a plate twice");
    const known = new Set(plates.map((plate) => plate.id));
    // Coded, so the app can tell another editor's added or removed plate from a list it got wrong.
    if (plateIds.length !== plates.length || plateIds.some((id) => !known.has(id))) {
      throw new HttpError(400, "plate_ids must contain exactly the print's current plate ids", "plate_set_changed");
    }
    await renumberPlates(tx, plateIds);
  });
}

type PlateRename = { plate_id: string; filename: string };

async function applyPlateRenames(print: Print, edits: PlateRename[]): Promise<Plate[]> {
  // One turn from the names' commit through their files' moves: nothing reads or moves those files meanwhile.
  return withModel(print.id, "rename-plates", async (lane) => {
    // A file an earlier move left unrecorded is put right before the look below reads its row: one that can't be
    // leaves every name as it was. Only the plates this rename may move: the renamed ones and those waiting aside.
    const edited = new Set(edits.map((edit) => edit.plate_id));
    const settling = await prisma.plate.findMany({
      where: { printId: print.id },
      select: { id: true, storagePath: true },
    });
    for (const plate of settling) {
      if (edited.has(plate.id) || isWaitingAside(plate, print.id)) await settleMove(`plate:${plate.id}`);
    }
    const renamed = await lane.tx(async (tx) => {
      await lockPlateList(tx, print.id);
      const plates = await tx.plate.findMany({ where: { printId: print.id } });
      const byId = new Map(plates.map((plate) => [plate.id, plate]));
      const planned = edits.map(({ plate_id, filename }) => {
        const plate = byId.get(plate_id);
        if (!plate) throw new HttpError(404, "Plate not found", "plate_not_found");
        if (!preservesFileExtension(plate.filename, filename)) {
          throw new HttpError(400, "Keep the file's original extension");
        }
        return { plate, target: normalizeFileName(filename) };
      });
      // Every file the new names will move is looked at first, so a disk that can't answer stops this with no name
      // recorded. A move that fails after the commit keeps its source readable, and the same rename again retries it.
      for (const { plate } of planned) {
        if (!plate.sourcePath) await fileState(managedPlatePath(plate), "rename.look");
      }
      // So is each plate a swap left waiting aside, which the moves after the commit may put in place.
      const renaming = new Set(planned.map(({ plate }) => plate.id));
      for (const plate of plates) {
        if (!renaming.has(plate.id) && isWaitingAside(plate, print.id)) {
          await fileState(managedPlatePath(plate), "rename.look");
        }
      }

      const movingNames = new Set(
        planned
          .filter(({ plate, target }) => target.toLowerCase() !== plate.filename.toLowerCase())
          .map(({ plate }) => plate.id),
      );
      const takenByFolder = new Map<string | null, Set<string>>();
      for (const plate of plates) {
        if (movingNames.has(plate.id)) continue;
        const taken = takenByFolder.get(plate.folder) ?? new Set<string>();
        taken.add(plate.filename.toLowerCase());
        takenByFolder.set(plate.folder, taken);
      }
      const updated: Plate[] = [];
      for (const { plate, target } of planned) {
        const taken = takenByFolder.get(plate.folder) ?? new Set<string>();
        const filename = movingNames.has(plate.id) ? freePlateFilename(target, taken) : target;
        taken.add(filename.toLowerCase());
        takenByFolder.set(plate.folder, taken);
        updated.push(
          filename === plate.filename ? plate : await tx.plate.update({ where: { id: plate.id }, data: { filename } }),
        );
      }
      return updated;
    });

    // Commit logical names together. Each storage move can be retried, and a failed move keeps its source readable.
    // A repeated request still runs relocation in case the names committed before an earlier move failed.
    try {
      // The model as it is now: the caller read it before the turn, and a rename of the model may have run first.
      const current = await prisma.print.findUnique({ where: { id: print.id } });
      if (!current) throw new HttpError(404, "Print not found", "print_not_found");
      await relocateRenamedPlates(lane, current, renamed);
    } catch (error) {
      // The names are saved and some files may not have moved: coded, so the app can say so, and the same rename
      // again finishes the moves.
      if (error instanceof HttpError) throw new HttpError(error.status, error.message, "rename_unfinished");
      throw error;
    }
    if (renamed.some((plate) => plate.position === 0)) await refreshAutoPreparedMetadata(print.id);
    return renamed;
  });
}

/** Renames one plate, numbering apart from a sibling already using its target name. */
export async function renamePlate(print: Print, plateId: string, filename: string): Promise<string> {
  const [renamed] = await applyPlateRenames(print, [{ plate_id: plateId, filename }]);
  return renamed.filename;
}

/** Commits dependent names together so a swap can be retried, including its storage moves. */
export async function renamePlates(print: Print, edits: PlateRename[]): Promise<void> {
  await applyPlateRenames(print, edits);
}

export async function deletePlateFiles(plate: Pick<Plate, "id" | "storagePath" | "sourcePath">): Promise<void> {
  await deleteAdapted3mfs(plate.id);
  // A tool's plate reads the tool's file, which isn't the model's to remove.
  if (plate.sourcePath) return;
  const abs = path.join(STORAGE, plate.storagePath);
  try {
    await fs.rm(abs, { force: true });
    await pruneEmptyStorageDirs(path.dirname(abs));
  } catch {}
}

export function mimeForUpload(contentType: string | null | undefined, filename: string): string {
  return mimeFromContentType(contentType, filename);
}
