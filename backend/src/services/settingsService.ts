import { PrismaClient, type AiProviderKind, type Prisma } from "@prisma/client";
import { getActiveDatabaseUrl, prisma } from "../db";
import { FLARESOLVERR_REQUIRE_HTTPS, FLARESOLVERR_URL, IMPORT_MAX_BYTES, PUBLIC_URL } from "../config";
import { createLogger } from "../logger";
import { QUALITY_CHECK_KEYS, type QualityCheckKey } from "./meshQuality";
import { sleep } from "../utils/concurrency";
import { HttpError } from "../utils/fileUtils";

type SettingClient = Pick<Prisma.TransactionClient, "setting">;

async function getBoolSetting(key: string, fallback: boolean, db: SettingClient = prisma): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key } });
  if (row === null || row === undefined) return fallback;
  return typeof row.value === "boolean" ? row.value : fallback;
}

async function setBoolSetting(key: string, value: boolean, db: SettingClient = prisma): Promise<void> {
  await db.setting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
}

export type CaptchaPlace = "login" | "register" | "import" | "change_password" | "change_email";
export type CaptchaSettings = Record<CaptchaPlace, boolean>;
export const CAPTCHA_PLACES: readonly CaptchaPlace[] = [
  "login",
  "register",
  "import",
  "change_password",
  "change_email",
];
const captchaKey = (place: CaptchaPlace) => `captcha_${place}`;

export async function getCaptchaSettings(): Promise<CaptchaSettings> {
  const values = await Promise.all(CAPTCHA_PLACES.map((place) => getBoolSetting(captchaKey(place), false)));
  return Object.fromEntries(CAPTCHA_PLACES.map((place, i) => [place, values[i]])) as CaptchaSettings;
}

export async function isCaptchaEnabled(place: CaptchaPlace): Promise<boolean> {
  return getBoolSetting(captchaKey(place), false);
}

export async function setCaptchaSettings(patch: Partial<CaptchaSettings>): Promise<CaptchaSettings> {
  for (const place of CAPTCHA_PLACES) {
    if (patch[place] !== undefined) await setBoolSetting(captchaKey(place), patch[place]);
  }
  return getCaptchaSettings();
}

// Custom widgets' scripts run in their users' dashboard pages with their access; an admin can turn off users' own
// widgets and the community's separately.
export const WIDGET_SOURCES = ["own", "community"] as const;
export type WidgetSource = (typeof WIDGET_SOURCES)[number];
export type WidgetSources = Record<WidgetSource, boolean>;

const widgetSourceKey = (source: WidgetSource) => `${source === "own" ? "user" : source}_widgets_enabled`;

export async function getWidgetSources(): Promise<WidgetSources> {
  const [own, community] = await Promise.all(
    WIDGET_SOURCES.map((source) => getBoolSetting(widgetSourceKey(source), true)),
  );
  return { own, community };
}

export async function setWidgetSources(patch: Partial<WidgetSources>): Promise<WidgetSources> {
  for (const source of WIDGET_SOURCES) {
    if (patch[source] !== undefined) await setBoolSetting(widgetSourceKey(source), patch[source]);
  }
  return getWidgetSources();
}

// Who sees the tools an admin installed (services/toolsService.ts): admins only, everyone, or admins and the users
// picked. Those who see them may also make their own when userTools is on. A tool's script runs in its user's page
// with their access, as a widget's does.
export const TOOLS_AUDIENCES = ["admins", "everyone", "selected"] as const;
export type ToolsAudience = (typeof TOOLS_AUDIENCES)[number];
export type ToolsAccess = { audience: ToolsAudience; userIds: string[]; userTools: boolean };
const TOOLS_ACCESS_KEY = "tools_access";
const DEFAULT_TOOLS_ACCESS: ToolsAccess = { audience: "everyone", userIds: [], userTools: false };

export async function getToolsAccess(): Promise<ToolsAccess> {
  const row = await prisma.setting.findUnique({ where: { key: TOOLS_ACCESS_KEY } });
  const value = (row?.value ?? {}) as Partial<ToolsAccess>;
  return {
    audience: TOOLS_AUDIENCES.includes(value.audience as ToolsAudience)
      ? (value.audience as ToolsAudience)
      : DEFAULT_TOOLS_ACCESS.audience,
    userIds: Array.isArray(value.userIds) ? value.userIds.filter((id): id is string => typeof id === "string") : [],
    userTools: typeof value.userTools === "boolean" ? value.userTools : DEFAULT_TOOLS_ACCESS.userTools,
  };
}

/** Changes only what's given. */
export async function setToolsAccess(patch: Partial<ToolsAccess>): Promise<ToolsAccess> {
  const value = { ...(await getToolsAccess()), ...patch };
  await prisma.setting.upsert({
    where: { key: TOOLS_ACCESS_KEY },
    create: { key: TOOLS_ACCESS_KEY, value },
    update: { value },
  });
  return value;
}

