// Publishing a user's model to a provider (docs/PROVIDER_DEVELOPMENT.md, Publishing): the wizard's starting point
// from the model, its answers checked against the site's rules, and the jobs that send it, one at a time, going on
// after a restart from what the site already has. A provider sends it (ProviderBackend.publish); this decides what.

import path from "node:path";
import type { Prisma, PublishJob } from "@prisma/client";
import { z } from "zod";
import { STORAGE } from "../../config";
import { prisma } from "../../db";
import { previewImageUrl } from "../../dto";
import { createLogger } from "../../logger";
import { isProviderId, MANIFESTS, type ProviderId } from "../../providers/index.generated";
import { PROVIDERS } from "../../providers/registry";
import type { PublishRules } from "../../providers/_lib/types.generated";
import { buildImportSourceUrl } from "../../sources/sourceUrls";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import { createLog } from "../auditLog";
import { allowsOf, storedLicense } from "../licenseService";
import { createNotification } from "../notificationService";
import { assertNotToolModel } from "../printEditService";
import { addSiteLink, SITE_LINK_LIMIT, siteLinksOf, type SiteLinkOut } from "../siteLinkService";
import { checkThreeMf } from "../threeMfCheck";
import type { ThreeMfCheckResult } from "../threeMfCheck/types";
import {
  PublishFailure,
  type ProviderPublisher,
  type PublishError,
  type PublishInput,
  type PublishPrepared,
  type PublishProblem,
  type PublishStatus,
} from "./types";

const log = createLogger("publish");

/** How long a run waiting on a review gives way before it looks again, and a failed try before it goes again. */
export const publishTiming = { recheckMs: 5 * 60_000, retryMs: [60_000, 5 * 60_000, 15 * 60_000], tickMs: 60_000 };

const isThreeMf = (filename: string) => /\.3mf$/i.test(filename);
const stem = (filename: string) => filename.replace(/\.[^./]+$/, "");

/** The provider, its rules and its publisher, for one whose manifest says it takes models. */
function publisherOf(provider: string): { id: ProviderId; rules: PublishRules; publisher: ProviderPublisher } {
  if (!isProviderId(provider)) throw new HttpError(404, "Not a provider");
  const capabilities = MANIFESTS[provider].capabilities;
  const rules = "publish" in capabilities ? (capabilities.publish as PublishRules) : undefined;
  const publisher = PROVIDERS[provider].publish;
  if (!rules || !publisher) throw new HttpError(404, "Models can't be published to that site");
  return { id: provider, rules, publisher };
}

async function ownModel(userId: string, printId: string) {
  const print = await prisma.print.findFirst({
    where: { id: printId, userId },
    include: {
      plates: { orderBy: { position: "asc" } },
      previewImages: { orderBy: { position: "asc" } },
      category: { include: { siteIds: true } },
    },
  });
  if (!print) throw new HttpError(404, "Print not found");
  assertNotToolModel(print);
  return print;
}
type OwnModel = Awaited<ReturnType<typeof ownModel>>;

/** The source's licence a remix keeps, and whether the site offers it and it allows a remix: null for a model of its
 *  own. */
function sourceLicense(print: OwnModel, offered: string[]): { id: string | null; allowed: boolean } | null {
  if (!print.sourceProvider) return null;
  const license = storedLicense(print.license);
  const id = license?.id ?? null;
  return { id, allowed: !!id && offered.includes(id) && allowsOf(license).includes("remix") };
}

