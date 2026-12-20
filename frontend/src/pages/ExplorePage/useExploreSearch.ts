import { useCallback, useEffect, useRef, useState } from "react";
import { UnauthorizedError } from "../../api/client";
import type { Print } from "../../api/prints";
import {
  socialApi,
  type ExploreScope,
  type ExploreSearchItems,
  type ExploreSearchKind,
  type ExploreSearchResult,
} from "../../api/social";

export const SEARCH_PAGE = 24;

/** What one kind of search found so far: this instance's and partners', each with its own total. */
export type SearchList<K extends ExploreSearchKind> = {
  here: ExploreSearchItems[K]["here"][];
  hereTotal: number;
  there: ExploreSearchItems[K]["elsewhere"][];
  thereTotal: number;
  /** Where the next page of each starts on the server: what it has sent so far, counted before duplicates were
   *  dropped, so a page that repeats what moved down still moves on. */
  hereNext: number;
  thereNext: number;
};

export type ExploreSearchState = {
  models: SearchList<"models">;
  collections: SearchList<"collections">;
  /** The first page is being asked for. */
  loading: boolean;
  /** More of a kind is being asked for. */
  loadingMore: boolean;
  failed: boolean;
};

const EMPTY_LIST = { here: [], hereTotal: 0, there: [], thereTotal: 0, hereNext: 0, thereNext: 0 };
const EMPTY: ExploreSearchState = {
  models: EMPTY_LIST,
  collections: EMPTY_LIST,
  loading: false,
  loadingMore: false,
  failed: false,
};

const firstPage = <K extends ExploreSearchKind>(result: ExploreSearchResult<K>): SearchList<K> => ({
  here: result.items,
  hereTotal: result.total,
  there: result.elsewhere.items,
  thereTotal: result.elsewhere.total,
  hereNext: result.items.length,
  thereNext: result.elsewhere.items.length,
});

/** How many of a page's partner matches were already loaded: partners' are newest first, so a match shared since the
 *  last page pushed a loaded one into this page. Any at all means new ones now head the list. */
export const shiftedBy = <K extends ExploreSearchKind>(list: SearchList<K>, result: ExploreSearchResult<K>): number => {
  const known = new Set(list.there.map((item) => item.id));
  return result.elsewhere.items.filter((item) => known.has(item.id)).length;
};

/** Partners' matches shared since `list` was loaded: read from the top with `fetchPage`, a page at a time, until the
 *  first match already loaded (or the end). More may have been shared than a page holds, so the overlap of one page
 *  can't say how many there are. */
export async function newHead<K extends ExploreSearchKind>(
  list: SearchList<K>,
  fetchPage: (offset: number, limit: number) => Promise<ExploreSearchItems[K]["elsewhere"][]>,
  limit = SEARCH_PAGE,
): Promise<ExploreSearchItems[K]["elsewhere"][]> {
  const known = new Set(list.there.map((item) => item.id));
  const head: ExploreSearchItems[K]["elsewhere"][] = [];
  for (let offset = 0; ; offset += limit) {
    const items = await fetchPage(offset, limit);
    for (const item of items) {
      if (known.has(item.id)) return head;
      head.push(item);
    }
    if (items.length < limit) return head;
  }
}

/** `list` with the next page `result` appended, and `head` (partners' matches shared since the search began, asked
 *  for from the top) put in front of partners', each match once. */
export function appendPage<K extends ExploreSearchKind>(
  list: SearchList<K>,
  result: ExploreSearchResult<K>,
  head: ExploreSearchItems[K]["elsewhere"][] = [],
): SearchList<K> {
  const known = new Set<string>([...list.here, ...list.there].map((item) => item.id));
  const fresh = <T extends { id: string }>(items: T[]) =>
    items.filter((item) => {
      if (known.has(item.id)) return false;
      known.add(item.id);
      return true;
    });
  const here = [...list.here, ...fresh(result.items)];
  const freshHead = fresh(head);
  const there = [...freshHead, ...list.there, ...fresh(result.elsewhere.items)];
  return {
    here,
    hereTotal: result.total,
    there,
    thereTotal: result.elsewhere.total,
    hereNext: list.hereNext + result.items.length,
    // The head pushed what was loaded down by its length: past a page's worth, the next page starts below it.
    thereNext: list.thereNext + Math.max(result.elsewhere.items.length, head.length),
  };
}

