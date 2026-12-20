import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { localFilesRouter } from "../src/routes/releaseNotes";
import {
  announceVersionUpdate,
  clearReleaseNotesCache,
  getReleaseNotes,
  isQuietRelease,
  localReleaseNotesDir,
  notesFromChangelogs,
  parseChangelog,
  parseCuratedNotes,
} from "../src/services/releaseNotesService";
import { compareVersions } from "../src/services/systemNotificationService";

const BACKEND_CHANGELOG = `# Thingport backend changelog

# [thingport-backend-v1.2.0](https://github.com/o/r/compare/a...b) (2026-11-02)


### Bug Fixes

* **zip:** keep non-ASCII names readable ([060be2f](https://github.com/o/r/commit/060be2f1)), closes [#9](https://github.com/o/r/issues/9)
* shared fix ([aaaaaaa](https://github.com/o/r/commit/aaaaaaa1))


### Features

* add MCP endpoint, closing ([#16](https://github.com/o/r/issues/16)) ([bbbbbbb](https://github.com/o/r/commit/bbbbbbb1))

## [thingport-backend-v1.1.1](https://github.com/o/r/compare/a...b) (2026-10-25)


### Performance Improvements

* load listings faster ([ccccccc](https://github.com/o/r/commit/ccccccc1))

# thingport-backend-v1.1.0 (2026-10-20)


### Features

* old feature ([ddddddd](https://github.com/o/r/commit/ddddddd1))
`;

const FRONTEND_CHANGELOG = `# Thingport frontend changelog

# [thingport-frontend-v1.3.0](https://github.com/o/r/compare/a...b) (2026-11-02)


### Bug Fixes

* shared fix ([aaaaaaa](https://github.com/o/r/commit/aaaaaaa1))


### Features

* pick an accent colour ([eeeeeee](https://github.com/o/r/commit/eeeeeee1))

# [thingport-frontend-v1.2.0](https://github.com/o/r/compare/a...b) (2026-10-20)


### Features

* old frontend feature ([fffffff](https://github.com/o/r/commit/fffffff1))
`;

