import fs from "node:fs";
import { Router, type Response } from "express";
import { z } from "zod";
import type { PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { requireAuth } from "../auth";
import { attachmentDisposition, inlineDisposition, HttpError } from "../utils/fileUtils";
import { asyncHandler } from "../utils/asyncHandler";
import { parseBody } from "../utils/validate";
import { sendStored } from "../utils/sendStored";
import { modelUpload } from "../uploadMiddleware";
import {
  deletePreparedFile,
  deleteSupportingFile,
  listSupportingFiles,
  managedPrintFilePath,
  printFileStillNames,
} from "../services/printFileService";
import { addModelFiles, changeModelFile, outcomeUnknown } from "../services/modelFileEdits";
import { toPrintFileOut } from "../dto";
import { printOutById } from "../services/printLoader";
import { listedSize } from "../services/importSkipped";
import { supportingStateOf } from "../services/missingFilesService";
import { removeMissingSupportingFiles, restoreMissingSiteFiles } from "../services/siteFilesRestore";
import { readablePrintWhere } from "../services/socialService";
import { inlineTypeOf } from "../files/kinds";
import { createLogger } from "../logger";

const log = createLogger("print-files");
const router = Router();
router.use(requireAuth);

/** A supporting file's headers. With `inline`, one its kind shows safely in place is sent to be, and anything else
 *  downloads as always: an SVG or a web page never runs in the page. */
function fileHeaders(res: Response, record: PrintFile, inline = false): void {
  // Never read as another type than the one sent.
  res.setHeader("X-Content-Type-Options", "nosniff");
  const shown = inline ? inlineTypeOf(record.filename) : null;
  if (!shown) {
    res.setHeader("Content-Type", record.mime || "application/octet-stream");
    res.setHeader("Content-Disposition", attachmentDisposition(record.filename));
    return;
  }
  res.setHeader("Content-Type", shown.type);
  res.setHeader("Content-Disposition", inlineDisposition(record.filename));
  res.setHeader("Referrer-Policy", "no-referrer");
  // Shown with nothing it may run; the browser's own PDF viewer doesn't work inside a sandbox.
  if (shown.view !== "pdf") res.setHeader("Content-Security-Policy", "sandbox");
}

router.get(
  "/print/:id/files",
  asyncHandler(async (req, res) => {
    const print = await prisma.print.findFirst({
      where: { id: req.params.id, AND: [await readablePrintWhere(req.userId!)] },
    });
    if (!print) throw new HttpError(404, "Print not found");
    const files = await listSupportingFiles(print.id);
    const plates = await prisma.plate.findMany({ where: { printId: print.id }, select: { filename: true } });
    const state = await supportingStateOf(files, plates, print.sourceProvider);
    res.json(files.map((file) => toPrintFileOut(file, state)));
  }),
);

const addSchema = z.object({
  // The request's own key: the same request again answers with what the first one saved.
  op_id: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\w.:-]+$/)
    .optional(),
  as: z.enum(["plate", "supporting"]).optional(),
});

/** Adds files to one of the user's models (`files`, or one as `file`, as earlier versions sent it), each going where its
 *  kind says (modelFileEdits.addModelFiles) and answered on its own in `results`. A request where every file failed
 *  answers the first error whose outcome is unknown (a 5xx, 408 or `operation_in_progress`), else the first file's error.
 *  `print_error` takes the place of `print` when the model can't be read after the files went in. */
router.post(
  "/print/:id/files",
  modelUpload.fields([
    { name: "files", maxCount: 50 },
    { name: "file", maxCount: 1 },
  ]),
  asyncHandler(async (req, res) => {
    const sent = (req.files as Record<string, Express.Multer.File[]> | undefined) ?? {};
    const files = [...(sent.files ?? []), ...(sent.file ?? [])];
    try {
      if (!files.length) throw new HttpError(400, "No file uploaded");
      // The two are alternatives, and their order across fields is lost: a request mixing them is refused.
      if (sent.files?.length && sent.file?.length) throw new HttpError(400, "Send the files as files or one as file");
      const { op_id, as } = parseBody(addSchema, req.body);
      const print = await prisma.print.findFirst({ where: { id: req.params.id, userId: req.userId } });
      if (!print) throw new HttpError(404, "Print not found");
      const results = await addModelFiles(
        req.userId!,
        print.id,
        files.map((file) => ({
          path: file.path,
          originalname: file.originalname || "supporting-file",
          mimetype: file.mimetype,
          as,
        })),
        { opId: op_id },
      );
      const failed = results.flatMap((result) => (result.ok ? [] : [result]));
      if (failed.length === results.length) {
        // One whose outcome is unknown answers for them all: a refusal of another doesn't say none was saved.
        const answer = failed.find(outcomeUnknown) ?? failed[0];
        throw new HttpError(answer.status, answer.error, answer.code);
      }
      // Saved: a model that can't be read after them never takes the results out of the answer.
      let after;
      try {
        after = await printOutById(req.userId!, print.id);
      } catch (error) {
        log.warn("couldn't read a model after adding files to it", { print: print.id, error });
        res.json({
          results,
          print_error: "The files are saved, but the model couldn't be read after them; read it again",
        });
        return;
      }
      res.json({ print: after, results });
    } finally {
      // Each on its own, and never in the answer's place: one that can't go is logged, and the rest still go.
      for (const file of files) {
        await fs.promises
          .rm(file.path, { force: true })
          .catch((error: unknown) =>
            log.warn("couldn't remove an uploaded temporary file", { file: file.path, error }),
          );
      }
    }
  }),
);

