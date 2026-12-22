import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { LEGACY, LINKABLE } from "./files/kinds";

// Load .env before any export below reads process.env. Without this, values only worked when
// @prisma/client happened to load .env first.
dotenv.config();

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** cgroup v2, then v1. Unlimited ("max", a near-2^63 sentinel, or >= machine RAM) returns null. */
export function cgroupMemoryLimitBytes(): number | null {
  for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const value = Number(fs.readFileSync(file, "utf-8").trim());
      if (Number.isFinite(value) && value > 0 && value < os.totalmem()) return value;
    } catch {}
  }
  return null;
}

/** Half the usable memory (container limit, else RAM), clamped to 256 MB-2 GB. */
function defaultPreviewMemoryMb(): number {
  const available = cgroupMemoryLimitBytes() ?? os.totalmem();
  return Math.min(2048, Math.max(256, Math.floor(available / 2 / (1024 * 1024))));
}

export const STORAGE = path.resolve(process.env.FILE_STORAGE || "./storage");
// Watched only while it exists, i.e. when the Docker setup mounts a host folder there.
export const CONSUME_DIR = path.resolve(process.env.CONSUME_DIR || "/app/consume");
// Where backups go while it exists, i.e. when the Docker setup mounts a folder there; else a folder in storage.
export const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || "/app/backups");
// Where pictures and supporting files were kept, by id, before they moved in beside the model files
// (services/modelAssets.ts); still read for models the storage move hasn't reached.
export const THUMBS = path.join(STORAGE, "thumbs");
export const BUNDLES = path.join(STORAGE, "bundles");
export const PREVIEWS = path.join(STORAGE, "previews");
export const DESCRIPTION_IMAGES = path.join(STORAGE, "description-images");
// 3D previews, and the failure markers of renders.
export const MODEL_PREVIEWS = path.join(STORAGE, "model-previews");
// Studio's copies of the meshes its designs imported, as studio/u-<user>/<design>/<asset>.tpsm.
export const STUDIO_ASSETS = path.join(STORAGE, "studio");
// One picture per tag for the Tags page, built from its models' pictures.
export const TAG_MOSAICS = path.join(STORAGE, "tag-mosaics");
// Icons users uploaded, by id; see services/iconService.ts.
export const ICONS = path.join(STORAGE, "icons");
// Profile cover pictures people upload, public like icons.
export const COVERS = path.join(STORAGE, "covers");
// Avatars people upload, and in gravatar/ the Gravatars fetched for the others to see.
export const AVATARS = path.join(STORAGE, "avatars");
// Copies of 3MFs adapted for the slicer they're opened in (src/adapter), rebuilt when the source plate changes.
export const ADAPTED_3MFS = path.join(STORAGE, "adapted-3mf");
// Large multi-part projects take minutes on a slow CPU; the page waits for it, not the request. The old name still counts.
export const ADAPT_3MF_TIMEOUT_SECONDS = envInt(
  "ADAPT_3MF_TIMEOUT_SECONDS",
  envInt("NORMALIZE_3MF_TIMEOUT_SECONDS", 600),
);

// A worker can't even start below a few MB, and Node 24 then takes the whole process down with it.
const MIN_PREVIEW_MEMORY_MB = 8;

// Past either limit the render worker is killed and the plate gets no 3D preview. Memory is a
// watchdog check, so a fast burst can overshoot it briefly.
export const MODEL_PREVIEW_MAX_MEMORY_MB = Math.max(
  MIN_PREVIEW_MEMORY_MB,
  envInt("MODEL_PREVIEW_MAX_MEMORY_MB", defaultPreviewMemoryMb()),
);
export const MODEL_PREVIEW_TIMEOUT_SECONDS = envInt("MODEL_PREVIEW_TIMEOUT_SECONDS", 180);

// Only the first run's value: it's copied into the database, and managed there (Admin > Auth) from then on.
export const PUBLIC_URL = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");

export const AUTH_SECRET = process.env.AUTH_SECRET || "changeme-secret";
export const AUTH_ALGO = "HS256" as const;

