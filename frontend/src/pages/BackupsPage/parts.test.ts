import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { type Backup, BackupApiError, type BackupProgress, type BackupSettings } from "../../api/backups";
import { errorText, madeSince, progressText, requestCode, scheduleText, settingsToSave, weekdayName } from "./parts";

// Answers the key's end and its values, so what's asked for shows.
const t = ((key: string, values?: object) =>
  [key.replace("adminSettings.backups.", ""), ...Object.values(values ?? {})].join("|")) as unknown as TFunction;

const settings: BackupSettings = {
  schedule: "daily",
  time: "03:05",
  weekday: 1,
  time_zone: "Europe/Vilnius",
  keep: 7,
  keep_here: true,
};
const progress: BackupProgress = { step: "files", files: 1200, total_files: 4800, bytes: 0, total_bytes: 0 };

describe("the backup schedule in words", () => {
  it("says the time, and the day for a weekly one", () => {
    expect(scheduleText(t, settings, "lt", "Europe/Vilnius")).toBe("auto.dailyAt|03:05");
    const weekly = scheduleText(t, { ...settings, schedule: "weekly" }, "de", "Europe/Vilnius");
    expect(weekly).toBe("auto.weeklyAt|Montag|03:05");
  });

  it("names the time zone when it isn't this computer's", () => {
    expect(scheduleText(t, settings, "lt", "America/New_York")).toBe("auto.dailyAt|03:05 (Europe/Vilnius)");
  });

  it("counts weekdays from Sunday, as the server does", () => {
    expect([0, 6].map((day) => weekdayName(day, "en"))).toEqual(["Sunday", "Saturday"]);
  });
});

describe("the settings saved", () => {
  const here = "America/New_York";
  const zone = (saved: BackupSettings, draft: BackupSettings) => settingsToSave(saved, draft, here).time_zone;

  it("keep their time zone when only how many are kept changed", () => {
    expect(zone(settings, { ...settings, keep: 30 })).toBe("Europe/Vilnius");
  });

  it("are in this computer's when the schedule is set or changed", () => {
    expect(zone(settings, { ...settings, time: "04:00" })).toBe(here);
    expect(zone(settings, { ...settings, schedule: "weekly" })).toBe(here);
    expect(zone({ ...settings, schedule: "off" }, settings)).toBe(here);
  });

  it("have a time even when it was cleared before turning them off", () => {
    expect(settingsToSave(settings, { ...settings, schedule: "off", time: "" }, here)).toMatchObject({
      schedule: "off",
      time: "03:05",
    });
  });
});

describe("the backup a page made", () => {
  const [older, made] = ["1", "2"].map((id) => ({ id }) as Backup);

  it("is the one that wasn't there before", () => {
    expect(madeSince([older], [made, older])).toBe(made);
    expect(madeSince([], [made])).toBe(made);
  });

  it("is none when it was cancelled elsewhere, rather than the one before", () => {
    expect(madeSince([older], [older])).toBeNull();
    expect(madeSince([], [])).toBeNull();
  });
});

describe("a running backup in words", () => {
  it("goes by size, as one big file takes as long as many small ones", () => {
    const shown = progressText(t, { ...progress, bytes: 1024 ** 3, total_bytes: 4 * 1024 ** 3 }, "en");
    expect(shown).toMatchObject({ share: 25, count: "running.count|1,200|4,800" });
    expect(shown.detail).toContain("running.bytes|1.0 GB|4.0 GB");
  });

  it("gives no share when there's no telling", () => {
    expect(progressText(t, progress, "en").share).toBeNull();
    expect(progressText(t, { ...progress, step: "database", bytes: 5, total_bytes: 5 }, "en")).toMatchObject({
      share: null,
      count: null,
    });
  });
});

describe("a backup's error in words", () => {
  it("translates the reasons it knows and falls back for the rest", () => {
    expect(errorText(t, "no_space")).toBe("errors.no_space");
    expect(errorText(t, "something_new")).toBe("errors.unexpected");
    expect(errorText(t, null)).toBe("errors.unexpected");
    expect(requestCode(new BackupApiError("Busy", "busy"))).toBe("busy");
    expect(requestCode(new TypeError("Failed to fetch"))).toBeNull();
  });
});
