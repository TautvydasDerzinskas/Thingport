import type { AiConnection, AiProviderKind, ReasoningEffort } from "@prisma/client";
import { currentStorageMove, startStorageMove, type StorageMoveRun } from "../services/storageMoveService";
import { currentStorageCleanup } from "../services/storageCleanup";
import { syncAllLicenseFiles } from "../services/licenseFile";
import {
  currentFileReuseBackfill,
  startFileReuseBackfill,
  type FileReuseBackfillRun,
} from "../services/fileReuseBackfill";
import { assertSavableStorageTemplate, storageTemplateProblems } from "../services/storageTemplateRules";
import { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth } from "../auth";
import { englishLanguageName } from "../utils/languageName";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";
import { asyncHandler } from "../utils/asyncHandler";
import {
  getAllowRegistrations,
  setCaptchaSettings,
  getAuthTokenTtl,
  getRememberSessionTtl,
  getPreviewMode,
  getSimplifyPreviews,
  getQualityChecks,
  getQualityChecksOff,
  getSmtpSettings,
  getFlaresolverrUrl,
  normalizeFlaresolverrUrl,
  isAllowedFlaresolverrUrl,
  flaresolverrUrlPolicyError,
  getPublicUrl,
  normalizeAiBaseUrl,
  normalizePublicUrl,
  setPublicUrl,
  setFlaresolverrUrl,
  setAllowRegistrations,
  setAuthTokenTtl,
  setRememberSessionTtl,
  setPreviewMode,
  setSimplifyPreviews,
  setQualityChecks,
  setQualityChecksOff,
  setSmtpSettings,
  type SmtpSettings,
  getAiCategorizationPrefs,
  setAiCategorizationPrefs,
  getAiDescriptionPrefs,
  setAiDescriptionPrefs,
  type AiCategorizationPrefs,
  type AiDescriptionPrefs,
  getStudioAssistantPrefs,
  setStudioAssistantPrefs,
  type StudioAssistantPrefs,
  getWidgetSources,
  getMcpAccess,
  setWidgetSources,
  setMcpAccess,
  MCP_ACCESS_LEVELS,
  getFileReuse,
  getLicenseFiles,
  setLicenseFiles,
  getPhotosPerModel,
  getSiteFilesLimit,
  setSiteFilesLimit,
  type SiteFilesLimit,
  setPhotosPerModel,
  PHOTO_KEEP_OPTIONS,
  type PhotoKeep,
  setFileReuse,
  FILE_REUSE_MODES,
} from "../services/settingsService";
import { getDatabaseInfo, testAndSwitchDatabase } from "../services/databaseSettingsService";
import {
  DEFAULT_STORAGE_TEMPLATE,
  STORAGE_TEMPLATE_TOKENS,
  getStorageTemplate,
  storageOutOfPlace,
  samplePlateStoragePaths,
  setStorageTemplate,
  validateStorageTemplate,
} from "../services/printService";
import {
  BRIDGEABLE_SLICER_IDS,
  NotYourPrinterError,
  SLICER_IDS,
  getUserSlicerSettings,
  setUserSlicerSettings,
} from "../services/slicerPreferenceService";
import { sendTargetSummaries } from "../services/sendTargetService";
import { CATEGORIES_VIEWS, getCategoriesView, setCategoriesView } from "../services/categoriesViewService";
import { getToolsView, setToolsView, toolsViewSchema } from "../services/toolsViewService";
import {
  DASHBOARD_LAYOUTS,
  DASHBOARD_WIDGETS,
  dashboardConfigSchema,
  getDashboardConfig,
  getDashboardLayout,
  getDashboardWidgets,
  setDashboardConfig,
  setDashboardLayout,
  setDashboardWidgets,
} from "../services/dashboardWidgetsService";
import {
  CONSUME_MODES,
  NOT_IMPORTED_DIR,
  consumeAvailable,
  getConsumeMode,
  getConsumeUserId,
  setConsumeSettings,
} from "../services/consumeService";
import { CONSUME_DIR } from "../config";
import {
  ACCENT_COLORS,
  RENDER_COLORS,
  THEME_SELECTIONS,
  getUserThemePreferences,
  setUserThemePreferences,
} from "../services/themePreferenceService";
import { getUserAuthorPreviewEnabled, setUserAuthorPreviewEnabled } from "../services/authorPreviewPreferenceService";
import { getHoverSlideshowEnabled, setHoverSlideshowEnabled } from "../services/hoverSlideshowService";
import { checkForUpdates } from "../services/versionService";
import { getSetupNotice } from "../services/systemNotificationService";
import { getWeatherLocation, setWeatherLocation, weatherLocationSchema } from "../services/weatherLocationService";
import { dropPreviewsAffectedBySimplification } from "../services/modelPreviewCache";
import { aiCategorizationRunActive, listAiProviderModels, testAiProvider } from "../services/aiCategorizationService";
import { aiDescriptionRunActive } from "../services/aiDescriptionService";
import {
  createAiConnection,
  DEFAULT_AI_PROVIDER,
  deleteAiConnection,
  getAiConnection,
  listAiConnections,
  setDefaultAiConnection,
  updateAiConnection,
} from "../services/aiConnectionService";
import {
  getDisabledProviders,
  PROVIDERS,
  setProviderEnabled,
  setProvidersEnabled,
} from "../services/providerSettingsService";
import { type AuthSlot, MANIFESTS, type ProviderId } from "../providers/index.generated";
import { PROVIDERS as PROVIDER_BACKENDS } from "../providers/registry";
import { CARD_PREVIEWS, getCardPreview, setCardPreview } from "../services/cardPreviewService";
import { getPrintProfilesView, PRINT_PROFILES_VIEWS, setPrintProfilesView } from "../services/printProfilesViewService";
import { createLog } from "../services/auditLog";
import { testFlaresolverr } from "../services/flaresolverr";
import { QUALITY_CHECK_KEYS, type QualityCheckKey } from "../services/meshQuality";

const router = Router();
router.use(requireAuth);

// Which providers are on: everyone's menus hide what an admin turned off. Thingport Grab still reads this one.
router.get(
  "/settings/providers",
  asyncHandler(async (_req, res) => {
    const disabled = await getDisabledProviders();
    res.json({ providers: PROVIDERS.map((id) => ({ id, enabled: !disabled.has(id) })) });
  }),
);

// Several at once, as the admin page's bulk actions send them.
router.patch(
  "/settings/providers",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { providers, enabled } = parseBody(
      z.object({ providers: z.array(z.enum(PROVIDERS)).min(1).max(PROVIDERS.length), enabled: z.boolean() }),
      req.body,
    );
    const changed = [...new Set(providers)];
    const disabled = await setProvidersEnabled(changed, enabled);
    for (const provider of changed)
      void createLog({ userId: req.userId!, action: "provider_toggled", details: { provider, enabled } });
    res.json({ providers: PROVIDERS.map((id) => ({ id, enabled: !disabled.has(id) })) });
  }),
);

