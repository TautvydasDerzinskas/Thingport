import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import { alpha, type Theme } from "@mui/material/styles";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ViewInArIcon from "@mui/icons-material/ViewInAr";
import { printsApi } from "../../api/prints";
import type { SharedModel } from "../../api/shareLinks";
import KindTile from "../../components/media/KindTile";
import ModelRender from "../../components/media/ModelRender";
import { neutralTint } from "../../theme";

const shade = (opacity: number) => (theme: Theme) => alpha(theme.palette.common.black, opacity);
const overlaySx = {
  bgcolor: shade(0.5),
  color: "common.white",
  "&:hover": { bgcolor: shade(0.7) },
} as const;

/** The model's pictures, one at a time. With none, the server's render of it, else its file's kind. */
export default function SharedPictures({
  model,
  onPreview,
}: {
  model: SharedModel["model"];
  /** Opens the 3D preview, when it has one. */
  onPreview?: () => void;
}) {
  const { t } = useTranslation("models");
  const pictures = model.preview_images.toSorted((a, b) => a.position - b.position);
  const [index, setIndex] = React.useState(0);
  const [noRender, setNoRender] = React.useState(false);
  const renderUnavailable = React.useCallback(() => setNoRender(true), []);
  const picture = pictures[index];
  const plate = model.plates[0];
  const step = (by: number) => setIndex((at) => (at + by + pictures.length) % pictures.length);
  const several = pictures.length > 1;

  return (
    <Box
      sx={{
        position: "relative",
        aspectRatio: "4 / 3",
        maxHeight: "62vh",
        width: 1,
        bgcolor: (theme) => neutralTint(theme),
        overflow: "hidden",
      }}
      onKeyDown={(event) => {
        if (!several) return;
        if (event.key === "ArrowLeft") step(-1);
        if (event.key === "ArrowRight") step(1);
      }}
    >
      {picture ? (
        <Box
          component="img"
          key={picture.id}
          src={printsApi.fileUrl(picture.url)}
          alt={model.title}
          sx={{ display: "block", width: 1, height: 1, objectFit: "contain" }}
        />
      ) : model.render_url && !noRender ? (
        <ModelRender url={model.render_url} alt={model.title} onUnavailable={renderUnavailable} />
      ) : plate?.thumb_url ? (
        <Box
          component="img"
          src={printsApi.fileUrl(plate.thumb_url)}
          alt={model.title}
          sx={{ display: "block", width: 1, height: 1, objectFit: "contain" }}
        />
      ) : (
        <KindTile kind={plate?.content_kind} filename={plate?.filename ?? model.files[0]?.filename ?? ""} large />
      )}
      {several && (
        <>
          <Tooltip title={t("detail.previousImage")}>
            <IconButton
              aria-label={t("detail.previousImage")}
              onClick={() => step(-1)}
              sx={{ ...overlaySx, position: "absolute", left: 8, top: "50%", mt: "-20px" }}
            >
              <ChevronLeftIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("detail.nextImage")}>
            <IconButton
              aria-label={t("detail.nextImage")}
              onClick={() => step(1)}
              sx={{ ...overlaySx, position: "absolute", right: 8, top: "50%", mt: "-20px" }}
            >
              <ChevronRightIcon />
            </IconButton>
          </Tooltip>
          <Box
            aria-live="polite"
            sx={{
              position: "absolute",
              left: 12,
              bottom: 12,
              px: 1,
              py: 0.25,
              borderRadius: "10px",
              typography: "caption",
              bgcolor: shade(0.5),
              color: "common.white",
            }}
          >
            {`${index + 1} / ${pictures.length}`}
          </Box>
        </>
      )}
      {onPreview && (
        <Button
          size="small"
          startIcon={<ViewInArIcon />}
          onClick={onPreview}
          sx={{ ...overlaySx, position: "absolute", right: 12, bottom: 12, px: 1.5 }}
        >
          {t("detail.preview3d")}
        </Button>
      )}
    </Box>
  );
}
