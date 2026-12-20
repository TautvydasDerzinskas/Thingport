import { isBangQuery } from "./commands";

/** The shortest query the library and Explore are searched for. */
export const MIN_QUERY_LENGTH = 2;

/** Whether a query is one the library and Explore are searched for: long enough, and not a `>` command. */
export const isSearchQuery = (query: string): boolean => query.length >= MIN_QUERY_LENGTH && !isBangQuery(query);

/** What the panel says when it has no rows for a typed query: still searching while the query is being waited out or
 *  either search (the library's or Explore's) hasn't answered, so "no results" only shows once both have. */
export function emptyState(args: {
  query: string;
  typing: boolean;
  libraryLoading: boolean;
  sharedLoading: boolean;
}): "keepTyping" | "searching" | "noResults" {
  if (args.query.length < MIN_QUERY_LENGTH) return "keepTyping";
  return args.typing || args.libraryLoading || args.sharedLoading ? "searching" : "noResults";
}

/** Which section ends with the "See all on Explore" row: partners' when they have rows, else the shared one; null when
 *  both lists are shown whole. */
export function seeAllAfter(
  shared: { shown: number; total: number },
  partners: { shown: number; total: number },
): "shared" | "partners" | null {
  if (shared.total <= shared.shown && partners.total <= partners.shown) return null;
  return partners.shown ? "partners" : "shared";
}
