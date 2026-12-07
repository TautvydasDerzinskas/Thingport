import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import { AuthorSaveError, authorsApi, type Author, type AuthorPatch } from "../../api/authors";
import { UnauthorizedError } from "../../api/client";
import { newLocalId } from "../../utils/localId";
import { isWebAddress, LINK_MAX_LENGTH, withScheme } from "../../utils/webAddress";
import { SectionLabel } from "../../components/Layout/ConfigurationDialog/parts";
import TextField from "@mui/material/TextField";
import { BIO_MAX_LENGTH, PROFILE_LINKS_MAX } from "../../constants/profileCovers";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import InputAdornment from "@mui/material/InputAdornment";
import LinkIcon from "@mui/icons-material/Link";
import Tooltip from "@mui/material/Tooltip";
import IconButton from "@mui/material/IconButton";
import CloseIcon from "@mui/icons-material/Close";
import AddIcon from "@mui/icons-material/Add";
import Alert from "@mui/material/Alert";
import { keyframes } from "@emotion/react";
import CircularProgress from "@mui/material/CircularProgress";
import HelpTip from "../../components/HelpTip";
import useMediaQuery from "@mui/material/useMediaQuery";
import { authorFields, authorPatch } from "./authorPatch";
import { licenseOutcome, nextLicenseRequest } from "./licenseRetry";

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; }`;
const NAME_MAX_LENGTH = 200;

type Props = {
  author: Author;
  /** A save, this opening's or an earlier one's, left LICENSE.txt to rewrite: its warning and Retry show. The page keeps
   *  it, so it reaches an editor opened before that save came back. */
  licenseRetryLeft?: boolean;
  onClose: () => void;
  /** After each save. `retryLeft`: a LICENSE.txt rewrite is still left to retry, so the dialog stays open with its
   *  warning and Retry. `keepOpen`: that, or a Retry went through while edits made since are still unsaved.
   *  `licenseLeft`: what this save says of LICENSE.txt, null when it didn't rewrite them (no name sent). */
  /** `request`: the save's number from nextLicenseRequest, which orders its LICENSE.txt outcome. */
  onSaved: (
    author: Author,
    keepOpen: boolean,
    retryLeft: boolean,
    licenseLeft: boolean | null,
    request: number,
  ) => void;
  onUnauthorized?: () => void;
};

/** An imported author's name, bio and links. Nothing is kept until Save. */
export default function EditAuthorDialog({
  author,
  licenseRetryLeft = false,
  onClose,
  onSaved,
  onUnauthorized,
}: Props) {
  const { t } = useTranslation(["models", "common"]);
  // What the author looked like when the dialog opened, or at its last save: drafts are compared to this, not to a later
  // `author`.
  const [initial, setInitial] = useState(() => authorFields(author));
  const [name, setName] = useState(initial.name);
  const [bio, setBio] = useState(initial.bio);
  const [links, setLinks] = useState(() => initial.links.map((value) => ({ id: newLocalId(), value })));
  const [saving, setSaving] = useState(false);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  const [error, setError] = useState<string | null>(null);
  // Some LICENSE.txt still name the author as before a save: Retry rewrites them.
  const licenseRetry = licenseRetryLeft;
  // As it is when a save comes back: an earlier save's failure may have come back while this one was on its way.
  const licenseRetryNow = useRef(licenseRetry);
  // False once the editor is gone: a save's 401 that comes back after it closed isn't passed on.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    licenseRetryNow.current = licenseRetry;
  }, [licenseRetry]);

  const { patch, savable } = authorPatch(initial, { name, bio, links: links.map((link) => link.value) });

  const setLink = (id: string, value: string) =>
    setLinks((current) => current.map((link) => (link.id === id ? { ...link, value } : link)));
  const completeLink = (id: string, value: string) => {
    if (withScheme(value) !== value.trim()) setLink(id, withScheme(value));
  };
  // Retry sends nothing to save: it rewrites the files from the name stored now, which may be one saved since.
  const send = async (sent: AuthorPatch, retry = false) => {
    setSaving(true);
    setError(null);
    const request = nextLicenseRequest();
    try {
      const { license_sync_failed: failed, ...saved } = retry
        ? await authorsApi.retryLicenseFiles(author.id)
        : await authorsApi.update(author.id, sent);
      // A save without the name doesn't rewrite the files, so one that failed before is still left to retry.
      const { left, retryLeft } = licenseOutcome(retry, sent, failed, licenseRetryNow.current);
      // What was sent is saved, so the form counts from it.
      const next = {
        name: sent.name !== undefined ? (sent.name ?? "") : initial.name,
        bio: sent.bio !== undefined ? (sent.bio ?? "") : initial.bio,
        links: sent.links ?? initial.links,
      };
      // Retry saves nothing, so drafts changed since the failed save are still unsaved.
      const unsent =
        Object.keys(authorPatch(next, { name, bio, links: links.map((link) => link.value) }).patch).length > 0;
      const keepOpen = retryLeft || unsent;
      // Also when it closes: the page may keep it open, a later save's LICENSE.txt failure having come back first.
      setInitial(next);
      onSaved(saved, keepOpen, retryLeft, left, request);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        // One from a save whose editor has closed would ask a session renewed since to renew again.
        if (mounted.current) onUnauthorized?.();
        return;
      }
      // The server's reason when it refused; when the request never reached it, the browser's words aren't shown.
      setError(err instanceof AuthorSaveError ? err.message : t("models:author.editAuthor.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  // Only what changed is sent: a name sent rewrites every LICENSE.txt of the author's.
  const save = () => send(patch);

  return (
    <Dialog
      open
      onClose={() => !saving && onClose()}
      fullWidth
      maxWidth="sm"
      transitionDuration={reducedMotion ? 0 : undefined}
    >
      <DialogTitle>{t("models:author.editAuthor.edit")}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ mt: 0.5 }}>
          <Box>
            <SectionLabel>
              {t("models:author.editAuthor.name")}
              <HelpTip text={t("models:author.editAuthor.nameHelp")} />
            </SectionLabel>
            <TextField
              fullWidth
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("models:author.editAuthor.name")}
              disabled={saving}
              helperText={`${name.length} / ${NAME_MAX_LENGTH}`}
              slotProps={{
                htmlInput: { maxLength: NAME_MAX_LENGTH, "aria-label": t("models:author.editAuthor.name") },
                formHelperText: { sx: { textAlign: "right", mx: 0 } },
              }}
            />
          </Box>
          <Box>
            <SectionLabel>
              {t("models:author.editAuthor.bio")}
              <HelpTip text={t("models:author.editAuthor.bioHelp")} />
            </SectionLabel>
            <TextField
              fullWidth
              multiline
              minRows={3}
              maxRows={8}
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              placeholder={t("models:author.editAuthor.bioPlaceholder")}
              disabled={saving}
              helperText={`${bio.length} / ${BIO_MAX_LENGTH}`}
              slotProps={{
                htmlInput: { maxLength: BIO_MAX_LENGTH, "aria-label": t("models:author.editAuthor.bio") },
                formHelperText: { sx: { textAlign: "right", mx: 0 } },
              }}
            />
          </Box>
          <Box>
            <SectionLabel>
              {t("models:author.editProfile.links")}
              <HelpTip text={t("models:author.editAuthor.linksHelp", { count: PROFILE_LINKS_MAX })} />
            </SectionLabel>
            <Stack spacing={1}>
              {links.map((link, index) => {
                const invalid = Boolean(link.value.trim()) && !isWebAddress(withScheme(link.value));
                return (
                  <Stack
                    key={link.id}
                    direction="row"
                    spacing={0.5}
                    alignItems="flex-start"
                    sx={{
                      animation: `${appear} 180ms ease-out`,
                      "@media (prefers-reduced-motion: reduce)": { animation: "none" },
                    }}
                  >
                    <TextField
                      size="small"
                      fullWidth
                      value={link.value}
                      onChange={(event) => setLink(link.id, event.target.value)}
                      onBlur={(event) => completeLink(link.id, event.target.value)}
                      placeholder="https://"
                      disabled={saving}
                      error={invalid}
                      helperText={invalid ? t("models:author.editProfile.linkInvalid") : undefined}
                      slotProps={{
                        input: {
                          startAdornment: (
                            <InputAdornment position="start">
                              <LinkIcon fontSize="small" />
                            </InputAdornment>
                          ),
                        },
                        htmlInput: {
                          inputMode: "url",
                          maxLength: LINK_MAX_LENGTH,
                          "aria-label": t("models:author.editProfile.linkLabel", { n: index + 1 }),
                        },
                      }}
                    />
                    <Tooltip title={t("models:author.editProfile.removeLink")}>
                      <IconButton
                        aria-label={t("models:author.editProfile.removeLink")}
                        disabled={saving}
                        onClick={() => setLinks((current) => current.filter((other) => other.id !== link.id))}
                        sx={{ mt: 0.25 }}
                      >
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                );
              })}
            </Stack>
            {links.length < PROFILE_LINKS_MAX && (
              <Button
                size="small"
                startIcon={<AddIcon />}
                disabled={saving}
                onClick={() => setLinks((current) => [...current, { id: newLocalId(), value: "" }])}
                sx={{ mt: links.length ? 1 : 0 }}
              >
                {t("models:author.editProfile.addLink")}
              </Button>
            )}
          </Box>
          {licenseRetry && (
            <Alert
              severity="warning"
              action={
                <Button color="inherit" size="small" disabled={saving} onClick={() => send({}, true)}>
                  {t("common:retry")}
                </Button>
              }
            >
              {t("models:author.editAuthor.licenseSyncFailed")}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          {/* After a save that left a rewrite to retry, there's nothing left to cancel. */}
          {t(licenseRetry ? "common:close" : "common:cancel")}
        </Button>
        <Button
          variant="contained"
          onClick={save}
          disabled={saving || !savable}
          startIcon={saving ? <CircularProgress size={14} /> : undefined}
        >
          {t("common:save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
