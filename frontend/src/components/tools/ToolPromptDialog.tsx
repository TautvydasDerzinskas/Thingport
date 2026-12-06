import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Avatar from "@mui/material/Avatar";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CloseIcon from "@mui/icons-material/Close";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import { printsApi } from "../../api/prints";
import { UnauthorizedError } from "../../api/client";
import type { SdkPromptOptions } from "../../sdk/types";

/** What a tool's `ui.prompt()` asks, as the queue keeps it. */
export type PromptQuestion = SdkPromptOptions;

const DEFAULT_MAX = 2000;
const MOST = 10_000;
/** At most this many suggestions, each this long, so a tool can't fill the dialog with them. */
const SUGGESTIONS = 8;
const SUGGESTION_MAX = 40;

export function promptLimit(max: unknown): number {
  return typeof max === "number" && Number.isFinite(max) ? Math.min(Math.max(1, Math.floor(max)), MOST) : DEFAULT_MAX;
}

/** The text with a suggestion added at its end: on a line started for it, or after a comma. */
export function withSuggestion(text: string, suggestion: string): string {
  const kept = text.replace(/[ \t]+$/, "");
  if (!kept.trim()) return suggestion;
  if (kept.endsWith("\n")) return `${kept}${suggestion}`;
  return `${kept}${/[,;]$/.test(kept) ? " " : ", "}${suggestion}`;
}

/** What the box starts with: the tool's value, within the longest answer. */
function startingText(question: PromptQuestion | null): string {
  return typeof question?.value === "string" ? question.value.slice(0, promptLimit(question.maxLength)) : "";
}

type ModelLook = { id: string; name: string; thumbnail: string | null } | { id: string; failed: true };

/** The model a question shows, by its picture and name: null while it's read, `failed` when it can't be. */
function useModelLook(id: string | undefined, onUnauthorized?: () => void) {
  const [look, setLook] = useState<ModelLook | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    printsApi.get(id).then(
      (print) => {
        if (live)
          setLook({ id, name: print.name, thumbnail: print.thumb_url ? printsApi.fileUrl(print.thumb_url) : null });
      },
      (err) => {
        if (err instanceof UnauthorizedError) onUnauthorized?.();
        if (live) setLook({ id, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [id, onUnauthorized]);
  return look?.id === id ? look : null;
}

/**
 * Thingport's question dialog for a tool's `ui.prompt()`: a text box, optional words a click adds, and an answering
 * button, with a second one answering with no text where the tool gave it a label. Closing it answers null.
 */
export default function ToolPromptDialog({
  question,
  onAnswer,
  onUnauthorized,
}: {
  question: (PromptQuestion & { id: number }) | null;
  onAnswer: (text: string | null) => void;
  onUnauthorized?: () => void;
}) {
  const { t } = useTranslation("app");
  // Kept while it closes, so its words don't vanish under the fade.
  const [shown, setShown] = useState(question);
  const [text, setText] = useState(() => startingText(question));
  const input = useRef<HTMLTextAreaElement | null>(null);
  if (question && question.id !== shown?.id) {
    setShown(question);
    setText(startingText(question));
  }
  const found = useModelLook(shown?.model, onUnauthorized);
  const look = found && !("failed" in found) ? found : null;
  const max = promptLimit(shown?.maxLength);
  const suggestions = (shown?.suggestions ?? [])
    .filter((word) => typeof word === "string" && word.trim())
    .slice(0, SUGGESTIONS)
    .map((word) => word.slice(0, SUGGESTION_MAX));

  const answer = (given: string | null) => onAnswer(given === null ? null : given.trim());
  const add = (word: string) => {
    setText((now) => withSuggestion(now, word).slice(0, max));
    // Back in the box, at the end, to go on typing after the words just added.
    requestAnimationFrame(() => {
      const box = input.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  };

  return (
    <Dialog open={Boolean(question)} onClose={() => answer(null)} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ pr: 6 }}>
        {shown?.title}
        <Tooltip title={t("common:cancel")}>
          <IconButton
            aria-label={t("common:cancel")}
            onClick={() => answer(null)}
            size="small"
            sx={{ position: "absolute", right: 12, top: 12 }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 0.5 }}>
          {shown?.message && (
            <Typography variant="body2" color="text.secondary">
              {shown.message}
            </Typography>
          )}
          {/* A model that can't be read is left out: the question can still be answered. */}
          {shown?.model && !(found && "failed" in found) && (
            <Stack direction="row" spacing={1.25} sx={{ alignItems: "center", minWidth: 0 }}>
              {look ? (
                <Avatar variant="rounded" src={look.thumbnail ?? undefined} alt="" sx={{ width: 40, height: 40 }}>
                  <ViewInArOutlinedIcon fontSize="small" />
                </Avatar>
              ) : (
                <Skeleton variant="rounded" width={40} height={40} />
              )}
              <Typography variant="subtitle2" noWrap sx={{ minWidth: 0 }}>
                {look ? look.name : <Skeleton width={140} />}
              </Typography>
            </Stack>
          )}
          <TextField
            // A field of its own for each question, so a second one asked while the dialog is open takes focus too.
            key={shown?.id}
            inputRef={input}
            label={shown?.label}
            placeholder={shown?.placeholder}
            value={text}
            onChange={(event) => setText(event.target.value.slice(0, max))}
            onKeyDown={(event) => {
              // Enter answers; Shift+Enter is a new line.
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                answer(text);
              }
            }}
            multiline
            minRows={2}
            maxRows={6}
            fullWidth
            // The dialog asks for this text: typing it is the first thing to do.
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
            // Without a label of its own, the box is named by the question.
            slotProps={{ htmlInput: { maxLength: max, "aria-label": shown?.label ? undefined : shown?.title } }}
          />
          {suggestions.length > 0 && (
            <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.75 }}>
              {suggestions.map((word) => (
                <Chip
                  key={word}
                  label={`+ ${word.trim().replace(/\s*[:：]$/, "")}`}
                  size="small"
                  variant="outlined"
                  onClick={() => add(word)}
                />
              ))}
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        {shown?.skipLabel && (
          <Button color="inherit" onClick={() => answer("")}>
            {shown.skipLabel}
          </Button>
        )}
        <Button variant="contained" onClick={() => answer(text)}>
          {shown?.confirmLabel || t("common:ok")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
