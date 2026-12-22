// Files on their way into a model are staged on the storage disk itself (STORAGE/.staging), so placing one is a rename
// on the same disk rather than a copy (Staging 1). Each process stages in a folder named by its boot, so what a crash
// or a cut request leaves there goes at the next start (Staging 2). Nothing that reads storage looks inside it
// (Staging 4).

import { randomBytes } from "node:crypto";
import path from "node:path";
import { STORAGE } from "../config";
import { listFolder, makeFolder, removeTree } from "./storageFs";

/** Storage's own folders, which hold no model's files: staging, Migrate's uploads and runs, and the backups while they
 *  have no folder of their own. */
export const STAGING_FOLDER = ".staging";
export const MIGRATE_FOLDER = ".migrate";
export const BACKUPS_FOLDER = ".backups";
/** Where a restore keeps its files until they take their places (services/backup/restoreFiles.ts). */
export const RESTORE_FOLDER = ".restore";
const INTERNAL = new Set([STAGING_FOLDER, MIGRATE_FOLDER, BACKUPS_FOLDER, RESTORE_FOLDER]);

export const STAGING = path.join(STORAGE, STAGING_FOLDER);

/** This process, among the ones that have used this storage folder: its staging folder and its operations carry it. */
export const BOOT_ID = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;

const bootFolder = path.join(STAGING, BOOT_ID);
let made: Promise<void> | null = null;

/** This boot's staging folder, made once. */
export function bootStaging(): Promise<string> {
  made ??= makeFolder(bootFolder).catch((err: unknown) => {
    made = null;
    throw err;
  });
  return made.then(() => bootFolder);
}

/** A path for one staged file, named for its purpose: its maker removes it once done with it. */
export async function stagingPath(purpose: string, suffix = ""): Promise<string> {
  return path.join(await bootStaging(), `${purpose}-${randomBytes(8).toString("hex")}${suffix}`);
}

/** A staging folder of its own, for a caller with several files: it removes the folder once done with them. */
export async function stagingDir(purpose: string): Promise<string> {
  const dir = await stagingPath(purpose);
  await makeFolder(dir);
  return dir;
}

/** At start-up: the staging folders other boots left, crashed or cut short. Nothing in them is any model's. */
export async function disposeOtherBoots(): Promise<void> {
  for (const name of await listFolder(STAGING)) {
    if (name !== BOOT_ID) await removeTree(path.join(STAGING, name));
  }
}

/** Whether a path relative to STORAGE is in one of storage's own folders, which no reader of models' files lists. */
export function isInternalPath(relative: string): boolean {
  return INTERNAL.has(relative.split(/[\\/]/)[0]);
}
