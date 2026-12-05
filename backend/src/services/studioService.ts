import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Plate, Prisma, Print, StudioDesign } from "@prisma/client";
import sharp from "sharp";
import { prisma } from "../db";
import { RENDERABLE_MODEL_EXTS, STUDIO_ASSETS } from "../config";
import { HttpError } from "../utils/fileUtils";
import {
  addMesh,
  addParts,
  addTrace,
  alignBody,
  alignMeasures,
  applyCommand,
  arrangeMeasures,
  arrangePlate,
  layFlat,
  layFlatTurn,
  makeFitTest,
  CommandError,
  parseCommandArgs,
  separableBody,
  studioCommand,
  traceSettings,
  traceTarget,
  type Bounds,
  type CommandOutcome,
} from "../studio/commands.generated";
import type { Traced } from "../studio/trace.generated";
import {
  ASSET_ID,
  DEFAULT_PLATE_ID,
  DEFAULT_PROFILE_ID,
  LIMITS,
  MAX_PLATES,
  emptyDocument,
  plateOf,
  profileOfPlate,
  profileSettings,
  studioPlates,
  topLevel,
  transformMatrix,
  type StudioDocument,
  type StudioPlate,
  type StudioPlateSource,
  type StudioProfile,
  type Vec3,
} from "../studio/document.generated";
import { applyMatrix } from "../studio/vec.generated";
import { boundsOnBed, DEFAULT_PRINT_BED } from "../studio/printLayout.generated";
import type { StudioPrintProfile } from "../studio/printProfile.generated";
import { kindOfStored } from "../files/kinds";
import { resolvePlateFilePath } from "./printCreation";
import { profileOut } from "./printProfileService";
import { readablePrintWhere } from "./socialService";
import { listPrints } from "./printQuery";
import { loadFontsFor } from "./studioFonts";
import {
  importStudioMesh,
  importStudioThreeMf,
  listStudioSourcePlates,
  measureStudioBounds,
  measureStudioParts,
  traceStudioPicture,
} from "./studioInspect";
import type { StudioImportedBody, StudioWorkerResult } from "./studioWorker";
import { getStudioSettings, type StudioUnits } from "./studioSettingsService";

// Studio's designs: each user's own, changed only by the commands in frontend/src/studio/commands.ts, whether the page
// or an assistant runs them. Every change to the feature tree is kept as a revision, which is what undo and redo move
// between, and a record of who did what.

/** How many changes back undo reaches. */
const HISTORY_LIMIT = 100;
/** How many times separate_parts measures a body again when the design changed while it was being measured. */
const MEASURE_TRIES = 3;
const DEFAULT_NAME = "Untitled design";

/** Who ran a command: the page, an assistant connected with an API token, or Studio's own assistant. */
export type StudioActor = "user" | "mcp" | "assistant";

export type StudioDesignSummary = {
  id: string;
  name: string;
  feature_count: number;
  version: number;
  updated_at: Date;
};

export type StudioDesignOut = StudioDesignSummary & {
  document: StudioDocument;
  can_undo: boolean;
  can_redo: boolean;
  undone_source_plate_ids?: string[];
  created_at: Date;
};

export type StudioCommandOut = { design: StudioDesignOut; summary: string; created: string[] };

const notFound = () => new HttpError(404, "Design not found", "studio_design_not_found");

function documentOf(design: StudioDesign): StudioDocument {
  return design.document as unknown as StudioDocument;
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

function summary(design: StudioDesign): StudioDesignSummary {
  return {
    id: design.id,
    name: design.name,
    feature_count: topLevel(documentOf(design)).length,
    version: design.version,
    updated_at: design.updatedAt,
  };
}

async function out(tx: Prisma.TransactionClient, design: StudioDesign): Promise<StudioDesignOut> {
  const document = documentOf(design);
  const pending = studioPlates(document).filter((plate) => plate.source);
  const future = { designId: design.id, position: { gt: design.position } };
  const [before, after, undoneLoads] = await Promise.all([
    tx.studioRevision.findFirst({
      where: { designId: design.id, position: { lt: design.position } },
      select: { id: true },
    }),
    tx.studioRevision.findFirst({
      where: future,
      select: { id: true },
    }),
    pending.length
      ? tx.studioRevision.findMany({ where: { ...future, command: "load_source_plate" }, select: { args: true } })
      : [],
  ]);
  const undoneIds = new Set(undoneLoads.map(({ args }) => (args as { plate_id?: string } | null)?.plate_id));
  const undonePlates = pending.filter(({ id }) => undoneIds.has(id)).map(({ id }) => id);
  return {
    ...summary(design),
    document,
    can_undo: Boolean(before),
    can_redo: Boolean(after),
    ...(undonePlates.length && { undone_source_plate_ids: undonePlates }),
    created_at: design.createdAt,
  };
}

async function owned(tx: Prisma.TransactionClient, userId: string, id: string): Promise<StudioDesign> {
  const design = await tx.studioDesign.findUnique({ where: { id } });
  if (!design || design.userId !== userId) throw notFound();
  return design;
}

export async function listStudioDesigns(userId: string): Promise<StudioDesignSummary[]> {
  const designs = await prisma.studioDesign.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } });
  return designs.map(summary);
}