/** `state` with the page `result` (and `head`) of `kind` appended to its list as it is now, not as it was when the page
 *  was asked for, so a card changed meanwhile (copied to the library) keeps its change. */
export const withPage = <K extends ExploreSearchKind>(
  state: ExploreSearchState,
  kind: K,
  result: ExploreSearchResult<K>,
  head: ExploreSearchItems[K]["elsewhere"][] = [],
): ExploreSearchState =>
  ({
    ...state,
    loadingMore: false,
    [kind]: appendPage(state[kind] as SearchList<K>, result, head),
  }) as ExploreSearchState;

/** How many matches of a kind there are, here and on partners. */
export const searchCount = (list: SearchList<ExploreSearchKind>): number => list.hereTotal + list.thereTotal;

/** Whether a list has matches not loaded yet. */
export const searchHasMore = (list: SearchList<ExploreSearchKind>): boolean =>
  list.here.length < list.hereTotal || list.there.length < list.thereTotal;

/** Explore's search for `query` (already waited out): the first page of models and of collections, so the toggle can
 *  count both, and the next page of whichever is shown with `more`. A blank query is nothing asked. Answers to a
 *  search that's been replaced are dropped. */
export function useExploreSearch(query: string, scope: ExploreScope, onUnauthorized?: () => void) {
  const [state, setState] = useState<ExploreSearchState>(EMPTY);
  const asked = useRef(0);

  useEffect(() => {
    const mine = ++asked.current;
    if (!query) {
      setState(EMPTY);
      return;
    }
    setState({ ...EMPTY, loading: true });
    const params = { q: query, scope, limit: SEARCH_PAGE, offset: 0 };
    Promise.all([
      socialApi.search({ ...params, kind: "models" }),
      socialApi.search({ ...params, kind: "collections" }),
    ]).then(
      ([models, collections]) => {
        if (mine !== asked.current) return;
        setState({ ...EMPTY, models: firstPage(models), collections: firstPage(collections) });
      },
      (err) => {
        if (mine !== asked.current) return;
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        setState({ ...EMPTY, failed: true });
      },
    );
    return () => {
      asked.current += 1;
    };
  }, [query, scope, onUnauthorized]);

  /** The next page of `kind`, appended to what's there. */
  const more = useCallback(
    async (kind: ExploreSearchKind) => {
      const mine = asked.current;
      const list = state[kind];
      setState((prev) => ({ ...prev, loadingMore: true }));
      try {
        const ask = { q: query, kind, scope, limit: SEARCH_PAGE };
        const result = await socialApi.search({ ...ask, offset: list.hereNext, elsewhereOffset: list.thereNext });
        if (mine !== asked.current) return;
        // Partners shared new matches since the last page: they now head the list, so read them from the top.
        const head = shiftedBy(list, result)
          ? await newHead(list, async (offset, limit) => {
              const top = await socialApi.search({ ...ask, limit, offset: 0, elsewhereOffset: offset });
              return top.elsewhere.items;
            })
          : [];
        if (mine !== asked.current) return;
        setState((prev) => withPage(prev, kind, result, head));
      } catch (err) {
        if (mine !== asked.current) return;
        setState((prev) => ({ ...prev, loadingMore: false }));
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        else throw err;
      }
    },
    [state, query, scope, onUnauthorized],
  );

  /** A model changed on its card (copied to the library): the card says so from then on. */
  const replaceModel = useCallback(
    (updated: Print) =>
      setState((prev) => ({
        ...prev,
        models: { ...prev.models, here: prev.models.here.map((model) => (model.id === updated.id ? updated : model)) },
      })),
    [],
  );

  return { ...state, more, replaceModel };
}
