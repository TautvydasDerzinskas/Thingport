import { type Request, Router } from "express";
import { prisma } from "../db";
import { requireAdmin, requireAuth } from "../auth";
import { attachmentDisposition, HttpError } from "../utils/fileUtils";
import { asyncHandler } from "../utils/asyncHandler";
import { z } from "zod";
import { parseBody } from "../utils/validate";
import { forgetStorageUsage, getStorageUsage, listLogs, listUsersWithPrintCounts } from "../services/adminService";
import { createLog } from "../services/auditLog";
import { communityWidgetsSource, communityWidgetUsage, widgetsInUse } from "../services/customWidgetsService";
import { getToolsAccess, setToolsAccess, TOOLS_AUDIENCES } from "../services/settingsService";
import {
  adminToolCatalog,
  importToolModels,
  installRepoTool,
  ownToolsInUse,
  provisionEveryoneSoon,
  repoToolScreenshot,
  retryModelFetch,
  setRepoToolEnabled,
  uninstallRepoTool,
} from "../services/toolsService";
import { listStorageFolder, searchStorage, STORAGE_GROUPS, storedFileAt } from "../services/storageBrowserService";
import { actOnStoredFile, STORED_FILE_ACTIONS } from "../services/storageFileActions";
import { sendStored } from "../utils/sendStored";
import {
  CLEANUP_TASKS,
  currentStorageCleanup,
  startStorageCleanup,
  type StorageCleanupRun,
} from "../services/storageCleanup";
import { currentStorageMove } from "../services/storageMoveService";
import {
  fingerprintOf,
  planSupportingCleanup,
  previewSupportingCleanup,
  sizeOf,
  type SupportingFilter,
  type SupportingOverview,
} from "../services/supportingCleanup";
import { KINDS, type Kind } from "../files/kinds";
import { currentFileReuseBackfill } from "../services/fileReuseBackfill";
import { PHOTO_KEEP_OPTIONS, type PhotoKeep } from "../services/settingsService";
import { deleteUser, deleteUserModels, permissionsOver, setUserRole } from "../services/userAdminService";
import { getHealthReport, HEALTH_COMPONENTS, testHealth } from "../services/systemHealthService";
import { INVITATION_TTL_DAYS, inviteUser } from "../services/invitationService";
import { listJobItems } from "../services/importJobService";
import { listSkippedFiles } from "../services/importSkipped";
import {
  bulkRunState,
  type BulkScope,
  clearFinishedJobs,
  deleteQueueJob,
  getQueueJob,
  listQueueJobs,
  pauseAll,
  pauseQueueJob,
  readEveryonesQueue,
  removeQueueItem,
  retryAllFailed,
  startAllPaused,
  startQueueJob,
} from "../services/importQueueService";
import { toAdminImportJobOut, toAdminQueueJobOut, toImportJobItemOut } from "../dto";
import backupsRouter from "./adminBackups";
import migrateRouter from "./adminMigrate";

// Mounted at /api/admin (app.ts), so these guards only see admin routes.
const router = Router();
router.use(requireAuth);
router.use(requireAdmin);

router.use("/migrate", migrateRouter);
router.use("/backups", backupsRouter);

router.get(
  "/users",
  asyncHandler(async (req, res) => {
    const users = await listUsersWithPrintCounts();
    const actor = users.find((u) => u.id === req.userId) ?? { id: req.userId!, isOwner: false };
    res.json(
      users.map((u) => {
        // What the viewing admin may do to this user; the endpoints below enforce the same rules.
        const allowed = permissionsOver(actor, u);
        return {
          id: u.id,
          email: u.email,
          display_name: u.displayName,
          role: u.role,
          is_owner: u.isOwner,
          can_promote: allowed.canPromote,
          can_demote: allowed.canDemote,
          can_delete: allowed.canDelete,
          can_delete_models: allowed.canDeleteModels,
          print_count: u.printCount,
          collection_count: u.collectionCount,
          makerworld_connected: u.makerworldConnected,
          sign_in: { password: u.canSignInWithPassword, providers: u.signInProviders },
          created_at: u.createdAt,
        };
      }),
    );
  }),
);

// System Health: the last results, without testing anything; testing is the admin's call.
router.get(
  "/health",
  asyncHandler(async (_req, res) => {
    res.json(await getHealthReport());
  }),
);

const healthTestSchema = z.object({ component: z.enum(HEALTH_COMPONENTS).optional() });

