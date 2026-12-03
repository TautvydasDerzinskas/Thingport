import React from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Collapse from "@mui/material/Collapse";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Step from "@mui/material/Step";
import StepLabel from "@mui/material/StepLabel";
import Stepper from "@mui/material/Stepper";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { UnauthorizedError } from "../../api/client";
import { providersApi, type SlotState } from "../../api/providers";
import { useConfirm } from "../../components/ConfirmProvider";
import { ProviderLogo } from "../../components/Layout/ConfigurationDialog/providerLogos";
import { useToast } from "../../components/ToastProvider";
import { providerDocsUrl } from "../../constants/providerFacts";
import { refreshProviders, useProviders } from "../../hooks/useProviders";
import { copyText } from "../../utils/clipboard";
import { MANIFESTS } from "../index.generated";
import { THINGIVERSE_CALLBACK_URL } from "./urls.generated";

const ID = MANIFESTS.thingiverse.id;
const SLOT = "publish";
const APPS_URL = `${MANIFESTS.thingiverse.site}/developers/my-apps`;
const DOCS_URL = `${providerDocsUrl(ID)}#your-own-thingiverse-account`;
/** How often the instance is asked whether Grab has sent the sign-in in. */
const POLL_MS = 2500;

type Screen = "app" | "allow" | "done";

const enter = keyframes`
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
`;
const pop = keyframes`
  0% { opacity: 0; transform: scale(0.6); }
  70% { opacity: 1; transform: scale(1.08); }
  100% { transform: scale(1); }
`;
const noMotion = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

type Props = { open: boolean; onClose: () => void; onUnauthorized?: () => void };

/** How a sign-in seen waiting ended, by the account's status since: answered, so the account shows, turned down by
 *  Thingiverse already too where it's expired; unanswered past its time, which an account connected before looks like
 *  otherwise; or not yet. */
export function waitEnded(slot: SlotState | undefined): "answered" | "timedOut" | null {
  if (slot?.pending) return null;
  if (slot?.timedOut) return "timedOut";
  return slot?.status === "connected" || slot?.status === "expired" ? "answered" : null;
}

/** The screen once the account's status comes in or changes: a sign-in started here goes on, else the account, or
 *  setting the app up. */
export function screenForStatus(current: Screen, signedIn: boolean): Screen {
  if (current === "allow") return current;
  return signedIn ? "done" : "app";
}

/** Connects the user's own Thingiverse account, through an app of their own: step one sets the app up, step two has
 *  Thingiverse ask them to allow it, and Thingport Grab, or a pasted address, brings the token back. */
