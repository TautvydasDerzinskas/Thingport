import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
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
import Tooltip from "@mui/material/Tooltip";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { UnauthorizedError } from "../../api/client";
import { useToast } from "../ToastProvider";
import {
  PublishError,
  publishApi,
  type PublishCheck,
  type PublishForm,
  type PublishInput,
  type PublishJob,
} from "../../api/publish";
import { printsApi, type LicenseOption, type Print, type SiteLink } from "../../api/prints";
import { MANIFESTS, type ProviderId } from "../../providers/index.generated";
import type { PublishRules } from "../../providers/_lib/types.generated";
import Segmented from "../controls/Segmented";
import InlineNote from "../InlineNote";
import { ProviderLogo } from "../Layout/ConfigurationDialog/providerLogos";
import FilesStep from "./FilesStep";
import MultiDetailsStep, { type SiteForm } from "./MultiDetailsStep";
import PicturesStep from "./PicturesStep";
import ProfilesStep from "./ProfilesStep";
import PublishProgress from "./PublishProgress";
import { useDescriptionLengths } from "./useDescriptionLengths";
import { useLostStarts } from "./useLostStarts";
import {
  checkId,
  checksByPlate,
  descriptionMaxOf,
  isOpenJob,
  LINKS_MAX,
  missingByStep,
  sentProfiles,
  sharedLicenses,
  sharedSources,
  siteInput,
  tagMaxOf,
  type Missing,
  type PublishStep,
  type SharedAnswers,
} from "./publishSteps";

type Props = {
  print: Print;
  /** The sites the user can publish to, in the order the menu lists them. */
  sites: ProviderId[];
  onClose: () => void;
  /** The model's links once a run is done, its new page there among them. */
  /** The model's links as a run ended, with the revision they were read at when the server says. */
  onLinksChanged: (links: SiteLink[], revision?: number) => void;
  /** The sites whose runs are still going as it closes: they're followed on, for their links. */
  onHandOver: (sites: ProviderId[]) => void;
  onUnauthorized?: () => void;
};

type MultiStep = "details" | "pictures" | "profiles" | "send";
const STEPS: MultiStep[] = ["details", "pictures", "profiles", "send"];
type Visibility = PublishInput["visibility"];

const rulesOf = (site: ProviderId) => (MANIFESTS[site].capabilities as { publish?: PublishRules }).publish!;

/** Why a site can't go yet, and the step that fixes it where one does; measuring while its description is measured. */
type SiteBlocker = { text: string; step?: MultiStep; measuring?: true };

/** A site's state on Send: ready, being measured, or what stops it, a link to the step that fixes it where one does. A
 *  live region that stays, so a change while Send is open (a check failing, a retry passing) is read out. */
export function SendRowStatus({
  blocker,
  disabled,
  onGoTo,
}: {
  blocker: SiteBlocker | null;
  disabled: boolean;
  onGoTo: (step: MultiStep) => void;
}) {
  const { t } = useTranslation("models");
  return (
    <Box component="output" aria-live="polite" sx={{ display: "block" }}>
      {!blocker ? (
        <InlineNote tone="success">{t("publish.multi.ready")}</InlineNote>
      ) : blocker.measuring ? (
        <InlineNote tone="neutral" icon={<CircularProgress size={12} color="inherit" />}>
          {blocker.text}
        </InlineNote>
      ) : (
        <InlineNote tone="error">
          {blocker.step ? (
            <Link
              component="button"
              type="button"
              underline="hover"
              color="inherit"
              onClick={() => blocker.step && onGoTo(blocker.step)}
              disabled={disabled}
              sx={{ typography: "caption", textAlign: "left", verticalAlign: "baseline" }}
            >
              {blocker.text}
            </Link>
          ) : (
            blocker.text
          )}
        </InlineNote>
      )}
    </Box>
  );
}