/** The wizard's starting point for publishing the user's model to `provider`. */
export async function preparePublish(userId: string, printId: string, provider: string): Promise<PublishPrepared> {
  const { id, rules, publisher } = publisherOf(provider);
  const print = await ownModel(userId, printId);
  const options = await publisher.options(userId);
  const profiles = print.plates.filter((plate) => isThreeMf(plate.filename));
  const source = sourceLicense(print, options.licenses);
  const own = storedLicense(print.license)?.id ?? null;
  const sourceUrl = buildImportSourceUrl(print.sourceProvider, print.sourceExternalId);
  const categoryId = print.category?.siteIds.find((site) => site.provider === id)?.siteId ?? null;

  const problems: PublishProblem[] = [];
  if (!(await publisher.signedIn(userId))) problems.push("not-signed-in");
  if (!profiles.length) problems.push("no-profiles");
  if (print.sourceProvider === id) problems.push("already-there");
  if (source && !source.allowed) problems.push("license-forbids");

  // Its own pictures before Thingport's renders, as many as the site takes; one whose file is gone isn't offered.
  const pictures = [
    ...print.previewImages.filter((image) => !image.generated),
    ...print.previewImages.filter((image) => image.generated),
  ].flatMap((image) => {
    const url = previewImageUrl(image.id, print.assetsPath);
    return url ? [{ id: image.id, generated: image.generated, url }] : [];
  });
  return {
    provider: id,
    sourceUrl,
    lockedLicense: source?.id ?? null,
    problems,
    options,
    profiles: profiles.map((plate) => ({ plateId: plate.id, filename: plate.filename, title: profileTitle(plate) })),
    pictures,
    input: {
      title: (print.title?.trim() || print.name).slice(0, rules.titleMax),
      description: print.notes ?? "",
      tags: print.tags,
      categoryId: options.categories.some((c) => c.id === categoryId) ? categoryId : null,
      license: source ? (source.id ?? "") : own && options.licenses.includes(own) ? own : "",
      source: print.sourceProvider ? "remix" : "original",
      originalUrl: print.sourceProvider ? sourceUrl : null,
      pictures: pictures.slice(0, rules.maxPictures).map((image) => image.id),
      profiles: profiles.map((plate) => ({
        plateId: plate.id,
        title: profileTitle(plate).slice(0, rules.profileTitleMax),
        pictures: [],
        printer: null,
      })),
      visibility: rules.visibilities[0],
    },
  };
}

function profileTitle(plate: OwnModel["plates"][number]): string {
  const stored =
    plate.profile && typeof plate.profile === "object" && !Array.isArray(plate.profile) ? plate.profile : {};
  const title = (stored as { title?: unknown }).title;
  return (typeof title === "string" && title.trim()) || stem(plate.filename);
}

/** What the site would find wrong with one of the model's 3MFs as a print profile, and what the copy it gets fixes. */
export async function checkPublishProfile(
  userId: string,
  printId: string,
  provider: string,
  plateId: string,
  printer: { id: string; nozzle: string } | null,
): Promise<ThreeMfCheckResult> {
  publisherOf(provider);
  const rules = PROVIDERS[provider as ProviderId].publishThreeMf;
  const print = await ownModel(userId, printId);
  const plate = print.plates.find((p) => p.id === plateId && isThreeMf(p.filename));
  if (!plate) throw new HttpError(404, "Not one of the model's 3MFs");
  if (!rules) return { printer: null, needsPrinter: false, issues: [] };
  return checkThreeMf(path.join(STORAGE, plate.storagePath), rules, { printer });
}

const printerSchema = z.object({ id: z.string().min(1).max(200), nozzle: z.string().min(1).max(10) }).nullable();
const inputSchema = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000),
  tags: z.array(z.string().trim().min(1).max(100)).max(100),
  category_id: z.string().max(50).nullable(),
  license: z.string().min(1).max(100),
  source: z.enum(["original", "remix"]),
  original_url: z.string().max(2048).nullable(),
  pictures: z.array(z.string().max(50)).max(100),
  profiles: z
    .array(
      z.object({
        plate_id: z.string().max(50),
        title: z.string().trim().min(1).max(500),
        pictures: z.array(z.string().max(50)).max(100),
        printer: printerSchema,
      }),
    )
    .min(1)
    .max(100),
  visibility: z.enum(["draft", "private", "public"]),
});