// Social features (services/socialService.ts): the instance's users seeing, opening and copying each other's public
// collections on Explore. Off until an admin turns them on. One object, so what comes next joins it: `chats`, the
// instance's users messaging each other (services/chatService.ts), off until switched on too, and only while
// `enabled` is.
export type SocialSettings = { enabled: boolean; chats: boolean };
const SOCIAL_KEY = "social";

function socialSettingsOf(stored: unknown): SocialSettings {
  const value = (stored ?? {}) as Partial<SocialSettings>;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : false,
    chats: typeof value.chats === "boolean" ? value.chats : false,
  };
}

export async function getSocialSettings(): Promise<SocialSettings> {
  const row = await prisma.setting.findUnique({ where: { key: SOCIAL_KEY } });
  return socialSettingsOf(row?.value);
}

/** The same, read in `tx` and held until it's done: a change to them waits for it. */
export async function holdSocialSettings(tx: Prisma.TransactionClient): Promise<SocialSettings> {
  const rows = await tx.$queryRaw<{ value: Prisma.JsonValue }[]>`
    SELECT value FROM "Setting" WHERE key = ${SOCIAL_KEY} FOR SHARE`;
  return socialSettingsOf(rows[0]?.value);
}

/** Changes only what's given, merged into what's stored in one statement: two changes at once, one to each
 *  setting, would otherwise each write back the other's old value. */
export async function setSocialSettings(patch: Partial<SocialSettings>): Promise<SocialSettings> {
  const given = JSON.stringify(patch);
  await prisma.$executeRaw`
    INSERT INTO "Setting" (key, value) VALUES (${SOCIAL_KEY}, ${given}::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = "Setting".value || EXCLUDED.value`;
  return getSocialSettings();
}

// Share links (services/shareLinks.ts): anyone with one opens a model without an account. Off until an admin turns them
// on, and apart from social features, which are between people with accounts.
export type ShareLinkSettings = { enabled: boolean };
const SHARE_LINKS_KEY = "share_links";

export async function getShareLinkSettings(): Promise<ShareLinkSettings> {
  const row = await prisma.setting.findUnique({ where: { key: SHARE_LINKS_KEY } });
  const value = (row?.value ?? {}) as Partial<ShareLinkSettings>;
  return { enabled: value.enabled === true };
}

export async function setShareLinkSettings(settings: ShareLinkSettings): Promise<ShareLinkSettings> {
  const value = { enabled: settings.enabled };
  await prisma.setting.upsert({
    where: { key: SHARE_LINKS_KEY },
    create: { key: SHARE_LINKS_KEY, value },
    update: { value },
  });
  return value;
}

// Achievements (services/achievementService.ts): badges users earn, shown on their My models. Off until an admin turns
// them on, and apart from social features: they work with those off.
export type AchievementSettings = { enabled: boolean };
const ACHIEVEMENTS_KEY = "achievements";

export async function getAchievementSettings(): Promise<AchievementSettings> {
  const row = await prisma.setting.findUnique({ where: { key: ACHIEVEMENTS_KEY } });
  const value = (row?.value ?? {}) as Partial<AchievementSettings>;
  return { enabled: typeof value.enabled === "boolean" ? value.enabled : false };
}

export async function setAchievementSettings(settings: AchievementSettings): Promise<AchievementSettings> {
  const value = { enabled: settings.enabled };
  await prisma.setting.upsert({
    where: { key: ACHIEVEMENTS_KEY },
    create: { key: ACHIEVEMENTS_KEY, value },
    update: { value },
  });
  return value;
}

const ALLOW_REGISTRATIONS_KEY = "allow_registrations";

export async function getAllowRegistrations(fallback: boolean): Promise<boolean> {
  return getBoolSetting(ALLOW_REGISTRATIONS_KEY, fallback);
}

export async function setAllowRegistrations(value: boolean): Promise<void> {
  await setBoolSetting(ALLOW_REGISTRATIONS_KEY, value);
}

const EMAIL_PASSWORD_ENABLED_KEY = "email_password_enabled";
const SIGN_IN_METHODS_LOCK = 74_210_305;
const SIGN_IN_METHODS_LOCK_WAIT_MS = 60_000;
const SIGN_IN_METHODS_LOCK_POLL_MS = 100;
const SIGN_IN_METHODS_MAX_WAITERS = 32;
const log = createLogger("settings");

let signInLockClientLeased = false;
const signInLockWaiters = new Set<() => void>();

function signInMethodsBusy(): HttpError {
  return new HttpError(409, "Sign-in method settings are busy. Try again shortly.", "sign_in_methods_busy");
}

async function acquireSignInLockClient(deadline: number): Promise<void> {
  if (!signInLockClientLeased) {
    signInLockClientLeased = true;
    return;
  }
  if (signInLockWaiters.size >= SIGN_IN_METHODS_MAX_WAITERS) throw signInMethodsBusy();
  await new Promise<void>((resolve, reject) => {
    const admit = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signInLockWaiters.delete(admit);
      reject(signInMethodsBusy());
    }, deadline - Date.now());
    signInLockWaiters.add(admit);
  });
}

