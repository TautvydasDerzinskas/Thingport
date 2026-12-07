import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import Typography from "@mui/material/Typography";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import { UnauthorizedError } from "../../../api/client";
import { FederationError } from "../../../api/federation";
import { printsApi } from "../../../api/prints";
import { socialApi, type RemoteModel } from "../../../api/social";
import InstanceChip from "../../../components/InstanceChip";
import { usePageHeader } from "../../../components/Layout/PageHeaderContext";
import MarkdownDescription from "../../../components/MarkdownDescription";
import LicenseStrip from "../../../components/license/LicenseStrip";
import { useToast } from "../../../components/ToastProvider";
import UserAvatar from "../../../components/UserAvatar";
import { switchSlicer } from "../../../hooks/useSlicerPreference";
import { saveResponseToDisk } from "../../../utils/downloadResponse";
import { legacyPartnerCaps } from "../../../utils/fileCaps";
import ModelFileSelect from "../../ModelDetailPage/ModelFileSelect";
import OpenInSlicerButton from "../../ModelDetailPage/OpenInSlicerButton";
import { useSlicerChoice, type ModelFile } from "../../ModelDetailPage/useOpenInSlicer";
import ElsewhereGone from "./ElsewhereGone";
import RemoteCopyPanel from "./RemoteCopyPanel";
import SupportingFilesList, { type SupportingItem } from "../../../components/supportingFiles/SupportingFilesList";
import CircularProgress from "@mui/material/CircularProgress";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";

const monoSx = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" } as const;

/** The description box's tabs, as on a model of this instance's: the description, and the files kept beside it. */
type DescriptionTab = "description" | "supporting";

/** A partner's model, as it said: its pictures, description and files, whose it is and which of their collections
 *  it's in. Laid out like another user's model here: copied to the viewer's library, opened in a slicer or
 *  downloaded, every file coming through this instance. */