// One component, or all of them when none is named.
router.post(
  "/health/test",
  asyncHandler(async (req, res) => {
    res.json(await testHealth(parseBody(healthTestSchema, req.body ?? {}).component));
  }),
);

router.get(
  "/storage",
  asyncHandler(async (_req, res) => {
    const usage = await getStorageUsage();
    const { breakdown, freeable } = usage;
    res.json({
      model_bytes: usage.modelBytes,
      // Parts of model_bytes.
      supporting_bytes: usage.supportingBytes,
      prepared_bytes: usage.preparedBytes,
      model_count: usage.modelCount,
      total_bytes: usage.totalBytes,
      picture_bytes: usage.pictureBytes,
      other_generated_bytes: usage.otherGeneratedBytes,
      breakdown: {
        previews: breakdown.previews,
        old: breakdown.old,
        photos: breakdown.photos,
        thumbnails: breakdown.thumbnails,
        description: breakdown.description,
        slicer: breakdown.slicer,
        tag_pictures: breakdown.tagPictures,
        bundles: breakdown.bundles,
        other: breakdown.other,
      },
      freeable,
    });
  }),
);

function storageCleanupOut(run: StorageCleanupRun | null) {
  if (!run) return null;
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt,
    keep_photos: run.keepPhotos,
    supporting: run.supporting && supportingFilterOut(run.supporting),
    tasks: run.tasks,
  };
}

const KIND_NAMES: ReadonlySet<string> = new Set(KINDS.map((row) => row.kind));
// Which supporting files a clean-up takes: a file goes when its kind and its format (its extension, "" for none) are
// both listed, and while imported_only is on, only one an import kept.
const supportingSchema = z.object({
  kinds: z.array(z.string().refine((kind) => KIND_NAMES.has(kind), "Unknown kind")).max(KINDS.length),
  formats: z.array(z.string().max(40)).max(1000),
  imported_only: z.boolean(),
});
const supportingFilterOf = (body: z.infer<typeof supportingSchema>): SupportingFilter => ({
  kinds: body.kinds as Kind[],
  formats: body.formats,
  importedOnly: body.imported_only,
});
const supportingFilterOut = (filter: SupportingFilter) => ({
  kinds: filter.kinds,
  formats: filter.formats,
  imported_only: filter.importedOnly,
});
const supportingOverviewOut = ({ all, kinds, run }: SupportingOverview) => ({
  all,
  kinds,
  run: {
    files: run.files,
    bytes: run.bytes,
    models: run.models,
    people: run.people.map(({ userId, ...each }) => ({ user_id: userId, ...each })),
    kept: run.kept,
    fingerprint: run.fingerprint,
  },
});

// Free up space's supporting files: the kinds and formats there are, and what a filter would delete. A read, sent as a
// POST for its filter's lists.
router.post(
  "/storage/cleanup/supporting",
  asyncHandler(async (req, res) => {
    const filter = supportingFilterOf(parseBody(supportingSchema, req.body));
    res.json(supportingOverviewOut(await previewSupportingCleanup(filter)));
  }),
);

// Free up space: the clean-ups picked in Administration → Storage, run in the background; the page follows them here.
router.get(
  "/storage/cleanup",
  asyncHandler(async (_req, res) => {
    res.json({ cleanup: storageCleanupOut(currentStorageCleanup()) });
  }),
);

