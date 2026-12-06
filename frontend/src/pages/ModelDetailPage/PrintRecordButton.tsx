import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { alpha, keyframes } from "@mui/material/styles";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutline";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import HistoryIcon from "@mui/icons-material/History";
import PrintIcon from "@mui/icons-material/Print";
import { printsApi, type Print, type PrintRecord, type RecentPrintRecords } from "../../api/prints";
import { UnauthorizedError } from "../../api/client";
import { preselectPrinter } from "../../components/printers/printerChoice";
import RollingNumber from "../../components/RollingNumber";
import { useToast } from "../../components/ToastProvider";
import { useUserPrinters } from "../../hooks/useUserPrinters";
import type { ProfileEntry } from "./PrintProfiles/entries";
import PrintAskToast from "./PrintAskToast";
import { failureFeedback, printAskMode } from "./printAsk";
import PrintRecordDialog from "./PrintRecordDialog";
import { localPrintDate, sharedReader } from "./printRecordHistory";

export { localPrintDate };

const NO_RECENT: RecentPrintRecords = { printerIds: [], filaments: [] };

const pop = keyframes`
  from { transform: scale(0.4); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
`;

type Props = {
  print: Print;
  onUpdated?: (print: Print) => void;
  onUnauthorized?: () => void;
  /** The model's print profiles, whose filaments the record dialog offers. */
  profileEntries?: ProfileEntry[] | null;
};

/** Whether the model is printed, and how many copies once there's more than one; opens a menu to record a print.
 *  Asks "Did you print it?" (PrintAskToast) while a download or slicer open of the unprinted model waits for an
 *  answer. */
