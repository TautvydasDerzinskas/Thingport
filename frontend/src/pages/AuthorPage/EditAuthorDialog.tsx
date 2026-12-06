import { useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import { authorsApi, type Author, type AuthorPatch } from "../../api/authors";
import { UnauthorizedError } from "../../api/client";
import { newLocalId } from "../../utils/localId";
import { isWebAddress, withScheme } from "../../utils/webAddress";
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
import useMediaQuery from "@mui/material/useMediaQuery";
import HelpTip from "../../components/HelpTip";

const appear = keyframes`from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; }`;
const NAME_MAX_LENGTH = 200;

type Props = {
  author: Author;
  onClose: () => void;
  /** After each save. `keepOpen`: a LICENSE.txt rewrite is still left to retry, so the dialog stays open with its
   *  warning and Retry. */
  onSaved: (author: Author, keepOpen: boolean) => void;
  onUnauthorized?: () => void;
};

/** An imported author's name, bio and links. Nothing is kept until Save. */
export default function EditAuthorDialog({ author, onClose, onSaved, onUnauthorized }: Props) {
  const { t } = useTranslation(["models", "common"]);
  // What the author looked like when the dialog opened, or at its last save: drafts are compared to this, not to a later
  // `author`.
  const [initial, setInitial] = useState(() => ({
    name: author.name ?? "",
    bio: author.bio ?? "",
    links: author.links ?? [],
  }));
  const [name, setName] = useState(initial.name);
  const [bio, setBio] = useState(initial.bio);
  const [links, setLinks] = useState(() => initial.links.map((value) => ({ id: newLocalId(), value })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The name saved while some LICENSE.txt couldn't be rewritten: sending it again retries them. Undefined when none failed.
  const [licenseRetry, setLicenseRetry] = useState<string | null | undefined>(undefined);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });

  const trimmedBio = bio.trim();
  const bioChanged = trimmedBio !== initial.bio.trim();
  const cleanLinks = links.map((link) => withScheme(link.value)).filter(Boolean);
  const linksChanged = cleanLinks.join("\n") !== initial.links.join("\n");
  const linksValid = cleanLinks.every(isWebAddress);
  const trimmedName = name.trim();
  const nameChanged = trimmedName !== initial.name.trim();
  const dirty = bioChanged || linksChanged || nameChanged;

  const setLink = (id: string, value: string) =>
    setLinks((current) => current.map((link) => (link.id === id ? { ...link, value } : link)));
  const completeLink = (id: string, value: string) => {
    if (withScheme(value) !== value.trim()) setLink(id, withScheme(value));
  };
  const send = async (patch: AuthorPatch) => {
    setSaving(true);
    setError(null);
    try {
      const { license_sync_failed: failed, ...saved } = await authorsApi.update(author.id, patch);
      // A save without the name doesn't retry the rewrite, so one that failed before is still left to retry.
      const retryLeft = failed || (licenseRetry !== undefined && patch.name === undefined);
      if (retryLeft) {
        // What was sent is saved, so the form counts from it: only the rewrite is left, for Retry.
        setInitial((current) => ({
          name: patch.name !== undefined ? (patch.name ?? "") : current.name,
          bio: patch.bio !== undefined ? (patch.bio ?? "") : current.bio,
          links: patch.links ?? current.links,
        }));
        if (failed) setLicenseRetry(patch.name);
      }
      onSaved(saved, retryLeft);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(err instanceof Error ? err.message : t("models:author.editAuthor.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const patch: AuthorPatch = {};
    // Only a changed name is sent: sending it rewrites every LICENSE.txt of the author's, which Retry does on purpose.
    if (nameChanged) patch.name = trimmedName || null;
    if (bioChanged) patch.bio = trimmedBio || null;
    if (linksChanged) patch.links = cleanLinks;
    return send(patch);
  };

  return (
    <Dialog
      open
      onClose={() => !saving && onClose()}
      fullWidth
      maxWidth="sm"
      transitionDuration={reduceMotion ? 0 : undefined}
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
                          maxLength: 500,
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
          {licenseRetry !== undefined && (
            <Alert
              severity="warning"
              action={
                <Button color="inherit" size="small" disabled={saving} onClick={() => send({ name: licenseRetry })}>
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
          {t(licenseRetry !== undefined ? "common:close" : "common:cancel")}
        </Button>
        <Button
          variant="contained"
          onClick={save}
          disabled={saving || !dirty || (linksChanged && !linksValid)}
          startIcon={saving ? <CircularProgress size={14} /> : undefined}
        >
          {t("common:save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