function releaseSignInLockClient(): void {
  const next = signInLockWaiters.values().next().value;
  if (next) {
    signInLockWaiters.delete(next);
    next();
  } else {
    signInLockClientLeased = false;
  }
}

// Serialize changes that could remove the last usable sign-in method. Only the current lease holder
// opens a database session. The advisory lock also coordinates with other backend processes.
export async function withSignInMethodsLock<T>(operation: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + SIGN_IN_METHODS_LOCK_WAIT_MS;
  const databaseUrl = getActiveDatabaseUrl();
  await acquireSignInLockClient(deadline);
  try {
    if (Date.now() >= deadline) throw signInMethodsBusy();
    if (databaseUrl !== getActiveDatabaseUrl()) {
      throw new HttpError(
        409,
        "The active database changed while the request was waiting. Try again.",
        "database_changed",
      );
    }
    const lockUrl = new URL(databaseUrl);
    lockUrl.searchParams.set("connection_limit", "1");
    // A session lock lets account cleanup hold the lock without keeping a transaction open.
    const client = new PrismaClient({ datasources: { db: { url: lockUrl.toString() } } });
    let locked = false;
    try {
      await client.$connect();
      while (!locked) {
        const [result] = await client.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_lock(${SIGN_IN_METHODS_LOCK}) AS locked`;
        locked = result?.locked === true;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw signInMethodsBusy();
        if (!locked) await sleep(Math.min(SIGN_IN_METHODS_LOCK_POLL_MS, remaining));
      }
      return await operation();
    } finally {
      try {
        if (locked) await client.$executeRaw`SELECT pg_advisory_unlock(${SIGN_IN_METHODS_LOCK})`;
      } catch (error) {
        log.warn("couldn't unlock sign-in methods advisory lock", { error });
      } finally {
        try {
          await client.$disconnect();
        } catch (error) {
          log.warn("couldn't disconnect sign-in methods lock client", { error });
        }
      }
    }
  } finally {
    releaseSignInLockClient();
  }
}

export async function withSignInMethodsTransaction<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
  options: { timeout?: number } = {},
): Promise<T> {
  return withSignInMethodsLock(() => prisma.$transaction(operation, options));
}

export async function getEmailPasswordEnabled(db: SettingClient = prisma): Promise<boolean> {
  return getBoolSetting(EMAIL_PASSWORD_ENABLED_KEY, true, db);
}

export async function setEmailPasswordEnabled(value: boolean, db: SettingClient = prisma): Promise<void> {
  await setBoolSetting(EMAIL_PASSWORD_ENABLED_KEY, value, db);
}

const SIMPLIFY_PREVIEWS_KEY = "simplify_previews";

export async function getSimplifyPreviews(): Promise<boolean> {
  return getBoolSetting(SIMPLIFY_PREVIEWS_KEY, false);
}

export async function setSimplifyPreviews(value: boolean): Promise<void> {
  await setBoolSetting(SIMPLIFY_PREVIEWS_KEY, value);
}

const QUALITY_CHECKS_KEY = "quality_checks";

// Instance-wide. On by default: a model is only checked when opened, so the cost comes a model at a time.
export async function getQualityChecks(): Promise<boolean> {
  return getBoolSetting(QUALITY_CHECKS_KEY, true);
}

export async function setQualityChecks(value: boolean): Promise<void> {
  await setBoolSetting(QUALITY_CHECKS_KEY, value);
}

const QUALITY_CHECKS_OFF_KEY = "quality_checks_off";

// The checks switched off rather than on, so a check added later starts on.
export async function getQualityChecksOff(): Promise<QualityCheckKey[]> {
  const row = await prisma.setting.findUnique({ where: { key: QUALITY_CHECKS_OFF_KEY } });
  const value = row?.value;
  return Array.isArray(value) ? QUALITY_CHECK_KEYS.filter((key) => (value as unknown[]).includes(key)) : [];
}

export async function setQualityChecksOff(keys: QualityCheckKey[]): Promise<void> {
  const value = QUALITY_CHECK_KEYS.filter((key) => keys.includes(key));
  await prisma.setting.upsert({
    where: { key: QUALITY_CHECKS_OFF_KEY },
    create: { key: QUALITY_CHECKS_OFF_KEY, value },
    update: { value },
  });
}

export type PreviewMode = "automatic" | "on-demand" | "disabled";
const PREVIEW_MODES = new Set<PreviewMode>(["automatic", "on-demand", "disabled"]);
const PREVIEW_MODE_KEY = "preview_mode";
const DEFAULT_PREVIEW_MODE: PreviewMode = "automatic";

// Instance-wide: every user's previews share the same storage.
export async function getPreviewMode(): Promise<PreviewMode> {
  const row = await prisma.setting.findUnique({ where: { key: PREVIEW_MODE_KEY } });
  const value = row?.value;
  return typeof value === "string" && PREVIEW_MODES.has(value as PreviewMode)
    ? (value as PreviewMode)
    : DEFAULT_PREVIEW_MODE;
}

export async function setPreviewMode(value: PreviewMode): Promise<void> {
  await prisma.setting.upsert({
    where: { key: PREVIEW_MODE_KEY },
    create: { key: PREVIEW_MODE_KEY, value },
    update: { value },
  });
}

// How a model file identical to one already stored (by SHA-256) is saved (services/fileReuse.ts), instance-wide
// since the copies may belong to different users. "reflink" clones it copy-on-write where the filesystem can (btrfs,
// XFS, ZFS >= 2.2), so the copies stay independent files and only take space once they differ; elsewhere it's stored
// as usual. There's deliberately no hard-link mode: a hard link is one file, so editing one user's copy on disk would
// silently change every other user's too. Off unless an admin chooses, since the storage folder may be mounted and
// its files edited outside Thingport; an unknown stored value (such as an old "hardlink") reads as off.
export type FileReuse = "off" | "reflink";
export const FILE_REUSE_MODES: readonly FileReuse[] = ["off", "reflink"];
const FILE_REUSE_KEY = "file_reuse";
const DEFAULT_FILE_REUSE: FileReuse = "off";

export async function getFileReuse(): Promise<FileReuse> {
  const row = await prisma.setting.findUnique({ where: { key: FILE_REUSE_KEY } });
  const value = row?.value;
  return typeof value === "string" && FILE_REUSE_MODES.includes(value as FileReuse)
    ? (value as FileReuse)
    : DEFAULT_FILE_REUSE;
}

export async function setFileReuse(value: FileReuse): Promise<void> {
  await prisma.setting.upsert({
    where: { key: FILE_REUSE_KEY },
    create: { key: FILE_REUSE_KEY, value },
    update: { value },
  });
}

// Whether a LICENSE.txt is written beside the files of each model with a licence (services/licenseFile.ts). On unless an
// admin turns it off, for a storage folder they want to hold only what they put there.
const LICENSE_FILES_KEY = "license_files";

export async function getLicenseFiles(): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key: LICENSE_FILES_KEY } });
  return row?.value !== false;
}

export async function setLicenseFiles(on: boolean): Promise<void> {
  await prisma.setting.upsert({
    where: { key: LICENSE_FILES_KEY },
    create: { key: LICENSE_FILES_KEY, value: on },
    update: { value: on },
  });
}

// How many photos an import or a re-sync keeps from a model's page, the cover first; null keeps them all (as many as
// an import takes at most). Photos a user uploads aren't limited.
const PHOTOS_PER_MODEL_KEY = "photos_per_model";
export const PHOTO_KEEP_OPTIONS = [1, 3, 5, 10] as const;
export type PhotoKeep = (typeof PHOTO_KEEP_OPTIONS)[number];

export async function getPhotosPerModel(): Promise<PhotoKeep | null> {
  const row = await prisma.setting.findUnique({ where: { key: PHOTOS_PER_MODEL_KEY } });
  return PHOTO_KEEP_OPTIONS.find((keep) => keep === row?.value) ?? null;
}

export async function setPhotosPerModel(keep: PhotoKeep | null): Promise<void> {
  if (keep === null) {
    await prisma.setting.deleteMany({ where: { key: PHOTOS_PER_MODEL_KEY } });
    return;
  }
  await prisma.setting.upsert({
    where: { key: PHOTOS_PER_MODEL_KEY },
    create: { key: PHOTOS_PER_MODEL_KEY, value: keep },
    update: { value: keep },
  });
}

// How much of a site's other files -- instructions, documents, drawings, pictures not in its gallery -- an import keeps
// per model, in MB: "off" keeps none, "any" as much as one import may bring (IMPORT_MAX_BYTES, Q4). 100 MB until an
// admin picks.
const SITE_FILES_LIMIT_KEY = "import_supporting_files";
export const SITE_FILES_LIMIT_OPTIONS = ["off", 25, 100, 500, "any"] as const;
export type SiteFilesLimit = (typeof SITE_FILES_LIMIT_OPTIONS)[number];
export const SITE_FILES_LIMIT_DEFAULT: SiteFilesLimit = 100;

export async function getSiteFilesLimit(): Promise<SiteFilesLimit> {
  const row = await prisma.setting.findUnique({ where: { key: SITE_FILES_LIMIT_KEY } });
  return SITE_FILES_LIMIT_OPTIONS.find((limit) => limit === row?.value) ?? SITE_FILES_LIMIT_DEFAULT;
}

export async function setSiteFilesLimit(limit: SiteFilesLimit): Promise<void> {
  await prisma.setting.upsert({
    where: { key: SITE_FILES_LIMIT_KEY },
    create: { key: SITE_FILES_LIMIT_KEY, value: limit },
    update: { value: limit },
  });
}

/** The limit in bytes: 0 for "off", the import cap for "any". */
export function siteFilesLimitBytes(limit: SiteFilesLimit): number {
  if (limit === "off") return 0;
  if (limit === "any") return IMPORT_MAX_BYTES;
  return Math.min(limit * 1024 * 1024, IMPORT_MAX_BYTES);
}

// What API tokens may do at /api/mcp, instance-wide. "read" also keeps a write tool off for a token
// whose user ticked it, without forgetting the choice.
export type McpAccess = "off" | "read" | "write";
export const MCP_ACCESS_LEVELS: readonly McpAccess[] = ["off", "read", "write"];
const MCP_ACCESS_KEY = "mcp_access";
const DEFAULT_MCP_ACCESS: McpAccess = "write";

export async function getMcpAccess(): Promise<McpAccess> {
  const row = await prisma.setting.findUnique({ where: { key: MCP_ACCESS_KEY } });
  const value = row?.value;
  return typeof value === "string" && MCP_ACCESS_LEVELS.includes(value as McpAccess)
    ? (value as McpAccess)
    : DEFAULT_MCP_ACCESS;
}

export async function setMcpAccess(value: McpAccess): Promise<void> {
  await prisma.setting.upsert({
    where: { key: MCP_ACCESS_KEY },
    create: { key: MCP_ACCESS_KEY, value },
    update: { value },
  });
}

export type SmtpSettings = {
  host: string | null;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
};

const SMTP_SETTINGS_KEY = "smtp_settings";
const DEFAULT_SMTP_FROM = "Thingport <no-reply@localhost>";

function envInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Seeds from SMTP_* env vars until an admin saves settings; then the DB row wins.
function smtpSeedFromEnv(): SmtpSettings {
  return {
    host: (process.env.SMTP_HOST || "").trim() || null,
    port: envInt("SMTP_PORT", 587),
    secure: process.env.SMTP_SECURE === "true",
    user: (process.env.SMTP_USER || "").trim() || null,
    pass: (process.env.SMTP_PASS || "").trim() || null,
    from: (process.env.SMTP_FROM || "").trim() || DEFAULT_SMTP_FROM,
  };
}

export async function getSmtpSettings(): Promise<SmtpSettings> {
  const row = await prisma.setting.findUnique({ where: { key: SMTP_SETTINGS_KEY } });
  if (row && typeof row.value === "object" && row.value !== null && !Array.isArray(row.value)) {
    return { ...smtpSeedFromEnv(), ...(row.value as Partial<SmtpSettings>) };
  }
  return smtpSeedFromEnv();
}

export async function isSmtpConfigured(): Promise<boolean> {
  return Boolean((await getSmtpSettings()).host);
}

export async function setSmtpSettings(patch: Partial<SmtpSettings>): Promise<SmtpSettings> {
  const next = { ...(await getSmtpSettings()), ...patch };
  await prisma.setting.upsert({
    where: { key: SMTP_SETTINGS_KEY },
    create: { key: SMTP_SETTINGS_KEY, value: next as unknown as Prisma.InputJsonValue },
    update: { value: next as unknown as Prisma.InputJsonValue },
  });
  return next;
}

const FLARESOLVERR_URL_KEY = "flaresolverr_url";
/** FlareSolverr only answers at /v1, so the base URL works too: `http://host:8191` → `http://host:8191/v1`. */
export function normalizeFlaresolverrUrl(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  return /\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

/** Credentials may travel to the solver. Only the standard Compose service and explicit loopback names
 * count as safe over plaintext HTTP; do not infer trust from DNS, LAN ranges or URL parser IP aliases. */
export function isSecureFlaresolverrUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        /^http:\/\/(?:flaresolverr|localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value))
    );
  } catch {
    return false;
  }
}

/** Any HTTP(S) solver, as before, unless FLARESOLVERR_REQUIRE_HTTPS asks for a secure one. fetch can't send a
 * login in the URL, so one is refused either way. */
export function isAllowedFlaresolverrUrl(value: string): boolean {
  if (FLARESOLVERR_REQUIRE_HTTPS) return isSecureFlaresolverrUrl(value);
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function flaresolverrUrlPolicyError(): string {
  return FLARESOLVERR_REQUIRE_HTTPS
    ? "FLARESOLVERR_REQUIRE_HTTPS is on: use HTTPS for a remote FlareSolverr. HTTP is allowed only for flaresolverr, localhost, 127.0.0.1 or [::1]."
    : "Use an http:// or https:// URL without a login in it.";
}

// Until a row exists (seeded at startup or saved by an admin) the env var is the fallback; after that the row wins.
export async function getFlaresolverrUrl(): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: FLARESOLVERR_URL_KEY } });
  if (row) return typeof row.value === "string" ? normalizeFlaresolverrUrl(row.value) : null;
  return normalizeFlaresolverrUrl(FLARESOLVERR_URL);
}

