import { Router, type Request } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import { parseBody } from "../utils/validate";
import { asyncHandler } from "../utils/asyncHandler";
import { listBookmarks, reorderBookmarks } from "../services/bookmarkService";
import { toolStatus } from "../services/toolsService";

const router = Router();
router.use(requireAuth);

/** The tools the user may open now: bookmarks of the others are kept but not listed. */
const openableTools = async (req: Request) => new Set((await toolStatus({ id: req.userId!, role: req.userRole! })).ids);

router.get(
  "/bookmarks",
  asyncHandler(async (req, res) => {
    res.json(await listBookmarks(req.userId!, await openableTools(req)));
  }),
);

const reorderSchema = z.object({ bookmark_ids: z.array(z.string()).min(1) });

router.post(
  "/bookmarks/reorder",
  asyncHandler(async (req, res) => {
    const body = parseBody(reorderSchema, req.body);
    const openable = await openableTools(req);
    await reorderBookmarks(req.userId!, body.bookmark_ids, openable);
    res.json(await listBookmarks(req.userId!, openable));
  }),
);

export default router;