const cleanupSchema = z.object({
  tasks: z.array(z.enum(CLEANUP_TASKS)).min(1),
  keep_photos: z
    .number()
    .refine((value): value is PhotoKeep => (PHOTO_KEEP_OPTIONS as readonly number[]).includes(value))
    .nullable()
    .optional(),
  // With the dry run's fingerprint, so the start deletes only what the admin was shown.
  supporting: supportingSchema
    .extend({ fingerprint: z.string().max(128) })
    .nullable()
    .optional(),
});
router.post(
  "/storage/cleanup",
  asyncHandler(async (req, res) => {
    const body = parseBody(cleanupSchema, req.body);
    if (body.tasks.includes("photos") && !body.keep_photos) {
      throw new HttpError(400, "Say how many photos each model keeps", "keep_photos_required");
    }
    const supporting =
      body.tasks.includes("supporting") && body.supporting ? supportingFilterOf(body.supporting) : null;
    if (body.tasks.includes("supporting") && (!supporting?.kinds.length || !supporting.formats.length)) {
      throw new HttpError(400, "Say which kinds and formats of supporting files go", "supporting_required");
    }
    // What it would delete, planned again and held to the dry run the admin confirmed: read before anything else is
    // checked, so nothing starts meanwhile unchecked, and handed to the run, which can only take less.
    const plan = supporting && (await planSupportingCleanup(supporting));
    if (plan && fingerprintOf(plan) !== body.supporting?.fingerprint) {
      throw new HttpError(409, "The supporting files changed since the dry run; check it again", "supporting_changed");
    }
    if (currentStorageCleanup()?.running) {
      throw new HttpError(409, "Space is already being freed", "storage_cleanup_running");
    }
    if (currentStorageMove()?.running) {
      throw new HttpError(409, "Model files are being moved; try again once that's done", "storage_moving");
    }
    if (currentFileReuseBackfill()?.running) {
      throw new HttpError(409, "Identical files are being checked; try again once that's done", "file_reuse_running");
    }
    const keepPhotos = (body.keep_photos as PhotoKeep | null | undefined) ?? null;
    startStorageCleanup(
      req.userId!,
      body.tasks,
      { keepPhotos, supporting: supporting && plan ? { filter: supporting, plan } : null },
      forgetStorageUsage,
    );
    // Written before the answer, so what the admin started is in the log by then; it never throws.
    await createLog({
      userId: req.userId!,
      action: "storage_cleanup_started",
      details: {
        tasks: body.tasks,
        ...(body.tasks.includes("photos") ? { keep_photos: keepPhotos } : {}),
        ...(supporting && plan ? { supporting: { ...supportingFilterOut(supporting), ...sizeOf(plan) } } : {}),
      },
    });
    res.json({ cleanup: storageCleanupOut(currentStorageCleanup()) });
  }),
);

// One folder of the managed model files; no path is the top, with a folder per user.
router.get(
  "/storage/browse",
  asyncHandler(async (req, res) => {
    res.json(await listStorageFolder(typeof req.query.path === "string" ? req.query.path : ""));
  }),
);

const searchSchema = z.object({
  text: z.string().max(200).default(""),
  groups: z.array(z.enum(STORAGE_GROUPS)).max(STORAGE_GROUPS.length).default([]),
  missing: z.boolean().default(false),
  supporting: supportingSchema.nullable().default(null),
});

// Files across all of storage, by name, group, missing or what a clean-up of supporting files would delete.
router.post(
  "/storage/search",
  asyncHandler(async (req, res) => {
    const body = parseBody(searchSchema, req.body ?? {});
    res.json(
      await searchStorage({
        text: body.text,
        groups: body.groups,
        missing: body.missing,
        supporting: body.supporting && supportingFilterOf(body.supporting),
      }),
    );
  }),
);

// One stored file, as a download, by its path in storage.
router.get(
  "/storage/file",
  asyncHandler(async (req, res) => {
    const stored = await storedFileAt(typeof req.query.path === "string" ? req.query.path : "");
    await sendStored(res, {
      ...stored,
      headers: () => {
        res.setHeader("Content-Type", stored.mime || "application/octet-stream");
        res.setHeader("Content-Disposition", attachmentDisposition(stored.name));
        res.setHeader("Cache-Control", "no-store");
      },
    });
  }),
);

const fileActionSchema = z.object({
  print_id: z.string().min(1).max(64),
  file_id: z.string().min(1).max(64),
  action: z.enum(STORED_FILE_ACTIONS),
});

// Deletes, restores or forgets one supporting file of anyone's model; its owner is told what went.
router.post(
  "/storage/file-action",
  asyncHandler(async (req, res) => {
    const body = parseBody(fileActionSchema, req.body);
    res.json(await actOnStoredFile(req.userId!, body.print_id, body.file_id, body.action));
  }),
);

function parseDateParam(raw: unknown): Date | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new HttpError(400, "Invalid date");
  return parsed;
}

router.get(
  "/logs",
  asyncHandler(async (req, res) => {
    const userId = typeof req.query.user_id === "string" && req.query.user_id ? req.query.user_id : undefined;
    const from = parseDateParam(req.query.from);
    const to = parseDateParam(req.query.to);
    const logs = await listLogs({ userId, from, to });
    res.json(
      logs.map((l) => ({
        id: l.id,
        user_id: l.userId,
        user_display_name: l.userDisplayName,
        user_email: l.userEmail,
        action: l.action,
        target_id: l.targetId,
        details: l.details,
        created_at: l.createdAt,
      })),
    );
  }),
);

