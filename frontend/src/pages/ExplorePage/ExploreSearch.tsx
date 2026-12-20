import { useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import SearchOffOutlinedIcon from "@mui/icons-material/SearchOffOutlined";
import type { AuthUser } from "../../api/auth";
import type { ExploreScope, ExploreSearchKind } from "../../api/social";
import type { PreviewMode } from "../../api/settings";
import Segmented from "../../components/controls/Segmented";
import { CardSkeletons } from "../../components/media/CardSkeleton";
import { cardGridSx } from "../../components/media/cardGrid";
import { useToast } from "../../components/ToastProvider";
import { type ResolvedTheme } from "../../constants/settingsOptions";
import CollectionCard from "../CollectionsPage/CollectionCard";
import ModelCard from "../ModelsPage/ModelCard";
import { RemoteCollectionCardView, RemoteModelCardView } from "./RemoteCards";
import { searchCount, searchHasMore, useExploreSearch } from "./useExploreSearch";

type Props = {
  /** What was typed, already waited out. */
  query: string;
  scope: ExploreScope;
  theme: ResolvedTheme;
  previewMode: PreviewMode;
  viewer?: AuthUser | null;
  onUnauthorized?: () => void;
};

/** What Explore finds for a search, as a grid: models or collections (the toggle counts both), this instance's first and
 *  partners' after, a page at a time. */
export default function ExploreSearch({ query, scope, theme, previewMode, viewer, onUnauthorized }: Props) {
  const { t } = useTranslation("models");
  const showToast = useToast();
  const [kind, setKind] = useState<ExploreSearchKind>("models");
  const search = useExploreSearch(query, scope, onUnauthorized);
  const list = search[kind];

  const showMore = () =>
    search.more(kind).catch(() => showToast({ message: t("explore.search.moreFailed"), severity: "error" }));

  return (
    <Stack spacing={2}>
      <Box sx={{ display: "flex", overflowX: "auto", pb: 0.5 }}>
        <Segmented
          label={t("explore.search.kind")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "models", label: `${t("explore.search.models")} · ${searchCount(search.models)}` },
            { value: "collections", label: `${t("explore.search.collections")} · ${searchCount(search.collections)}` },
          ]}
        />
      </Box>

      {search.loading ? (
        <Box sx={cardGridSx(6)} aria-busy>
          <CardSkeletons count={12} variant={kind === "models" ? "model" : "collection"} />
        </Box>
      ) : search.failed ? (
        <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
          <SearchOffOutlinedIcon sx={{ fontSize: 40, color: "text.disabled" }} />
          <Typography variant="body2">{t("explore.search.failed")}</Typography>
        </Stack>
      ) : searchCount(list) === 0 ? (
        <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary", textAlign: "center" }}>
          <SearchOffOutlinedIcon sx={{ fontSize: 40, color: "text.disabled" }} />
          <Typography variant="body2">
            {t(kind === "models" ? "explore.search.noModels" : "explore.search.noCollections", { query })}
          </Typography>
        </Stack>
      ) : (
        <>
          <Box sx={cardGridSx(6)}>
            {kind === "models"
              ? [
                  ...search.models.here.map((model) => (
                    <ModelCard
                      key={model.id}
                      item={model}
                      theme={theme}
                      previewMode={previewMode}
                      onUpdated={search.replaceModel}
                      onUnauthorized={onUnauthorized}
                      viewer={viewer}
                    />
                  )),
                  ...search.models.there.map((model) => <RemoteModelCardView key={model.id} model={model} />),
                ]
              : [
                  ...search.collections.here.map((collection) => (
                    <CollectionCard
                      key={collection.id}
                      collection={collection}
                      theme={theme}
                      previewMode={previewMode}
                      // Another user's: nothing on the card changes it.
                      onUpdated={() => undefined}
                      onDeleted={() => undefined}
                      onUnauthorized={onUnauthorized}
                    />
                  )),
                  ...search.collections.there.map((collection) => (
                    <RemoteCollectionCardView key={collection.id} collection={collection} />
                  )),
                ]}
          </Box>
          {searchHasMore(list) && (
            <Box sx={{ display: "flex", justifyContent: "center" }}>
              <Button size="small" variant="outlined" onClick={showMore} disabled={search.loadingMore}>
                {t("explore.showMore", {
                  count: list.hereTotal - list.here.length + (list.thereTotal - list.there.length),
                })}
              </Button>
            </Box>
          )}
        </>
      )}
    </Stack>
  );
}
