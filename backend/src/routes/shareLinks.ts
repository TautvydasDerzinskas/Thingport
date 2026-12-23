import { Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth } from "../auth";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";
import { createLog } from "../services/auditLog";
import { getShareLinkSettings, setShareLinkSettings } from "../services/settingsService";
import {
  deleteShareLink,
  ensureShareLink,
  listAllShareLinks,
  listShareLinks,
  SHARE_LINK_DAYS,
  updateShareLink,
} from "../services/shareLinks";

// A user's own share links, and an admin's switch and list of everyone's (services/shareLinks.ts). What a link opens is
// in routes/sharedPages.ts.

const router = Router();
router.use(requireAuth);

async function assertOn(): Promise<void> {
  if (!(await getShareLinkSettings()).enabled) throw new HttpError(404, "Share links are off", "share_links_off");
}

router.get(
  "/share-links/settings",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getShareLinkSettings());
  }),
);

router.patch(
  "/share-links/settings",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { enabled } = parseBody(z.object({ enabled: z.boolean() }), req.body);
    const settings = await setShareLinkSettings({ enabled });
    res.json(settings);
    void createLog({ userId: req.userId!, action: "share_link_settings_changed", details: { enabled } });
  }),
);

router.get(
  "/share-links/all",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    await assertOn();
    res.json(await listAllShareLinks());
  }),
);

router.get(
  "/share-links",
  asyncHandler(async (req, res) => {
    // A link opens what it shares whatever the token reading it may read, so a list of them is more than a token gets.
    if (req.viaApiToken) throw new HttpError(403, "API tokens can't read share links");
    await assertOn();
    res.json(await listShareLinks(req.userId!));
  }),
);

/** The model's link, made when it has none; `created` says whether this made it. */
router.put(
  "/print/:id/share-link",
  asyncHandler(async (req, res) => {
    await assertOn();
    const result = await ensureShareLink(req.userId!, req.params.id);
    res.json(result);
    if (result.created) {
      void createLog({
        userId: req.userId!,
        action: "share_link_created",
        targetId: req.params.id,
        details: { name: result.link.model.title },
      });
    }
  }),
);

const patchSchema = z
  .object({
    allow_download: z.boolean(),
    expires_in_days: z.union([z.literal(SHARE_LINK_DAYS[0]), z.literal(SHARE_LINK_DAYS[1]), z.null()]),
  })
  .partial()
  .strict();
router.patch(
  "/share-links/:id",
  asyncHandler(async (req, res) => {
    await assertOn();
    res.json(await updateShareLink(req.userId!, req.params.id, parseBody(patchSchema, req.body)));
  }),
);

router.delete(
  "/share-links/:id",
  asyncHandler(async (req, res) => {
    const link = await deleteShareLink(req.userId!, req.params.id, req.userRole === "ADMIN");
    res.json({ ok: true });
    void createLog({
      userId: req.userId!,
      action: "share_link_deleted",
      targetId: link.printId,
      details: { name: link.name, ...(link.userId === req.userId ? {} : { owner_id: link.userId }) },
    });
  }),
);

export default router;
