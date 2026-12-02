import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { setInterval as intervals } from "node:timers/promises";
import { prisma } from "../db";
import { removeModel } from "../modelFiles/removeModel";
import { STORAGE, PARAMETRIC_SOURCE_EXTS } from "../config";
import { assertLane, startDetached, withModel, type Lane } from "../modelFiles/lane";
import { abort, beginOp, commit, place, removeWithRows } from "../modelFiles/journal";
import { stagingPath } from "../modelFiles/staging";
import { createLogger } from "../logger";
import { HttpError, guessMimeFromPath, mimeFromContentType } from "../utils/fileUtils";
import { LEGACY } from "../files/kinds";
import { nameKey, normalizeFileName, preservesFileExtension } from "../files/names";
import { normalizeFolder } from "../utils/fileFolder";
import { normalizeTags } from "../utils/tagNormalization";
import { fileState, fileStateSync, isMissingError, type StorageSite } from "../modelFiles/storageFs";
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
  storagePathFree,
} from "./printService";
import { generateModelPreviewGlb, canRenderModelImage } from "./modelPreviewCache";
import { generateCardRender } from "./previewImageService";
import { deleteAdapted3mfs } from "./adapted3mfCache";
import { storePlateFormat } from "./threeMfFormat";
import { getPreviewMode } from "./settingsService";
import { reuseMarker, sha256OfRegularFile, shareStoredCopy } from "./fileReuse";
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
const log = createLogger("plates");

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

/** A plate's file staged for placing, on the storage disk: the upload itself, or a copy of the file a copy or a tool
 *  hands over (never moved from where it is), shared with a stored copy where the admin setting allows, by a clone made
 *  in staging (Staging 6), which is tried before any copy. A tool's plate, which reads the tool's file, has none.
 *  `submittedSha256` is what was sent hashed before the turn, for an upload ID (Lane 4). */
export type StagedPlate = {
  file: string | null;
  contentSha256: string | null;
  shared: boolean;
  submittedSha256: string | null;
  dispose(): Promise<void>;
};

/** Stages a plate's file: before its model's turn for an addition of its own (Lane 4), in the turn for one made inside
 *  another writer's. Its staging names are its own, so what's at them goes when it's disposed of. */
