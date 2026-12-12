import { prisma } from "../db";
import { createLogger } from "../logger";
import { HttpError } from "../utils/fileUtils";
import { createLog } from "./auditLog";
import { createNotification } from "./notificationService";
import { deleteSupportingFile } from "./printFileService";
import { missingSupportingIds } from "./missingFilesService";
import { removeMissingSupportingFiles, restoreMissingSiteFiles } from "./siteFilesRestore";

// What an admin does to one supporting file from the storage browser, whoever's model it's in: the owner's own
// actions, run for them (the same checks, lane and journal), logged, and the owner told of what was done.

const log = createLogger("storage-file-actions");

/** "delete": the file and its entry; "restore": a missing file fetched again from the model's site; "forget": a missing
 *  file's entry. */
export const STORED_FILE_ACTIONS = ["delete", "restore", "forget"] as const;
export type StoredFileAction = (typeof STORED_FILE_ACTIONS)[number];

export type StoredFileOutcome = {
  /** Done: deleted, back, or its entry gone. */
  done: boolean;
  /** A restore whose file comes with Thingport Grab's next visit to the site. */
  waiting: boolean;
  /** Why a restore didn't bring it, as the site said. */
  reason: string | null;
};

const TOLD: Record<StoredFileAction, { title: string; key: string }> = {
  delete: { title: "deleted", key: "storedFileDeleted" },
  forget: { title: "removed the entry of", key: "storedEntryRemoved" },
  restore: { title: "restored", key: "storedFileRestored" },
};

export async function actOnStoredFile(
  adminId: string,
  printId: string,
  fileId: string,
  action: StoredFileAction,
): Promise<StoredFileOutcome> {
  const file = await prisma.printFile.findFirst({
    where: { id: fileId, printId, role: "SUPPORTING" },
    select: {
      id: true,
      role: true,
      storagePath: true,
      filename: true,
      print: { select: { userId: true, name: true } },
    },
  });
  if (!file) throw new HttpError(404, "Not found");
  const owner = file.print.userId;
  const outcome: StoredFileOutcome = { done: false, waiting: false, reason: null };
  if (action === "delete") {
    await deleteSupportingFile(owner, printId, fileId);
    outcome.done = true;
  } else if (action === "forget") {
    const removed = await removeMissingSupportingFiles(owner, printId, [fileId]);
    // Only a file that's gone loses its entry, and a plate-less model keeps the last it stands on.
    if (!removed.length) {
      if ((await missingSupportingIds([file])).has(fileId)) {
        throw new HttpError(409, "The model stands on this file, so its entry stays", "last_stand_alone_file");
      }
      throw new HttpError(409, "The file is there, so its entry stays", "not_missing");
    }
    outcome.done = true;
  } else {
    const { restored, left, waiting } = await restoreMissingSiteFiles(owner, printId, [fileId]);
    outcome.done = restored.includes(fileId);
    outcome.waiting = Boolean(waiting);
    outcome.reason = outcome.done ? null : (left[0]?.reason ?? null);
  }
  await createLog({
    userId: adminId,
    action: "storage_file_changed",
    targetId: printId,
    details: { action, file: file.filename, model: file.print.name, owner, ...outcome },
  });
  if (owner !== adminId && outcome.done) {
    const told = TOLD[action];
    await createNotification(owner, {
      type: "general",
      title: `An admin ${told.title} ${file.filename} ${action === "restore" ? "to" : "from"} ${file.print.name}`,
      message: { key: told.key, values: { name: file.filename, model: file.print.name } },
    }).catch((error: unknown) => log.warn("couldn't tell an owner their file went", { owner, error }));
  }
  return outcome;
}