export default function PrintRecordButton({ print, onUpdated, onUnauthorized, profileEntries }: Props) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const { printers: myPrinters, loaded: printersLoaded, failed: printersFailed } = useUserPrinters(onUnauthorized);
  // A quick record takes the active printer, so it waits for the list (an empty one is fine).
  const printersReady = printersLoaded || printersFailed;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<"record" | "history" | null>(null);
  const [recent, setRecent] = useState<RecentPrintRecords | null>(null);
  const [marking, setMarking] = useState(false);
  const [recentReader] = useState(() => sharedReader(() => printsApi.recentPrintRecords()));
  // The record "Add details" opens the dialog on, and the one "Yes, printed" made.
  const [editRecord, setEditRecord] = useState<PrintRecord | null>(null);
  const quickRecordId = useRef<string | null>(null);
  // The question × put away for this visit; a later download or slicer open asks again.
  const [laterAt, setLaterAt] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const copies = print.print_count;
  const printed = copies > 0;
  const label = printed
    ? copies > 1
      ? t("printRecord.printedCopies", { count: copies })
      : t("printRecord.printed")
    : t("printRecord.notPrinted");

  const ask = printed ? null : (print.print_ask ?? null);
  const askMode = useMemo(() => printAskMode(print, laterAt, confirming), [print, laterAt, confirming]);
  // Mounted from its first showing on, so it can slide away again.
  const [askMounted, setAskMounted] = useState(false);
  if (askMode && !askMounted) setAskMounted(true);

  // Read once a menu opens, and again after a record changes them.
  const readRecent = () =>
    recentReader.read(setRecent, (err) => {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      return NO_RECENT;
    });
  // Keyed by the model, this chip goes when the page moves to another: an answer for this one is left out after that,
  // or it would replace the model shown.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const failed = (err: unknown, message: string) => {
    const feedback = failureFeedback(err, mounted.current);
    if (feedback === "signIn") onUnauthorized?.();
    else if (feedback === "error") showToast({ message, severity: "error" });
  };
  const recorded = (updated: Print) => {
    recentReader.invalidate();
    if (mounted.current) onUpdated?.(updated);
  };

  /** `fromAsk`: the question's "Yes", which confirms in its place rather than in a toast. */
  const markPrinted = async (fromAsk = false) => {
    setAnchor(null);
    if (marking || !printersReady) return;
    setMarking(true);
    try {
      const printer = preselectPrinter(myPrinters, (await readRecent()).printerIds);
      const { print: updated, recordId } = await printsApi.recordPrint(print.id, {
        printedOn: localPrintDate(),
        quantity: 1,
        printer: printer?.name ?? "",
        printerId: printer?.id ?? null,
        filament: "",
        notes: "",
      });
      recorded(updated);
      if (!mounted.current) return;
      quickRecordId.current = recordId;
      if (fromAsk) setConfirming(true);
      else showToast({ message: t("printRecord.marked") });
    } catch (err) {
      failed(err, t("printRecord.saveFailed"));
    } finally {
      setMarking(false);
    }
  };

  // Counts dialogs opened, so a slow "Add details" doesn't take over one opened meanwhile.
  const dialogsOpened = useRef(0);
  const open = (which: "record" | "history") => {
    setAnchor(null);
    dialogsOpened.current += 1;
    setDialog(which);
  };

  const answerNo = async () => {
    if (!ask) return;
    const { at } = ask;
    // Away at once; the server keeps it away until the next download or slicer open.
    setLaterAt(at);
    try {
      const updated = await printsApi.dismissPrintAsk(print.id, at);
      if (mounted.current) onUpdated?.(updated);
    } catch (err) {
      // Back, so No can be pressed again.
      setLaterAt((current) => (current === at ? null : current));
      failed(err, t("printRecord.saveFailed"));
    }
  };

  const addDetails = async () => {
    setConfirming(false);
    const opened = dialogsOpened.current;
    try {
      const record = (await printsApi.printRecords(print.id)).find((r) => r.id === quickRecordId.current);
      if (!mounted.current) return;
      // A dialog the user opened while this loaded stays as it is.
      if (dialogsOpened.current !== opened) return;
      // Gone already, as another tab can remove it.
      if (!record) throw new Error("Quick record not found");
      void readRecent();
      setEditRecord(record);
      open("record");
    } catch (err) {
      failed(err, t("printRecord.detailsFailed"));
    }
  };

  return (
    <>
      <Tooltip title={t("printRecord.chipTip")}>
        <ButtonBase
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={anchor ? "true" : undefined}
          aria-controls={anchor ? "print-record-menu" : undefined}
          disabled={marking}
          onClick={(event) => {
            setAnchor(event.currentTarget);
            void readRecent();
          }}
          sx={(theme) => ({
            flex: 1,
            gap: 0.75,
            px: 0.75,
            py: 1,
            border: "1px solid",
            borderRadius: 2,
            whiteSpace: "nowrap",
            transition: "background-color 200ms, border-color 200ms, color 200ms",
            ...(printed
              ? {
                  color: theme.thingport.selectedNavText,
                  borderColor: alpha(theme.palette.primary.main, 0.45),
                  bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.14 : 0.1),
                  "&:hover": { bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.2 : 0.16) },
                }
              : {
                  color: "text.secondary",
                  borderColor: "divider",
                  "&:hover": { bgcolor: "action.hover" },
                }),
            "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 1 },
          })}
        >
          {printed ? (
            <CheckCircleIcon
              fontSize="small"
              sx={{
                animation: `${pop} 220ms ease-out`,
                "@media (prefers-reduced-motion: reduce)": { animation: "none" },
              }}
            />
          ) : (
            <PrintIcon fontSize="small" />
          )}
          <Typography variant="body2" fontWeight={printed ? 600 : 500} noWrap>
            {printed ? t("printRecord.printed") : t("printRecord.notPrinted")}
          </Typography>
          {copies > 1 && (
            <Box
              component="span"
              sx={{
                bgcolor: "primary.main",
                color: "primary.contrastText",
                borderRadius: "9px !important",
                px: 0.75,
                fontSize: 11,
                fontWeight: 700,
                lineHeight: "17px",
              }}
            >
              ×<RollingNumber value={copies} />
            </Box>
          )}
        </ButtonBase>
      </Tooltip>
      <Menu
        id="print-record-menu"
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {!printed && (
          <MenuItem disabled={!printersReady} onClick={() => void markPrinted(false)}>
            <ListItemIcon>
              <CheckCircleOutlineIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("printRecord.markPrinted")}</ListItemText>
          </MenuItem>
        )}
        <MenuItem onClick={() => open("record")}>
          <ListItemIcon>
            <AddCircleOutlineIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("printRecord.add")}</ListItemText>
        </MenuItem>
        {printed && (
          <MenuItem onClick={() => open("history")}>
            <ListItemIcon>
              <HistoryIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("printRecord.history")}</ListItemText>
          </MenuItem>
        )}
      </Menu>
      {dialog && (
        <PrintRecordDialog
          print={print}
          historyOpen={dialog === "history"}
          myPrinters={myPrinters}
          recent={recent}
          record={editRecord}
          profileEntries={profileEntries}
          onUpdated={recorded}
          onUnauthorized={onUnauthorized}
          onClose={() => {
            setDialog(null);
            setEditRecord(null);
          }}
        />
      )}
      {askMounted && (
        <PrintAskToast
          print={print}
          mode={askMode}
          busy={marking}
          yesDisabled={!printersReady}
          onNo={() => void answerNo()}
          onYes={() => void markPrinted(true)}
          onLater={() => ask && setLaterAt(ask.at)}
          onDetails={() => void addDetails()}
          onDoneExpired={() => setConfirming(false)}
        />
      )}
    </>
  );
}
