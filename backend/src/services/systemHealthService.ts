import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import nodemailer from "nodemailer";
import type { Prisma } from "@prisma/client";
import {
  cgroupMemoryLimitBytes,
  DEFAULT_SYSTEM_NOTIFICATIONS_URL,
  FLARESOLVERR_REQUIRE_HTTPS,
  MODEL_PREVIEW_MAX_MEMORY_MB,
  STORAGE,
  SYSTEM_NOTIFICATIONS_URL,
} from "../config";
import { prisma } from "../db";
import { clientLastSeen } from "./clientActivityService";
import { listAiProviderModels } from "./aiCategorizationService";
import { resolveAiConnection } from "./aiConnectionService";
import { testFlaresolverr } from "./flaresolverr";
import {
  flaresolverrUrlPolicyError,
  getFlaresolverrUrl,
  getSmtpSettings,
  isAllowedFlaresolverrUrl,
  isSecureFlaresolverrUrl,
} from "./settingsService";
import { isProviderId, PROVIDER_IDS, type ProviderId } from "../providers/index.generated";
import { PROVIDERS } from "../providers/registry";
import { isProviderEnabled } from "./providerSettingsService";
import { getSetup } from "./versionService";
import { mismatchedFiles, unsettledOperations } from "../modelFiles/journal";

// Administration's System Health: each component Thingport relies on, tested only when an admin asks. Results are
// kept, with when each was taken, so the page shows the last ones without testing anything on its own.

/** The providers tested with the instance's own credential. */
const PROVIDER_COMPONENTS = PROVIDER_IDS.filter((id) => PROVIDERS[id].instanceHealth);

type ServiceComponent = "database" | "storage" | "memory" | "internet" | "flaresolverr" | "grab" | "ai" | "smtp";
export type HealthComponent = ServiceComponent | ProviderId;

/** By importance: what everything needs first, what's optional last. */
export const HEALTH_COMPONENTS = [
  "database",
  "storage",
  "memory",
  "internet",
  "flaresolverr",
  ...PROVIDER_COMPONENTS,
  "grab",
  "ai",
  "smtp",
] as [HealthComponent, ...HealthComponent[]];

export type HealthStatus = "ok" | "warning" | "error" | "not_configured";

export type HealthResult = {
  component: HealthComponent;
  status: HealthStatus;
  /** What was found, for the page to explain and say how to fix: "unreachable", "low_space"... */
  code: string;
  /** The underlying error, as the component gave it. */
  detail: string | null;
  facts: Record<string, string | number | null>;
  latency_ms: number | null;
  checked_at: string;
};

export type HealthReport = {
  components: { component: HealthComponent; result: HealthResult | null }[];
  /** When every component was last tested together. */
  full_checked_at: string | null;
};

const SETTING_KEY = "system_health";
// Any number, as long as only the report's writers take it.
const REPORT_LOCK = 74_210_303;
const CHECK_TIMEOUT_MS = 20_000;
const LOW_DISK_BYTES = 2 * 1024 ** 3;
const LOW_MEMORY_BYTES = 256 * 1024 ** 2;

type Found = Omit<HealthResult, "component" | "checked_at" | "latency_ms"> & { latency_ms?: number | null };

const found = (
  status: HealthStatus,
  code: string,
  facts: Found["facts"] = {},
  detail: string | null = null,
): Found => ({
  status,
  code,
  facts,
  detail,
});

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function checkDatabase(): Promise<Found> {
  const start = Date.now();
  try {
    const [row] = await prisma.$queryRaw<{ version: string }[]>`SELECT version() AS version`;
    // "PostgreSQL 16.4 on x86_64-pc-linux-musl, ..." -> "PostgreSQL 16.4"
    const version = row?.version.split(" on ")[0] ?? null;
    // The one-container image's own database, or one named by DATABASE_URL (docker/thingport-run.sh): someone who
    // moved over and forgot DATABASE_URL sees here why their library is empty.
    const source =
      getSetup() === "single" ? (process.env.THINGPORT_DATABASE === "bundled" ? "bundled" : "external") : null;
    return { ...found("ok", "ok", { version, source }), latency_ms: Date.now() - start };
  } catch (err) {
    return found("error", "unreachable", {}, message(err));
  }
}

async function checkStorage(): Promise<Found> {
  // A real write, as imports and uploads make: a read-only or full volume shows up here.
  const probe = path.join(STORAGE, `.health-${process.pid}-${Date.now()}`);
  try {
    await fs.writeFile(probe, "ok");
    await fs.rm(probe, { force: true });
  } catch (err) {
    return found("error", "not_writable", { path: STORAGE }, message(err));
  }
  let facts: Found["facts"] = { path: STORAGE };
  try {
    const stats = await fs.statfs(STORAGE);
    const free = stats.bavail * stats.bsize;
    const total = stats.blocks * stats.bsize;
    facts = { path: STORAGE, free_bytes: free, total_bytes: total };
    if (free < LOW_DISK_BYTES || free < total * 0.05) return found("warning", "low_space", facts);
  } catch {
    // A disk that can't say its space isn't a problem; the journal's checks still run.
  }
  // What the journal couldn't settle, or left alone (docs/STORAGE_DEVELOPMENT.md, Journal 4 and 8).
  let unsettled: number;
  try {
    unsettled = await unsettledOperations();
  } catch (err) {
    // What can't be read can't be called settled.
    return found("warning", "unsettled_operations", facts, message(err));
  }
  if (unsettled) return found("warning", "unsettled_operations", { ...facts, count: unsettled });
  const mismatched = mismatchedFiles();
  if (mismatched) return found("warning", "mismatched_files", { ...facts, count: mismatched });
  return found("ok", "ok", facts);
}