export const IMPORT_ALLOWED_EXTS = LINKABLE;
// Mirrors frontend's MODEL_EXTS. Other files in a multi-file upload become SUPPORTING files.
export const RENDERABLE_MODEL_EXTS = LEGACY.renderable;
// The script a model is generated from, kept so it can be generated again with other parameters. It holds no
// geometry until something runs it, so it is never a plate: it comes along as a SUPPORTING file.
export const PARAMETRIC_SOURCE_EXTS = LEGACY.parametricSource;
// A page's links, best first; any other file that stands on its own comes after these.
export const IMPORT_EXT_PRIORITY = [".3mf", ".stl", ".step", ".stp", ".lbrn2", ".lbrn", ".zip"];
export const IMPORT_BLOCKED_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".jfif",
  ".tif",
  ".tiff",
  ".css",
  ".js",
  ".mjs",
  ".map",
  ".json",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
]);
export const IMPORT_TIMEOUT_SECONDS = envInt("IMPORT_TIMEOUT_SECONDS", 30);
/** The most files Grab may send signed for one MakerOnline import (routes/importRequest.ts); its plan stays within it. */
export const MAX_SIGNED_FILES = 200;

export type ImportMax = { mb: number; setting: "IMPORT_MAX_MB" | "UPLOAD_MAX_MB" };
/** The biggest file Thingport takes, uploaded, imported from a site or dropped in the consume folder, in MB, and the
 *  setting it came from, for messages that say how to raise it. A copy from a partner is held to it for all of a
 *  model's files. UPLOAD_MAX_MB is the one setting: compose gives the same value to the web server in front
 *  (frontend/nginx.conf), as its cap on one upload. IMPORT_MAX_MB, the backend's older name for it, wins when set.
 *  A value that isn't a whole number from 1 up is ignored, as the web server ignores it. */
export function importMax(env: NodeJS.ProcessEnv): ImportMax {
  for (const setting of ["IMPORT_MAX_MB", "UPLOAD_MAX_MB"] as const) {
    const raw = env[setting]?.trim();
    if (!raw) continue;
    // Nine digits at most, so the size in bytes stays an exact number.
    if (/^\d{1,9}$/.test(raw) && Number(raw) >= 1) return { mb: Number(raw), setting };
    console.warn(`${setting}=${raw} isn't a whole number of megabytes, so it's ignored`);
  }
  return { mb: 512, setting: "UPLOAD_MAX_MB" };
}
const importMaxFromEnv = importMax(process.env);
export const IMPORT_MAX_MB = importMaxFromEnv.mb;
export const IMPORT_MAX_SETTING = importMaxFromEnv.setting;
export const IMPORT_MAX_BYTES = IMPORT_MAX_MB * 1024 * 1024;
// A site's other files are fetched only if they come in time: each within IMPORT_EXTRA_TIMEOUT_MS, all of one import's
// within IMPORT_EXTRAS_TOTAL_MS. One that doesn't is left out, and the model imports without it.
export const IMPORT_EXTRA_TIMEOUT_MS = envInt("IMPORT_EXTRA_TIMEOUT_MS", 60_000);
export const IMPORT_EXTRAS_TOTAL_MS = envInt("IMPORT_EXTRAS_TOTAL_MS", 300_000);
export const IMPORT_HTML_MAX_KB = envInt("IMPORT_HTML_MAX_KB", 4096);
export const IMPORT_HTML_MAX_BYTES = Math.max(64, IMPORT_HTML_MAX_KB) * 1024;
// Gap between items in a batch import, to avoid anti-abuse bursts.
export const IMPORT_COLLECTION_DELAY_MS = envInt("IMPORT_COLLECTION_DELAY_MS", 1000);
// Wait before retrying a file download Cloudflare challenged or rate-limited.
export const IMPORT_DOWNLOAD_RETRY_DELAY_MS = envInt("IMPORT_DOWNLOAD_RETRY_DELAY_MS", 2000);
// How long after an import adds a print profile its facts are read (services/printProfileService.ts), so a model's
// profiles coming in one by one are read together. Negative leaves it to the model page, as the tests do.
export const PROFILE_FILL_AFTER_IMPORT_MS = envInt("PROFILE_FILL_AFTER_IMPORT_MS", 4000);
// How long one model's licence read may take: reads run one at a time, so a site that never finishes answering would
// otherwise hold up every other model's.
const licenseReadTimeoutMs = envInt("LICENSE_READ_TIMEOUT_MS", 3 * 60_000);
// None or a negative one would give every read up at once.
export const LICENSE_READ_TIMEOUT_MS = licenseReadTimeoutMs > 0 ? licenseReadTimeoutMs : 3 * 60_000;
// MakerWorld's CAPTCHA trips on bursts, so in collection imports this delay precedes every
// MakerWorld request (listing pages, each resolution step, each image), not just each model.
// MakerWorld's pacing against its CAPTCHA, here with the other settings an admin can set by environment variable.
export const IMPORT_MAKERWORLD_CALL_DELAY_MS = envInt("IMPORT_MAKERWORLD_CALL_DELAY_MS", 5000);
// How long a job in the import queue may show no sign of life before the line moves on without it.
export const IMPORT_STALL_LIMIT_MINUTES = Math.max(1, envInt("IMPORT_STALL_LIMIT_MINUTES", 60));
// Synced collections are checked on each one's own interval; "false" turns the scheduled sync off
// ("Sync now" still works).
export const COLLECTION_SYNC_ENABLED = (process.env.COLLECTION_SYNC_ENABLED ?? "").trim().toLowerCase() !== "false";
// Gap between the models a sync imports. Nobody is waiting on it, so it can be long.
export const COLLECTION_SYNC_ITEM_DELAY_MS = envInt("COLLECTION_SYNC_ITEM_DELAY_MS", 60_000);
// Gap between a single import's preview-image fetches (up to ~20 per model).
export const IMPORT_PREVIEW_IMAGE_DELAY_MS = envInt("IMPORT_PREVIEW_IMAGE_DELAY_MS", 250);
export const IMPORT_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";

