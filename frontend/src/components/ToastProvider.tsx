import React from "react";
import { useTranslation } from "react-i18next";
import Snackbar from "@mui/material/Snackbar";
import Alert, { type AlertColor } from "@mui/material/Alert";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Portal from "@mui/material/Portal";
import Tooltip from "@mui/material/Tooltip";
import CloseIcon from "@mui/icons-material/Close";

export type ToastOptions = {
  message: string;
  severity?: AlertColor;
  /** A button on the toast, which also closes it. */
  action?: { label: string; onClick: () => void };
  /** How long it stays; an action needs longer than the usual 4s to reach. */
  autoHideMs?: number;
  /** In place of the severity's icon, e.g. the badge an achievement toast is about. */
  icon?: React.ReactNode;
  /** Stays its whole time though more toasts are waiting, instead of giving way to the next: for one naming files to
   *  act on. */
  keep?: boolean;
};

type QueuedToast = ToastOptions & { key: number };

/** What the queue does next: show the first waiting toast, close the current one so the next can show, or wait for
 *  it to time out or be closed. A newer toast takes over at once, unless the current one is kept. */
export function queueStep(waiting: number, current: ToastOptions | null, open: boolean): "show" | "close" | "wait" {
  if (!waiting) return "wait";
  if (!current) return "show";
  return open && !current.keep ? "close" : "wait";
}

const ToastContext = React.createContext<((options: ToastOptions) => void) | null>(null);
const CurrentToastContext = React.createContext<QueuedToast | null>(null);
const HostContext = React.createContext<((host: HTMLElement, on: boolean) => void) | null>(null);

let nextKey = 0;

/** Queues toasts one at a time. Mounted once in AppLayout. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("common");
  const [queue, setQueue] = React.useState<QueuedToast[]>([]);
  const [current, setCurrent] = React.useState<QueuedToast | null>(null);
  const [open, setOpen] = React.useState(false);
  // Open windows that toasts show inside, newest last; with none, toasts show on the page.
  const [hosts, setHosts] = React.useState<HTMLElement[]>([]);
  const host = hosts.at(-1) ?? null;
  const registerHost = React.useCallback((element: HTMLElement, on: boolean) => {
    setHosts((prev) => [...prev.filter((h) => h !== element), ...(on ? [element] : [])]);
  }, []);

  const showToast = React.useCallback((options: ToastOptions) => {
    setQueue((prev) => [...prev, { ...options, key: nextKey++ }]);
  }, []);

  // Moving remounts the toast. One already on its way out would come back closed and never finish leaving, which
  // holds up the queue, so it's done with instead. Before the queue's turn: a toast sent as a window closes would
  // otherwise be opened below and its content cleared here, leaving an empty toast.
  React.useEffect(() => {
    if (!open) setCurrent(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  React.useEffect(() => {
    const step = queueStep(queue.length, current, open);
    if (step === "show") {
      setCurrent(queue[0]);
      setQueue((prev) => prev.slice(1));
      setOpen(true);
    } else if (step === "close") {
      setOpen(false);
    }
  }, [queue, current, open]);

  const handleClose = (_event: unknown, reason?: string) => {
    if (reason === "clickaway") return;
    setOpen(false);
  };

  return (
    <ToastContext.Provider value={showToast}>
      <HostContext.Provider value={registerHost}>
        <CurrentToastContext.Provider value={current}>{children}</CurrentToastContext.Provider>
      </HostContext.Provider>
      <Portal container={host} disablePortal={!host}>
        <Snackbar
          key={current?.key}
          open={open}
          autoHideDuration={current?.autoHideMs ?? 4000}
          onClose={handleClose}
          slotProps={{ transition: { onExited: () => setCurrent(null) } }}
          anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        >
          <Alert
            onClose={() => setOpen(false)}
            // Alert renders an action instead of its close button, never both.
            action={
              current?.action && (
                <>
                  <Button
                    color="inherit"
                    size="small"
                    sx={{ whiteSpace: "nowrap", minHeight: { xs: 44, md: 0 } }}
                    onClick={() => {
                      setOpen(false);
                      current.action?.onClick();
                    }}
                  >
                    {current.action.label}
                  </Button>
                  <Tooltip title={t("close")}>
                    <IconButton
                      color="inherit"
                      size="small"
                      aria-label={t("close")}
                      onClick={() => setOpen(false)}
                      sx={{ width: { xs: 44, md: 30 }, height: { xs: 44, md: 30 } }}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </>
              )
            }
            severity={current?.severity ?? "success"}
            icon={current?.icon}
            variant="filled"
            sx={{ width: "100%" }}
          >
            {current?.message}
          </Alert>
        </Snackbar>
      </Portal>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const showToast = React.useContext(ToastContext);
  if (!showToast) throw new Error("useToast must be used within a ToastProvider");
  return showToast;
}

/**
 * Shows toasts inside a modal window while `active`, rather than on the page behind it: there the window's focus
 * trap keeps a keyboard from reaching a toast's button, and screen readers don't hear the page while it's open.
 * Returns a ref for the window's paper. Toasts go back to the page when it closes.
 */
export function useToastHost(active: boolean) {
  const register = React.useContext(HostContext);
  const [element, setElement] = React.useState<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!register || !element || !active) return;
    register(element, true);
    return () => register(element, false);
  }, [register, element, active]);
  return setElement;
}

/** The toast on screen, for what has to say it again. */
export function useCurrentToast() {
  return React.useContext(CurrentToastContext);
}