/** Copies the env var into the DB once, at startup, so later env changes don't override what an admin saved. */
export async function seedFlaresolverrUrl(envValue: string = FLARESOLVERR_URL): Promise<void> {
  const seed = normalizeFlaresolverrUrl(envValue);
  if (!seed) return;
  await prisma.setting.upsert({
    where: { key: FLARESOLVERR_URL_KEY },
    create: { key: FLARESOLVERR_URL_KEY, value: seed },
    update: {},
  });
}

// Cleared is stored as "" so the env var doesn't come back on the next read.
export async function setFlaresolverrUrl(value: string | null): Promise<string | null> {
  const url = normalizeFlaresolverrUrl(value);
  await prisma.setting.upsert({
    where: { key: FLARESOLVERR_URL_KEY },
    create: { key: FLARESOLVERR_URL_KEY, value: url ?? "" },
    update: { value: url ?? "" },
  });
  return url;
}

const PUBLIC_URL_KEY = "public_url";

/** The address people open Thingport at, without a trailing slash; null when it isn't a usable http(s) URL. */
export function normalizePublicUrl(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Links and redirect URIs are built by appending to it, so no query or fragment.
    if (url.search || url.hash) return null;
    return trimmed;
  } catch {
    return null;
  }
}

// Seeded from PUBLIC_URL at startup; after that the row wins, so an admin's change sticks across restarts.
// "" when there's none: links in emails then can't be absolute, and single sign-on can't work.
// `db`: the caller's transaction, when it's read in one.
export async function getPublicUrl(db: Pick<Prisma.TransactionClient, "setting"> = prisma): Promise<string> {
  const row = await db.setting.findUnique({ where: { key: PUBLIC_URL_KEY } });
  if (row) return typeof row.value === "string" ? (normalizePublicUrl(row.value) ?? "") : "";
  return normalizePublicUrl(PUBLIC_URL) ?? "";
}