export async function stagePlate(input: NewPlateInput): Promise<StagedPlate> {
  const made: string[] = [];
  const dispose = async () => {
    for (const file of made) await fs.rm(file, { force: true }).catch(() => undefined);
    // The upload goes either way: placed, it was renamed; shared, the clone took its place.
    if (input.tempFilePath) await fs.rm(input.tempFilePath, { force: true }).catch(() => undefined);
  };
  const submitted = input.tempFilePath ?? input.copyFromPath ?? input.sourcePath;
  const digest = async (known: string | null) =>
    known ?? (input.clientUploadId && submitted ? await sha256OfRegularFile(submitted) : null);
  try {
    if (!input.tempFilePath && !input.copyFromPath) {
      return { file: null, contentSha256: null, shared: false, submittedSha256: await digest(null), dispose };
    }
    // Shared first, from the file as it is: a copy is only made when nothing stored can be cloned.
    const from = (input.tempFilePath ?? input.copyFromPath)!;
    const clone = await stagingPath("shared");
    made.push(clone);
    let contentSha256: string | null = null;
    let shared = false;
    try {
      ({ contentSha256, shared } = await shareStoredCopy(from, clone, findStoredCopies));
    } catch (err) {
      // Sharing only saves space: stored as usual, with no hash recorded.
      log.warn("couldn't share a stored copy of a plate", { error: err });
    }
    const submittedSha256 = await digest(contentSha256);
    if (shared) return { file: clone, contentSha256, shared, submittedSha256, dispose };
    if (input.tempFilePath) return { file: input.tempFilePath, contentSha256, shared, submittedSha256, dispose };
    const copy = await stagingPath("plate");
    made.push(copy);
    await fs.copyFile(input.copyFromPath!, copy, fsSync.constants.COPYFILE_EXCL);
    return { file: copy, contentSha256, shared, submittedSha256, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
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

/** A plate's thumbnail, format and previews from its file. With the caller's turn, made in it; without, read outside any
 *  turn, each written in a short turn of its own, and the previews started detached. */
async function thumbnailAndSniff(
  lane: Lane | undefined,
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
    if ((await getPreviewMode()) === "automatic")
      later(lane, "preview", () => generateModelPreviewGlb(plateId, effectivePath));
  }
  // Queued behind the GLB, which the model page needs first.
  if (canRenderModelImage(filename) && (await getPreviewMode()) === "automatic") {
    later(lane, "card render", () => generateCardRender(plateId, effectivePath, filename));
  }
}

function later(lane: Lane | undefined, label: string, task: () => Promise<unknown>): void {
  if (lane) lane.afterCommit(label, task);
  else startDetached(label, task);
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

/** The name or position a plate was prepared with stopped being the model's next: only a writer outside the model's
 *  lane could do that, which the write guard stops. */
class PlateListChangedError extends HttpError {
  constructor() {
    super(409, "The plate name or position changed during upload; try again");
  }
}

/** Through negative positions first, so no step collides with another plate's on (printId, position). The caller holds
 *  lockPlateList. */
async function renumberPlates(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  await Promise.all(ids.map((id, idx) => tx.plate.update({ where: { id }, data: { position: -(idx + 1) } })));
  await Promise.all(ids.map((id, idx) => tx.plate.update({ where: { id }, data: { position: idx } })));
}

/** Places the plate's staged file and commits its row with the operation (Journal 1, 3): a failure takes the file back
 *  (Journal 4). `staged` is handed over by an addition that staged before its turn; else the file is staged here. With
 *  `sniff: "after"` the caller makes the thumbnail and reads the format once its turn has ended (Lane 4). */
async function createPlateAtPosition(
  lane: Lane,
  print: Pick<Print, "id" | "name" | "creator" | "tags" | "categoryId" | "userId" | "authorId" | "sourceProvider">,
  input: NewPlateInput,
  position: number,
  o: { claim?: PlateUploadClaim; staged?: StagedPlate; sniff?: "in-turn" | "after" } = {},
): Promise<CreatedPlate> {
  assertLane(lane, print.id);
  const staged = o.staged ?? (await stagePlate(input));
  try {
    const sanitized = normalizeFileName(input.filename);
    const folder = normalizeFolder(input.folder);
    const desiredFilename = await availablePlateFilename(print.id, sanitized, undefined, folder);
    const storagePath = await renderPlateStoragePath(print, desiredFilename, position, folder);
    const mime = input.mime || guessMimeFromPath(desiredFilename) || "application/octet-stream";
    const data: Prisma.PlateUncheckedCreateInput = {
      printId: print.id,
      position,
      filename: desiredFilename,
      folder,
      mime,
      size: 0,
      storagePath,
      sourcePath: input.sourcePath ?? null,
      sourceInstanceId: input.sourceInstanceId ?? null,
      profile: input.profile == null ? undefined : (input.profile as Prisma.InputJsonValue),
      contentSha256: staged.contentSha256,
    };
    const write = async (tx: Prisma.TransactionClient) => {
      await lockPlateList(tx, print.id);
      // Prepared from this name and position: both are still the model's next in its turn, unless a writer went round
      // the lane.
      const last = await tx.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
      if (
        (last._max.position ?? -1) + 1 !== position ||
        (await availablePlateFilename(print.id, sanitized, undefined, folder, tx)) !== desiredFilename
      ) {
        throw new PlateListChangedError();
      }
      // Plates and other files keep their places in tables of their own: one taken since it was chosen is a clash too.
      if (
        (await tx.printFile.count({ where: { storagePath: data.storagePath } })) ||
        (await tx.print.count({ where: { assetsPath: data.storagePath } }))
      ) {
        throw new HttpError(409, "Another file was just saved at the same path; try again");
      }
      const plate = await tx.plate.create({ data });
      if (o.claim) await completePlateUpload(tx, o.claim, plate.id);
      return plate;
    };

    let record: Plate;
    let effectivePath: string | null;
    if (!staged.file) {
      // A tool's plate: its file is the tool's, and its path under storage is only reserved. Nothing to journal.
      effectivePath = input.sourcePath ?? null;
      data.size = await resolveSize(input, effectivePath);
      record = await lane.tx(write);
    } else {
      data.size = input.size ?? (await fs.stat(staged.file)).size;
      const begun = await beginOp(lane, "add-plates", { printId: print.id, userId: print.userId });
      if ("replay" in begun) throw new Error("A plate's save has no key to replay");
      const { op } = begun;
      // Beside it, in a folder named after the model, when another model's save takes the place first: only while no
      // row or file has that place either.
      const fallback = path.join(path.dirname(storagePath), print.id, path.basename(storagePath));
      const candidates = [
        storagePath,
        ...(path.basename(path.dirname(storagePath)) === print.id || !(await storagePathFree(fallback))
          ? []
          : [fallback]),
      ];
      let placed: string;
      try {
        placed = await place(
          op,
          staged.file,
          candidates.map((candidate) => path.join(STORAGE, candidate)),
        );
      } catch (err) {
        await abort(op);
        throw err;
      }
      data.storagePath = path.relative(STORAGE, placed);
      // Read through the whole file: on a plate added on its own, after the turn instead (Lane 4).
      if (o.sniff !== "after") Object.assign(data, await reuseMarker(placed, staged.shared, staged.contentSha256));
      effectivePath = placed;
      record = await commit(op, write, {
        result: (plate) => ({ plateId: plate.id }),
        reread: async () => {
          const plate = await prisma.plate.findFirst({ where: { printId: print.id, storagePath: data.storagePath } });
          if (!plate) throw new Error("The saved plate's row is gone");
          return plate;
        },
      });
    }

    // Best-effort once the row is in: a picture or format that can't be made is no reason to fail the save, which
    // would leave the plate in the model behind a failed request (and a retry would add it twice).
    if (o.sniff !== "after") await sniffPlate(lane, record, effectivePath);
    // A print profile's facts are read once its import has settled. Loaded when used: the service reaches this file.
    if (record.sourceInstanceId) {
      lane.afterCommit("profile fill", async () => {
        const { scheduleProfileFill } = await import("./printProfileService");
        scheduleProfileFill(print.id);
      });
    }
    return { record, effectivePath };
  } finally {
    if (!o.staged) await staged.dispose();
  }
}

/** The plate's thumbnail and format, in the caller's turn or, without one, outside any. Never throws. "current" reads
 *  where its file is now, for a caller whose turn has ended: a move may have taken it since it was placed. */
async function sniffPlate(
  lane: Lane | undefined,
  plate: Plate,
  effectivePath: string | null | "current",
): Promise<void> {
  try {
    let file = effectivePath;
    if (file === "current") {
      const now = await prisma.plate.findUnique({ where: { id: plate.id } });
      file = now ? resolvePlateFilePath(now) : null;
    }
    await thumbnailAndSniff(lane, plate.id, plate.filename, plate.mime, file);
  } catch (error) {
    console.warn(`Couldn't make plate ${plate.id}'s thumbnail or read its format; the plate is saved:`, error);
  }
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
  // Staged before the turn, and their thumbnails and formats made after it: the turn only places and records (Lane 4).
  // Each plate that committed gets them, also when a later one failed: the request then answers that failure.
  const staged: StagedPlate[] = [];
  const created: CreatedPlate[] = [];
  try {
    for (const input of plateInputs) staged.push(await stagePlate(input));
    let failed: { error: unknown } | null = null;
    await withModel(print.id, "add-plates", async (lane) => {
      // Read again in the turn: a rename that moved the model's files meanwhile names its folder now.
      const now = await prisma.print.findUnique({ where: { id: print.id } });
      if (!now) throw new Error("Print not found");
      await addPlatesEach(lane, now, plateInputs, { staged, sniff: "after" }, created);
    }).catch((error: unknown) => (failed = { error }));
    // A replay's plate was made before, and placed nothing now.
    for (const [at, { record, effectivePath }] of created.entries()) {
      if (!effectivePath) continue;
      await sniffPlate(undefined, record, "current");
      await markSharedPlate(record, staged[at]);
    }
    if (failed) throw (failed as { error: unknown }).error;
    return created.map(({ record }) => record);
  } finally {
    for (const one of staged) await one.dispose();
  }
}

/** A shared plate added on its own is checked against its hash after the turn, and the check recorded in a short one of
 *  its own while the row still names that file. Best-effort: the marker only spares a later check. */
async function markSharedPlate(plate: Plate, staged: StagedPlate | undefined): Promise<void> {
  if (!staged?.shared || !staged.contentSha256) return;
  try {
    const now = await prisma.plate.findUnique({ where: { id: plate.id } });
    if (!now) return;
    const file = resolvePlateFilePath(now);
    if (!file) return;
    const marker = await reuseMarker(file, true, staged.contentSha256);
    if (!Object.keys(marker).length) return;
    await withModel(now.printId, "reuse-marker", (lane) =>
      lane.tx((tx) => tx.plate.updateMany({ where: { id: now.id, storagePath: now.storagePath }, data: marker })),
    );
  } catch (error) {
    log.warn("couldn't record that a plate shares a stored copy", { plate: plate.id, error });
  }
}

/** addPlatesToPrint, in a turn of the model's lane: each plate after the model's last, in order. A writer adding plates
 *  in its own turn stages them here, and gets their thumbnails and formats made in it. */
export async function addPlatesIn(lane: Lane, print: Print, plateInputs: NewPlateInput[]): Promise<Plate[]> {
  const created: CreatedPlate[] = [];
  await addPlatesEach(lane, print, plateInputs, {}, created);
  return created.map(({ record }) => record);
}

/** Each plate in order, each pushed to `created` once it has committed, so a caller still has those when a later one
 *  fails. */
async function addPlatesEach(
  lane: Lane,
  print: Print,
  plateInputs: NewPlateInput[],
  o: { staged?: StagedPlate[]; sniff?: "after" },
  created: CreatedPlate[],
): Promise<void> {
  assertLane(lane, print.id);
  for (const [at, input] of plateInputs.entries()) {
    const opts = { staged: o.staged?.[at], sniff: o.sniff };
    created.push(
      input.clientUploadId
        ? await createPlateIdempotently(lane, print, input, input.clientUploadId, opts)
        : await appendPlate(lane, print, input, opts),
    );
  }
}

type PlateOwner = Parameters<typeof createPlateAtPosition>[1];
type PlateOptions = { claim?: PlateUploadClaim; staged?: StagedPlate; sniff?: "in-turn" | "after" };

/** After the model's last plate. In the model's turn the position can't change before the commit. */
async function appendPlate(
  lane: Lane,
  print: PlateOwner,
  input: NewPlateInput,
  o: PlateOptions,
): Promise<CreatedPlate> {
  // A replay may have waited for a request that appended other files as well as the one it was waiting for.
  const maxPosition = await prisma.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
  return createPlateAtPosition(lane, print, input, (maxPosition._max.position ?? -1) + 1, o);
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
  o: PlateOptions,
): Promise<CreatedPlate> {
  const controller = new AbortController();
  const heartbeat = renewPlateUploadClaim(claim, controller.signal);
  try {
    // Older servers could store the plate before recording that the attempt completed. Found and recorded in the
    // model's turn, so a removal can't take the plate between the two.
    const existing = await findPlateForUpload(print.id, claim.clientUploadId, contentSha256);
    // Already made, so nothing to make of it again (no path to sniff).
    if (existing) {
      await completePlateUpload(prisma, claim, existing.id);
      return { record: existing, effectivePath: null };
    }
    return await appendPlate(lane, print, input, { ...o, claim });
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
  o: PlateOptions,
): Promise<CreatedPlate> {
  const submitted = input.tempFilePath ?? input.copyFromPath ?? input.sourcePath;
  if (!submitted) throw new HttpError(400, "An upload ID needs the uploaded file");
  // Read from what was sent, never from the stored plate, which may have been edited since or be moving; before the
  // turn when it was staged there (Lane 4).
  const contentSha256 = o.staged?.submittedSha256 ?? (await sha256OfRegularFile(submitted));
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
    return { record: completedPlate, effectivePath: null };
  }

  if (attempt && attempt.status !== "pending" && attempt.status !== "failed") {
    throw new HttpError(409, "The plate upload attempt has an invalid status");
  }

  if (await claimPlateUpload(claim, contentSha256)) {
    return createClaimedPlateUpload(lane, print, input, claim, contentSha256, o);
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
  const row = await prisma.plate.findFirst({ where: { id: plateId, printId: print.id } });
  if (!row) throw new HttpError(404, "Plate not found");
  // Its file goes once the rows commit (Journal 5): a failure leaves the plates as they were. A tool's plate reads the
  // tool's file, which stays.
  await removeWithRows(lane, print.id, "remove-plate", row.sourcePath ? [] : [managedPlatePath(row)], async (tx) => {
    await lockPlateList(tx, print.id);
    const plates = await tx.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    if (!plates.some((p) => p.id === plateId)) throw new HttpError(404, "Plate not found");
    if (plates.length <= 1) {
      throw new HttpError(409, "Cannot remove the only plate of a print; delete the print instead.");
    }
    await tx.plate.delete({ where: { id: plateId } });
    await renumberPlates(
      tx,
      plates.filter((p) => p.id !== plateId).map((p) => p.id),
    );
  });
  await deleteAdapted3mfs(row.id).catch((error: unknown) =>
    log.warn("couldn't remove a removed plate's adapted copies", { plate: row.id, error }),
  );
  await removePlatePictures(row.id, print.assetsPath);
  if (row.position === 0) await refreshAutoPreparedMetadata(print.id);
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