export async function getStudioDesign(userId: string, id: string): Promise<StudioDesignOut> {
  return out(prisma, await owned(prisma, userId, id));
}

/** Just enough for an open page to tell the design changed under it, e.g. by an assistant. */
export async function getStudioDesignVersion(userId: string, id: string): Promise<number> {
  const design = await prisma.studioDesign.findUnique({ where: { id }, select: { userId: true, version: true } });
  if (!design || design.userId !== userId) throw notFound();
  return design.version;
}

/** The latest changes up to where undo has taken the design, newest first: what an assistant reads to know what the
 *  person did meanwhile. */
export async function studioDesignHistory(design: Pick<StudioDesignOut, "id">, limit: number) {
  const current = await prisma.studioDesign.findUnique({ where: { id: design.id }, select: { position: true } });
  const revisions = await prisma.studioRevision.findMany({
    where: { designId: design.id, command: { not: null }, position: { lte: current?.position ?? 0 } },
    orderBy: { position: "desc" },
    take: limit,
    select: { summary: true, actor: true, createdAt: true },
  });
  return revisions.map((revision) => ({ summary: revision.summary, by: revision.actor, at: revision.createdAt }));
}

/** A new design, in the units the person's settings start one in unless `units` says otherwise. */
export async function createStudioDesign(
  userId: string,
  name: string | undefined,
  actor: StudioActor,
  units?: StudioUnits,
) {
  const document = { ...emptyDocument(), units: units ?? (await getStudioSettings(userId)).units };
  const design = await prisma.studioDesign.create({
    data: {
      userId,
      name: name?.trim() || DEFAULT_NAME,
      document: json(document),
      revisions: { create: { position: 0, document: json(document), actor } },
    },
  });
  return out(prisma, design);
}

export async function deleteStudioDesign(userId: string, id: string, expectedVersion?: number): Promise<void> {
  await owned(prisma, userId, id);
  if (expectedVersion === undefined) {
    await prisma.studioDesign.delete({ where: { id } });
  } else {
    // A failed import may clean up its initial design only if nobody worked on it meanwhile.
    const removed = await prisma.studioDesign.deleteMany({
      where: { id, userId, version: expectedVersion, messages: { none: {} } },
    });
    if (!removed.count)
      throw new HttpError(409, "The design has changed since it was created", "studio_design_changed");
  }
  await fs.rm(studioAssetDir(userId, id), { recursive: true, force: true });
}

/** Where a design keeps the meshes it imported. Under the user, so deleting the account takes them too. */
export function studioAssetDir(userId: string, designId: string): string {
  return path.join(STUDIO_ASSETS, `u-${userId}`, designId);
}

/** One of a design's imported meshes, for the page to draw; null when there's no such design or mesh. */
export async function studioAssetPath(userId: string, designId: string, assetId: string): Promise<string | null> {
  if (!ASSET_ID.test(assetId)) return null;
  await owned(prisma, userId, designId);
  const file = path.join(studioAssetDir(userId, designId), `${assetId}.tpsm`);
  return (await fs.stat(file).catch(() => null))?.isFile() ? file : null;
}

/** A picture as a design keeps it: what the prompt sends an AI and what trace_picture reads. */
export type StudioPicture = { id: string; width: number; height: number };

// Kept no bigger than this along its longer side: more than an AI looks at, and plenty for tracing a shape.
const PICTURE_PX = 2048;
const PICTURE_FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "heif", "tiff"]);