/** Copies the env var into the DB once, at startup, so later env changes don't override what an admin saved. */
export async function seedPublicUrl(envValue: string = PUBLIC_URL): Promise<void> {
  const seed = normalizePublicUrl(envValue);
  if (!seed) return;
  await prisma.setting.upsert({
    where: { key: PUBLIC_URL_KEY },
    create: { key: PUBLIC_URL_KEY, value: seed },
    update: {},
  });
}

// Cleared is stored as "" so the env var doesn't come back on the next read.
export async function setPublicUrl(value: string | null): Promise<string> {
  const url = normalizePublicUrl(value) ?? "";
  await prisma.setting.upsert({
    where: { key: PUBLIC_URL_KEY },
    create: { key: PUBLIC_URL_KEY, value: url },
    update: { value: url },
  });
  return url;
}

export type AiCategorizationMode = "suggest" | "auto";
/** How categorization behaves; which AI it talks to is an AiConnection (aiConnectionService.ts). */
export type AiCategorizationPrefs = {
  /** Off hides it everywhere: no runs, no categorizing on import, no suggestions shown. */
  enabled: boolean;
  mode: AiCategorizationMode;
  threshold: number;
  onImport: boolean;
  sendImage: boolean;
  /** Null uses the default AI. */
  aiConnectionId: string | null;
};