export const FLARESOLVERR_URL = (process.env.FLARESOLVERR_URL || "").trim();
// Opt-in: once every setup can, plaintext HTTP is refused for any solver but the local ones (System Health says when).
export const FLARESOLVERR_REQUIRE_HTTPS = process.env.FLARESOLVERR_REQUIRE_HTTPS === "true";
export const FLARESOLVERR_TIMEOUT_MS = envInt("FLARESOLVERR_TIMEOUT_MS", 60000);
export const FLARESOLVERR_SESSION_TTL_MS = envInt("FLARESOLVERR_SESSION_TTL_MS", 15 * 60 * 1000);

export const DEFAULT_SYSTEM_NOTIFICATIONS_URL =
  "https://raw.githubusercontent.com/Thingport/Thingport/main/system-notifications.json";
// Announcements for admins, e.g. known bugs. Set to an empty value to stop fetching them.
export const SYSTEM_NOTIFICATIONS_URL = (
  process.env.SYSTEM_NOTIFICATIONS_URL ?? DEFAULT_SYSTEM_NOTIFICATIONS_URL
).trim();

export const DEFAULT_RELEASE_NOTES_URL = "https://raw.githubusercontent.com/Thingport/Thingport/main";
// The repo files "What's new" reads: the CHANGELOG.md files and release-notes/latest-release-notes.json, and
// bridge/package.json for the Bridge update notification. Set to an empty value to stop fetching them, or to a
// file:// URL to read a checkout. `npm run dev` reads the one it runs from, so notes can be previewed before they're
// pushed.
export const RELEASE_NOTES_URL = (
  process.env.RELEASE_NOTES_URL ??
  (process.env.npm_lifecycle_event === "dev" ? pathToFileURL(path.resolve("..")).href : DEFAULT_RELEASE_NOTES_URL)
)
  .trim()
  .replace(/\/+$/, "");

export const API_PORT = envInt("API_PORT", 8000);
