import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import { UnauthorizedError } from "../../api/client";
import { type Print, printsApi } from "../../api/prints";
import { type PreviewMode } from "../../api/settings";
import type { AuthUser } from "../../api/auth";
import { type ResolvedTheme } from "../../constants/settingsOptions";
import { usePageHeader } from "../../components/Layout/PageHeaderContext";
import { useFinishedVersion } from "../../components/importQueue/ImportQueueContext";
import { keepLoaded, useBackgroundReload } from "../../hooks/useBackgroundReload";
import { useInfiniteScroll } from "../../hooks/useInfiniteScroll";
import { useRememberedList } from "../../hooks/useRememberedList";
import { useLibrarySources, useModelFilters } from "../../hooks/useModelFilters";
import ModelCard from "../ModelsPage/ModelCard";
import { usePrintSort } from "../../hooks/usePrintSort";
import SortTabs from "../ModelsPage/SortTabs";
import ModelFiltersButton from "../../components/ModelFilters/ModelFiltersButton";
import FiltersEmptyNote from "../../components/ModelFilters/FiltersEmptyNote";
import { CardSkeletons } from "../../components/media/CardSkeleton";
import { cardGridSx } from "../../components/media/cardGrid";
import ModelSelectionToolbar from "../../components/modelSelection/ModelSelectionToolbar";
import { replacePrints, useModelSelection } from "../../hooks/useModelSelection";
import { useToast } from "../../components/ToastProvider";
import LoadMoreFailed from "../../components/LoadMoreFailed";

const PAGE_SIZE = 24;

type Props = {
  theme: ResolvedTheme;
  previewMode: PreviewMode;
  onUnauthorized?: () => void;
  viewer?: AuthUser | null;
};

/** Every model matching `?q=`, where the search palette's "see all results" leads. GlobalSearch
 *  leaves `?q=` alone on this page. */
