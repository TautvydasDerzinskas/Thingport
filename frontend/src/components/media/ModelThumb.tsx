import { useCallback, useState } from "react";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import ViewInArIcon from "@mui/icons-material/ViewInAr";
import type { DashboardModel } from "../../api/dashboard";
import { printsApi } from "../../api/prints";
import ModelRender from "./ModelRender";
import { useCardPreview } from "../../hooks/useCardPreview";

type Props = {
  model: Pick<DashboardModel, "name" | "thumb_url" | "photo_url" | "render_url">;
  /** Width and height, in px. */
  size: number;
};

/**
 * A model's small picture in a row, led as the model cards are: the model's picture, or its render tinted with the
 * render colour. Either stands in for the other where it's missing.
 */
export default function ModelThumb({ model, size }: Props) {
  const [preference] = useCardPreview();
  // The render that couldn't be shown, so a new one for this row still gets its try.
  const [failedRender, setFailedRender] = useState<string | null>(null);
  const onUnavailable = useCallback(() => setFailedRender(model.render_url), [model.render_url]);

  // Hidden until the choice is known, so the lists don't flash the wrong picture.
  if (preference === null) return <Box sx={{ width: size, height: size }} />;
  // The model's own picture -- which for one drawn in colours of its own is that drawing, not the grey thumbnail
  // beside it. The thumbnail still holds the row while a render loads, picture of its own or not.
  const photo = model.photo_url ? printsApi.fileUrl(model.photo_url) : undefined;
  const standIn = model.thumb_url ? printsApi.fileUrl(model.thumb_url) : undefined;
  const avatar = (src?: string) => (
    <Avatar src={src} variant="rounded" sx={{ width: size, height: size, color: "text.disabled" }}>
      <ViewInArIcon fontSize="small" />
    </Avatar>
  );
  const photoAvatar = avatar(photo);
  const renderUrl =
    model.render_url && model.render_url !== failedRender && (preference === "renders" || !photo)
      ? model.render_url
      : null;
  if (!renderUrl) return photoAvatar;
  return (
    <Box sx={{ width: size, height: size, borderRadius: 1, overflow: "hidden" }}>
      <ModelRender
        key={renderUrl}
        url={renderUrl}
        alt={model.name}
        onUnavailable={onUnavailable}
        placeholder={standIn ? avatar(standIn) : undefined}
      />
    </Box>
  );
}
