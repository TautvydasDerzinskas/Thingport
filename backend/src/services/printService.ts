import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { HttpError } from "../utils/fileUtils";
import { normalizeFileName, numberedName } from "../files/names";
import { STORAGE } from "../config";
import { prisma } from "../db";
import { slicerPicture } from "../files/slicerPicture";
import { listZipEntries, readZipEntry } from "../utils/zipReader";
import { photoJpeg } from "./imageProcessing";
import {
  adoptLegacyAsset,
  ASSET_SUBFOLDERS,
  assetExists,
  assetPath,
  assetTarget,
  descriptionImageFile,
  galleryImageFile,
  galleryThumbFile,
  ownedAssetFiles,
  plateAssetHome,
  plateGlbFile,
  plateRenderFile,
  COLOR_RENDER_FILE_TAG,
  plateThumbFile,
  removeAsset,
  removePlateAssets,
  type AssetFile,
  type AssetHome,
} from "./modelAssets";
import { Prisma, type Plate, type Print } from "@prisma/client";
import {
  DEFAULT_STORAGE_TEMPLATE,
  renderAssetsPath,
  renderFilePath,
  sanitizePathSegment,
  STORAGE_TEMPLATE_TOKENS,
  templateUses,
  validateStorageTemplate,
  type PrintLike,
  type PrintTemplateValues,
  PATH_SEGMENT_MAX,
} from "../modelFiles/template";
import { printTemplateValues } from "../modelFiles/templateValues";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { entryState, sameEntry } from "../modelFiles/storageFs";
import { abandon, beginOp, bytesAfter, commit, move, sameStamp, type Moved, type Op } from "../modelFiles/journal";
import { createLogger } from "../logger";
import { assertLane, assertNoLane, inTurnOf, withModel, type Lane } from "../modelFiles/lane";

export {
  DEFAULT_STORAGE_TEMPLATE,
  normalizeStorageTemplate,
  samplePlateStoragePaths,
  sanitizePathSegment,
  STORAGE_TEMPLATE_TOKENS,
  validateStorageTemplate,
} from "../modelFiles/template";

/** Renders the on-disk relative path for one plate of a print using the storage template.
 * Every user's files live under their own u-<userId> segment beneath the (instance-wide)
 * rendered template, invisibly -- the template's own tokens/UX are unaware of it. */
export async function renderPlateStoragePath(
  print: PrintLike,
  plateFilename: string,
  platePosition: number,
  folder?: string | null,
  template?: string | null,
): Promise<string> {
  const safeTemplate = validateStorageTemplate(template ?? (await getStorageTemplate()));
  const printValues = await printTemplateValues(print, safeTemplate);
  return freePlatePath(
    renderFilePath(print, safeTemplate, printValues, plateFilename, platePosition, folder),
    print.id,
  );
}

/** What already holds a path, so it counts as free for that one: it's where it is. `at` is where its file is now, which
 *  a folder that folds case also finds at a case-only rename's target. */
/** `replacing`: plates a repair's commit removes, whose places count as free where nothing is on disk there. */
type PathOwner = {
  plateId?: string;
  printFileId?: string;
  assetsOf?: string;
  at?: string;
  replacing?: ReadonlySet<string>;
  /** Its own file is gone and stored again: a place its own row reserves is free only while nothing is there. */
  refill?: boolean;
};

async function pathTaken(relative: string, owner: PathOwner = {}): Promise<boolean> {
  return (await placeAt(relative, owner)) !== "free";
}

/** What's at `relative`: free, taken, or `blocked`, a folder on its way being a file, which no other name in that
 *  folder gets past either. */
async function placeAt(relative: string, owner: PathOwner): Promise<"free" | "taken" | "blocked"> {
  const abs = path.join(STORAGE, relative);
  const reserved = await reservedBy(relative, owner);
  if (reserved === "own" && !owner.refill) return "free";
  // Anything there is in the way, a folder or a link that leads nowhere too, unless it's the owner's own file. A look
  // that fails throws: nothing is saved over a file it couldn't see. A folder on the way being a file blocks every
  // name in it, also one a row reserves, so no numbered name is tried.
  const there = await entryState(abs, "path.taken");
  if (there.state === "not-a-file" && there.blocked) return "blocked";
  if (reserved === "other") return "taken";
  if (there.state === "missing") return "free";
  return owner.at && (await sameEntry(owner.at, abs, "path.taken")) ? "free" : "taken";
}

/** Whose row reserves `relative`: the owner's own, another's, or none. */
async function reservedBy(relative: string, owner: PathOwner): Promise<"own" | "other" | null> {
  const whose = (own: boolean) => (own ? "own" : "other");
  const plate = await prisma.plate.findUnique({ where: { storagePath: relative }, select: { id: true } });
  if (plate && !owner.replacing?.has(plate.id)) return whose(plate.id === owner.plateId);
  const file = await prisma.printFile.findUnique({ where: { storagePath: relative }, select: { id: true } });
  if (file) return whose(file.id === owner.printFileId);
  const assets = await prisma.print.findUnique({ where: { assetsPath: relative }, select: { id: true } });
  if (assets) return whose(assets.id === owner.assetsOf);
  return null;
}

/** renderPlateStoragePath for each plate of a model, with the template and its values read once. */
export async function plateStoragePaths(
  print: PrintLike,
  replacing?: ReadonlySet<string>,
): Promise<(filename: string, position: number, folder: string | null) => Promise<string>> {
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  return (filename, position, folder) =>
    freePlatePath(renderFilePath(print, template, values, filename, position, folder), print.id, { replacing });
}

/** Whether a new file could go at `relative`: no row, file or folder has it. */
export async function storagePathFree(relative: string): Promise<boolean> {
  return !(await pathTaken(relative));
}

/** Whether the file `printFileId` could move to `relative`: no other file, row or folder has it. */
export async function printFilePathFree(relative: string, printFileId: string): Promise<boolean> {
  return !(await pathTaken(relative, { printFileId }));
}

