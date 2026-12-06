import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { PublishCheck, PublishForm, PublishInput, PublishPrinter } from "../../api/publish";
import { printersApi, type PrinterSummary } from "../../api/printers";
import { printsApi, type Print } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { SLICER_OPTIONS } from "../../constants/settingsOptions";
import { blockingIssue, sentProfiles, sitePrinters } from "./publishSteps";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  checks: Record<string, PublishCheck | undefined>;
  print: Print;
  onChange: (changes: Partial<PublishInput>) => void;
};

/** The printers the site's profiles are for, its brand's (those of them it names, where it names some), each nozzle it
 *  takes a choice of its own; `failed` once the catalogue couldn't be read, until `retry` reads it again. */
function useBrandPrinters(form: Pick<PublishForm, "printer_brand" | "printer_ids" | "printer_nozzles">) {
  const { printer_brand: brand, printer_ids: ids, printer_nozzles: nozzles } = form;
  const [printers, setPrinters] = useState<PrinterSummary[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    printersApi
      .catalogue()
      .then(
        (catalogue) =>
          live &&
          setPrinters(
            sitePrinters(catalogue.printers, { printer_brand: brand, printer_ids: ids, printer_nozzles: nozzles }),
          ),
      )
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // `attempt` isn't read here: it's what asks for the catalogue again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [attempt, brand, ids, nozzles]);
  return {
    options: printers.flatMap((printer) => printer.nozzles.map((nozzle) => ({ printer, nozzle }))),
    failed,
    retry: () => setAttempt((n) => n + 1),
  };
}

const printerKey = (printer: PublishPrinter | null) => (printer ? `${printer.id}|${printer.nozzle}` : "");

/** Which of the model's 3MFs go as print profiles, their titles, and what the site's check would find in each: what
 *  the copy sent fixes, and what only the slicer can. */
export default function ProfilesStep({ form, input, rules, checks, print, onChange }: Props) {
  const { t } = useTranslation("models");
  const printers = useBrandPrinters(form);
  // The site's slicer by its name, which what's fixed in a copy, and what only it can fix, name.
  const slicer = SLICER_OPTIONS.find((option) => option.id === form.printer_slicer)?.label ?? "";
  const thumbOf = new Map(
    print.plates.map((plate) => [plate.id, plate.thumb_url ? printsApi.fileUrl(plate.thumb_url) : null]),
  );
  const included = new Map(input.profiles.map((p) => [p.plate_id, p]));
  // Only these are checked: a draft's first profile, or every one picked.
  const sent = new Set(sentProfiles(input).map((p) => p.plate_id));

  const toggle = (plateId: string, title: string) => {
    const next = included.has(plateId)
      ? input.profiles.filter((p) => p.plate_id !== plateId)
      : form.profiles
          .filter((p) => p.plate_id === plateId || included.has(p.plate_id))
          .map((p) => included.get(p.plate_id) ?? { plate_id: plateId, title, pictures: [], printer: null });
    onChange({ profiles: next });
  };
  const edit = (plateId: string, changes: Partial<PublishInput["profiles"][number]>) =>
    onChange({ profiles: input.profiles.map((p) => (p.plate_id === plateId ? { ...p, ...changes } : p)) });

  return (
    <Stack spacing={1}>
      {input.visibility === "draft" && input.profiles.length > 1 && (
        <Typography variant="body2" color="text.secondary">
          {t("publish.profiles.draftFirstOnly")}
        </Typography>
      )}
      {form.profiles.map(({ plate_id: plateId, filename, title }) => {
        const profile = included.get(plateId);
        const check = checks[plateId];
        const blocked = blockingIssue(check);
        const thumb = thumbOf.get(plateId);
        return (
          <Paper
            key={plateId}
            variant="outlined"
            sx={{ p: 1.25, display: "flex", gap: 1.25, alignItems: "flex-start" }}
          >
            <Checkbox
              checked={Boolean(profile)}
              onChange={() => toggle(plateId, title.slice(0, rules.profileTitleMax ?? Infinity))}
              slotProps={{ input: { "aria-label": t("publish.profiles.include", { name: filename }) } }}
              sx={{ p: 0.5 }}
            />
            <Box
              sx={{ width: 44, height: 44, borderRadius: 1, flex: "none", bgcolor: "action.hover", overflow: "hidden" }}
            >
              {thumb && (
                <Box component="img" src={thumb} alt="" sx={{ width: "100%", height: "100%", objectFit: "cover" }} />
              )}
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              {profile ? (
                <TextField
                  size="small"
                  fullWidth
                  label={t("publish.profiles.title")}
                  value={profile.title}
                  onChange={(event) => edit(plateId, { title: event.target.value })}
                  // Counted as it's sent, trimmed.
                  error={!profile.title.trim() || profile.title.trim().length > (rules.profileTitleMax ?? Infinity)}
                  helperText={t("publish.details.count", {
                    count: profile.title.trim().length,
                    max: rules.profileTitleMax ?? 0,
                  })}
                />
              ) : (
                <Typography variant="body2" fontWeight={600} noWrap>
                  {title}
                </Typography>
              )}
              <Typography variant="caption" color="text.secondary" noWrap component="div">
                {filename}
              </Typography>
              {profile && sent.has(plateId) && (
                <Box sx={{ mt: 0.5, display: "flex", flexWrap: "wrap", gap: 0.5, alignItems: "center" }}>
                  {!check && (
                    <Chip size="small" icon={<CircularProgress size={12} />} label={t("publish.profiles.checking")} />
                  )}
                  {check && !check.issues.length && !check.needs_printer && (
                    <Chip size="small" color="success" variant="outlined" label={t("publish.profiles.ready")} />
                  )}
                  {check?.issues.map((issue, i) => (
                    <Chip
                      // An issue repeats per plate: its place in the list keeps it apart.
                      // oxlint-disable-next-line react/no-array-index-key
                      key={`${issue.problem}-${issue.plate ?? "file"}-${i}`}
                      size="small"
                      color={blocked === issue.problem ? "error" : issue.fix ? "warning" : "error"}
                      variant="outlined"
                      label={
                        issue.fix
                          ? t("publish.profiles.fixed", { fix: t(`publish.fix.${issue.fix}`, { slicer }) })
                          : t(blocked === issue.problem ? "publish.profiles.cannot" : "publish.profiles.slicer", {
                              problem: t(`publish.issue.${issue.problem}`),
                              slicer,
                            })
                      }
                    />
                  ))}
                </Box>
              )}
              {/* Once a printer is picked the check finds one, and the choice stays to change. */}
              {profile && (check?.needs_printer || profile.printer) && printers.failed && (
                <Alert
                  severity="error"
                  sx={{ mt: 1 }}
                  action={
                    <Button color="inherit" size="small" onClick={printers.retry}>
                      {t("common:retry")}
                    </Button>
                  }
                >
                  {t("publish.profiles.printersFailed")}
                </Alert>
              )}
              {profile && (check?.needs_printer || profile.printer) && !printers.failed && (
                <TextField
                  select
                  size="small"
                  fullWidth
                  sx={{ mt: 1 }}
                  label={t("publish.profiles.printer")}
                  value={printerKey(profile.printer)}
                  error={!profile.printer}
                  helperText={profile.printer ? undefined : t("publish.profiles.pickPrinter")}
                  onChange={(event) => {
                    const [id, nozzle] = event.target.value.split("|");
                    edit(plateId, { printer: id && nozzle ? { id, nozzle } : null });
                  }}
                >
                  {printers.options.map(({ printer, nozzle }) => (
                    <MenuItem key={`${printer.id}|${nozzle}`} value={`${printer.id}|${nozzle}`}>
                      {t("publish.profiles.printerNozzle", { model: printer.model, nozzle })}
                    </MenuItem>
                  ))}
                </TextField>
              )}
            </Box>
          </Paper>
        );
      })}
    </Stack>
  );
}
