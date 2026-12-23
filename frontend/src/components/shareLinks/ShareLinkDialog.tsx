import React from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import { UnauthorizedError } from "../../api/client";
import {
  shareLinkAddress,
  shareLinksApi,
  type ShareLink,
  type ShareLinkDays,
  type ShareLinkPatch,
} from "../../api/shareLinks";
import { refreshSocialStatus } from "../../hooks/useSocialStatus";
import { copyText } from "../../utils/clipboard";
import { useConfirm } from "../ConfirmProvider";
import Segmented from "../controls/Segmented";
import HelpTip from "../HelpTip";
import { useToast } from "../ToastProvider";
import { expiryText } from "./expiryText";

type Props = {
  printId: string;
  title: string;
  onClose: () => void;
  /** The link as it now is, or null once it's gone. */
  onChanged?: (link: ShareLink | null) => void;
  onUnauthorized?: () => void;
};

const DAYS = { "7": 7, "30": 30, never: null } as const satisfies Record<string, ShareLinkDays>;
type DaysKey = keyof typeof DAYS;

/** The avatar menu lists the links only while there are any, so it's told. */
const removeLink = (id: string) => shareLinksApi.remove(id).finally(() => void refreshSocialStatus());

/** A model's share link, made as this opens when it has none, with its settings under it, saved as they change. One
 *  made here and closed without being copied is removed again: looking leaves no public link behind. */