/** Whether a plate waiting aside for `relative` keeps waiting: while another file has it. A file in the way of its
 *  folder is refused (409), as no name in that folder gets past it, unless `refuse` is off: a plate the request didn't
 *  name then keeps waiting. */
async function stillWaits(relative: string, owner: PathOwner, refuse: boolean): Promise<boolean> {
  const place = await placeAt(relative, owner);
  if (place === "blocked" && refuse) throw new HttpError(409, `A file is in the way of the folder for ${relative}`);
  return place !== "free";
}

/** `relative`, unless another file has it: a template that doesn't tell two models apart (one saved before the
 *  rules), or names that only differ in characters a path can't hold. The file then goes in a folder named
 *  after its model's ID, beside where it would have been. */
async function freePlatePath(relative: string, printId: string, owner: PathOwner = {}): Promise<string> {
  if (!(await pathTaken(relative, owner))) return relative;
  const fallback = path.join(path.dirname(relative), printId, path.basename(relative));
  if (await pathTaken(fallback, owner)) throw new HttpError(409, `Storage path already exists: ${relative}`);
  return fallback;
}

/** A supporting or prepared file's place: beside the plates, numbered like "Notes (2).pdf" when one of the model's
 *  files already has its name. */
async function freePrintFilePath(
  relative: string,
  owner: PathOwner = {},
  taken?: ReadonlySet<string>,
): Promise<string> {
  const name = normalizeFileName(path.basename(relative));
  let candidate = relative;
  for (let suffix = 2; ; suffix++) {
    if (!taken?.has(candidate)) {
      const place = await placeAt(candidate, owner);
      if (place === "free") return candidate;
      // Every number goes in the same folder: a file in that folder's way is in the way of them all.
      if (place === "blocked") throw new HttpError(409, `A file is in the way of the folder for ${relative}`);
    }
    if (suffix > 1000) throw new HttpError(409, `Storage path already exists: ${relative}`);
    candidate = path.join(path.dirname(relative), numberedName(name, suffix, PATH_SEGMENT_MAX));
  }
}

/** Where a new supporting or prepared file goes; `taken` holds places chosen for files not yet placed. */
export async function renderPrintFileStoragePath(
  print: PrintLike,
  filename: string,
  folder?: string | null,
  taken?: ReadonlySet<string>,
): Promise<string> {
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  return freePrintFilePath(renderFilePath(print, template, values, filename, null, folder), {}, taken);
}

/** Where one of the model's files goes as a supporting or prepared file under `filename`: a renamed one, or a plate
 *  that becomes one. Its own place again when that's where the name puts it, case aside (the move then goes through a
 *  temporary name); else the next free place, its own file and row not counting as in the way. */
export async function printFileStoragePathFor(
  print: PrintLike,
  file: { storagePath: string; folder: string | null; printFileId?: string; plateId?: string; refill?: boolean },
  filename: string,
): Promise<string> {
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  const relative = renderFilePath(print, template, values, filename, null, file.folder);
  // Its own place under another case, unless another file has that spelling, as a case-sensitive disk allows. A file
  // stored again whose place holds something else now, a folder or a link that leads nowhere, goes beside it instead.
  const own: PathOwner = file.refill
    ? { printFileId: file.printFileId, refill: true }
    : { printFileId: file.printFileId, plateId: file.plateId, at: path.join(STORAGE, file.storagePath) };
  if (relative.toLowerCase() === file.storagePath.toLowerCase() && !(await pathTaken(relative, own))) return relative;
  return freePrintFilePath(relative, own);
}

/** Where one of the model's supporting or prepared files goes as a plate under `filename` at `position`: its own place
 *  again when the name puts it there, case aside, else a plate's next free place, its own file and row not in the way. */
export async function plateStoragePathFor(
  print: PrintLike,
  file: { id: string; storagePath: string; folder: string | null },
  filename: string,
  position: number,
): Promise<string> {
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  const relative = renderFilePath(print, template, values, filename, position, file.folder);
  const own = { printFileId: file.id, at: path.join(STORAGE, file.storagePath) };
  if (relative.toLowerCase() === file.storagePath.toLowerCase() && !(await pathTaken(relative, own))) return relative;
  return freePlatePath(relative, print.id, own);
}

/** The model's pictures folder, chosen now if it has none yet: a model from before gets one the first time a
 *  picture of it is saved, and its older pictures follow when the storage move reaches it. */
export async function ensureAssetHome(printId: string, lane?: Lane): Promise<string> {
  const print = await prisma.print.findUnique({ where: { id: printId } });
  if (!print) throw new HttpError(404, "Print not found");
  if (print.assetsPath) return print.assetsPath;
  // Chosen in the caller's turn of the model, or a short one of its own: it's one of the model's paths.
  return inTurnOf(lane, printId, "pictures-folder", () => chooseAssetHome(printId));
}

/** The pictures folder a model not yet written will have: chosen with its files, recorded with its row. */
export async function newAssetHome(print: PrintLike): Promise<string> {
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  return freePlatePath(renderAssetsPath(print, template, values), print.id, { assetsOf: print.id });
}

async function chooseAssetHome(printId: string): Promise<string> {
  const print = await prisma.print.findUnique({ where: { id: printId } });
  if (!print) throw new HttpError(404, "Print not found");
  if (print.assetsPath) return print.assetsPath;
  const template = validateStorageTemplate(await getStorageTemplate());
  const values = await printTemplateValues(print, template);
  const chosen = await freePlatePath(renderAssetsPath(print, template, values), print.id, { assetsOf: print.id });
  try {
    await prisma.print.updateMany({ where: { id: printId, assetsPath: null }, data: { assetsPath: chosen } });
  } catch {
    // Another model took it in the meantime; the next picture tries again.
    throw new HttpError(409, "Couldn't choose a folder for the model's pictures; try again");
  }
  // Another picture saved at the same moment may have chosen first.
  const saved = await prisma.print.findUnique({ where: { id: printId }, select: { assetsPath: true } });
  return saved?.assetsPath ?? chosen;
}