/** Publishes the user's model to several sites at once: what they share entered once, each site's own beside it, one
 *  run per site that's ready; then each run's progress. */
export default function MultiPublishDialog({
  print,
  sites,
  onClose,
  onLinksChanged,
  onHandOver,
  onUnauthorized,
}: Props) {
  const { t } = useTranslation(["models", "common"]);
  const [ticked, setTicked] = useState<ProviderId[]>(sites);
  const [forms, setForms] = useState<Partial<Record<ProviderId, PublishForm>>>({});
  const [inputs, setInputs] = useState<Partial<Record<ProviderId, PublishInput>>>({});
  const [shared, setShared] = useState<SharedAnswers | null>(null);
  // By site, then by checkId.
  const [checks, setChecks] = useState<Partial<Record<ProviderId, Record<string, PublishCheck>>>>({});
  const [licenses, setLicenses] = useState<LicenseOption[]>([]);
  const [busy, setBusy] = useState<Set<ProviderId>>(new Set());
  // The runs there were as it opened: one a start makes isn't among them.
  const seenJobs = useRef(new Set<string>());
  // Sites whose form didn't load: left out, the others going on without them.
  const [broken, setBroken] = useState<Set<ProviderId>>(new Set());
  const [failed, setFailed] = useState(false);
  const [step, setStep] = useState<MultiStep>("details");
  const [jobs, setJobs] = useState<Partial<Record<ProviderId, PublishJob>>>({});
  const [refusals, setRefusals] = useState<Partial<Record<ProviderId, string>>>({});
  const [starting, setStarting] = useState(false);
  // Counts the looks at the runs going, so the next is set after each, whatever it found; and those that failed.
  const [polls, setPolls] = useState({ done: 0, failed: 0 });
  // Sites whose print profiles' check failed: held back until it's tried again, the others going on.
  const [checkFailed, setCheckFailed] = useState<Partial<Record<ProviderId, true>>>({});
  const showToast = useToast();

  // The page's callbacks, read as they're needed: its own re-renders don't load anything again.
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onLinksChangedRef = useRef(onLinksChanged);
  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
    onLinksChangedRef.current = onLinksChanged;
  }, [onUnauthorized, onLinksChanged]);
  const fail = useCallback((err: unknown) => {
    if (err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
    else setFailed(true);
  }, []);
  // Starts whose answer was lost: what each made, followed until it's known.
  const { recover, lost, unread } = useLostStarts(print.id, {
    onRun: (site, run) =>
      setJobs((prev) => {
        const shown = prev[site as ProviderId];
        return shown && shown.id !== run.id ? prev : { ...prev, [site]: run };
      }),
    onRefused: (site, code) => setRefusals((prev) => ({ ...prev, [site]: code })),
    onLinksChanged: (links, revision) => onLinksChangedRef.current(links, revision),
    onUnauthorized: () => onUnauthorizedRef.current?.(),
  });

  // Every site's form, and the runs already going: a site the model is on its way to already isn't offered again. Each
  // form loads on its own, so one that fails leaves only its site out; one needing a sign-in, or nothing loaded, fails.
  useEffect(() => {
    let live = true;
    Promise.all([
      Promise.all(
        sites.map((site) =>
          publishApi.form(print.id, site).then(
            (form) => ({ site, form, err: null as unknown }),
            (err: unknown) => ({ site, form: null, err }),
          ),
        ),
      ),
      publishApi.jobs(print.id),
      printsApi.listLicenses(),
    ])
      .then(([results, runs, known]) => {
        if (!live) return;
        const signedOut = results.find(({ err }) => err instanceof UnauthorizedError);
        if (signedOut) return fail(signedOut.err);
        const loaded = results.flatMap(({ site, form }) => (form ? [{ site, form }] : []));
        if (!loaded.length) return fail(results[0]?.err);
        const failedSites = new Set(results.filter(({ form }) => !form).map(({ site }) => site));
        seenJobs.current = new Set(runs.map((j) => j.id));
        const going = new Set(runs.filter(isOpenJob).map((j) => j.provider as ProviderId));
        setForms(Object.fromEntries(loaded.map(({ site, form }) => [site, form])));
        setInputs(Object.fromEntries(loaded.map(({ site, form }) => [site, form.input])));
        setBusy(going);
        setBroken(failedSites);
        setTicked((prev) => prev.filter((site) => !going.has(site) && !failedSites.has(site)));
        const first = loaded[0].form.input;
        setShared({
          title: first.title,
          description: first.description,
          tags: first.tags,
          license: first.license,
          source: first.source,
          original_url: first.original_url,
          pictures: first.pictures,
        });
        setLicenses(known);
      })
      .catch((err: unknown) => live && fail(err));
    return () => {
      live = false;
    };
    // `sites` is the menu's list, the same for the dialog's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [print.id, fail]);

  const siteForms: SiteForm[] = useMemo(
    () =>
      shared
        ? ticked.flatMap((site) => {
            const form = forms[site];
            const input = inputs[site];
            if (!form || !input) return [];
            const rules = rulesOf(site);
            return [{ site, name: MANIFESTS[site].name, form, rules, input: siteInput(input, shared, rules) }];
          })
        : [],
    [ticked, forms, inputs, shared],
  );
  const measured = useDescriptionLengths(shared?.description ?? "", siteForms.length > 0);

  // The origin and licence they share: where the one picked isn't taken by every site ticked, the first one that is;
  // the licence again once the origin has changed, as what's offered depends on it.
  useEffect(() => {
    if (!shared || !siteForms.length) return;
    const sources = sharedSources(siteForms);
    if (!sources.includes(shared.source) && sources[0]) {
      const source = sources[0];
      const sourceUrl = siteForms[0].form.source_url ?? null;
      setShared(
        (prev) =>
          prev && { ...prev, source, original_url: source === "original" ? null : (prev.original_url ?? sourceUrl) },
      );
      return;
    }
    const allowed = sharedLicenses(siteForms);
    if (!allowed.includes(shared.license) && allowed[0]) setShared((prev) => prev && { ...prev, license: allowed[0] });
  }, [shared, siteForms]);

  // Each print profile sent checked as its site would, again when its printer changes; not once its run has started,
  // nor again after a failed check until it's tried again. A check that fails holds back only its site.
  const toCheck = siteForms
    .filter((s) => s.rules.content === "profiles" && !jobs[s.site] && !checkFailed[s.site])
    .flatMap((s) => sentProfiles(s.input).map((p) => ({ site: s.site, plateId: p.plate_id, printer: p.printer })));
  const checkKey = JSON.stringify(toCheck);
  useEffect(() => {
    let live = true;
    for (const { site, plateId, printer } of toCheck) {
      // Answered already, for that printer.
      if (checks[site]?.[checkId(plateId, printer)]) continue;
      publishApi
        .check(print.id, site, plateId, printer)
        .then(
          (result) =>
            live && setChecks((prev) => ({ ...prev, [site]: { ...prev[site], [checkId(plateId, printer)]: result } })),
        )
        .catch((err: unknown) => {
          if (!live) return;
          if (err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
          else setCheckFailed((prev) => ({ ...prev, [site]: true }));
        });
    }
    return () => {
      live = false;
    };
    // checkKey stands for toCheck's contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey, print.id]);
  const checkAgain = (site: ProviderId) =>
    setCheckFailed((prev) => {
      const next = { ...prev };
      delete next[site];
      return next;
    });

  const checksOf = (s: SiteForm) => checksByPlate(s.input, checks[s.site] ?? {});
  const missingOf = (s: SiteForm) => missingByStep(s.form, s.input, s.rules, checksOf(s), measured ?? null);
  const stepOf = (key: MultiStep): PublishStep[] => (key === "profiles" ? ["profiles", "files"] : [key]);
  const stepMissing = (key: MultiStep) => siteForms.some((s) => stepOf(key).some((k) => missingOf(s)[k].length));
  // Sites go once the description is measured, a moment after typing stops: how each counts it, and whether its links
  // come to more than any takes.
  const measuring = measured === undefined;
  /** Why a site can't go yet, and the step that fixes it where one does: a problem with the site, else the first thing
   *  a step lacks, else its description being measured. */
  const blockerOf = (s: SiteForm): SiteBlocker | null => {
    if (s.form.problems.length) return { text: t(`models:publish.problems.${s.form.problems[0]}`, { site: s.name }) };
    if (checkFailed[s.site]) return { text: t("models:publish.multi.checkFailed") };
    const missing = missingOf(s);
    const first = (["details", "pictures", "profiles", "files"] as const)
      .map((k) => ({ k, what: missing[k][0] as Missing | undefined }))
      .find(({ what }) => what);
    return first?.what
      ? {
          text: t(`models:publish.missing.${first.what}`, {
            site: s.name,
            max: s.rules.tagsMax,
            tagMax: tagMaxOf(s.rules),
            descriptionMax: descriptionMaxOf(s.rules),
            linksMax: LINKS_MAX,
          }),
          step: first.k === "files" ? "profiles" : first.k,
        }
      : measuring
        ? { text: t("models:publish.multi.measuring"), measuring: true }
        : null;
  };
  const ready = siteForms.filter((s) => !blockerOf(s) && !jobs[s.site] && !lost[s.site]);

  const changeSite = (site: ProviderId, changes: Partial<PublishInput>) =>
    setInputs((prev) => ({ ...prev, [site]: { ...prev[site]!, ...changes } }));
  const changeShared = (changes: Partial<SharedAnswers>) => setShared((prev) => prev && { ...prev, ...changes });
  const toggle = (site: ProviderId) =>
    setTicked((prev) =>
      prev.includes(site) ? prev.filter((s) => s !== site) : sites.filter((s) => s === site || prev.includes(s)),
    );

  const publish = async () => {
    setStarting(true);
    // Each site tried again says anew whether it went.
    setRefusals({});
    // The runs there were before these starts, those shown among them: only one that wasn't is one a start made.
    const before = new Set([...seenJobs.current, ...Object.values(jobs).flatMap((job) => (job ? [job.id] : []))]);
    for (const s of ready) {
      try {
        // A draft holds only its first profile: only that one goes.
        const job = await publishApi.start(print.id, s.site, { ...s.input, profiles: sentProfiles(s.input) });
        setJobs((prev) => ({ ...prev, [s.site]: job }));
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          onUnauthorizedRef.current?.();
          break;
        }
        // The run may have started though its answer was lost: that one is followed, not sent again, however far it got.
        // Only a look at the runs that finds none makes it a refusal.
        const code = err instanceof PublishError && err.code ? err.code : "failed";
        if ((await recover(s.site, code, before)) === null) break;
      }
    }
    setStarting(false);
  };

  // Each run going looked at again until it ends, a run in review less often; after a look that failed, less often each
  // time. A look that finds nothing new still sets the next.
  const jobsKey = JSON.stringify(Object.values(jobs).map((j) => j && [j.id, j.status, j.step]));
  useEffect(() => {
    const going = Object.entries(jobs).filter(([, job]) => isOpenJob(job)) as [ProviderId, PublishJob][];
    if (!going.length) return;
    let live = true;
    const every = going.every(([, job]) => job.status === "reviewing") ? 10_000 : 2_500;
    const timer = setTimeout(
      () => {
        void Promise.all(
          going.map(([site, job]) =>
            publishApi.job(job.id).then(
              (next) => {
                if (!live) return true;
                // Only over the same run while it's still open here: a Stop's answer that came first stays.
                setJobs((prev) =>
                  isOpenJob(prev[site]) && prev[site]!.id === next.id ? { ...prev, [site]: next } : prev,
                );
                if (next.site_links) onLinksChangedRef.current(next.site_links, next.site_links_revision);
                return true;
              },
              (err: unknown) => {
                // Signed out: nothing more is looked at until the sign-in is back.
                if (live && err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
                return err instanceof UnauthorizedError ? null : false;
              },
            ),
          ),
        ).then((answers) => {
          if (!live || answers.includes(null)) return;
          setPolls((prev) => ({ done: prev.done + 1, failed: answers.every(Boolean) ? 0 : prev.failed + 1 }));
        });
      },
      Math.min(every * 2 ** polls.failed, 60_000),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // jobsKey stands for the runs' state, polls.done for each look made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobsKey, polls.done]);

  const cancel = async (site: ProviderId) => {
    const job = jobs[site];
    if (!job) return;
    try {
      const stopped = await publishApi.cancel(job.id);
      setJobs((prev) => ({ ...prev, [site]: stopped }));
      if (stopped.site_links) onLinksChangedRef.current(stopped.site_links, stopped.site_links_revision);
      if (stopped.status !== "done") showToast({ message: t("models:publish.progress.stopped") });
    } catch (err) {
      // Still going, and still followed: Stop can be tried again.
      if (err instanceof UnauthorizedError) onUnauthorizedRef.current?.();
      else showToast({ message: t("models:publish.progress.stopFailed"), severity: "error" });
    }
  };

  // Closed with runs going: they're followed on, so their pages still join the model's links; so are starts not known
  // yet, and runs that ended before they were read whole, as the site's own dialog looks for its run and reads it. Not
  // while runs are being started: one that starts after would be followed by no one.
  const close = () => {
    if (starting) return;
    const going = (Object.entries(jobs) as [ProviderId, PublishJob][])
      .filter(([, job]) => isOpenJob(job))
      .map(([site]) => site);
    const handed = [...new Set([...going, ...(Object.keys({ ...lost, ...unread }) as ProviderId[])])];
    if (handed.length) onHandOver(handed);
    onClose();
  };

  const loaded = Boolean(shared && siteForms.length === ticked.length);
  const finding = Object.keys(lost) as ProviderId[];
  const sent = Object.keys(jobs).length > 0 || finding.length > 0;
  const refused = (Object.entries(refusals) as [ProviderId, string][]).map(([site, code]) => (
    <InlineNote key={site} tone="error" announce>
      <Box component="strong" sx={{ fontWeight: 600 }}>
        {MANIFESTS[site].name}
      </Box>
      : {t([`models:publish.refused.${code}`, "models:publish.refused.failed"], { site: MANIFESTS[site].name })}
    </InlineNote>
  ));
  const siteHeading = (site: ProviderId) => (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
      <ProviderLogo id={site} size={18} />
      <Typography variant="body2" fontWeight={600}>
        {MANIFESTS[site].name}
      </Typography>
    </Stack>
  );
  const index = STEPS.indexOf(step);
  const firstPicture = siteForms[0];
  const pictureRules = firstPicture && {
    ...firstPicture.rules,
    minPictures: Math.max(...siteForms.map((s) => s.rules.minPictures)),
    maxPictures: Math.max(...siteForms.map((s) => s.rules.maxPictures)),
    visibilities: [...new Set(siteForms.flatMap((s) => s.rules.visibilities))],
  };

  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" aria-labelledby="publish-multi-title">
      <DialogTitle id="publish-multi-title" sx={{ pb: 1 }}>
        {t("models:publish.multi.title")}
        <Typography variant="body2" color="text.secondary" noWrap>
          {print.title || print.name}
        </Typography>
      </DialogTitle>

      {failed ? (
        <DialogContent>
          <InlineNote tone="error" announce>
            {t("models:publish.loadFailed")}
          </InlineNote>
        </DialogContent>
      ) : sent ? (
        <DialogContent>
          <Stack spacing={2}>
            {(Object.entries(jobs) as [ProviderId, PublishJob][]).map(([site, job]) => (
              <Box key={site}>
                {siteHeading(site)}
                <PublishProgress job={job} site={MANIFESTS[site].name} onCancel={() => void cancel(site)} />
              </Box>
            ))}
            {/* Its start's answer lost, and its runs not looked at yet: neither refused nor sent again meanwhile. */}
            {finding.map((site) => (
              <Box key={site}>
                {siteHeading(site)}
                <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 1 }} aria-live="polite">
                  <CircularProgress size={16} />
                  <Typography variant="body2" color="text.secondary">
                    {t("models:publish.multi.finding")}
                  </Typography>
                </Stack>
              </Box>
            ))}
            {refused}
          </Stack>
        </DialogContent>
      ) : (
        <>
          {/* Above the stepper: its buttons reach up over the row, and would take a click on a site. */}
          <Box sx={{ px: 3, pb: 1, position: "relative", zIndex: 1 }}>
            <Stack
              component="fieldset"
              direction="row"
              spacing={0.75}
              useFlexGap
              flexWrap="wrap"
              aria-label={t("models:publish.multi.sites")}
              sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}
            >
              {sites.map((site) => {
                const on = ticked.includes(site);
                const name = MANIFESTS[site].name;
                // Why it can't be ticked: it's on its way there already, or its form didn't load.
                const off = busy.has(site)
                  ? t("models:publish.multi.going", { site: name })
                  : broken.has(site)
                    ? t("models:publish.multi.siteFailed", { site: name })
                    : null;
                const chip = (
                  <Chip
                    key={site}
                    size="small"
                    avatar={<ProviderLogo id={site} size={18} />}
                    label={name}
                    color={on ? "primary" : "default"}
                    variant={on ? "outlined" : "filled"}
                    // While runs are being started, nothing changes what they send.
                    onClick={off || starting ? undefined : () => toggle(site)}
                    disabled={Boolean(off) || starting}
                    aria-pressed={on}
                  />
                );
                return off ? (
                  <Tooltip key={site} title={off}>
                    <span>{chip}</span>
                  </Tooltip>
                ) : (
                  chip
                );
              })}
            </Stack>
          </Box>
          <Stepper nonLinear activeStep={index} sx={{ px: 3, pb: 1 }}>
            {STEPS.map((s) => (
              <Step key={s} completed={loaded && s !== "send" && !stepMissing(s)}>
                <StepButton onClick={() => setStep(s)} disabled={starting}>
                  {t(`models:publish.multi.steps.${s}`)}
                </StepButton>
              </Step>
            ))}
          </Stepper>
          <DialogContent key={step} sx={{ minHeight: 320 }}>
            {!ticked.length ? (
              <Typography variant="body2" color="text.secondary">
                {t("models:publish.multi.noSites")}
              </Typography>
            ) : !loaded || !shared ? (
              <Stack spacing={1.5} aria-busy="true">
                <Skeleton variant="rounded" height={36} />
                <Skeleton variant="rounded" height={36} />
                <Skeleton variant="rounded" height={96} />
              </Stack>
            ) : step === "details" ? (
              <MultiDetailsStep
                sites={siteForms}
                shared={shared}
                measured={measured}
                licenses={licenses}
                onShared={changeShared}
                onSite={changeSite}
              />
            ) : step === "pictures" && firstPicture && pictureRules ? (
              <Stack spacing={1}>
                <PicturesStep
                  form={firstPicture.form}
                  input={{
                    ...firstPicture.input,
                    pictures: shared.pictures,
                    // Going public anywhere is what its photo note is about.
                    visibility: siteForms.some((s) => s.input.visibility === "public")
                      ? "public"
                      : firstPicture.input.visibility,
                  }}
                  rules={pictureRules}
                  onChange={(changes) => changes.pictures && changeShared({ pictures: changes.pictures })}
                />
                {siteForms
                  .filter((s) => shared.pictures.length > s.rules.maxPictures)
                  .map((s) => (
                    <Typography key={s.site} variant="caption" color="text.secondary">
                      {t("models:publish.multi.firstPictures", { site: s.name, count: s.rules.maxPictures })}
                    </Typography>
                  ))}
              </Stack>
            ) : step === "profiles" ? (
              <Stack spacing={2}>
                {siteForms.map((s) => (
                  <Box key={s.site}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
                      <ProviderLogo id={s.site} size={18} />
                      <Typography variant="body2" fontWeight={600}>
                        {s.name}
                      </Typography>
                    </Stack>
                    {checkFailed[s.site] && (
                      <InlineNote
                        tone="warning"
                        announce
                        sx={{ mb: 1 }}
                        action={
                          <Button size="small" onClick={() => checkAgain(s.site)}>
                            {t("models:publish.multi.checkAgain")}
                          </Button>
                        }
                      >
                        {t("models:publish.multi.checkFailed")}
                      </InlineNote>
                    )}
                    {s.rules.content === "profiles" ? (
                      <ProfilesStep
                        form={s.form}
                        input={s.input}
                        rules={s.rules}
                        checks={checksOf(s)}
                        checkFailed={Boolean(checkFailed[s.site])}
                        print={print}
                        onChange={(changes) => changeSite(s.site, changes)}
                      />
                    ) : (
                      <FilesStep form={s.form} input={s.input} onChange={(changes) => changeSite(s.site, changes)} />
                    )}
                  </Box>
                ))}
              </Stack>
            ) : (
              <Stack spacing={0}>
                {siteForms.map((s) => {
                  const blocker = blockerOf(s);
                  return (
                    <Stack
                      key={s.site}
                      direction="row"
                      spacing={1}
                      alignItems="center"
                      sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}
                    >
                      <ProviderLogo id={s.site} size={18} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" fontWeight={600}>
                          {s.name}
                        </Typography>
                        <SendRowStatus blocker={blocker} disabled={starting} onGoTo={setStep} />
                      </Box>
                      {checkFailed[s.site] && (
                        <Button size="small" onClick={() => checkAgain(s.site)} disabled={starting}>
                          {t("models:publish.multi.checkAgain")}
                        </Button>
                      )}
                      <Segmented<Visibility>
                        disabled={starting}
                        label={t("models:publish.send.as")}
                        value={s.input.visibility}
                        options={s.rules.visibilities.map((v) => ({ value: v, label: t(`models:publish.send.${v}`) }))}
                        onChange={(visibility) => changeSite(s.site, { visibility })}
                      />
                    </Stack>
                  );
                })}
                {/* No site went: why, beside the rows to change and send again. */}
                {refused.length > 0 && (
                  <Stack spacing={1} sx={{ pt: 1.5 }}>
                    {refused}
                  </Stack>
                )}
              </Stack>
            )}
          </DialogContent>
        </>
      )}

      <DialogActions>
        {!sent && !failed && index > 0 && (
          <Button onClick={() => setStep(STEPS[index - 1])} disabled={starting}>
            {t("models:publish.back")}
          </Button>
        )}
        <Box sx={{ flex: 1 }} />
        <Button onClick={close} disabled={starting}>
          {sent ? t("common:close") : t("common:cancel")}
        </Button>
        {!sent && !failed && step !== "send" && (
          <Button variant="contained" onClick={() => setStep(STEPS[index + 1])}>
            {t("models:publish.next")}
          </Button>
        )}
        {!sent && !failed && step === "send" && (
          <Button
            variant="contained"
            disabled={!ready.length || starting}
            onClick={() => void publish()}
            startIcon={starting ? <CircularProgress size={14} /> : undefined}
          >
            {ready.length ? t("models:publish.multi.publishTo", { count: ready.length }) : t("models:publish.publish")}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