router.patch(
  "/settings/providers/:provider",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const provider = z.enum(PROVIDERS).safeParse(req.params.provider);
    if (!provider.success) throw new HttpError(404, "No such provider");
    const { enabled } = parseBody(z.object({ enabled: z.boolean() }), req.body);
    const disabled = await setProviderEnabled(provider.data, enabled);
    void createLog({ userId: req.userId!, action: "provider_toggled", details: { provider: provider.data, enabled } });
    res.json({ providers: PROVIDERS.map((id) => ({ id, enabled: !disabled.has(id) })) });
  }),
);

type Slot = AuthSlot["slot"];

async function slotStatus(provider: ProviderId, slot: Slot, userId: string) {
  const {
    status,
    account = null,
    wanted,
    pending,
    timedOut,
  } = await PROVIDER_BACKENDS[provider].connection[slot]!.status(userId);
  return {
    status,
    account,
    ...(wanted === undefined ? {} : { wanted }),
    ...(pending === undefined ? {} : { pending }),
    ...(timedOut === undefined ? {} : { timedOut }),
  };
}

/** Each credential's state, by slot. An instance's is shown to every user, never the credential itself. */
async function slotsOf(provider: ProviderId, userId: string) {
  const slots = MANIFESTS[provider].auth as readonly AuthSlot[];
  return Object.fromEntries(
    await Promise.all(slots.map(async ({ slot }) => [slot, await slotStatus(provider, slot, userId)] as const)),
  );
}

// Every provider, whether it's on, and this user's connections to it.
router.get(
  "/providers",
  asyncHandler(async (req, res) => {
    const disabled = await getDisabledProviders();
    const providers = await Promise.all(
      PROVIDERS.map(async (id) => ({ id, enabled: !disabled.has(id), slots: await slotsOf(id, req.userId!) })),
    );
    res.json({ providers });
  }),
);

function connectionSlot(req: Request): { provider: ProviderId; auth: AuthSlot } {
  const provider = z.enum(PROVIDERS).safeParse(req.params.provider);
  if (!provider.success) throw new HttpError(404, "No such provider");
  const slot = req.params.slot ?? "default";
  const auth = (MANIFESTS[provider.data].auth as readonly AuthSlot[]).find((a) => a.slot === slot);
  if (!auth) throw new HttpError(404, "No such connection");
  return { provider: provider.data, auth };
}

/** An instance's credential is for an admin to set. */
function requireAdminFor(scope: () => AuthSlot["scope"]) {
  return (req: Request, res: Response, next: NextFunction) =>
    scope() === "instance" ? requireAdmin(req, res, next) : next();
}

/** Thingport Grab's sign-out: every field of the sign-in empty, and `signed_out_of`, the one Grab last sent. */
function grabSignOut(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { signed_out_of: lastSent, ...fields } = body as Record<string, unknown>;
  const valid = typeof lastSent === "string" && lastSent.length > 0 && lastSent.length <= 20_000;
  return valid && Object.values(fields).every((value) => value == null) ? lastSent : null;
}

async function saveConnection(req: Request, res: Response, provider: ProviderId, slot: Slot) {
  const connection = PROVIDER_BACKENDS[provider].connection[slot]!;
  const lastSent = connection.signOut ? grabSignOut(req.body) : null;
  if (lastSent && connection.signOut) {
    res.json(await connection.signOut(req.userId!, lastSent));
    return;
  }
  res.json(await connection.save(req.userId!, req.body));
}

router.get(
  "/providers/:provider/connection/:slot?",
  asyncHandler(async (req, res) => {
    const { provider, auth } = connectionSlot(req);
    res.json(await slotStatus(provider, auth.slot, req.userId!));
  }),
);

router.patch(
  "/providers/:provider/connection/:slot?",
  (req, res, next) => requireAdminFor(() => connectionSlot(req).auth.scope)(req, res, next),
  asyncHandler(async (req, res) => {
    const { provider, auth } = connectionSlot(req);
    await saveConnection(req, res, provider, auth.slot);
  }),
);

// The endpoints connections had before, for clients that still call them, answering as they did.
for (const provider of PROVIDERS) {
  for (const auth of MANIFESTS[provider].auth as readonly AuthSlot[]) {
    if (!auth.legacyEndpoint) continue;
    const path = `/settings/${auth.legacyEndpoint.path}`;
    const connection = PROVIDER_BACKENDS[provider].connection[auth.slot]!;
    if (!auth.legacyEndpoint.noGet) {
      router.get(
        path,
        asyncHandler(async (req, res) => {
          if (connection.legacyStatus) {
            res.json(await connection.legacyStatus(req.userId!));
            return;
          }
          const { status } = await connection.status(req.userId!);
          const configured = status !== "disconnected";
          res.json(auth.scope === "instance" ? { configured } : { configured, expired: status === "expired" });
        }),
      );
    }
    router[auth.legacyEndpoint.method === "POST" ? "post" : "patch"](
      path,
      requireAdminFor(() => auth.scope),
      asyncHandler((req, res) => saveConnection(req, res, provider, auth.slot)),
    );
  }
}

function storageMoveOut(run: StorageMoveRun | null) {
  if (!run) return null;
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt,
    total: run.total,
    done: run.done,
    moved: run.moved,
    skipped: run.skipped,
  };
}

async function storageSettingsOut(template: string) {
  const move = currentStorageMove();
  return {
    template,
    default_template: DEFAULT_STORAGE_TEMPLATE,
    allowed_tokens: [...STORAGE_TEMPLATE_TOKENS],
    plate_paths: samplePlateStoragePaths(template),
    // A template saved before the rules: it still works, but the page asks for a new one.
    problems: storageTemplateProblems(template).problems,
    // Files left in an older structure, for the page to offer moving; not counted while a move is going.
    out_of_place: move?.running ? null : await storageOutOfPlace(template),
    move: storageMoveOut(move),
  };
}

// The latest published builds, for the page to compare with this one's commit (versionService.ts). A two-container
// frontend compares its own baked-in commit with latest_frontend_sha. setup_notice is what to say about moving to one
// container.
router.get(
  "/settings/version-check",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const [check, setup_notice] = await Promise.all([checkForUpdates(), getSetupNotice()]);
    res.json({ ...check, setup_notice });
  }),
);

router.get(
  "/settings/storage",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const template = validateStorageTemplate(await getStorageTemplate());
    res.json(await storageSettingsOut(template));
  }),
);

