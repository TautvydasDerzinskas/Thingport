import { LICENSE_ACTIONS, type LicenseAction } from "./licenseCatalog";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { toPrintOut, type PrintOut } from "../dto";
import type { SortDirection } from "../utils/sortDirection";
import { getLinkedAuthorIds } from "./authorService";
import { systemCollectionKeyForId } from "./collectionService";
import { rankedPrintIds } from "./searchService";
import { siteLinkProvidersOf } from "./siteLinkService";
import { extensionsOf, kindOfStored } from "../files/kinds";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";

// The library listing's filters and order, shared by GET /prints and the MCP tools so both list the
// same models for the same filters.

/** `author_id` sentinel for "prints with no real author". */
export const SELF_AUTHOR_ID = "self";

export type PrintFilters = {
  q?: string;
  categoryIds?: string[];
  /** A collection id, or a system collection's (Favourites, Browsing History). */
  collectionId?: string;
  /** An author id, or SELF_AUTHOR_ID. */
  authorId?: string;
  /** Every one of them, case-insensitively. */
  tags?: string[];
  /** Only the models that came with a script they can be generated from again. */
  generative?: boolean;
  /** Sites to leave out, by provider id; UPLOADED_PROVIDER for the ones uploaded here rather than imported. Kept
   *  as what to hide rather than what to show, so a site the library gains later is listed from the start. */
  excludeProviders?: string[];
  /** Only models whose licence allows every one of these (services/licenseCatalog.ts). */
  licenseAllows?: LicenseAction[];
  /** Only models with a licence, whatever it allows. */
  licensed?: boolean;
  /** true: only the models with a print record; false: only those without; left out: both. */
  printed?: boolean;
};

/** A query string's `license_allows` (comma-separated) as the actions the listing filters by; unknown ones dropped. */
export function licenseAllowsFromQuery(values: string[]): LicenseAction[] {
  return LICENSE_ACTIONS.filter((action) => values.includes(action));
}

/** What a model with no source provider -- uploaded here rather than imported -- is listed under. The dashboard's
 *  sources count them the same way. */
export const UPLOADED_PROVIDER = "thingport";

export const PRINT_SORT_MODES = ["newest", "popular", "relevance", "name"] as const;
export type PrintSortMode = (typeof PRINT_SORT_MODES)[number];

const printNameCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function parseSortMode(raw: unknown): PrintSortMode {
  return PRINT_SORT_MODES.find((mode) => mode === raw) ?? "newest";
}