const AI_CATEGORIZATION_KEY = "ai_categorization";
export const DEFAULT_AI_CATEGORIZATION_PREFS: AiCategorizationPrefs = {
  enabled: false,
  mode: "suggest",
  threshold: 0.8,
  onImport: true,
  sendImage: false,
  aiConnectionId: null,
};

/** Ollama, LM Studio, vLLM and OpenAI serve the API under /v1, so a bare origin gets it added. Any other path is
 * kept, for providers like OpenRouter (/api/v1) or Gemini (/v1beta/openai). Claude's SDK adds /v1 itself, so its
 * URL is kept without one. */
export function normalizeAiBaseUrl(value: string | null | undefined, kind: AiProviderKind = "openai"): string | null {
  const trimmed = (value ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (kind === "anthropic") return trimmed.replace(/\/v1$/, "");
  try {
    const url = new URL(trimmed);
    if (url.pathname === "/" && !url.search && !url.hash) return `${trimmed}/v1`;
  } catch {}
  return trimmed;
}

function validAiPrefs(value: unknown): Partial<AiCategorizationPrefs> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  return {
    // Saved before the switch, "off" was a mode: it reads as switched off, and either other mode as on.
    ...(typeof raw.enabled === "boolean"
      ? { enabled: raw.enabled }
      : raw.mode === "suggest" || raw.mode === "auto"
        ? { enabled: true }
        : {}),
    ...(raw.mode === "suggest" || raw.mode === "auto" ? { mode: raw.mode } : {}),
    ...(typeof raw.threshold === "number" && raw.threshold >= 0 && raw.threshold <= 1
      ? { threshold: raw.threshold }
      : {}),
    ...(typeof raw.onImport === "boolean" ? { onImport: raw.onImport } : {}),
    ...(typeof raw.sendImage === "boolean" ? { sendImage: raw.sendImage } : {}),
    ...(typeof raw.aiConnectionId === "string" || raw.aiConnectionId === null
      ? { aiConnectionId: raw.aiConnectionId || null }
      : {}),
  };
}

export async function getAiCategorizationPrefs(): Promise<AiCategorizationPrefs> {
  const row = await prisma.setting.findUnique({ where: { key: AI_CATEGORIZATION_KEY } });
  return { ...DEFAULT_AI_CATEGORIZATION_PREFS, ...validAiPrefs(row?.value) };
}

