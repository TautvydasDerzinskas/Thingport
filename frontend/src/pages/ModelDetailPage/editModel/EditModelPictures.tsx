import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { keyframes } from "@mui/material/styles";
import AddPhotoAlternateIcon from "@mui/icons-material/AddPhotoAlternate";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import CloseIcon from "@mui/icons-material/Close";
import ImageIcon from "@mui/icons-material/Image";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import { UnauthorizedError } from "../../../api/client";
import { printsApi, type Print } from "../../../api/prints";
import FileDropZone from "../../../components/FileDropZone";
import HelpTip from "../../../components/HelpTip";
import { useToast } from "../../../components/ToastProvider";
import GeneratePicturesDialog from "../../../components/media/GeneratePicturesDialog";
import { newLocalId } from "../../../utils/localId";
import { canPicture } from "../../../utils/scenePictures/scenes";
import {
  afterSending,
  dropUnsent,
  isPictureFile,
  landedAnswers,
  removePicture,
  uploadingNow,
  type Sending,
} from "./picturesSending";

// The buttons over a picture: dark whatever the theme, so they read on any photo.
const overImageButtonSx = {
  bgcolor: "rgba(0,0,0,0.55)",
  color: "#fff",
  "&:hover": { bgcolor: "rgba(0,0,0,0.75)" },
} as const;

// The thumbnail band rises onto whichever picture is put first.
const thumbnailBandIn = keyframes`
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
`;

const tileSx = {
  position: "relative",
  flexShrink: 0,
  width: 96,
  height: 96,
  borderRadius: 1,
  overflow: "hidden",
} as const;

const addTileSx = {
  "&:disabled": { cursor: "default", opacity: 0.5 },
  flexShrink: 0,
  width: 96,
  height: 96,
  borderRadius: 1,
  border: "1px dashed",
  borderColor: "divider",
  bgcolor: "transparent",
  cursor: "pointer",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 0.5,
  color: "text.secondary",
  transition: "border-color 150ms, color 150ms",
  "&:hover:not(:disabled), &:focus-visible": { borderColor: "primary.main", color: "primary.main" },
  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
} as const;

/** Edit model's Pictures: the gallery in its order, the first being the cards' thumbnail. Each upload, removal and
 *  move is saved as it's made. */