/** The wizard's answers, held to the site's rules and to what the model has. */
function checkedInput(body: unknown, prepared: PublishPrepared, rules: PublishRules): PublishInput {
  const raw = parseBody(inputSchema, body);
  const refuse = (message: string, code: string) => {
    throw new HttpError(400, message, code);
  };
  if (prepared.problems.length) throw new HttpError(409, "This model can't be published yet", prepared.problems[0]);
  if (raw.title.length > rules.titleMax) refuse(`A title takes up to ${rules.titleMax} characters`, "TITLE_LONG");
  const pictureIds = new Set(prepared.pictures.map((p) => p.id));
  const pictures = [...new Set(raw.pictures)];
  if (pictures.some((id) => !pictureIds.has(id))) refuse("That isn't one of the model's pictures", "NOT_A_PICTURE");
  if (pictures.length < rules.minPictures || pictures.length > rules.maxPictures) {
    refuse(`Pick ${rules.minPictures} to ${rules.maxPictures} pictures`, "PICTURE_COUNT");
  }
  const plateIds = new Set(prepared.profiles.map((p) => p.plateId));
  const seen = new Set<string>();
  for (const profile of raw.profiles) {
    if (!plateIds.has(profile.plate_id) || seen.has(profile.plate_id))
      refuse("Not one of the model's 3MFs", "NOT_A_PROFILE");
    seen.add(profile.plate_id);
    if (profile.title.length > rules.profileTitleMax) {
      refuse(`A print profile's title takes up to ${rules.profileTitleMax} characters`, "TITLE_LONG");
    }
    if (profile.pictures.some((id) => !pictureIds.has(id)))
      refuse("That isn't one of the model's pictures", "NOT_A_PICTURE");
  }
  if (raw.category_id === null || !prepared.options.categories.some((c) => c.id === raw.category_id)) {
    refuse("Pick one of the site's categories", "CATEGORY");
  }
  if (!prepared.options.licenses.includes(raw.license)) refuse("Pick one of the site's licences", "LICENSE");
  if (prepared.lockedLicense !== null && raw.license !== prepared.lockedLicense) {
    refuse("A remix keeps its original's licence", "LICENSE_LOCKED");
  }
  if (!rules.sources.includes(raw.source)) refuse("The site doesn't take that", "SOURCE");
  if (prepared.sourceUrl && raw.source !== "remix") refuse("A model from another site goes as a remix of it", "SOURCE");
  let originalUrl: string | null = null;
  // A model from another site is a remix of its page there, whatever page was sent.
  if (raw.source === "remix" && prepared.sourceUrl) originalUrl = prepared.sourceUrl;
  else if (raw.source === "remix") {
    try {
      const url = new URL(raw.original_url ?? "");
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("not a web page");
      originalUrl = url.toString();
    } catch {
      refuse("A remix names the page of its original", "ORIGINAL_URL");
    }
  }
  if (!rules.visibilities.includes(raw.visibility)) refuse("The site doesn't take that", "VISIBILITY");
  return {
    title: raw.title,
    description: raw.description,
    tags: [...new Set(raw.tags)],
    categoryId: raw.category_id,
    license: raw.license,
    source: raw.source,
    originalUrl,
    pictures,
    profiles: raw.profiles.map((p) => ({
      plateId: p.plate_id,
      title: p.title,
      pictures: [...new Set(p.pictures)],
      printer: p.printer,
    })),
    visibility: raw.visibility,
  };
}

export type PublishJobOut = {
  id: string;
  print_id: string;
  provider: string;
  status: PublishStatus;
  step: string | null;
  visibility: PublishInput["visibility"];
  error: PublishError | null;
  url: string | null;
  created_at: string;
  finished_at: string | null;
};

function jobOut(job: PublishJob): PublishJobOut {
  const input = job.input as Partial<PublishInput>;
  return {
    id: job.id,
    print_id: job.printId,
    provider: job.provider,
    status: job.status as PublishStatus,
    step: job.step,
    visibility: input.visibility ?? "draft",
    error: (job.error as PublishError | null) ?? null,
    url: job.resultUrl,
    created_at: job.createdAt.toISOString(),
    finished_at: job.finishedAt?.toISOString() ?? null,
  };
}

const OPEN: PublishStatus[] = ["queued", "running", "reviewing"];

/** Starts publishing the user's model with the wizard's answers. One at a time per model and site. */
export async function startPublish(
  userId: string,
  printId: string,
  provider: string,
  body: unknown,
): Promise<PublishJobOut> {
  const { rules } = publisherOf(provider);
  const prepared = await preparePublish(userId, printId, provider);
  const input = checkedInput(body, prepared, rules);
  // Its page there will be one of its links: a model with as many as it can have can't take it.
  if (input.visibility !== "draft" && (await prisma.printSiteLink.count({ where: { printId } })) >= SITE_LINK_LIMIT) {
    throw new HttpError(409, `A model has up to ${SITE_LINK_LIMIT} links: remove one to publish it`, "SITE_LINK_LIMIT");
  }
  const job = await prisma.$transaction(async (tx) => {
    // The model's row held, so two starts at once can't both find none running.
    await tx.$queryRaw`SELECT id FROM "Print" WHERE id = ${printId} AND "userId" = ${userId} FOR UPDATE`;
    const open = await tx.publishJob.findFirst({ where: { printId, provider, status: { in: OPEN } } });
    if (open) throw new HttpError(409, "It's being published there already", "PUBLISH_RUNNING");
    return tx.publishJob.create({
      data: { userId, printId, provider, input: input as unknown as Prisma.InputJsonValue },
    });
  });
  kickPublishRunner();
  return jobOut(job);
}

