import { useMemo, useRef, useState } from "react";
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
import { newestRecord, printAskMode } from "./printAsk";
import PrintRecordDialog from "./PrintRecordDialog";
import { localPrintDate } from "./printRecordHistory";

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
  const { printers: myPrinters } = useUserPrinters(onUnauthorized);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<"record" | "history" | null>(null);
  const [recent, setRecent] = useState<RecentPrintRecords | null>(null);
  const [marking, setMarking] = useState(false);
  const recentRead = useRef<Promise<RecentPrintRecords> | null>(null);
  // The record "Add details" opens the dialog on.
  const [editRecord, setEditRecord] = useState<PrintRecord | null>(null);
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
  const readRecent = () => {
    recentRead.current ??= printsApi.recentPrintRecords().catch((err: unknown) => {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      recentRead.current = null;
      return NO_RECENT;
    });
    void recentRead.current.then(setRecent);
    return recentRead.current;
  };
  const recorded = (updated: Print) => {
    recentRead.current = null;
    onUpdated?.(updated);
  };

  /** `fromAsk`: the question's "Yes", which confirms in its place rather than in a toast. */
  const markPrinted = async (fromAsk = false) => {
    setAnchor(null);
    if (marking) return;
    setMarking(true);
    try {
      const printer = preselectPrinter(myPrinters, (await readRecent()).printerIds);
      const updated = await printsApi.recordPrint(print.id, {
        printedOn: localPrintDate(),
        quantity: 1,
        printer: printer?.name ?? "",
        printerId: printer?.id ?? null,
        filament: "",
        notes: "",
      });
      recorded(updated);
      if (fromAsk) setConfirming(true);
      else showToast({ message: t("printRecord.marked") });
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("printRecord.saveFailed"), severity: "error" });
    } finally {
      setMarking(false);
    }
  };

  const open = (which: "record" | "history") => {
    setAnchor(null);
    setDialog(which);
  };

  const answerNo = async () => {
    if (!ask) return;
    // Away at once; the server keeps it away until the next download or slicer open.
    setLaterAt(ask.at);
    try {
      onUpdated?.(await printsApi.dismissPrintAsk(print.id));
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("printRecord.saveFailed"), severity: "error" });
    }
  };

  // The record "Yes" made: the newest one.
  const addDetails = async () => {
    setConfirming(false);
    try {
      const records = await printsApi.printRecords(print.id);
      const newest = newestRecord(records);
      void readRecent();
      setEditRecord(newest);
      setDialog("record");
    } catch (err) {
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("printRecord.loadFailed"), severity: "error" });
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
          <MenuItem onClick={() => void markPrinted(false)}>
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