async function cgroupMemoryUsedBytes(): Promise<number | null> {
  for (const file of ["/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory/memory.usage_in_bytes"]) {
    try {
      const value = Number((await fs.readFile(file, "utf8")).trim());
      if (Number.isFinite(value) && value > 0) return value;
    } catch {
      // Not in a container, or another cgroup version.
    }
  }
  return null;
}

async function checkMemory(): Promise<Found> {
  const limit = cgroupMemoryLimitBytes();
  const used = limit ? await cgroupMemoryUsedBytes() : null;
  // In a container its own limit is what runs out, whatever the host has left.
  const total = limit ?? os.totalmem();
  const available = limit && used !== null ? Math.max(0, limit - used) : os.freemem();
  const facts = {
    total_bytes: total,
    available_bytes: available,
    process_bytes: process.memoryUsage().rss,
    container_limited: limit ? 1 : 0,
    preview_limit_mb: MODEL_PREVIEW_MAX_MEMORY_MB,
  };
  return available < LOW_MEMORY_BYTES || available < total * 0.1
    ? found("warning", "low_memory", facts)
    : found("ok", "ok", facts);
}

// Fetched as system notifications are; still the repo's own when an admin turned those off.
const INTERNET_PROBE_URL = SYSTEM_NOTIFICATIONS_URL || DEFAULT_SYSTEM_NOTIFICATIONS_URL;
const INTERNET_TIMEOUT_MS = 10_000;

async function checkInternet(): Promise<Found> {
  const host = hostOf(INTERNET_PROBE_URL);
  const start = Date.now();
  try {
    const res = await fetch(INTERNET_PROBE_URL, { signal: AbortSignal.timeout(INTERNET_TIMEOUT_MS) });
    await res.body?.cancel();
    // Any answer at all means the server is online; whether the file is there is the repo's business.
    return { ...found("ok", "ok", { host }), latency_ms: Date.now() - start };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") return found("error", "timeout", { host });
    // fetch says only "fetch failed"; the cause names it: ENOTFOUND, ECONNREFUSED...
    const cause = err instanceof Error ? (err.cause as { code?: string; message?: string } | undefined) : undefined;
    return found("error", "offline", { host }, cause?.code ?? cause?.message ?? message(err));
  }
}

async function checkFlaresolverr(): Promise<Found> {
  const url = await getFlaresolverrUrl();
  if (!url) return found("not_configured", "not_configured");
  // With FLARESOLVERR_REQUIRE_HTTPS on, a plaintext remote solver is refused before anything is sent to it.
  if (!isAllowedFlaresolverrUrl(url)) return found("error", "insecure_refused", { url }, flaresolverrUrlPolicyError());
  const result = await testFlaresolverr(url);
  if (!result.ok) return found("error", "unreachable", { url }, result.error);
  const facts = { url, version: result.version };
  // Working, but provider cookies and API tokens cross the network in plaintext.
  if (!isSecureFlaresolverrUrl(url)) return { ...found("warning", "insecure", facts), latency_ms: result.latencyMs };
  // Ready for FLARESOLVERR_REQUIRE_HTTPS: still green, with the suggestion to turn it on.
  return { ...found("ok", FLARESOLVERR_REQUIRE_HTTPS ? "ok" : "https_ready", facts), latency_ms: result.latencyMs };
}

async function checkProvider(id: ProviderId): Promise<Found> {
  const health = PROVIDERS[id].instanceHealth;
  if (!health) return found("not_configured", "not_configured");
  if (!(await isProviderEnabled(id))) return found("not_configured", "disabled");
  const start = Date.now();
  const result = await health();
  const latency_ms = Date.now() - start;
  if (result === "not_configured") return found("not_configured", "not_configured");
  if (result === "ok") return { ...found("ok", "ok"), latency_ms };
  if (result === "rejected") return found("error", "token_rejected");
  // Cloudflare's challenge says nothing about the credential; FlareSolverr is the way past it.
  if (result === "blocked") return found("warning", "blocked", { flaresolverr: (await getFlaresolverrUrl()) ? 1 : 0 });
  return found("error", "unreachable");
}