export default function EditModelPictures({
  print,
  onUpdated,
  onUnauthorized,
  title,
  onUploadingChange,
}: {
  print: Print;
  onUpdated: (print: Print) => void;
  onUnauthorized?: () => void;
  /** The model's name, as the details being edited have it. */
  title: string;
  /** Told whether any picture is being sent now, so the editor stays open until each has landed or failed. */
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const [sending, setSending] = useState<Sending[]>([]);
  const uploading = uploadingNow(sending);
  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [uploading, onUploadingChange]);
  const [busy, setBusy] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const saved = print.preview_images.toSorted((a, b) => a.position - b.position);
  const pictureSources = useMemo(
    () =>
      print.plates
        .filter((p) => canPicture(p))
        .map((p) => ({ id: p.id, filename: p.filename, url: printsApi.fileUrl(p.url) })),
    [print.plates],
  );

  // Each preview is let go once its picture is saved or dropped, and every one when the section closes.
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const shown = new Set(sending.map((one) => one.previewUrl));
    for (const url of previews.current) {
      if (shown.has(url)) continue;
      URL.revokeObjectURL(url);
      previews.current.delete(url);
    }
  }, [sending]);
  useEffect(() => {
    const made = previews.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const failed = (error: unknown) => {
    if (error instanceof UnauthorizedError) {
      onUnauthorized?.();
      return null;
    }
    return error instanceof Error && error.message ? error.message : t("models:edit.updateFailed");
  };

  const send = async (batch: Sending[]) => {
    const ids = new Set(batch.map((one) => one.localId));
    setSending((now) => now.map((one) => (ids.has(one.localId) ? { ...one, error: null } : one)));
    // The server's answer for each picture, in order, as each batch of them lands.
    const answered: (string | null)[] = [];
    let failure: string | null = null;
    try {
      await printsApi.addPreviewImages(
        print.id,
        batch.map((one) => one.file),
        batch.map((one) => one.uploadId),
        (stored, landed) => {
          // Shown as each batch lands, so one that fails after leaves those before it in the gallery.
          onUpdated(landed.print);
          answered.push(...landedAnswers(landed.added_image_ids, stored - answered.length));
        },
      );
    } catch (error) {
      failure = failed(error);
      if (failure === null) {
        setSending((now) => now.filter((one) => !ids.has(one.localId)));
        return;
      }
    }
    const left = new Map(
      afterSending(batch, answered, failure, t("models:edit.pictureRefused"), newLocalId).map((one) => [
        one.localId,
        one,
      ]),
    );
    setSending((now) => now.flatMap((one) => (!ids.has(one.localId) ? [one] : (left.get(one.localId) ?? []))));
  };

  const add = (files: File[]) => {
    const pictures = files.filter(isPictureFile);
    const others = files.filter((file) => !isPictureFile(file));
    if (others.length) {
      showToast({
        message: t("models:edit.notPictures", { names: others.map((file) => file.name).join(", ") }),
        severity: "warning",
      });
    }
    if (!pictures.length) return;
    const batch = pictures.map((file): Sending => {
      const previewUrl = URL.createObjectURL(file);
      previews.current.add(previewUrl);
      return { localId: newLocalId(), uploadId: newLocalId(), file, previewUrl, error: null };
    });
    setSending((now) => [...now, ...batch]);
    void send(batch);
  };

  // `work` answers null when the gallery is as it was: the model it began with is older than any landed since.
  const saveWith = async (work: () => Promise<{ print: Print } | null>, { readAgain = false } = {}) => {
    if (busy) return;
    setBusy(true);
    try {
      const after = await work();
      if (after) onUpdated(after.print);
    } catch (error) {
      const message = failed(error);
      if (message) showToast({ message, severity: "error" });
      // The gallery as the server has it, so the next try starts from that.
      if (message && readAgain) await printsApi.get(print.id).then(onUpdated, () => undefined);
    } finally {
      setBusy(false);
    }
  };
  const drop = (one: Sending) =>
    saveWith(
      async () => {
        const after = await dropUnsent(print.id, one);
        setSending((now) => now.filter((x) => x.localId !== one.localId));
        return after;
      },
      { readAgain: true },
    );
  // A move is refused when the gallery changed meanwhile (a picture landed), so it's read again after a failed one.
  const reorder = (ids: string[]) => saveWith(() => printsApi.reorderPreviewImages(print.id, ids), { readAgain: true });
  const order = saved.map((img) => img.id);
  const moveBy = (at: number, dir: -1 | 1) => {
    const ids = [...order];
    [ids[at], ids[at + dir]] = [ids[at + dir], ids[at]];
    void reorder(ids);
  };

  return (
    <FileDropZone onFiles={add} title={t("models:edit.dropPictures")} disabled={busy}>
      <Typography variant="subtitle2" sx={{ mb: 1, display: "flex", alignItems: "center", gap: 0.5 }}>
        {t("models:edit.previewImages")}
        <HelpTip text={t("models:edit.previewImagesHelp")} />
      </Typography>
      <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1}>
        {saved.map((img, at) => {
          const isThumbnail = at === 0;
          return (
            <Box
              key={img.id}
              sx={{
                ...tileSx,
                border: isThumbnail ? "2px solid" : "1px solid",
                borderColor: isThumbnail ? "primary.main" : "divider",
                "&:hover .use-as-thumbnail, &:focus-within .use-as-thumbnail": { opacity: 1 },
              }}
            >
              <Box
                component="img"
                src={printsApi.fileUrl(img.url)}
                alt=""
                sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
              {isThumbnail ? (
                <Box
                  sx={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    height: 20,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 0.5,
                    bgcolor: "primary.main",
                    color: "primary.contrastText",
                    fontSize: 10.5,
                    fontWeight: 600,
                    animation: `${thumbnailBandIn} 200ms ease-out`,
                    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
                  }}
                >
                  <ImageIcon sx={{ fontSize: 12 }} />
                  {t("models:edit.thumbnailBadge")}
                </Box>
              ) : (
                <Box
                  className="use-as-thumbnail"
                  sx={{
                    position: "absolute",
                    top: 2,
                    left: 2,
                    opacity: 0,
                    transition: "opacity 150ms",
                    "@media (hover: none)": { opacity: 1 },
                  }}
                >
                  <Tooltip title={t("models:edit.useAsThumbnail")}>
                    <span>
                      <IconButton
                        size="small"
                        disabled={busy}
                        aria-label={t("models:edit.useAsThumbnail")}
                        onClick={() => void reorder([img.id, ...order.filter((id) => id !== img.id)])}
                        sx={overImageButtonSx}
                      >
                        <ImageOutlinedIcon sx={{ fontSize: 14 }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Box>
              )}
              <Tooltip title={t("models:edit.removeImage")}>
                <Box component="span" sx={{ position: "absolute", top: 2, right: 2, display: "inline-flex" }}>
                  <IconButton
                    size="small"
                    disabled={busy}
                    aria-label={t("models:edit.removeImage")}
                    onClick={() => void saveWith(() => removePicture(print.id, img.id), { readAgain: true })}
                    sx={overImageButtonSx}
                  >
                    <CloseIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Box>
              </Tooltip>
              <Stack direction="row" sx={{ position: "absolute", bottom: isThumbnail ? 22 : 2, right: 2 }}>
                {at > 0 && (
                  <Tooltip title={t("models:edit.moveImageLeft")}>
                    <span>
                      <IconButton
                        size="small"
                        disabled={busy}
                        aria-label={t("models:edit.moveImageLeft")}
                        onClick={() => moveBy(at, -1)}
                        sx={overImageButtonSx}
                      >
                        <ChevronLeftIcon sx={{ fontSize: 14 }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                )}
                {at < saved.length - 1 && (
                  <Tooltip title={t("models:edit.moveImageRight")}>
                    <span>
                      <IconButton
                        size="small"
                        disabled={busy}
                        aria-label={t("models:edit.moveImageRight")}
                        onClick={() => moveBy(at, 1)}
                        sx={overImageButtonSx}
                      >
                        <ChevronRightIcon sx={{ fontSize: 14 }} />
                      </IconButton>
                    </span>
                  </Tooltip>
                )}
              </Stack>
            </Box>
          );
        })}
        {sending.map((one) => (
          <Box
            key={one.localId}
            sx={{ ...tileSx, border: "1px solid", borderColor: one.error ? "error.main" : "divider" }}
            aria-busy={!one.error}
          >
            <Box
              component="img"
              src={one.previewUrl}
              alt=""
              sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block", opacity: 0.5 }}
            />
            <Box sx={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center" }}>
              {one.error ? (
                <Tooltip title={one.error}>
                  <Stack
                    alignItems="center"
                    spacing={0.25}
                    sx={{ bgcolor: "background.paper", borderRadius: 1, p: 0.5 }}
                  >
                    <Typography variant="caption" color="error" sx={{ lineHeight: 1.2 }}>
                      {t("models:edit.pictureNotUploaded")}
                    </Typography>
                    <Stack direction="row">
                      <IconButton
                        size="small"
                        // Not while a removal runs: one sent after its receipt was read would stay in the gallery.
                        disabled={busy}
                        aria-label={t("models:edit.retryPicture")}
                        onClick={() => void send([one])}
                      >
                        <RefreshIcon sx={{ fontSize: 16 }} />
                      </IconButton>
                      <IconButton
                        size="small"
                        aria-label={t("models:edit.removeImage")}
                        disabled={busy}
                        onClick={() => void drop(one)}
                      >
                        <CloseIcon sx={{ fontSize: 16 }} />
                      </IconButton>
                    </Stack>
                  </Stack>
                </Tooltip>
              ) : (
                <CircularProgress size={22} />
              )}
            </Box>
          </Box>
        ))}
        <Box component="button" type="button" onClick={() => input.current?.click()} sx={addTileSx}>
          <AddPhotoAlternateIcon fontSize="small" />
          <Typography variant="caption">{t("common:add")}</Typography>
        </Box>
        {pictureSources.length > 0 && (
          <Tooltip title={t("models:scenePictures.generateTooltip")}>
            <Box component="button" type="button" onClick={() => setGenerateOpen(true)} sx={addTileSx}>
              <AutoAwesomeOutlinedIcon fontSize="small" />
              <Typography variant="caption">{t("models:scenePictures.generate")}</Typography>
            </Box>
          </Tooltip>
        )}
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            add(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      </Stack>
      {generateOpen && (
        <GeneratePicturesDialog
          open
          onClose={() => setGenerateOpen(false)}
          modelName={title || print.name}
          files={pictureSources}
          existingCount={saved.length + sending.length}
          onAdd={(files) => add(Array.from(files ?? []))}
        />
      )}
    </FileDropZone>
  );
}
