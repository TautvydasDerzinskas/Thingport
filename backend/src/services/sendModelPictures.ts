import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import { readZipEntry } from "../utils/zipReader";
import { buildPlatePreview, getBuildPlateManifest } from "./buildPlatePreviewCache";
import { descriptionImagePath } from "./descriptionImageService";
import {
  canRenderModelImage,
  generateModelPreviewGlb,
  modelImagePath,
  modelImageState,
  modelPreviewGlbPath,
  modelPreviewState,
} from "./modelPreviewCache";
import { galleryCardPicture, generateCardRender, previewImagePath } from "./previewImageService";
import { resolvePlateFilePath } from "./printCreation";
import { isProfileProject, plateThumbEntry } from "./printProfileFile";
import { plateThumbPath } from "./printService";
import { getPreviewMode, getSimplifyPreviews } from "./settingsService";

// A model's pictures and its 3D preview, for the app and for a share link's page. `scope` is which models the one asking
// may see: readablePrintWhere for someone signed in, the one shared model for a link.

export async function sendPlateThumb(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const plate = await prisma.plate.findFirst({
    where: { id: req.params.plateId, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!plate) throw new HttpError(404, "Not found");
  const thumbPath = plateThumbPath(plate.id, plate.print.assetsPath);
  if (!fs.existsSync(thumbPath)) throw new HttpError(404, "Not found");
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path.resolve(thumbPath));
}

const PLATE_PICTURE_LIMIT = 8 * 1024 * 1024;

/** A build plate's own picture out of a print profile's 3MF, read from the file each time rather than kept: the file
 *  already holds it, and it changes with the file. */
export async function sendBuildPlatePicture(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const index = Number(req.params.index);
  if (!Number.isSafeInteger(index) || index < 0 || index > 9999) throw new HttpError(404, "Not found");
  const plate = await prisma.plate.findFirst({ where: { id: req.params.plateId, print: scope } });
  if (!plate || !isProfileProject(plate.filename)) throw new HttpError(404, "Not found");
  const filePath = resolvePlateFilePath(plate);
  const png = filePath
    ? ((await readZipEntry(filePath, plateThumbEntry(index), PLATE_PICTURE_LIMIT).catch(() => null)) ??
      (await readZipEntry(filePath, `Metadata/top_${index}.png`, PLATE_PICTURE_LIMIT).catch(() => null)))
    : null;
  if (!png) throw new HttpError(404, "Not found");
  res.setHeader("Content-Type", "image/png");
  // Versioned URLs change with the plate; the bare one is asked for again.
  res.setHeader("Cache-Control", req.query.v ? "private, max-age=31536000, immutable" : "private, no-cache");
  res.send(png);
}

export async function sendPlatePreview(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const plate = await prisma.plate.findFirst({
    where: { id: req.params.plateId, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!plate) throw new HttpError(404, "Not found");
  if (req.query.plates === "1" || req.query.buildPlate !== undefined) {
    if (!isProfileProject(plate.filename) || (await getPreviewMode()) === "disabled")
      throw new HttpError(404, "Build plate previews are unavailable", "PREVIEW_UNSUPPORTED");
    const source = resolvePlateFilePath(plate);
    if (!source) throw new HttpError(404, "Model file is missing", "PREVIEW_FAILED");
    const simplify = await getSimplifyPreviews();
    const manifest = await getBuildPlateManifest(source, simplify);
    if (!manifest) throw new HttpError(404, "Build plate previews are unavailable", "PREVIEW_UNSUPPORTED");
    if (req.query.plates === "1") {
      res.setHeader("Cache-Control", "private, no-cache");
      res.json(manifest);
      return;
    }
    const buildPlate =
      typeof req.query.buildPlate === "string" && /^\d+$/.test(req.query.buildPlate)
        ? Number(req.query.buildPlate)
        : NaN;
    if (manifest.version !== req.query.projectVersion || !manifest.plates.some(({ index }) => index === buildPlate))
      throw new HttpError(404, "That build plate is unavailable", "PREVIEW_FAILED");
    const preview = buildPlatePreview(plate.id, source, manifest.version, buildPlate, simplify);
    if (preview.status !== "ready")
      throw new HttpError(
        404,
        preview.status === "generating"
          ? "Preview is being generated"
          : "This build plate preview couldn't be generated",
        preview.status === "generating" ? "PREVIEW_GENERATING" : "PREVIEW_FAILED",
      );
    res.setHeader("Content-Type", "model/gltf-binary");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.sendFile(path.resolve(preview.file));
    return;
  }
  const home = plate.print.assetsPath;
  const glbPath = modelPreviewGlbPath(plate.id, home);
  if (!fs.existsSync(glbPath)) {
    // The 404's code tells the viewer what to do: PREVIEW_DISABLED means parse in the browser;
    // otherwise generation is kicked off here and the viewer waits (PREVIEW_GENERATING) or gives up
    // (PREVIEW_FAILED), never parsing a file the server found too heavy.
    if (!plate.filename.toLowerCase().endsWith(".3mf")) throw new HttpError(404, "Not found");
    if ((await getPreviewMode()) === "disabled") {
      throw new HttpError(404, "Preview generation is disabled", "PREVIEW_DISABLED");
    }
    const srcPath = resolvePlateFilePath(plate);
    if (!srcPath) throw new HttpError(404, "Model file is missing", "PREVIEW_FAILED");
    void generateModelPreviewGlb(plate.id, srcPath, home);
    const state = modelPreviewState(plate.id, home);
    if (state === "unsupported") {
      throw new HttpError(404, "This 3MF's layout isn't supported by the server preview", "PREVIEW_UNSUPPORTED");
    }
    if (state === "failed") {
      throw new HttpError(404, "No preview could be generated for this model", "PREVIEW_FAILED");
    }
    throw new HttpError(404, "Preview is being generated", "PREVIEW_GENERATING");
  }
  res.setHeader("Content-Type", "model/gltf-binary");
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path.resolve(glbPath));
}

export async function sendDescriptionImage(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const image = await prisma.descriptionImage.findFirst({
    where: { id: req.params.id, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!image) throw new HttpError(404, "Not found");
  const filePath = descriptionImagePath(image, image.print.assetsPath);
  if (!fs.existsSync(filePath)) throw new HttpError(404, "Not found");
  res.setHeader("Content-Type", image.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path.resolve(filePath));
}

export async function sendPreviewImage(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const image = await prisma.previewImage.findFirst({
    where: { id: req.params.id, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!image) throw new HttpError(404, "Not found");
  const filePath = previewImagePath(image.id, image.print.assetsPath);
  if (!fs.existsSync(filePath)) throw new HttpError(404, "Not found");
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path.resolve(filePath));
}

/** The image at card size, made on first request (previewImageService galleryCardPicture). */
export async function sendPreviewImageThumb(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const image = await prisma.previewImage.findFirst({
    where: { id: req.params.id, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!image) throw new HttpError(404, "Not found");
  const picture = await galleryCardPicture(image.id, image.print.assetsPath);
  if (!picture) throw new HttpError(404, "Not found");
  res.setHeader("Content-Type", "image/jpeg");
  // The full image standing in isn't kept, so the copy is served once it can be written.
  res.setHeader(
    "Cache-Control",
    picture.copy && req.query.v ? "private, max-age=31536000, immutable" : "private, no-cache",
  );
  res.sendFile(path.resolve(picture.path));
}

/** The server's grey picture of a plate. Built on first request for models from before it existed; new uploads queue
 *  theirs straight away. */
export async function sendPlateRender(req: Request, res: Response, scope: Prisma.PrintWhereInput): Promise<void> {
  const plate = await prisma.plate.findFirst({
    where: { id: req.params.plateId, print: scope },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!plate) throw new HttpError(404, "Not found");
  const imagePath = modelImagePath(plate.id, plate.print.assetsPath, "render");
  if (!fs.existsSync(imagePath)) {
    if (!canRenderModelImage(plate.filename))
      throw new HttpError(404, "No picture for this file type", "PREVIEW_UNSUPPORTED");
    if ((await getPreviewMode()) === "disabled") {
      throw new HttpError(404, "Preview generation is disabled", "PREVIEW_DISABLED");
    }
    const srcPath = resolvePlateFilePath(plate);
    if (!srcPath) throw new HttpError(404, "Model file is missing", "PREVIEW_FAILED");
    void generateCardRender(plate.id, srcPath, plate.filename);
    const state = modelImageState(plate.id, plate.print.assetsPath, "render");
    if (state === "unsupported") {
      throw new HttpError(404, "This file's layout can't be drawn by the server", "PREVIEW_UNSUPPORTED");
    }
    if (state === "failed") {
      throw new HttpError(404, "No picture could be made for this model", "PREVIEW_FAILED");
    }
    throw new HttpError(404, "Picture is being made", "PREVIEW_GENERATING");
  }
  res.setHeader("Content-Type", "image/png");
  // Versioned URLs never change; the bare one is how a missing picture gets asked for.
  res.setHeader("Cache-Control", req.query.v ? "private, max-age=31536000, immutable" : "private, no-cache");
  res.sendFile(path.resolve(imagePath));
}
