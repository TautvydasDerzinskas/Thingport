import { useId } from "react";
import { useTranslation } from "react-i18next";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import CloseIcon from "@mui/icons-material/Close";
import HelpTip from "../HelpTip";
import ShareLinksTable from "./ShareLinksTable";

/** The user's own share links, from their avatar menu. */
export default function SharedLinksDialog({
  onClose,
  onUnauthorized,
}: {
  onClose: () => void;
  onUnauthorized?: () => void;
}) {
  const { t } = useTranslation(["models", "common"]);
  const heading = useId();
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby={heading}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", pr: 1.5 }}>
        <span id={heading}>{t("models:shareLinks.listTitle")}</span>
        <HelpTip text={t("models:shareLinks.listHelp")} />
        <Tooltip title={t("common:close")}>
          <IconButton onClick={onClose} aria-label={t("common:close")} sx={{ ml: "auto" }}>
            <CloseIcon />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent sx={{ px: { xs: 1, sm: 2 } }}>
        <ShareLinksTable scope="own" onNavigate={onClose} onUnauthorized={onUnauthorized} />
      </DialogContent>
    </Dialog>
  );
}
