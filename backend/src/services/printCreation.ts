import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { setInterval as intervals } from "node:timers/promises";
import { prisma } from "../db";
import { removeModel } from "../modelFiles/removeModel";
import { STORAGE, PARAMETRIC_SOURCE_EXTS } from "../config";
import { assertLane, startDetached, withModel, type Lane } from "../modelFiles/lane";
import {
  abandon,
  beginOp,
  commit,
  intend,
  move,
  place,
  placeAll,
  removalOf,
  removeWithRows,
  bytesAfter,
  stayed,
  OperationUnsettledError,
  type Moved,
  type Stamp,
} from "../modelFiles/journal";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { stagingPath } from "../modelFiles/staging";
import { newRowId } from "../modelFiles/newId";
import { canRemove, nothingStandsAlone } from "../modelFiles/standAlone";
import type { PrintLike } from "../modelFiles/template";
import { createLogger } from "../logger";
import { HttpError, guessMimeFromPath, mimeFromContentType } from "../utils/fileUtils";
import { LEGACY, kindOfStored, standAloneOf } from "../files/kinds";
import {
  isJunk,
  keptFileName,
  nameKey,
  normalizeFileName,
  numberedName,
  preservesFileExtension,
  splitName,
  type NormalName,
} from "../files/names";
import { normalizeFolder } from "../utils/fileFolder";
import { normalizeTags } from "../utils/tagNormalization";
import {
  entryState,
  fileState,
  fileStateSync,
  isMissingError,
  type FileState,
  type StorageSite,
} from "../modelFiles/storageFs";
import { inspectPreparedPrint, isPreparedPrintFilename, type PreparedMetadata } from "./preparedPrint";
import { readsProfileFacts } from "./printProfileFile";
import {
  availableFilename,
  availableModelName,
  availablePlateFilename,
  freePlateFilename,
  ensurePlateThumbnail,
  extractSlicerThumbnail,
  managedPlatePath,
  newAssetHome,
  plateStoragePaths,
  plateStoragePathFor,
  printFileStoragePathFor,
  pruneEmptyStorageDirs,
  isWaitingAside,
  relocatePrint,
  relocateRenamedPlates,
  removePlatePictures,
  renderPlateStoragePath,
  renderPrintFileStoragePath,
  saveThumbFromFile,
  storagePathFree,
} from "./printService";
import { generateModelPreviewGlb, canRenderModelImage } from "./modelPreviewCache";
import { generateCardRender } from "./previewImageService";
import { deleteAdapted3mfs } from "./adapted3mfCache";
import { printAssetHome } from "./modelAssets";
import { storePlateFormat } from "./threeMfFormat";
import { getPreviewMode } from "./settingsService";
import { reuseMarker, sha256OfRegularFile, shareStoredCopy } from "./fileReuse";
import { normalizeGeneratorScript } from "../utils/scriptLineEndings";
import { findStoredCopies } from "./storedContent";
import { Prisma } from "@prisma/client";
import type { CategorySource, Plate, Print, PrintFile } from "@prisma/client";
import { enqueueAiCategorization } from "./aiCategorizationService";
import { enqueueAiDescription } from "./aiDescriptionService";
import {
  assertPreparedStillThere,
  makePreparedPrint,
  managedPrintFilePath,
  refillFileRowIn,
  saveFileFromTempIn,
  stageSupportingFile,
  markSharedFileRow,
  type StagedFile,
} from "./printFileService";
import { importingQuietly } from "../utils/quietImport";
import { authorIdByName } from "./authorService";
import { afterLicenseChange, scheduleLicenseFill } from "./licenseService";

const IMAGE_EXTS = LEGACY.photo;
const log = createLogger("plates");

export type NewPlateInput = {
  /** Untrusted; will be sanitized. */
  filename: string;
  /** Stable client ID for a retryable upload; used to deduplicate uncertain requests. */
  clientUploadId?: string;
  /** What was sent, hashed, when it isn't the file itself (a .gltf packed into a GLB): an upload ID's repeat is
   *  checked against it. */
  submittedSha256?: string;
  /** The key the same request would have saved it under as a supporting file: refused once that store has it, so one
   *  key never names a plate and a supporting file. */
  fileKey?: string;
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
  /** Where a CAD file a site lists was on it (PrintFile.importedFrom), by its folders there: once a folder every file
   *  shares is taken off (withoutSharedTop), `folder` no longer says, and a restore asks the site by this. */
  importedFrom?: string;
};

