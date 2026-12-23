import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Collapse from "@mui/material/Collapse";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import DownloadIcon from "@mui/icons-material/Download";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import { printsApi } from "../../api/prints";
import { sharedZipUrl, type SharedModel } from "../../api/shareLinks";
import LicenseStrip from "../../components/license/LicenseStrip";
import MarkdownDescription from "../../components/MarkdownDescription";
import UserAvatar from "../../components/UserAvatar";
import { importProviderInfo } from "../../constants/importProviders";
import { plateCaps } from "../../utils/fileCaps";
import { formatFileSize } from "../../utils/fileSize";
import SharedPictures from "./SharedPictures";

const Model3DPreviewModal = React.lazy(() => import("../ModelDetailPage/Model3DPreviewModal"));

type FileRow = { id: string; filename: string; folder: string | null; size: number | null; url: string };

/** Where the model came from, when that's a page to open. */
function sourceOf(model: SharedModel["model"]): { url: string; site: string } | null {
  if (!model.source_url || !/^https?:\/\//i.test(model.source_url)) return null;
  try {
    const host = new URL(model.source_url).hostname.replace(/^www\./, "");
    return { url: model.source_url, site: importProviderInfo(model.source_provider)?.label ?? host };
  } catch {
    return null;
  }
}

/** A shared model on one card: its pictures, who made and who shared it, its files, and what it says about itself. */
export default function SharedModelCard({ token, shared }: { token: string; shared: SharedModel }) {
  const { t } = useTranslation(["models", "common"]);
  const { model, allow_download: downloads } = shared;
  const [previewing, setPreviewing] = React.useState(false);
  const [filesOpen, setFilesOpen] = React.useState(false);
  const filesId = React.useId();
  const source = sourceOf(model);
  const files: FileRow[] = [
    ...model.plates
      .toSorted((a, b) => a.position - b.position)
      .map(({ id, filename, folder, size, url }) => ({
        id,
        filename,
        folder: folder ?? null,
        size: size ?? null,
        url,
      })),
    ...model.files,
  ];
  const only = files.length === 1 ? files[0] : null;
  const size = formatFileSize(model.total_size);
  // The first one there's a 3D preview of: not always the first, as a 3MF may have none on a link for viewing.
  const drawable = model.plates.find((plate) => plateCaps(plate).preview3d);

  return (
    <>
      <SharedPictures model={model} onPreview={drawable ? () => setPreviewing(true) : undefined} />
      <Stack spacing={2} sx={{ p: { xs: 2, sm: 3 } }}>
        <Box>
          <Typography
            variant="h5"
            component="h1"
            sx={{ overflowWrap: "anywhere", color: (theme) => theme.thingport.headingText }}
          >
            {model.title}
          </Typography>
          <Stack direction="row" flexWrap="wrap" useFlexGap sx={{ columnGap: 1.5, rowGap: 0.25, mt: 0.25 }}>
            {model.creator && (
              <Typography variant="body2" color="text.secondary">
                {t("models:shareLinks.page.by", { name: model.creator })}
              </Typography>
            )}
            {source && (
              <Link
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                variant="body2"
                underline="hover"
                sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}
              >
                {t("models:detail.openInProvider", { provider: source.site })}
                <OpenInNewIcon sx={{ fontSize: 14 }} />
              </Link>
            )}
          </Stack>
        </Box>
        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={1.5}
          alignItems={{ xs: "stretch", sm: "center" }}
          justifyContent="space-between"
        >
          <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
            <UserAvatar user={shared.shared_by} size={28} />
            <Typography variant="body2" noWrap>
              {t("models:shared.sharedBy", { name: shared.shared_by.display_name })}
            </Typography>
          </Stack>
          {!downloads ? (
            <Chip icon={<VisibilityOutlinedIcon />} label={t("models:shareLinks.page.viewOnly")} variant="outlined" />
          ) : (
            files.length > 0 && (
              <Button
                variant="contained"
                disableElevation
                startIcon={<DownloadIcon />}
                href={only ? printsApi.fileUrl(only.url) : sharedZipUrl(token)}
                download
                sx={{ flexShrink: 0 }}
              >
                {t(only ? "models:shareLinks.page.download" : "models:shareLinks.page.downloadAll", { size })}
              </Button>
            )
          )}
        </Stack>
        {files.length > 0 && (
          <Box sx={{ borderTop: 1, borderBottom: 1, borderColor: "divider" }}>
            <Button
              fullWidth
              color="inherit"
              aria-expanded={filesOpen}
              aria-controls={filesId}
              onClick={() => setFilesOpen((open) => !open)}
              endIcon={
                <ExpandMoreIcon
                  sx={{
                    transform: filesOpen ? "rotate(180deg)" : "none",
                    transition: "transform 200ms",
                    "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                  }}
                />
              }
              sx={{ justifyContent: "space-between", px: 0.5 }}
            >
              {t("models:shareLinks.page.files", { count: files.length })}
            </Button>
            <Collapse in={filesOpen} id={filesId} unmountOnExit>
              <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0, pb: 1, maxHeight: 320, overflowY: "auto" }}>
                {files.map((file) => (
                  <FileItem key={file.id} file={file} downloads={downloads} />
                ))}
              </Box>
            </Collapse>
          </Box>
        )}
        {model.notes?.trim() && <MarkdownDescription markdown={model.notes} imageBase={`/s/${token}`} />}
        {model.tags.length > 0 && (
          <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.75}>
            {model.tags.map((tag) => (
              <Chip key={tag} label={tag} size="small" />
            ))}
          </Stack>
        )}
        <LicenseStrip
          variant="standalone"
          license={model.license}
          loading={false}
          provider={model.source_provider}
          credit={{ title: model.title, creator: model.creator, sourceUrl: model.source_url }}
        />
      </Stack>
      {previewing && (
        <React.Suspense
          fallback={
            <Box sx={{ position: "fixed", inset: 0, display: "grid", placeItems: "center", zIndex: "modal" }}>
              <CircularProgress aria-label={t("common:loading")} />
            </Box>
          }
        >
          <Model3DPreviewModal print={model} initialPlateId={drawable?.id} onClose={() => setPreviewing(false)} />
        </React.Suspense>
      )}
    </>
  );
}

function FileItem({ file, downloads }: { file: FileRow; downloads: boolean }) {
  const { t } = useTranslation("common");
  return (
    <Stack component="li" direction="row" spacing={1} alignItems="center" sx={{ px: 0.5, py: 0.25, minHeight: 36 }}>
      <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {file.folder && (
          <Box component="span" sx={{ color: "text.secondary" }}>
            {`${file.folder}/`}
          </Box>
        )}
        {file.filename}
      </Typography>
      {file.size !== null && (
        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
          {formatFileSize(file.size)}
        </Typography>
      )}
      {downloads && (
        <Tooltip title={t("download")}>
          <IconButton
            size="small"
            href={printsApi.fileUrl(file.url)}
            download={file.filename}
            aria-label={`${t("download")}: ${file.filename}`}
          >
            <DownloadIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </Stack>
  );
}