// What a template being edited would produce, and what's wrong with it, for the page to show as it's typed.
router.post(
  "/settings/storage/preview",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(z.object({ template: z.string().max(500) }), req.body);
    const { template, problems } = storageTemplateProblems(body.template);
    let platePaths: string[] = [];
    try {
      platePaths = samplePlateStoragePaths(template);
    } catch {
      // Too broken to render; the problems say why.
    }
    res.json({ template, problems, plate_paths: platePaths });
  }),
);

// What saving a template would move, for the page to confirm first.
router.post(
  "/settings/storage/impact",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(z.object({ template: z.string().max(500) }), req.body);
    res.json(await storageOutOfPlace(assertSavableStorageTemplate(body.template)));
  }),
);

router.get(
  "/settings/storage/move",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ move: storageMoveOut(currentStorageMove()) });
  }),
);

// Saving moves every user's files to the structure, in the background, so none are left in an older one. Saving
// the same one again moves the files that aren't where it puts them.
router.post(
  "/settings/storage",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(z.object({ template: z.string().max(500) }), req.body);
    const template = assertSavableStorageTemplate(body.template);
    if (currentStorageMove()?.running) {
      throw new HttpError(409, "Model files are still being moved; save again once that's done", "storage_moving");
    }
    if (currentFileReuseBackfill()?.running) {
      throw new HttpError(409, "Identical files are being checked; save again once that's done", "file_reuse_running");
    }
    if (currentStorageCleanup()?.running) {
      throw new HttpError(409, "Space is being freed; save again once that's done", "storage_cleanup_running");
    }
    await setStorageTemplate(template);
    startStorageMove(req.userId!, template);
    res.json(await storageSettingsOut(template));
  }),
);

function fileReuseBackfillOut(run: FileReuseBackfillRun | null) {
  if (!run) return null;
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt,
    phase: run.phase,
    total: run.total,
    done: run.done,
    hashed: run.hashed,
    cloned: run.cloned,
    reclaimed_bytes: run.reclaimedBytes,
    skipped: run.skipped,
    unsupported: run.unsupported,
    stopped: run.stopped,
    failed: run.failed,
    restart_queued: run.restartQueued,
  };
}

router.get(
  "/settings/file-reuse",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ mode: await getFileReuse(), backfill: fileReuseBackfillOut(currentFileReuseBackfill()) });
  }),
);

const fileReuseSchema = z.object({ mode: z.enum(FILE_REUSE_MODES as [string, ...string[]]) });
router.post(
  "/settings/file-reuse",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { mode } = parseBody(fileReuseSchema, req.body) as { mode: (typeof FILE_REUSE_MODES)[number] };
    const previous = await getFileReuse();
    if (previous !== "reflink" && mode === "reflink" && currentStorageCleanup()?.running) {
      throw new HttpError(409, "Space is being freed; turn this on once that's done", "storage_cleanup_running");
    }
    await setFileReuse(mode);
    // Turned on: files stored while it was off, or before it covered them, are brought in line too.
    const started = previous !== "reflink" && mode === "reflink" ? startFileReuseBackfill(req.userId!) : null;
    res.json({ mode, backfill: fileReuseBackfillOut(currentFileReuseBackfill()) });
    void createLog({ userId: req.userId!, action: "file_reuse_changed", details: { mode } });
    if (started)
      void createLog({ userId: req.userId!, action: "file_reuse_backfill_started", details: { by: "switch" } });
  }),
);

// How many photos an import or a re-sync keeps from a model's page; null keeps them all.
router.get(
  "/settings/photos-per-model",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ keep: await getPhotosPerModel() });
  }),
);

const photosPerModelSchema = z.object({
  keep: z
    .number()
    .refine((value): value is PhotoKeep => (PHOTO_KEEP_OPTIONS as readonly number[]).includes(value))
    .nullable(),
});
router.post(
  "/settings/photos-per-model",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { keep } = parseBody(photosPerModelSchema, req.body) as { keep: PhotoKeep | null };
    await setPhotosPerModel(keep);
    res.json({ keep });
    void createLog({ userId: req.userId!, action: "photos_per_model_changed", details: { keep } });
  }),
);

// How much of a site's other files an import keeps per model.
router.get(
  "/settings/import-supporting-files",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ limit: await getSiteFilesLimit() });
  }),
);

const siteFilesLimitSchema = z.object({
  limit: z.union([z.literal("off"), z.literal(25), z.literal(100), z.literal(500), z.literal("any")]),
});
router.post(
  "/settings/import-supporting-files",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { limit } = parseBody(siteFilesLimitSchema, req.body) as { limit: SiteFilesLimit };
    await setSiteFilesLimit(limit);
    res.json({ limit });
    void createLog({ userId: req.userId!, action: "import_supporting_files_changed", details: { limit } });
  }),
);

// Whether a LICENSE.txt is written beside each licensed model's files. Changing it writes or removes them all, in the
// background: local files only, nothing is asked of any site.
router.get(
  "/settings/license-files",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ enabled: await getLicenseFiles() });
  }),
);

const licenseFilesSchema = z.object({ enabled: z.boolean() });
router.post(
  "/settings/license-files",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { enabled } = parseBody(licenseFilesSchema, req.body);
    const previous = await getLicenseFiles();
    await setLicenseFiles(enabled);
    // Even when it's unchanged: saving it again finishes a sweep a restart cut short.
    void syncAllLicenseFiles();
    if (previous !== enabled) {
      void createLog({ userId: req.userId!, action: "license_files_changed", details: { enabled } });
    }
    res.json({ enabled });
  }),
);

// Goes over the stored files again, as turning the switch on does: for files stored while it was off, or one that
// couldn't be checked before.
router.post(
  "/settings/file-reuse/backfill",
  requireAdmin,
  asyncHandler(async (req, res) => {
    if ((await getFileReuse()) !== "reflink") {
      throw new HttpError(409, "Turn on sharing identical files first", "file_reuse_off");
    }
    if (currentStorageMove()?.running) {
      throw new HttpError(409, "Model files are being moved; check again once that's done", "storage_moving");
    }
    if (currentStorageCleanup()?.running) {
      throw new HttpError(409, "Space is being freed; check again once that's done", "storage_cleanup_running");
    }
    const started = startFileReuseBackfill(req.userId!);
    if (started)
      void createLog({ userId: req.userId!, action: "file_reuse_backfill_started", details: { by: "admin" } });
    res.json({ backfill: fileReuseBackfillOut(currentFileReuseBackfill()) });
  }),
);

router.get(
  "/settings/registrations",
  asyncHandler(async (_req, res) => {
    res.json({ allow_registrations: await getAllowRegistrations(true) });
  }),
);