async function checkAi(): Promise<Found> {
  const connection = await resolveAiConnection(null);
  if (!connection) return found("not_configured", "not_configured");
  const facts = { host: hostOf(connection.baseUrl), model: connection.model };
  const start = Date.now();
  // The model list, not a test prompt: a prompt takes minutes on a slow CPU, the list comes back at once.
  const result = await listAiProviderModels({
    kind: connection.kind,
    baseUrl: connection.baseUrl,
    apiKey: connection.apiKey,
  });
  const latency_ms = Date.now() - start;
  if (!result.ok) return found("error", "unreachable", facts, result.error);
  // Some providers list nothing they'd still answer for, so a missing model is a warning, not a failure.
  if (result.models.length && !result.models.includes(connection.model)) {
    return { ...found("warning", "model_missing", facts), latency_ms };
  }
  return { ...found("ok", "ok", facts), latency_ms };
}

async function checkSmtp(): Promise<Found> {
  const smtp = await getSmtpSettings();
  if (!smtp.host) return found("not_configured", "not_configured");
  const facts = { host: smtp.host, port: smtp.port };
  const start = Date.now();
  try {
    // Connects and logs in, without sending anything.
    await nodemailer
      .createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? undefined } : undefined,
        connectionTimeout: CHECK_TIMEOUT_MS,
      })
      .verify();
    return { ...found("ok", "ok", facts), latency_ms: Date.now() - start };
  } catch (err) {
    return found("error", "unreachable", facts, message(err));
  }
}

// Seen, not tested: it can't be reached from here, so this is the last time it reached Thingport.
async function checkGrab(): Promise<Found> {
  const [seen, connection] = await Promise.all([
    clientLastSeen("grab"),
    // Connections made before Grab was tracked still count.
    prisma.grabConnection.findFirst({ orderBy: { lastUsedAt: { sort: "desc", nulls: "last" } } }),
  ]);
  const connected = connection ? (connection.lastUsedAt ?? connection.createdAt) : null;
  const last = seen && connected ? (seen > connected ? seen : connected) : (seen ?? connected);
  return last ? found("ok", "ok", { last_seen_at: last.toISOString() }) : found("not_configured", "not_seen");
}

const CHECKS: Record<ServiceComponent, () => Promise<Found>> = {
  database: checkDatabase,
  storage: checkStorage,
  memory: checkMemory,
  internet: checkInternet,
  flaresolverr: checkFlaresolverr,
  grab: checkGrab,
  ai: checkAi,
  smtp: checkSmtp,
};

function checkOf(component: HealthComponent): () => Promise<Found> {
  return isProviderId(component) ? () => checkProvider(component) : CHECKS[component];
}

async function runCheck(component: HealthComponent): Promise<HealthResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Found>((resolve) => {
    timer = setTimeout(
      () => resolve(found("error", "timeout", {}, `No answer within ${CHECK_TIMEOUT_MS / 1000}s`)),
      CHECK_TIMEOUT_MS,
    );
  });
  try {
    const result = await Promise.race([
      checkOf(component)().catch((err: unknown) => found("error", "failed", {}, message(err))),
      timeout,
    ]);
    return { latency_ms: null, ...result, component, checked_at: new Date().toISOString() };
  } finally {
    clearTimeout(timer);
  }
}

type Stored = { results: Partial<Record<HealthComponent, HealthResult>>; full_checked_at: string | null };

async function readStored(db: Prisma.TransactionClient = prisma): Promise<Stored> {
  const row = await db.setting.findUnique({ where: { key: SETTING_KEY } });
  const value = row?.value as Partial<Stored> | undefined;
  return { results: value?.results ?? {}, full_checked_at: value?.full_checked_at ?? null };
}

function report(stored: Stored): HealthReport {
  return {
    components: HEALTH_COMPONENTS.map((component) => ({ component, result: stored.results[component] ?? null })),
    full_checked_at: stored.full_checked_at,
  };
}

export async function getHealthReport(): Promise<HealthReport> {
  return report(await readStored());
}

/** Tests one component, or all of them at once when none is named, and keeps the results. */
export async function testHealth(component?: HealthComponent): Promise<HealthReport> {
  const components = component ? [component] : [...HEALTH_COMPONENTS];
  // Tested outside the lock: checks take seconds, the merge below a moment.
  const results = await Promise.all(components.map(runCheck));
  const finishedAt = new Date().toISOString();
  // Tests from two admins, or a single one during a full test, would each read the report before the other wrote
  // it back and drop the other's results. Taken in turn, each merges into what the last one saved; a result only
  // replaces an older one, so a slow full test can't overwrite a newer single test.
  const stored = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REPORT_LOCK})`;
    const current = await readStored(tx);
    for (const result of results) {
      const kept = current.results[result.component];
      if (!kept || kept.checked_at <= result.checked_at) current.results[result.component] = result;
    }
    if (!component && (!current.full_checked_at || current.full_checked_at < finishedAt)) {
      current.full_checked_at = finishedAt;
    }
    await tx.setting.upsert({
      where: { key: SETTING_KEY },
      create: { key: SETTING_KEY, value: current as unknown as Prisma.InputJsonValue },
      update: { value: current as unknown as Prisma.InputJsonValue },
    });
    return current;
  });
  return report(stored);
}