/** Keeps a picture with a design, turned upright and no bigger than PICTURE_PX, as <id>.png beside its meshes. */
export async function addStudioPicture(userId: string, designId: string, bytes: Buffer): Promise<StudioPicture> {
  await owned(prisma, userId, designId);
  const image = sharp(bytes, { limitInputPixels: 100_000_000 });
  const meta = await image.metadata().catch(() => null);
  if (!meta?.format || !PICTURE_FORMATS.has(meta.format))
    throw new HttpError(
      415,
      "That isn't a picture Studio can read (PNG, JPEG, WebP, GIF or AVIF)",
      "studio_bad_picture",
    );
  const { data, info } = await image
    .autoOrient()
    .resize(PICTURE_PX, PICTURE_PX, { fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  const id = crypto.randomBytes(12).toString("hex");
  const dir = studioAssetDir(userId, designId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.png`), data);
  return { id, width: info.width, height: info.height };
}

/** One of a design's pictures; null when there's no such design or picture. */
export async function studioPicturePath(userId: string, designId: string, pictureId: string): Promise<string | null> {
  if (!ASSET_ID.test(pictureId)) return null;
  await owned(prisma, userId, designId);
  const file = path.join(studioAssetDir(userId, designId), `${pictureId}.png`);
  return (await fs.stat(file).catch(() => null))?.isFile() ? file : null;
}

const extOf = (filename: string) => path.extname(filename).toLowerCase();

/** How many models a page of the library looks at, and how many pages one answer reads past models it can't list. */
const LIBRARY_PAGE = 30;
const LIBRARY_PAGES_AT_MOST = 10;

/** The user's library models with a 3D file Studio can import, newest first or best match for `q`. A page with none
 *  goes on to the next, so an answer is empty only at the library's end, or past ten pages with `next_offset` left. */
export async function listStudioLibrary(userId: string, q: string | undefined, offset: number) {
  const query = q?.trim() || undefined;
  // One read of the library for the pages an answer may look at: each read loads every match to sort it.
  const window = await listPrints(
    userId,
    { q: query },
    { sort: query ? "relevance" : "newest", limit: LIBRARY_PAGE * LIBRARY_PAGES_AT_MOST, offset },
  );
  const models: { id: string; title: string; thumb_url: string | null; files: StudioLibraryFile[] }[] = [];
  let looked = 0;
  while (looked < window.prints.length && !models.length) {
    for (const print of window.prints.slice(looked, looked + LIBRARY_PAGE)) {
      const files = print.plates
        .filter((plate) => studioImportable(plate.filename))
        .map((plate) => ({ id: plate.id, name: plate.filename, size: plate.size }));
      if (files.length)
        models.push({ id: print.id, title: print.title || print.name, thumb_url: print.thumb_url, files });
    }
    looked = Math.min(looked + LIBRARY_PAGE, window.prints.length);
  }
  const more = looked < window.prints.length || window.hasMore;
  return { models, next_offset: more ? offset + looked : null };
}

type StudioLibraryFile = { id: string; name: string; size: number | null };

type ImportedMesh = Parameters<typeof addMesh>[1];
type ImportedMeshFile = { kind: "mesh"; destinations: string[]; mesh: ImportedMesh };
type DeferredProject = {
  kind: "deferred";
  destinations: string[];
  plates: { name: string | null; source: StudioPlateSource }[];
  objectCount: number;
  printProfile?: StudioPrintProfile;
};
type ImportedFile =
  | ImportedMeshFile
  | DeferredProject
  | {
      kind: "project";
      destinations: string[];
      plates: {
        name: string | null;
        bodies: { mesh: ImportedMesh; name: string | null; color?: string; position: Vec3 }[];
      }[];
      mixedColors: boolean;
    };
type ImportedProfile = { name: string; file: ImportedMeshFile | DeferredProject };

function importedMesh(
  assetId: string,
  result: Pick<StudioImportedBody, "solid" | "triangles" | "size" | "parts">,
  source: ImportedMesh["source"],
): ImportedMesh {
  return {
    asset_id: assetId,
    solid: result.solid,
    triangles: result.triangles,
    size: result.size.map((n) => Number(n.toFixed(3))) as Vec3,
    parts: result.parts,
    source,
  };
}

function importFailed(filename: string, result: StudioWorkerResult): never {
  if (result.status === "refused")
    throw new HttpError(422, `${filename}: ${result.reason}`, result.code ?? "studio_import_refused");
  console.error(`[studio] importing ${filename} failed`, result);
  throw new HttpError(422, `Couldn't read ${filename}`, "studio_import_failed");
}

async function removeImportFiles(files: readonly string[], recursive = false): Promise<void> {
  await Promise.all(
    files.map(async (file) => {
      try {
        await fs.rm(file, { force: true, recursive });
      } catch (error) {
        console.error(`[studio] couldn't remove import file ${file}`, error);
      }
    }),
  );
}

async function importLibraryProject(
  sourcePath: string,
  dir: string,
  source: ImportedMesh["source"],
  selectedPlate?: { index: number | null },
): Promise<Extract<ImportedFile, { kind: "project" }>> {
  await fs.mkdir(dir, { recursive: true });
  const stage = await fs.mkdtemp(path.join(dir, "import-"));
  const destinations: string[] = [];
  try {
    const result = await importStudioThreeMf(sourcePath, stage, selectedPlate);
    if (result.status !== "project") return importFailed(source.file_name, result);
    const plates: Extract<ImportedFile, { kind: "project" }>["plates"] = [];
    for (const plate of result.plates) {
      const bodies: (typeof plates)[number]["bodies"] = [];
      for (const body of plate.bodies) {
        const assetId = crypto.randomBytes(12).toString("hex");
        const destination = path.join(dir, `${assetId}.tpsm`);
        await fs.rename(path.join(stage, body.file), destination);
        destinations.push(destination);
        bodies.push({
          mesh: importedMesh(assetId, body, selectedPlate ? { ...source, build_plate: selectedPlate.index } : source),
          name: body.name,
          color: body.color,
          position: body.position,
        });
      }
      plates.push({ name: plate.name, bodies });
    }
    return { kind: "project", destinations, plates, mixedColors: result.mixedColors };
  } catch (error) {
    await removeImportFiles(destinations);
    throw error;
  } finally {
    await removeImportFiles([stage], true);
  }
}

/** Snapshot the source so unvisited plates still belong to the design after a library file is moved or replaced. */
async function deferLibraryProject(
  sourcePath: string,
  dir: string,
  model: ImportedMesh["source"],
  includePrintSettings = false,
): Promise<DeferredProject> {
  const archiveId = crypto.randomBytes(12).toString("hex");
  const snapshot = path.join(dir, `${archiveId}.3mf`);
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs
      .copyFile(sourcePath, snapshot, fsConstants.COPYFILE_FICLONE)
      .catch((error: unknown) => importFailed(model.file_name, { status: "error", error: String(error) }));
    const result = await listStudioSourcePlates(snapshot, includePrintSettings);
    if (result.status !== "source-plates") return importFailed(model.file_name, result);
    if (result.plates.length > MAX_PLATES)
      throw new CommandError(`Studio takes up to ${MAX_PLATES} plates.`, "studio_import_too_many_plates");
    const objectCount = result.plates.reduce((sum, plate) => sum + plate.objectCount, 0);
    if (objectCount > LIMITS.features)
      throw new CommandError(
        `A design holds up to ${LIMITS.features} bodies and features.`,
        "studio_import_too_many_objects",
      );
    return {
      kind: "deferred",
      destinations: [snapshot],
      plates: result.plates.map(({ name, index }) => ({ name, source: { archive_id: archiveId, index, model } })),
      objectCount,
      printProfile: result.printProfile,
    };
  } catch (error) {
    await removeImportFiles([snapshot]);
    throw error;
  }
}

function deferredPlates(project: DeferredProject, firstId: number, profileId = DEFAULT_PROFILE_ID): StudioPlate[] {
  return project.plates.map(({ name, source }, index) => {
    const label = name?.slice(0, 80).trim();
    return {
      id: `plate-${firstId + index}`,
      name: label || `Plate ${index + 1}`,
      ...(!label && { default_name: index + 1 }),
      ...(profileId !== DEFAULT_PROFILE_ID && { profile_id: profileId }),
      source,
    };
  });
}

function addDeferredProject(doc: StudioDocument, project: DeferredProject): CommandOutcome {
  if (doc.features.length || doc.plates) throw new CommandError("Open a new design to load a 3MF plate by plate.");
  const plates = deferredPlates(project, 1);
  return {
    document: { ...doc, plates, next_plate_id: plates.length + 1 },
    created: [],
    summary: `Opened a 3MF with ${plates.length} build ${plates.length === 1 ? "plate" : "plates"}`,
  };
}

function addImportedProfiles(doc: StudioDocument, files: ImportedProfile[]): CommandOutcome {
  const plates: StudioPlate[] = [];
  const profiles: StudioProfile[] = [];
  const document: StudioDocument = { ...doc, profiles, plates, next_profile_id: files.length + 1 };
  const created: string[] = [];
  for (const [index, { name, file }] of files.entries()) {
    const profileId = `profile-${index + 1}`;
    const firstPlate = plates.length + 1;
    profiles.push({ id: profileId, name });
    if (file.kind === "deferred") {
      plates.push(...deferredPlates(file, firstPlate, profileId));
      if (file.printProfile) profileSettings(document, profileId).print_profile = file.printProfile;
    } else {
      const plateId = `plate-${firstPlate}`;
      plates.push({
        id: plateId,
        name: "Plate 1",
        default_name: 1,
        ...(profileId !== DEFAULT_PROFILE_ID && { profile_id: profileId }),
      });
      const added = addMesh(document, file.mesh, { plate_id: plateId, name });
      document.features = added.document.features;
      document.next_id = added.document.next_id;
      created.push(...added.created);
    }
  }
  document.next_plate_id = plates.length + 1;
  return { document, created, summary: `Imported ${files.length} files as profiles` };
}

/** Bring each source plate in as a group while keeping its editable bodies and relative placements. */
function addImportedProject(
  doc: StudioDocument,
  project: Extract<ImportedFile, { kind: "project" }>,
  args: Parameters<typeof addMesh>[2],
): CommandOutcome {
  const count = project.plates.reduce((sum, plate) => sum + plate.bodies.length, 0);
  if (doc.features.length + count > LIMITS.features)
    throw new CommandError(
      `A design holds up to ${LIMITS.features} features. There isn't room for all ${count} bodies.`,
    );
  const target = args.plate_id ?? DEFAULT_PLATE_ID;
  if (!studioPlates(doc).some((plate) => plate.id === target))
    throw new CommandError(`There's no plate ${target} in this design.`);

  const transform = transformMatrix({
    position: args.position ?? [0, 0, 0],
    rotation: args.rotation ?? [0, 0, 0],
    scale: [1, 1, 1],
  });
  let document = doc;
  const created: string[] = [];
  for (const [index, plate] of project.plates.entries()) {
    let plateId = target;
    const plateName = plate.name?.slice(0, 80) || `Plate ${studioPlates(document).length + 1}`;
    if (index > 0) {
      const added = applyCommand(document, "create_plate", {
        name: plateName,
        profile_id: profileOfPlate(document, target),
      });
      document = added.document;
      plateId = added.created[0];
    } else if (!doc.features.length && !doc.plates && plate.name) {
      document = applyCommand(document, "rename_plate", { plate_id: target, name: plateName }).document;
    }
    for (const body of plate.bodies) {
      const imported = addMesh(document, body.mesh, {
        ...args,
        plate_id: plateId,
        name: args.name ?? body.name?.slice(0, 80),
        color: args.color ?? body.color,
        position: applyMatrix(transform, body.position),
      });
      document = imported.document;
      created.push(...imported.created);
    }
  }
  const plates = project.plates.length;
  const importSummary =
    `Imported ${count} ${count === 1 ? "body" : "bodies"} from ${plates} ${plates === 1 ? "plate" : "plates"}` +
    (project.mixedColors ? ". Bodies with multiple face colors use Studio's default body color." : "");
  return { document, created, summary: importSummary };
}

/** An export can ask for unopened plates without changing the design or its history. */
export async function withStudioSourcePlates<T>(
  userId: string,
  design: StudioDesignOut,
  plateIds: readonly string[],
  use: (document: StudioDocument) => Promise<T>,
): Promise<T> {
  let { document } = design;
  const dir = studioAssetDir(userId, design.id);
  const files: string[] = [];
  try {
    for (const plate of studioPlates(document)) {
      if (!plate.source || !plateIds.includes(plate.id)) continue;
      const source = plate.source;
      const project = await importLibraryProject(path.join(dir, `${source.archive_id}.3mf`), dir, source.model, source);
      files.push(...project.destinations);
      document = addImportedProject(document, project, { plate_id: plate.id }).document;
    }
    return await use(document);
  } catch (error) {
    if (error instanceof CommandError) throw new HttpError(400, error.message, error.code ?? "studio_command_refused");
    throw error;
  } finally {
    await removeImportFiles(files);
  }
}

async function libraryModelFiles(userId: string, modelId: string) {
  const print = await prisma.print.findFirst({
    where: { id: modelId, AND: [await readablePrintWhere(userId)] },
    include: { plates: { orderBy: { position: "asc" } } },
  });
  if (!print) throw new HttpError(404, "Model not found", "studio_model_not_found");
  const plates = print.plates.filter((plate) => studioImportable(plate.filename));
  return { print, plates };
}

/** Whether Studio can import a plate, as its library lists it: a 3D one. A sliced .gcode.3mf ends in .3mf too, but is
 *  a print, not a model to edit. */
function studioImportable(filename: string): boolean {
  return RENDERABLE_MODEL_EXTS.has(extOf(filename)) && kindOfStored(filename) !== "sliced";
}

function noImportableFile(fileId?: string): never {
  throw new HttpError(
    400,
    fileId
      ? "That isn't one of the model's 3D files Studio can import (STL, 3MF, STEP, OBJ or GLB)"
      : "The model has no 3D file Studio can import (STL, 3MF, STEP, OBJ or GLB)",
    "studio_no_importable_file",
  );
}

function libraryFileSource(print: Pick<Print, "id" | "title" | "name">, plate: Plate) {
  const source = resolvePlateFilePath(plate);
  if (!source) throw new HttpError(404, `${plate.filename} is missing from storage`, "studio_file_missing");
  const provenance = {
    model_id: print.id,
    file_id: plate.id,
    file_name: plate.filename,
    model_title: print.title || print.name,
  };
  return { source, provenance, ext: extOf(plate.filename) };
}

async function importLibraryMesh(
  source: string,
  ext: string,
  dir: string,
  provenance: ImportedMesh["source"],
): Promise<ImportedMeshFile> {
  const assetId = crypto.randomBytes(12).toString("hex");
  const destination = path.join(dir, `${assetId}.tpsm`);
  const result = await importStudioMesh(source, ext, destination);
  if (result.status !== "imported") {
    await fs.rm(destination, { force: true }).catch(() => undefined);
    return importFailed(provenance.file_name, result);
  }
  return { kind: "mesh", destinations: [destination], mesh: importedMesh(assetId, result, provenance) };
}

/** Studio owns a copy even when the source belongs to another user who shared the model. */
async function importLibraryFile(
  userId: string,
  designId: string,
  modelId: string,
  fileId: string | undefined,
  deferPlates: boolean,
): Promise<ImportedFile> {
  const { print, plates } = await libraryModelFiles(userId, modelId);
  const plate = fileId ? plates.find((each) => each.id === fileId) : plates[0];
  if (!plate) noImportableFile(fileId);
  const { source, ext, provenance } = libraryFileSource(print, plate);
  const dir = studioAssetDir(userId, designId);
  if (ext === ".3mf")
    return deferPlates ? deferLibraryProject(source, dir, provenance) : importLibraryProject(source, dir, provenance);
  return importLibraryMesh(source, ext, dir, provenance);
}

async function importLibraryFiles(userId: string, designId: string, modelId: string): Promise<ImportedProfile[]> {
  const { print, plates } = await libraryModelFiles(userId, modelId);
  if (!plates.length) noImportableFile();
  const profiles: ImportedProfile[] = [];
  const dir = studioAssetDir(userId, designId);
  // Each remaining file uses at least one plate. Also count unopened objects against the design's feature limit.
  let plateCount = plates.length;
  let objectCount = 0;
  const checkPlateCount = () => {
    if (plateCount > MAX_PLATES)
      throw new CommandError(`Studio takes up to ${MAX_PLATES} plates.`, "studio_import_too_many_plates");
  };
  checkPlateCount();
  try {
    for (const plate of plates) {
      const { source, ext, provenance } = libraryFileSource(print, plate);
      const name = (
        profileOut(plate)?.title?.trim() || path.basename(plate.filename, path.extname(plate.filename))
      ).slice(0, 80);
      const file =
        ext === ".3mf"
          ? await deferLibraryProject(source, dir, provenance, true)
          : await importLibraryMesh(source, ext, dir, provenance);
      profiles.push({ name, file });
      plateCount += file.kind === "deferred" ? file.plates.length - 1 : 0;
      objectCount += file.kind === "deferred" ? file.objectCount : 1;
      checkPlateCount();
      if (objectCount > LIMITS.features)
        throw new CommandError(
          `A design holds up to ${LIMITS.features} bodies and features.`,
          "studio_import_too_many_objects",
        );
    }
    return profiles;
  } catch (error) {
    await removeImportFiles(profiles.flatMap(({ file }) => file.destinations));
    throw error;
  }
}

/** trace_picture's picture, traced outside the design's lock; the command's own checks first, so nothing is traced for
 *  a sketch it couldn't go in. */
async function traceFor(userId: string, id: string, args: Record<string, unknown>): Promise<Traced> {
  const design = await owned(prisma, userId, id);
  traceTarget(documentOf(design), args);
  const file = await studioPicturePath(userId, id, String(args.picture_id));
  if (!file) throw new CommandError(`This design has no picture ${String(args.picture_id)}.`);
  const outcome = await traceStudioPicture(file, traceSettings(args));
  if (outcome.status === "traced") return outcome.traced;
  if (outcome.status === "refused") throw new CommandError(outcome.reason);
  console.error("[studio] tracing a picture failed", outcome);
  throw new HttpError(500, "Couldn't trace the picture", "studio_trace_failed");
}

/** A measurement's failure, said as the HTTP error or the command's refusal it is. */
function measureFailed(outcome: StudioWorkerResult, what: string): never {
  if (outcome.status === "refused") throw new CommandError(outcome.reason);
  if (outcome.status === "too-complex")
    throw new HttpError(
      422,
      `The design is too heavy to measure here (about ${outcome.triangles} triangles)`,
      "studio_too_complex",
    );
  console.error(`[studio] measuring ${what} failed`, outcome);
  throw new HttpError(500, `Couldn't measure ${what}`, "studio_measure_failed");
}

async function boundsIn(doc: StudioDocument, assetDir: string, ids: string[]): Promise<Record<string, Bounds>> {
  const outcome = await measureStudioBounds(doc, assetDir, ids);
  if (outcome.status === "bounds") return outcome.bounds;
  return measureFailed(outcome, "the bodies");
}

/**
 * What a "measure" command needs measured (a body's loose parts, bodies' extents), found as the design is now and
 * outside its lock, as a big body takes a while; and the change it then makes with it. The command's own checks come
 * first, so nothing is measured for a command that would be refused anyway.
 */
async function measuredFor(
  userId: string,
  id: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ version: number; apply: (doc: StudioDocument) => CommandOutcome }> {
  const design = await owned(prisma, userId, id);
  const doc = documentOf(design);
  const assetDir = studioAssetDir(userId, id);
  const featureId = String(args.feature_id);
  if (name === "make_fit_test") {
    const outcome = makeFitTest(doc, args as Parameters<typeof makeFitTest>[1]);
    const bounds = await boundsIn(outcome.document, assetDir, outcome.created);
    const sample = outcome.document.features.find((feature) => feature.id === outcome.created[0]);
    const { bed = DEFAULT_PRINT_BED, outline } =
      profileSettings(outcome.document, sample && profileOfPlate(outcome.document, plateOf(sample))).print_setup ?? {};
    return {
      version: design.version,
      apply: () => {
        if (outcome.created.some((createdId) => !bounds[createdId] || !boundsOnBed(bounds[createdId], bed, outline)))
          throw new HttpError(
            422,
            "The samples exceed the build volume. Use a larger bed or smaller connectors.",
            "studio_fit_outside",
          );
        return outcome;
      },
    };
  }
  if (name === "arrange_plate") {
    const given = args as Parameters<typeof arrangePlate>[1];
    const bounds = await boundsIn(doc, assetDir, arrangeMeasures(doc, given));
    return { version: design.version, apply: (now) => arrangePlate(now, given, bounds) };
  }
  if (name === "align") {
    const given = args as Parameters<typeof alignBody>[1];
    const bounds = await boundsIn(doc, assetDir, alignMeasures(doc, given));
    return { version: design.version, apply: (now) => alignBody(now, given, bounds) };
  }
  if (name === "lay_flat") {
    const given = args as Parameters<typeof layFlat>[1];
    const bounds = await boundsIn(layFlatTurn(doc, given), assetDir, [featureId]);
    return { version: design.version, apply: (now) => layFlat(now, given, bounds[featureId]) };
  }
  separableBody(doc, featureId);
  const outcome = await measureStudioParts(doc, assetDir, featureId);
  if (outcome.status !== "measured") return measureFailed(outcome, "the body's parts");
  return { version: design.version, apply: (now) => addParts(now, { feature_id: featureId }, outcome.parts) };
}

/**
 * Runs one command on a design. One at a time per design: a person and an assistant changing it together each build
 * on the other's change rather than overwriting it.
 */
export async function runStudioCommand(
  userId: string,
  id: string,
  name: string,
  args: unknown,
  actor: StudioActor,
): Promise<StudioCommandOut> {
  const definition = studioCommand(name);
  if (!definition) throw new HttpError(400, `There's no Studio command ${name}`, "studio_unknown_command");
  // An import reads the file first, outside the design's lock: a big one takes a while, and the design may change
  // meanwhile. Its mesh is then added to the design as it is by then.
  let imported: Awaited<ReturnType<typeof importLibraryFile>> | null = null;
  let bulkImport: { version: number; profiles: ImportedProfile[] } | null = null;
  let loadingPlate: StudioPlateSource | undefined;
  let traced: Traced | null = null;
  try {
    // A text is checked against its font as it's drawn: the font is read first.
    await loadFontsFor(args);
    if (definition.kind === "import") {
      const parsed = parseCommandArgs(definition, args);
      if (name === "trace_picture") traced = await traceFor(userId, id, parsed);
      else if (name === "load_source_plate") {
        const design = await owned(prisma, userId, id);
        const plate = studioPlates(documentOf(design)).find((item) => item.id === parsed.plate_id);
        if (!plate) throw new CommandError("That plate doesn't belong to this design.");
        loadingPlate = plate.source;
        if (!loadingPlate) return { design: await out(prisma, design), summary: "Plate already loaded", created: [] };
        const dir = studioAssetDir(userId, id);
        imported = await importLibraryProject(
          path.join(dir, `${loadingPlate.archive_id}.3mf`),
          dir,
          loadingPlate.model,
          loadingPlate,
        );
      } else {
        const design = await owned(prisma, userId, id);
        const defer = parsed.defer_plates === true;
        const hasPlacement = parsed.plate_id || parsed.position || parsed.rotation || parsed.name || parsed.color;
        if (parsed.all_files === true) {
          if (parsed.file_id || parsed.defer_plates !== undefined || hasPlacement)
            throw new CommandError("Import all files without a file ID, deferred-loading option or placement.");
          const doc = documentOf(design);
          if (doc.features.length || doc.plates || doc.profiles)
            throw new CommandError("Open a new design to import all of a model's files.");
          bulkImport = {
            version: design.version,
            profiles: await importLibraryFiles(userId, id, String(parsed.model_id)),
          };
        } else {
          if (defer && hasPlacement) throw new CommandError("A deferred 3MF opens in its original layout.");
          imported = await importLibraryFile(
            userId,
            id,
            String(parsed.model_id),
            parsed.file_id as string | undefined,
            defer,
          );
        }
      }
    }
    // A measuring command measures outside the lock too, and again if the design changed before the lock was had.
    for (let tries = 1; ; tries++) {
      const measured =
        definition.kind === "measure" ? await measuredFor(userId, id, name, parseCommandArgs(definition, args)) : null;
      const done = await prisma.$transaction(async (tx): Promise<StudioCommandOut | null> => {
        await tx.$queryRaw`SELECT id FROM "StudioDesign" WHERE id = ${id} FOR UPDATE`;
        const design = await owned(tx, userId, id);
        const parsed = parseCommandArgs(definition, args);
        if (measured && design.version !== measured.version) return null;

        if (definition.kind === "design") {
          const renamed = String(parsed.name);
          const updated = await tx.studioDesign.update({
            where: { id },
            data: { name: renamed, version: { increment: 1 } },
          });
          return { design: await out(tx, updated), summary: `Renamed the design “${renamed}”`, created: [] };
        }

        if (definition.kind === "history") {
          const undo = name === "undo";
          const [current, target] = await Promise.all([
            tx.studioRevision.findUnique({ where: { designId_position: { designId: id, position: design.position } } }),
            tx.studioRevision.findUnique({
              where: { designId_position: { designId: id, position: design.position + (undo ? -1 : 1) } },
            }),
          ]);
          if (!target) throw new CommandError(undo ? "There's nothing to undo." : "There's nothing to redo.");
          const updated = await tx.studioDesign.update({
            where: { id },
            data: { document: json(target.document), position: target.position, version: { increment: 1 } },
          });
          const what = undo ? current?.summary : target.summary;
          return {
            design: await out(tx, updated),
            summary: `${undo ? "Undid" : "Redid"}${what ? `: ${what}` : ""}`,
            created: [],
          };
        }

        const doc = documentOf(design);
        let outcome: CommandOutcome;
        if (bulkImport) {
          if (design.version !== bulkImport.version)
            throw new HttpError(409, "The design changed while the files were importing", "studio_design_changed");
          outcome = addImportedProfiles(doc, bulkImport.profiles);
        } else if (loadingPlate && imported?.kind === "project") {
          const plates = studioPlates(doc).map((plate) => ({ ...plate }));
          const plate = plates.find((item) => item.id === parsed.plate_id);
          if (!plate) throw new CommandError("That plate was removed while it was loading.");
          if (!plate.source) return { design: await out(tx, design), summary: "Plate already loaded", created: [] };
          if (plate.source.archive_id !== loadingPlate.archive_id || plate.source.index !== loadingPlate.index)
            throw new CommandError("That plate changed while it was loading. Try again.");
          delete plate.source;
          outcome = addImportedProject({ ...doc, plates }, imported, { plate_id: plate.id });
        } else if (imported?.kind === "deferred") {
          outcome = addDeferredProject(doc, imported);
        } else if (imported?.kind === "project") {
          outcome = addImportedProject(doc, imported, parsed);
        } else if (imported?.kind === "mesh") {
          outcome = addMesh(doc, imported.mesh, parsed);
        } else if (measured) {
          outcome = measured.apply(doc);
        } else if (traced) {
          outcome = addTrace(doc, parsed as Parameters<typeof addTrace>[1], traced);
        } else {
          outcome = applyCommand(doc, name, parsed);
          // The page always says "person"; who it really was is known here.
          if (name === "set_print_profile" && actor !== "user") {
            const settings = profileSettings(outcome.document, parsed.profile_id as string | undefined).print_profile;
            if (settings) settings.by = actor;
          }
        }
        const position = design.position + 1;
        // A change after an undo leaves nothing to redo; past the limit, the oldest are let go.
        await tx.studioRevision.deleteMany({
          where: {
            designId: id,
            OR: [{ position: { gte: position } }, { position: { lte: position - HISTORY_LIMIT } }],
          },
        });
        await tx.studioRevision.create({
          data: {
            designId: id,
            position,
            document: json(outcome.document),
            command: name,
            args: json(parsed),
            summary: outcome.summary,
            actor,
          },
        });
        const updated = await tx.studioDesign.update({
          where: { id },
          data: { document: json(outcome.document), position, version: { increment: 1 } },
        });
        return { design: await out(tx, updated), summary: outcome.summary, created: outcome.created };
      });
      if (done) {
        if (loadingPlate && imported && !done.created.length) await removeImportFiles(imported.destinations);
        return done;
      }
      if (tries >= MEASURE_TRIES)
        throw new HttpError(409, "The design kept changing while it was being measured: try again", "studio_busy");
    }
  } catch (error) {
    // An import that didn't make it into the design leaves no copy behind.
    if (imported) await removeImportFiles(imported.destinations);
    if (bulkImport) await removeImportFiles(bulkImport.profiles.flatMap(({ file }) => file.destinations));
    if (error instanceof CommandError) throw new HttpError(400, error.message, error.code ?? "studio_command_refused");
    throw error;
  }
}
