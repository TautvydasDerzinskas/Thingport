import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Step from "@mui/material/Step";
import StepButton from "@mui/material/StepButton";
import Stepper from "@mui/material/Stepper";
import Typography from "@mui/material/Typography";
import LoginIcon from "@mui/icons-material/Login";
import { UnauthorizedError } from "../../api/client";
import {
  PublishError,
  publishApi,
  type PublishCheck,
  type PublishForm,
  type PublishInput,
  type PublishJob,
} from "../../api/publish";
import { printsApi, type LicenseOption, type Print, type SiteLink } from "../../api/prints";
import { ACCOUNT_DIALOGS } from "../../providers/accountDialogs";
import { MANIFESTS, isProviderId } from "../../providers/index.generated";
import type { PublishRules } from "../../providers/_lib/types.generated";
import HelpTip from "../HelpTip";
import InlineNote from "../InlineNote";
import { ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import { useToast } from "../ToastProvider";
import DetailsStep from "./DetailsStep";
import PicturesStep from "./PicturesStep";
import ProfilesStep from "./ProfilesStep";
import PublishProgress from "./PublishProgress";
import { useDescriptionLengths } from "./useDescriptionLengths";
import { useLostStarts } from "./useLostStarts";
import FilesStep from "./FilesStep";
import { isOpenJob, missingByStep, openingStep, sentProfiles, stepsFor, type PublishStep } from "./publishSteps";
import SendStep from "./SendStep";

const enter = keyframes`
  from { opacity: 0; transform: translateX(12px); }
  to { opacity: 1; transform: none; }
`;

type Props = {
  print: Print;
  provider: string;
  /** Shown, or closed and kept while its run goes on (onRunning), so its page still joins the model's links. */
  open?: boolean;
  onClose: () => void;
  /** The model's links once it's published, its new page there among them. */
  /** The model's links as a run ended, with the revision they were read at when the server says. */
  onLinksChanged: (links: SiteLink[], revision?: number) => void;
  /** Whether a run is going in it. */
  onRunning?: (running: boolean) => void;
  onUnauthorized?: () => void;
};

/** Publishes the user's model to a provider: Details, Pictures, Print profiles, Send, one at a time, opening on Send
 *  when nothing is missing; then the run's progress, which goes on with the dialog closed. */
export default function PublishDialog({
  print,
  provider,
  open = true,
  onClose,
  onLinksChanged,
  onRunning,
  onUnauthorized,
}: Props) {
  const { t } = useTranslation(["models", "common"]);
  const showToast = useToast();
  const site = isProviderId(provider) ? MANIFESTS[provider].name : provider;
  // Where the user connects an account of their own in a dialog (Thingiverse), the wizard opens it.
  const account = isProviderId(provider) ? ACCOUNT_DIALOGS[provider] : undefined;
  const [connecting, setConnecting] = useState(false);
  const rules = (
    isProviderId(provider) && "publish" in MANIFESTS[provider].capabilities
      ? MANIFESTS[provider].capabilities.publish
      : null
  ) as PublishRules | null;
  const [form, setForm] = useState<PublishForm | null>(null);
  const [licenses, setLicenses] = useState<LicenseOption[]>([]);
  const [input, setInput] = useState<PublishInput | null>(null);
  const [checks, setChecks] = useState<Record<string, PublishCheck | undefined>>({});
  const [step, setStep] = useState<PublishStep | null>(null);
  const [job, setJob] = useState<PublishJob | null>(null);
  const [failed, setFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  // The page's callbacks, read as they're needed: its own re-renders don't load the form again or put a look off.
  const onLinksChangedRef = useRef(onLinksChanged);
  const onUnauthorizedRef = useRef(onUnauthorized);
  useEffect(() => {
    onLinksChangedRef.current = onLinksChanged;
    onUnauthorizedRef.current = onUnauthorized;
  }, [onLinksChanged, onUnauthorized]);
  const fail = useCallback((err: unknown) => {
    if (err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
    else setFailed(true);
  }, []);

  // Its runs apart from the form: one going is shown, and can be stopped, though the form doesn't load. The wizard
  // waits for both, so it isn't offered for a model already on its way there.
  const [jobsRead, setJobsRead] = useState(false);
  // The runs there were as it opened: one a start makes isn't among them.
  const seenJobs = useRef(new Set<string>());
  // Opened closed: kept for a run another dialog handed over (publishing to several sites).
  const keptAtOpen = useRef(!open);
  // How many times its runs and form were read again after a failure.
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => {
    setFailed(false);
    setReloads((n) => n + 1);
  }, []);
  useEffect(() => {
    let live = true;
    publishApi
      .jobs(print.id)
      .then(async (jobs) => {
        if (!live) return;
        seenJobs.current = new Set(jobs.map((j) => j.id));
        const going = jobs.find((j) => j.provider === provider && isOpenJob(j));
        // A read sent before a Stop can answer after it: the run it shows as going doesn't undo the end shown since.
        if (going) setJob((shown) => (shown?.id === going.id && !isOpenJob(shown) ? shown : going));
        else if (keptAtOpen.current) {
          // The run handed over ended before this looked: its links, as its last look would have given them. A look
          // that fails fails the read, which is tried again: it isn't let go until they're in.
          const ended = jobs.find((j) => j.provider === provider);
          const read = ended ? await publishApi.job(ended.id) : null;
          if (live && read?.site_links) onLinksChangedRef.current(read.site_links, read.site_links_revision);
        }
        if (live) setJobsRead(true);
      })
      .catch((err: unknown) => live && fail(err));
    const reloaded = reloads > 0;
    Promise.all([publishApi.form(print.id, provider), printsApi.listLicenses()])
      .then(([prepared, known]) => {
        if (!live) return;
        setForm(prepared);
        // A reload keeps the answers given: only the first load sets them.
        setInput((prev) => (reloaded && prev ? prev : prepared.input));
        setLicenses(known);
      })
      .catch((err: unknown) => live && fail(err));
    return () => {
      live = false;
    };
  }, [print.id, provider, fail, reloads]);

  // A start whose answer was lost: what it made, followed until it's known. Till then it's still being sent.
  const { recover, lost, unread } = useLostStarts(print.id, {
    onRun: (_, run) => setJob((shown) => (shown && shown.id !== run.id ? shown : run)),
    onRefused: (_, code) => setRefusal(code),
    onLinksChanged: (links, revision) => onLinksChangedRef.current(links, revision),
    onUnauthorized: () => onUnauthorizedRef.current?.(),
  });
  const sending = starting || provider in lost;

  // A read that failed is tried again: while it's kept closed, after a while, less often each time, so a run handed to
  // it is still followed (it's let go only once its runs are read); once it's opened again, at once.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && failed) reload();
    wasOpen.current = open;
  }, [open, failed, reload]);
  useEffect(() => {
    if (!failed || open) return;
    const timer = setTimeout(reload, Math.min(5_000 * 2 ** reloads, 60_000));
    return () => clearTimeout(timer);
  }, [failed, open, reloads, reload]);

  // Each profile it sends is checked as the site would, again when its printer changes: a draft's first only. Only
  // print profiles are checked: a site that takes files reads them itself. Not while a run goes on: the wizard isn't
  // shown then, and one kept for its run's links needn't check anything.
  const running = sending || isOpenJob(job);
  const toCheck = useMemo(
    () =>
      input && rules?.content === "profiles" && !running
        ? sentProfiles(input).map((p) => ({ plateId: p.plate_id, printer: p.printer }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [input?.profiles, input?.visibility, rules?.content, running],
  );
  const checkKey = JSON.stringify(toCheck);
  useEffect(() => {
    let live = true;
    // A check made for another printer, or before a profile was added, says nothing of this one: each waits for its own.
    setChecks({});
    for (const { plateId, printer } of toCheck) {
      publishApi
        .check(print.id, provider, plateId, printer)
        .then((result) => live && setChecks((prev) => ({ ...prev, [plateId]: result })))
        .catch((err: unknown) => live && fail(err));
    }
    return () => {
      live = false;
    };
    // checkKey stands for toCheck's contents; a reload checks again what failed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey, print.id, provider, fail, reloads]);

  const steps = useMemo(() => (rules ? stepsFor(rules) : []), [rules]);
  const measured = useDescriptionLengths(input?.description ?? "", Boolean(rules));
  const missing = form && input && rules ? missingByStep(form, input, rules, checks, measured ?? null) : null;
  // Opens on the first step that needs something, once the checks have said what they find and the description is
  // measured: as its site counts it, and against what any site takes.
  const checked = toCheck.every(({ plateId }) => checks[plateId]);
  const opened = measured !== undefined;
  useEffect(() => {
    if (step === null && missing && checked && opened) setStep(openingStep(steps, missing));
  }, [step, missing, checked, opened, steps]);
  const shown: PublishStep = step ?? "details";

  // A run going: its progress, looked at again until it ends. A look that fails is tried again, less often each time;
  // one that answers after the run has moved on (Stop) is dropped.
  const [pollFailures, setPollFailures] = useState(0);
  // Set while a Stop is on its way: a look that answers meanwhile read the run before it.
  const stopping = useRef(false);
  // A run shown anew (as Stop left it, once that answers) is read after: a look from here on is the run's own.
  useEffect(() => {
    stopping.current = false;
  }, [job]);
  useEffect(() => {
    if (!isOpenJob(job)) return;
    let live = true;
    const every = job!.status === "reviewing" ? 10_000 : 2_500;
    const timer = setTimeout(
      () => {
        publishApi
          .job(job!.id)
          .then((next) => {
            if (!live || stopping.current) return;
            setPollFailures(0);
            setJob(next);
            // A run that ended after the site made its page hands back the model's links, that page among them.
            if (next.site_links) onLinksChangedRef.current(next.site_links, next.site_links_revision);
          })
          .catch((err: unknown) => {
            if (!live) return;
            if (err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
            else setPollFailures((n) => n + 1);
          });
      },
      Math.min(every * 2 ** pollFailures, 60_000),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [job, pollFailures]);

  // From the start's request on: a dialog closed while it's on its way is kept for the run it starts, and for the links
  // of one that ended before it was read whole. Said once its runs are read: one opened to follow a run handed over
  // (from several sites') isn't let go first.
  const kept = running || provider in unread;
  useEffect(() => {
    if (jobsRead || kept) onRunning?.(kept);
  }, [kept, jobsRead, onRunning]);

  const publish = async () => {
    if (!input) return;
    setStarting(true);
    setRefusal(null);
    // The runs there were before this start, the one shown among them: only one that wasn't is one it made. Taken now,
    // so a read of the runs that answers after (a reload's) can't count the run it makes among them.
    const before = new Set([...seenJobs.current, ...(job ? [job.id] : [])]);
    try {
      // A draft holds only its first profile: only that one goes, though the others stay picked here.
      setJob(await publishApi.start(print.id, provider, { ...input, profiles: sentProfiles(input) }));
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      // The run may have started though its answer was lost, or one was going already: that one is shown, not sent
      // again, however far it got. Only a look at the runs that finds none makes it a refusal.
      await recover(provider, err instanceof PublishError && err.code ? err.code : "failed", before);
    } finally {
      setStarting(false);
    }
  };

  const cancelJob = async () => {
    if (!job) return;
    stopping.current = true;
    try {
      const stopped = await publishApi.cancel(job.id);
      setJob(stopped);
      // Its page there, where the site made it before Stop reached the run (or the run finished first), is among the
      // model's links then.
      if (stopped.site_links) onLinksChangedRef.current(stopped.site_links, stopped.site_links_revision);
      if (stopped.status !== "done") showToast({ message: t("models:publish.progress.stopped") });
    } catch (err) {
      // Still going: it's looked at again, as after a failed look (a look that answered meanwhile was dropped), and Stop
      // can be tried again.
      stopping.current = false;
      setPollFailures((n) => n + 1);
      if (err instanceof UnauthorizedError) onUnauthorized?.();
      else showToast({ message: t("models:publish.progress.stopFailed"), severity: "error" });
    }
  };

  const update = (changes: Partial<PublishInput>) => {
    // Changed before the opening step is picked: it stays on Details, the step shown meanwhile.
    setStep((current) => current ?? "details");
    setInput((prev) => (prev ? { ...prev, ...changes } : prev));
  };
  const index = steps.indexOf(shown);
  const loaded = Boolean(form && input && rules && jobsRead);
  const blocked = form && form.problems.length > 0;
  // Not while the description is being measured, a moment after typing stops.
  const ready = missing && measured !== undefined ? steps.every((s) => missing[s].length === 0) : false;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="publish-title">
      <DialogTitle id="publish-title" sx={{ display: "flex", alignItems: "center", gap: 1.25, pb: 1 }}>
        {isProviderId(provider) && <ProviderLogo id={provider} size={28} />}
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Box component="span" sx={{ display: "flex", alignItems: "center" }}>
            {t("models:publish.title", { site })}
            <HelpTip text={t("models:publish.help", { site })} />
          </Box>
          <Typography variant="body2" color="text.secondary" noWrap>
            {print.title || print.name}
          </Typography>
        </Box>
      </DialogTitle>

      {job ? (
        <PublishProgress job={job} site={site} onCancel={cancelJob} />
      ) : failed ? (
        <DialogContent>
          <InlineNote
            tone="error"
            announce
            action={
              <Button size="small" onClick={reload}>
                {t("common:retry")}
              </Button>
            }
          >
            {t("models:publish.loadFailed")}
          </InlineNote>
        </DialogContent>
      ) : !loaded || !form || !input || !rules ? (
        <DialogContent>
          <Stack spacing={1.5} aria-busy="true">
            <Skeleton variant="rounded" height={36} />
            <Skeleton variant="rounded" height={36} />
            <Skeleton variant="rounded" height={96} />
          </Stack>
        </DialogContent>
      ) : blocked ? (
        <DialogContent>
          {/* Nothing to fill in yet, so no warnings: why, and the way on where there's one. */}
          <Stack spacing={2} alignItems="center" role="alert" sx={{ py: 4, textAlign: "center" }}>
            {form.problems.map((problem) => (
              <Typography key={problem} variant="body1">
                {t(`models:publish.problems.${problem}`, { site })}
              </Typography>
            ))}
            {form.problems.includes("not-signed-in") && account && (
              <Button variant="contained" startIcon={<LoginIcon />} onClick={() => setConnecting(true)}>
                {t("models:publish.connect", { site })}
              </Button>
            )}
          </Stack>
        </DialogContent>
      ) : (
        <>
          <Stepper nonLinear activeStep={index} sx={{ px: 3, pb: 1 }}>
            {steps.map((s) => (
              <Step key={s} completed={missing ? missing[s].length === 0 && s !== "send" : false}>
                <StepButton onClick={() => setStep(s)}>{t(`models:publish.steps.${s}`)}</StepButton>
              </Step>
            ))}
          </Stepper>
          <DialogContent
            key={shown}
            sx={{
              minHeight: 320,
              animation: `${enter} 200ms ease-out`,
              "@media (prefers-reduced-motion: reduce)": { animation: "none" },
            }}
          >
            {shown === "details" && (
              <DetailsStep
                form={form}
                input={input}
                rules={rules}
                measured={measured}
                licenses={licenses}
                site={site}
                onChange={update}
              />
            )}
            {shown === "pictures" && <PicturesStep form={form} input={input} rules={rules} onChange={update} />}
            {shown === "profiles" && (
              <ProfilesStep form={form} input={input} rules={rules} checks={checks} print={print} onChange={update} />
            )}
            {shown === "files" && <FilesStep form={form} input={input} onChange={update} />}
            {shown === "send" && missing && (
              <SendStep
                input={input}
                rules={rules}
                site={site}
                steps={steps}
                missing={missing}
                measuring={measured === undefined}
                onChange={update}
                onGoTo={setStep}
              />
            )}
            {refusal && (
              <InlineNote tone="error" announce sx={{ mt: 2 }}>
                {t([`models:publish.refused.${refusal}`, "models:publish.refused.failed"])}
              </InlineNote>
            )}
          </DialogContent>
        </>
      )}

      <DialogActions>
        {!job && loaded && !blocked && index > 0 && (
          <Button onClick={() => setStep(steps[index - 1])}>{t("models:publish.back")}</Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Button onClick={onClose}>{job ? t("common:close") : t("common:cancel")}</Button>
        {!job && loaded && !blocked && shown !== "send" && (
          <Button variant="contained" onClick={() => setStep(steps[index + 1])}>
            {t("models:publish.next")}
          </Button>
        )}
        {!job && loaded && !blocked && shown === "send" && (
          <Button
            variant="contained"
            disabled={!ready || sending}
            onClick={() => void publish()}
            startIcon={sending ? <CircularProgress size={14} /> : undefined}
          >
            {t(input?.visibility === "draft" ? "models:publish.sendDraft" : "models:publish.publish")}
          </Button>
        )}
      </DialogActions>
      {account && (
        <account.Dialog
          open={connecting}
          onClose={() => {
            setConnecting(false);
            // Its sign-in looked at again: the wizard opens once it's there.
            reload();
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </Dialog>
  );
}