/** The run, and once it's done the model's links, its new page there among them, for the model's page to show: a run
 *  that failed or was stopped after the site made its page has added that page to them too. */
export async function getPublishJob(
  userId: string,
  jobId: string,
): Promise<PublishJobOut & { site_links: SiteLinkOut[] | null }> {
  const job = await prisma.publishJob.findFirst({ where: { id: jobId, userId } });
  if (!job) throw new HttpError(404, "No such publish run");
  const linked = job.status === "done" || ((job.status === "failed" || job.status === "cancelled") && job.resultUrl);
  return { ...jobOut(job), site_links: linked ? await siteLinksOf(job.printId) : null };
}

/** The model's runs, newest first: the wizard opens on one still going. */
export async function listPublishJobs(userId: string, printId: string): Promise<PublishJobOut[]> {
  const jobs = await prisma.publishJob.findMany({
    where: { printId, userId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return jobs.map(jobOut);
}

/** The runs this process has taken, from just before the runner claims one until it lets go. */
const inFlight = new Set<string>();
const cancelling = new Set<string>();

/** Stops a run. What it sent stays on the site: a draft there is the user's to finish or delete. One in flight, whatever
 *  it last stored, stops before its next call to the site; its row says cancelled from now on, which every write the
 *  run makes after is held to. */
export async function cancelPublishJob(userId: string, jobId: string): Promise<PublishJobOut> {
  const job = await prisma.publishJob.findFirst({ where: { id: jobId, userId }, select: { id: true } });
  if (!job) throw new HttpError(404, "No such publish run");
  if (inFlight.has(job.id)) cancelling.add(job.id);
  await prisma.publishJob.updateMany({
    where: { id: job.id, status: { in: OPEN } },
    data: { status: "cancelled", finishedAt: new Date(), nextRunAt: null },
  });
  // Again after the write: the runner may have taken it meanwhile, which a claim from then on can't.
  if (inFlight.has(job.id)) cancelling.add(job.id);
  return getPublishJob(userId, jobId);
}

// --- The runner ---

let draining: Promise<void> | null = null;
let ticker: NodeJS.Timeout | null = null;
// Whether the runs a restart cut short have been put back since this process started (resumePublishJobs).
let recovered = false;

/** Runs every job that's due, one at a time; a call while it does joins that drain. Never rejects: a drain the
 *  database cut short is logged, and the next tick starts another. */
export function kickPublishRunner(): Promise<void> {
  draining ??= drain()
    .catch((err: unknown) => {
      log.warn("the publish runner stopped", { error: err });
      // It can leave the run it held as running: the next drain puts that back first, as at startup.
      recovered = false;
    })
    .finally(() => {
      draining = null;
    });
  return draining;
}

async function nextDue(ran: Set<string>): Promise<PublishJob | null> {
  return prisma.publishJob.findFirst({
    where: {
      id: { notIn: [...ran] },
      status: { in: ["queued", "reviewing"] },
      OR: [{ nextRunAt: null }, { nextRunAt: { lte: new Date() } }],
    },
    orderBy: [{ nextRunAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
  });
}

async function drain(): Promise<void> {
  if (!recovered) {
    // Left running by the process before, which goes on from what it kept: not one this process has taken meanwhile.
    await prisma.publishJob.updateMany({
      where: { status: "running", id: { notIn: [...inFlight] } },
      data: { status: "queued" },
    });
    recovered = true;
  }
  // Each once a drain: one put back to wait on a review or to try again comes round on a later one.
  const ran = new Set<string>();
  for (;;) {
    const job = await nextDue(ran);
    if (!job) return;
    ran.add(job.id);
    // In flight before it's claimed, so a cancel from then on reaches it.
    inFlight.add(job.id);
    try {
      // Taken only from the status it was read in, so a cancel meanwhile holds.
      const { count } = await prisma.publishJob.updateMany({
        where: { id: job.id, status: job.status },
        data: { status: "running", nextRunAt: null },
      });
      if (count) await runJob({ ...job, status: "running" });
    } finally {
      inFlight.delete(job.id);
      cancelling.delete(job.id);
    }
  }
}

/** Thrown by a cancelled run's save, to stop its publisher before its next call to the site. */
class Cancelled extends Error {}

type Attempted = { tries?: number };

async function runJob(job: PublishJob): Promise<void> {
  const { publisher } = publisherOf(job.provider);
  let state = (job.state ?? {}) as Record<string, unknown> & Attempted;
  const input = job.input as unknown as PublishInput;
  // Every write is held to a run still going: a cancel's row stays cancelled.
  const update = (data: Prisma.PublishJobUpdateManyMutationInput) =>
    prisma.publishJob.updateMany({ where: { id: job.id, status: { in: ["running", "reviewing"] } }, data });
  // What the site handed back goes on the row of a cancelled run too, its status left as it is: the ids of what it
  // holds there.
  const keep = (data: Pick<Prisma.PublishJobUpdateManyMutationInput, "state" | "resultUrl">) =>
    prisma.publishJob.updateMany({
      where: { id: job.id, status: { in: ["running", "reviewing", "cancelled"] } },
      data,
    });
  // The model's page there, once the site has made it, though a later step fails.
  let page: string | null = null;
  // Set once a save finds its row no longer going: cancelled, or gone with its model.
  let stopped = false;
  const halted = () => stopped || cancelling.has(job.id);
  const linkPage = (url: string) => addSiteLink(job.userId, job.printId, url, "publish");
  // A cancelled run's end: what it knew of the site, and its page there if it had one, kept on its row again first, in
  // case the write that tried failed.
  const stop = async () => {
    await keep({ state: state as Prisma.InputJsonValue, ...(page ? { resultUrl: page } : {}) });
    await update({ status: "cancelled", finishedAt: new Date() });
  };
  try {
    if (cancelling.has(job.id)) throw new Cancelled();
    const outcome = await publisher.publish({
      jobId: job.id,
      userId: job.userId,
      printId: job.printId,
      input,
      state,
      save: async ({ state: next, step, status }) => {
        if (next) state = next as typeof state;
        const written = halted()
          ? 0
          : (
              await update({
                ...(next ? { state: next as Prisma.InputJsonValue } : {}),
                ...(step !== undefined ? { step } : {}),
                ...(status ? { status } : {}),
              })
            ).count;
        // A row no longer going was cancelled, whichever way the cancel came, or went with its model.
        if (!written) stopped = true;
        if (halted()) {
          if (next) await keep({ state: next as Prisma.InputJsonValue });
          throw new Cancelled();
        }
      },
      published: async (url) => {
        page = url;
        await keep({ resultUrl: url });
        // Linked again as the run ends: a miss here is made up for then.
        await linkPage(url).catch((err: unknown) =>
          log.warn("couldn't add a published model's link", { job: job.id, error: err }),
        );
      },
      wait: async (ms) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          if (halted()) return false;
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000, until - Date.now())));
        }
        return !halted();
      },
      cancelled: halted,
    });
    if (halted()) {
      await stop();
      return;
    }
    if (outcome === "pending") {
      await update({ status: "reviewing", nextRunAt: new Date(Date.now() + publishTiming.recheckMs) });
      return;
    }
    // Its page among the model's links before the run reads as done, so whoever sees it done sees the link too. One
    // the model can't take (its links full) leaves the run done, saying so; a database out of reach has the run tried
    // again, from what it kept, so nothing goes to the site again.
    let linkError: PublishError | null = null;
    if (!outcome.draft) {
      page = outcome.url;
      const refused = await linkPage(outcome.url).then(
        () => null,
        (err: unknown) => err,
      );
      if (refused) log.warn("couldn't add a published model's link", { job: job.id, error: refused });
      if (refused instanceof HttpError) linkError = { code: "link-failed", message: null };
      else if (refused) throw new PublishFailure("link-failed", null, true);
    }
    const { count } = await update({
      status: "done",
      resultUrl: outcome.url,
      finishedAt: new Date(),
      ...(linkError ? { error: linkError as unknown as Prisma.InputJsonValue } : {}),
    });
    if (count) await finished(job, input, outcome.url, outcome.draft);
    // A cancel that came first keeps its status, with where the run left the model there: a draft's page among it.
    else await keep({ resultUrl: outcome.url });
  } catch (err) {
    if (halted()) {
      await stop();
      return;
    }
    const failure = err instanceof PublishFailure ? err : new PublishFailure("failed");
    if (!(err instanceof PublishFailure)) log.warn("a publish run failed", { job: job.id, error: err });
    const attempts = (state.tries ?? 0) + 1;
    if (failure.retry && attempts <= publishTiming.retryMs.length) {
      await update({
        status: "queued",
        state: { ...state, tries: attempts } as Prisma.InputJsonValue,
        nextRunAt: new Date(Date.now() + publishTiming.retryMs[attempts - 1]),
      });
      return;
    }
    const error: PublishError = { code: failure.code, message: failure.siteMessage };
    const { count } = await update({
      status: "failed",
      // What it knew of the site, a draft there among it, though the save that would have kept it failed.
      state: state as Prisma.InputJsonValue,
      error: error as unknown as Prisma.InputJsonValue,
      finishedAt: new Date(),
      ...(page ? { resultUrl: page } : {}),
    });
    if (count) await failed(job, input, error, page);
  }
}