const missingSchema = z.object({
  // The entries to restore or remove; left out, every missing one.
  file_ids: z.array(z.string().min(1).max(100)).min(1).max(1000).optional(),
});

/** The model read after its missing files were dealt with, or `print_error` in its place: what was done is saved, and
 *  a model that can't be read after it never takes that out of the answer. */
async function printAfterMissing(
  userId: string,
  printId: string,
): Promise<{ print: Awaited<ReturnType<typeof printOutById>> } | { print_error: string }> {
  try {
    return { print: await printOutById(userId, printId) };
  } catch (error) {
    log.warn("couldn't read a model after dealing with its missing files", { print: printId, error });
    return { print_error: "That's saved, but the model couldn't be read after it; read it again" };
  }
}

/** Fetches the model's missing site files again from the site that gave them, into their entries
 *  (siteFilesRestore.restoreMissingSiteFiles), and answers the model with what was restored and what was left;
 *  `waiting` where they come with Thingport Grab's next visit to the site instead. */
router.post(
  "/print/:id/files/missing/restore",
  asyncHandler(async (req, res) => {
    const { file_ids } = parseBody(missingSchema, req.body ?? {});
    const { restored, left, waiting } = await restoreMissingSiteFiles(req.userId!, req.params.id, file_ids);
    res.json({
      restored,
      left: left.map(({ name, reason, size }) => ({ name, reason, size: listedSize(size) })),
      ...(waiting ? { waiting: true } : {}),
      ...(await printAfterMissing(req.userId!, req.params.id)),
    });
  }),
);

/** Removes the entries of the model's supporting files that are gone, and answers the model. */
router.post(
  "/print/:id/files/missing/remove",
  asyncHandler(async (req, res) => {
    const { file_ids } = parseBody(missingSchema, req.body ?? {});
    const removed = await removeMissingSupportingFiles(req.userId!, req.params.id, file_ids);
    res.json({ removed, ...(await printAfterMissing(req.userId!, req.params.id)) });
  }),
);

const changeSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    role: z.enum(["plate", "supporting", "prepared"]).optional(),
  })
  .refine((body) => body.name !== undefined || body.role !== undefined, "Give a name, a role or both");

/** Renames one of the model's files, a plate or one beside them, or changes what it is to the model (a plate, a
 *  supporting file or its prepared print), or both: a role change it would refuse renames nothing. A file that changes
 *  between plate and file gets a new id, which `file` gives, with `print_error` in place of `print` when the model
 *  can't be read after the change. */
router.patch(
  "/print/:id/files/:fileId",
  asyncHandler(async (req, res) => {
    const change = parseBody(changeSchema, req.body);
    const file = await changeModelFile(req.userId!, req.params.id, req.params.fileId, change);
    // The change is saved: a model that can't be read after it never takes the new id out of the answer.
    let print;
    try {
      print = await printOutById(req.userId!, req.params.id);
    } catch (error) {
      log.warn("couldn't read a model after changing one of its files", { print: req.params.id, error });
      res.json({ file, print_error: "The change is saved, but the model couldn't be read after it; read it again" });
      return;
    }
    res.json({ print, file });
  }),
);

router.get(
  "/print/:id/files/:fileId",
  asyncHandler(async (req, res) => {
    const print = await prisma.print.findFirst({
      where: { id: req.params.id, AND: [await readablePrintWhere(req.userId!)] },
    });
    if (!print) throw new HttpError(404, "Not found");
    const record = await prisma.printFile.findUnique({ where: { id: req.params.fileId } });
    // A supporting file or the prepared print, by its own id: a link to one stays that file's whatever takes the slot.
    if (!record || record.printId !== print.id || (record.role !== "SUPPORTING" && record.role !== "PREPARED")) {
      throw new HttpError(404, "Not found");
    }
    const prepared = record.role === "PREPARED";
    await sendStored(res, {
      filePath: managedPrintFilePath(record),
      site: prepared ? "serve.prepared" : "serve.supporting",
      stillNames: () => printFileStillNames(record, { prepared }),
      headers: () => fileHeaders(res, record, req.query.inline === "1"),
    });
  }),
);

router.delete(
  "/print/:id/files/:fileId",
  asyncHandler(async (req, res) => {
    // By its own id: the prepared print only while it still is that file, so a remove meant for one never takes another.
    const record = await prisma.printFile.findFirst({ where: { id: req.params.fileId, printId: req.params.id } });
    const print =
      record?.role === "PREPARED"
        ? await deletePreparedFile(req.userId!, req.params.id, req.params.fileId)
        : await deleteSupportingFile(req.userId!, req.params.id, req.params.fileId);
    res.json({ print: await printOutById(req.userId!, print.id) });
  }),
);

router.get(
  "/print/:id/prepared-print",
  asyncHandler(async (req, res) => {
    const print = await prisma.print.findFirst({
      where: { id: req.params.id, AND: [await readablePrintWhere(req.userId!)] },
    });
    if (!print || !print.preparedFileId) throw new HttpError(404, "Not found");
    const record = await prisma.printFile.findUnique({ where: { id: print.preparedFileId } });
    if (!record || record.printId !== print.id || record.role !== "PREPARED") throw new HttpError(404, "Not found");
    await sendStored(res, {
      filePath: managedPrintFilePath(record),
      site: "serve.prepared",
      stillNames: () => printFileStillNames(record, { prepared: true }),
      headers: () => fileHeaders(res, record),
    });
  }),
);

router.delete(
  "/print/:id/prepared-print",
  asyncHandler(async (req, res) => {
    const print = await deletePreparedFile(req.userId!, req.params.id);
    res.json({ print: await printOutById(req.userId!, print.id) });
  }),
);

export default router;