// Reading these is public (routes/captcha.ts): sign-in and register forms need them.
const captchaSettingsSchema = z
  .object({
    login: z.boolean(),
    register: z.boolean(),
    import: z.boolean(),
    change_password: z.boolean(),
    change_email: z.boolean(),
  })
  .partial();
router.patch(
  "/settings/captcha",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await setCaptchaSettings(parseBody(captchaSettingsSchema, req.body)));
  }),
);

// Closed registrations still admit invitees and the very first account.
const registrationsSchema = z.object({ allow_registrations: z.boolean() });
router.post(
  "/settings/registrations",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(registrationsSchema, req.body);
    await setAllowRegistrations(body.allow_registrations);
    res.json({ allow_registrations: body.allow_registrations });
  }),
);

router.get(
  "/settings/auth",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await authSettingsOut());
  }),
);

// Bounds catch typos. Only affects tokens issued after saving.
const MIN_AUTH_TOKEN_TTL_SECONDS = 5 * 60;
const MAX_AUTH_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;
// 0 turns remembering browsers off.
const authSettingsSchema = z.object({
  token_ttl_seconds: z.number().int().min(MIN_AUTH_TOKEN_TTL_SECONDS).max(MAX_AUTH_TOKEN_TTL_SECONDS).optional(),
  remember_session_ttl_seconds: z.number().int().min(0).max(MAX_AUTH_TOKEN_TTL_SECONDS).optional(),
});

async function authSettingsOut() {
  return {
    token_ttl_seconds: await getAuthTokenTtl(),
    remember_session_ttl_seconds: await getRememberSessionTtl(),
  };
}

router.patch(
  "/settings/auth",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(authSettingsSchema, req.body);
    if (body.token_ttl_seconds !== undefined) await setAuthTokenTtl(body.token_ttl_seconds);
    if (body.remember_session_ttl_seconds !== undefined) {
      await setRememberSessionTtl(body.remember_session_ttl_seconds);
    }
    res.json(await authSettingsOut());
  }),
);

// What API tokens may do at /api/mcp. The profile reads it with the token (GET /profile/api-token).
// Whether users may make their own widgets, and install the community's: their scripts run in the users' own
// dashboards with their access.
router.get(
  "/settings/custom-widgets",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await getWidgetSources());
  }),
);

router.post(
  "/settings/custom-widgets",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const patch = parseBody(z.object({ own: z.boolean().optional(), community: z.boolean().optional() }), req.body);
    res.json(await setWidgetSources(patch));
    void createLog({ userId: req.userId!, action: "custom_widgets_changed", details: patch });
  }),
);

router.get(
  "/settings/mcp",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ access: await getMcpAccess() });
  }),
);

const mcpAccessSchema = z.object({ access: z.enum(MCP_ACCESS_LEVELS as [string, ...string[]]) });
router.post(
  "/settings/mcp",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { access } = parseBody(mcpAccessSchema, req.body) as { access: (typeof MCP_ACCESS_LEVELS)[number] };
    await setMcpAccess(access);
    res.json({ access });
    void createLog({ userId: req.userId!, action: "mcp_access_changed", details: { access } });
  }),
);

router.get(
  "/settings/previews",
  asyncHandler(async (_req, res) => {
    res.json({ mode: await getPreviewMode() });
  }),
);

const previewsSchema = z.object({ mode: z.enum(["automatic", "on-demand", "disabled"]) });
router.post(
  "/settings/previews",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(previewsSchema, req.body);
    await setPreviewMode(body.mode);
    res.json({ mode: body.mode });
  }),
);

// A change drops the cached previews it would alter, in the background.
router.get(
  "/settings/rendering",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ simplify_previews: await getSimplifyPreviews() });
  }),
);

const renderingSchema = z.object({ simplify_previews: z.boolean() });
router.patch(
  "/settings/rendering",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(renderingSchema, req.body);
    const previous = await getSimplifyPreviews();
    await setSimplifyPreviews(body.simplify_previews);
    if (previous !== body.simplify_previews) {
      void dropPreviewsAffectedBySimplification(body.simplify_previews).catch((err) =>
        console.error("Couldn't refresh previews after a simplification change", err),
      );
    }
    res.json({ simplify_previews: body.simplify_previews });
  }),
);

router.get(
  "/settings/quality-checks",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ enabled: await getQualityChecks(), checks_off: await getQualityChecksOff() });
  }),
);

// Switching a check off hides what it found in results already saved; nothing is checked again.
const qualityChecksSchema = z.object({
  enabled: z.boolean().optional(),
  checks_off: z.array(z.enum(QUALITY_CHECK_KEYS as [QualityCheckKey, ...QualityCheckKey[]])).optional(),
});
router.patch(
  "/settings/quality-checks",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(qualityChecksSchema, req.body);
    if (body.enabled !== undefined) await setQualityChecks(body.enabled);
    if (body.checks_off) await setQualityChecksOff(body.checks_off);
    res.json({ enabled: await getQualityChecks(), checks_off: await getQualityChecksOff() });
  }),
);

function smtpSettingsOut(smtp: SmtpSettings) {
  return {
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    user: smtp.user,
    from: smtp.from,
    configured: Boolean(smtp.host),
  };
}

router.get(
  "/settings/smtp",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(smtpSettingsOut(await getSmtpSettings()));
  }),
);

const smtpSettingsSchema = z.object({
  host: z.string().nullable().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  user: z.string().nullable().optional(),
  // Omitted means keep the current password.
  pass: z.string().nullable().optional(),
  from: z.string().optional(),
});
router.patch(
  "/settings/smtp",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(smtpSettingsSchema, req.body);
    const patch: Partial<SmtpSettings> = {};
    if (body.host !== undefined) patch.host = body.host?.trim() || null;
    if (body.port !== undefined) patch.port = body.port;
    if (body.secure !== undefined) patch.secure = body.secure;
    if (body.user !== undefined) patch.user = body.user?.trim() || null;
    if (body.pass !== undefined) patch.pass = body.pass?.trim() || null;
    if (body.from?.trim()) patch.from = body.from.trim();
    const next = await setSmtpSettings(patch);
    res.json(smtpSettingsOut(next));
  }),
);

// Where people open Thingport: links in emails, and where single sign-on providers send people back to.
router.get(
  "/settings/public-url",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ public_url: (await getPublicUrl()) || null });
  }),
);

router.patch(
  "/settings/public-url",
  requireAdmin,
  asyncHandler(async (req, res) => {
    // Can't be cleared from here: emails and single sign-on would break.
    const body = parseBody(z.object({ public_url: z.string().max(500) }).strict(), req.body);
    if (!normalizePublicUrl(body.public_url)) {
      throw new HttpError(400, "Enter the full address, like https://thingport.example.com", "invalid_public_url");
    }
    res.json({ public_url: (await setPublicUrl(body.public_url)) || null });
  }),
);

