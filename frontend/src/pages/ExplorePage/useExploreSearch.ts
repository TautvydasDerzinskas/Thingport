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

const EMPTY_LIST = { here: [], hereTotal: 0, there: [], thereTotal: 0 };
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
});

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
        const result = await socialApi.search({
          q: query,
          kind,
          scope,
          limit: SEARCH_PAGE,
          offset: list.here.length,
          elsewhereOffset: list.there.length,
        });
        if (mine !== asked.current) return;
        const known = new Set<string>([...list.here, ...list.there].map((item) => item.id));
        const fresh = <T extends { id: string }>(items: T[]) => items.filter((item) => !known.has(item.id));
        const next = {
          here: [...list.here, ...fresh(result.items)],
          hereTotal: result.total,
          there: [...list.there, ...fresh(result.elsewhere.items)],
          thereTotal: result.elsewhere.total,
        };
        setState((prev) => ({ ...prev, loadingMore: false, [kind]: next }) as ExploreSearchState);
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