export async function setAiCategorizationPrefs(patch: Partial<AiCategorizationPrefs>): Promise<AiCategorizationPrefs> {
  const next = { ...(await getAiCategorizationPrefs()), ...patch };
  await prisma.setting.upsert({
    where: { key: AI_CATEGORIZATION_KEY },
    create: { key: AI_CATEGORIZATION_KEY, value: next as unknown as Prisma.InputJsonValue },
    update: { value: next as unknown as Prisma.InputJsonValue },
  });
  return next;
}

/** What Improved descriptions may change. Generating needs the image, so it only applies when that's sent. */
export type AiDescriptionActions = {
  removeSelfPromotion: boolean;
  removeUnrelated: boolean;
  translate: boolean;
  generateMissing: boolean;
  fixSpelling: boolean;
  improveFormatting: boolean;
};

/** How each of those is done. One that belongs to an action switched off is kept, but never reaches the AI. */
export type AiDescriptionOptions = {
  /** A language code, as the UI's languages have. */
  translateTo: string;
  /** Languages left as they are, besides `translateTo`. */
  keepLanguages: string[];
  promoAuthorPages: boolean;
  promoSocial: boolean;
  promoOtherModels: boolean;
  formatLists: boolean;
  formatHeadings: boolean;
  missingLength: "short" | "detailed";
  useInstructions: boolean;
  /** The admin's own, in their words. */
  instructions: string;
};

export type AiDescriptionPrefs = {
  enabled: boolean;
  /** Auto applies a rewrite straight away; the original is kept either way, so it can be reverted. */
  mode: AiCategorizationMode;
  onImport: boolean;
  sendImage: boolean;
  aiConnectionId: string | null;
  actions: AiDescriptionActions;
  options: AiDescriptionOptions;
};

const AI_DESCRIPTIONS_KEY = "ai_descriptions";
export const DEFAULT_AI_DESCRIPTION_PREFS: AiDescriptionPrefs = {
  enabled: false,
  mode: "suggest",
  onImport: true,
  sendImage: false,
  aiConnectionId: null,
  actions: {
    removeSelfPromotion: true,
    removeUnrelated: true,
    translate: true,
    generateMissing: false,
    fixSpelling: true,
    improveFormatting: true,
  },
  options: {
    translateTo: "en",
    keepLanguages: [],
    promoAuthorPages: true,
    promoSocial: true,
    promoOtherModels: true,
    formatLists: true,
    formatHeadings: true,
    missingLength: "short",
    useInstructions: false,
    instructions: "",
  },
};

/** Each stored option of the right type; the default for any other. */
function validAiDescriptionOptions(value: unknown): AiDescriptionOptions {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const defaults = DEFAULT_AI_DESCRIPTION_PREFS.options;
  const sameType = Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, typeof raw[key] === typeof fallback ? raw[key] : fallback]),
  ) as AiDescriptionOptions;
  return {
    ...sameType,
    keepLanguages: Array.isArray(raw.keepLanguages)
      ? raw.keepLanguages.filter((code): code is string => typeof code === "string")
      : defaults.keepLanguages,
    missingLength: raw.missingLength === "detailed" ? "detailed" : "short",
  };
}

function validAiDescriptionPrefs(value: unknown): Partial<AiDescriptionPrefs> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const actions = raw.actions && typeof raw.actions === "object" ? (raw.actions as Record<string, unknown>) : {};
  return {
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(raw.mode === "suggest" || raw.mode === "auto" ? { mode: raw.mode } : {}),
    ...(typeof raw.onImport === "boolean" ? { onImport: raw.onImport } : {}),
    ...(typeof raw.sendImage === "boolean" ? { sendImage: raw.sendImage } : {}),
    ...(typeof raw.aiConnectionId === "string" || raw.aiConnectionId === null
      ? { aiConnectionId: raw.aiConnectionId || null }
      : {}),
    actions: Object.fromEntries(
      Object.entries(DEFAULT_AI_DESCRIPTION_PREFS.actions).map(([key, fallback]) => [
        key,
        typeof actions[key] === "boolean" ? actions[key] : fallback,
      ]),
    ) as AiDescriptionActions,
    options: validAiDescriptionOptions(raw.options),
  };
}

export async function getAiDescriptionPrefs(): Promise<AiDescriptionPrefs> {
  const row = await prisma.setting.findUnique({ where: { key: AI_DESCRIPTIONS_KEY } });
  return { ...DEFAULT_AI_DESCRIPTION_PREFS, ...validAiDescriptionPrefs(row?.value) };
}

export async function setAiDescriptionPrefs(
  patch: Partial<Omit<AiDescriptionPrefs, "actions" | "options">> & {
    actions?: Partial<AiDescriptionActions>;
    options?: Partial<AiDescriptionOptions>;
  },
): Promise<AiDescriptionPrefs> {
  const current = await getAiDescriptionPrefs();
  const next = {
    ...current,
    ...patch,
    actions: { ...current.actions, ...patch.actions },
    options: { ...current.options, ...patch.options },
  };
  await prisma.setting.upsert({
    where: { key: AI_DESCRIPTIONS_KEY },
    create: { key: AI_DESCRIPTIONS_KEY, value: next as unknown as Prisma.InputJsonValue },
    update: { value: next as unknown as Prisma.InputJsonValue },
  });
  return next;
}

