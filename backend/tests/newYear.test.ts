import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { badgeDef } from "../src/services/achievementCatalog";
import { claimNewYear, greetingYear, newYearSummary } from "../src/services/newYearService";
import {
  getAchievementSettings,
  setAchievementSettings,
  type AchievementSettings,
} from "../src/services/settingsService";

const app = createApp();
const stamp = Date.now();
let saved: AchievementSettings;
let count = 0;
let user: { id: string; token: string };

const auth = () => ({ Authorization: `Bearer ${user.token}` });

async function model(name: string, createdWith: string | null = null, userId = user.id) {
  return prisma.print.create({ data: { userId, name, nameNormalized: name.toLowerCase(), createdWith } });
}

const act = (kind: string, at: string, printId: string | null = null) =>
  prisma.activity.create({ data: { userId: user.id, kind, printId, createdAt: new Date(at) } });

async function register() {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: "Alex", email: `newyear-${count++}-${stamp}@example.com`, password: "password123" });
  return { id: res.body.user.id as string, token: res.body.token as string };
}

beforeAll(async () => {
  saved = await getAchievementSettings();
});
beforeEach(async () => {
  await setAchievementSettings({ enabled: true });
  user = await register();
});
afterAll(async () => {
  await setAchievementSettings(saved);
  await prisma.user.deleteMany({ where: { email: { startsWith: "newyear-", endsWith: `-${stamp}@example.com` } } });
});

describe("the year to greet with", () => {
  it("begins at the user's own midnight and ends with January", () => {
    const at = new Date("2026-12-31T12:00:00Z");
    expect(greetingYear("Pacific/Auckland", at)).toBe(2027);
    expect(greetingYear("Europe/Vilnius", at)).toBeNull();
    expect(greetingYear("Europe/Vilnius", new Date("2026-12-31T22:00:00Z"))).toBe(2027);
    expect(greetingYear("America/New_York", new Date("2027-02-01T04:00:00Z"))).toBe(2027);
    expect(greetingYear("UTC", new Date("2027-02-01T04:00:00Z"))).toBeNull();
    expect(greetingYear("UTC", new Date("2028-01-01T00:00:00Z"))).toBe(2028);
  });
});

describe("the summary", () => {
  it("counts the past year in the user's time zone, each model once", async () => {
    const [uploaded, tool, studio] = [await model("Up"), await model("Tool", "tool"), await model("Studio", "studio")];
    await act("import", "2026-05-01T10:00:00Z");
    await act("import", "2026-06-01T10:00:00Z");
    await act("upload", "2026-05-01T10:00:00Z", uploaded.id);
    await act("upload", "2026-05-01T10:00:00Z", tool.id);
    await act("upload", "2026-05-01T10:00:00Z", studio.id);
    // 2027 already in Vilnius, still 2026 in New York.
    await act("import", "2026-12-31T23:00:00Z");
    await act("import", "2025-06-01T10:00:00Z");
    expect(await newYearSummary(user.id, 2027, "Europe/Vilnius")).toMatchObject({
      imported: 2,
      uploaded: 1,
      created: 2,
    });
    expect(await newYearSummary(user.id, 2027, "America/New_York")).toMatchObject({ imported: 3 });
  });

  it("names their most downloaded model of the year, of those still in their library", async () => {
    const other = await register();
    const [favourite, second] = [await model("Vase"), await model("Hook")];
    const theirs = await model("Not mine", null, other.id);
    for (const day of ["01", "02"]) await act("download", `2026-11-${day}T10:00:00Z`, favourite.id);
    await act("download", "2026-11-03T10:00:00Z", second.id);
    for (const day of ["01", "02", "03"]) await act("download", `2025-11-${day}T10:00:00Z`, second.id);
    for (const day of ["01", "02", "03"]) await act("download", `2026-11-${day}T10:00:00Z`, theirs.id);
    for (const day of ["01", "02", "03"]) await act("download", `2026-11-${day}T10:00:00Z`, "deleted");
    const { topDownload } = await newYearSummary(user.id, 2027, "UTC");
    expect(topDownload).toMatchObject({ model: { id: favourite.id, name: "Vase" }, downloads: 2 });
  });

  it("is empty for someone who did nothing", async () => {
    expect(await newYearSummary(user.id, 2027, "UTC")).toEqual({
      year: 2027,
      imported: 0,
      uploaded: 0,
      created: 0,
      topDownload: null,
      badge: false,
    });
  });
});

describe("the greeting", () => {
  it("is given once a year, with one notification and the year's badge", async () => {
    const claims = await Promise.all([1, 2, 3].map(() => claimNewYear(user.id, 2027)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const notifications = await prisma.notification.findMany({ where: { userId: user.id, type: "celebration" } });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      message: { key: "newYear", values: { year: 2027 } },
      internalPath: "?new-year=2027",
    });
    expect((await newYearSummary(user.id, 2027, "UTC")).badge).toBe(true);
    expect(await claimNewYear(user.id, 2028)).toBe(true);

    const own = await request(app).get("/api/me/achievements").set(auth());
    expect(own.body.map((item: { id: string }) => item.id).toSorted()).toEqual(["new-year:2027", "new-year:2028"]);
    expect(own.body[0]).toMatchObject({ tier: 0, count: null, next: null, seen: true });
    // The window shows the badge, so the watcher has nothing to toast.
    expect((await request(app).get("/api/me/achievements?unseen=1").set(auth())).body).toEqual([]);
  });

  it("gives no badge while achievements are off", async () => {
    await setAchievementSettings({ enabled: false });
    expect(await claimNewYear(user.id, 2027)).toBe(true);
    expect(await prisma.userAchievement.count({ where: { userId: user.id } })).toBe(0);
    expect((await newYearSummary(user.id, 2027, "UTC")).badge).toBe(false);
  });

  it("is asked for on a visit in January, and reopens by year", async () => {
    // Only the clock: the database and the server keep their timers.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-31T22:30:00Z") });
    onTestFinished(() => void vi.useRealTimers());
    // Signed in by this clock, so the session is a fresh one.
    user = await register();
    const ask = async (tz?: string) => {
      const res = await request(app).post("/api/me/new-year").set(auth()).send({ tz });
      expect(res.status).toBe(200);
      return res.body.greeting;
    };
    // February already in Vilnius, still January in UTC, which is what no time zone means.
    expect(await ask("Europe/Vilnius")).toBeNull();
    expect(await ask()).toMatchObject({ year: 2027, imported: 0, badge: true });
    expect(await ask()).toBeNull();

    const again = await request(app).get("/api/me/new-year/2027?tz=Nowhere/Real").set(auth());
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ year: 2027, imported: 0, top_download: null });
    for (const bad of ["2026", "9999", "1e3", "abcd"])
      expect((await request(app).get(`/api/me/new-year/${bad}`).set(auth())).status).toBe(404);
    expect((await request(app).get("/api/me/new-year/2027")).status).toBe(401);
  });
});

describe("a year's badge", () => {
  it("is known for every year from the first", () => {
    expect(badgeDef("new-year:2027")).toBeDefined();
    expect(badgeDef("new-year:2041")).toBeDefined();
    for (const id of ["new-year:2026", "new-year:20270", "new-year:"]) expect(badgeDef(id)).toBeUndefined();
  });
});
