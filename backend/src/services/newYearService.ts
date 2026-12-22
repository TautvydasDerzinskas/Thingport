import { prisma } from "../db";
import { getAchievementSettings } from "./settingsService";
import { FIRST_NEW_YEAR, newYearBadge } from "./achievementCatalog";
import { grantNewYearBadge } from "./achievementService";
import { MODEL_SUMMARY_SELECT, toModelSummary, type DashboardModel } from "./dashboardService";
import { createNotification } from "./notificationService";

// The New Year greeting: on someone's first visit in January, by their own clock, the app opens a window with what
// they did in the year that ended. It's given once a year: the receipt that says so is written with the notification
// that opens it again and, while achievements are on, the year's badge.

export type NewYearSummary = {
  /** The year that began; the counts are of the one before it. */
  year: number;
  imported: number;
  /** Uploads, without the models a tool or Studio made, which come in as uploads. */
  uploaded: number;
  /** Models made with a tool or in Studio. */
  created: number;
  topDownload: { model: DashboardModel; downloads: number } | null;
  /** They have the year's badge, and achievements are on. */
  badge: boolean;
};

/** The year to greet someone in `tz` with, or null outside January: by February it's old news. */
export function greetingYear(tz: string, now = new Date()): number | null {
  const parts = new Intl.DateTimeFormat("en", { timeZone: tz, year: "numeric", month: "numeric" }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  return part("month") === 1 && part("year") >= FIRST_NEW_YEAR ? part("year") : null;
}

/** What `userId` did in the year before `year`, its days taken in `tz`. */
export async function newYearSummary(userId: string, year: number, tz: string): Promise<NewYearSummary> {
  const past = year - 1;
  const [[counts], [top], { enabled }, badge] = await Promise.all([
    prisma.$queryRaw<{ imported: number; uploaded: number; created: number }[]>`
      SELECT count(*) FILTER (WHERE a."kind" = 'import')::int AS imported,
             count(*) FILTER (WHERE a."kind" = 'upload' AND p."createdWith" IS NULL)::int AS uploaded,
             count(*) FILTER (WHERE a."kind" = 'upload' AND p."createdWith" IS NOT NULL)::int AS created
      FROM "Activity" a
      LEFT JOIN "Print" p ON p."id" = a."printId"
      WHERE a."userId" = ${userId}
        AND a."kind" IN ('import', 'upload')
        AND extract(year FROM (a."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}) = ${past}`,
    // One of their own that's still there, since the window links to it. The latest downloaded, of equals.
    prisma.$queryRaw<{ printId: string; downloads: number }[]>`
      SELECT p."id" AS "printId", count(*)::int AS downloads
      FROM "Activity" a
      JOIN "Print" p ON p."id" = a."printId" AND p."userId" = ${userId}
      WHERE a."userId" = ${userId}
        AND a."kind" = 'download'
        AND extract(year FROM (a."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}) = ${past}
      GROUP BY p."id"
      ORDER BY downloads DESC, max(a."createdAt") DESC, p."id"
      LIMIT 1`,
    getAchievementSettings(),
    prisma.userAchievement.findUnique({ where: { userId_badge: { userId, badge: newYearBadge(year) } } }),
  ]);
  const print = top && (await prisma.print.findUnique({ where: { id: top.printId }, select: MODEL_SUMMARY_SELECT }));
  return {
    year,
    ...counts,
    topDownload: print ? { model: toModelSummary(print), downloads: top.downloads } : null,
    badge: enabled && badge !== null,
  };
}

/** Greets `userId`, once a year however many tabs ask: true for the one that is to show it. */
export async function claimNewYear(userId: string, year: number): Promise<boolean> {
  const { enabled } = await getAchievementSettings();
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.systemReceipt.createMany({
      data: [{ userId, systemId: `new-year-${year}` }],
      skipDuplicates: true,
    });
    if (!count) return false;
    if (enabled) await grantNewYearBadge(userId, year, tx);
    await createNotification(
      userId,
      {
        type: "celebration",
        title: `Happy New Year ${year}!`,
        message: { key: "newYear", values: { year } },
        internalPath: `?new-year=${year}`,
      },
      tx,
    );
    return true;
  });
}
