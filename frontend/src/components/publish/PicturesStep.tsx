import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutline";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutline";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import type { PublishForm, PublishInput } from "../../api/publish";
import { printsApi } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";
import InlineNote from "../InlineNote";
import { menuPosition, reopenContextMenuBelow } from "../Layout/ConfigurationDialog/AppTiles";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  onChange: (changes: Partial<PublishInput>) => void;
};

/** The model's pictures to send, in order, the first its cover: a click picks one or drops it, the star makes it the
 *  cover; right-click has both. */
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
  // A picture's right-click menu: which one, and where.
  const [menu, setMenu] = useState<{ id: string; at: { top: number; left: number } } | null>(null);
  const closeMenu = () => setMenu(null);
  const menuAt = menu ? picked.indexOf(menu.id) : -1;
  const menuPicture = menu ? form.pictures.find((p) => p.id === menu.id) : undefined;
  const tooFew = picked.length < rules.minPictures;
  const tooMany = picked.length > rules.maxPictures;
  // Sites review a public model, and most turn down one with no photo of it printed: amber once it's going public with
  // Thingport's renders alone.
  const renders = new Set(form.pictures.filter((p) => p.generated).map((p) => p.id));
  const rendersOnly = picked.length > 0 && picked.every((id) => renders.has(id));

  return (
    <>
      <Typography variant="body2" color={tooFew || tooMany ? "error" : "text.secondary"} sx={{ mb: 1.5 }}>
        {t("publish.pictures.count", { count: picked.length, min: rules.minPictures, max: rules.maxPictures })}
      </Typography>
      {rules.visibilities.includes("public") && (
        <InlineNote tone={input.visibility === "public" && rendersOnly ? "warning" : "info"} sx={{ mt: -0.5, mb: 1.5 }}>
          {t("publish.pictures.realPhotos")}
        </InlineNote>
      )}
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
                onContextMenu={(event) => {
                  // Focus goes back to the picture as its menu closes.
                  event.currentTarget.focus();
                  setMenu({ id, at: menuPosition(event) });
                }}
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
                    // A click on it is the picture's.
                    pointerEvents: "none",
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
                  sx={{ position: "absolute", top: 6, right: 6, color: "warning.main", pointerEvents: "none" }}
                />
              )}
            </Box>
          );
        })}
      </Box>
      <Menu
        open={Boolean(menu)}
        onClose={closeMenu}
        onContextMenu={(event) => reopenContextMenuBelow(event, closeMenu)}
        anchorReference="anchorPosition"
        anchorPosition={menu?.at}
        slotProps={{
          list: {
            "aria-label": menuPicture?.generated ? t("publish.pictures.render") : t("publish.pictures.photo"),
          },
        }}
      >
        {menu && menuAt !== 0 && (
          <MenuItem
            onClick={() => {
              closeMenu();
              makeCover(menu.id);
            }}
          >
            <ListItemIcon>
              <StarBorderIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("publish.pictures.makeCover")}</ListItemText>
          </MenuItem>
        )}
        {menu && (
          <MenuItem
            onClick={() => {
              closeMenu();
              toggle(menu.id);
            }}
          >
            <ListItemIcon>
              {menuAt >= 0 ? <RemoveCircleOutlineIcon fontSize="small" /> : <AddCircleOutlineIcon fontSize="small" />}
            </ListItemIcon>
            <ListItemText>{t(menuAt >= 0 ? "publish.pictures.leaveOut" : "publish.pictures.pick")}</ListItemText>
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
