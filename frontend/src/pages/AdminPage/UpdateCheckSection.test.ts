import { describe, expect, it } from "vitest";
import type { VersionCheck } from "../../api/settings";
import { runningText, updateStatus } from "./UpdateCheckSection";

const split = (extra: Partial<VersionCheck> = {}): VersionCheck => ({
  backend_version: "1.10.0",
  backend_sha: "back",
  latest_backend_sha: "back",
  latest_frontend_sha: "front",
  ...extra,
});

const single = (extra: Partial<VersionCheck> = {}): VersionCheck => ({
  setup: "single",
  backend_version: "1.10.0",
  backend_sha: "app",
  latest_backend_sha: null,
  latest_frontend_sha: null,
  latest_app_sha: "app",
  ...extra,
});

describe("updateStatus", () => {
  it("compares two containers' halves each with its own builds", () => {
    expect(updateStatus(split(), "front")).toEqual({ kind: "up-to-date" });
    expect(updateStatus(split({ setup: "split", latest_backend_sha: "newer" }), "front")).toEqual({
      kind: "outdated",
      parts: ["backend"],
    });
    expect(updateStatus(split({ latest_backend_sha: "newer" }), "old")).toEqual({
      kind: "outdated",
      parts: ["backend", "frontend"],
    });
  });

  it("compares one container with its own image's builds alone, whatever the frontend was built from", () => {
    expect(updateStatus(single(), "older-frontend-build")).toEqual({ kind: "up-to-date" });
    expect(updateStatus(single({ latest_app_sha: "newer" }), null)).toEqual({ kind: "outdated", parts: ["app"] });
  });

  it("can't check a build without commits, and takes no answer from GitHub as a failed check", () => {
    expect(updateStatus(split({ backend_sha: null }), "front")).toEqual({ kind: "unknown" });
    expect(updateStatus(split(), null)).toEqual({ kind: "unknown" });
    expect(updateStatus(single({ backend_sha: null }), "front")).toEqual({ kind: "unknown" });
    expect(updateStatus(single({ latest_app_sha: null }), null)).toEqual({ kind: "error" });
    expect(updateStatus(split({ latest_backend_sha: null, latest_frontend_sha: null }), "front")).toEqual({
      kind: "error",
    });
  });

  it("fails a check GitHub answered for one half only, unless that half is behind", () => {
    expect(updateStatus(split({ latest_frontend_sha: null }), "front")).toEqual({ kind: "error" });
    expect(updateStatus(split({ latest_backend_sha: null }), "front")).toEqual({ kind: "error" });
    expect(updateStatus(split({ latest_backend_sha: "newer", latest_frontend_sha: null }), "front")).toEqual({
      kind: "outdated",
      parts: ["backend"],
    });
  });
});

describe("runningText", () => {
  it("gives one version when there is one", () => {
    expect(runningText(single({ backend_version: "1.10.1" }), "1.10.0")).toEqual({
      key: "adminSettings.updateCheck.runningVersion",
      values: { version: "1.10.1" },
    });
    expect(runningText(split(), "1.10.0")).toEqual({
      key: "adminSettings.updateCheck.runningVersion",
      values: { version: "1.10.0" },
    });
  });

  it("gives each half's version when two containers run different ones", () => {
    expect(runningText(split(), "1.10.1")).toEqual({
      key: "adminSettings.updateCheck.running",
      values: { backend: "1.10.0", frontend: "1.10.1" },
    });
    expect(runningText(split({ backend_version: null }), "1.10.0")).toEqual({
      key: "adminSettings.updateCheck.running",
      values: { backend: "—", frontend: "1.10.0" },
    });
  });

  it("gives the frontend's version while the check is still loading", () => {
    expect(runningText(null, "1.10.0")).toEqual({
      key: "adminSettings.updateCheck.runningVersion",
      values: { version: "1.10.0" },
    });
  });
});
