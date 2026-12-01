import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../utils/fileUtils";
import { normalizeTag } from "../utils/tagNormalization";
import { toolManifestSchema } from "./toolFormat";

// The only module that touches the Bookmark table. Tags, collections and tools share one `order`
// sequence per user. Which tools a user may open is toolsService's to say, and it imports this module's importers,
// so callers pass those tools' ids in.

/** New bookmarks land at the bottom. */
async function nextBookmarkOrder(userId: string): Promise<number> {
  const result = await prisma.bookmark.aggregate({ where: { userId }, _max: { order: true } });
  return (result._max.order ?? -1) + 1;
}

export async function listBookmarkedTagSet(userId: string): Promise<Set<string>> {
  const rows = await prisma.bookmark.findMany({ where: { userId, type: "TAG" }, select: { tag: true } });
  return new Set(rows.map((r) => r.tag).filter((tag): tag is string => Boolean(tag)));
}

export async function listBookmarkedCollectionIdSet(userId: string): Promise<Set<string>> {
  const rows = await prisma.bookmark.findMany({
    where: { userId, type: "COLLECTION" },
    select: { collectionId: true },
  });
  return new Set(rows.map((r) => r.collectionId).filter((id): id is string => Boolean(id)));
}

/** Idempotent, so a double-click never surfaces an error. */
export async function addTagBookmark(userId: string, rawTag: string): Promise<void> {
  const tag = normalizeTag(rawTag);
  if (!tag) throw new HttpError(400, "Tag is required");
  const existing = await prisma.bookmark.findFirst({ where: { userId, type: "TAG", tag } });
  if (existing) return;
  const order = await nextBookmarkOrder(userId);
  await prisma.bookmark.create({ data: { userId, type: "TAG", tag, order } });
}

export async function removeTagBookmark(userId: string, rawTag: string): Promise<void> {
  const tag = normalizeTag(rawTag);
  await prisma.bookmark.deleteMany({ where: { userId, type: "TAG", tag } });
}

/** Idempotent. Callers must check the collection exists, is the user's, and isn't a system one. */
export async function addCollectionBookmark(userId: string, collectionId: string): Promise<void> {
  const existing = await prisma.bookmark.findFirst({ where: { userId, type: "COLLECTION", collectionId } });
  if (existing) return;
  const order = await nextBookmarkOrder(userId);
  await prisma.bookmark.create({ data: { userId, type: "COLLECTION", collectionId, order } });
}

export async function removeCollectionBookmark(userId: string, collectionId: string): Promise<void> {
  await prisma.bookmark.deleteMany({ where: { userId, type: "COLLECTION", collectionId } });
}

/** Idempotent, also for two at once from two tabs. Callers must check the user may open the tool. */
export async function addToolBookmark(userId: string, toolId: string): Promise<void> {
  const existing = await prisma.bookmark.findFirst({ where: { userId, type: "TOOL", toolId } });
  if (existing) return;
  const order = await nextBookmarkOrder(userId);
  // Two at once both pass the check above: the unique index keeps the first, and the second isn't an error.
  await prisma.bookmark.createMany({ data: [{ userId, type: "TOOL", toolId, order }], skipDuplicates: true });
}

export async function removeToolBookmark(userId: string, toolId: string): Promise<void> {
  await prisma.bookmark.deleteMany({ where: { userId, type: "TOOL", toolId } });
}

/** For a merge: the first of `fromIds`' bookmarks becomes `toId`'s, keeping its place in the list, unless `toId`
 *  already has one. The rest go when their collections are deleted. */
export async function moveCollectionBookmark(
  userId: string,
  fromIds: string[],
  toId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  if (await db.bookmark.findFirst({ where: { userId, type: "COLLECTION", collectionId: toId } })) return;
  const first = await db.bookmark.findFirst({
    where: { userId, type: "COLLECTION", collectionId: { in: fromIds } },
    orderBy: { order: "asc" },
  });
  if (first) await db.bookmark.update({ where: { id: first.id }, data: { collectionId: toId } });
}

/** The same for tags, which outlive nothing to cascade from, so the other bookmarks are removed here. */
export async function moveTagBookmark(
  userId: string,
  fromTags: string[],
  toTag: string,
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  const from = fromTags.map(normalizeTag);
  const to = normalizeTag(toTag);
  if (!(await db.bookmark.findFirst({ where: { userId, type: "TAG", tag: to } }))) {
    const first = await db.bookmark.findFirst({
      where: { userId, type: "TAG", tag: { in: from } },
      orderBy: { order: "asc" },
    });
    if (first) await db.bookmark.update({ where: { id: first.id }, data: { tag: to } });
  }
  await db.bookmark.deleteMany({ where: { userId, type: "TAG", tag: { in: from } } });
}

export type BookmarkEntryOut =
  | { id: string; type: "tag"; tag: string }
  | { id: string; type: "collection"; collection_id: string; name: string }
  | { id: string; type: "tool"; tool_id: string; name: string; icon_url: string | null };

/** A bookmark for a deleted collection or tool is cascade-deleted; a tag bookmark can outlive the tag. One for a tool
 *  not in `openableToolIds` (turned off, or tools no longer the user's to use) is kept but left out, so it's back
 *  when the tool is. */
export async function listBookmarks(userId: string, openableToolIds: ReadonlySet<string>): Promise<BookmarkEntryOut[]> {
  const rows = await prisma.bookmark.findMany({
    where: { userId },
    orderBy: { order: "asc" },
    include: { collection: { select: { id: true, name: true } }, tool: { select: { id: true, manifest: true } } },
  });
  return rows.flatMap((row): BookmarkEntryOut[] => {
    if (row.type === "TAG") return [{ id: row.id, type: "tag", tag: row.tag! }];
    if (row.type === "COLLECTION") {
      return [{ id: row.id, type: "collection", collection_id: row.collection!.id, name: row.collection!.name }];
    }
    if (!row.tool || !openableToolIds.has(row.tool.id)) return [];
    const manifest = toolManifestSchema.safeParse(row.tool.manifest);
    if (!manifest.success) return [];
    return [
      {
        id: row.id,
        type: "tool",
        tool_id: row.tool.id,
        name: manifest.data.name,
        icon_url: manifest.data.iconUrl ?? null,
      },
    ];
  });
}

/** `orderedIds` must name exactly the bookmarks `listBookmarks` lists, once each. Renumbers them 0..n-1, and those it
 *  leaves out after them, in the order they had. */
export async function reorderBookmarks(
  userId: string,
  orderedIds: string[],
  openableToolIds: ReadonlySet<string>,
): Promise<void> {
  const listed = new Set((await listBookmarks(userId, openableToolIds)).map((b) => b.id));
  if (
    orderedIds.length !== listed.size ||
    new Set(orderedIds).size !== orderedIds.length ||
    !orderedIds.every((id) => listed.has(id))
  ) {
    throw new HttpError(400, "bookmark_ids must contain exactly this user's current bookmarks");
  }
  const unlisted = await prisma.bookmark.findMany({
    where: { userId, id: { notIn: orderedIds } },
    orderBy: { order: "asc" },
    select: { id: true },
  });
  const ids = [...orderedIds, ...unlisted.map((b) => b.id)];
  await prisma.$transaction(ids.map((id, idx) => prisma.bookmark.update({ where: { id }, data: { order: idx } })));
}