// Re-inviting an address makes a fresh link and retires the old one. `link` is null when it went by email, and
// otherwise (no SMTP) the link for the admin to send.
const inviteSchema = z.object({ email: z.string().trim().email("Enter a valid email address") });
router.post(
  "/invitations",
  asyncHandler(async (req, res) => {
    const body = parseBody(inviteSchema, req.body);
    const admin = await prisma.user.findUnique({ where: { id: req.userId! } });
    if (!admin) throw new HttpError(401, "Invalid or expired token");
    const { invitation, link } = await inviteUser({
      email: body.email,
      invitedById: admin.id,
      inviterName: admin.displayName,
      origin: req.get("origin") ?? null,
    });
    void createLog({ userId: admin.id, action: "user_invited", details: { email: invitation.email } });
    res.json({
      email: invitation.email,
      expires_at: invitation.expiresAt,
      expires_in_days: INVITATION_TTL_DAYS,
      link,
    });
  }),
);

const roleSchema = z.object({ role: z.enum(["ADMIN", "MEMBER"]) });

router.patch(
  "/users/:id/role",
  asyncHandler(async (req, res) => {
    await setUserRole(req.userId!, req.params.id, parseBody(roleSchema, req.body).role);
    res.json({ ok: true });
  }),
);

// Irreversible: the account, its models and every file of them. The UI handles the confirmation.
router.delete(
  "/users/:id",
  asyncHandler(async (req, res) => {
    res.json(await deleteUser(req.userId!, req.params.id));
  }),
);

// Irreversible: every model of theirs and its files, keeping the account. The UI handles the confirmation.
router.post(
  "/users/:id/delete-all-prints",
  asyncHandler(async (req, res) => {
    res.json({ ok: true, deleted: await deleteUserModels(req.userId!, req.params.id) });
  }),
);

// ---- Import queue: every user's batch imports. Start/retry join the line and run as the job's
// owner, with the owner's saved MakerWorld cookie. ?queue=1 is the import queue's own view and meaning; a page from
// before it, left open, sends none and gets what it always did. ----

router.get(
  "/import-queue",
  asyncHandler(async (req, res) => {
    if (req.query.queue === "1") {
      const queue = await readEveryonesQueue();
      res.json({
        jobs: queue.jobs.map(toAdminQueueJobOut),
        bulk: await bulkRunState(),
        finished_total: queue.finishedTotal,
        finished_by_owner: queue.finishedByOwner,
      });
      return;
    }
    const jobs = await listQueueJobs();
    res.json({ jobs: jobs.map(toAdminImportJobOut), bulk: await bulkRunState() });
  }),
);

router.get(
  "/import-queue/jobs/:id/items",
  asyncHandler(async (req, res) => {
    const job = await getQueueJob(req.params.id);
    res.json((await listJobItems(job.id)).map(toImportJobItemOut));
  }),
);

router.get(
  "/import-queue/jobs/:id/skipped",
  asyncHandler(async (req, res) => {
    const job = await getQueueJob(req.params.id);
    res.json(await listSkippedFiles(job.id));
  }),
);

router.post(
  "/import-queue/jobs/:id/start",
  asyncHandler(async (req, res) => {
    await startQueueJob(await getQueueJob(req.params.id), { manual: true });
    res.status(202).json({ ok: true });
  }),
);

router.post(
  "/import-queue/jobs/:id/retry",
  asyncHandler(async (req, res) => {
    await startQueueJob(await getQueueJob(req.params.id), { retryFailed: true, manual: true });
    res.status(202).json({ ok: true });
  }),
);

router.post(
  "/import-queue/jobs/:id/pause",
  asyncHandler(async (req, res) => {
    await pauseQueueJob(await getQueueJob(req.params.id));
    res.json({ ok: true });
  }),
);

router.delete(
  "/import-queue/jobs/:id",
  asyncHandler(async (req, res) => {
    await deleteQueueJob(req.params.id);
    res.json({ ok: true });
  }),
);

router.delete(
  "/import-queue/items/:id",
  asyncHandler(async (req, res) => {
    res.json(await removeQueueItem(req.params.id));
  }),
);

/** Which jobs a bulk action covers: everyone's, or one person's with `?user_id=`. */
function bulkScope(req: Request): BulkScope {
  const ownerId = typeof req.query.user_id === "string" && req.query.user_id ? req.query.user_id : undefined;
  return { ownerId, line: req.query.queue === "1" };
}