router.get(
  "/settings/flaresolverr",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json({ url: await getFlaresolverrUrl() });
  }),
);

const flaresolverrUrlSchema = z
  .string()
  .trim()
  .url("Enter a full URL, like http://flaresolverr:8191")
  .refine(isAllowedFlaresolverrUrl, () => ({ message: flaresolverrUrlPolicyError() }));

// A changed URL is only saved once FlareSolverr answers; clearing it or saving it unchanged needs no test.
const flaresolverrSettingsSchema = z.object({ url: flaresolverrUrlSchema.nullable().or(z.literal("")) }).strict();
router.patch(
  "/settings/flaresolverr",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(flaresolverrSettingsSchema, req.body);
    if (body.url && normalizeFlaresolverrUrl(body.url) !== (await getFlaresolverrUrl())) {
      const result = await testFlaresolverr(body.url);
      if (!result.ok)
        throw new HttpError(
          422,
          `Could not connect to FlareSolverr: ${result.error}`,
          "flaresolverr_connection_failed",
        );
    }
    res.json({ url: await setFlaresolverrUrl(body.url || null) });
  }),
);

const flaresolverrTestSchema = z.object({ url: flaresolverrUrlSchema }).strict();
router.post(
  "/settings/flaresolverr/test",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(flaresolverrTestSchema, req.body);
    const result = await testFlaresolverr(body.url);
    res.json(result.ok ? { ok: true, latency_ms: result.latencyMs, version: result.version } : result);
  }),
);

router.get(
  "/settings/database",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(getDatabaseInfo());
  }),
);

// Tests the credentials before hot-swapping the live connection, and refuses while imports run. Not
// persisted across restarts (see databaseSettingsService.ts); host/port can't change.
const databaseSettingsSchema = z.object({
  database: z.string().trim().min(1, "Database name is required"),
  user: z.string().trim().min(1, "User is required"),
  password: z.string().min(1, "Password is required"),
});
router.post(
  "/settings/database",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(databaseSettingsSchema, req.body);
    let info;
    try {
      info = await testAndSwitchDatabase(req.userId!, body);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(422, err instanceof Error ? err.message : "Failed to connect to that database.");
    }
    res.json(info);
  }),
);

router.get(
  "/settings/slicer",
  asyncHandler(async (req, res) => {
    res.json(await withSendTargets(req.userId!, getUserSlicerSettings(req.userId!)));
  }),
);

/** The slicer settings with the user's Send to destinations beside them: what a model's page offers, in the one
 *  request it already makes. Someone with none gets the settings exactly as before. */
async function withSendTargets<T extends object>(userId: string, settings: Promise<T>) {
  const [value, targets] = await Promise.all([settings, sendTargetSummaries(userId)]);
  return targets.length ? { ...value, send_targets: targets } : value;
}

// `slicer` alone, as older frontends send it, also adds it to `slicers`.
const slicerSettingsSchema = z.object({
  slicer: z.enum(SLICER_IDS).nullable().optional(),
  slicers: z.array(z.enum(SLICER_IDS)).max(SLICER_IDS.length).optional(),
  enable: z.enum(SLICER_IDS).optional(),
  disable: z.enum(SLICER_IDS).optional(),
  // The others always go through the Bridge, so there's nothing to choose for them.
  bridge: z.enum(BRIDGEABLE_SLICER_IDS).optional(),
  unbridge: z.enum(BRIDGEABLE_SLICER_IDS).optional(),
  adapt: z.enum(SLICER_IDS).optional(),
  unadapt: z.enum(SLICER_IDS).optional(),
  // Null: ask which printer when a model is opened adapted in it.
  printer: z
    .object({ slicer: z.enum(SLICER_IDS), printer: z.string().trim().min(1).max(200).nullable() })
    .strict()
    .optional(),
});
router.patch(
  "/settings/slicer",
  asyncHandler(async (req, res) => {
    const body = parseBody(slicerSettingsSchema, req.body);
    try {
      res.json(await withSendTargets(req.userId!, setUserSlicerSettings(req.userId!, body)));
    } catch (err) {
      if (err instanceof NotYourPrinterError) throw new HttpError(422, "That printer isn't one of yours.");
      throw err;
    }
  }),
);

// Null means never set; the frontend applies its default.
router.get(
  "/settings/theme",
  asyncHandler(async (req, res) => {
    res.json(await getUserThemePreferences(req.userId!));
  }),
);

const themeSettingsSchema = z.object({
  theme: z.enum(THEME_SELECTIONS).nullable().optional(),
  accent: z.enum(ACCENT_COLORS).nullable().optional(),
  renderColor: z.enum(RENDER_COLORS).nullable().optional(),
});
router.patch(
  "/settings/theme",
  asyncHandler(async (req, res) => {
    const body = parseBody(themeSettingsSchema, req.body);
    res.json(await setUserThemePreferences(req.userId!, body));
  }),
);

async function consumeSettingsOut() {
  return {
    available: consumeAvailable(),
    path: CONSUME_DIR,
    not_imported_dir: NOT_IMPORTED_DIR,
    mode: await getConsumeMode(),
    user_id: await getConsumeUserId(),
  };
}

router.get(
  "/settings/consume",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(await consumeSettingsOut());
  }),
);

const consumeSchema = z.object({ mode: z.enum(CONSUME_MODES).optional(), user_id: z.string().optional() });
router.patch(
  "/settings/consume",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(consumeSchema, req.body);
    await setConsumeSettings({ mode: body.mode, userId: body.user_id });
    res.json(await consumeSettingsOut());
  }),
);

router.get(
  "/settings/categories-view",
  asyncHandler(async (req, res) => {
    res.json({ view: await getCategoriesView(req.userId!) });
  }),
);

const categoriesViewSchema = z.object({ view: z.enum(CATEGORIES_VIEWS) });
router.patch(
  "/settings/categories-view",
  asyncHandler(async (req, res) => {
    const body = parseBody(categoriesViewSchema, req.body);
    res.json({ view: await setCategoriesView(req.userId!, body.view) });
  }),
);

router.get(
  "/settings/tools-view",
  asyncHandler(async (req, res) => {
    res.json(await getToolsView(req.userId!));
  }),
);

// Only what changed: switching the layout mustn't forget where the user put a tool.
const toolsViewPatchSchema = toolsViewSchema.partial();
router.patch(
  "/settings/tools-view",
  asyncHandler(async (req, res) => {
    res.json(await setToolsView(req.userId!, parseBody(toolsViewPatchSchema, req.body)));
  }),
);

