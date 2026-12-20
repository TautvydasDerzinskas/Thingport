import { prisma } from "../db";
import type { CollectionOut, PrintOut } from "../dto";
import { buildPrefixTsQuery } from "./searchService";
import { collectionOutsFor, exploreCollectionsWhere, exploreModelsWhere, readablePrintOuts } from "./socialService";

// Search on Explore: what others share with the viewer, ranked like the library search by the weighted tsvector columns.
// Matches are ranked in SQL (capped), then narrowed to what Explore may show the viewer by the same rules Explore's
// lists use, so a rule changed there changes here.

/** The most matches ranked per search; a page of results never reaches past it. */
const MATCH_CAP = 1000;

export type ExploreSearchPage<T> = { items: T[]; total: number };

async function rankedIds(table: "Print" | "Collection", tsQuery: string, viewerId: string): Promise<string[]> {
  // The viewer's own are never shown, so they don't use up the cap.
  const rows =
    table === "Print"
      ? await prisma.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Print"
          WHERE "userId" <> ${viewerId} AND "searchVector" @@ to_tsquery('simple'::regconfig, ${tsQuery})
          ORDER BY ts_rank("searchVector", to_tsquery('simple'::regconfig, ${tsQuery})) DESC, "name" ASC, "id" ASC
          LIMIT ${MATCH_CAP}`
      : await prisma.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Collection"
          WHERE "userId" <> ${viewerId} AND "searchVector" @@ to_tsquery('simple'::regconfig, ${tsQuery})
          ORDER BY ts_rank("searchVector", to_tsquery('simple'::regconfig, ${tsQuery})) DESC, "name" ASC, "id" ASC
          LIMIT ${MATCH_CAP}`;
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
  const allowed = new Set(
    (
      await prisma.print.findMany({
        where: { id: { in: ranked }, AND: [await exploreModelsWhere(viewerId)] },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const visible = ranked.filter((id) => allowed.has(id));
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
  const rows = await prisma.collection.findMany({
    where: { id: { in: ranked }, ...exploreCollectionsWhere(viewerId) },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visible = ranked.flatMap((id) => byId.get(id) ?? []);
  return { items: await collectionOutsFor(viewerId, visible.slice(offset, offset + limit)), total: visible.length };
}
