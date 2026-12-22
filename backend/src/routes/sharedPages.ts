import { Router, type Request, type Response } from "express";
import type { ShareLink } from "@prisma/client";
import { prisma } from "../db";
import { kindOfStored } from "../files/kinds";
import { resolvePrintsForDownload, sendPrintsZip } from "../services/downloadZip";
import { resolvePlateFilePath } from "../services/printCreation";
import { managedPrintFilePath, printFileStillNames } from "../services/printFileService";
import { plateStillNames } from "../services/printService";
import {
  sendBuildPlatePicture,
  sendDescriptionImage,
  sendPlatePreview,
  sendPlateRender,
  sendPlateThumb,
  sendPreviewImage,
  sendPreviewImageThumb,
} from "../services/sendModelPictures";
import { countOpen, linkGone, openShareLink, sharedByLink, sharedModelOut } from "../services/shareLinks";
import { inZipPlace, takePlace } from "../services/shareLinkLimits";
import { asyncHandler } from "../utils/asyncHandler";
import { attachmentDisposition, HttpError } from "../utils/fileUtils";
import { sendStored } from "../utils/sendStored";

// What a share link opens, /api/s/<token>/..., for anyone who has it: the only model data served to someone who isn't
// signed in. Every route starts from the link and reads only the one model it's for, whoever asks: a session sent with
// the request changes nothing. Read-only: nothing here takes a body. Mounted before the routers that ask for a sign-in.

const router = Router();

router.use((_req, res, next) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  // The address is the key: it isn't passed on to sites the page links to.
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});

const withLink = (handle: (req: Request, res: Response, link: ShareLink) => Promise<void>) =>
  asyncHandler(async (req, res) => handle(req, res, await openShareLink(req.params.token)));

/** `?again=1` for a page this browser has opened before, which isn't counted. */
router.get(
  "/:token",
  withLink(async (req, res, link) => {
    const shared = await sharedModelOut(link);
    res.setHeader("Cache-Control", "no-store");
    res.json(shared);
    if (req.query.again !== "1") void countOpen(link).catch(() => undefined);
  }),
);

const picture = (send: (req: Request, res: Response, scope: ReturnType<typeof sharedByLink>) => Promise<void>) =>
  withLink((req, res, link) => send(req, res, sharedByLink(link)));

router.get("/:token/preview-image/:id/file.jpg", picture(sendPreviewImage));
router.get("/:token/preview-image/:id/thumb.jpg", picture(sendPreviewImageThumb));
router.get("/:token/description-image/:id", picture(sendDescriptionImage));
router.get("/:token/plate/:plateId/thumb.jpg", picture(sendPlateThumb));
router.get("/:token/plate/:plateId/render.png", picture(sendPlateRender));
router.get("/:token/plate/:plateId/profile-plate/:index.png", picture(sendBuildPlatePicture));
router.get(
  "/:token/plate/:plateId/preview.glb",
  withLink(async (req, res, link) => {
    takePlace(req, res, link.id, "preview");
    await sendPlatePreview(req, res, sharedByLink(link));
  }),
);

function assertDownloads(link: ShareLink): void {
  if (!link.allowDownload) throw new HttpError(403, "This link is for viewing only", "share_link_view_only");
}

/** A plate's own file. On a link for viewing only, just a plain mesh (an STL, say), which the 3D preview draws in the
 *  browser and so has to have; a 3MF's preview is the server's. */
router.get(
  "/:token/plate/:plateId/file/:filename",
  withLink(async (req, res, link) => {
    const plate = await prisma.plate.findFirst({ where: { id: req.params.plateId, print: sharedByLink(link) } });
    if (!plate) throw new HttpError(404, "Not found");
    const drawnInBrowser = kindOfStored(plate.filename) === "mesh" && !/\.3mf$/i.test(plate.filename);
    if (!drawnInBrowser) assertDownloads(link);
    const filePath = resolvePlateFilePath(plate);
    if (!filePath) throw new HttpError(404, "Not found");
    takePlace(req, res, link.id);
    await sendStored(res, {
      filePath,
      site: "serve.plate",
      stillNames: () => plateStillNames(plate),
      headers: () => {
        res.setHeader("Content-Type", plate.mime || "application/octet-stream");
        res.setHeader("Content-Disposition", attachmentDisposition(plate.filename));
        res.setHeader("Cache-Control", "private, no-cache");
      },
    });
  }),
);

/** A supporting file or the prepared print, always as a download: nothing of a model's runs in the page. */
router.get(
  "/:token/files/:fileId",
  withLink(async (req, res, link) => {
    assertDownloads(link);
    const file = await prisma.printFile.findFirst({
      where: { id: req.params.fileId, print: sharedByLink(link), role: { in: ["SUPPORTING", "PREPARED"] } },
    });
    if (!file) throw new HttpError(404, "Not found");
    const prepared = file.role === "PREPARED";
    takePlace(req, res, link.id);
    await sendStored(res, {
      filePath: managedPrintFilePath(file),
      site: prepared ? "serve.prepared" : "serve.supporting",
      stillNames: () => printFileStillNames(file, { prepared }),
      headers: () => {
        res.setHeader("Content-Type", file.mime || "application/octet-stream");
        res.setHeader("Content-Disposition", attachmentDisposition(file.filename));
        res.setHeader("Cache-Control", "private, no-cache");
      },
    });
  }),
);

/** All of the model's files, as the app zips them, without the category it's filed under. */
router.get(
  "/:token/download.zip",
  withLink(async (req, res, link) => {
    assertDownloads(link);
    const prints = await resolvePrintsForDownload(link.userId, { print_ids: [link.printId] });
    if (!prints.length) throw new HttpError(404, "Not found");
    const name = (prints[0].title || prints[0].name).replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 80) || "model";
    res.setHeader("Cache-Control", "no-store");
    await inZipPlace(req, res, link.id, () => sendPrintsZip(res, prints, `${name}.zip`, { flatten: true }));
  }),
);

// Anything else under a link stops here, rather than reaching the app's own routes.
router.use(() => {
  throw linkGone();
});

export default router;