/** A file that is a script a model can be generated from, rather than geometry to print. */
export function isGeneratorScript(filename: string): boolean {
  // By the name it will be stored under, so "part.scad " is the script it's saved as, never a plate of that name.
  return PARAMETRIC_SOURCE_EXTS.has(path.extname(normalizeFileName(filename)).toLowerCase());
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
    const submittedSha256 = input.submittedSha256 ?? (await digest(contentSha256));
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
  } else if (kindOfStored(filename) === "sliced") {
    // A G-code's own picture, the one its slicer drew: read and encoded outside any turn (Lane 4), so once the
    // caller's has ended when it holds one (an upload into a model, a repair).
    if (lane) lane.afterCommit("slicer thumbnail", () => extractSlicerThumbnail(plateId, effectivePath, filename));
    else await extractSlicerThumbnail(plateId, effectivePath, filename);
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
      // Kept only while it's the file read, looked at before and after (Fs 3): one changed meanwhile gets none, for
      // the next read to fill.
      let sniffed: PreparedMetadata | null;
      let same: boolean;
      try {
        const seen = await fileState(filePath, "scan.plate");
        sniffed = seen.state === "file" ? await inspectPreparedPrint(filePath, plate0.filename) : null;
        const after = sniffed ? await fileState(filePath, "scan.plate") : null;
        same =
          seen.state === "file" &&
          after?.state === "file" &&
          after.ino === seen.ino &&
          after.size === seen.size &&
          after.mtimeNs === seen.mtimeNs;
      } catch (err) {
        // A disk that can't answer says nothing of what the file holds: the facts stay, and the caller's change, saved
        // already, stands.
        console.warn(`Couldn't read plate ${plate0.id}'s file; the model's print facts stay as they were:`, err);
        return;
      }
      if (sniffed && same) metadata = sniffed as unknown as Prisma.InputJsonValue;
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
    const folder = normalizeFolder(input.folder);
    // A LICENSE.txt at the top level is kept apart from Thingport's own, as any file of the model's is (D4-O).
    const sanitized = keptFileName(normalizeFileName(input.filename), folder);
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
      if (o.claim) await completePlateUpload(tx, o.claim, plate);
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
        throw await abandon(op, err);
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
    // A print profile's facts, and any 3MF's, are read once its import has settled. Loaded when used: the service
    // reaches this file.
    if (readsProfileFacts(record)) {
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

/** keepGeneratorScripts, in a turn of the model's lane. A script named as one of `into`, rows whose files are gone, is
 *  stored into that row rather than skipped for the name it holds; one whose outcome went unread throws (503). */
export async function keepGeneratorScriptsIn(
  lane: Lane,
  userId: string,
  printId: string,
  inputs: NewPlateInput[],
  { into = [] }: { into?: readonly PrintFile[] } = {},
): Promise<void> {
  assertLane(lane, printId);
  if (!inputs.length) return;
  // A model's own script comes down again with every profile imported after the first (see importService's
  // addProfiles), and storing it each time would leave the model holding "model.scad", "model (1).scad" and on.
  const keyOf = (filename: string, folder: string | null | undefined) =>
    nameKey(normalizeFolder(folder), normalizeFileName(filename));
  const files = await prisma.printFile.findMany({
    where: { printId },
    select: { filename: true, folder: true, storagePath: true },
  });
  const stored = new Set(files.map((file) => keyOf(file.filename, file.folder)));
  const refill = new Map(into.map((row) => [keyOf(row.filename, row.folder), row]));
  // A plate only reserves its name: a model from before names were read as stored can hold one named as a script,
  // which is then kept numbered beside it, and a later copy is known by its bytes among the copies of it kept.
  const plateNamed = new Set(
    (await prisma.plate.findMany({ where: { printId }, select: { filename: true, folder: true } })).map((plate) =>
      keyOf(plate.filename, plate.folder),
    ),
  );
  // The copies of a script kept in its folder ("part.scad", "part (2).scad"), by their bytes, each read once: another
  // script with the same bytes is another script.
  const folderKey = (folder: string | null | undefined) =>
    (normalizeFolder(folder) ?? "").normalize("NFC").toLowerCase();
  const stemKey = (name: string) => {
    const { stem, ext } = splitName(name);
    return `${stem.normalize("NFC").toLowerCase()}\n${ext.toLowerCase()}`;
  };
  const copyOf = (name: string, wanted: string) => {
    const { stem, ext } = splitName(name);
    if (stemKey(`${stem.replace(/ \(\d+\)$/, "")}${ext}`) === stemKey(wanted)) return true;
    // Numbered with its stem cut to fit the name's limit: the name numbering gives the wanted one.
    const n = / \((\d+)\)$/.exec(stem)?.[1];
    return !!n && stemKey(name) === stemKey(numberedName(wanted as NormalName, Number(n)));
  };
  const hashes = new Map<string, Promise<string>>();
  const keptAlready = async (tempFilePath: string, filename: string, folder: string | null | undefined) => {
    const wanted = normalizeFileName(filename);
    const copies = files.filter(
      (file) =>
        isGeneratorScript(file.filename) &&
        file.storagePath !== PENDING_STORAGE_PATH &&
        folderKey(file.folder) === folderKey(folder) &&
        copyOf(file.filename, wanted),
    );
    if (!copies.length) return false;
    // Compared as it would be stored, its line endings as saving writes them.
    await normalizeGeneratorScript(tempFilePath, wanted);
    const incoming = await sha256OfRegularFile(tempFilePath);
    for (const file of copies) {
      if (!hashes.has(file.storagePath)) {
        hashes.set(
          file.storagePath,
          sha256OfRegularFile(path.join(STORAGE, file.storagePath)).catch(() => ""),
        );
      }
      if ((await hashes.get(file.storagePath)) === incoming) return true;
    }
    return false;
  };
  for (const input of inputs) {
    if (!input.tempFilePath) {
      // Nothing reaches here today -- every caller that passes a script passes a temp file, and the ones that
      // build inputs another way can't carry a script at all -- so a skip means a new caller needs handling.
      console.warn(`Couldn't keep the generator script ${input.filename}: it came with no temporary file.`);
      continue;
    }
    // Compared as it will be stored, since that is the name a second copy would collide with.
    const key = keyOf(input.filename, input.folder);
    const row = refill.get(key);
    if (row) {
      refill.delete(key);
      try {
        await refillFileRowIn(lane, userId, printId, row, input.tempFilePath, "text/plain");
      } catch (err) {
        // An outcome still unread leaves the placed file at the row's place, where it would count as stored until the
        // model's next turn settles it: the caller answers that, rather than taking the file for kept.
        if (err instanceof OperationUnsettledError) throw err;
        console.warn(`Couldn't keep the generator script ${input.filename}:`, err);
      }
      continue;
    }
    if (stored.has(key)) continue;
    try {
      if (plateNamed.has(key) && (await keptAlready(input.tempFilePath, input.filename, input.folder))) continue;
      // Plain text, which no mime table knows .scad for, so it is given rather than guessed.
      await saveFileFromTempIn(lane, userId, printId, input.tempFilePath, input.filename, "text/plain", {
        folder: input.folder,
      });
      stored.add(key);
    } catch (err) {
      // As for a refill: a save whose outcome is still unread is the caller's to answer, not a script left out.
      if (err instanceof OperationUnsettledError) throw err;
      console.warn(`Couldn't keep the generator script ${input.filename}:`, err);
    }
  }
}

/** A file kept beside a new model and saved in its create, as an upload's PDF is: supporting, or its prepared print
 *  (the first sliced file, D4-J; the others stay supporting). */
export type NewModelFile = {
  tempFilePath: string;
  filename: string;
  mime?: string | null;
  role?: "SUPPORTING" | "PREPARED";
  folder?: string | null;
  /** Where an import found it on the model's site (PrintFile.importedFrom). */
  importedFrom?: string | null;
};

export type CreateOptions = {
  /** false leaves the AI description check to the caller: an import's description is rewritten after this, when its
   *  images are stored locally, and a check started before then would come back to a changed description. */
  describe?: boolean;
  /** false keeps it out of AI categorization too, as for a tool's own models, which no one may change. */
  classify?: boolean;
  files?: NewModelFile[];
  /** The caller's key for this model, so a repeat after a crash or a lost answer gets the model the first made
   *  (Journal 6): `item:<ImportJobItem id>`, `job:<id>:<n>`, or a consumed source's path, size, mtime and entry. */
  clientKey?: string;
  /** What the model was made from, kept with its operation: a consume run cut off while it removed them finds which
   *  are saved (`savedSources`). */
  sources?: string[];
};

/** A new model, stored whole or not at all (Journal 1): its files are staged and read before its turn (Lane 4), placed
 *  by one operation, and its row, plates and files written in that operation's commit, so no model is listed before its
 *  files are in place and a crash leaves none half made. Thumbnails, formats and LICENSE.txt follow after the turn. */
export async function createPrint(
  userId: string,
  meta: PrintMetaInput,
  nameHint: string,
  plateInputs: NewPlateInput[],
  { describe = true, classify = true, files = [], clientKey, sources }: CreateOptions = {},
): Promise<{ print: Print; plates: Plate[]; replayed: boolean }> {
  // A generator script holds no geometry until something runs it, so it is never a plate: it comes along as a
  // SUPPORTING file instead. Split here rather than in each caller, so a script reaches a model the same way
  // whether it was imported, uploaded beside it, or unpacked from a provider's zip.
  const scripts = plateInputs.filter((input) => isGeneratorScript(input.filename));
  const plates = plateInputs.filter((input) => !isGeneratorScript(input.filename));
  // With no plate, a model stands on a script or CAD source kept beside them (D4-A, P0 1); one sent as its prepared print
  // is kept as that, which stands on nothing.
  const standsOn = (file: NewModelFile) =>
    file.role !== "PREPARED" && standAloneOf(kindOfStored(file.filename)) === "p0";
  if (!plates.length && !scripts.length && !files.some(standsOn)) {
    throw nothingStandsAlone(files.map((file) => normalizeFileName(file.filename)));
  }
  // categoryId may come straight from a request body, so verify ownership here.
  if (meta.categoryId) {
    const category = await prisma.category.findFirst({ where: { id: meta.categoryId, userId } });
    if (!category) throw new HttpError(400, "Category not found");
  }
  const baseName = (meta.title || "").trim() || nameHint;
  // An import that couldn't fetch the author still has their name: the author another import saved, if only one goes
  // by it. Never fails the import.
  const creator = meta.creator?.trim() || null;
  const authorId =
    meta.authorId ??
    (creator && meta.sourceProvider ? await authorIdByName(meta.sourceProvider, creator).catch(() => null) : null);

  const staged: StagedPlate[] = [];
  const kept: KeptFile[] = [];
  try {
    for (const input of plates) staged.push(await stagePlate(input));
    // A model's own script comes down again with every profile, and a repeat would be stored "model (2).scad".
    const scriptKeys = new Set<string>();
    for (const input of scripts) {
      const key = nameKey(normalizeFolder(input.folder), normalizeFileName(input.filename));
      if (scriptKeys.has(key)) continue;
      scriptKeys.add(key);
      if (!input.tempFilePath) {
        console.warn(`Couldn't keep the generator script ${input.filename}: it came with no temporary file.`);
        continue;
      }
      // Plain text, which no mime table knows .scad for, so it is given rather than guessed.
      const file = await stageSupportingFile(input.tempFilePath, input.filename, {
        role: "SUPPORTING",
        folder: input.folder,
      });
      kept.push({ staged: file, mime: "text/plain", folder: normalizeFolder(input.folder), role: "SUPPORTING" });
    }
    for (const file of files) {
      const one = await stageSupportingFile(file.tempFilePath, file.filename, { role: file.role, folder: file.folder });
      kept.push({
        staged: one,
        mime: file.mime ?? null,
        folder: normalizeFolder(file.folder),
        role: file.role,
        importedFrom: file.importedFrom ?? null,
      });
    }
    // The first plate's print facts, read from its staged file before the turn.
    const first = staged[0]?.file ?? plates[0]?.sourcePath ?? null;
    const preparedMetadata = first ? await inspectPreparedPrint(first, normalizeFileName(plates[0].filename)) : null;

    const key = clientKey ?? importKeys.getStore();
    // A key used before names the model it made: its turn is taken again, to answer with it or finish settling it.
    const prior = key ? await modelOfKey(key, userId) : null;
    const id = prior || newRowId();
    const plan: NewModelPlan = {
      id,
      userId,
      meta,
      baseName,
      creator,
      authorId,
      plates,
      staged,
      kept,
      preparedMetadata,
    };
    const made = await withModel(id, "create", (lane) => createModelIn(lane, plan, key, sources));
    if (made.follow) {
      await relocatePrint({ id }).catch((error: unknown) =>
        log.warn("couldn't lay a renamed new model's files out by its name", { print: id, error }),
      );
    }
    await afterCreate(userId, made, plan, { describe, classify });
    // As they are now, in one snapshot so the revision is the plates': what followed the commit records on them (a
    // shared copy's check, a thumbnail), the commit raised the revision past the row it wrote, and a rename may follow.
    const snapshot = await prisma.$transaction(
      async (tx) => ({
        print: await tx.print.findUniqueOrThrow({ where: { id } }),
        plates: await tx.plate.findMany({ where: { printId: id }, orderBy: { position: "asc" } }),
      }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 10_000 },
    );
    // Whether the key's model was there already: what a caller adds after the create may be too.
    return { ...snapshot, replayed: made.replayed === true };
  } finally {
    for (const one of staged) await one.dispose();
    for (const one of kept) await one.staged.dispose();
  }
}

type KeptFile = {
  staged: StagedFile;
  mime: string | null;
  folder: string | null;
  role: "SUPPORTING" | "PREPARED" | undefined;
  importedFrom?: string | null;
  /** Its row's id, given before the commit so the shared-copy check after the turn finds it. */
  rowId?: string;
};

type NewModelPlan = {
  id: string;
  userId: string;
  meta: PrintMetaInput;
  baseName: string;
  creator: string | null;
  authorId: string | null;
  plates: NewPlateInput[];
  staged: StagedPlate[];
  kept: KeptFile[];
  preparedMetadata: unknown;
};

/** createPrint's one operation, in the new model's turn: every file placed, then one commit writes the model, its
 *  plates and files. A key already used answers with the model it made. */
async function createModelIn(
  lane: Lane,
  plan: NewModelPlan,
  clientKey: string | undefined,
  sources: string[] | undefined,
): Promise<{ print: Print; plates: Plate[]; follow?: true; replayed?: true }> {
  const { id, userId, meta } = plan;
  assertLane(lane, id);
  let begun = await beginOp(lane, "create", { printId: id, userId, clientKey });
  if ("replay" in begun) {
    const printId = (begun.replay as { printId?: string } | null)?.printId;
    const made = printId ? await createdModel(printId) : null;
    if (made) return { ...made, replayed: true };
    // Deleted since: made again, as a new import of it would be, so what was added to the old one under keys of the
    // create's own ("<key>:...") is forgotten, and the new one's additions aren't taken for the old one's.
    await prisma.modelOperation.updateMany({
      where: { printId: id, clientKey: { startsWith: `${clientKey}:` } },
      data: { clientKey: null },
    });
    begun = await beginOp(lane, "create", { printId: id, userId });
    if ("replay" in begun) throw new Error("A create without a key has nothing to replay");
  }
  const { op } = begun;
  const categoryId = meta.categoryId ?? null;
  const plateRows: Prisma.PlateUncheckedCreateInput[] = [];
  const fileRows: Prisma.PrintFileUncheckedCreateInput[] = [];
  let planned: PrintLike;
  let assetsPath: string;
  try {
    planned = {
      id,
      userId,
      name: await availableModelName(userId, plan.baseName, categoryId),
      creator: plan.creator,
      tags: normalizeTags(meta.tags || []),
      categoryId,
      authorId: plan.authorId,
      sourceProvider: meta.sourceProvider ?? null,
    };
    assetsPath = await newAssetHome(planned);
    const plateAt = await plateStoragePaths(planned);
    // Each file's place, then all placed by one journalled step.
    const planned2 = await planPlates(id, plan.plates, plan.staged, plateAt);
    plateRows.push(...planned2.rows);
    const placing: Placing[] = [...planned2.placing];
    let prepared = false;
    // Two files of one name in one create, or a file named as a plate (a sliced copy of it): numbered, as one saved
    // later would be. The plates' places count, as no row or file holds them yet.
    const chosen = new Set<string>(planned2.rows.map((row) => row.storagePath));
    // Names too, against the plates and the files before it in its folder: a name says which of them it is (two
    // LICENSE.txt files of a model's own both kept as LICENSE (original).txt, say).
    const names = new Map<string, Set<string>>();
    const namesIn = (folder: string | null | undefined) => {
      const key = folder ?? "";
      if (!names.has(key)) names.set(key, new Set());
      return names.get(key)!;
    };
    for (const row of planned2.rows) namesIn(row.folder).add(row.filename.toLowerCase());
    // One given the role takes the slot, as it does on a model that has one (D4-J): the first of them.
    const given = plan.kept.find((one) => one.role === "PREPARED");
    for (const one of plan.kept) {
      const safeName = freePlateFilename(one.staged.safeName, namesIn(one.folder));
      namesIn(one.folder).add(safeName.toLowerCase());
      // The first sliced file takes the model's empty slot; any after it are kept as supporting files (D4-J).
      const sliced =
        one.role === "PREPARED" || (!one.role && (isPreparedPrintFilename(safeName) || !!one.staged.metadata));
      const role = (given ? one === given : sliced && !prepared) ? "PREPARED" : "SUPPORTING";
      if (role === "PREPARED") prepared = true;
      const storagePath = await renderPrintFileStoragePath(planned, safeName, one.folder, chosen);
      chosen.add(storagePath);
      one.rowId = newRowId();
      const row: Prisma.PrintFileUncheckedCreateInput = {
        id: one.rowId,
        printId: id,
        filename: safeName,
        folder: one.folder,
        mime: mimeFromContentType(one.mime, safeName),
        role,
        storagePath,
        size: one.staged.size,
        contentSha256: one.staged.contentSha256,
        metadata: (one.staged.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
        importedFrom: one.importedFrom ?? null,
      };
      fileRows.push(row);
      placing.push({ staged: one.staged.file, candidates: [path.join(STORAGE, storagePath)], row });
    }
    const placed = await placeAll(op, placing);
    for (const [at, { row }] of placing.entries()) row.storagePath = path.relative(STORAGE, placed[at]);
  } catch (err) {
    throw await abandon(op, err);
  }

  const made = await commit(
    op,
    async (tx) => {
      const name = await freeNameIn(tx, userId, plan.baseName, categoryId, planned.name);
      // Its pictures folder follows the name too; nothing is in it yet.
      const home = name === planned.name ? assetsPath : await newAssetHome({ ...planned, name });
      const print = await tx.print.create({
        data: {
          id,
          userId,
          name,
          nameNormalized: name.trim().toLowerCase(),
          title: meta.title ?? null,
          notes: meta.notes ?? null,
          creator: plan.creator,
          tags: planned.tags,
          categoryId,
          categorySource: categoryId ? (meta.categorySource ?? "MANUAL") : null,
          authorId: plan.authorId,
          sourceProvider: meta.sourceProvider ?? null,
          sourceExternalId: meta.sourceExternalId ?? null,
          unfillableGaps: meta.unfillableGaps ?? [],
          generatorScriptWithheld: meta.generatorScriptWithheld ?? false,
          copiedFromId: meta.copiedFromId ?? null,
          originalId: meta.originalId ?? null,
          remoteSource: meta.remoteSource ?? undefined,
          assetsPath: home,
          preparedMetadata: (plan.preparedMetadata as Prisma.InputJsonValue | null) ?? undefined,
          // In the same commit as its files: achievements count models by it, and none is counted half made.
          createdWith: meta.createdWith?.kind ?? null,
          createdWithRef: meta.createdWith?.ref ?? null,
          ...meta.licenseColumns,
        },
      });
      // In bulk: a model can bring thousands of files.
      await tx.plate.createMany({ data: plateRows });
      await tx.printFile.createMany({ data: fileRows });
      const plates = await tx.plate.findMany({ where: { printId: id }, orderBy: { position: "asc" } });
      const prepared = fileRows.find((row) => row.role === "PREPARED");
      const written = prepared
        ? await tx.print.update({ where: { id }, data: { preparedFileId: prepared.id } })
        : print;
      return { print: written, plates };
    },
    {
      result: () => ({ printId: id, ...(sources ? { sources } : {}) }),
      reread: async () => {
        const again = await createdModel(id);
        if (!again) throw new Error("The new model's row is gone");
        return again;
      },
    },
  );
  // Named apart from a model saved meanwhile: its files went where the planned name put them, and follow it once the
  // turn is over.
  return made.print.name === planned.name ? made : { ...made, follow: true };
}

type Placing = { staged: string; candidates: string[]; row: { storagePath: string } };

/** Each plate's row and place, named apart from one another, for one journalled step to place them all. */
async function planPlates(
  printId: string,
  inputs: NewPlateInput[],
  staged: StagedPlate[],
  plateAt: (filename: string, position: number, folder: string | null) => Promise<string>,
): Promise<{ rows: Prisma.PlateUncheckedCreateInput[]; placing: Placing[] }> {
  const rows: Prisma.PlateUncheckedCreateInput[] = [];
  const placing: Placing[] = [];
  const names = new Map<string, Set<string>>();
  for (const [position, input] of inputs.entries()) {
    const one = staged[position];
    const folder = normalizeFolder(input.folder);
    const taken = names.get(folder ?? "") ?? new Set<string>();
    names.set(folder ?? "", taken);
    // A LICENSE.txt at the top level is kept apart from Thingport's own, as any file of the model's is (D4-O).
    const filename = freePlateFilename(keptFileName(normalizeFileName(input.filename), folder), taken);
    taken.add(filename.toLowerCase());
    const storagePath = await plateAt(filename, position, folder);
    const row: Prisma.PlateUncheckedCreateInput = {
      printId,
      position,
      filename,
      folder,
      mime: input.mime || guessMimeFromPath(filename) || "application/octet-stream",
      // A tool's plate reads the tool's file, whose path under storage is only reserved.
      size: one.file
        ? (input.size ?? (await fs.stat(one.file)).size)
        : await resolveSize(input, input.sourcePath ?? null),
      storagePath,
      sourcePath: input.sourcePath ?? null,
      sourceInstanceId: input.sourceInstanceId ?? null,
      profile: input.profile == null ? undefined : (input.profile as Prisma.InputJsonValue),
      contentSha256: one.contentSha256,
    };
    rows.push(row);
    if (one.file) placing.push({ staged: one.file, candidates: plateCandidates(storagePath, printId), row });
  }
  return { rows, placing };
}

/** A repair's plates in place of all the model's old ones, in one operation: the downloads placed, any old plate's file
 *  still on disk journalled to go after the commit (Journal 5), and one commit removes the old rows and writes the new.
 *  A failure, or a crash, leaves the model as it was. Thumbnails and formats are made in the caller's turn after. */
export async function replacePlatesIn(
  lane: Lane,
  print: Print & { plates: Plate[] },
  inputs: NewPlateInput[],
): Promise<Plate[]> {
  assertLane(lane, print.id);
  const staged: StagedPlate[] = [];
  try {
    for (const input of inputs) staged.push(await stagePlate(input));
    const begun = await beginOp(lane, "repair", { printId: print.id, userId: print.userId });
    if ("replay" in begun) throw new Error("A repair has no key to replay");
    const { op } = begun;
    const old = new Set(print.plates.map((plate) => plate.id));
    let rows: Prisma.PlateUncheckedCreateInput[];
    try {
      // The new files take the old plates' names and places where their files are gone.
      const planned = await planPlates(print.id, inputs, staged, await plateStoragePaths(print, old));
      await intend(
        op,
        await Promise.all(
          print.plates.filter((plate) => !plate.sourcePath).map((plate) => removalOf(managedPlatePath(plate))),
        ),
      );
      const placed = await placeAll(op, planned.placing);
      for (const [at, { row }] of planned.placing.entries()) row.storagePath = path.relative(STORAGE, placed[at]);
      rows = planned.rows;
    } catch (err) {
      throw await abandon(op, err);
    }
    const plates = await commit(
      op,
      async (tx) => {
        await lockPlateList(tx, print.id);
        await tx.plate.deleteMany({ where: { id: { in: [...old] } } });
        await tx.plate.createMany({ data: rows });
        // The reading of plate 0 described a plate that has gone.
        await tx.print.update({ where: { id: print.id }, data: { preparedMetadata: Prisma.JsonNull } });
        return tx.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
      },
      { reread: () => prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } }) },
    );
    for (const plate of plates) await sniffPlate(lane, plate, plate.sourcePath ?? "current");
    if (plates.some(readsProfileFacts)) {
      lane.afterCommit("profile fill", async () => {
        const { scheduleProfileFill } = await import("./printProfileService");
        scheduleProfileFill(print.id);
      });
    }
    return plates;
  } finally {
    for (const one of staged) await one.dispose();
  }
}

