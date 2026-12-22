import { prisma } from "../../db";
import type { BackupErrorCode } from "./errors";

export const BACKUP_SCHEDULES = ["off", "daily", "weekly"] as const;
export const BACKUP_KEEP_OPTIONS = [3, 7, 14, 30] as const;

/** When automatic backups run. The time is the admin's: a container's own clock is most often on UTC. */
export type BackupSettings = {
  schedule: (typeof BACKUP_SCHEDULES)[number];
  /** "HH:MM", in `timeZone`. */
  time: string;
  /** For weekly ones: 0 for Sunday to 6. */
  weekday: number;
  timeZone: string;
  /** How many automatic ones are kept. */
  keep: number;
  /** Off: backups go straight to the places set for them, and none stays on this server (away.ts). */
  keepHere: boolean;
};

const SETTINGS_KEY = "backup_settings";
const STATE_KEY = "backup_state";

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  schedule: "off",
  time: "03:00",
  weekday: 0,
  timeZone: "UTC",
  keep: 7,
  keepHere: true,
};

export function isTimeZone(name: string): boolean {
  try {
    Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export async function readBackupSettings(): Promise<BackupSettings> {
  const row = await prisma.setting.findUnique({ where: { key: SETTINGS_KEY } });
  return { ...DEFAULT_BACKUP_SETTINGS, ...(row?.value as Partial<BackupSettings> | undefined) };
}

export async function keepHereWithoutPlaces(): Promise<void> {
  const row = await prisma.setting.findUnique({ where: { key: SETTINGS_KEY } });
  if ((row?.value as Partial<BackupSettings> | undefined)?.keepHere !== false) return;
  const value = { ...(await readBackupSettings()), keepHere: true };
  await prisma.setting.update({ where: { key: SETTINGS_KEY }, data: { value } });
}

export type BackupFailure = { code: BackupErrorCode; message: string; at: string };

/** What the scheduler and the page remember between backups: the day an automatic one was last due and dealt with, and
 *  the last failure, until a backup succeeds. */
export type BackupState = { slot: string | null; error: BackupFailure | null };

export async function readBackupState(): Promise<BackupState> {
  const row = await prisma.setting.findUnique({ where: { key: STATE_KEY } });
  return { slot: null, error: null, ...(row?.value as Partial<BackupState> | undefined) };
}

async function saveState(patch: Partial<BackupState>): Promise<void> {
  const value = { ...(await readBackupState()), ...patch };
  await prisma.setting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } });
}

export const saveBackupError = (error: BackupFailure | null): Promise<void> => saveState({ error });
export const saveBackupSlot = (slot: string): Promise<void> => saveState({ slot });

/** Saves the settings. The slot they last had is taken as dealt with, so a change never starts a backup at once. */
export async function saveBackupSettings(settings: BackupSettings, slot: string): Promise<void> {
  const value = { ...settings };
  await prisma.setting.upsert({
    where: { key: SETTINGS_KEY },
    create: { key: SETTINGS_KEY, value },
    update: { value },
  });
  await saveBackupSlot(slot);
}