async function finished(job: PublishJob, input: PublishInput, url: string, draft: boolean): Promise<void> {
  const site = MANIFESTS[job.provider as ProviderId].name;
  void createLog({
    userId: job.userId,
    action: "model_published",
    targetId: job.printId,
    details: { name: input.title, provider: job.provider, url, visibility: input.visibility },
  });
  await createNotification(job.userId, {
    type: "general",
    title: draft ? `Your draft is on ${site}` : `Published on ${site}`,
    message: { key: draft ? "publishDrafted" : "published", values: { title: input.title, site } },
    externalUrl: url,
    internalPath: `/models/${job.printId}`,
  }).catch(() => undefined);
}

/** `page` is the model's page there where the site made it before the step that failed. */
async function failed(job: PublishJob, input: PublishInput, error: PublishError, page: string | null): Promise<void> {
  const site = MANIFESTS[job.provider as ProviderId].name;
  await createNotification(job.userId, {
    type: "general",
    title: `Couldn't publish on ${site}`,
    message: { key: "publishFailed", values: { title: input.title, site } },
    body: error.message ?? null,
    ...(page ? { externalUrl: page } : {}),
    internalPath: `/models/${job.printId}`,
  }).catch(() => undefined);
}

/** At startup: a run a restart cut short goes on from what it kept, and those waiting on a review are looked at
 *  again when they're due. A database out of reach now only delays that: each drain puts those runs back first, until
 *  that has gone through once. */
export async function resumePublishJobs(): Promise<void> {
  recovered = false;
  ticker ??= setInterval(() => void kickPublishRunner(), publishTiming.tickMs);
  ticker.unref();
  await kickPublishRunner();
}

/** The wizard's starting point as the API gives it. */
export function publishFormOut(prepared: PublishPrepared) {
  const { input } = prepared;
  return {
    provider: prepared.provider,
    source_url: prepared.sourceUrl,
    locked_license: prepared.lockedLicense,
    problems: prepared.problems,
    options: {
      categories: prepared.options.categories.map((c) => ({ id: c.id, name: c.name, parent_id: c.parentId })),
      licenses: prepared.options.licenses,
    },
    profiles: prepared.profiles.map((p) => ({ plate_id: p.plateId, filename: p.filename, title: p.title })),
    pictures: prepared.pictures,
    input: {
      title: input.title,
      description: input.description,
      tags: input.tags,
      category_id: input.categoryId,
      license: input.license,
      source: input.source,
      original_url: input.originalUrl,
      pictures: input.pictures,
      profiles: input.profiles.map((p) => ({
        plate_id: p.plateId,
        title: p.title,
        pictures: p.pictures,
        printer: p.printer,
      })),
      visibility: input.visibility,
    },
  };
}
