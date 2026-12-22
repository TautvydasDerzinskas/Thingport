import { createLogger } from "../../logger";
import { startDetached } from "../../modelFiles/lane";
import { migrationBusy } from "../migrate/busy";
import { clearHere } from "./away";
import { backupBusy } from "./busy";
import { startCopies } from "./copies";
import { startBackup } from "./runs";
import {
  type BackupSettings,
  readBackupSettings,
  readBackupState,
  saveBackupSettings,
  saveBackupSlot,
} from "./settings";

const log = createLogger("backup");
const TICK_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The day, "YYYY-MM-DD" in the settings' time zone, whose backup was last due at `now`: today once its time has come,
 *  else the day before, and for a weekly one the last such weekday. Days rather than moments, so a clock put forward
 *  or back neither skips a backup nor makes two. */
export function dueSlot(
  settings: Pick<BackupSettings, "schedule" | "time" | "weekday" | "timeZone">,
  now: Date,
): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: settings.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  // Counted in UTC, where every day is as long as the next.
  let day = Date.parse(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  if (`${parts.hour}:${parts.minute}` < settings.time) day -= DAY_MS;
  if (settings.schedule === "weekly") day -= ((new Date(day).getUTCDay() - settings.weekday + 7) % 7) * DAY_MS;
  return new Date(day).toISOString().slice(0, 10);
}

export async function changeBackupSettings(settings: BackupSettings, now = new Date()): Promise<void> {
  await saveBackupSettings(settings, dueSlot(settings, now));
}

/** Starts an automatic backup when one is due: also one missed while the server was off. While something else is
 *  running it stays due, and is started a minute after that ends. True when it started one. */
export async function backupTick(now = new Date()): Promise<boolean> {
  const settings = await readBackupSettings();
  if (settings.schedule === "off") return false;
  const slot = dueSlot(settings, now);
  const { slot: last } = await readBackupState();
  if ((last !== null && slot <= last) || backupBusy() || migrationBusy()) return false;
  // Saved before it's made, as one that fails is told to the admins, not tried again every minute; but only once it's
  // sure to run, or a deletion that got in first would use the day up.
  startBackup(null, () => saveBackupSlot(slot));
  return true;
}

export function startBackupScheduler(): void {
  let ticking = false;
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    startDetached("backup schedule", async () => {
      // Ones a stop cut off, or that failed a while ago.
      startCopies();
      try {
        // Copied to every place by now. A backup that's due doesn't wait for one that can't be deleted.
        await clearHere().catch((err: unknown) => log.warn("couldn't clear backups kept here", { error: err }));
        await backupTick();
      } catch (err) {
        log.warn("couldn't check whether a backup is due", { error: err });
      } finally {
        ticking = false;
      }
    });
  }, TICK_MS).unref();
}
