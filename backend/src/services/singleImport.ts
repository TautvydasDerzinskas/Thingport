import { prisma } from "../db";
import { toPrintOut } from "../dto";
import { HttpError } from "../utils/fileUtils";
import { normalizeImportUrl } from "../utils/urlUtils";
import { createLog } from "./auditLog";
import { assertCanImportUrl, importPrintFromUrl, type ImportRequestBody } from "./importService";
import { withLinkAuth } from "../providers/registry";
import { notifySingleImport } from "./modelNotifications";
import { listedSize } from "./importSkipped";

// One link imported into one model, with the activity log and notification that go with it. Shared
// by POST /import and the MCP import_model tool, so both run the same checks and leave the same trail.

export type SingleImportBody = ImportRequestBody & {
  /** False for each model of a run the client drives itself; the run sends one summary at the end. */
  notify?: boolean;
};

/** The checks before an import starts: the stored MakerWorld cookie, a normalized public URL (never an
 *  internal address), a provider an admin hasn't turned off, and a category of the user's own. */
export async function prepareSingleImport<T extends SingleImportBody>(
  userId: string,
  body: T,
): Promise<{ url: string; body: T }> {
  const withCookie = await withLinkAuth(userId, body);
  const url = await normalizeImportUrl(withCookie.url);
  await assertCanImportUrl(userId, url);
  if (withCookie.category_id) {
    const owned = await prisma.category.count({ where: { id: withCookie.category_id, userId } });
    if (!owned) throw new HttpError(404, "Category not found");
  }
  return { url, body: withCookie };
}

export async function importAndDescribe(
  userId: string,
  url: string,
  body: SingleImportBody,
  options?: { keepGrabImports?: boolean },
) {
  let result;
  try {
    result = await importPrintFromUrl(userId, url, body, options);
  } catch (err) {
    if (body.notify !== false) {
      const error = err instanceof HttpError ? err.message : "Something went wrong on the server.";
      await notifySingleImport(userId, url, { error }).catch((e) => console.error("Import notification failed:", e));
    }
    throw err;
  }
  const { print, plates, author, previewImages } = result;
  const importOutcome = result.alreadyImported ? "already_imported" : result.profileAdded ? "profile_added" : "created";
  void createLog({ userId, action: "model_imported", targetId: print.id, details: { name: print.name, url } });
  if (body.notify !== false) {
    await notifySingleImport(
      userId,
      url,
      { printId: print.id, name: print.title || print.name, outcome: importOutcome },
      // Grab's second try of a Thing the first couldn't read (#470): the first's failure isn't how it ended.
      { replacesFailure: Boolean(body.thingiverse_thing) },
    ).catch((e) => console.error("Import notification failed:", e));
  }
  // Its files too, so a model that stands on a script or CAD file answers with it as its primary file.
  const files = await prisma.printFile.findMany({ where: { printId: print.id } });
  const preparedFile = print.preparedFileId ? (files.find((file) => file.id === print.preparedFileId) ?? null) : null;
  return {
    ...toPrintOut(print, plates, files, preparedFile, author, previewImages),
    import_outcome: importOutcome,
    // The site's other files it left out, and why: over the limit, a kind not kept, or one that didn't come.
    // A size by the same rule as a job's stored list, so the two never disagree.
    skipped_files: (result.skippedFiles ?? []).map(({ name, reason, size }) => ({
      name,
      reason,
      size: listedSize(size),
    })),
  };
}
