import { Router, type Request } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import { asyncHandler } from "../utils/asyncHandler";
import { parseBody } from "../utils/validate";
import {
  deleteOwnTool,
  deleteToolData,
  getToolData,
  listToolData,
  listTools,
  toolStatus,
  parseToolManifest,
  saveOwnTool,
  setToolData,
  syncToolModelsSoon,
  toolFetch,
  toolFetchSchema,
  fetchToolModelsFor,
  toolModelsOf,
  usableTool,
  type ToolUser,
} from "../services/toolsService";
import { addToolBookmark, listBookmarks, removeToolBookmark } from "../services/bookmarkService";
import {
  audienceSchema,
  deleteSharedData,
  getAudience,
  listSharedData,
  replaceEntrySchema,
  replaceToolEntry,
  setAudience,
  setSharedData,
  shareablePeople,
  sharedSetSchema,
} from "../services/toolSharedService";

// The tools a user may open, their own, and what a tool's script calls back for: the data it keeps, its models and
// the hosts it declares. Its other calls (collections, models, search) go to the API's own routes, as the user.
const router = Router();
router.use(requireAuth);

const userOf = (req: Request): ToolUser => ({ id: req.userId!, role: req.userRole! });

// Who may use tools comes along, so the sidebar knows whether to show them and the page whether to offer "New tool".
router.get(
  "/tools",
  asyncHandler(async (req, res) => {
    const user = userOf(req);
    res.json(await listTools(user));
    syncToolModelsSoon(user);
  }),
);

// Only IDs and access: active tabs use this to notice a tool disabled by an admin without refetching its script.
router.get(
  "/tools/status",
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await toolStatus(userOf(req)));
  }),
);

// The metadata comes as JSON or YAML text, as a tool's file holds it.
const saveSchema = z.object({
  slug: z.string(),
  metadata: z.string().max(200_000),
  script: z.string(),
  html: z.string().nullable().optional(),
  /** Its labels by language, as the editor's Labels panel keeps them; checked in the service. */
  locales: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});
router.put(
  "/tools",
  asyncHandler(async (req, res) => {
    const body = parseBody(saveSchema, req.body);
    res.json(
      await saveOwnTool(userOf(req), {
        slug: body.slug,
        manifest: parseToolManifest(body.metadata),
        script: body.script,
        html: body.html,
        locales: body.locales,
      }),
    );
  }),
);

router.delete(
  "/tools/:id",
  asyncHandler(async (req, res) => {
    await deleteOwnTool(req.userId!, String(req.params.id));
    res.status(204).end();
  }),
);

/** The user's bookmarks as GET /bookmarks lists them, so a client shows the change without asking again. */
const bookmarksOf = async (req: Request) => listBookmarks(req.userId!, new Set((await toolStatus(userOf(req))).ids));

// Pins it to the sidebar's bookmarks, beside tags and collections. Unpinning needs no access: it's the user's own row.
router.post(
  "/tools/:id/bookmark",
  asyncHandler(async (req, res) => {
    const tool = await usableTool(userOf(req), String(req.params.id));
    await addToolBookmark(req.userId!, tool.id);
    res.json(await bookmarksOf(req));
  }),
);

router.delete(
  "/tools/:id/bookmark",
  asyncHandler(async (req, res) => {
    await removeToolBookmark(req.userId!, String(req.params.id));
    res.json(await bookmarksOf(req));
  }),
);

// The user's copies of the models the tool brings, by the keys its metadata gives them.
router.get(
  "/tools/:id/models",
  asyncHandler(async (req, res) => {
    res.json({ models: await toolModelsOf(userOf(req), String(req.params.id)) });
  }),
);

// The models the tool brings that a piece of work needs, fetched now: a tool installed without its models can
// still be asked for something built out of a few of them.
const fetchModelsSchema = z.object({ keys: z.array(z.string().min(1)).min(1).max(100) });
router.post(
  "/tools/:id/models",
  asyncHandler(async (req, res) => {
    const { keys } = parseBody(fetchModelsSchema, req.body);
    res.json(await fetchToolModelsFor(userOf(req), String(req.params.id), keys));
  }),
);

router.get(
  "/tools/:id/storage",
  asyncHandler(async (req, res) => {
    res.json({ keys: await listToolData(userOf(req), String(req.params.id)) });
  }),
);

router.get(
  "/tools/:id/storage/:key",
  asyncHandler(async (req, res) => {
    res.json(await getToolData(userOf(req), String(req.params.id), String(req.params.key)));
  }),
);

router.put(
  "/tools/:id/storage/:key",
  asyncHandler(async (req, res) => {
    const body = parseBody(z.object({ value: z.unknown() }), req.body);
    await setToolData(userOf(req), String(req.params.id), String(req.params.key), body.value);
    res.status(204).end();
  }),
);

router.delete(
  "/tools/:id/storage/:key",
  asyncHandler(async (req, res) => {
    await deleteToolData(userOf(req), String(req.params.id), String(req.params.key));
    res.status(204).end();
  }),
);

// Entries the tool's users may read: the user's own, and the others' that reach them.
const sharedListSchema = z.object({
  prefix: z.string().max(200).optional(),
  model: z.string().min(1).max(100).optional(),
  before: z.string().min(1).max(200).optional(),
  preview: z
    .string()
    .regex(/^(image|render):[a-zA-Z0-9_-]{1,100}$/)
    .optional(),
});
router.get(
  "/tools/:id/shared",
  asyncHandler(async (req, res) => {
    const query = parseBody(sharedListSchema, req.query);
    res.json({ entries: await listSharedData(userOf(req), String(req.params.id), query) });
  }),
);

router.put(
  "/tools/:id/shared/:key",
  asyncHandler(async (req, res) => {
    const body = parseBody(sharedSetSchema, req.body);
    await setSharedData(userOf(req), String(req.params.id), String(req.params.key), body);
    res.status(204).end();
  }),
);

router.delete(
  "/tools/:id/shared/:key",
  asyncHandler(async (req, res) => {
    await deleteSharedData(userOf(req), String(req.params.id), String(req.params.key));
    res.status(204).end();
  }),
);

router.post(
  "/tools/:id/replace-entry",
  asyncHandler(async (req, res) => {
    const body = parseBody(replaceEntrySchema, req.body);
    const replaced = await replaceToolEntry(userOf(req), String(req.params.id), body);
    res.status(replaced ? 204 : 409).end();
  }),
);

// Whom the user's shared entries in the tool reach, and the people they may pick.
router.get(
  "/tools/:id/audience",
  asyncHandler(async (req, res) => {
    res.json(await getAudience(userOf(req), String(req.params.id)));
  }),
);

router.put(
  "/tools/:id/audience",
  asyncHandler(async (req, res) => {
    res.json(await setAudience(userOf(req), String(req.params.id), parseBody(audienceSchema, req.body)));
  }),
);

router.get(
  "/tools/:id/people",
  asyncHandler(async (req, res) => {
    const { q } = parseBody(z.object({ q: z.string().max(100).default("") }), req.query);
    res.json({ people: await shareablePeople(userOf(req), String(req.params.id), q) });
  }),
);

// A tool's request to one of the hosts its metadata declares, made by the server.
router.post(
  "/tools/:id/fetch",
  asyncHandler(async (req, res) => {
    res.json(await toolFetch(userOf(req), String(req.params.id), parseBody(toolFetchSchema, req.body)));
  }),
);

export default router;
