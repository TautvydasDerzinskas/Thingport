import type { GrabImport } from "@prisma/client";
import { prisma } from "../../db";
import { createNotification } from "../../services/notificationService";
import { findOrCreateCollectionByName } from "../../services/collectionService";
import type { ListImportBody } from "../types";
import {
  makeronlineDownloadPlan,
  makeronlineModelUrl,
  parseMakeronlineModelUrl,
  resolveMakeronlineModel,
  type MakeronlineDownloadRequest,
  type MakeronlineProfileScope,
} from "./api";
import { HttpError } from "../../utils/fileUtils";
import { MANIFESTS } from "../index.generated";
import { siteHost } from "../names";
import { getSiteFilesLimit, siteFilesLimitBytes } from "../../services/settingsService";

// Imports waiting for Thingport Grab. MakerOnline hands out download links only to a page its anti-bot script runs on,
// so an import that starts anywhere else (the app, the import queue, a sync) is parked here. Grab, on the next
// makeronline.com page it sees, asks for the list, gets each one's files signed there and imports it; a model that
// keeps failing is dropped with a notification, so it isn't retried on every visit.

export const GRAB_IMPORT_MAX_ATTEMPTS = 3;

const NAME = MANIFESTS.makeronline.name;
/** Whose rows these are: GrabImport holds OwlCAD's waiting exports too. */
const NAME_ID = MANIFESTS.makeronline.id;
const SITE_HOST = siteHost(MANIFESTS.makeronline.id);

export type GrabImportOptions = {
  scope?: MakeronlineProfileScope;
  collectionId?: string | null;
  categoryId?: string | null;
  tags?: string[];
  notes?: string | null;
  /** The import's "Include supporting files" switch (Q11), for Grab to bring the model by; left out, Grab's own. */
  includeSupportingFiles?: boolean | null;
  /** A print profile the model has, named on the link queued: Grab's plan then asks for it, which the library has,
   *  rather than the one it would pick, which a re-import would add (a restore of the model's files). */
  profileId?: string | null;
  /** Queued by a restore of the model's missing site files: the visit brings those back and adds no plate, even where
   *  the profile named is gone from the site, or the model had none, and Grab's plan picks another. */
  restore?: boolean;
};

/** Parks a MakerOnline model for Grab. The same link again keeps one entry, with the newest options. */
export async function queueGrabImport(userId: string, link: string, options: GrabImportOptions = {}): Promise<void> {
  const parsed = parseMakeronlineModelUrl(link);
  if (!parsed) throw new HttpError(400, `Not a ${NAME} model link`);
  const url = options.profileId ? makeronlineModelUrl(parsed.modelId, options.profileId) : link;
  const data = {
    scope: options.scope ?? "url",
    collectionId: options.collectionId ?? null,
    categoryId: options.categoryId ?? null,
    tags: options.tags ?? [],
    notes: options.notes ?? null,
    includeSupportingFiles: options.includeSupportingFiles ?? null,
    // An import queued for the same model after a restore is an import again.
    siteFilesOnly: options.restore ?? false,
  };
  await prisma.grabImport.upsert({
    where: { userId_url: { userId, url } },
    create: { userId, provider: NAME_ID, url, ...data },
    update: { ...data, attempts: 0, lastError: null },
  });
}

/** The picked models of a list, parked for Grab and filed, once imported, into a collection named after the list. */
export async function queueGrabList(
  userId: string,
  title: string,
  body: ListImportBody,
): Promise<{ queued: number; collectionId: string }> {
  const collection = await findOrCreateCollectionByName(userId, title);
  for (const modelId of body.model_ids) {
    await queueGrabImport(userId, makeronlineModelUrl(modelId), {
      collectionId: collection.id,
      categoryId: body.category_id ?? null,
      tags: body.tags ?? [],
      notes: body.notes ?? null,
      includeSupportingFiles: body.include_supporting_files ?? null,
    });
  }
  await notifyGrabImportsQueued(userId, body.model_ids.length, {
    label: title,
    externalUrl: body.url,
    internalPath: `/models/collections/${collection.id}`,
  });
  return { queued: body.model_ids.length, collectionId: collection.id };
}

/** One heads-up for a batch just parked, so the user knows to open MakerOnline. */
export async function notifyGrabImportsQueued(
  userId: string,
  count: number,
  opts: { label?: string | null; externalUrl?: string | null; internalPath?: string | null } = {},
): Promise<void> {
  if (!count) return;
  const models = count === 1 ? `1 ${NAME} model waits` : `${count} ${NAME} models wait`;
  await createNotification(userId, {
    type: "import",
    title: `${models} for Thingport Grab${opts.label ? ` (${opts.label})` : ""}`,
    body:
      `${NAME} only gives its files to its own pages. Open ${SITE_HOST} in a browser with Thingport Grab and it ` +
      "imports them there.",
    externalUrl: opts.externalUrl ?? null,
    internalPath: opts.internalPath ?? null,
  });
}