export default function ShareLinkDialog({ printId, title, onClose, onChanged, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const confirm = useConfirm();
  const showToast = useToast();
  const [link, setLink] = React.useState<ShareLink | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  // The lifetime picked here. A link from before only has the day it ends, which says nothing of what was picked.
  const [days, setDays] = React.useState<DaysKey | null>(null);
  // Not passed on by this opening yet; one that was there before isn't this opening's to remove.
  const unused = React.useRef(true);
  // One request for each opening, though an effect may run twice: a second would find the first's link already there.
  const asked = React.useRef<{ attempt: number; request: ReturnType<typeof shareLinksApi.ensure> } | null>(null);
  const unauthorized = React.useRef(onUnauthorized);
  React.useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  React.useEffect(() => {
    let active = true;
    if (asked.current?.attempt !== attempt) asked.current = { attempt, request: shareLinksApi.ensure(printId) };
    setFailed(null);
    asked.current.request.then(
      ({ link: found, created }) => {
        if (!active) return;
        setLink(found);
        unused.current = created;
        if (created) setDays("30");
        else if (!found.expires_at) setDays("never");
      },
      (err: unknown) => {
        if (!active) return;
        if (err instanceof UnauthorizedError) unauthorized.current?.();
        else setFailed(err instanceof Error ? err.message : t("models:shareLinks.loadFailed"));
      },
    );
    return () => {
      active = false;
    };
  }, [printId, attempt, t]);

  // Closed, or left some other way, such as the browser's Back; also while it's still being made.
  const open = React.useRef(false);
  React.useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      // A moment later, as React's strict mode takes a dialog down and straight back up.
      window.setTimeout(() => {
        if (open.current || !unused.current) return;
        void asked.current?.request
          .then(({ link: made, created }) => (created ? removeLink(made.id) : undefined))
          .catch(() => undefined);
      });
    };
  }, []);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const keep = () => {
    if (!unused.current) return;
    unused.current = false;
    void refreshSocialStatus();
    if (link) onChanged?.(link);
  };

  const copy = async () => {
    if (!link) return;
    try {
      await copyText(shareLinkAddress(link));
      keep();
      setCopied(true);
    } catch {
      showToast({ message: t("models:shareLinks.copyFailed"), severity: "error" });
    }
  };

  const save = async (patch: ShareLinkPatch, picked?: DaysKey) => {
    if (!link) return;
    const before = { link, days };
    if (patch.allow_download !== undefined) setLink({ ...link, allow_download: patch.allow_download });
    if (picked) setDays(picked);
    setSaving(true);
    try {
      const saved = await shareLinksApi.update(link.id, patch);
      setLink(saved);
      if (!unused.current) onChanged?.(saved);
    } catch (err) {
      setLink(before.link);
      setDays(before.days);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("models:shareLinks.saveFailed"), severity: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!link) return;
    // Nobody has one that was never copied: nothing to ask about.
    if (!unused.current) {
      const confirmed = await confirm({
        message: t("models:shareLinks.confirmDelete", { name: title }),
        destructive: true,
      });
      if (!confirmed) return;
    }
    setSaving(true);
    try {
      await removeLink(link.id);
      if (!unused.current) onChanged?.(null);
      unused.current = false;
      onClose();
    } catch (err) {
      setSaving(false);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("models:shareLinks.deleteFailed"), severity: "error" });
    }
  };

  const heading = React.useId();
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={heading}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, pr: 1.5 }}>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <span id={heading}>{t("models:shareLinks.title")}</span>
          <HelpTip text={t("models:shareLinks.help")} />
          <Typography variant="body2" color="text.secondary" noWrap title={title}>
            {title}
          </Typography>
        </Box>
        <Tooltip title={t("common:close")}>
          <IconButton onClick={onClose} aria-label={t("common:close")} sx={{ alignSelf: "flex-start" }}>
            <CloseIcon />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent>
        {failed ? (
          <Alert
            severity="error"
            action={
              <Button color="inherit" size="small" onClick={() => setAttempt((count) => count + 1)}>
                {t("common:retry")}
              </Button>
            }
          >
            {failed}
          </Alert>
        ) : (
          <Stack spacing={2}>
            <Box
              sx={{
                display: "flex",
                border: 1,
                borderColor: "divider",
                borderRadius: "8px",
                overflow: "hidden",
                "&:focus-within": { borderColor: "primary.main" },
              }}
            >
              {link ? (
                <InputBase
                  fullWidth
                  readOnly
                  value={shareLinkAddress(link)}
                  onFocus={(event) => event.target.select()}
                  // Copied by hand counts too. Neither way while a setting saves: the link may still allow more than shown.
                  onCopy={(event) => (saving ? event.preventDefault() : keep())}
                  inputProps={{ "aria-label": t("models:shareLinks.address") }}
                  sx={{ px: 1.5, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.8rem" }}
                />
              ) : (
                <Skeleton sx={{ flex: 1, mx: 1.5 }} />
              )}
              <Button
                variant="contained"
                disableElevation
                disabled={!link || saving}
                onClick={() => void copy()}
                startIcon={copied ? <CheckIcon /> : <ContentCopyIcon />}
                sx={{ borderRadius: 0, flexShrink: 0, minWidth: 120 }}
              >
                <span aria-live="polite">{t(copied ? "models:shareLinks.copied" : "models:shareLinks.copy")}</span>
              </Button>
            </Box>
            {link?.expired && <Alert severity="warning">{t("models:shareLinks.expiredHint")}</Alert>}
            <Row label={t("models:shareLinks.access")}>
              <Segmented
                label={t("models:shareLinks.access")}
                value={link?.allow_download === false ? "view" : "download"}
                disabled={!link || saving}
                options={[
                  { value: "view", label: t("models:shareLinks.view") },
                  { value: "download", label: t("models:shareLinks.viewDownload") },
                ]}
                onChange={(value) => void save({ allow_download: value === "download" })}
              />
            </Row>
            {link?.model.sharing_forbidden && <Alert severity="warning">{t("models:shareLinks.licenceWarning")}</Alert>}
            <Row
              label={t("models:shareLinks.expires")}
              hint={link && !link.expired && link.expires_at ? expiryText(link, t, i18n.language) : undefined}
            >
              <Segmented<DaysKey | "">
                label={t("models:shareLinks.expires")}
                value={days ?? ""}
                disabled={!link || saving}
                options={[
                  { value: "7", label: t("models:shareLinks.days7") },
                  { value: "30", label: t("models:shareLinks.days30") },
                  { value: "never", label: t("models:shareLinks.never") },
                ]}
                onChange={(value) => value && void save({ expires_in_days: DAYS[value] }, value)}
              />
            </Row>
            <Button
              color="error"
              startIcon={<DeleteOutlineIcon />}
              disabled={!link || saving}
              onClick={() => void remove()}
              sx={{ alignSelf: "flex-start" }}
            >
              {t("models:shareLinks.delete")}
            </Button>
          </Stack>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
      <Box>
        <Typography variant="body2" fontWeight={600}>
          {label}
        </Typography>
        {hint && (
          <Typography variant="caption" color="text.secondary">
            {hint}
          </Typography>
        )}
      </Box>
      {children}
    </Box>
  );
}
