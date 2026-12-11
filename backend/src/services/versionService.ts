import fs from "node:fs";
import path from "node:path";

export const GITHUB_REPO = "TautvydasDerzinskas/Thingport";

/** "single" in the one-container image (docker/Dockerfile); "split" for the backend's own image, and in dev. */
export type Setup = "single" | "split";

export type VersionCheckResult = {
  setup: Setup;
  backend_version: string | null;
  backend_sha: string | null;
  /** Null for a single setup, which is compared with latest_app_sha instead. */
  latest_backend_sha: string | null;
  latest_frontend_sha: string | null;
  /** The one-container image's latest build, for backend_sha; null for a split setup. */
  latest_app_sha: string | null;
};

export function getSetup(): Setup {
  return process.env.THINGPORT_SETUP === "single" ? "single" : "split";
}

// Set by the Dockerfile's GIT_SHA build arg; null in dev, which the UI treats as "can't check".
export function getBackendGitSha(): string | null {
  return process.env.GIT_SHA && process.env.GIT_SHA !== "unknown" ? process.env.GIT_SHA : null;
}

// The app's version, which the backend and frontend share. The one-container image says its own (THINGPORT_VERSION), as
// the backend's image inside it may be an earlier build; elsewhere it's package.json's, which each release bumps. The
// server runs from its own folder, in Docker and in dev alike.
let backendVersion: string | null | undefined;
export function getBackendVersion(): string | null {
  const appVersion = process.env.THINGPORT_VERSION?.trim();
  if (appVersion) return appVersion;
  if (backendVersion === undefined) {
    try {
      const { version } = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as { version?: string };
      backendVersion = version ?? null;
    } catch {
      backendVersion = null;
    }
  }
  return backendVersion;
}

// The :dev image (built from develop) is compared with develop's builds, everything else with main's.
export function releaseBranch(): string {
  return process.env.RELEASE_CHANNEL === "dev" ? "develop" : "main";
}

// The head_sha of the latest successful image workflow run. A path filter would miss commits that
// republish the image via the shared build-image.yml without touching the project itself.
async function latestPublishedSha(workflowFile: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${workflowFile}/runs` +
        `?branch=${releaseBranch()}&event=push&status=success&per_page=1`,
      { headers: { Accept: "application/vnd.github+json" } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { workflow_runs: Array<{ head_sha: string }> };
    return data.workflow_runs[0]?.head_sha ?? null;
  } catch {
    return null;
  }
}

// A single setup's commit is its image's own (docker/Dockerfile), so it's compared with that image's builds alone.
export async function checkForUpdates(): Promise<VersionCheckResult> {
  const setup = getSetup();
  const [latest_backend_sha, latest_frontend_sha, latest_app_sha] = await Promise.all(
    setup === "single"
      ? [null, null, latestPublishedSha("app-image.yml")]
      : [latestPublishedSha("backend-image.yml"), latestPublishedSha("frontend-image.yml"), null],
  );
  return {
    setup,
    backend_version: getBackendVersion(),
    backend_sha: getBackendGitSha(),
    latest_backend_sha,
    latest_frontend_sha,
    latest_app_sha,
  };
}