export type GrabImportOut = {
  id: string;
  url: string;
  scope: string;
  collection_id: string | null;
  attempts: number;
  /** The import's switch, which Grab brings the model by; null where it was left to Grab. */
  include_supporting_files: boolean | null;
};

export async function listGrabImports(userId: string): Promise<GrabImportOut[]> {
  const rows = await prisma.grabImport.findMany({
    where: { userId, provider: NAME_ID },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    scope: row.scope,
    collection_id: row.collectionId,
    attempts: row.attempts,
    include_supporting_files: row.includeSupportingFiles,
  }));
}

export async function getGrabImport(userId: string, id: string): Promise<GrabImport> {
  const row = await prisma.grabImport.findFirst({ where: { id, userId, provider: NAME_ID } });
  if (!row) throw new HttpError(404, "This waiting import is gone -- it may have been imported already");
  return row;
}

/** Imported: nothing waits for this model any more, whichever way it came in. */
export async function clearGrabImports(userId: string, modelId: string): Promise<void> {
  const rows = await prisma.grabImport.findMany({
    where: { userId, provider: NAME_ID },
    select: { id: true, url: true },
  });
  const done = rows.filter((row) => parseMakeronlineModelUrl(row.url)?.modelId === modelId).map((row) => row.id);
  if (done.length) await prisma.grabImport.deleteMany({ where: { id: { in: done } } });
}

/** One waiting import done; others for the same model, under another link or with other options, still wait. */
export async function clearGrabImport(row: GrabImport): Promise<void> {
  await prisma.grabImport.deleteMany({ where: { id: row.id, userId: row.userId } });
}

/** A failed try. The last one drops the model and says why. */
export async function recordGrabImportFailure(row: GrabImport, error: string): Promise<void> {
  const attempts = row.attempts + 1;
  if (attempts < GRAB_IMPORT_MAX_ATTEMPTS) {
    await prisma.grabImport.update({ where: { id: row.id }, data: { attempts, lastError: error.slice(0, 1000) } });
    return;
  }
  await prisma.grabImport.delete({ where: { id: row.id } }).catch(() => undefined);
  await createNotification(row.userId, {
    type: "import",
    title: `Couldn't import a ${NAME} model`,
    body: `Thingport Grab tried ${attempts} times: ${error}`,
    externalUrl: row.url,
    internalPath: null,
  });
}

/** What Grab has to get signed for a model link: each picked print profile's 3MF, or the model's own files. `include`,
 *  the import's switch, from a Grab that signs the model's extras (Q11): on, while the admin's limit isn't Off, they're
 *  asked for too, and for a model the library has, only those of its kept site files that are gone; off, they're left
 *  out. Left out, the plan is as an older Grab knows it. */
export async function planMakeronlineDownloads(
  userId: string,
  url: string,
  scope: MakeronlineProfileScope,
  include?: boolean,
): Promise<{ title: string | null; requests: MakeronlineDownloadRequest[] }> {
  const parsed = parseMakeronlineModelUrl(url);
  if (!parsed) throw new HttpError(400, `Not a ${NAME} model link`);
  const resolved = await resolveMakeronlineModel(parsed.modelId);
  if (!resolved) throw new HttpError(404, `This ${NAME} model could not be found, or isn't public.`);
  const extras = include === undefined ? undefined : include && siteFilesLimitBytes(await getSiteFilesLimit()) > 0;
  const only = extras ? await missingSiteFilesOf(userId, parsed.modelId) : undefined;
  const requests = makeronlineDownloadPlan(parsed.modelId, resolved, scope, parsed.requestedProfileId, {
    extras,
    only: only ?? undefined,
  });
  if (!requests.length) throw new HttpError(400, `This ${NAME} model has no files Thingport can import.`);
  return { title: resolved.meta.title ?? null, requests };
}

/** Where on the site the kept site files of the library's copy of a model were (PrintFile.importedFrom), those whose
 *  files are gone; null for a model the library hasn't got. */
async function missingSiteFilesOf(userId: string, modelId: string): Promise<Set<string> | null> {
  const print = await prisma.print.findFirst({
    where: { userId, sourceProvider: NAME_ID, sourceExternalId: modelId },
    select: { files: true },
  });
  if (!print) return null;
  const { missingSupportingIds } = await import("../../services/missingFilesService");
  const missing = await missingSupportingIds(print.files);
  return new Set(print.files.flatMap((row) => (missing.has(row.id) && row.importedFrom ? [row.importedFrom] : [])));
}