export default function ThingiverseAccountDialog({ open, onClose, onUnauthorized }: Props) {
  const { t } = useTranslation(["providers", "common"]);
  const confirm = useConfirm();
  const showToast = useToast();
  const slot = useProviders()?.find((p) => p.id === ID)?.slots[SLOT];
  const signedIn = slot?.status === "connected" || slot?.status === "expired";
  const [screen, setScreen] = React.useState<Screen>(signedIn ? "done" : "app");
  const [clientId, setClientId] = React.useState("");
  const [authorizeUrl, setAuthorizeUrl] = React.useState<string | null>(null);
  const [allowed, setAllowed] = React.useState(false);
  const [pasteOpen, setPasteOpen] = React.useState(false);
  const [pasted, setPasted] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Grab's answer is a sign-in that was waiting and isn't any more: one already connected looks the same before it.
  const sawPending = React.useRef(false);

  // It may open before the providers' state is known.
  React.useEffect(() => setScreen((current) => screenForStatus(current, signedIn)), [signedIn]);

  const fail = (err: unknown) => {
    if (err instanceof UnauthorizedError) onUnauthorized?.();
    else setError(err instanceof Error && err.message ? err.message : t("common:error"));
  };

  const ended = waitEnded(slot);
  React.useEffect(() => {
    if (screen !== "allow") return;
    if (slot?.pending) sawPending.current = true;
    else if (!sawPending.current || !ended) return;
    else if (ended === "answered") setScreen("done");
    else {
      setError(t("thingiverse.account.timedOut"));
      setScreen("app");
    }
  }, [screen, slot?.pending, ended, t]);

  // A refresh that failed after a change was saved leaves the account's state behind it: asked again until it comes.
  const [behind, setBehind] = React.useState(false);
  const refresh = React.useCallback(
    () =>
      refreshProviders().then(
        () => setBehind(false),
        () => setBehind(true),
      ),
    [],
  );

  React.useEffect(() => {
    if (!open || (screen !== "allow" && !behind)) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, screen, behind, refresh]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const answer = await providersApi.saveConnection(ID, SLOT, { client_id: clientId.trim() });
      // Without the page to allow it on, the next step has nothing to offer: this one stays, to try again.
      if (typeof answer.authorize_url !== "string" || !answer.authorize_url) throw new Error(t("common:error"));
      sawPending.current = false;
      setAuthorizeUrl(answer.authorize_url);
      setAllowed(false);
      // The sign-in seen waiting before the step opens tells Grab's answer from one already connected; a refresh that
      // fails shows its error here instead.
      await refreshProviders();
      setScreen("allow");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const savePasted = async () => {
    setBusy(true);
    setError(null);
    try {
      await providersApi.saveConnection(ID, SLOT, { token: pasted.trim() });
      await refresh();
      setScreen("done");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    const ok = await confirm({
      title: t("thingiverse.account.disconnectTitle"),
      message: t("thingiverse.account.disconnectMessage"),
      confirmLabel: t("thingiverse.account.disconnect"),
      destructive: true,
    });
    if (!ok) return;
    // Busy until it's done, so a sign-in can't start under it and be sent back to the first step.
    setBusy(true);
    try {
      await providersApi.saveConnection(ID, SLOT, { token: null });
      await refresh();
      setScreen("app");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const copyCallback = async () => {
    try {
      await copyText(THINGIVERSE_CALLBACK_URL);
      showToast({ message: t("thingiverse.account.copied"), severity: "success" });
    } catch {
      showToast({ message: t("common:error"), severity: "error" });
    }
  };

  const reconnect = () => {
    setError(null);
    setScreen("app");
  };

  const expired = slot?.status === "expired";
  const step = screen === "app" ? 0 : screen === "allow" ? 1 : 2;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="thingiverse-account-title">
      <DialogTitle id="thingiverse-account-title" sx={{ display: "flex", alignItems: "center", gap: 1.25, pb: 1 }}>
        <ProviderLogo id={ID} size={26} />
        <Box component="span" sx={{ flex: 1 }}>
          {t("thingiverse.account.title")}
        </Box>
        <Tooltip title={t("thingiverse.account.guide")}>
          <IconButton
            size="small"
            component="a"
            href={DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("thingiverse.account.guide")}
          >
            <HelpOutlineIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </DialogTitle>

      <Stepper activeStep={step} sx={{ px: 3, pb: 1 }}>
        <Step completed={step > 0}>
          <StepLabel>{t("thingiverse.account.steps.app")}</StepLabel>
        </Step>
        <Step completed={step > 1 && !expired}>
          <StepLabel error={step > 1 && expired}>{t("thingiverse.account.steps.allow")}</StepLabel>
        </Step>
      </Stepper>

      <DialogContent key={screen} sx={{ minHeight: 210, animation: `${enter} 200ms ease-out`, ...noMotion }}>
        {screen === "app" && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {t("thingiverse.account.createApp")}{" "}
              <Link href={APPS_URL} target="_blank" rel="noopener noreferrer">
                {APPS_URL.replace(/^https:\/\/www\./, "")}
              </Link>
            </Typography>
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "auto 1fr",
                columnGap: 2,
                rowGap: 1,
                alignItems: "center",
                p: 1.5,
                border: 1,
                borderStyle: "dashed",
                borderColor: "divider",
                borderRadius: 2,
                fontSize: "0.8125rem",
              }}
            >
              <Typography variant="body2" color="text.secondary">
                {t("thingiverse.account.name")}
              </Typography>
              <Typography variant="body2">{t("thingiverse.account.nameValue")}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t("thingiverse.account.callback")}
              </Typography>
              <Stack direction="row" alignItems="center" spacing={0.5} sx={{ minWidth: 0 }}>
                <Box
                  component="code"
                  sx={{ fontSize: "0.8125rem", px: 0.75, py: 0.25, borderRadius: 1, bgcolor: "action.hover" }}
                >
                  {THINGIVERSE_CALLBACK_URL}
                </Box>
                <Tooltip title={t("thingiverse.account.copy")}>
                  <IconButton
                    size="small"
                    onClick={() => void copyCallback()}
                    aria-label={t("thingiverse.account.copy")}
                  >
                    <ContentCopyIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Box>
            <TextField
              size="small"
              fullWidth
              label={t("thingiverse.account.clientId")}
              placeholder={t("thingiverse.account.clientIdPlaceholder")}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && clientId.trim() && !busy) void start();
              }}
              disabled={busy}
              autoComplete="off"
              // oxlint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
            />
          </Stack>
        )}

        {screen === "allow" && (
          <Stack spacing={2} alignItems="center" sx={{ pt: 1 }}>
            <Button
              variant="contained"
              size="large"
              component="a"
              href={authorizeUrl ?? undefined}
              target="_blank"
              rel="noopener"
              disabled={!authorizeUrl}
              endIcon={<OpenInNewIcon />}
              onClick={() => setAllowed(true)}
            >
              {t("thingiverse.account.allow")}
            </Button>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ color: "text.secondary", minHeight: 20 }}>
              {allowed && <CircularProgress size={14} />}
              <Typography variant="body2" color="text.secondary">
                {t(allowed ? "thingiverse.account.waiting" : "thingiverse.account.allowHint")}
              </Typography>
            </Stack>
            <Box sx={{ alignSelf: "stretch", borderTop: 1, borderColor: "divider", pt: 1 }}>
              <Button
                size="small"
                color="inherit"
                onClick={() => setPasteOpen((v) => !v)}
                aria-expanded={pasteOpen}
                startIcon={
                  <ExpandMoreIcon
                    sx={{
                      transform: pasteOpen ? "rotate(180deg)" : "none",
                      transition: "transform 200ms",
                      "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                    }}
                  />
                }
                sx={{ color: "text.secondary", textTransform: "none" }}
              >
                {t("thingiverse.account.noGrab")}
              </Button>
              <Collapse in={pasteOpen}>
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                  <TextField
                    size="small"
                    fullWidth
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && pasted.trim() && !busy) void savePasted();
                    }}
                    placeholder={t("thingiverse.account.pastePlaceholder")}
                    aria-label={t("thingiverse.account.noGrab")}
                    disabled={busy}
                    autoComplete="off"
                  />
                  <Button variant="contained" onClick={() => void savePasted()} disabled={busy || !pasted.trim()}>
                    {t("thingiverse.account.save")}
                  </Button>
                </Stack>
              </Collapse>
            </Box>
          </Stack>
        )}

        {screen === "done" && (
          <Stack spacing={1} alignItems="center" sx={{ pt: 2, textAlign: "center" }}>
            {expired ? (
              <ErrorOutlineIcon color="warning" sx={{ fontSize: 44 }} />
            ) : (
              <CheckCircleIcon color="success" sx={{ fontSize: 44, animation: `${pop} 300ms ease-out`, ...noMotion }} />
            )}
            <Typography variant="subtitle1" fontWeight={600} sx={{ color: (theme) => theme.thingport.headingText }}>
              {expired
                ? t("thingiverse.account.expired")
                : t("thingiverse.account.connectedAs", { account: slot?.account ?? "" })}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {t(expired ? "thingiverse.account.expiredNote" : "thingiverse.account.connectedNote")}
            </Typography>
          </Stack>
        )}

        {error && (
          <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
      </DialogContent>

      <DialogActions>
        {screen === "allow" && (
          <Button onClick={() => setScreen("app")} disabled={busy}>
            {t("thingiverse.account.back")}
          </Button>
        )}
        {screen === "done" && signedIn && (
          <Button color="error" onClick={() => void disconnect()} disabled={busy}>
            {t("thingiverse.account.disconnect")}
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        {screen === "done" ? (
          <>
            <Button onClick={reconnect} variant={expired ? "contained" : "text"} disabled={busy}>
              {t("thingiverse.account.reconnect")}
            </Button>
            {!expired && (
              <Button variant="contained" onClick={onClose}>
                {t("thingiverse.account.done")}
              </Button>
            )}
          </>
        ) : (
          <Button onClick={onClose}>{t("common:cancel")}</Button>
        )}
        {screen === "app" && (
          <Button
            variant="contained"
            onClick={() => void start()}
            disabled={busy || !clientId.trim()}
            startIcon={busy ? <CircularProgress size={14} /> : undefined}
          >
            {t("thingiverse.account.next")}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
