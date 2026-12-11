import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import { keyframes, useTheme } from "@mui/material/styles";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import RestoreRoundedIcon from "@mui/icons-material/RestoreRounded";
import WarningAmberRoundedIcon from "@mui/icons-material/WarningAmberRounded";
import { useTranslation } from "react-i18next";
import { isProviderId, MANIFESTS } from "../../providers/index.generated";
import { statusTint } from "../../theme";
import HelpTip from "../HelpTip";
import type { SupportingItem } from "./SupportingFilesList";

const bandIn = keyframes`
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
`;

/** Over a model's supporting files when some are missing from storage: how many, how many their site can give again,
 *  and for the model's owner, restoring those or removing the entries. Nothing when none is missing. */
export default function MissingFilesBand({
  items,
  provider,
  busy = null,
  onRestore,
  onRemove,
}: {
  items: readonly SupportingItem[];
  /** The provider the model came from (Print.source_provider); none for an upload. */
  provider?: string | null;
  /** What's under way, so its button waits and the other can't start. */
  busy?: "restore" | "remove" | null;
  onRestore?: () => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation(["models"]);
  const theme = useTheme();
  const missing = items.filter((item) => item.missing);
  if (!missing.length) return null;
  const site = provider && isProviderId(provider) ? MANIFESTS[provider].name : null;
  const restorable = missing.filter((item) => item.restore);
  const zip = restorable.some((item) => item.restore === "zip");
  const grab = restorable.some((item) => item.restore === "grab");
  const tint = statusTint(theme, "warning");
  // Someone who can't restore or remove them is told they're gone, and not what the owner can do.
  const owner = Boolean(onRestore || onRemove);
  return (
    <Box
      aria-live="polite"
      sx={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        columnGap: 1,
        rowGap: 0.5,
        mb: 1,
        px: 1.25,
        py: 0.75,
        borderRadius: theme.palette.mode === "dark" ? 0 : 1,
        bgcolor: tint.background,
        animation: `${bandIn} 200ms ease-out`,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <WarningAmberRoundedIcon aria-hidden sx={{ fontSize: 20, color: tint.text }} />
      <Typography variant="body2" sx={{ flex: "1 1 12rem", minWidth: 0, color: tint.text, fontWeight: 600 }}>
        {t("models:supporting.missingCount", { count: missing.length })}
        {owner && restorable.length > 0 && site && (
          <Box component="span" sx={{ fontWeight: 400 }}>
            {" · "}
            {t("models:supporting.missingRestorable", { count: restorable.length })}
          </Box>
        )}
      </Typography>
      <HelpTip
        text={
          !owner
            ? t("models:supporting.missingHelpOthers")
            : grab && site
              ? `${t("models:supporting.missingHelp")} ${t("models:supporting.restoreGrabHelp", { site })}`
              : zip && site
                ? `${t("models:supporting.missingHelp")} ${t("models:supporting.restoreZipHelp", { site })}`
                : t("models:supporting.missingHelp")
        }
      />
      {onRestore && restorable.length > 0 && site && (
        <Button
          size="small"
          color="warning"
          disabled={busy !== null}
          onClick={onRestore}
          startIcon={
            busy === "restore" ? (
              <CircularProgress size={14} color="inherit" />
            ) : (
              <RestoreRoundedIcon fontSize="small" />
            )
          }
          sx={{ color: tint.text }}
        >
          {busy === "restore" ? t("models:supporting.restoring") : t("models:supporting.restoreFrom", { site })}
        </Button>
      )}
      {onRemove && (
        <Button
          size="small"
          color="inherit"
          disabled={busy !== null}
          onClick={onRemove}
          startIcon={
            busy === "remove" ? <CircularProgress size={14} color="inherit" /> : <DeleteOutlineIcon fontSize="small" />
          }
          sx={{ color: "text.secondary" }}
        >
          {t("models:supporting.removeMissing")}
        </Button>
      )}
    </Box>
  );
}