router.post(
  "/import-queue/start-all",
  asyncHandler(async (req, res) => {
    res.status(202).json({ queued: await startAllPaused(bulkScope(req)), bulk: await bulkRunState() });
  }),
);

router.post(
  "/import-queue/retry-failed",
  asyncHandler(async (req, res) => {
    res.status(202).json({ queued: await retryAllFailed(bulkScope(req)), bulk: await bulkRunState() });
  }),
);

router.post(
  "/import-queue/pause-all",
  asyncHandler(async (req, res) => {
    res.json({ paused: await pauseAll(bulkScope(req)), bulk: await bulkRunState() });
  }),
);

router.post(
  "/import-queue/clear-finished",
  asyncHandler(async (req, res) => {
    res.json({ deleted: await clearFinishedJobs(bulkScope(req)) });
  }),
);

// The custom widgets users have, and the community repository's with how many installed each.
router.get(
  "/widgets",
  asyncHandler(async (_req, res) => {
    res.json({ widgets: await widgetsInUse() });
  }),
);

router.get(
  "/widgets/community",
  asyncHandler(async (_req, res) => {
    res.json({ widgets: await communityWidgetUsage(), source: communityWidgetsSource() });
  }),
);

// Tools: the repository's, with what's installed of each, and who may use them.
router.get(
  "/tools",
  asyncHandler(async (_req, res) => {
    res.json(await adminToolCatalog());
  }),
);

router.get(
  "/tools/own",
  asyncHandler(async (_req, res) => {
    res.json({ tools: await ownToolsInUse() });
  }),
);

router.get(
  "/tools/access",
  asyncHandler(async (_req, res) => {
    res.json(await getToolsAccess());
  }),
);

const toolsAccessSchema = z.object({
  audience: z.enum(TOOLS_AUDIENCES).optional(),
  userIds: z.array(z.string()).max(10_000).optional(),
  userTools: z.boolean().optional(),
});
router.post(
  "/tools/access",
  asyncHandler(async (req, res) => {
    const patch = parseBody(toolsAccessSchema, req.body);
    if (patch.userIds) {
      const known = await prisma.user.findMany({ where: { id: { in: patch.userIds } }, select: { id: true } });
      patch.userIds = known.map((user) => user.id);
    }
    res.json(await setToolsAccess(patch));
    void createLog({ userId: req.userId!, action: "tools_access_changed", details: patch });
    // The tools' models go to whoever may now use them, and from whoever no longer may.
    provisionEveryoneSoon();
  }),
);

// A repository tool's screenshot, by its place in its metadata: for an <img>, so the token may come as ?token=.
router.get(
  "/tools/:slug/screenshots/:index",
  asyncHandler(async (req, res) => {
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0) throw new HttpError(400, "Not a screenshot");
    const image = await repoToolScreenshot(String(req.params.slug), index);
    res.set("Content-Type", image.type);
    res.set("Cache-Control", "private, max-age=3600");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(image.body);
  }),
);

// Installs a tool from the repository, or takes its update; the models it brings are fetched in the background,
// unless the admin asked for the tool without them.
const installSchema = z.object({ models: z.boolean().optional() });
router.post(
  "/tools/:slug/install",
  asyncHandler(async (req, res) => {
    const { models } = parseBody(installSchema, req.body ?? {});
    res.json(await installRepoTool(String(req.params.slug), req.userId!, { withModels: models ?? true }));
  }),
);

// The models of a tool installed without them.
router.post(
  "/tools/:slug/import-models",
  asyncHandler(async (req, res) => {
    res.json(await importToolModels(String(req.params.slug), req.userId!));
  }),
);

// Tries the models that didn't come again, e.g. once the provider's daily downloads are back.
router.post(
  "/tools/:slug/fetch-models",
  asyncHandler(async (req, res) => {
    await retryModelFetch(String(req.params.slug), req.userId!);
    res.status(202).json({ ok: true });
  }),
);

const availabilitySchema = z.object({ enabled: z.boolean() });
router.patch(
  "/tools/:slug/availability",
  asyncHandler(async (req, res) => {
    const { enabled } = parseBody(availabilitySchema, req.body);
    await setRepoToolEnabled(String(req.params.slug), enabled, req.userId!);
    res.status(204).end();
  }),
);

router.delete(
  "/tools/:slug",
  asyncHandler(async (req, res) => {
    await uninstallRepoTool(String(req.params.slug), req.userId!);
    res.status(204).end();
  }),
);

export default router;