/** A comma-separated query parameter as its trimmed, non-empty parts. */
export function splitList(raw: unknown): string[] {
  return (typeof raw === "string" ? raw : "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

// Postgres array containment is case-sensitive, so tags are matched in JS after fetching.
export function matchesTagList(printTags: string[], tagList: string[]): boolean {
  if (!tagList.length) return true;
  const printTagsLower = new Set(printTags.map((t) => t.toLowerCase()));
  return tagList.every((t) => printTagsLower.has(t.toLowerCase()));
}

/** "My models", which Explore shows the other users when they're public: what the user uploaded here, and what an
 *  author they linked as themselves made. Not a copy of another user's model they collected, which keeps its
 *  original's author, nor a tool's parts. */
export function ownDesignsWhere(linkedAuthorIds: string[]): Prisma.PrintWhereInput {
  return {
    originalId: null,
    toolId: null,
    OR: [
      { authorId: null, creator: null, sourceProvider: null },
      ...(linkedAuthorIds.length ? [{ authorId: { in: linkedAuthorIds } }] : []),
    ],
  };
}

/** `rankedIds` is set when `q` is: the matches, best first, for orderBy=relevance. Tags aren't in
 *  `where`: see matchesTagList. */
export async function buildPrintWhere(
  userId: string,
  filters: PrintFilters,
): Promise<{ where: Prisma.PrintWhereInput; rankedIds: string[] | null }> {
  const q = filters.q?.trim() ?? "";
  const categoryIds = filters.categoryIds ?? [];
  const collectionId = filters.collectionId?.trim() ?? "";
  const authorId = filters.authorId?.trim() ?? "";

  const where: Prisma.PrintWhereInput = { userId };
  // AND clauses so the self-author and search OR groups don't clobber each other.
  const andClauses: Prisma.PrintWhereInput[] = [];
  if (categoryIds.length === 1) where.categoryId = categoryIds[0];
  else if (categoryIds.length > 1) where.categoryId = { in: categoryIds };
  if (authorId === SELF_AUTHOR_ID) {
    andClauses.push(ownDesignsWhere(await getLinkedAuthorIds(userId)));
  } else if (authorId) {
    where.authorId = authorId;
  }
  if (collectionId) {
    const systemKey = systemCollectionKeyForId(collectionId);
    if (systemKey === "favorites") where.favoritedAt = { not: null };
    else if (systemKey === "history") where.lastViewedAt = { not: null };
    else where.collectionItems = { some: { collectionId } };
  } else {
    // The models a tool brings are its parts, not the user's library: a planner with two hundred of them would
    // otherwise bury everything the user put there under it. They are listed where they belong -- in the tool's
    // own collection -- and in Favourites or Browsing History, where the user put them.
    where.toolId = null;
  }
  const hidden = filters.excludeProviders ?? [];
  if (hidden.length) {
    const imported = hidden.filter((id) => id !== UPLOADED_PROVIDER);
    // `notIn` alone would drop the models with no provider too: in SQL, NULL is neither in a list nor out of it.
    if (imported.length) {
      andClauses.push({ OR: [{ sourceProvider: null }, { sourceProvider: { notIn: imported } }] });
    }
    if (hidden.includes(UPLOADED_PROVIDER)) andClauses.push({ NOT: { sourceProvider: null } });
  }
  if (filters.licenseAllows?.length) andClauses.push({ licenseAllows: { hasEvery: filters.licenseAllows } });
  if (filters.licensed) andClauses.push({ license: { not: Prisma.DbNull } });
  // printCount is the copies its print records add up to, so it's 0 exactly when it has none.
  if (filters.printed !== undefined) where.printCount = filters.printed ? { gt: 0 } : 0;
  if (filters.generative) {
    // A generator script is kept beside a model, never as one of its plates, so this is what marks one as generated
    // rather than only printed. Each file is judged as the model's generator_scripts judge it, by the kind table on its
    // normalised name (so one named with a leading dot is junk): the query only gathers the files that may be scripts.
    const candidates = await prisma.printFile.findMany({
      where: {
        role: "SUPPORTING",
        storagePath: { not: PENDING_STORAGE_PATH },
        print: { userId },
        OR: extensionsOf("script").map((ext) => ({ filename: { contains: ext, mode: "insensitive" as const } })),
      },
      select: { printId: true, filename: true },
    });
    const scripted = candidates.filter((file) => kindOfStored(file.filename) === "script").map((file) => file.printId);
    andClauses.push({ id: { in: [...new Set(scripted)] } });
  }
  // Matched as the search palette matches, so its "see all results" lists what it found.
  const rankedIds = q ? await rankedPrintIds(userId, q) : null;
  if (rankedIds) andClauses.push({ id: { in: rankedIds } });
  if (andClauses.length) where.AND = andClauses;
  return { where, rankedIds };
}

export type PrintListPage = {
  prints: PrintOut[];
  /** Across every page. */
  total: number;
  hasMore: boolean;
  nextOffset: number;
};

/** Without `limit`, every match comes back on one page. */
export async function listPrints(
  userId: string,
  filters: PrintFilters,
  options: { sort?: PrintSortMode; direction?: SortDirection; limit?: number; offset?: number } = {},
): Promise<PrintListPage> {
  const { where, rankedIds } = await buildPrintWhere(userId, filters);
  const tagList = filters.tags ?? [];
  const allMatching = await prisma.print.findMany({
    where,
    include: {
      plates: { orderBy: { position: "asc" } },
      previewImages: { orderBy: { position: "asc" } },
      author: true,
      // A card's menu needs to know a folder from a category, as the detail page does.
      category: true,
    },
  });
  const prints = tagList.length ? allMatching.filter((p) => matchesTagList(p.tags, tagList)) : allMatching;
  // Under "newest", Favourites and Browsing History sort by when they were favorited/viewed.
  const systemKey = systemCollectionKeyForId(filters.collectionId?.trim() ?? "");
  const recencyField = systemKey === "favorites" ? "favoritedAt" : systemKey === "history" ? "lastViewedAt" : null;
  const sortMode = options.sort ?? "newest";
  const direction = options.direction ?? (sortMode === "name" ? "asc" : "desc");
  const sign = direction === "asc" ? 1 : -1;

  // Relevance needs a query to rank by; without one it falls back to newest.
  const rank = sortMode === "relevance" && rankedIds ? new Map(rankedIds.map((id, i) => [id, i])) : null;
  const sortValue = (p: (typeof prints)[number]): number => {
    if (rank) return -(rank.get(p.id) ?? rank.size);
    if (sortMode === "popular") return p.viewCount;
    if (recencyField) return p[recencyField]?.getTime() ?? 0;
    return p.createdAt.getTime();
  };

  const sorted = prints.toSorted((a, b) => {
    const diff =
      sortMode === "name"
        ? printNameCollator.compare(a.title || a.name, b.title || b.name)
        : sortValue(a) - sortValue(b);
    if (diff !== 0) return sign * diff;
    return a.id.localeCompare(b.id);
  });

  const start = options.limit !== undefined ? (options.offset ?? 0) : 0;
  const paged = options.limit !== undefined ? sorted.slice(start, start + options.limit) : sorted;
  // Files only for the page: the sort above reads nothing but Print columns.
  const pagedIds = paged.map((p) => p.id);
  const [files, sites] = await Promise.all([
    pagedIds.length ? prisma.printFile.findMany({ where: { printId: { in: pagedIds } } }) : [],
    siteLinkProvidersOf(pagedIds),
  ]);
  const filesByPrint = new Map<string, typeof files>();
  for (const f of files) {
    const list = filesByPrint.get(f.printId) ?? [];
    list.push(f);
    filesByPrint.set(f.printId, list);
  }

  return {
    prints: paged.map((p) => {
      const printFiles = filesByPrint.get(p.id) ?? [];
      const preparedFile = p.preparedFileId ? (printFiles.find((f) => f.id === p.preparedFileId) ?? null) : null;
      return {
        ...toPrintOut(p, p.plates, printFiles, preparedFile, p.author, p.previewImages, p.category),
        site_link_providers: sites.get(p.id) ?? [],
      };
    }),
    total: sorted.length,
    hasMore: sorted.length > start + paged.length,
    nextOffset: start + paged.length,
  };
}

export type PrintSource = { provider: string; modelCount: number };

/** The sites the user's models came from and how many came from each, most first, so a filter can offer the ones
 *  the library actually holds rather than every provider there is. */
export async function listPrintSources(userId: string): Promise<PrintSource[]> {
  const grouped = await prisma.print.groupBy({
    by: ["sourceProvider"],
    // As the listing counts them: a tool's own parts belong to the tool, not to the library.
    where: { userId, toolId: null },
    _count: true,
  });
  const counts = new Map<string, number>();
  for (const row of grouped) {
    const key = row.sourceProvider ?? UPLOADED_PROVIDER;
    counts.set(key, (counts.get(key) ?? 0) + row._count);
  }
  return [...counts.entries()]
    .map(([provider, modelCount]) => ({ provider, modelCount }))
    .toSorted((a, b) => b.modelCount - a.modelCount || a.provider.localeCompare(b.provider));
}

/** Every tag on the models these filters match, case-insensitively sorted. */
export async function listTagsOf(userId: string, filters: PrintFilters): Promise<string[]> {
  const { where } = await buildPrintWhere(userId, filters);
  const tagList = filters.tags ?? [];
  const allRows = await prisma.print.findMany({ where, select: { tags: true } });
  const rows = tagList.length ? allRows.filter((r) => matchesTagList(r.tags, tagList)) : allRows;
  const found = new Set<string>();
  for (const row of rows) {
    for (const tag of row.tags) {
      const cleaned = tag.trim();
      if (cleaned) found.add(cleaned);
    }
  }
  return [...found].toSorted((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}
