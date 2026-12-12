import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";

const app = createApp();
const originalFetch = global.fetch;
let token: string;

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Versions", email: `versions-${Date.now()}@example.com`, password: "password123" });
  await prisma.user.update({ where: { id: res.body.user.id }, data: { role: "ADMIN" } });
  token = res.body.token;
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.unstubAllEnvs();
});

/** GitHub's answer for each image workflow's latest successful run, and the workflows asked about. */
function stubRuns(shas: Record<string, string>): string[] {
  const asked: string[] = [];
  global.fetch = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const workflow = /workflows\/([^/]+)\/runs/.exec(String(url))?.[1] ?? "";
    asked.push(workflow);
    return Response.json({ workflow_runs: shas[workflow] ? [{ head_sha: shas[workflow] }] : [] });
  }) as unknown as typeof fetch;
  return asked;
}

const versionCheck = () =>
  request(app)
    .get("/api/settings/version-check")
    .set({ Authorization: `Bearer ${token}` });

describe("the update checker", () => {
  it("says which version of the backend is running, the one its releases bump in package.json", async () => {
    stubRuns({ "backend-image.yml": "abc123" });
    const res = await versionCheck();
    expect(res.status).toBe(200);
    const { version } = JSON.parse(fs.readFileSync("package.json", "utf8")) as { version: string };
    expect(res.body).toMatchObject({ backend_version: version, latest_backend_sha: "abc123" });
  });

  it("counts the backend's own image as two containers, compared with the two images' builds", async () => {
    vi.stubEnv("GIT_SHA", "old");
    const asked = stubRuns({ "backend-image.yml": "back", "frontend-image.yml": "front", "app-image.yml": "app" });
    const res = await versionCheck();
    expect(res.body).toMatchObject({
      setup: "split",
      backend_sha: "old",
      latest_backend_sha: "back",
      latest_frontend_sha: "front",
      latest_app_sha: null,
      setup_notice: {
        status: "available",
        last_version: null,
        guide: "https://thingport.net/docs/guides/one-container/",
      },
    });
    expect(asked.toSorted()).toEqual(["backend-image.yml", "frontend-image.yml"]);
  });

  it("compares the one-container image with its own builds alone, under its own version", async () => {
    vi.stubEnv("THINGPORT_SETUP", "single");
    vi.stubEnv("THINGPORT_VERSION", "1.10.1");
    vi.stubEnv("GIT_SHA", "old");
    const asked = stubRuns({ "backend-image.yml": "back", "frontend-image.yml": "front", "app-image.yml": "app" });
    const res = await versionCheck();
    expect(res.body).toEqual({
      setup: "single",
      backend_version: "1.10.1",
      backend_sha: "old",
      latest_backend_sha: null,
      latest_frontend_sha: null,
      latest_app_sha: "app",
      setup_notice: null,
    });
    expect(asked).toEqual(["app-image.yml"]);
  });
});