/** The plate's place, and beside it in a folder named after the model when another model's save takes it first. */
function plateCandidates(storagePath: string, printId: string): string[] {
  const fallback = path.join(path.dirname(storagePath), printId, path.basename(storagePath));
  return [storagePath, ...(path.basename(path.dirname(storagePath)) === printId ? [] : [fallback])].map((one) =>
    path.join(STORAGE, one),
  );
}

/** The planned name, or the next free one when another model took it meanwhile: new models of one owner and category
 *  are named one at a time, in their commits. A rename landing at the same moment answers a named 409. */
async function freeNameIn(
  tx: Prisma.TransactionClient,
  userId: string,
  baseName: string,
  categoryId: string | null,
  planned: string,
): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('model-names'), hashtext(${`${userId}:${categoryId ?? ""}`}))`;
  const taken = await tx.print.count({ where: { userId, categoryId, nameNormalized: planned.trim().toLowerCase() } });
  return taken ? availableModelName(userId, baseName, categoryId, undefined, tx) : planned;
}

/** The key an import job sets for the model its link makes (`item:<ImportJobItem id>`), so a create anywhere in that
 *  link's import saves under it without each provider passing it on. */
const importKeys = new AsyncLocalStorage<string>();

export function withImportKey<T>(key: string, fn: () => Promise<T>): Promise<T> {
  return importKeys.run(key, fn);
}

/** The import key the create running now saves under, if an import job set one. */
export const currentImportKey = (): string | null => importKeys.getStore() ?? null;

/** The sources of models saved under keys starting `prefix` (a consume run's) that are still in the library, each with
 *  its model, for a run to leave alone: a model deleted since gives its sources back, to be imported again. */
export async function savedSources(prefix: string): Promise<Map<string, string>> {
  const ops = await prisma.modelOperation.findMany({
    where: { kind: "create", status: "COMMITTED", clientKey: { startsWith: prefix } },
    select: { printId: true, result: true },
  });
  const ids = ops.flatMap((op) => (op.printId ? [op.printId] : []));
  const there = new Set(
    (await prisma.print.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((print) => print.id),
  );
  return new Map(
    ops.flatMap((op) =>
      op.printId && there.has(op.printId)
        ? ((op.result as { sources?: string[] } | null)?.sources ?? []).map((source): [string, string] => [
            source,
            op.printId!,
          ])
        : [],
    ),
  );
}

/** The model an earlier create under `key` was for, when it was this owner's. */
async function modelOfKey(key: string, userId: string): Promise<string | null> {
  const prior = await prisma.modelOperation.findUnique({
    where: { clientKey: key },
    select: { printId: true, userId: true, kind: true },
  });
  return prior?.kind === "create" && prior.userId === userId ? prior.printId : null;
}

async function createdModel(printId: string): Promise<{ print: Print; plates: Plate[] } | null> {
  const print = await prisma.print.findUnique({ where: { id: printId } });
  if (!print) return null;
  const plates = await prisma.plate.findMany({ where: { printId }, orderBy: { position: "asc" } });
  return { print, plates };
}

/** What follows a new model's commit, outside its turn: each plate's thumbnail, format and shared-copy check, each
 *  file's shared-copy check, LICENSE.txt, and the fills and AI checks. Never throws: the model is saved. */
async function afterCreate(
  userId: string,
  { print, plates }: { print: Print; plates: Plate[] },
  plan: NewModelPlan,
  { describe, classify }: { describe: boolean; classify: boolean },
): Promise<void> {
  for (const [at, plate] of plates.entries()) {
    if (plate.sourcePath === null) await sniffPlate(undefined, plate, "current");
    else await sniffPlate(undefined, plate, plate.sourcePath);
    await markSharedPlate(plate, plan.staged[at]);
  }
  for (const one of plan.kept) await markSharedFile(one);
  if (plan.meta.licenseColumns?.licenseReadAt) await afterLicenseChange(print.id);
  else if (print.sourceProvider) scheduleLicenseFill(print.id);
  if (plates.some(readsProfileFacts)) {
    // Loaded when used: the service reaches this file.
    const { scheduleProfileFill } = await import("./printProfileService");
    scheduleProfileFill(print.id);
  }
  // Background classification is intentionally detached: importing a model must not wait for,
  // or fail because of, a third-party AI provider.
  const quiet = importingQuietly();
  if (!print.categoryId && classify && !quiet) enqueueAiCategorization(userId, print.id);
  if (describe && !quiet) enqueueAiDescription(userId, print.id);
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

/** The same for a supporting file saved in a new model's create. */
async function markSharedFile({ staged, rowId }: KeptFile): Promise<void> {
  if (rowId) await markSharedFileRow(rowId, staged);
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

async function completePlateUpload(
  db: Prisma.TransactionClient,
  claim: PlateUploadClaim,
  plate: Pick<Plate, "id" | "filename">,
) {
  const completed = await db.plateUploadAttempt.updateMany({
    where: { ...claim, status: "pending" },
    data: { status: "complete", plateId: plate.id, filename: plate.filename, claimToken: null, leaseExpiresAt: null },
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
      await completePlateUpload(prisma, claim, existing);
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

  if (input.fileKey && (await prisma.modelOperation.findUnique({ where: { clientKey: input.fileKey } }))) {
    throw new HttpError(409, "This request's key was already used for a different file", "operation_key_reused");
  }
  const attempt = await prisma.plateUploadAttempt.findUnique({ where });
  // An upload ID names one file: other bytes under it are another file, which a replay would report as saved.
  if (attempt && attempt.contentSha256 !== contentSha256) {
    throw new HttpError(409, "This upload ID was already used for a different file", "operation_key_reused");
  }
  if (attempt?.status === "complete") {
    const completedPlate = attempt.plateId
      ? await prisma.plate.findFirst({ where: { id: attempt.plateId, printId: print.id } })
      : null;
    if (!completedPlate) throw new HttpError(409, "The original plate upload is no longer available");
    // Answered as first saved: a rename since doesn't change what the first request was told.
    return {
      record: { ...completedPlate, filename: attempt.filename ?? completedPlate.filename },
      effectivePath: null,
    };
  }

  if (attempt && attempt.status !== "pending" && attempt.status !== "failed") {
    throw new HttpError(409, "The plate upload attempt has an invalid status");
  }

  if (await claimPlateUpload(claim, contentSha256)) {
    return createClaimedPlateUpload(lane, print, input, claim, contentSha256, o);
  }
  // Not waited for in the turn: no other upload of this model can finish while it's held, so a live claim is one a
  // stopped process left, and the client retries once its lease has run out.
  throw new HttpError(409, "The matching plate upload is still processing", "operation_in_progress");
}

/** Removes one of the model's plates and its file. The only plate goes only while a script or CAD file stays (Q1):
 *  otherwise the model is deleted instead. */
export async function removePlate(print: Pick<Print, "id">, plateId: string): Promise<void> {
  // A rename moves its files after its names commit, in its turn: so the file this row names is the one removed.
  await withModel(print.id, "remove-plate", (lane) => removePlateIn(lane, print, plateId));
}

/** removePlate, in a turn of the model's lane. */
export async function removePlateIn(lane: Lane, print: Pick<Print, "id">, plateId: string): Promise<void> {
  assertLane(lane, print.id);
  const row = await prisma.plate.findFirst({ where: { id: plateId, printId: print.id } });
  if (!row) throw new HttpError(404, "Plate not found");
  // Its pictures' folder, read in the turn, where no rename moves it, and before the rows commit, so nothing read after
  // them can fail a removal that went through. The caller's copy may be from before a rename moved it.
  const home = await printAssetHome(print.id);
  // Its file goes once the rows commit (Journal 5): a failure leaves the plates as they were. A tool's plate reads the
  // tool's file, which stays.
  await removeWithRows(lane, print.id, "remove-plate", row.sourcePath ? [] : [managedPlatePath(row)], async (tx) => {
    await lockPlateList(tx, print.id);
    const plates = await tx.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    if (!plates.some((p) => p.id === plateId)) throw new HttpError(404, "Plate not found");
    const files = await tx.printFile.findMany({
      where: { printId: print.id, role: "SUPPORTING" },
      select: { id: true, filename: true, folder: true, role: true },
    });
    if (canRemove({ plates, files }, { id: plateId, role: "plate" }) === "last-plate") {
      throw new HttpError(409, "Cannot remove the only plate of a print; delete the print instead.");
    }
    // The model's print facts read of its first plate go with it, in the same commit: the read of the next first plate
    // after the turn only fills them again, and one that fails leaves none rather than the removed plate's (Fs 3).
    if (plates[0].id === plateId) {
      await tx.print.update({ where: { id: print.id }, data: { preparedMetadata: Prisma.JsonNull } });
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
  await removePlatePictures(row.id, home);
  if (row.position === 0) await refreshAutoPreparedMetadata(print.id);
}

/** Makes one of the model's plates a supporting file, or its prepared print (the one before kept as a supporting file),
 *  in a turn of its lane: its file moves to where a file of that name goes (`name`, when it's renamed too), and its row
 *  becomes a file's in the same operation (Journal 1, 3). The model's only plate, and a tool's, stay plates. Returns
 *  the file's row. */
export async function plateToFileIn(
  lane: Lane,
  print: Print,
  plateId: string,
  role: "SUPPORTING" | "PREPARED",
  facts: ReadFacts | null = null,
  name?: string,
): Promise<PrintFile> {
  assertLane(lane, print.id);
  const row = await prisma.plate.findFirst({ where: { id: plateId, printId: print.id } });
  if (!row) throw new HttpError(404, "Plate not found");
  if (row.sourcePath) throw new HttpError(409, "A tool's file stays one of its model's plates", "tool_plate");
  // A print profile's plate carries what's known of the profile, which a file beside the plates can't hold.
  if (row.sourceInstanceId) {
    throw new HttpError(409, "A print profile's file stays one of its model's plates", "profile_plate");
  }
  // Read before the turn (Lane 4), and taken while the file is still where they were read: a sliced 3MF is known by
  // what it holds as well as by its name.
  const held = role === "PREPARED" && !!facts && (await factsHold(facts, row.storagePath));
  const metadata = held && facts ? facts.metadata : null;
  // Made the print as other than the file its facts were read from (written over since, or not there when they were
  // read): its hash may be of other bytes too, for the backfill to read again (Fs 3).
  const writtenOver = role === "PREPARED" && !held;
  if (role === "PREPARED" && !isPreparedPrintFilename(row.filename) && !metadata) {
    throw new HttpError(400, "Only a sliced file can be the model's prepared print", "not_sliced");
  }
  const onlyPlate = () => new HttpError(409, "A model's only plate stays a plate", "last_plate");
  if ((await prisma.plate.count({ where: { printId: print.id } })) <= 1) throw onlyPlate();
  // A prepared print it replaces becomes a supporting file, so it's looked at before anything moves.
  if (role === "PREPARED") await assertPreparedStillThere(print.id);
  if (name !== undefined && !preservesFileExtension(row.filename, name)) {
    throw new HttpError(400, "Keep the file's original extension");
  }
  const kept = keptFileName(normalizeFileName(name ?? row.filename), row.folder);
  const filename = await availableFilename(print.id, kept, row.folder, { plateId: row.id });
  const storagePath = await printFileStoragePathFor(print, { ...row, plateId: row.id }, filename);
  const from = managedPlatePath(row);
  const to = path.join(STORAGE, storagePath);

  const begun = await beginOp(lane, "file-role", { printId: print.id, userId: print.userId });
  if ("replay" in begun) throw new Error("A role change has no key to replay");
  const { op } = begun;
  let moved: Moved | "stayed";
  // Written over after its facts were looked at and before the move first saw it: the move takes those bytes as the
  // file's, so its hash is cleared here, as the move can't tell.
  let overBeforeMove = false;
  try {
    // Staying where it is, it's looked at as a move would: no row is written for a file that isn't there.
    const found = from === to ? await stayed(from) : await move(op, from, to);
    if (found === "missing") throw new HttpError(409, "The file is missing from storage", "file_missing");
    moved = "was" in found ? found : "stayed";
    // Its facts are kept only while it's the file they were read from, right up to the commit; across disks, while
    // it's the copy the move made of that file. A rewrite during the move is the move's own row's (`bytesAfter`).
    const after = held ? factsMoved(facts, moved) : null;
    const now = await landedStill(to, "was" in found ? found.now : found);
    const stillHeld = !!after && now.ino === after.ino && now.size === after.size && now.mtimeNs === after.mtimeNs;
    if (metadata && !stillHeld) {
      throw new HttpError(409, "The file changed while it was being made the print; try again", "file_changed");
    }
    overBeforeMove = !!after && !stillHeld;
  } catch (err) {
    throw await abandon(op, err);
  }
  const file = await commit(
    op,
    async (tx) => {
      await lockPlateList(tx, print.id);
      const plates = await tx.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
      if (!plates.some((plate) => plate.id === row.id)) throw new HttpError(404, "Plate not found");
      if (plates.length <= 1) throw onlyPlate();
      // The model's print facts read of its first plate go with it, in the same commit: the read of the next first
      // plate after the turn only fills them again (Fs 3).
      if (plates[0].id === row.id) {
        await tx.print.update({ where: { id: print.id }, data: { preparedMetadata: Prisma.JsonNull } });
      }
      await tx.plate.delete({ where: { id: row.id } });
      await renumberPlates(
        tx,
        plates.filter((plate) => plate.id !== row.id).map((plate) => plate.id),
      );
      const made = await tx.printFile.create({
        data: {
          printId: print.id,
          filename,
          folder: row.folder,
          mime: row.mime,
          role,
          storagePath,
          ...bytesAfter(moved, row),
          ...(writtenOver || overBeforeMove ? { contentSha256: null } : {}),
          metadata: (metadata as Prisma.InputJsonValue | null) ?? undefined,
        },
      });
      if (role === "PREPARED") await makePreparedPrint(tx, print.id, made.id);
      return made;
    },
    {
      result: (made) => ({ fileId: made.id }),
      reread: async (result) =>
        prisma.printFile.findUniqueOrThrow({ where: { id: (result as { fileId: string }).fileId } }),
    },
  );
  await pruneEmptyStorageDirs(path.dirname(from)).catch(() => undefined);
  await deleteAdapted3mfs(row.id).catch((error: unknown) =>
    log.warn("couldn't remove a plate's adapted copies once it became a file", { plate: row.id, error }),
  );
  await removePlatePictures(row.id, print.assetsPath);
  if (row.position === 0) await refreshAfterRoleChange(print.id);
  return file;
}

/** Makes one of the model's supporting files, or its prepared print, a plate after its last, in a turn of its lane: its
 *  file moves to a plate's place and its row becomes a plate's in the same operation (Journal 1, 3). Only a file that
 *  makes a plate on its own can be one (canBePlate). The caller makes its thumbnail and format after the turn
 *  (sniffPlateAfter). */
export async function fileToPlateIn(lane: Lane, print: Print, fileId: string): Promise<Plate> {
  assertLane(lane, print.id);
  const row = await prisma.printFile.findFirst({
    where: { id: fileId, printId: print.id, role: { in: ["SUPPORTING", "PREPARED"] } },
  });
  if (!row || row.storagePath === PENDING_STORAGE_PATH) throw new HttpError(404, "File not found");
  if (!canBePlate(row.filename)) {
    throw new HttpError(400, "Only a model, laser or sliced file can be a plate", "not_a_plate");
  }
  const filename = await availableFilename(print.id, row.filename, row.folder, { fileId: row.id });
  const last = await prisma.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
  const position = (last._max.position ?? -1) + 1;
  const storagePath = await plateStoragePathFor(print, row, filename, position);
  const from = managedPrintFilePath(row);
  const to = path.join(STORAGE, storagePath);

  const begun = await beginOp(lane, "file-role", { printId: print.id, userId: print.userId });
  if ("replay" in begun) throw new Error("A role change has no key to replay");
  const { op } = begun;
  let moved: Moved | "stayed";
  try {
    // Staying where it is, it's looked at as a move would: no row is written for a file that isn't there.
    const found = from === to ? await stayed(from) : await move(op, from, to);
    if (found === "missing") throw new HttpError(409, "The file is missing from storage", "file_missing");
    moved = "was" in found ? found : "stayed";
    await landedStill(to, "was" in found ? found.now : found);
  } catch (err) {
    throw await abandon(op, err);
  }
  const plate = await commit(
    op,
    async (tx) => {
      await lockPlateList(tx, print.id);
      const now = await tx.plate.aggregate({ where: { printId: print.id }, _max: { position: true } });
      if ((now._max.position ?? -1) + 1 !== position) throw new PlateListChangedError();
      // Its row goes first: the plate takes its place and its name. A prepared print's slot empties with it (SetNull).
      await tx.printFile.delete({ where: { id: row.id } });
      return tx.plate.create({
        data: {
          printId: print.id,
          position,
          filename,
          folder: row.folder,
          mime: row.mime || guessMimeFromPath(filename) || "application/octet-stream",
          storagePath,
          ...bytesAfter(moved, row),
        },
      });
    },
    {
      result: (made) => ({ plateId: made.id }),
      reread: async (result) =>
        prisma.plate.findUniqueOrThrow({ where: { id: (result as { plateId: string }).plateId } }),
    },
  );
  await pruneEmptyStorageDirs(path.dirname(from)).catch(() => undefined);
  if (position === 0) await refreshAfterRoleChange(print.id);
  // A 3MF made a plate again is read as any other. Loaded when used: the service reaches this file.
  if (readsProfileFacts(plate)) {
    lane.afterCommit("profile fill", async () => {
      const { scheduleProfileFill } = await import("./printProfileService");
      scheduleProfileFill(print.id);
    });
  }
  return plate;
}

/** The last look before a role change commits: no row is written for a file that isn't at `to` (Journal 1), nor for
 *  one that isn't `expected`, the file a move landed or the one found staying there, as the row keeps what was known
 *  of that (Fs 3). */
async function landedStill(to: string, expected: Stamp): Promise<Extract<FileState, { state: "file" }>> {
  // Looked at as a move looks: a link at its place is no file of the model's (Fs 1).
  const now = await entryState(to, "rename.look");
  if (now.state !== "file") throw new HttpError(409, "The file is missing from storage", "file_missing");
  // Its change time where the move knows it as it landed (a copy across disks): a write since that put the size and
  // modified time back is seen too.
  if (
    now.ino !== expected.ino ||
    now.size !== expected.size ||
    now.mtimeNs !== expected.mtimeNs ||
    (expected.ctimeNs !== undefined && now.ctimeNs !== expected.ctimeNs)
  ) {
    throw new HttpError(409, "The file changed while it was being moved; try again", "file_changed");
  }
  return now;
}

/** The model's print facts after a role change moved its first plate: the change is saved, so one that fails is
 *  logged, and the next change to the first plate reads them again. */
async function refreshAfterRoleChange(printId: string): Promise<void> {
  await refreshAutoPreparedMetadata(printId).catch((error: unknown) =>
    log.warn("couldn't read the model's print facts again after a role change", { print: printId, error }),
  );
}

/** A sliced file's facts as read before a turn, with the file they were read from: its inode, size and mtime then, and
 *  its change time where it's known. */
export type ReadFacts = { ino: string; size: number; mtimeNs: string; ctimeNs?: string; metadata: unknown };

/** Whether `file` is the one `facts` were read from: its inode, size and mtime, and its change time where both know it,
 *  which a write that puts the size and mtime back still moves. Never compared across a rename, which moves it too: a
 *  move carries the facts to where it landed (factsMoved). */
export function readFrom(file: { ino: string; size: number; mtimeNs: string; ctimeNs?: string }, facts: ReadFacts) {
  return (
    file.ino === facts.ino &&
    file.size === facts.size &&
    file.mtimeNs === facts.mtimeNs &&
    (file.ctimeNs === undefined || facts.ctimeNs === undefined || file.ctimeNs === facts.ctimeNs)
  );
}

/** The facts, while the file at `storagePath` is still the one they were read from (its inode, size and mtime, which a
 *  rename keeps); else null, so a file written over while its request waited isn't taken for the one read. */
export async function factsStill(facts: ReadFacts | null, storagePath: string): Promise<unknown> {
  return facts && (await factsHold(facts, storagePath)) ? facts.metadata : null;
}

/** Whether the file at `storagePath` is still the one `facts` were read from. One that isn't was written over since:
 *  what was read of its bytes then, its hash among it, is of other bytes (Fs 3). */
export async function factsHold(facts: ReadFacts, storagePath: string): Promise<boolean> {
  const now = await entryState(path.join(STORAGE, storagePath), "rename.look");
  return now.state === "file" && readFrom(now, facts);
}

/** The facts, at the place a move put their file: a rename keeps the file, a copy across disks is of the file found.
 *  When the file moved isn't the one they were read from, they're answered with a stamp no file has (not as read: a
 *  copy on another disk may share the inode number), so nothing takes them and the row's hash goes too; null when it
 *  was written to as it moved, which the move's own row answers for (`bytesAfter`). */
export function factsMoved(facts: ReadFacts | null, moved: Moved | "stayed"): ReadFacts | null {
  if (!facts || moved === "stayed") return facts;
  if (moved.rewritten) return null;
  const { was, now } = moved;
  return readFrom(was, facts)
    ? { ...facts, ino: now.ino, size: now.size, mtimeNs: now.mtimeNs, ctimeNs: now.ctimeNs }
    : { ...facts, ino: "", size: -1 };
}

/** A plate's thumbnail and format, made once the turn that saved it has ended (Lane 4). Never throws. */
export async function sniffPlateAfter(plate: Plate): Promise<void> {
  await sniffPlate(undefined, plate, "current");
}

/** Whether a file makes a plate on its own: a model file, a laser file, a sliced file or an F3D design, as an upload of
 *  only such files makes plates of them. */
export function canBePlate(name: string): boolean {
  // What a computer leaves among files is never one, whatever its extension ("._part.stl").
  if (isJunk(name)) return false;
  const kind = kindOfStored(name);
  return kind === "laser" || kind === "sliced" || LEGACY.libraryPlate.has(path.extname(name).toLowerCase());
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
  return withModel(print.id, "rename-plates", (lane) => applyPlateRenamesIn(lane, print, edits));
}

/** applyPlateRenames, in a turn of the model's lane the caller holds. */
async function applyPlateRenamesIn(lane: Lane, print: Print, edits: PlateRename[]): Promise<Plate[]> {
  assertLane(lane, print.id);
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
      // A LICENSE.txt at the top level is kept apart from Thingport's own, as any file of the model's is (D4-O).
      return { plate, target: keptFileName(normalizeFileName(filename), plate.folder) };
    });
    // Every file the new names will move is looked at first, so a disk that can't answer, or a file that's gone, stops
    // this with no name recorded. A move that fails after the commit keeps its source readable, and the same rename
    // again retries it.
    for (const { plate } of planned) {
      if (plate.sourcePath) continue;
      // As its move looks, not following a link (Fs 1).
      if ((await entryState(managedPlatePath(plate), "rename.look")).state !== "file") {
        throw new HttpError(409, "The file is missing from storage", "file_missing");
      }
    }
    // So is each plate a swap left waiting aside, which the moves after the commit may put in place.
    const renaming = new Set(planned.map(({ plate }) => plate.id));
    for (const plate of plates) {
      if (!renaming.has(plate.id) && isWaitingAside(plate, print.id)) {
        await entryState(managedPlatePath(plate), "rename.look");
      }
    }

    const movingNames = new Set(
      planned
        .filter(({ plate, target }) => target.toLowerCase() !== plate.filename.toLowerCase())
        .map(({ plate }) => plate.id),
    );
    const takenByFolder = new Map<string | null, Set<string>>();
    // The files beside the plates too: a name says which of the model's files it is.
    const files = await tx.printFile.findMany({
      where: { printId: print.id, role: { not: "LICENSE" }, storagePath: { not: PENDING_STORAGE_PATH } },
      select: { filename: true, folder: true },
    });
    // How many of the plates and files staying keep each name in a folder, other than the plates this request names,
    // counted once for every plate's check.
    const keptOutside = new Map<string, number>();
    const keptKey = (folder: string | null, filename: string) => JSON.stringify([folder, filename.toLowerCase()]);
    const kept = [
      ...plates
        .filter((plate) => !movingNames.has(plate.id))
        .map((plate) => ({ ...plate, named: renaming.has(plate.id) })),
      ...files.map((file) => ({ ...file, named: false })),
    ];
    for (const one of kept) {
      const taken = takenByFolder.get(one.folder) ?? new Set<string>();
      taken.add(one.filename.toLowerCase());
      takenByFolder.set(one.folder, taken);
      if (one.named) continue;
      keptOutside.set(keptKey(one.folder, one.filename), (keptOutside.get(keptKey(one.folder, one.filename)) ?? 0) + 1);
    }
    // The names a plate of this request kept, so another of it asking for the same one is numbered.
    const claimed = new Set<string>();
    const updated: Plate[] = [];
    for (const { plate, target } of planned) {
      const taken = takenByFolder.get(plate.folder) ?? new Set<string>();
      // Only its case changing: kept, unless another plate or file of its folder keeps that name (as a model from
      // before the names were numbered apart can). A plate this request moves to another name leaves it; of two it
      // names that keep it, the first in the request does, so the same request again keeps what this one saved.
      const key = keptKey(plate.folder, target);
      const clash = !movingNames.has(plate.id) && ((keptOutside.get(key) ?? 0) > 0 || claimed.has(key));
      if (!movingNames.has(plate.id) && !clash) claimed.add(key);
      const filename = movingNames.has(plate.id) || clash ? freePlateFilename(target, taken) : target;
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
    // A disk's error too, logged with its cause.
    log.error("a renamed plate's file couldn't be moved", { print: print.id, err: error });
    throw Object.assign(
      new HttpError(500, "The new names are saved, but a file couldn't be moved; try again", "rename_unfinished"),
      { cause: error },
    );
  }
  // The names and files are moved: a refresh of the print facts that fails is logged, as after a role change.
  if (renamed.some((plate) => plate.position === 0)) await refreshAfterRoleChange(print.id);
  return renamed;
}

/** Renames one plate, numbering apart from a sibling already using its target name. */
export async function renamePlate(print: Print, plateId: string, filename: string): Promise<string> {
  const [renamed] = await applyPlateRenames(print, [{ plate_id: plateId, filename }]);
  return renamed.filename;
}

/** renamePlate, in a turn of the model's lane the caller holds. */
export async function renamePlateIn(lane: Lane, print: Print, plateId: string, filename: string): Promise<string> {
  const [renamed] = await applyPlateRenamesIn(lane, print, [{ plate_id: plateId, filename }]);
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