/** Studio's assistant: whether people may prompt it, which AIs they may pick, and which is picked first. A new AI
 *  isn't offered until an admin adds it here, as each prompt may cost money. */
export type StudioAssistantPrefs = {
  enabled: boolean;
  aiConnectionIds: string[];
  /** One of aiConnectionIds; null picks the first of them. */
  defaultAiConnectionId: string | null;
  /** Offered AIs given the compact tool set: a few basic tools, briefly described, for small local models. */
  compactAiConnectionIds: string[];
};

const STUDIO_ASSISTANT_KEY = "studio_assistant";
export const DEFAULT_STUDIO_ASSISTANT_PREFS: StudioAssistantPrefs = {
  enabled: false,
  aiConnectionIds: [],
  defaultAiConnectionId: null,
  compactAiConnectionIds: [],
};

export async function getStudioAssistantPrefs(): Promise<StudioAssistantPrefs> {
  const row = await prisma.setting.findUnique({ where: { key: STUDIO_ASSISTANT_KEY } });
  const raw = (row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? row.value : {}) as Record<
    string,
    unknown
  >;
  const ids = Array.isArray(raw.aiConnectionIds)
    ? raw.aiConnectionIds.filter((id): id is string => typeof id === "string")
    : [];
  const fallback = typeof raw.defaultAiConnectionId === "string" ? raw.defaultAiConnectionId : null;
  const compact = Array.isArray(raw.compactAiConnectionIds) ? raw.compactAiConnectionIds : [];
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_STUDIO_ASSISTANT_PREFS.enabled,
    aiConnectionIds: ids,
    defaultAiConnectionId: fallback && ids.includes(fallback) ? fallback : (ids[0] ?? null),
    compactAiConnectionIds: ids.filter((id) => compact.includes(id)),
  };
}

export async function setStudioAssistantPrefs(patch: Partial<StudioAssistantPrefs>): Promise<StudioAssistantPrefs> {
  const current = await getStudioAssistantPrefs();
  const ids = [...new Set(patch.aiConnectionIds ?? current.aiConnectionIds)];
  const wanted =
    patch.defaultAiConnectionId !== undefined ? patch.defaultAiConnectionId : current.defaultAiConnectionId;
  const compact = patch.compactAiConnectionIds ?? current.compactAiConnectionIds;
  const next: StudioAssistantPrefs = {
    enabled: patch.enabled ?? current.enabled,
    aiConnectionIds: ids,
    // The default is always one on offer: the first, when the one asked for isn't.
    defaultAiConnectionId: wanted && ids.includes(wanted) ? wanted : (ids[0] ?? null),
    compactAiConnectionIds: ids.filter((id) => compact.includes(id)),
  };
  await prisma.setting.upsert({
    where: { key: STUDIO_ASSISTANT_KEY },
    create: { key: STUDIO_ASSISTANT_KEY, value: next as unknown as Prisma.InputJsonValue },
    update: { value: next as unknown as Prisma.InputJsonValue },
  });
  return next;
}

const AUTH_TOKEN_TTL_KEY = "auth_token_ttl_seconds";
const DEFAULT_AUTH_TOKEN_TTL_SECONDS = 43200;

// Seeds from AUTH_TOKEN_TTL until an admin saves a value. Only affects newly issued tokens.
export async function getAuthTokenTtl(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: AUTH_TOKEN_TTL_KEY } });
  const value = row?.value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.trunc(value);
  return envInt("AUTH_TOKEN_TTL", DEFAULT_AUTH_TOKEN_TTL_SECONDS);
}

export async function setAuthTokenTtl(seconds: number): Promise<void> {
  await prisma.setting.upsert({
    where: { key: AUTH_TOKEN_TTL_KEY },
    create: { key: AUTH_TOKEN_TTL_KEY, value: seconds },
    update: { value: seconds },
  });
}

const REMEMBER_SESSION_TTL_KEY = "remember_session_ttl_seconds";
const DEFAULT_REMEMBER_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** How long a browser stays signed in without being used. 0 is off: it signs in again when its access token runs out. */
export async function getRememberSessionTtl(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: REMEMBER_SESSION_TTL_KEY } });
  const value = row?.value;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  return Math.max(0, envInt("REMEMBER_SESSION_TTL", DEFAULT_REMEMBER_SESSION_TTL_SECONDS));
}

export async function setRememberSessionTtl(seconds: number): Promise<void> {
  await prisma.setting.upsert({
    where: { key: REMEMBER_SESSION_TTL_KEY },
    create: { key: REMEMBER_SESSION_TTL_KEY, value: seconds },
    update: { value: seconds },
  });
}
