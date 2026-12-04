import { useEffect, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import PrintIcon from "@mui/icons-material/Print";
import { printsApi, type Print, type PrintRecord } from "../../api/prints";
import { UnauthorizedError } from "../../api/client";
import { printRecordHistoryReader } from "./printRecordHistory";
import RollingNumber from "../../components/RollingNumber";

export function localPrintDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type Props = { print: Print; onUpdated?: (print: Print) => void; onUnauthorized?: () => void };

export default function PrintRecordButton(props: Props) {
  const { t } = useTranslation("models");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip title={t("printRecord.title")}>
        <ButtonBase
          aria-label={t("printRecord.title")}
          onClick={() => setOpen(true)}
          sx={{
            flex: 1,
            gap: 0.75,
            px: 0.5,
            py: 1,
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 2,
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main" },
          }}
        >
          <PrintIcon fontSize="small" sx={{ color: "text.secondary" }} />
          <Typography variant="body2" fontWeight={600}>
            <RollingNumber value={props.print.print_count} />
          </Typography>
        </ButtonBase>
      </Tooltip>
      {open && <PrintRecordDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function PrintRecordDialog({ print, onUpdated, onUnauthorized, onClose }: Props & { onClose: () => void }) {
  const { t } = useTranslation(["models", "common"]);
  const [printedOn, setPrintedOn] = useState(localPrintDate);
  const [quantity, setQuantity] = useState("1");
  const [printer, setPrinter] = useState("");
  const [filament, setFilament] = useState("");
  const [notes, setNotes] = useState("");
  const [records, setRecords] = useState<PrintRecord[] | null>(null);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  const historyGeneration = useRef(0);
  const refreshHistory = useCallback(
    () =>
      printRecordHistoryReader({
        generation: historyGeneration,
        read: () => printsApi.printRecords(print.id),
        isActive: () => active.current,
        onStart: () => {
          setRecords(null);
          setHistoryError("");
        },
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

  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(printedOn) &&
    Number.isInteger(Number(quantity)) &&
    Number(quantity) >= 1 &&
    Number(quantity) <= 999;
  async function mutate(recordId?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const updated = recordId
        ? await printsApi.removePrintRecord(print.id, recordId)
        : await printsApi.recordPrint(print.id, { printedOn, quantity: Number(quantity), printer, filament, notes });
      if (!active.current) return;
      onUpdated?.(updated);
      setSaved(!recordId);
      if (!recordId) setNotes("");
      // A failed refresh must not make a successful write look like it needs to be submitted again.
      await refreshHistory();
    } catch (err) {
      if (!active.current) return;
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else setError(t("printRecord.saveFailed"));
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="print-record-title">
      <DialogTitle id="print-record-title">{t("printRecord.title")}</DialogTitle>
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) void mutate();
        }}
      >
        <DialogContent>
          <Stack spacing={2}>
            <Typography variant="subtitle2">{print.name}</Typography>
            <Typography variant="body2" color="text.secondary">
              {t("printRecord.help")}
            </Typography>
            {error && <Alert severity="error">{error}</Alert>}
            {saved && <Alert severity="success">{t("printRecord.saved")}</Alert>}
            <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
              <TextField
                required
                fullWidth
                type="date"
                label={t("printRecord.date")}
                value={printedOn}
                onChange={(e) => setPrintedOn(e.target.value)}
                InputLabelProps={{ shrink: true }}
                disabled={busy}
              />
              <TextField
                required
                sx={{ minWidth: 140 }}
                type="number"
                label={t("printRecord.quantity")}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                inputProps={{ min: 1, max: 999, step: 1 }}
                disabled={busy}
              />
            </Stack>
            <TextField
              label={t("printRecord.printer")}
              value={printer}
              onChange={(e) => setPrinter(e.target.value)}
              inputProps={{ maxLength: 200 }}
              disabled={busy}
            />
            <TextField
              label={t("printRecord.filament")}
              value={filament}
              onChange={(e) => setFilament(e.target.value)}
              inputProps={{ maxLength: 200 }}
              disabled={busy}
            />
            <TextField
              multiline
              minRows={2}
              label={t("printRecord.notes")}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              inputProps={{ maxLength: 5000 }}
              disabled={busy}
            />
            <Typography variant="subtitle2">{t("printRecord.history")}</Typography>
            {historyError && <Alert severity="error">{historyError}</Alert>}
            {records === null && !historyError && <Typography variant="body2">{t("printRecord.loading")}</Typography>}
            {records?.length === 0 && (
              <Typography variant="body2" color="text.secondary">
                {t("printRecord.empty")}
              </Typography>
            )}
            {records?.map((record) => (
              <Box key={record.id} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 1 }}>
                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <Typography variant="body2">
                    {record.printedOn.slice(0, 10)} · {t("printRecord.copies", { count: record.quantity })}
                  </Typography>
                  <Button size="small" color="error" disabled={busy} onClick={() => void mutate(record.id)}>
                    {t("printRecord.remove")}
                  </Button>
                </Stack>
                <Typography variant="body2" color="text.secondary">
                  {[record.printer, record.filament].filter(Boolean).join(" · ")}
                </Typography>
                {record.notes && (
                  <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    {record.notes}
                  </Typography>
                )}
              </Box>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            {t("common:close")}
          </Button>
          <Button variant="contained" type="submit" disabled={busy || !valid}>
            {t(busy ? "printRecord.saving" : "printRecord.save")}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
