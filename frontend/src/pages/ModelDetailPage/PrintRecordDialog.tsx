import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Collapse from "@mui/material/Collapse";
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
import useMediaQuery from "@mui/material/useMediaQuery";
import { alpha } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import HistoryIcon from "@mui/icons-material/History";
import RemoveIcon from "@mui/icons-material/Remove";
import {
  printsApi,
  type Print,
  type PrintRecord,
  type PrintRecordInput,
  type RecentPrintRecords,
} from "../../api/prints";
import type { UserPrinter } from "../../api/printers";
import { UnauthorizedError } from "../../api/client";
import PrinterPicker from "../../components/printers/PrinterPicker";
import {
  fitsRecordText,
  preselectPrinter,
  RECORD_TEXT_MAX,
  type PrinterChoice,
} from "../../components/printers/printerChoice";
import { useToast } from "../../components/ToastProvider";
import { dotSx } from "./PrintProfiles/parts";
import type { ProfileEntry } from "./PrintProfiles/entries";
import {
  filamentChipLabel,
  profileFilaments,
  recentFilaments,
  sameFilament,
  type FilamentSuggestion,
} from "./printRecordFilaments";
import { copiesFrom, localPrintDate, MAX_COPIES, printRecordHistoryReader } from "./printRecordHistory";

type Props = {
  print: Print;
  /** Opened from "Print history": the history starts unfolded. */
  historyOpen: boolean;
  myPrinters: UserPrinter[];
  /** The printers and filaments of the latest records; null until read. */
  recent: RecentPrintRecords | null;
  /** Opens on this record to edit, instead of on a new one. */
  record?: PrintRecord | null;
  profileEntries?: ProfileEntry[] | null;
  onUpdated: (print: Print) => void;
  onUnauthorized?: () => void;
  onClose: () => void;
};

function Swatch({ color, size = 12 }: { color: string | null; size?: number }) {
  return <Box component="span" sx={{ ...dotSx(size), display: "inline-block", bgcolor: color ?? "transparent" }} />;
}

function FilamentChips({
  label,
  filaments,
  current,
  disabled,
  onPick,
}: {
  label: string;
  filaments: FilamentSuggestion[];
  current: FilamentSuggestion;
  disabled: boolean;
  onPick: (filament: FilamentSuggestion) => void;
}) {
  const { t } = useTranslation("models");
  if (!filaments.length) return null;
  return (
    <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.75} alignItems="center">
      <Typography variant="caption" color="text.secondary" sx={{ mr: 0.25 }}>
        {label}
      </Typography>
      {filaments.map((filament) => {
        const on = sameFilament(filament, current);
        return (
          <ButtonBase
            key={`${filament.name}|${filament.color}`}
            disabled={disabled}
            aria-pressed={on}
            aria-label={filamentChipLabel(filament, (name, color) => t("printRecord.filamentChip", { name, color }))}
            onClick={() => onPick(filament)}
            sx={(theme) => ({
              gap: 0.75,
              pl: filament.color ? 0.75 : 1.25,
              pr: 1.25,
              py: 0.375,
              fontSize: 12,
              borderRadius: "14px !important",
              border: "1px solid",
              borderColor: on ? "primary.main" : "divider",
              bgcolor: on ? alpha(theme.palette.primary.main, 0.12) : "transparent",
              transition: "background-color 150ms, border-color 150ms",
              "&:hover": { borderColor: "primary.main" },
              "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 1 },
            })}
          >
            {filament.color && <Swatch color={filament.color} />}
            {filament.name}
          </ButtonBase>
        );
      })}
    </Stack>
  );
}

/** A record's printer as the picker holds it. */
function recordPrinter(record: PrintRecord): PrinterChoice | null {
  if (record.printerId) return { id: record.printerId, name: record.printer };
  return record.printer ? { id: null, name: record.printer } : null;
}