async function ensurePlateAssetHome(plateId: string, lane?: Lane): Promise<string> {
  const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } });
  if (!plate) throw new HttpError(404, "Plate not found");
  return ensureAssetHome(plate.printId, lane);
}
export function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/** Neither imported nor a tool's: what merging and bulk assigning a category work on. */
export function isOwnUpload(print: Pick<Print, "sourceProvider" | "toolId">): boolean {
  return !print.sourceProvider && !print.toolId;
}

/** Throws 409 if `requested` is already taken in this category (for this user). Used for
 * explicit renames. */
export async function uniqueModelName(
  userId: string,
  requested: string,
  categoryId: string | null,
  excludeId?: string,
): Promise<string> {
  const base = sanitizePathSegment(requested, "Model");
  const existing = await prisma.print.findFirst({
    where: {
      userId,
      categoryId: categoryId ?? null,
      nameNormalized: normalizeName(base),
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
  });
  if (existing) throw new HttpError(409, `A print named "${base}" already exists in this category`);
  return base;
}

/** Auto-suffixes `requested` until it's free in this category (for this user). Used for
 * creation/reassignment. */
export async function availableModelName(
  userId: string,
  requested: string,
  categoryId: string | null,
  excludeId?: string,
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  const base = sanitizePathSegment(requested, "Model");
  let candidate = base;
  let suffix = 2;
  // Small categories in practice; a loop of sequential existence checks is simple and correct.
  for (;;) {
    const existing = await db.print.findFirst({
      where: {
        userId,
        categoryId: categoryId ?? null,
        nameNormalized: normalizeName(candidate),
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    if (!existing) return candidate;
    candidate = `${base} (${suffix})`;
    suffix += 1;
  }
}

/** `desiredFilename`, or one numbered apart from the model's other plates in the same folder: a name only has to be
 *  unique within its folder, as on disk. */
export async function availablePlateFilename(
  printId: string,
  desiredFilename: string,
  excludePlateId?: string,
  folder?: string | null,
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  return availableFilename(printId, desiredFilename, folder, { plateId: excludePlateId }, db);
}

/** `desiredFilename`, numbered apart from the model's other files in `folder`, its plates and the files beside them
 *  alike, so a name says which one it is. Thingport's own LICENSE.txt isn't one of them, and `except` leaves out the
 *  file being renamed. */
export async function availableFilename(
  printId: string,
  desiredFilename: string,
  folder: string | null | undefined,
  except: { plateId?: string; fileId?: string } = {},
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  const [plates, files] = await Promise.all([
    db.plate.findMany({
      where: { printId, folder: folder ?? null, ...(except.plateId ? { id: { not: except.plateId } } : {}) },
      select: { filename: true },
    }),
    db.printFile.findMany({
      where: {
        printId,
        folder: folder ?? null,
        role: { not: "LICENSE" },
        storagePath: { not: PENDING_STORAGE_PATH },
        ...(except.fileId ? { id: { not: except.fileId } } : {}),
      },
      select: { filename: true },
    }),
  ]);
  return freePlateFilename(desiredFilename, new Set([...plates, ...files].map((one) => one.filename.toLowerCase())));
}

/** `desiredFilename`, or "name (2).ext" and on where it's in `taken`, which holds lowercased names. */
export function freePlateFilename(desiredFilename: string, taken: ReadonlySet<string>): string {
  if (!taken.has(desiredFilename.toLowerCase())) return desiredFilename;
  const name = normalizeFileName(desiredFilename);
  for (let suffix = 2; ; suffix++) {
    const candidate = numberedName(name, suffix);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function managedPlatePath(plate: Pick<Plate, "storagePath">): string {
  return path.join(STORAGE, plate.storagePath);
}

/** Whether the plate's row, read again by id, still names the file it did: what a download asks once the file is
 *  open (utils/sendStored.ts). */
export async function plateStillNames(plate: Pick<Plate, "id" | "storagePath" | "sourcePath">): Promise<boolean> {
  const count = await prisma.plate.count({
    where: { id: plate.id, storagePath: plate.storagePath, sourcePath: plate.sourcePath },
  });
  return count > 0;
}

export async function pruneEmptyStorageDirs(start: string): Promise<void> {
  const root = path.resolve(STORAGE);
  let current = start;
  while (fsSync.existsSync(current) && path.resolve(current) !== root && path.resolve(current).startsWith(root)) {
    try {
      await fs.rmdir(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
}

const log = createLogger("relocate");

/** One journal operation for a pass of moves (Journal 1 to 5): each file is moved as it's planned, so the next plan
 *  finds its place taken on disk, and every row's new place is written in one commit with the operation. A failure
 *  puts every file back. The operation is begun at the first move, so a pass with nothing to move writes nothing. */
class Relocation {
  moved = 0;
  /** Where the files that weren't there to move were, their rows left as they were; and where the moved ones were. */
  readonly missing: string[] = [];
  readonly movedFrom: string[] = [];
  /** Where the files found staying were. */
  readonly stayed: string[] = [];
  private op: Op | null = null;
  private readonly writes: ((tx: Prisma.TransactionClient) => Promise<unknown>)[] = [];
  /** Each moved file's place and the file that landed there, looked at again right before the commit. */
  private readonly landed: { to: string; now: Moved["now"] }[] = [];
  constructor(
    private readonly lane: Lane,
    private readonly printId: string,
  ) {}

  private async begun(): Promise<Op> {
    if (this.op) return this.op;
    const begun = await beginOp(this.lane, "relocate", { printId: this.printId });
    if ("replay" in begun) throw new Error("A move has no key to replay");
    this.op = begun.op;
    return this.op;
  }

  /** Moves the file at `from` to `to`, and writes its row with `write` at the commit, told what was moved. A file that
   *  isn't there keeps its row, and is reported. */
  async move(
    from: string,
    to: string,
    write: (tx: Prisma.TransactionClient, moved: Moved) => Promise<unknown>,
  ): Promise<void> {
    const moved = await move(await this.begun(), from, to);
    if (moved === "missing") {
      log.warn("a file to move isn't there; its record keeps the old place", { from, to });
      this.missing.push(path.resolve(from));
      return;
    }
    this.writes.push((tx) => write(tx, moved));
    this.landed.push({ to, now: moved.now });
    this.moved += 1;
    this.movedFrom.push(path.resolve(from));
  }

  /** A file that stays where it is, looked at as a move would: one that isn't there is reported. */
  async stays(at: string): Promise<void> {
    // A folder there isn't the file either, nor a link, looked at as a move looks (Fs 1).
    if ((await entryState(at, "rename.look")).state !== "file") this.missing.push(path.resolve(at));
    else this.stayed.push(path.resolve(at));
  }

  /** A row change with no file to move, written at the commit. */
  record(write: (tx: Prisma.TransactionClient) => Promise<unknown>): void {
    this.writes.push(write);
  }

  async commit(): Promise<void> {
    if (!this.writes.length && !this.op) return;
    const op = await this.begun();
    // Each file still as it landed, its change time too, after every move of the pass: a row keeps nothing read of
    // other bytes (Fs 3), and one written to since puts the pass back.
    for (const { to, now } of this.landed) {
      // A look that fails puts the pass back too, rather than leave its files moved and their rows not.
      const same = await entryState(to, "rename.look").then(
        (state) => sameStamp(state, now),
        async (err: unknown) => {
          throw await abandon(op, err);
        },
      );
      if (same) continue;
      throw await abandon(
        op,
        new HttpError(409, "A file changed while the model's files were being moved; try again", "file_changed"),
      );
    }
    await commit(
      op,
      async (tx) => {
        for (const write of this.writes) await write(tx);
      },
      { reread: async () => undefined },
    );
  }

  /** Puts the pass back, and answers what to throw for `err` (journal's abandon). */
  async abandon(err: unknown): Promise<unknown> {
    return this.op ? abandon(this.op, err) : err;
  }
}

/** Runs one pass of moves in the model's turn, committed together or put back together. */
async function relocating<T>(
  lane: Lane,
  printId: string,
  fn: (moves: Relocation) => Promise<T>,
): Promise<{ value: T; moved: number; missing: string[]; movedFrom: string[]; stayed: string[] }> {
  const moves = new Relocation(lane, printId);
  let value: T;
  try {
    value = await fn(moves);
  } catch (err) {
    throw await moves.abandon(err);
  }
  await moves.commit();
  return { value, moved: moves.moved, missing: moves.missing, movedFrom: moves.movedFrom, stayed: moves.stayed };
}

const samePath = (relative: string, other: string) => path.resolve(STORAGE, relative) === path.resolve(STORAGE, other);

/** The model's supporting and prepared files, beside its plates. Those saved before that are under bundles/ and
 *  come over here too. */
async function relocatePrintFiles(
  moves: Relocation,
  print: PrintLike,
  template: string,
  printValues: PrintTemplateValues,
): Promise<void> {
  const files = await prisma.printFile.findMany({ where: { printId: print.id }, orderBy: { id: "asc" } });
  for (const file of files) {
    const at = path.join(STORAGE, file.storagePath);
    const rendered = renderFilePath(print, template, printValues, file.filename, null, file.folder);
    const newRelative = samePath(file.storagePath, rendered)
      ? rendered
      : await freePrintFilePath(rendered, { printFileId: file.id, at });
    if (file.storagePath === newRelative) continue;
    await moves.move(at, path.join(STORAGE, newRelative), (tx, moved) =>
      tx.printFile.update({
        where: { id: file.id },
        // Written to as it moved: what was read of its old bytes isn't kept.
        data: {
          storagePath: newRelative,
          ...(moved.rewritten ? { ...bytesAfter(moved, file), metadata: Prisma.DbNull } : {}),
        },
      }),
    );
  }
}

/** Every picture the model has: its gallery images and their card-sized copies, its description images, and each
 *  plate's thumbnail, render and 3D preview. Slicer copies aren't brought over from the old shared folder: they're
 *  made again when next needed. */
async function modelAssetFiles(printId: string, plateIds: string[]): Promise<AssetFile[]> {
  const [images, descriptions] = await Promise.all([
    prisma.previewImage.findMany({ where: { printId }, select: { id: true } }),
    prisma.descriptionImage.findMany({ where: { printId }, select: { id: true, mime: true } }),
  ]);
  return [
    ...images.flatMap((image) => [galleryImageFile(image.id), galleryThumbFile(image.id)]),
    ...descriptions.map(descriptionImageFile),
    ...plateIds.flatMap((plateId) => [
      plateThumbFile(plateId),
      plateRenderFile(plateId),
      plateRenderFile(plateId, COLOR_RENDER_FILE_TAG),
      plateGlbFile(plateId),
    ]),
  ];
}

/** The ids a model's pictures are named by: its plates' and its gallery and description images'. */
export async function assetOwnerIds(printId: string): Promise<string[]> {
  const [plates, images, descriptions] = await Promise.all([
    prisma.plate.findMany({ where: { printId }, select: { id: true } }),
    prisma.previewImage.findMany({ where: { printId }, select: { id: true } }),
    prisma.descriptionImage.findMany({ where: { printId }, select: { id: true } }),
  ]);
  return [...plates, ...images, ...descriptions].map((row) => row.id);
}

/** The model's pictures moved to where the template now puts its folder. Only its own files go: another model's can be
 *  in there too. Returns the folder, where the caller brings in any still in the old shared folders once this commits. */
async function relocateAssets(
  moves: Relocation,
  print: PrintLike & { assetsPath: string | null },
  template: string,
  printValues: PrintTemplateValues,
): Promise<string> {
  const rendered = renderAssetsPath(print, template, printValues);
  const current = print.assetsPath;
  const home =
    current && samePath(current, rendered) ? rendered : await freePlatePath(rendered, print.id, { assetsOf: print.id });
  if (current && !samePath(current, home)) {
    for (const file of await ownedAssetFiles(current, await assetOwnerIds(print.id))) {
      // The folder's row is written once, whatever moved: a picture that isn't there has nothing to keep.
      await moves.move(path.join(STORAGE, current, file), path.join(STORAGE, home, file), async () => undefined);
    }
  }
  if (current !== home) moves.record((tx) => tx.print.update({ where: { id: print.id }, data: { assetsPath: home } }));
  return home;
}

/** Moves these plates' files to where their names and the template now put them. */
/** A plate a rename moved aside to wait for its target, in a folder of its own: `<folder>/<model id>/<plate id>/`. The
 *  fallback a taken name gets, `<folder>/<model id>/<name>`, isn't one. */
export function isWaitingAside(plate: Pick<Plate, "id" | "storagePath">, printId: string): boolean {
  const parts = plate.storagePath.split(/[\\/]/);
  return parts.length >= 3 && parts[parts.length - 2] === plate.id && parts[parts.length - 3] === printId;
}

async function relocatePlates(
  moves: Relocation,
  print: PrintLike & { assetsPath?: string | null },
  plates: Plate[],
  safeTemplate: string,
  printValues: Awaited<ReturnType<typeof printTemplateValues>>,
  leaving?: ReadonlySet<string>,
  requested = true,
  renamed = false,
): Promise<void> {
  for (const plate of plates) {
    // A tool's plate reads the tool's file, which isn't the model's to move.
    if (plate.sourcePath) continue;
    const oldPath = managedPlatePath(plate);
    const owner = { plateId: plate.id, at: oldPath };
    const rendered = renderFilePath(print, safeTemplate, printValues, plate.filename, plate.position, plate.folder);
    // Where it already is counts as free, so a plate moved aside by freePlatePath stays put. A target another plate of
    // the same rename is about to leave is waited for at a path of this plate's own, not the fallback, which an
    // unrelated file may hold.
    const newRelative =
      path.resolve(oldPath) === path.resolve(STORAGE, rendered)
        ? rendered
        : leaving?.has(path.resolve(STORAGE, rendered))
          ? path.join(path.dirname(rendered), print.id, plate.id, path.basename(rendered))
          : // One waiting aside keeps waiting there while its target is still taken; a file in the way of its folder
            // is refused (409), as it is for any plate.
            isWaitingAside(plate, print.id) && (await stillWaits(rendered, owner, requested))
            ? plate.storagePath
            : await freePlatePath(rendered, print.id, owner);
    const newPath = path.join(STORAGE, newRelative);
    const write = async (tx: Prisma.TransactionClient, moved?: Moved) => {
      const written = await tx.plate.update({
        where: { id: plate.id },
        // Written to as it moved: its size is the file's now, and what was read of bytes it no longer has goes (its
        // hash, format and check), each read again when next needed.
        data: {
          storagePath: newRelative,
          ...(moved?.rewritten
            ? { ...bytesAfter(moved, plate), format: Prisma.DbNull, qualityCheck: Prisma.DbNull }
            : {}),
        },
      });
      if (moved?.rewritten) {
        // The model's print facts read of its first plate (what it shows with no prepared print): read of bytes that
        // plate no longer has, they go too (Fs 3). A prepared print's own facts are its row's.
        const first = await tx.plate.findFirst({
          where: { printId: plate.printId },
          orderBy: { position: "asc" },
          select: { id: true },
        });
        if (first?.id === plate.id) {
          await tx.print.update({ where: { id: plate.printId }, data: { preparedMetadata: Prisma.JsonNull } });
        }
      }
      return written;
    };
    if (plate.storagePath === newRelative) {
      // One a rename named, still waiting aside, has to have its file there: one gone is reported as a move's is. A
      // whole model's move has no such plate to answer for, so it doesn't look.
      if (renamed && isWaitingAside(plate, print.id)) await moves.stays(oldPath);
      continue;
    }
    if (path.resolve(oldPath) === path.resolve(newPath)) moves.record(write);
    else await moves.move(oldPath, newPath, write);
  }
}

/** Moves only these plates' files, as a rename does: their names are all it changed, so nothing else of the model
 *  moves, and nothing else has to be looked at before the names are recorded. Each pass is one operation. */
export async function relocateRenamedPlates(
  lane: Lane,
  print: PrintLike & { assetsPath?: string | null },
  plates: Plate[],
): Promise<number> {
  assertLane(lane, print.id);
  const safeTemplate = validateStorageTemplate(await getStorageTemplate());
  const printValues = await printTemplateValues(print, safeTemplate);
  const target = (plate: Plate) =>
    path.resolve(
      STORAGE,
      renderFilePath(print, safeTemplate, printValues, plate.filename, plate.position, plate.folder),
    );
  // The paths these plates are about to leave: in a swap, a plate waits aside for its partner's.
  const leaving = new Set(
    plates
      .filter((plate) => !plate.sourcePath && path.resolve(managedPlatePath(plate)) !== target(plate))
      .map((plate) => path.resolve(managedPlatePath(plate))),
  );
  // The places of files a pass found missing, until a later pass moves them after all, or finds them staying.
  const unresolved = new Set<string>();
  const pass = async (these: Plate[], away?: ReadonlySet<string>, requested = true) => {
    const done = await relocating(lane, print.id, (moves) =>
      relocatePlates(moves, print, these, safeTemplate, printValues, away, requested, requested),
    );
    // Another plate's file gone isn't this rename's: it's logged, and the rename stands.
    for (const from of done.missing) {
      if (requested) unresolved.add(from);
      else log.warn("a plate waiting aside is missing its file", { print: print.id, from });
    }
    for (const from of [...done.movedFrom, ...done.stayed]) unresolved.delete(from);
    return done.moved;
  };
  let moved = await pass(plates, leaving);
  // Once they've all moved, a second pass puts each plate that waited where its name says. A target an unrelated file
  // holds keeps the move aside, at the fallback.
  const ids = plates.map((plate) => plate.id);
  moved += await pass(await prisma.plate.findMany({ where: { id: { in: ids } } }));
  // A swap a failed request left halfway has a plate still waiting aside, whose way this rename of its partner may have
  // freed. The rename looked at its file before recording any name, and a move of it that fails fails the rename.
  const others = await prisma.plate.findMany({ where: { printId: print.id, id: { notIn: ids } } });
  moved += await pass(
    others.filter((other) => isWaitingAside(other, print.id)),
    undefined,
    false,
  );
  // A file gone since the rename looked at it: its name is saved, and the same rename again finishes the move once the
  // file is back at its place.
  if (unresolved.size) throw new HttpError(409, "A renamed plate's file is missing from storage", "file_missing");
  return moved;
}

/**
 * Moves everything of a print -- plates, supporting and prepared files, pictures -- after a change to anything its
 * storage path is built from, in a turn of the model's lane. The model and its plates are read in the turn, so a change
 * or a plate saved meanwhile is laid out too. Returns how many files moved.
 */
export async function relocatePrint(print: Pick<PrintLike, "id">, template?: string | null): Promise<number> {
  return withModel(print.id, "relocate", async (lane) => {
    const now = await prisma.print.findUnique({ where: { id: print.id } });
    if (!now) return 0;
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } });
    return relocatePrintIn(lane, now, plates, template);
  });
}

/** relocatePrint, in a turn of the model's lane, with the model and plates as the caller read them in it: one
 *  operation, so the model's files all move or none do. A plate whose place another of the model's files was leaving in
 *  that operation went to the fallback beside it; a second one, after the commit, takes it there now that it's free. */
export async function relocatePrintIn(
  lane: Lane,
  print: PrintLike & { assetsPath?: string | null },
  plates: Plate[],
  template?: string | null,
): Promise<number> {
  assertLane(lane, print.id);
  const safeTemplate = validateStorageTemplate(template ?? (await getStorageTemplate()));
  const printValues = await printTemplateValues(print, safeTemplate);
  const current =
    print.assetsPath === undefined
      ? await prisma.print.findUnique({ where: { id: print.id }, select: { assetsPath: true } })
      : { assetsPath: print.assetsPath };
  const { value: home, moved } = await relocating(lane, print.id, async (moves) => {
    await relocatePlates(moves, print, plates, safeTemplate, printValues);
    await relocatePrintFiles(moves, print, safeTemplate, printValues);
    if (!current) return null;
    return relocateAssets(moves, { ...print, assetsPath: current.assetsPath }, safeTemplate, printValues);
  });
  const fellBack = (await prisma.plate.findMany({ where: { printId: print.id }, orderBy: { position: "asc" } })).filter(
    (plate) => !plate.sourcePath && path.basename(path.dirname(plate.storagePath)) === print.id,
  );
  const settled = fellBack.length
    ? (await relocating(lane, print.id, (moves) => relocatePlates(moves, print, fellBack, safeTemplate, printValues)))
        .moved
    : 0;
  if (home === null) return moved + settled;
  // Pictures still in the old shared folders come into the model's, once its folder is recorded. A caller that only
  // had some of the plates still brings every plate's.
  let adopted = 0;
  const allPlates = await prisma.plate.findMany({ where: { printId: print.id }, select: { id: true } });
  for (const file of await modelAssetFiles(
    print.id,
    allPlates.map((plate) => plate.id),
  )) {
    if (await adoptLegacyAsset(home, file)) adopted += 1;
  }
  return moved + settled + adopted;
}

/** Moves the given prints' files after a change that only matters when the storage template
 * uses `token` -- a collection membership change, say, moves nothing under the default
 * {category-or-folder}/{model}/{filename}. Best-effort per print, like reorganizeManagedPrints: the change
 * itself has already been saved, and one print's file collision shouldn't undo it or block the
 * others. */
export async function relocatePrintsForToken(
  token: (typeof STORAGE_TEMPLATE_TOKENS)[number],
  printIds: string[],
): Promise<void> {
  if (!printIds.length) return;
  const template = validateStorageTemplate(await getStorageTemplate());
  if (!templateUses(template, token)) return;
  const prints = await prisma.print.findMany({ where: { id: { in: printIds } }, select: { id: true } });
  for (const print of prints) {
    try {
      await relocatePrint(print, template);
    } catch (err) {
      console.error(`Couldn't move the files of print ${print.id} after a {${token}} change`, err);
    }
  }
}

/** Re-lays-out managed print storage. Pass `userId` for a category rename/delete affecting only
 * that user's own prints; omit it for an instance-wide storage-template change (admin-only --
 * see requireAdmin on POST /settings/storage), which needs to touch every user's files. */
export type ReorganizeProgress = { done: number; total: number; moved: number; skipped: number };

export async function reorganizeManagedPrints(
  template?: string | null,
  userId?: string,
  onProgress?: (progress: ReorganizeProgress) => void,
): Promise<{ moved: number; skipped: number }> {
  let moved = 0;
  let skipped = 0;
  const prints = await prisma.print.findMany({
    where: userId ? { userId } : undefined,
    select: { id: true },
    orderBy: { id: "asc" },
  });
  for (const [index, print] of prints.entries()) {
    try {
      moved += await relocatePrint(print, template);
    } catch (err) {
      console.error(`Couldn't move the files of print ${print.id}`, err);
      skipped += 1;
    }
    onProgress?.({ done: index + 1, total: prints.length, moved, skipped });
  }
  return { moved, skipped };
}

/** How many files, of how many models, aren't where `template` puts them: what saving it would move. A file put
 *  beside its place, in a folder named after its model because another file has that place (freePlatePath), counts
 *  as in place, as does a supporting file numbered apart from another (freePrintFilePath). Pictures are counted by
 *  their images, from the database; thumbnails and renders, which have no rows, move along uncounted. */
export async function storageOutOfPlace(template: string): Promise<{ files: number; models: number }> {
  const safeTemplate = validateStorageTemplate(template);
  const prints = await prisma.print.findMany({
    include: {
      plates: true,
      files: { select: { filename: true, folder: true, storagePath: true } },
      _count: { select: { previewImages: true, descriptionImages: true } },
    },
  });
  const taken = new Set(
    prints.flatMap((print) => [
      ...print.plates.map((plate) => plate.storagePath),
      ...print.files.map((file) => file.storagePath),
      ...(print.assetsPath ? [print.assetsPath] : []),
    ]),
  );
  const inPlace = (stored: string, target: string, printId: string) => {
    if (stored === target) return true;
    const aside = path.join(path.dirname(target), printId, path.basename(target));
    return stored === aside && taken.has(target);
  };
  let files = 0;
  let models = 0;
  for (const print of prints) {
    const values = await printTemplateValues(print, safeTemplate);
    // A tool's plate reads the tool's file, which a move leaves where it is.
    let misplaced = print.plates.filter(
      (plate) =>
        !plate.sourcePath &&
        !inPlace(
          plate.storagePath,
          renderFilePath(print, safeTemplate, values, plate.filename, plate.position, plate.folder),
          print.id,
        ),
    ).length;
    misplaced += print.files.filter((file) => {
      const target = renderFilePath(print, safeTemplate, values, file.filename, null, file.folder);
      return file.storagePath !== target && withoutNumber(file.storagePath) !== target;
    }).length;
    const assetsTarget = renderAssetsPath(print, safeTemplate, values);
    const assetsMisplaced = !print.assetsPath || !inPlace(print.assetsPath, assetsTarget, print.id);
    if (assetsMisplaced) misplaced += print._count.previewImages + print._count.descriptionImages;
    files += misplaced;
    // A model with only thumbnails or renders still has a folder to move.
    if (misplaced || (assetsMisplaced && print.plates.length)) models += 1;
  }
  return { files, models };
}

/** "Notes (2).pdf" as "Notes.pdf". */
function withoutNumber(file: string): string {
  const ext = path.extname(file);
  return file.slice(0, file.length - ext.length).replace(/ \(\d+\)$/, "") + ext;
}

// -- Settings (storage template) -----------------------------------------

export async function getStorageTemplate(): Promise<string> {
  const row = await prisma.setting.findUnique({ where: { key: "storage_path_template" } });
  return typeof row?.value === "string" ? row.value : DEFAULT_STORAGE_TEMPLATE;
}

export async function setStorageTemplate(value: string): Promise<void> {
  await prisma.setting.upsert({
    where: { key: "storage_path_template" },
    create: { key: "storage_path_template", value },
    update: { value },
  });
}

// -- Thumbnails -------------------------------------------------------------

type ThumbTarget = {
  home: string;
  db: Prisma.TransactionClient;
  /** The bytes are a thumbnail JPEG already (encodeThumb), made before the caller's turn. */
  encoded?: boolean;
};

/** A picture as a plate's thumbnail JPEG. Made before any turn (Lane 4); throws when it isn't a picture. */
export function encodeThumb(input: Buffer, keepExif = false): Promise<Buffer> {
  return photoJpeg(input, 512, 88, keepExif);
}

/** The plate's model's pictures folder as the transaction sees it now, else the one the caller read. */
async function currentThumbHome(target: ThumbTarget, plateId: string): Promise<string> {
  const plate = await target.db.plate.findUnique({
    where: { id: plateId },
    select: { print: { select: { assetsPath: true } } },
  });
  return plate?.print.assetsPath ?? target.home;
}

/** Writes the encoded thumbnail. With `target`, in the gallery transaction the caller holds in its turn; else in the
 *  caller's turn of the plate's model (`lane`), or a short one of its own, so it can't land in a folder the model has
 *  just left. False when it couldn't be written, or the plate is gone. */
async function saveThumbBuffer(
  plateId: string,
  input: Buffer,
  keepExif = false,
  target?: ThumbTarget,
  lane?: Lane,
): Promise<boolean> {
  let jpeg: Buffer;
  try {
    jpeg = target?.encoded ? input : await encodeThumb(input, keepExif);
  } catch {
    return false;
  }
  if (target) return writeThumb(plateId, jpeg, target);
  const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } });
  if (!plate) return false;
  return inTurnOf(lane, plate.printId, "plate-thumbnail", (turn) => writeThumb(plateId, jpeg, undefined, turn));
}

/** With `target`, in the caller's gallery transaction; else in `lane`, the turn of the plate's model it runs in. */
async function writeThumb(plateId: string, jpeg: Buffer, target?: ThumbTarget, lane?: Lane): Promise<boolean> {
  let tmp: string | null = null;
  let placed = false;
  try {
    const file = plateThumbFile(plateId);
    // Read again just before the write, so a folder move since the caller looked takes the thumbnail along.
    const home = target ? await currentThumbHome(target, plateId) : await ensurePlateAssetHome(plateId, lane);
    const dest = assetTarget(home, file);
    tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(tmp, jpeg);
    await fs.rename(tmp, dest);
    placed = true;
    // The one in the old shared folder is out of date now.
    await removeAsset(null, file);
    // Any thumb but our own render; the generated-thumbnail route marks those after saving.
    const db = target?.db ?? prisma;
    await db.plate.updateMany({ where: { id: plateId, thumbGenerated: true }, data: { thumbGenerated: false } });
    return true;
  } catch (error) {
    if (tmp) await fs.rm(tmp, { force: true });
    // A caller in a transaction hears of a failure after the file is in place, so its rollback can take the file back.
    if (placed && target) throw error;
    return false;
  }
}

/** The picture at `srcPath` as the plate's thumbnail; `lane` is the caller's turn of the plate's model, if it holds one. */
export async function saveThumbFromFile(plateId: string, srcPath: string, lane?: Lane): Promise<boolean> {
  const buf = await fs.readFile(srcPath).catch(() => null);
  return buf ? saveThumbBuffer(plateId, buf, false, undefined, lane) : false;
}

export async function saveThumbFromBytes(
  plateId: string,
  data: Buffer,
  keepExif = false,
  target?: ThumbTarget,
  lane?: Lane,
): Promise<boolean> {
  return saveThumbBuffer(plateId, data, keepExif, target, lane);
}

const THUMBNAIL_ENTRY_PRIORITY: Record<string, number> = {
  "metadata/thumbnail.png": 0,
  "3d/thumbnail.png": 1,
  "thumbnail.png": 2,
};

// A 3MF names its thumbnails; past the first few, more entries are a crafted file's, not a slicer's.
const THUMBNAIL_CANDIDATES = 8;

/** Extracts an embedded thumbnail image from a .3mf archive's zip payload, if present. Read and encoded before the
 *  write's turn; `lane` is the caller's turn of the plate's model, if it holds one. */
export async function extract3mfThumbnail(plateId: string, srcPath: string, lane?: Lane): Promise<boolean> {
  if (!srcPath.toLowerCase().endsWith(".3mf")) return false;
  let jpeg: Buffer | null = null;
  try {
    const entries = await listZipEntries(srcPath);
    const imageNames = entries
      .filter((e) => !e.isDirectory)
      .filter((e) => /\.(png|jpe?g|webp)$/i.test(e.name) && /thumbnail/i.test(path.basename(e.name)))
      .filter((e) => e.size <= 16 * 1024 * 1024)
      .toSorted((a, b) => {
        const pa = THUMBNAIL_ENTRY_PRIORITY[a.name.toLowerCase().replace(/^\//, "")] ?? 10;
        const pb = THUMBNAIL_ENTRY_PRIORITY[b.name.toLowerCase().replace(/^\//, "")] ?? 10;
        return pa - pb || a.name.length - b.name.length;
      })
      .slice(0, THUMBNAIL_CANDIDATES);
    for (const entry of imageNames) {
      const buf = await readZipEntry(srcPath, entry.name, 16 * 1024 * 1024);
      jpeg = buf && (await encodeThumb(buf).catch(() => null));
      if (jpeg) break;
    }
  } catch {
    return false;
  }
  if (!jpeg) return false;
  const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } });
  if (!plate) return false;
  return inTurnOf(lane, plate.printId, "plate-thumbnail", (turn) => writeThumb(plateId, jpeg, undefined, turn));
}

export async function ensurePlateThumbnail(plateId: string, srcPath: string, lane?: Lane): Promise<boolean> {
  if (plateThumbExists(plateId, await plateAssetHome(plateId))) return true;
  return extract3mfThumbnail(plateId, srcPath, lane);
}

/** The picture a slicer embedded in a sliced plate's G-code or binary G-code file, as the plate's thumbnail. Read and
 *  encoded outside any turn, then written in a short turn of its own: a caller holding the model's turn starts it once
 *  that has ended (Lane 4). False when there's none, or the plate has gone meanwhile. */
export async function extractSlicerThumbnail(plateId: string, srcPath: string, filename: string): Promise<boolean> {
  assertNoLane("Reading a slicer's picture");
  if (plateThumbExists(plateId, await plateAssetHome(plateId))) return true;
  const picture = await slicerPicture(srcPath, filename).catch(() => null);
  const jpeg = picture && (await encodeThumb(picture).catch(() => null));
  if (!jpeg) return false;
  const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { printId: true } });
  if (!plate) return false;
  return withModel(plate.printId, "plate-thumbnail", (turn) => writeThumb(plateId, jpeg, undefined, turn));
}

/** `home` is the plate's model's Print.assetsPath. */
export function plateThumbPath(plateId: string, home: AssetHome): string {
  return assetPath(home, plateThumbFile(plateId));
}

export function plateThumbExists(plateId: string, home: AssetHome): boolean {
  return assetExists(home, plateThumbFile(plateId));
}

/** Everything made of the plate, once it's gone or its file changed: its thumbnail, and its renders, 3D previews and
 *  slicer copies of any version. */
export async function removePlatePictures(plateId: string, home: AssetHome): Promise<void> {
  await removeAsset(home, plateThumbFile(plateId));
  for (const kind of ["render", "preview", "slicer"] as const) await removePlateAssets(home, kind, plateId);
}

/** True when the plate has no thumb or only our own 3D render, which an imported image beats. */
export async function plateThumbReplaceable(plateId: string): Promise<boolean> {
  if (!plateThumbExists(plateId, await plateAssetHome(plateId))) return true;
  const plate = await prisma.plate.findUnique({ where: { id: plateId }, select: { thumbGenerated: true } });
  return plate?.thumbGenerated ?? false;
}

/** What's left of the model's pictures once it's gone, and the folder with them. `ids` are its assetOwnerIds,
 *  taken before its rows went; only files named by them go, as another model's can be in the folder too. */
export async function removeAssetHome(home: AssetHome, ids: string[]): Promise<void> {
  if (!home) return;
  const abs = path.join(STORAGE, home);
  for (const file of await ownedAssetFiles(home, ids)) {
    await fs.rm(path.join(abs, file), { force: true }).catch(() => undefined);
  }
  for (const folder of Object.values(ASSET_SUBFOLDERS).filter(Boolean)) {
    await pruneEmptyStorageDirs(path.join(abs, folder));
  }
  await pruneEmptyStorageDirs(abs);
}
