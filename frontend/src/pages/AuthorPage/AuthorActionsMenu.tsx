import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import useMediaQuery from "@mui/material/useMediaQuery";

type Props = {
  onEdit: () => void;
};

/** The "..." menu for an author, in the page header. */
export default function AuthorActionsMenu({ onEdit }: Props) {
  const { t } = useTranslation(["models", "common"]);
  const menuId = useId();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = anchorEl !== null;
  const closeMenu = () => setAnchorEl(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });

  return (
    <>
      <Tooltip title={t("common:moreActions")}>
        <IconButton
          size="small"
          onClick={(e) => setAnchorEl(e.currentTarget)}
          aria-label={t("common:moreActions") ?? undefined}
          aria-haspopup="menu"
          aria-expanded={open || undefined}
          aria-controls={open ? menuId : undefined}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu
        id={menuId}
        anchorEl={anchorEl}
        open={open}
        onClose={closeMenu}
        transitionDuration={reducedMotion ? 0 : "auto"}
      >
        <MenuItem
          onClick={() => {
            closeMenu();
            onEdit();
          }}
        >
          <ListItemIcon>
            <EditOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("models:author.editAuthor.edit")}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}