function formatDay(iso: string, language: string): string {
  // A calendar day stored at UTC midnight: read in UTC, or it can show as the day before.
  return new Date(iso).toLocaleDateString(language, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Records a print of the model (date, copies, printer, filament, notes), or edits one, and lists the ones recorded
 *  before. */
export default function PrintRecordDialog({
  print,
  historyOpen,
  myPrinters,
  recent,
  record: initialRecord,
  profileEntries,
  onUpdated,
  onUnauthorized,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  const [editing, setEditing] = useState<PrintRecord | null>(initialRecord ?? null);
  const [printedOn, setPrintedOn] = useState(() => initialRecord?.printedOn.slice(0, 10) ?? localPrintDate());
  const [copies, setCopies] = useState(() => String(initialRecord?.quantity ?? 1));
  const [printer, setPrinter] = useState<PrinterChoice | null>(() =>
    initialRecord ? recordPrinter(initialRecord) : preselectPrinter(myPrinters, recent?.printerIds ?? []),
  );
  // A record's own printer is kept, even none.
  const printerTouched = useRef(Boolean(initialRecord));
  const [filament, setFilament] = useState<FilamentSuggestion>(() => ({
    name: initialRecord?.filament ?? "",
    color: initialRecord?.filamentColor ?? null,
  }));
  const [notes, setNotes] = useState(initialRecord?.notes ?? "");
  const [notesOpen, setNotesOpen] = useState(Boolean(initialRecord?.notes));
  const notesField = useRef<HTMLInputElement | null>(null);
  const dateField = useRef<HTMLInputElement | null>(null);
  const [showHistory, setShowHistory] = useState(historyOpen);
  const [records, setRecords] = useState<PrintRecord[] | null>(null);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  const historyGeneration = useRef(0);

  // Their printers or the latest records can arrive after the dialog opens: preselect then, unless they've picked.
  useEffect(() => {
    if (printerTouched.current) return;
    setPrinter(preselectPrinter(myPrinters, recent?.printerIds ?? []));
  }, [myPrinters, recent]);

  // Asked for by its button, so typing can start at once. Not when opened on a record that has notes.
  const notesAsked = useRef(false);
  useEffect(() => {
    if (notesOpen && notesAsked.current) notesField.current?.focus();
  }, [notesOpen]);

  /** Fills the form with `record` to edit it, or empties it for a new one. */
  const fill = (record: PrintRecord | null) => {
    setEditing(record);
    setPrintedOn(record ? record.printedOn.slice(0, 10) : localPrintDate());
    setCopies(String(record?.quantity ?? 1));
    printerTouched.current = Boolean(record);
    setPrinter(record ? recordPrinter(record) : preselectPrinter(myPrinters, recent?.printerIds ?? []));
    setFilament({ name: record?.filament ?? "", color: record?.filamentColor ?? null });
    setNotes(record?.notes ?? "");
    notesAsked.current = false;
    setNotesOpen(Boolean(record?.notes));
    setError("");
  };

  const fromProfiles = useMemo(() => profileFilaments(profileEntries), [profileEntries]);
  const fromRecent = useMemo(() => recentFilaments(recent?.filaments ?? [], fromProfiles), [recent, fromProfiles]);

  const refreshHistory = useCallback(
    () =>
      printRecordHistoryReader({
        generation: historyGeneration,
        read: () => printsApi.printRecords(print.id),
        isActive: () => active.current,
        onStart: () => setHistoryError(""),
        onRecords: setRecords,
        onError: (err) => {
          setHistoryError(t("printRecord.loadFailed"));
          if (err instanceof UnauthorizedError) onUnauthorized?.();
        },
      }).refresh(),
    [print.id, onUnauthorized, t],
  );
  useEffect(() => {
    active.current = true;
    void refreshHistory();
    return () => {
      active.current = false;
      // Also reject reads from an earlier effect when Strict Mode or changed dependencies start another.
      historyGeneration.current += 1;
    };
  }, [refreshHistory]);

  const count = copiesFrom(copies);
  // A profile's filament name can be longer than the field takes when typed.
  const filamentFits = fitsRecordText(filament.name);
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(printedOn) && count !== null && fitsRecordText(printer?.name ?? "") && filamentFits;
  const step = (by: number) => setCopies(String(Math.min(MAX_COPIES, Math.max(1, (count ?? 1) + by))));

  async function run(write: () => Promise<Print>, after: (updated: Print) => void) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await write();
      if (!active.current) return;
      onUpdated(updated);
      after(updated);
    } catch (err) {
      if (!active.current) return;
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(t("printRecord.saveFailed"));
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  const save = () => {
    if (count === null) return;
    const input: PrintRecordInput = {
      printedOn,
      quantity: count,
      printer: printer?.name ?? "",
      printerId: printer?.id ?? null,
      filament: filament.name.trim(),
      filamentColor: filament.name.trim() ? filament.color : null,
      notes: notes.trim(),
    };
    return run(
      () =>
        editing
          ? printsApi.updatePrintRecord(print.id, editing.id, input)
          : printsApi.recordPrint(print.id, input).then(({ print: updated }) => updated),
      () => {
        showToast({ message: t(editing ? "printRecord.updated" : "printRecord.saved") });
        onClose();
      },
    );
  };

  const remove = (record: PrintRecord) =>
    run(
      () => printsApi.removePrintRecord(print.id, record.id),
      () => {
        if (editing?.id === record.id) fill(null);
        // Gone from the list at once: a failed refresh must not make a successful removal look undone.
        setRecords((current) => current && current.filter((r) => r.id !== record.id));
        void refreshHistory();
      },
    );

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="print-record-title">
      <DialogTitle id="print-record-title" sx={{ pb: 0.5 }}>
        {t(editing ? "printRecord.edit" : "printRecord.add")}
        <Typography variant="body2" color="text.secondary" noWrap>
          {print.name}
        </Typography>
      </DialogTitle>
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) void save();
        }}
      >
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <Stack direction="row" spacing={1.5}>
              <TextField
                required
                fullWidth
                type="date"
                inputRef={dateField}
                label={t("printRecord.date")}
                value={printedOn}
                onChange={(e) => setPrintedOn(e.target.value)}
                InputLabelProps={{ shrink: true }}
                disabled={busy}
              />
              <TextField
                required
                label={t("printRecord.copies")}
                value={copies}
                // Kept as typed: "1.5" or "1000" stays invalid rather than turning into another number.
                onChange={(e) => setCopies(e.target.value.slice(0, 10))}
                error={count === null}
                disabled={busy}
                sx={{ width: 150, flex: "none" }}
                inputProps={{
                  inputMode: "numeric",
                  style: { textAlign: "center" },
                  "aria-label": t("printRecord.copies"),
                }}
                InputProps={{
                  startAdornment: (
                    <IconButton
                      size="small"
                      edge="start"
                      aria-label={t("printRecord.fewer")}
                      disabled={busy || (count ?? 1) <= 1}
                      onClick={() => step(-1)}
                    >
                      <RemoveIcon fontSize="small" />
                    </IconButton>
                  ),
                  endAdornment: (
                    <IconButton
                      size="small"
                      edge="end"
                      aria-label={t("printRecord.more")}
                      disabled={busy || (count ?? 0) >= MAX_COPIES}
                      onClick={() => step(1)}
                    >
                      <AddIcon fontSize="small" />
                    </IconButton>
                  ),
                }}
              />
            </Stack>
            <PrinterPicker
              label={t("printRecord.printer")}
              value={printer}
              mine={myPrinters}
              disabled={busy}
              onChange={(next) => {
                printerTouched.current = true;
                setPrinter(next);
              }}
            />
            <Stack spacing={1}>
              <TextField
                label={t("printRecord.filament")}
                value={filament.name}
                // Typed over, it's no longer the filament whose colour was picked.
                onChange={(e) => setFilament({ name: e.target.value, color: null })}
                inputProps={{ maxLength: Math.max(RECORD_TEXT_MAX, filament.name.length) }}
                error={!filamentFits}
                helperText={filamentFits ? undefined : t("printRecord.tooLong", { max: RECORD_TEXT_MAX })}
                InputProps={{
                  startAdornment: filament.color ? (
                    <Box sx={{ mr: 1, display: "flex" }}>
                      <Swatch color={filament.color} size={16} />
                    </Box>
                  ) : undefined,
                }}
                disabled={busy}
              />
              <FilamentChips
                label={t("printRecord.fromProfile")}
                filaments={fromProfiles}
                current={filament}
                disabled={busy}
                onPick={setFilament}
              />
              <FilamentChips
                label={t("printRecord.recent")}
                filaments={fromRecent}
                current={filament}
                disabled={busy}
                onPick={setFilament}
              />
            </Stack>
            {notesOpen ? (
              <TextField
                inputRef={notesField}
                multiline
                minRows={2}
                label={t("printRecord.notes")}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                inputProps={{ maxLength: 5000 }}
                disabled={busy}
              />
            ) : (
              <Box>
                <Button
                  size="small"
                  startIcon={<AddIcon />}
                  onClick={() => {
                    notesAsked.current = true;
                    setNotesOpen(true);
                  }}
                  disabled={busy}
                >
                  {t("printRecord.addNotes")}
                </Button>
              </Box>
            )}
          </Stack>

          <Box sx={{ mt: 2, borderTop: "1px solid", borderColor: "divider" }}>
            <ButtonBase
              aria-expanded={showHistory}
              aria-controls="print-record-history"
              onClick={() => setShowHistory((open) => !open)}
              sx={{
                width: "100%",
                justifyContent: "flex-start",
                gap: 1,
                py: 1.25,
                "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
              }}
            >
              <HistoryIcon fontSize="small" sx={{ color: "text.secondary" }} />
              <Typography variant="body2" fontWeight={600}>
                {t("printRecord.history")}
              </Typography>
              {records && records.length > 0 && (
                <Typography variant="caption" color="text.secondary">
                  {records.length}
                </Typography>
              )}
              <ExpandMoreIcon
                fontSize="small"
                sx={{
                  ml: "auto",
                  color: "text.secondary",
                  transform: showHistory ? "rotate(180deg)" : "none",
                  transition: "transform 200ms",
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              />
            </ButtonBase>
            <Collapse in={showHistory} id="print-record-history" timeout={reducedMotion ? 0 : "auto"}>
              {historyError && <Alert severity="error">{historyError}</Alert>}
              {records === null && !historyError && (
                <Stack spacing={1} sx={{ pb: 1 }}>
                  <Skeleton variant="rounded" height={44} />
                  <Skeleton variant="rounded" height={44} />
                </Stack>
              )}
              {records?.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ pb: 1 }}>
                  {t("printRecord.empty")}
                </Typography>
              )}
              {records?.map((record) => (
                <Stack
                  key={record.id}
                  direction="row"
                  spacing={1}
                  alignItems="flex-start"
                  sx={(theme) => ({
                    py: 1,
                    px: 0.75,
                    mx: -0.75,
                    borderTop: "1px solid",
                    borderColor: "divider",
                    transition: "background-color 200ms",
                    bgcolor: editing?.id === record.id ? alpha(theme.palette.primary.main, 0.08) : "transparent",
                  })}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={600}>
                      {formatDay(record.printedOn, i18n.language)} ·{" "}
                      {t("printRecord.copyCount", { count: record.quantity })}
                    </Typography>
                    {(record.printer || record.filament) && (
                      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color: "text.secondary" }}>
                        {record.printer && <Typography variant="caption">{record.printer}</Typography>}
                        {record.printer && record.filament && <Typography variant="caption">·</Typography>}
                        {record.filamentColor && <Swatch color={record.filamentColor} size={10} />}
                        {record.filament && <Typography variant="caption">{record.filament}</Typography>}
                      </Stack>
                    )}
                    {record.notes && (
                      <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {record.notes}
                      </Typography>
                    )}
                  </Box>
                  <Tooltip title={t("printRecord.editOne")}>
                    <span>
                      <IconButton
                        size="small"
                        aria-label={t("printRecord.editOne")}
                        disabled={busy}
                        onClick={() => {
                          fill(record);
                          // The form is above the history: bring it into view.
                          dateField.current?.focus();
                        }}
                      >
                        <EditOutlinedIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={t("printRecord.remove")}>
                    <span>
                      <IconButton
                        size="small"
                        aria-label={t("printRecord.remove")}
                        disabled={busy}
                        onClick={() => void remove(record)}
                      >
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </Stack>
              ))}
            </Collapse>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            {t("common:cancel")}
          </Button>
          <Button variant="contained" type="submit" disabled={busy || !valid}>
            {t(busy ? "printRecord.saving" : "printRecord.save")}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
