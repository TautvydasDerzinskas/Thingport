import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { requireAdmin, requireAuth } from "../auth";
import { HttpError } from "../utils/fileUtils";
import { asyncHandler } from "../utils/asyncHandler";
import { parseBody } from "../utils/validate";
import { toAuthorOut, toUserOut } from "../dto";
import {
  editAuthor,
  getLinkedAuthorsForUser,
  isAuthorLinked,
  linkAuthorToUser,
  retryAuthorLicenseFiles,
} from "../services/authorService";
import { BIO_MAX_LENGTH, PROFILE_LINKS_MAX } from "../services/publicProfileService";
import { webAddress } from "./profile";

const AUTHOR_NAME_MAX_LENGTH = 200;

const router = Router();
router.use(requireAuth);

// Authors are shared across users, so there's no ownership check.
router.get(
  "/author/:id",
  asyncHandler(async (req, res) => {
    const author = await prisma.author.findUnique({ where: { id: req.params.id } });
    if (!author) throw new HttpError(404, "Author not found");
    res.json(toAuthorOut(author, await isAuthorLinked(author.id)));
  }),
);

// Each field is optional: only the ones sent change. An empty name or bio clears it.
const authorEditSchema = z
  .object({
    name: z
      .string()
      .trim()
      .max(AUTHOR_NAME_MAX_LENGTH, `Keep the name to ${AUTHOR_NAME_MAX_LENGTH} characters`)
      .nullable(),
    bio: z.string().trim().max(BIO_MAX_LENGTH, `Keep the bio to ${BIO_MAX_LENGTH} characters`).nullable(),
    links: z.array(webAddress).max(PROFILE_LINKS_MAX, `Up to ${PROFILE_LINKS_MAX} links`),
  })
  .partial();

router.patch(
  "/author/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const edit = parseBody(authorEditSchema, req.body);
    // Read first: a lookup that fails then leaves the edit unsaved, not saved behind an error.
    const linked = await isAuthorLinked(req.params.id);
    const { author, licenseSyncFailed } = await editAuthor(req.params.id, edit);
    res.json({
      ...toAuthorOut(author, linked),
      license_sync_failed: licenseSyncFailed,
    });
  }),
);

// The editor's Retry after a save left LICENSE.txt files naming the author as before. Sends nothing to save.
router.post(
  "/author/:id/license-files",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { author, licenseSyncFailed } = await retryAuthorLicenseFiles(req.params.id);
    res.json({
      ...toAuthorOut(author, await isAuthorLinked(author.id)),
      license_sync_failed: licenseSyncFailed,
    });
  }),
);

router.get(
  "/me/author-links",
  asyncHandler(async (req, res) => {
    const authors = await getLinkedAuthorsForUser(req.userId!);
    res.json(authors.map((a) => toAuthorOut(a, true)));
  }),
);

router.post(
  "/author/:id/link",
  asyncHandler(async (req, res) => {
    const { author, user } = await linkAuthorToUser(req.userId!, req.params.id);
    res.json({ author: toAuthorOut(author, true), user: toUserOut(user) });
  }),
);

export default router;
