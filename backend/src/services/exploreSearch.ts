import { prisma } from "../db";
import type { CollectionOut, PrintOut } from "../dto";
import { buildPrefixTsQuery } from "./searchService";
import { collectionOutsFor, exploreCollectionsWhere, exploreModelsWhere, readablePrintOuts } from "./socialService";

// Search on Explore: what others share with the viewer, ranked like the library search by the weighted tsvector columns.
// Matches are ranked in SQL, then narrowed to what Explore may show the viewer by the same rules Explore's lists use,
// so a rule changed there changes here. The cap counts matches the viewer may see, so others' private ones never
// crowd out a visible one.

/** The most visible matches per search; a page of results never reaches past it. */
const MATCH_CAP = 1000;
/** How many ranked matches are checked against the visibility rules at a time. */
const CHECK_CHUNK = 1000;

/** The first `cap` of `ranked` (best first) that `allowedOf` lets through, checked a chunk at a time and stopping once
 *  the cap is reached. */
export async function visibleUpTo(
  ranked: string[],
  allowedOf: (ids: string[]) => Promise<Set<string>>,
  cap = MATCH_CAP,
  chunk = CHECK_CHUNK,
): Promise<string[]> {
  const visible: string[] = [];
  for (let start = 0; start < ranked.length && visible.length < cap; start += chunk) {
    const ids = ranked.slice(start, start + chunk);
    const allowed = await allowedOf(ids);
    for (const id of ids) if (allowed.has(id) && visible.length < cap) visible.push(id);
  }
  return visible;
}

export type ExploreSearchPage<T> = { items: T[]; total: number };

async function rankedIds(table: "Print" | "Collection", tsQuery: string, viewerId: string): Promise<string[]> {
  // Only ids, uncapped: the cap is applied to what the viewer may see (visibleUpTo). The viewer's own are never shown.
  const rows =
    table === "Print"
      ? await prisma.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Print"
          WHERE "userId" <> ${viewerId} AND "searchVector" @@ to_tsquery('simple'::regconfig, ${tsQuery})
          ORDER BY ts_rank("searchVector", to_tsquery('simple'::regconfig, ${tsQuery})) DESC, "name" ASC, "id" ASC`
      : await prisma.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Collection"
          WHERE "userId" <> ${viewerId} AND "searchVector" @@ to_tsquery('simple'::regconfig, ${tsQuery})
          ORDER BY ts_rank("searchVector", to_tsquery('simple'::regconfig, ${tsQuery})) DESC, "name" ASC, "id" ASC`;
  return rows.map((row) => row.id);
}

/** A page of other people's models matching `rawQuery` that Explore may show `viewerId`, best first. */
export async function searchExploreModels(
  viewerId: string,
  rawQuery: string,
  limit: number,
  offset: number,
): Promise<ExploreSearchPage<PrintOut>> {
  const tsQuery = buildPrefixTsQuery(rawQuery);
  if (!tsQuery) return { items: [], total: 0 };
  const ranked = await rankedIds("Print", tsQuery, viewerId);
  if (!ranked.length) return { items: [], total: 0 };
  const where = await exploreModelsWhere(viewerId);
  const visible = await visibleUpTo(
    ranked,
    async (ids) =>
      new Set(
        (await prisma.print.findMany({ where: { id: { in: ids }, AND: [where] }, select: { id: true } })).map(
          (row) => row.id,
        ),
      ),
  );
  return { items: await readablePrintOuts(viewerId, visible.slice(offset, offset + limit)), total: visible.length };
}

/** The same for collections: public ones and those shared with `viewerId`. */
export async function searchExploreCollections(
  viewerId: string,
  rawQuery: string,
  limit: number,
  offset: number,
): Promise<ExploreSearchPage<CollectionOut>> {
  const tsQuery = buildPrefixTsQuery(rawQuery);
  if (!tsQuery) return { items: [], total: 0 };
  const ranked = await rankedIds("Collection", tsQuery, viewerId);
  if (!ranked.length) return { items: [], total: 0 };
  const byId = new Map<string, Awaited<ReturnType<typeof prisma.collection.findMany>>[number]>();
  const ids = await visibleUpTo(ranked, async (chunk) => {
    const rows = await prisma.collection.findMany({
      where: { id: { in: chunk }, ...exploreCollectionsWhere(viewerId) },
    });
    for (const row of rows) byId.set(row.id, row);
    return new Set(rows.map((row) => row.id));
  });
  const visible = ids.flatMap((id) => byId.get(id) ?? []);
  return { items: await collectionOutsFor(viewerId, visible.slice(offset, offset + limit)), total: visible.length };
}