describe("release notes", () => {
  it("parses a semantic-release changelog", () => {
    const releases = parseChangelog(BACKEND_CHANGELOG);
    expect(releases.map((r) => [r.version, r.date])).toEqual([
      ["1.2.0", "2026-11-02"],
      ["1.1.1", "2026-10-25"],
      ["1.1.0", "2026-10-20"],
    ]);
    expect(releases[0].items[0]).toMatchObject({
      kind: "fix",
      scope: "zip",
      title: "Keep non-ASCII names readable",
      url: "https://github.com/o/r/commit/060be2f1",
      sha: "060be2f",
    });
    expect(releases[1].items[0].kind).toBe("improvement");
  });

  it("takes one release, features first, with the frontend's from the same day and shared commits once", () => {
    const items = notesFromChangelogs(parseChangelog(BACKEND_CHANGELOG), parseChangelog(FRONTEND_CHANGELOG), {
      version: "1.2.0",
      frontendVersion: "1.3.0",
    });
    expect(items.map((i) => [i.kind, i.title])).toEqual([
      ["feature", "Add MCP endpoint, closing (#16)"],
      ["feature", "Pick an accent colour"],
      ["fix", "Keep non-ASCII names readable"],
      ["fix", "Shared fix"],
    ]);
  });

  it("covers every release since the version updated from", () => {
    const items = notesFromChangelogs(parseChangelog(BACKEND_CHANGELOG), parseChangelog(FRONTEND_CHANGELOG), {
      version: "1.2.0",
      since: "1.1.0",
    });
    expect(items.map((i) => i.title)).toContain("Load listings faster");
    expect(items.map((i) => i.title)).not.toContain("Old feature");
    expect(items.map((i) => i.title)).not.toContain("Old frontend feature");
  });

  it("leaves out a frontend release newer than the one running", () => {
    const items = notesFromChangelogs(parseChangelog(BACKEND_CHANGELOG), parseChangelog(FRONTEND_CHANGELOG), {
      version: "1.2.0",
      frontendVersion: "1.2.0",
    });
    expect(items.map((i) => i.title)).not.toContain("Pick an accent colour");
  });

  it("shows a frontend-only release under the shared version, whose backend entry is empty", () => {
    const backend = parseChangelog(
      "# [thingport-backend-v1.10.0](https://github.com/o/r/compare/a...b) (2026-12-20)\n\n" + BACKEND_CHANGELOG,
    );
    const frontend = parseChangelog(
      "# [thingport-frontend-v1.10.0](https://github.com/o/r/compare/a...b) (2026-12-20)\n\n\n### Features\n\n" +
        "* show the setup in the update checker ([abcdef1](https://github.com/o/r/commit/abcdef1a))\n\n" +
        FRONTEND_CHANGELOG,
    );
    expect(backend[0]).toMatchObject({ version: "1.10.0", items: [] });
    const items = notesFromChangelogs(backend, frontend, { version: "1.10.0", frontendVersion: "1.10.0" });
    expect(items.map((i) => i.title)).toEqual(["Show the setup in the update checker"]);
  });

  it("takes only the releases before the version, and not its frontend, for curated notes that cover it", () => {
    const items = notesFromChangelogs(parseChangelog(BACKEND_CHANGELOG), parseChangelog(FRONTEND_CHANGELOG), {
      version: "1.2.0",
      since: "1.1.0",
      frontendVersion: "1.3.0",
      earlierOnly: true,
    });
    expect(items.map((i) => i.title)).toEqual(["Load listings faster"]);
    expect(notesFromChangelogs(parseChangelog(BACKEND_CHANGELOG), [], { version: "1.2.0", earlierOnly: true })).toEqual(
      [],
    );
  });

  it("adds skipped releases from the changelog after curated notes", async () => {
    const files: Record<string, string> = {
      "/release-notes/latest-release-notes.json": JSON.stringify({
        version: "1.2.0",
        items: [{ type: "feature", title: "Curated feature" }],
      }),
      "/backend/CHANGELOG.md": BACKEND_CHANGELOG,
      "/frontend/CHANGELOG.md": FRONTEND_CHANGELOG,
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const body = files[new URL(String(input)).pathname];
      return new Response(body ?? "", { status: body ? 200 : 404 });
    });
    try {
      clearReleaseNotesCache();
      const notes = await getReleaseNotes({ version: "1.2.0", since: "1.1.0" }, "https://notes.example");
      expect(notes?.source).toBe("curated");
      expect(notes?.items.map((i) => [i.title, i.url])).toEqual([
        ["Curated feature", null],
        ["Load listings faster", null],
      ]);

      const direct = await getReleaseNotes({ version: "1.2.0" }, "https://notes.example");
      expect(direct?.items.map((i) => i.title)).toEqual(["Curated feature"]);
    } finally {
      fetchMock.mockRestore();
      clearReleaseNotesCache();
    }
  });

  it("shows the release's curated notes on a quiet hotfix of it, but not across x.y lines", async () => {
    const files: Record<string, string> = {
      // The file still names 1.2.0: a quiet 1.2.1 ships without curated notes of its own.
      "/release-notes/latest-release-notes.json": JSON.stringify({
        version: "1.2.0",
        items: [{ type: "feature", title: "Curated feature" }],
      }),
      "/backend/CHANGELOG.md": BACKEND_CHANGELOG,
      "/frontend/CHANGELOG.md": FRONTEND_CHANGELOG,
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const body = files[new URL(String(input)).pathname];
      return new Response(body ?? "", { status: body ? 200 : 404 });
    });
    try {
      clearReleaseNotesCache();
      const notes = await getReleaseNotes({ version: "1.2.1", since: "1.1.0" }, "https://notes.example");
      expect(notes?.source).toBe("curated");
      // Headed by the version the instance is on, not the one the file names.
      expect(notes?.version).toBe("1.2.1");
      expect(notes?.items.map((i) => i.title)).toEqual(["Curated feature", "Load listings faster"]);

      // Already past 1.2.0, so the curated notes aren't theirs to see again.
      const seen = await getReleaseNotes({ version: "1.2.1", since: "1.2.0" }, "https://notes.example");
      expect(seen?.source).toBe("changelog");

      // A file left behind a whole line never stands in for a later release's notes.
      const later = await getReleaseNotes({ version: "1.3.1", since: "1.1.0" }, "https://notes.example");
      expect(later?.source).toBe("changelog");

      // A patch that wasn't quiet brings its own changelog entries ahead of the curated notes.
      files["/backend/CHANGELOG.md"] = BACKEND_CHANGELOG.replace(
        "\n# [thingport-backend-v1.2.0]",
        "\n## [thingport-backend-v1.2.1](https://github.com/o/r/compare/a...b) (2026-11-05)\n\n\n### Bug Fixes\n\n" +
          "* hotfix the import ([1212121](https://github.com/o/r/commit/1212121a))\n\n# [thingport-backend-v1.2.0]",
      );
      clearReleaseNotesCache();
      const patched = await getReleaseNotes({ version: "1.2.1", since: "1.1.0" }, "https://notes.example");
      expect(patched?.source).toBe("curated");
      expect(patched?.items.map((i) => i.title)).toEqual([
        "Hotfix the import",
        "Curated feature",
        "Load listings faster",
      ]);
    } finally {
      fetchMock.mockRestore();
      clearReleaseNotesCache();
    }
  });

  it("reads an earlier release's notes from the archive, and lists the releases that have some", async () => {
    const files: Record<string, string> = {
      "/release-notes/latest-release-notes.json": JSON.stringify({
        version: "1.2.0",
        title: "Latest title",
        items: [{ type: "feature", title: "Curated feature" }],
      }),
      "/release-notes/archive/1.1.0.json": JSON.stringify({
        version: "1.1.0",
        title: "Archived title",
        items: [{ type: "feature", title: "Archived feature", images: [{ src: "screenshots/1.1.0-shot.webp" }] }],
      }),
      // Named for one release but holding another's, so it's never shown as the one it's named for.
      "/release-notes/archive/1.1.1.json": JSON.stringify({
        version: "1.1.0",
        items: [{ type: "fix", title: "Wrong" }],
      }),
      "/backend/CHANGELOG.md": BACKEND_CHANGELOG,
      "/frontend/CHANGELOG.md": FRONTEND_CHANGELOG,
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const body = files[new URL(String(input)).pathname];
      return new Response(body ?? "", { status: body ? 200 : 404 });
    });
    try {
      clearReleaseNotesCache();
      const latest = await getReleaseNotes({ version: "1.2.0" }, "https://notes.example");
      expect(latest?.earlier).toEqual([{ version: "1.1.0", title: "Archived title" }]);

      const archived = await getReleaseNotes({ version: "1.1.0" }, "https://notes.example");
      expect(archived).toMatchObject({ source: "curated", version: "1.1.0", title: "Archived title", earlier: [] });
      // Its pictures are where they were when it was the latest file.
      expect(archived?.items[0].images[0].url).toBe("https://notes.example/release-notes/screenshots/1.1.0-shot.webp");

      // A release without notes of its own comes from the changelog, with the earlier ones still offered.
      const patch = await getReleaseNotes({ version: "1.1.1" }, "https://notes.example");
      expect(patch?.source).toBe("changelog");
      expect(patch?.earlier.map((release) => release.version)).toEqual(["1.1.0"]);

      // A hotfix shows the notes of the release it fixes, which aren't offered again beside them.
      const hotfix = await getReleaseNotes({ version: "1.2.1" }, "https://notes.example");
      expect(hotfix?.title).toBe("Latest title");
      expect(hotfix?.earlier.map((release) => release.version)).toEqual(["1.1.0"]);

      // A release whose notes aren't written yet offers the latest file's among the earlier ones.
      const next = await getReleaseNotes({ version: "1.3.0" }, "https://notes.example");
      expect(next?.earlier.map((release) => release.version)).toEqual(["1.2.0", "1.1.0"]);
    } finally {
      fetchMock.mockRestore();
      clearReleaseNotesCache();
    }
  });

  it("resolves curated screenshots against the file and drops unsafe ones", () => {
    const notes = parseCuratedNotes(
      {
        version: "1.2.0",
        items: [
          {
            type: "feature",
            title: "Accents",
            images: [
              { src: "screenshots/accent.png", caption: "Graphite" },
              { src: "https://example.com/a.png" },
              { src: "javascript:alert(1)" },
            ],
          },
          { type: "fix", title: "A fix", highlight: true, code: "claude mcp add thingport" },
        ],
      },
      "https://raw.example.com/repo/main/release-notes/latest-release-notes.json",
    );
    expect(notes?.items[0].images).toEqual([
      { url: "https://raw.example.com/repo/main/release-notes/screenshots/accent.png", caption: "Graphite" },
      { url: "https://example.com/a.png", caption: null },
    ]);
    expect(notes?.items[1]).toMatchObject({ highlight: true, code: "claude mcp add thingport" });
    expect(notes?.items[0]).toMatchObject({ highlight: false, code: null });
    expect(parseCuratedNotes({ version: "next", items: [] }, "https://x.example/a.json")).toBeNull();
  });

  it("thanks each GitHub user the notes name once, leaving out names that aren't usernames", () => {
    const parse = (contributors?: unknown) =>
      parseCuratedNotes(
        { version: "1.7.0", contributors, items: [{ type: "fix", title: "A fix" }] },
        "https://x.example/a.json",
      );
    const names = ["WEBzaytsev", " SeoliteQ ", "webzaytsev", "@someone", "two words", "-dash", "a--b", "x".repeat(40)];
    expect(parse(names)?.contributors).toEqual(["WEBzaytsev", "SeoliteQ"]);
    expect(parse()?.contributors).toEqual([]);
  });

  it("takes the release's video, and leaves out one that doesn't parse rather than the notes", () => {
    const parse = (video?: unknown) =>
      parseCuratedNotes(
        { version: "1.9.0", video, items: [{ type: "fix", title: "A fix" }] },
        "https://raw.example.com/repo/main/release-notes/latest-release-notes.json",
      );
    expect(
      parse({ youtube: " 8g-JoWckL2Y ", title: "What's new", length: "2:51", poster: "screenshots/1.9.0-video.webp" })
        ?.video,
    ).toEqual({
      youtube_id: "8g-JoWckL2Y",
      title: "What's new",
      length: "2:51",
      poster_url: "https://raw.example.com/repo/main/release-notes/screenshots/1.9.0-video.webp",
    });
    expect(parse({ youtube: "8g-JoWckL2Y", length: "1:02:03", poster: "javascript:alert(1)" })?.video).toEqual({
      youtube_id: "8g-JoWckL2Y",
      title: null,
      length: "1:02:03",
      poster_url: null,
    });
    for (const bad of [{ youtube: "https://youtu.be/8g-JoWckL2Y" }, { youtube: "8g-JoWckL2Y", length: "soon" }, "x"]) {
      const notes = parse(bad);
      expect(notes?.video).toBeNull();
      expect(notes?.items).toHaveLength(1);
    }
    expect(parse()?.video).toBeNull();
  });

  it("takes the release's seasonal decor, and leaves out one it doesn't draw rather than the notes", () => {
    const parse = (decor?: unknown) =>
      parseCuratedNotes(
        { version: "1.10.0", decor, items: [{ type: "fix", title: "A fix" }] },
        "https://x.example/a.json",
      );
    expect(parse("winter")?.decor).toBe("winter");
    for (const other of ["fireworks", 3, { kind: "winter" }]) {
      const notes = parse(other);
      expect(notes?.decor).toBeNull();
      expect(notes?.items).toHaveLength(1);
    }
    expect(parse()?.decor).toBeNull();
  });

  it("previews a checkout's latest notes, read afresh at their own version, with its pictures served", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
    const write = (file: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), body);
    };
    const draft = (title: string) =>
      JSON.stringify({
        version: "1.3.0",
        title,
        items: [
          {
            type: "feature",
            title: "Curated feature",
            images: [{ src: "screenshots/1.3.0 shot.webp" }, { src: "../backend/CHANGELOG.md" }],
          },
        ],
      });
    write("release-notes/latest-release-notes.json", draft("Draft"));
    write("release-notes/screenshots/1.3.0 shot.webp", "webp");
    write("backend/CHANGELOG.md", BACKEND_CHANGELOG);
    const base = pathToFileURL(root).href;
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(localReleaseNotesDir(base)).toBe(path.join(root, "release-notes"));
      expect(localReleaseNotesDir("https://notes.example")).toBeNull();

      // Whatever version package.json names: it's bumped only by the release.
      const notes = await getReleaseNotes({}, base);
      expect(notes).toMatchObject({ source: "curated", version: "1.3.0", title: "Draft" });
      // A picture outside the release-notes folder isn't served, so it's left out.
      const shot = "/api/release-notes/files/screenshots/1.3.0%20shot.webp";
      expect(notes?.items[0].images).toEqual([{ url: shot, caption: null }]);

      write("release-notes/latest-release-notes.json", draft("Edited"));
      expect((await getReleaseNotes({}, base))?.title).toBe("Edited");
      // Asking for a version still gets that version's.
      expect(await getReleaseNotes({ version: "1.2.0" }, base)).toMatchObject({
        version: "1.2.0",
        source: "changelog",
      });
      expect(fetchMock).not.toHaveBeenCalled();

      const app = express().use("/api", localFilesRouter(path.join(root, "release-notes")));
      const served = await request(app).get(shot);
      expect(served.status).toBe(200);
      expect(served.headers["content-type"]).toMatch(/^image\/webp/);
      expect((await request(app).get("/api/release-notes/files/%2e%2e/backend/CHANGELOG.md")).status).toBe(404);
      expect((await request(app).get("/api/release-notes/files/screenshots/missing.webp")).status).toBe(404);

      // A draft that doesn't parse says why, as the dialog quietly falls back to the changelog.
      write(
        "release-notes/latest-release-notes.json",
        JSON.stringify({ version: "1.3.0", items: [{ type: "feature" }] }),
      );
      expect((await getReleaseNotes({}, base))?.source).not.toBe("curated");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("items.0.title"));
    } finally {
      fetchMock.mockRestore();
      warn.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("version update notification", () => {
  const app = createApp();
  const run = Date.now();
  let user: { id: string; token: string };
  const updates = () => prisma.notification.findMany({ where: { userId: user.id, type: "system" } });
  const VERSION_KEYS = ["last_run_version", "last_announced_version"];
  const ranBefore = (version: string) =>
    prisma.$transaction(
      VERSION_KEYS.map((key) =>
        prisma.setting.upsert({ where: { key }, create: { key, value: version }, update: { value: version } }),
      ),
    );
  // Never reaches the network: the quiet list is given, each entry quiet from its own x.y.0 as the file's are.
  const announce = (version: string, quiet: string[] = []) =>
    announceVersionUpdate(version, new Date(), async (v, since) => {
      if (!quiet.includes(v)) return false;
      const from = `${v.split(".").slice(0, 2).join(".")}.0`;
      return from === v || (since !== null && compareVersions(since, from) >= 0);
    });

  beforeAll(async () => {
    const email = `release-notes-${run}@example.com`;
    const res = await request(app).post("/api/register").send({ displayName: "R", email, password: "password123" });
    const login = await request(app).post("/api/login").send({ email, password: "password123" });
    user = { id: res.body.user.id as string, token: login.body.token as string };
  });

  // An announcement goes to every user in the shared test database, not only this file's.
  const clearAnnouncements = () =>
    prisma.notification.deleteMany({ where: { type: "system", internalPath: { startsWith: "?whats-new=" } } });

  beforeEach(async () => {
    await prisma.notification.deleteMany({ where: { userId: user.id } });
    await prisma.setting.deleteMany({ where: { key: { in: VERSION_KEYS } } });
  });

  afterEach(clearAnnouncements);

  afterAll(async () => {
    await prisma.setting.deleteMany({ where: { key: { in: VERSION_KEYS } } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });

  it("tells users once when a newer version starts, but not on a restart or a downgrade", async () => {
    await ranBefore("1.1.0");
    expect(await announce("1.2.0")).toBe(true);
    const [notification] = await updates();
    expect(notification.internalPath).toBe("?whats-new=1.2.0&since=1.1.0");

    expect(await announce("1.2.0")).toBe(false);
    expect(await announce("1.1.5")).toBe(false);
    expect(await updates()).toHaveLength(1);
  });

  it("tells existing users when the version that ran before isn't known", async () => {
    expect(await announce("1.2.0")).toBe(true);
    expect((await updates())[0].internalPath).toBe("?whats-new=1.2.0");
  });

  it("doesn't announce a version again after going down from it and back up", async () => {
    await ranBefore("1.1.0");
    expect(await announce("1.2.0")).toBe(true);
    expect(await announce("1.1.0")).toBe(false);
    expect(await announce("1.2.0")).toBe(false);
    expect(await updates()).toHaveLength(1);
  });

  it("notifies once when two processes start on the new version together", async () => {
    await ranBefore("1.1.0");
    const results = await Promise.all([announce("1.2.0"), announce("1.2.0")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await updates()).toHaveLength(1);
  });

  it("skips a quiet release, and covers it in the next announcement's notes", async () => {
    await ranBefore("1.2.0");
    expect(await announce("1.2.1", ["1.2.1"])).toBe(false);
    // A restart doesn't announce it even when the quiet list can't be read.
    expect(await announce("1.2.1")).toBe(false);
    expect(await updates()).toHaveLength(0);

    expect(await announce("1.3.0")).toBe(true);
    expect((await updates())[0].internalPath).toBe("?whats-new=1.3.0&since=1.2.0");
  });

  it("still announces a quiet hotfix to whoever hasn't seen the release it fixes", async () => {
    // 1.2.0 -> 1.2.1: they already read 1.2.0's notes, so the hotfix is silent.
    await ranBefore("1.2.0");
    expect(await announce("1.2.1", ["1.2.1"])).toBe(false);
    expect(await updates()).toHaveLength(0);

    // 1.1.0 -> 1.2.1 straight: 1.2.0's notes would be lost, so they are told, and What's new starts at 1.1.0.
    await ranBefore("1.1.0");
    expect(await announce("1.2.1", ["1.2.1"])).toBe(true);
    expect((await updates())[0].internalPath).toBe("?whats-new=1.2.1&since=1.1.0");
  });

  it("reads quiet releases from the repo file, and treats an unreadable one as not quiet", async () => {
    let body: string | null = JSON.stringify({ versions: ["1.2.1", 7] });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(body ?? "", { status: body === null ? 404 : 200 }));
    try {
      clearReleaseNotesCache();
      // Quiet for an instance already on 1.2.0, told to anyone further back, and for a version not listed at all.
      expect(await isQuietRelease("1.2.1", "1.2.0", "https://notes.example")).toBe(true);
      expect(await isQuietRelease("1.2.1", "1.2.5", "https://notes.example")).toBe(true);
      expect(await isQuietRelease("1.2.1", "1.1.0", "https://notes.example")).toBe(false);
      expect(await isQuietRelease("1.2.1", null, "https://notes.example")).toBe(false);
      expect(await isQuietRelease("1.3.0", "1.2.1", "https://notes.example")).toBe(false);
      // An explicit quietFrom, and a version that is its own line's first release, are quiet for everyone.
      body = JSON.stringify({ versions: [{ version: "1.2.1", quietFrom: "1.2.1" }, "1.4.0"] });
      clearReleaseNotesCache();
      expect(await isQuietRelease("1.2.1", "1.0.0", "https://notes.example")).toBe(true);
      expect(await isQuietRelease("1.4.0", "1.0.0", "https://notes.example")).toBe(true);
      body = "not json";
      clearReleaseNotesCache();
      expect(await isQuietRelease("1.2.1", "1.2.0", "https://notes.example")).toBe(false);
      body = null;
      clearReleaseNotesCache();
      expect(await isQuietRelease("1.2.1", "1.2.0", "https://notes.example")).toBe(false);
      expect(await isQuietRelease("1.2.1", "1.2.0", "")).toBe(false);
    } finally {
      fetchMock.mockRestore();
      clearReleaseNotesCache();
    }
  });
});