router.get(
  "/settings/dashboard-widgets",
  asyncHandler(async (req, res) => {
    res.json({ widgets: await getDashboardWidgets(req.userId!) });
  }),
);

// Only the widgets being changed; the rest keep what's saved.
const dashboardWidgetsSchema = z.object({ widgets: z.record(z.enum(DASHBOARD_WIDGETS), z.boolean()) });
router.patch(
  "/settings/dashboard-widgets",
  asyncHandler(async (req, res) => {
    const body = parseBody(dashboardWidgetsSchema, req.body);
    res.json({ widgets: await setDashboardWidgets(req.userId!, body.widgets) });
  }),
);

router.get(
  "/settings/dashboard-layout",
  asyncHandler(async (req, res) => {
    res.json({ layout: await getDashboardLayout(req.userId!) });
  }),
);

const dashboardLayoutSchema = z.object({ layout: z.enum(DASHBOARD_LAYOUTS) });
router.patch(
  "/settings/dashboard-layout",
  asyncHandler(async (req, res) => {
    const body = parseBody(dashboardLayoutSchema, req.body);
    res.json({ layout: await setDashboardLayout(req.userId!, body.layout) });
  }),
);

router.get(
  "/settings/dashboard",
  asyncHandler(async (req, res) => {
    res.json({ config: await getDashboardConfig(req.userId!) });
  }),
);

router.put(
  "/settings/dashboard",
  asyncHandler(async (req, res) => {
    const body = parseBody(z.object({ config: dashboardConfigSchema }), req.body);
    res.json({ config: await setDashboardConfig(req.userId!, body.config) });
  }),
);

router.get(
  "/settings/card-preview",
  asyncHandler(async (req, res) => {
    res.json({ preview: await getCardPreview(req.userId!) });
  }),
);

const cardPreviewSchema = z.object({ preview: z.enum(CARD_PREVIEWS) });
router.patch(
  "/settings/card-preview",
  asyncHandler(async (req, res) => {
    const body = parseBody(cardPreviewSchema, req.body);
    res.json({ preview: await setCardPreview(req.userId!, body.preview) });
  }),
);

router.get(
  "/settings/print-profiles-view",
  asyncHandler(async (req, res) => {
    res.json({ view: await getPrintProfilesView(req.userId!) });
  }),
);

const printProfilesViewSchema = z.object({ view: z.enum(PRINT_PROFILES_VIEWS) });
router.patch(
  "/settings/print-profiles-view",
  asyncHandler(async (req, res) => {
    const body = parseBody(printProfilesViewSchema, req.body);
    res.json({ view: await setPrintProfilesView(req.userId!, body.view) });
  }),
);

router.get(
  "/settings/weather-location",
  asyncHandler(async (req, res) => {
    res.json({ location: await getWeatherLocation(req.userId!) });
  }),
);

// Null forgets the location.
const weatherLocationBodySchema = z.object({ location: weatherLocationSchema.nullable() });
router.patch(
  "/settings/weather-location",
  asyncHandler(async (req, res) => {
    const body = parseBody(weatherLocationBodySchema, req.body);
    res.json({ location: await setWeatherLocation(req.userId!, body.location) });
  }),
);

router.get(
  "/settings/author-preview",
  asyncHandler(async (req, res) => {
    res.json({ enabled: await getUserAuthorPreviewEnabled(req.userId!) });
  }),
);

const authorPreviewSettingsSchema = z.object({ enabled: z.boolean() });
router.patch(
  "/settings/author-preview",
  asyncHandler(async (req, res) => {
    const body = parseBody(authorPreviewSettingsSchema, req.body);
    res.json({ enabled: await setUserAuthorPreviewEnabled(req.userId!, body.enabled) });
  }),
);

router.get(
  "/settings/hover-slideshow",
  asyncHandler(async (req, res) => {
    res.json({ enabled: await getHoverSlideshowEnabled(req.userId!) });
  }),
);

const hoverSlideshowSchema = z.object({ enabled: z.boolean() });
router.patch(
  "/settings/hover-slideshow",
  asyncHandler(async (req, res) => {
    const body = parseBody(hoverSlideshowSchema, req.body);
    res.json({ enabled: await setHoverSlideshowEnabled(req.userId!, body.enabled) });
  }),
);

function aiCategorizationPrefsOut(prefs: AiCategorizationPrefs) {
  return {
    enabled: prefs.enabled,
    mode: prefs.mode,
    threshold: prefs.threshold,
    on_import: prefs.onImport,
    send_image: prefs.sendImage,
    ai_connection_id: prefs.aiConnectionId,
  };
}

router.get(
  "/settings/ai-categorization",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(aiCategorizationPrefsOut(await getAiCategorizationPrefs()));
  }),
);

const aiCategorizationPrefsSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["suggest", "auto"]).optional(),
    threshold: z.number().min(0).max(1).optional(),
    on_import: z.boolean().optional(),
    send_image: z.boolean().optional(),
    // Null uses the default AI.
    ai_connection_id: z.string().nullable().optional(),
  })
  .strict();
router.patch(
  "/settings/ai-categorization",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiCategorizationPrefsSchema, req.body);
    if (body.enabled === false && aiCategorizationRunActive()) {
      throw new HttpError(409, "AI categorization is running. Stop the run before turning it off.", "run_active");
    }
    if (body.ai_connection_id) await getAiConnection(body.ai_connection_id);
    const prefs = await setAiCategorizationPrefs({
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.threshold !== undefined ? { threshold: body.threshold } : {}),
      ...(body.on_import !== undefined ? { onImport: body.on_import } : {}),
      ...(body.send_image !== undefined ? { sendImage: body.send_image } : {}),
      ...(body.ai_connection_id !== undefined ? { aiConnectionId: body.ai_connection_id } : {}),
    });
    res.json(aiCategorizationPrefsOut(prefs));
  }),
);

function aiDescriptionPrefsOut(prefs: AiDescriptionPrefs) {
  return {
    enabled: prefs.enabled,
    mode: prefs.mode,
    on_import: prefs.onImport,
    send_image: prefs.sendImage,
    ai_connection_id: prefs.aiConnectionId,
    actions: {
      remove_self_promotion: prefs.actions.removeSelfPromotion,
      remove_unrelated: prefs.actions.removeUnrelated,
      translate: prefs.actions.translate,
      generate_missing: prefs.actions.generateMissing,
      fix_spelling: prefs.actions.fixSpelling,
      improve_formatting: prefs.actions.improveFormatting,
    },
    options: {
      translate_to: prefs.options.translateTo,
      keep_languages: prefs.options.keepLanguages,
      promo_author_pages: prefs.options.promoAuthorPages,
      promo_social: prefs.options.promoSocial,
      promo_other_models: prefs.options.promoOtherModels,
      format_lists: prefs.options.formatLists,
      format_headings: prefs.options.formatHeadings,
      missing_length: prefs.options.missingLength,
      use_instructions: prefs.options.useInstructions,
      instructions: prefs.options.instructions,
    },
  };
}

