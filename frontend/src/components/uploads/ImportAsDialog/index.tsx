import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Fade from "@mui/material/Fade";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import CloseIcon from "@mui/icons-material/Close";
import type { PlanMode, UploadDryRun, UploadPlan } from "../../../api/prints";
import Segmented from "../../controls/Segmented";
import HelpTip from "../../HelpTip";
import ImportAsEntries from "./ImportAsEntries";
import {
  countParts,
  lastMode,
  modesFor,
  rememberMode,
  samePaths,
  startingMode,
  toggleFolder,
  type ImportAsEntry,
  type ShownCounts,
} from "./importAs";

export type ImportAsConfig = {
  /** What's being imported, for the title: a zip's name, a folder's, or a count of files. */
  name: string;
  entries: ImportAsEntry[];
  /** The server's dry run over every entry. */
  dryRun: UploadDryRun;
  /** The dry run again, over the ticked entries, in the entries' order. */
  replan: (paths: string[]) => Promise<UploadDryRun>;
  /** A pick's skipped archives are each read as an import of their own afterwards: they're counted as archives to
   *  open, not skipped, and ticking only them still imports. Not so inside an archive, which takes only its plan. */
  opensArchives?: boolean;
};

/** What was picked: the mode, the ticked entries in the entries' order, and the plan the server counted for them. */
export type ImportAsChoice = { mode: PlanMode; paths: string[]; plan: UploadPlan };

// Ticking files one after another replans once they settle, not at every tick.
const REPLAN_DELAY_MS = 250;

function errorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

/** "Import as" (mock 5A): the files to untick, a Segmented of how they become models, and the server's counts for it.
 *  `prompt` resolves with the choice, or null when the dialog is closed without importing. */
