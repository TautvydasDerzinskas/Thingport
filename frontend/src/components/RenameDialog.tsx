import { useEffect, useLayoutEffect, useRef, useState } from "react";
import CircularProgress from "@mui/material/CircularProgress";
import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import TextField from "@mui/material/TextField";

type Props = {
  /** Null keeps it closed. */
  value: string | null;
  title: string;
  label?: string;
  /** An empty name is allowed for a feature, which then shows its type and number. */
  allowEmpty?: boolean;
  maxLength: number;
  /** The button's label, Save when left out: Create for a name given to something new. */
  saveLabel?: string;
  /** Selects the name it opens with, so typing replaces a suggested one. */
  selectOnOpen?: boolean;
  onClose: () => void;
  /** A promise keeps the dialog open until it settles: it closes when it resolves, and shows the error's message,
   *  ready for another name, when it rejects. */
  onSave: (name: string) => void | Promise<unknown>;
};

export default function RenameDialog({
  value,
  title,
  label,
  allowEmpty,
  maxLength,
  saveLabel,
  selectOnOpen,
  onClose,
  onSave,
}: Props) {
  const { t } = useTranslation("common");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (value === null) return;
    setText(value);
    setError(null);
    setSaving(false);
  }, [value]);
  // Back to the field with the reason it was refused, once it's enabled again: a disabled one takes no focus.
  useEffect(() => {
    if (error && !saving) input.current?.focus();
  }, [error, saving]);
  const valid = allowEmpty || text.trim().length > 0;
  const close = () => {
    if (!saving) onClose();
  };
  const save = () => {
    if (!valid || saving) return;
    const pending = onSave(text.trim());
    if (!(pending instanceof Promise)) return onClose();
    setSaving(true);
    setError(null);
    pending.then(
      () => {
        setSaving(false);
        onClose();
      },
      (reason: unknown) => {
        setSaving(false);
        setError(reason instanceof Error && reason.message ? reason.message : t("saveFailed"));
      },
    );
  };
  return (
    <Dialog
      open={value !== null}
      onClose={close}
      fullWidth
      maxWidth="xs"
      // Once open: a menu that opened it gives focus back to its button as it closes, after the field's autoFocus.
      TransitionProps={{
        onEntered: () => {
          input.current?.focus();
          if (selectOnOpen) input.current?.select();
        },
      }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <TextField
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          fullWidth
          size="small"
          label={label ?? t("name")}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          disabled={saving}
          error={Boolean(error)}
          helperText={error ?? undefined}
          inputRef={input}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            save();
          }}
          slotProps={{ htmlInput: { maxLength } }}
          sx={{ mt: 1 }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={saving}>
          {t("cancel")}
        </Button>
        <Button
          variant="contained"
          disableElevation
          disabled={!valid || saving}
          onClick={save}
          startIcon={saving ? <CircularProgress size={14} color="inherit" /> : undefined}
          aria-busy={saving}
        >
          {saveLabel ?? t("save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