router.get(
  "/settings/ai-descriptions",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(aiDescriptionPrefsOut(await getAiDescriptionPrefs()));
  }),
);

const languageCode = z.string().refine((code) => englishLanguageName(code) !== null, "Unknown language");

const aiDescriptionPrefsSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: z.enum(["suggest", "auto"]).optional(),
    on_import: z.boolean().optional(),
    send_image: z.boolean().optional(),
    ai_connection_id: z.string().nullable().optional(),
    actions: z
      .object({
        remove_self_promotion: z.boolean(),
        remove_unrelated: z.boolean(),
        translate: z.boolean(),
        generate_missing: z.boolean(),
        fix_spelling: z.boolean(),
        improve_formatting: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    options: z
      .object({
        translate_to: languageCode,
        keep_languages: z.array(languageCode).max(50),
        promo_author_pages: z.boolean(),
        promo_social: z.boolean(),
        promo_other_models: z.boolean(),
        format_lists: z.boolean(),
        format_headings: z.boolean(),
        missing_length: z.enum(["short", "detailed"]),
        use_instructions: z.boolean(),
        instructions: z.string().trim().max(1000),
      })
      .partial()
      .strict()
      .optional(),
  })
  .strict();
router.patch(
  "/settings/ai-descriptions",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiDescriptionPrefsSchema, req.body);
    if (body.enabled === false && aiDescriptionRunActive()) {
      throw new HttpError(409, "Improved descriptions is running. Stop the run before turning it off.", "run_active");
    }
    if (body.ai_connection_id) await getAiConnection(body.ai_connection_id);
    const { actions, options } = body;
    const prefs = await setAiDescriptionPrefs({
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.on_import !== undefined ? { onImport: body.on_import } : {}),
      ...(body.send_image !== undefined ? { sendImage: body.send_image } : {}),
      ...(body.ai_connection_id !== undefined ? { aiConnectionId: body.ai_connection_id } : {}),
      ...(actions
        ? {
            actions: {
              ...(actions.remove_self_promotion !== undefined
                ? { removeSelfPromotion: actions.remove_self_promotion }
                : {}),
              ...(actions.remove_unrelated !== undefined ? { removeUnrelated: actions.remove_unrelated } : {}),
              ...(actions.translate !== undefined ? { translate: actions.translate } : {}),
              ...(actions.generate_missing !== undefined ? { generateMissing: actions.generate_missing } : {}),
              ...(actions.fix_spelling !== undefined ? { fixSpelling: actions.fix_spelling } : {}),
              ...(actions.improve_formatting !== undefined ? { improveFormatting: actions.improve_formatting } : {}),
            },
          }
        : {}),
      ...(options
        ? {
            options: {
              ...(options.translate_to !== undefined ? { translateTo: options.translate_to } : {}),
              ...(options.keep_languages !== undefined ? { keepLanguages: options.keep_languages } : {}),
              ...(options.promo_author_pages !== undefined ? { promoAuthorPages: options.promo_author_pages } : {}),
              ...(options.promo_social !== undefined ? { promoSocial: options.promo_social } : {}),
              ...(options.promo_other_models !== undefined ? { promoOtherModels: options.promo_other_models } : {}),
              ...(options.format_lists !== undefined ? { formatLists: options.format_lists } : {}),
              ...(options.format_headings !== undefined ? { formatHeadings: options.format_headings } : {}),
              ...(options.missing_length !== undefined ? { missingLength: options.missing_length } : {}),
              ...(options.use_instructions !== undefined ? { useInstructions: options.use_instructions } : {}),
              ...(options.instructions !== undefined ? { instructions: options.instructions } : {}),
            },
          }
        : {}),
    });
    res.json(aiDescriptionPrefsOut(prefs));
  }),
);

function studioAssistantPrefsOut(prefs: StudioAssistantPrefs) {
  return {
    enabled: prefs.enabled,
    ai_connection_ids: prefs.aiConnectionIds,
    default_ai_connection_id: prefs.defaultAiConnectionId,
    compact_ai_connection_ids: prefs.compactAiConnectionIds,
  };
}

router.get(
  "/settings/studio-assistant",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json(studioAssistantPrefsOut(await getStudioAssistantPrefs()));
  }),
);

const studioAssistantPrefsSchema = z
  .object({
    enabled: z.boolean().optional(),
    // The AIs people may pick in Studio's prompt; any not offered here are refused, whatever the page sends.
    ai_connection_ids: z.array(z.string().min(1)).max(100).optional(),
    default_ai_connection_id: z.string().nullable().optional(),
    // Of those, the ones given the compact tool set, for small local models.
    compact_ai_connection_ids: z.array(z.string().min(1)).max(100).optional(),
  })
  .strict();
router.patch(
  "/settings/studio-assistant",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(studioAssistantPrefsSchema, req.body);
    for (const id of body.ai_connection_ids ?? []) await getAiConnection(id);
    const prefs = await setStudioAssistantPrefs({
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.ai_connection_ids !== undefined ? { aiConnectionIds: body.ai_connection_ids } : {}),
      ...(body.default_ai_connection_id !== undefined ? { defaultAiConnectionId: body.default_ai_connection_id } : {}),
      ...(body.compact_ai_connection_ids !== undefined
        ? { compactAiConnectionIds: body.compact_ai_connection_ids }
        : {}),
    });
    res.json(studioAssistantPrefsOut(prefs));
  }),
);

function aiConnectionOut(connection: AiConnection) {
  return {
    id: connection.id,
    kind: connection.kind,
    base_url: connection.baseUrl,
    model: connection.model,
    has_api_key: Boolean(connection.apiKey),
    timeout_ms: connection.timeoutMs,
    concurrency: connection.concurrency,
    reasoning_effort: connection.reasoningEffort,
    vision: connection.vision,
    is_default: connection.isDefault,
  };
}

router.get(
  "/settings/ai-connections",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.json((await listAiConnections()).map(aiConnectionOut));
  }),
);

// api_key: omitted keeps the saved one, null or "" means none.
const aiConnectionFields = {
  // OpenAI-compatible, or Claude through Anthropic's own API.
  kind: z.enum(["openai", "anthropic"]),
  base_url: z.string().trim().min(1),
  model: z.string().trim().min(1),
  api_key: z.string().nullable().optional(),
  timeout_ms: z.number().int().min(1000).max(300000),
  concurrency: z.number().int().min(1).max(4),
  // Null sends no reasoning_effort at all.
  reasoning_effort: z.enum(["none", "low", "medium", "high"]).nullable(),
  // It takes pictures in a prompt; a new one left without it is guessed from its model.
  vision: z.boolean(),
};

