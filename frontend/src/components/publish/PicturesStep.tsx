import { useRef } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import type { PublishForm, PublishInput } from "../../api/publish";
import { printsApi } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  onChange: (changes: Partial<PublishInput>) => void;
};

/** The model's pictures to send, in order, the first its cover: a click picks one or drops it, the star makes it the
 *  cover. */
export default function PicturesStep({ form, input, rules, onChange }: Props) {
  const { t } = useTranslation("models");
  const picked = input.pictures;
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const toggle = (id: string) =>
    onChange({ pictures: picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id] });
  const makeCover = (id: string) => {
    onChange({ pictures: [id, ...picked.filter((p) => p !== id)] });
    // Its star goes with it being the cover: the picture itself keeps the focus.
    tiles.current.get(id)?.focus();
  };
  const tooFew = picked.length < rules.minPictures;
  const tooMany = picked.length > rules.maxPictures;

  return (
    <>
      <Typography variant="body2" color={tooFew || tooMany ? "error" : "text.secondary"} sx={{ mb: 1.5 }}>
        {t("publish.pictures.count", { count: picked.length, min: rules.minPictures, max: rules.maxPictures })}
      </Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))", gap: 1 }}>
        {form.pictures.map(({ id, generated, url }) => {
          const at = picked.indexOf(id);
          const label = generated ? t("publish.pictures.render") : t("publish.pictures.photo");
          return (
            <Box key={id} sx={{ position: "relative" }}>
              <ButtonBase
                ref={(node: HTMLButtonElement | null) => {
                  if (node) tiles.current.set(id, node);
                  else tiles.current.delete(id);
                }}
                aria-pressed={at >= 0}
                aria-label={at >= 0 ? t("publish.pictures.picked", { label, n: at + 1 }) : label}
                onClick={() => toggle(id)}
                sx={{
                  display: "block",
                  width: "100%",
                  aspectRatio: "4 / 3",
                  borderRadius: 1,
                  overflow: "hidden",
                  outline: "2px solid",
                  outlineColor: at >= 0 ? "primary.main" : "transparent",
                  outlineOffset: -2,
                  opacity: at >= 0 ? 1 : 0.6,
                  transition: "opacity 150ms ease, outline-color 150ms ease",
                  // A ring of its own outside the tile, so a picked one shows focus too.
                  "&.Mui-focusVisible": {
                    opacity: 1,
                    boxShadow: (theme) =>
                      `0 0 0 2px ${theme.palette.background.paper}, 0 0 0 4px ${theme.palette.text.primary}`,
                  },
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              >
                <Box
                  component="img"
                  src={printsApi.fileUrl(url)}
                  alt=""
                  loading="lazy"
                  sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
              </ButtonBase>
              {at >= 0 && (
                <Box
                  aria-hidden
                  sx={{
                    position: "absolute",
                    top: 4,
                    left: 4,
                    px: 0.75,
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 600,
                    bgcolor: "primary.main",
                    color: "primary.contrastText",
                  }}
                >
                  {at === 0 ? t("publish.pictures.cover") : at + 1}
                </Box>
              )}
              {at > 0 && (
                <Tooltip title={t("publish.pictures.makeCover")}>
                  <IconButton
                    size="small"
                    aria-label={t("publish.pictures.makeCover")}
                    onClick={() => makeCover(id)}
                    sx={{
                      position: "absolute",
                      top: 2,
                      right: 2,
                      bgcolor: "background.paper",
                      "&:hover": { bgcolor: "background.paper" },
                    }}
                  >
                    <StarBorderIcon fontSize="inherit" />
                  </IconButton>
                </Tooltip>
              )}
              {at === 0 && (
                <StarIcon
                  aria-hidden
                  fontSize="small"
                  sx={{ position: "absolute", top: 6, right: 6, color: "warning.main" }}
                />
              )}
            </Box>
          );
        })}
      </Box>
    </>
  );
}
