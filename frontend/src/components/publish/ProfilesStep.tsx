import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import CircularProgress from "@mui/material/CircularProgress";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import BlockIcon from "@mui/icons-material/Block";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import type { PublishCheck, PublishForm, PublishInput, PublishIssue, PublishPrinter } from "../../api/publish";
import { printersApi, type PrinterSummary } from "../../api/printers";
import { printsApi, type Print } from "../../api/prints";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { SLICER_OPTIONS } from "../../constants/settingsOptions";
import InlineNote, { type NoteTone } from "../InlineNote";
import {
  blockingIssue,
  isLossyFix,
  profileStatus,
  sentProfiles,
  sitePrinters,
  type ProfileStatus,
} from "./publishSteps";

type Props = {
  form: PublishForm;
  input: PublishInput;
  rules: PublishRules;
  checks: Record<string, PublishCheck | undefined>;
  /** The site's check failed, so a profile without a result has none coming. */
  checkFailed?: boolean;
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

/** A fix that only changes the copy is grey; one that loses something is amber; what stops the 3MF going, or only the
 *  slicer can fix, is red. */
const issueTone = (issue: PublishIssue, blocked: string | null): NoteTone =>
  blocked === issue.problem || !issue.fix ? "error" : isLossyFix(issue.fix) ? "warning" : "neutral";

const issueIcon = (issue: PublishIssue, blocked: string | null) =>
  blocked === issue.problem ? (
    <BlockIcon />
  ) : !issue.fix ? (
    <BuildOutlinedIcon />
  ) : isLossyFix(issue.fix) ? (
    <WarningAmberIcon />
  ) : (
    <AutoFixHighIcon />
  );

const STATUS: Record<ProfileStatus, { key: string; color: string }> = {
  checking: { key: "publish.profiles.checking", color: "text.secondary" },
  cannot: { key: "publish.profiles.cannotGo", color: "error.main" },
  printer: { key: "publish.profiles.needsPrinter", color: "text.secondary" },
  note: { key: "publish.profiles.readyNote", color: "warning.main" },
  ready: { key: "publish.profiles.ready", color: "success.main" },
};

/** A profile's status in a word, after a dot in its colour (a spinner while it's checked). */
function StatusWord({ status }: { status: ProfileStatus }) {
  const { t } = useTranslation("models");
  const { key, color } = STATUS[status];
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ color, flex: "none" }}>
      {status === "checking" ? (
        <CircularProgress size={10} color="inherit" />
      ) : (
        <Box aria-hidden sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "currentColor" }} />
      )}
      <Typography variant="caption" fontWeight={600} sx={{ color: "inherit", whiteSpace: "nowrap" }}>
        {t(key)}
      </Typography>
    </Stack>
  );
}

/** Which of the model's 3MFs go as print profiles, their titles, and what the site's check would find in each: what
 *  the copy sent fixes, and what only the slicer can. */
export default function ProfilesStep({ form, input, rules, checks, checkFailed, print, onChange }: Props) {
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
        <InlineNote tone="info">{t("publish.profiles.draftFirstOnly")}</InlineNote>
      )}
      {form.profiles.map(({ plate_id: plateId, filename, title }) => {
        const profile = included.get(plateId);
        const check = checks[plateId];
        const blocked = blockingIssue(check);
        const thumb = thumbOf.get(plateId);
        // Only a profile that's sent is checked, so only it has a status and notes.
        const checked = Boolean(profile && sent.has(plateId));
        const status = checked ? profileStatus(check, profile?.printer ?? null, checkFailed) : null;
        // Counted as it's sent, trimmed.
        const titleLength = profile?.title.trim().length ?? 0;
        const titleWrong = !titleLength || titleLength > (rules.profileTitleMax ?? Infinity);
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
            <Stack spacing={0.75} sx={{ flex: 1, minWidth: 0 }}>
              {profile ? (
                <TextField
                  size="small"
                  fullWidth
                  label={t("publish.profiles.title")}
                  value={profile.title}
                  onChange={(event) => edit(plateId, { title: event.target.value })}
                  error={titleWrong}
                  slotProps={{
                    input: {
                      endAdornment: (
                        <Typography
                          variant="caption"
                          color={titleWrong ? "error" : "text.disabled"}
                          sx={{ whiteSpace: "nowrap", ml: 1 }}
                        >
                          {t("publish.details.count", { count: titleLength, max: rules.profileTitleMax ?? 0 })}
                        </Typography>
                      ),
                    },
                  }}
                />
              ) : (
                <Typography variant="body2" fontWeight={600} noWrap>
                  {title}
                </Typography>
              )}
              {/* A live region that stays, so its check's result is read out with the file it's for. */}
              <Stack component="output" aria-live="polite" aria-atomic direction="row" spacing={1} alignItems="center">
                <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }}>
                  {filename}
                </Typography>
                {status && <StatusWord status={status} />}
              </Stack>
              {checked &&
                check?.issues.map((issue, i) => {
                  const fix = issue.fix ? t(`publish.fix.${issue.fix}`, { slicer }) : "";
                  const problem = t(`publish.issue.${issue.problem}`);
                  return (
                    <InlineNote
                      // An issue repeats per plate: its place in the list keeps it apart.
                      // oxlint-disable-next-line react/no-array-index-key
                      key={`${issue.problem}-${issue.plate ?? "file"}-${i}`}
                      tone={issueTone(issue, blocked)}
                      icon={issueIcon(issue, blocked)}
                    >
                      {issue.fix
                        ? t("publish.profiles.fixed", { fix })
                        : t(blocked === issue.problem ? "publish.profiles.cannot" : "publish.profiles.slicer", {
                            problem,
                            slicer,
                          })}
                    </InlineNote>
                  );
                })}
              {/* Once a printer is picked the check finds one, and the choice stays to change. */}
              {profile && (check?.needs_printer || profile.printer) && printers.failed && (
                <InlineNote
                  tone="error"
                  announce
                  action={
                    <Button size="small" onClick={printers.retry}>
                      {t("common:retry")}
                    </Button>
                  }
                >
                  {t("publish.profiles.printersFailed")}
                </InlineNote>
              )}
              {/* Not red while unpicked: its status says it's needed, and Send lists it until it is. */}
              {profile && (check?.needs_printer || profile.printer) && !printers.failed && (
                <TextField
                  select
                  size="small"
                  fullWidth
                  // Clear of the note above its floating label.
                  sx={{ mt: 1 }}
                  label={t("publish.profiles.printer")}
                  value={printerKey(profile.printer)}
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
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}