/** A saved AI (or the defaults, for a new one) with the form's values on top. */
async function providerFrom(
  id: string | undefined,
  body: Partial<{
    kind: AiProviderKind;
    base_url: string;
    model: string;
    api_key: string | null;
    timeout_ms: number;
    reasoning_effort: ReasoningEffort | null;
  }>,
) {
  const saved = id ? await getAiConnection(id) : null;
  const kind = body.kind ?? saved?.kind ?? DEFAULT_AI_PROVIDER.kind;
  return {
    kind,
    // The saved URL too, so moving an AI to the other kind alone gives it that kind's form: Claude's has no /v1.
    baseUrl: normalizeAiBaseUrl(body.base_url !== undefined ? body.base_url : saved?.baseUrl, kind),
    model: body.model ?? saved?.model ?? null,
    apiKey: body.api_key !== undefined ? body.api_key || null : (saved?.apiKey ?? DEFAULT_AI_PROVIDER.apiKey),
    timeoutMs: body.timeout_ms ?? saved?.timeoutMs ?? DEFAULT_AI_PROVIDER.timeoutMs,
    reasoningEffort:
      body.reasoning_effort !== undefined
        ? body.reasoning_effort
        : (saved?.reasoningEffort ?? DEFAULT_AI_PROVIDER.reasoningEffort),
  };
}

/** An AI is only saved once it answers, so a feature never switches to one that can't. */
async function requireAnswer(provider: Awaited<ReturnType<typeof providerFrom>>): Promise<void> {
  const result = await testAiProvider(provider);
  if (!result.ok)
    throw new HttpError(422, `Could not connect to the AI provider: ${result.error}`, "ai_connection_failed");
}

const aiConnectionCreateSchema = z
  .object({
    ...aiConnectionFields,
    kind: aiConnectionFields.kind.optional(),
    timeout_ms: aiConnectionFields.timeout_ms.optional(),
    concurrency: aiConnectionFields.concurrency.optional(),
    reasoning_effort: aiConnectionFields.reasoning_effort.optional(),
    vision: aiConnectionFields.vision.optional(),
  })
  .strict();
router.post(
  "/settings/ai-connections",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiConnectionCreateSchema, req.body);
    const provider = await providerFrom(undefined, body);
    await requireAnswer(provider);
    const connection = await createAiConnection({
      kind: provider.kind,
      baseUrl: provider.baseUrl!,
      model: provider.model!,
      apiKey: provider.apiKey,
      timeoutMs: provider.timeoutMs,
      reasoningEffort: provider.reasoningEffort,
      concurrency: body.concurrency ?? DEFAULT_AI_PROVIDER.concurrency,
      vision: body.vision,
    });
    res.status(201).json(aiConnectionOut(connection));
  }),
);

const aiConnectionUpdateSchema = z.object(aiConnectionFields).partial().strict();
router.patch(
  "/settings/ai-connections/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiConnectionUpdateSchema, req.body);
    const provider = await providerFrom(req.params.id, body);
    // Concurrency, reasoning effort and pictures don't change whether it answers.
    if (
      body.kind !== undefined ||
      body.base_url !== undefined ||
      body.model !== undefined ||
      body.api_key !== undefined ||
      body.timeout_ms !== undefined
    ) {
      await requireAnswer(provider);
    }
    const connection = await updateAiConnection(req.params.id, {
      ...(body.kind !== undefined ? { kind: body.kind } : {}),
      ...(body.base_url !== undefined || body.kind !== undefined ? { baseUrl: provider.baseUrl! } : {}),
      ...(body.model !== undefined ? { model: provider.model! } : {}),
      ...(body.api_key !== undefined ? { apiKey: provider.apiKey } : {}),
      ...(body.timeout_ms !== undefined ? { timeoutMs: body.timeout_ms } : {}),
      ...(body.concurrency !== undefined ? { concurrency: body.concurrency } : {}),
      ...(body.reasoning_effort !== undefined ? { reasoningEffort: body.reasoning_effort } : {}),
      ...(body.vision !== undefined ? { vision: body.vision } : {}),
    });
    res.json(aiConnectionOut(connection));
  }),
);

router.delete(
  "/settings/ai-connections/:id",
  requireAdmin,
  asyncHandler(async (req, res) => {
    await deleteAiConnection(req.params.id);
    // Studio's assistant stops offering it; its default, if it was, moves to the next one offered.
    const assistant = await getStudioAssistantPrefs();
    if (assistant.aiConnectionIds.includes(req.params.id))
      await setStudioAssistantPrefs({
        aiConnectionIds: assistant.aiConnectionIds.filter((id) => id !== req.params.id),
      });
    // With no model left every feature switches off, so adding one later doesn't quietly start them again.
    if (!(await listAiConnections()).length) {
      await setAiCategorizationPrefs({ enabled: false, aiConnectionId: null });
      await setAiDescriptionPrefs({ enabled: false, aiConnectionId: null });
    } else {
      // A feature set to it goes back to the default.
      if ((await getAiCategorizationPrefs()).aiConnectionId === req.params.id) {
        await setAiCategorizationPrefs({ aiConnectionId: null });
      }
      if ((await getAiDescriptionPrefs()).aiConnectionId === req.params.id) {
        await setAiDescriptionPrefs({ aiConnectionId: null });
      }
    }
    res.status(204).end();
  }),
);

router.post(
  "/settings/ai-connections/:id/default",
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(aiConnectionOut(await setDefaultAiConnection(req.params.id)));
  }),
);

// `id` is a saved AI whose values the form's fill in; without it, only the form's values count.
const aiModelListSchema = z
  .object({
    id: z.string().optional(),
    kind: aiConnectionFields.kind.optional(),
    base_url: z.string().trim().min(1).optional(),
    api_key: z.string().nullable().optional(),
  })
  .strict();
router.post(
  "/settings/ai-connections/models",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiModelListSchema, req.body ?? {});
    res.json(await listAiProviderModels(await providerFrom(body.id, body)));
  }),
);

const aiConnectionTestSchema = z
  .object({ id: z.string().optional(), ...aiConnectionFields })
  .partial()
  .strict();
router.post(
  "/settings/ai-connections/test",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(aiConnectionTestSchema, req.body ?? {});
    const result = await testAiProvider(await providerFrom(body.id, body));
    res.json(result.ok ? { ok: true, latency_ms: result.latencyMs, model: result.model } : result);
  }),
);

export default router;
