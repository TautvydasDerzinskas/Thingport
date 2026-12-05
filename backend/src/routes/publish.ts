import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import {
  cancelPublishJob,
  checkPublishProfile,
  getPublishJob,
  listPublishJobs,
  preparePublish,
  publishFormOut,
  startPublish,
} from "../services/publish";
import { descriptionLength, descriptionLinksTooLong } from "../services/publish/description";
import { asyncHandler } from "../utils/asyncHandler";
import { parseBody } from "../utils/validate";

// Publishing a model to a provider (services/publish/). Each route takes requireAuth itself, so the router doesn't turn
// away what's after it.
const router = Router();

router.get(
  "/print/:id/publish/:provider",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(publishFormOut(await preparePublish(req.userId!, req.params.id, req.params.provider)));
  }),
);

const checkSchema = z.object({
  plate_id: z.string().max(50),
  printer: z
    .object({ id: z.string().min(1).max(200), nozzle: z.string().min(1).max(10) })
    .nullable()
    .optional(),
});

// A POST for its body: it reads, and changes nothing.
router.post(
  "/print/:id/publish/:provider/check",
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = parseBody(checkSchema, req.body);
    const result = await checkPublishProfile(
      req.userId!,
      req.params.id,
      req.params.provider,
      body.plate_id,
      body.printer ?? null,
    );
    res.json({ printer: result.printer, needs_printer: result.needsPrinter, issues: result.issues });
  }),
);

// A description's length as a site getting it each way counts it (PublishRules.descriptionAs), and whether its links
// come to more than any site takes, for the wizard to count it as the publish route will. A POST for its body: it reads, and changes nothing.
const descriptionSchema = z.object({ description: z.string().max(100_000) });

router.post(
  "/publish/description-length",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { description } = parseBody(descriptionSchema, req.body);
    const html = descriptionLength(description, "html");
    const text = descriptionLength(description, "text");
    res.json({
      html,
      markdown: descriptionLength(description, "markdown"),
      text,
      linksTooLong: descriptionLinksTooLong(description, html, text),
    });
  }),
);

router.post(
  "/print/:id/publish/:provider",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.status(202).json(await startPublish(req.userId!, req.params.id, req.params.provider, req.body));
  }),
);

router.get(
  "/print/:id/publish-jobs",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ jobs: await listPublishJobs(req.userId!, req.params.id) });
  }),
);

router.get(
  "/publish-jobs/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await getPublishJob(req.userId!, req.params.id));
  }),
);

router.post(
  "/publish-jobs/:id/cancel",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await cancelPublishJob(req.userId!, req.params.id));
  }),
);

export default router;