export default function SearchResultsPage({ theme, previewMode, onUnauthorized, viewer }: Props) {
  const { t } = useTranslation(["models", "app"]);
  const showToast = useToast();
  // A next page that couldn't be read waits for the user's retry, rather than being asked for again and again.
  const [moreFailed, setMoreFailed] = useState(false);
  // A quiet reload keeps the list on screen: no next page is added to it until the reload has replaced it.
  const [reloading, setReloading] = useState(false);
  const [searchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const { items, setItems, hasMore, setHasMore, loading, setLoading, returning } = useRememberedList<Print>({
    loadingAtFirst: true,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [offset, setOffset] = useState(items.length);
  const finishedVersion = useFinishedVersion();
  const isBackgroundReload = useBackgroundReload(finishedVersion);
  // A page on its way when the list reloads belongs to the old list, and is dropped.
  const listRun = useRef(0);
  const selection = useModelSelection(items);
  const { sortMode, direction, setSortMode, setDirection } = usePrintSort({ search: true });

  const filters = useModelFilters();
  const { generative, hiddenProviders, licenseAllows, licensed, printed } = filters;
  const sources = useLibrarySources(null);

  usePageHeader({
    title: query ? t("app:search.resultsTitle", { query }) : undefined,
    subtitle: query ? t("app:search.resultsSubtitle") : undefined,
  });

  const handleError = (err: unknown, message?: string) => {
    if (err instanceof UnauthorizedError) {
      onUnauthorized?.();
      return true;
    }
    console.error(err);
    if (message) showToast({ message, severity: "error" });
    return false;
  };

  useEffect(() => {
    const background = isBackgroundReload();
    listRun.current += 1;
    setMoreFailed(false);
    setLoadingMore(false);
    if (!query) {
      setItems([]);
      setHasMore(false);
      setLoading(false);
      setReloading(false);
      return;
    }
    let cancelled = false;
    // Back to this list puts it back as it was left, then checks it quietly, like a reload nobody asked for.
    const kept = returning();
    if (kept !== null) setOffset(kept);
    const quiet = background || kept !== null;
    setReloading(quiet);
    if (!quiet) {
      // Only a successful replacement can make this list pageable again.
      setItems([]);
      setHasMore(false);
      setOffset(0);
      setLoading(true);
    }
    (async () => {
      try {
        const result = await printsApi.list({
          q: query,
          generative: generative || undefined,
          hide_providers: hiddenProviders,
          license_allows: licenseAllows,
          licensed: licensed || undefined,
          printed,
          order_by: sortMode,
          order_direction: direction,
          limit: quiet ? keepLoaded(PAGE_SIZE, kept ?? offset) : PAGE_SIZE,
          offset: 0,
        });
        if (cancelled) return;
        setItems(result.items);
        setOffset(result.items.length);
        setHasMore(result.hasMore);
      } catch (err) {
        if (cancelled) return;
        handleError(err, quiet ? undefined : t("models:errors.loadFailed"));
      } finally {
        if (!cancelled) {
          setLoading(false);
          setReloading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sortMode, direction, generative, hiddenProviders, licenseAllows, licensed, printed, finishedVersion]);

  const loadMore = async () => {
    if (loading || loadingMore || !hasMore || !query) return;
    const run = listRun.current;
    setLoadingMore(true);
    try {
      const result = await printsApi.list({
        q: query,
        generative: generative || undefined,
        hide_providers: hiddenProviders,
        license_allows: licenseAllows,
        licensed: licensed || undefined,
        printed,
        order_by: sortMode,
        order_direction: direction,
        limit: PAGE_SIZE,
        offset,
      });
      if (run !== listRun.current) return;
      setItems((prev) => [...prev, ...result.items]);
      setOffset(offset + result.items.length);
      setHasMore(result.hasMore);
    } catch (err) {
      if (run === listRun.current) {
        handleError(err);
        setMoreFailed(true);
      }
    } finally {
      if (run === listRun.current) setLoadingMore(false);
    }
  };

  const loadMoreSentinelRef = useInfiniteScroll(loadMore, hasMore && !moreFailed, loading || loadingMore || reloading);

  return (
    <Stack spacing={2} sx={{ maxWidth: "1920px", mx: "auto" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
        <ModelSelectionToolbar
          selection={selection}
          total={items.length}
          hasMore={hasMore}
          onDeleted={(ids) => setItems((prev) => prev.filter((i) => !ids.includes(i.id)))}
          onUpdated={(updated) => setItems((prev) => replacePrints(prev, updated))}
          onUnauthorized={onUnauthorized}
        />
        <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1.5 }}>
          <SortTabs
            value={sortMode}
            onChange={setSortMode}
            direction={direction}
            onDirectionChange={setDirection}
            search
          />
          <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />
          <ModelFiltersButton filters={filters} sources={sources} />
        </Box>
      </Box>
      {loading ? (
        <Box sx={cardGridSx(6)}>
          <CardSkeletons count={12} />
        </Box>
      ) : items.length ? (
        <Stack spacing={2}>
          <Box sx={cardGridSx(6)}>
            {items.map((item) => (
              <ModelCard
                key={item.id}
                item={item}
                theme={theme}
                previewMode={previewMode}
                onDeleted={(deletedId) => setItems((prev) => prev.filter((i) => i.id !== deletedId))}
                onFavoriteChange={(updated) => setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)))}
                onUpdated={(updated) => setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)))}
                onUnauthorized={onUnauthorized}
                viewer={viewer}
                selectMode={selection.active}
                selected={selection.isSelected(item.id)}
                onToggleSelect={(range) => selection.toggle(item.id, range)}
              />
            ))}
            {loadingMore && <CardSkeletons count={6} />}
          </Box>
          {hasMore &&
            (moreFailed ? (
              <LoadMoreFailed message={t("models:errors.loadFailed")} onRetry={() => setMoreFailed(false)} />
            ) : (
              <Box ref={loadMoreSentinelRef} sx={{ height: 1 }} />
            ))}
        </Stack>
      ) : (
        <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
          {query && filters.active ? (
            <FiltersEmptyNote filters={filters} />
          ) : (
            <Typography variant="body2">
              {query ? t("app:search.noResults", { query }) : t("app:search.keepTyping")}
            </Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}