export default function ElsewhereModelPage({ onUnauthorized }: { onUnauthorized?: () => void }) {
  const { modelId } = useParams<{ modelId: string }>();
  const { t, i18n } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const [model, setModel] = useState<RemoteModel | null>(null);
  const [gone, setGone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(0);
  // The file the open and download actions apply to.
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const latest = useRef(0);

  const read = useCallback(
    (id: string) => {
      const asked = ++latest.current;
      setModel(null);
      setGone(false);
      setFailed(false);
      setShown(0);
      setSelectedKey(null);
      socialApi.elsewhere.model(id).then(
        (value) => {
          if (asked !== latest.current) return;
          if (value) setModel(value);
          else setGone(true);
        },
        (err) => {
          if (asked !== latest.current) return;
          if (err instanceof UnauthorizedError) onUnauthorized?.();
          else setFailed(true);
        },
      );
    },
    [onUnauthorized],
  );

  useEffect(() => {
    if (modelId) read(modelId);
    return () => {
      latest.current += 1;
    };
  }, [modelId, read]);

  usePageHeader({ title: model?.title });

  const { slicerOption, slicerOptions } = useSlicerChoice();
  const [downloading, setDownloading] = useState(false);
  // Those it can be had of, through this instance. Two can share a name: told apart by where they are in the list,
  // which never changes here.
  // The files kept beside the plates have a list of their own; the rest are the box's, to open or download.
  const { files, supporting } = useMemo(() => {
    const box: ModelFile[] = [];
    const beside: SupportingItem[] = [];
    (model?.files ?? []).forEach((file, position) => {
      if (!file.url) return;
      const key = `${position}:${file.name}`;
      const folder = file.folder ?? null;
      if (file.role === "supporting") {
        beside.push({
          key,
          name: file.name,
          folder,
          size: file.size,
          url: file.url,
          kind: file.content_kind,
          caps: file.caps,
        });
        return;
      }
      box.push({
        key,
        url: file.url,
        filename: file.name,
        launchFilename: file.name,
        index: position,
        plate: null,
        size: file.size,
        folder,
        caps: file.caps ?? legacyPartnerCaps(file.name),
      });
    });
    return { files: box, supporting: beside };
  }, [model]);
  const offered = files.length + supporting.length;
  const [tab, setTab] = useState<DescriptionTab>("description");
  const tabbed = supporting.length > 0;
  const shownTab: DescriptionTab = tabbed ? tab : "description";
  const detailTabsId = useId().replace(/:/g, "");
  const descriptionTabId = `${detailTabsId}-description-tab`;
  const supportingTabId = `${detailTabsId}-supporting-tab`;
  const descriptionPanelId = `${detailTabsId}-description-panel`;
  const supportingPanelId = `${detailTabsId}-supporting-panel`;
  const detailTabsLabel = `${t("models:detail.description")} / ${t("models:supporting.title")}`;
  // The first a slicer opens, until one is picked.
  const selected =
    files.find((file) => file.key === selectedKey) ?? files.find((file) => file.caps.openInSlicer) ?? files[0] ?? null;

  const copied = useCallback(
    (copiedId: string, copyId: string) =>
      setModel((current) => (current?.id === copiedId ? { ...current, library_copy_id: copyId } : current)),
    [],
  );

  const failedDownload = (err: unknown) => {
    if (err instanceof UnauthorizedError) return onUnauthorized?.();
    // The server's reason where there's a word for it: a ZIP too big, or another being made.
    const key = err instanceof FederationError && err.code ? `models:explore.elsewhere.errors.${err.code}` : null;
    showToast({
      message: key && i18n.exists(key) ? t(key) : t("models:detail.downloadFailed"),
      severity: "error",
    });
  };
  const download = async (file: Pick<ModelFile, "url" | "filename">) => {
    setDownloading(true);
    try {
      const res = await fetch(printsApi.fileUrl(file.url));
      if (res.status === 401) throw new UnauthorizedError();
      if (!res.ok) throw new Error("Download failed");
      await saveResponseToDisk(res, file.filename);
    } catch (err) {
      failedDownload(err);
    } finally {
      setDownloading(false);
    }
  };
  const downloadZip = async () => {
    if (!model) return;
    setDownloading(true);
    try {
      await saveResponseToDisk(await socialApi.elsewhere.zip(model.id), `${model.title || "model"}.zip`);
    } catch (err) {
      failedDownload(err);
    } finally {
      setDownloading(false);
    }
  };

  if (gone) return <ElsewhereGone />;
  if (failed) {
    return (
      <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
        <Typography variant="body2">{t("models:explore.loadFailed")}</Typography>
        <Button size="small" onClick={() => modelId && read(modelId)}>
          {t("common:retry")}
        </Button>
      </Stack>
    );
  }

  const layoutSx = {
    display: "grid",
    gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) 360px" },
    gap: 2,
    // The panel as tall as what's in it, not as the pictures and description beside it.
    alignItems: "start",
    maxWidth: "1600px",
    mx: "auto",
  };
  if (!model) {
    return (
      <Box sx={layoutSx} aria-busy>
        <Skeleton variant="rounded" sx={{ aspectRatio: "4 / 3", height: "auto", borderRadius: "12px" }} />
        <Skeleton variant="rounded" height={320} sx={{ borderRadius: "12px" }} />
      </Box>
    );
  }

  const picture = model.images[shown] ?? null;
  return (
    <Box sx={layoutSx}>
      {/* As on a model of this instance's: the pictures, and the description under them. */}
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <Paper variant="outlined" sx={{ p: 1.5, borderRadius: "12px" }}>
          <Box
            sx={{
              aspectRatio: "4 / 3",
              borderRadius: "10px",
              overflow: "hidden",
              bgcolor: (muiTheme) =>
                muiTheme.palette.mode === "dark" ? muiTheme.thingport.pageBackground : muiTheme.palette.grey[100],
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {picture ? (
              <Box
                component="img"
                src={picture}
                alt={model.title}
                sx={{ width: "100%", height: "100%", objectFit: "contain" }}
              />
            ) : (
              <ViewInArOutlinedIcon
                sx={{ fontSize: 96, color: "text.disabled" }}
                aria-label={t("models:explore.elsewhere.noPictures")}
              />
            )}
          </Box>
          {model.images.length > 1 && (
            <Stack direction="row" spacing={1} sx={{ mt: 1.5, overflowX: "auto", pb: 0.5 }}>
              {model.images.map((url, index) => (
                <ButtonBase
                  key={url}
                  onClick={() => setShown(index)}
                  aria-label={t("models:explore.elsewhere.picture", { number: index + 1 })}
                  aria-pressed={index === shown}
                  sx={{
                    flexShrink: 0,
                    width: 72,
                    height: 54,
                    borderRadius: "8px",
                    overflow: "hidden",
                    outline: "2px solid",
                    outlineColor: index === shown ? "primary.main" : "transparent",
                    outlineOffset: -2,
                    transition: "outline-color .15s ease",
                    "&.Mui-focusVisible": { outlineColor: "primary.main" },
                  }}
                >
                  <Box
                    component="img"
                    src={url}
                    alt=""
                    loading="lazy"
                    sx={{ width: "100%", height: "100%", objectFit: "cover" }}
                  />
                </ButtonBase>
              ))}
            </Stack>
          )}
        </Paper>

        <Paper variant="outlined" sx={{ p: 2, borderRadius: "12px" }}>
          {/* With files kept beside the plates, the box is tabbed: the description, then those files. */}
          {tabbed && (
            <Tabs
              value={shownTab}
              onChange={(_event, next: DescriptionTab) => setTab(next)}
              variant="scrollable"
              allowScrollButtonsMobile
              aria-label={detailTabsLabel}
              sx={{ mx: -2, mt: -1, mb: 1.5, px: 1, minHeight: 42, borderBottom: 1, borderColor: "divider" }}
            >
              <Tab
                id={descriptionTabId}
                aria-controls={descriptionPanelId}
                value="description"
                label={t("models:detail.description")}
                sx={{ minHeight: 42 }}
              />
              <Tab
                id={supportingTabId}
                aria-controls={supportingPanelId}
                value="supporting"
                label={
                  <Stack component="span" direction="row" spacing={0.75} alignItems="baseline">
                    <span>{t("models:supporting.title")}</span>
                    <Box component="span" sx={{ color: "text.secondary", fontWeight: 500 }}>
                      {supporting.length}
                    </Box>
                  </Stack>
                }
                sx={{ minHeight: 42 }}
              />
            </Tabs>
          )}
          {shownTab === "supporting" ? (
            <Box id={supportingPanelId} role="tabpanel" aria-labelledby={supportingTabId}>
              <SupportingFilesList
                items={supporting}
                onDownload={(item) => {
                  if (item.url) void download({ url: item.url, filename: item.name });
                }}
              />
            </Box>
          ) : (
            <Box
              id={descriptionPanelId}
              role={tabbed ? "tabpanel" : undefined}
              aria-labelledby={tabbed ? descriptionTabId : undefined}
              tabIndex={tabbed ? 0 : undefined}
            >
              {!tabbed && (
                <Typography
                  variant="subtitle1"
                  fontWeight={700}
                  sx={{ mb: 1, color: (muiTheme) => muiTheme.thingport.headingText }}
                >
                  {t("models:detail.description")}
                </Typography>
              )}
              {model.description?.trim() ? (
                <MarkdownDescription markdown={model.description} remote />
              ) : (
                <Typography variant="body2" color="text.disabled">
                  {t("models:detail.noDescription")}
                </Typography>
              )}
              {model.license !== undefined && (
                <LicenseStrip
                  license={model.license}
                  loading={false}
                  provider={model.source_provider}
                  credit={{ title: model.title, creator: model.creator, sourceUrl: model.source_url }}
                />
              )}
            </Box>
          )}
        </Paper>
      </Stack>

      <Paper variant="outlined" sx={{ p: 2.5, borderRadius: "12px", minWidth: 0 }}>
        <Stack spacing={2}>
          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
              {t("models:shared.sharedByLabel")}
            </Typography>
            <Stack direction="row" spacing={1.25} alignItems="center" sx={{ minWidth: 0 }}>
              <UserAvatar user={model.owner} size={32} />
              <Stack sx={{ minWidth: 0, flex: 1 }}>
                <Link
                  component={RouterLink}
                  to={`/explore/elsewhere/people/${model.owner.id}`}
                  underline="hover"
                  fontWeight={600}
                  noWrap
                >
                  {model.owner.display_name}
                </Link>
                {model.owner_handle && (
                  <Typography variant="caption" color="text.secondary" noWrap sx={monoSx}>
                    {model.owner_handle}
                  </Typography>
                )}
              </Stack>
              <Box sx={{ flexShrink: 0, maxWidth: "45%" }}>
                <InstanceChip instance={model.instance} label={model.instance.name} />
              </Box>
            </Stack>
          </Box>

          {/* A copy made already stays reachable, even with the files no longer offered. */}
          {(offered > 0 || model.library_copy_id) && (
            <RemoteCopyPanel key={model.id} model={model} onCopied={copied} onUnauthorized={onUnauthorized} />
          )}
          {offered > 0 ? (
            <>
              {selected && files.length > 1 && (
                <ModelFileSelect files={files} selected={selected} onSelect={(file) => setSelectedKey(file.key)} />
              )}
              {selected && (
                <OpenInSlicerButton
                  file={selected}
                  canOpen={selected.caps.openInSlicer}
                  slicerOption={slicerOption}
                  slicerOptions={slicerOptions}
                  onOpened={(slicerId) => void switchSlicer(slicerId)}
                  downloading={downloading}
                  onDownload={() => void download(selected)}
                  zipCount={offered}
                  onDownloadZip={() => void downloadZip()}
                />
              )}
              {/* With no file for the box, its menu's ZIP isn't there: the supporting files get their own. */}
              {!selected && offered > 1 && (
                <Button
                  variant="outlined"
                  disabled={downloading}
                  onClick={() => void downloadZip()}
                  startIcon={downloading ? <CircularProgress size={14} /> : <DownloadOutlinedIcon fontSize="small" />}
                >
                  {t("models:detail.downloadAllZip", { count: offered })}
                </Button>
              )}
            </>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {t("models:explore.elsewhere.filesUnavailable")}
            </Typography>
          )}

          {model.collections.length > 0 && (
            <Box>
              <Typography
                variant="caption"
                fontWeight={700}
                color="text.secondary"
                component="h2"
                sx={{ m: 0, mb: 0.75 }}
              >
                {t("models:explore.elsewhere.inCollections")}
              </Typography>
              <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                {model.collections.map((collection) => (
                  <Chip
                    key={collection.id}
                    size="small"
                    clickable
                    component={RouterLink}
                    to={`/explore/elsewhere/collections/${collection.id}`}
                    label={collection.name}
                  />
                ))}
              </Stack>
            </Box>
          )}
        </Stack>
      </Paper>
    </Box>
  );
}