export function useImportAsPrompt() {
  const { t } = useTranslation("app");
  const [config, setConfig] = useState<ImportAsConfig | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<PlanMode>("one");
  const [dryRun, setDryRun] = useState<UploadDryRun | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolveRef = useRef<((choice: ImportAsChoice | null) => void) | null>(null);
  // Each replan's turn: an answer that comes after a later tick is dropped.
  const replanTurn = useRef(0);

  const allPaths = useMemo(() => config?.entries.map((entry) => entry.path) ?? [], [config]);
  const standing = useMemo(() => new Set(config?.dryRun.stand_alone ?? []), [config]);
  const modes = useMemo(() => modesFor(allPaths), [allPaths]);
  const ticked = useMemo(() => allPaths.filter((path) => selected.has(path)), [allPaths, selected]);

  const finish = (choice: ImportAsChoice | null) => {
    resolveRef.current?.(choice);
    resolveRef.current = null;
    replanTurn.current += 1;
    setConfig(null);
  };

  const prompt = (next: ImportAsConfig) => {
    // Not `config`: a prompt that waited its turn is from an older render.
    if (resolveRef.current) return Promise.resolve(null);
    const paths = next.entries.map((entry) => entry.path);
    setConfig(next);
    setSelected(new Set(paths));
    setDryRun(next.dryRun);
    setMode(startingMode(next.dryRun, modesFor(paths), lastMode()));
    setPlanning(false);
    setError(null);
    return new Promise<ImportAsChoice | null>((resolve) => {
      resolveRef.current = resolve;
    });
  };

  useEffect(() => {
    if (!config) return undefined;
    const turn = ++replanTurn.current;
    if (!ticked.length || samePaths(new Set(ticked), allPaths)) {
      setDryRun(ticked.length ? config.dryRun : null);
      setPlanning(false);
      setError(null);
      return undefined;
    }
    setPlanning(true);
    const timer = setTimeout(() => {
      config
        .replan(ticked)
        .then((next) => {
          if (turn !== replanTurn.current) return;
          setDryRun(next);
          setError(null);
        })
        .catch((err: unknown) => {
          if (turn === replanTurn.current) setError(errorMessage(err, t("importAs.planError")));
        })
        .finally(() => {
          if (turn === replanTurn.current) setPlanning(false);
        });
    }, REPLAN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [config, ticked, allPaths, t]);

  const plan = dryRun?.plans[mode] ?? null;
  const opening = useMemo(() => {
    if (!config?.opensArchives || !plan) return new Set<string>();
    const archives = new Set(dryRun?.archives ?? []);
    return new Set(plan.skipped.filter((path) => archives.has(path)));
  }, [config, dryRun, plan]);
  const counts: ShownCounts | null = plan
    ? { ...plan.counts, archives: opening.size, skipped: plan.counts.skipped - opening.size }
    : null;

  const importNow = () => {
    if (!plan || planning || error || !(plan.counts.models || opening.size)) return;
    rememberMode(mode);
    finish({ mode, paths: ticked, plan });
  };

  const toggleFile = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const modal = config ? (
    <ImportAsDialogView
      name={config.name}
      entries={config.entries}
      selected={selected}
      standing={standing}
      modes={modes}
      mode={mode}
      counts={counts}
      skipped={plan?.skipped.filter((path) => !opening.has(path)) ?? []}
      planning={planning}
      error={error}
      onToggleFile={toggleFile}
      onToggleFolder={(files) => setSelected((prev) => toggleFolder(files, prev))}
      onSelectAll={() => setSelected(new Set(allPaths))}
      onClear={() => setSelected(new Set())}
      onMode={setMode}
      onImport={importNow}
      onClose={() => finish(null)}
    />
  ) : null;

  return { prompt, modal, isOpen: Boolean(config) };
}

type ViewProps = {
  name: string;
  entries: readonly ImportAsEntry[];
  selected: ReadonlySet<string>;
  standing: ReadonlySet<string>;
  modes: readonly PlanMode[];
  mode: PlanMode;
  /** The chosen mode's counts for the ticked files; null with nothing ticked. */
  counts: ShownCounts | null;
  skipped: readonly string[];
  planning: boolean;
  error: string | null;
  onToggleFile: (path: string) => void;
  onToggleFolder: (files: readonly string[]) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onMode: (mode: PlanMode) => void;
  onImport: () => void;
  onClose: () => void;
};

export function ImportAsDialogView({
  name,
  entries,
  selected,
  standing,
  modes,
  mode,
  counts,
  skipped,
  planning,
  error,
  onToggleFile,
  onToggleFolder,
  onSelectAll,
  onClear,
  onMode,
  onImport,
  onClose,
}: ViewProps) {
  const { t } = useTranslation("app");
  const [showSkipped, setShowSkipped] = useState(false);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const models = counts?.models ?? 0;
  const archives = counts?.archives ?? 0;
  const ready = !planning && !error && models + archives > 0;

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth aria-labelledby="import-as-title">
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, pr: 1.5, minWidth: 0 }}>
        <Box
          component="span"
          id="import-as-title"
          sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {t("importAs.title", { name })}
        </Box>
        <Tooltip title={t("importAs.close")}>
          <IconButton size="small" onClick={onClose} aria-label={t("importAs.close")}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
            <Typography variant="body2" color="text.secondary">
              {t("importAs.selectedCount", { selected: selected.size, total: entries.length })}
            </Typography>
            <Stack direction="row" spacing={0.5}>
              <Button size="small" onClick={onSelectAll} disabled={selected.size === entries.length}>
                {t("importAs.selectAll")}
              </Button>
              <Button size="small" onClick={onClear} disabled={selected.size === 0}>
                {t("importAs.clear")}
              </Button>
            </Stack>
          </Stack>

          <ImportAsEntries
            entries={entries}
            selected={selected}
            standing={standing}
            disabled={false}
            onToggleFile={onToggleFile}
            onToggleFolder={onToggleFolder}
          />

          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {t("importAs.importAs")}
              <HelpTip text={t("importAs.importAsHelp")} />
            </Typography>
            <Segmented
              label={t("importAs.importAs")}
              value={mode}
              options={modes.map((value) => ({ value, label: t(`importAs.modes.${value}`) }))}
              onChange={onMode}
            />
          </Stack>

          <Typography
            component="div"
            variant="body2"
            aria-live="polite"
            sx={{
              minHeight: 24,
              opacity: planning ? 0.55 : 1,
              transition: "opacity 150ms",
              "@media (prefers-reduced-motion: reduce)": { transition: "none" },
            }}
            data-testid="import-as-counts"
          >
            {counts &&
              countParts(counts).map((part, at) => (
                <React.Fragment key={part.key}>
                  {at > 0 && (
                    <Box component="span" sx={{ color: "text.disabled" }} aria-hidden>
                      {" · "}
                    </Box>
                  )}
                  {part.key === "skipped" ? (
                    <Link
                      component="button"
                      type="button"
                      variant="body2"
                      color="warning.main"
                      underline="hover"
                      aria-expanded={showSkipped}
                      onClick={() => setShowSkipped((open) => !open)}
                      sx={{ verticalAlign: "baseline" }}
                    >
                      {t("importAs.count.skipped", { count: part.count })}
                    </Link>
                  ) : (
                    <Box component="span" sx={{ fontWeight: part.key === "models" ? 700 : 400 }}>
                      {t(`importAs.count.${part.key}`, { count: part.count })}
                    </Box>
                  )}
                </React.Fragment>
              ))}
            {!counts && !planning && (
              <Box component="span" sx={{ color: "text.secondary" }}>
                {t("importAs.nothingTicked")}
              </Box>
            )}
            {planning && (
              <CircularProgress size={12} sx={{ ml: 1, verticalAlign: "middle" }} aria-label={t("importAs.planning")} />
            )}
          </Typography>

          {/* Faded in, not grown: only opacity is animated. */}
          <Fade in={showSkipped && skipped.length > 0} timeout={reduceMotion ? 0 : 200} unmountOnExit>
            <Box sx={{ pl: 1.5, borderLeft: 2, borderColor: "warning.main", maxHeight: 140, overflow: "auto" }}>
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.25 }}>
                {t("importAs.skippedTitle")}
              </Typography>
              {skipped.map((path) => (
                <Typography key={path} variant="body2" noWrap title={path}>
                  {path}
                </Typography>
              ))}
            </Box>
          </Fade>

          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={onClose}>{t("importAs.cancel")}</Button>
        <Button variant="contained" onClick={onImport} disabled={!ready}>
          {models || !archives
            ? t("importAs.import", { count: models })
            : t("importAs.openArchives", { count: archives })}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
