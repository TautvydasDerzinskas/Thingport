import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import InputAdornment from "@mui/material/InputAdornment";
import Paper from "@mui/material/Paper";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import LinkIcon from "@mui/icons-material/Link";
import { UnauthorizedError } from "../../api/client";
import { printsApi, SiteLinkError, type Print } from "../../api/prints";
import { importProviderInfo } from "../../constants/importProviders";
import { modelLinkOf } from "../../utils/importLinkDetection";
import HelpTip from "../HelpTip";
import { ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import { useToast } from "../ToastProvider";
import { SITE_LINK_ERROR_PROBLEMS, SITE_LINK_LIMIT, siteLinkProblem, type SiteLinkProblem } from "./siteLinkProblem";

const appear = keyframes`
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
`;

type Props = {
  print: Print;
  onClose: () => void;
  onAdded: (print: Print) => void;
  onUnauthorized?: () => void;
};

/** Adds the model's page on another site: paste its link, see the site it's on, add. Nothing is read from the site. */
export default function AddSiteLinkDialog({ print, onClose, onAdded, onUnauthorized }: Props) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [adding, setAdding] = useState(false);
  // What the backend refused, for the link it was asked about.
  const [refused, setRefused] = useState<{ link: string; problem: SiteLinkProblem | null; message: string } | null>(
    null,
  );

  const url = link.trim();
  const problem = url ? siteLinkProblem(url, print) : null;
  const page = url && !problem ? modelLinkOf(url) : null;
  const providerLabel = importProviderInfo(page?.provider)?.label ?? page?.provider ?? "";
  const refusal = refused?.link === url ? refused : null;
  const shownProblem = problem ?? refusal?.problem ?? null;
  // A refusal the dialog can name stands for the link; any other (the network down) can be tried again.
  const canAdd = Boolean(page) && !refusal?.problem && !adding;

  const submit = async () => {
    if (!page || !canAdd) return;
    setAdding(true);
    setRefused(null);
    try {
      const updated = await printsApi.addSiteLink(print.id, url);
      onAdded(updated);
      showToast({ message: t("models:siteLinks.added", { provider: providerLabel }) });
      onClose();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      const known = err instanceof SiteLinkError && err.code ? (SITE_LINK_ERROR_PROBLEMS[err.code] ?? null) : null;
      setRefused({ link: url, problem: known, message: err instanceof Error ? err.message : "" });
    } finally {
      setAdding(false);
    }
  };

  return (
    <Dialog
      open
      onClose={adding ? undefined : onClose}
      fullWidth
      maxWidth="xs"
      // Once open: the dialog's focus trap takes focus to its container after the field's autoFocus, as in RenameDialog.
      TransitionProps={{ onEntered: () => input.current?.focus() }}
    >
      <DialogTitle>
        {t("models:siteLinks.title")}
        <HelpTip text={t("models:siteLinks.help")} />
        <Typography variant="body2" color="text.secondary" noWrap>
          {print.title || print.name}
        </Typography>
      </DialogTitle>
      <DialogContent>
        <TextField
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          inputRef={input}
          fullWidth
          size="small"
          margin="dense"
          label={t("models:siteLinks.label")}
          placeholder={t("models:siteLinks.placeholder") ?? undefined}
          value={link}
          disabled={adding}
          error={Boolean(shownProblem)}
          helperText={
            shownProblem ? t(`models:siteLinks.problem.${shownProblem}`, { limit: SITE_LINK_LIMIT }) : undefined
          }
          onChange={(event) => setLink(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  {page ? <ProviderLogo id={page.provider} size={20} /> : <LinkIcon fontSize="small" />}
                </InputAdornment>
              ),
            },
          }}
        />
        {page && !shownProblem && (
          <Paper
            variant="outlined"
            key={`${page.provider}:${page.externalId}`}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1.5,
              p: 1.25,
              mt: 1.5,
              animation: `${appear} 200ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            <ProviderLogo id={page.provider} size={28} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" fontWeight={600}>
                {providerLabel}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap component="div">
                {t("models:siteLinks.modelId", { id: page.externalId })}
              </Typography>
            </Box>
            <CheckCircleIcon color="primary" fontSize="small" aria-hidden />
          </Paper>
        )}
        {refusal && !refusal.problem && (
          <Alert severity="error" sx={{ mt: 1.5 }}>
            {refusal.message || t("models:siteLinks.failed")}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={adding}>
          {t("common:cancel")}
        </Button>
        <Button
          variant="contained"
          onClick={() => void submit()}
          disabled={!canAdd}
          startIcon={adding ? <CircularProgress size={14} /> : undefined}
        >
          {adding ? t("models:siteLinks.adding") : t("models:siteLinks.add")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
