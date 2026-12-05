// Publishing a model to a provider (backend services/publish/): the wizard's starting point, the check of each print
// profile, and the run that sends it.
import { authHeaders } from "../utils/auth";
import { apiBase, readCodedError, UnauthorizedError } from "./client";
import type { SiteLink } from "./prints";

export type PublishVisibility = "draft" | "private" | "public";
export type PublishSource = "original" | "remix" | "reupload";
export type PublishPrinter = { id: string; nozzle: string };

/** One of the model's files to publish as it is, on a site that takes files: a model file (a plate) or another. */
export type PublishFileInput = { id: string; kind: "plate" | "file" };

export type PublishInput = {
  title: string;
  /** The short line beside the title, on a site with one; empty otherwise. */
  summary: string;
  /** Markdown, as the model's own description. */
  description: string;
  tags: string[];
  category_id: string | null;
  /** A Thingport licence id the site offers. */
  license: string;
  source: PublishSource;
  original_url: string | null;
  /** What a remix changed, on a site that asks apart. */
  remix_note: string;
  /** Whether it was made with AI, on a site that asks; null unanswered. */
  ai_generated: boolean | null;
  /** The model's pictures by id, its cover first. */
  pictures: string[];
  profiles: { plate_id: string; title: string; pictures: string[]; printer: PublishPrinter | null }[];
  files: PublishFileInput[];
  visibility: PublishVisibility;
};

/** One of the model's files, on a site that takes files. `role`: MODEL, SUPPORTING, PREPARED or LICENSE. */
export type PublishModelFile = {
  id: string;
  kind: "plate" | "file";
  filename: string;
  folder: string | null;
  role: string;
};

/** Why a model can't be published as it is. */
export type PublishProblem = "not-signed-in" | "no-profiles" | "no-files" | "license-forbids" | "already-there";

export type PublishForm = {
  provider: string;
  /** Its source's page, which a remix or a reupload names. */
  source_url: string | null;
  /** For a model from another site, the licences it may go under as each source; none where its licence forbids it. */
  source_licenses: Partial<Record<PublishSource, string[]>> | null;
  problems: PublishProblem[];
  options: { categories: { id: string; name: string; parent_id: string | null }[]; licenses: string[] };
  profiles: { plate_id: string; filename: string; title: string }[];
  /** The printer brand its print profiles are for (the catalogue's id: "bambulab", "creality"), whose printers one is
   *  picked from; null where it takes no profiles. */
  printer_brand: string | null;
  /** Of the brand's printers, the only ones it takes, by catalogue id ("snapmaker-u1"); null where it takes them all. */
  printer_ids: readonly string[] | null;
  /** The nozzles it takes profiles for ("0.4"); null where it takes every one a printer has. */
  printer_nozzles: readonly string[] | null;
  /** The slicer its print profiles are for, by its id ("bambustudio", "crealityprintlink"); null without profiles. */
  printer_slicer: string | null;
  files: PublishModelFile[];
  /** Each with its address, read with the list, so a picture added since the page opened shows too. */
  pictures: { id: string; generated: boolean; url: string }[];
  input: PublishInput;
};

/** One thing the site would turn down in a print profile's 3MF, and what the copy it gets changes (null: only the
 *  slicer can). */
export type PublishIssue = {
  check: string;
  problem: string;
  plate: number | null;
  objects?: string[];
  fix: string | null;
};

export type PublishCheck = { printer: PublishPrinter | null; needs_printer: boolean; issues: PublishIssue[] };

/** A description's length as a site getting it each way (PublishRules.descriptionAs) counts it toward its limit, and
 *  whether its links and pictures, each written out with its address, come to more than any site takes (LINKS_MAX). */
export type DescriptionLengths = { html: number; markdown: number; text: number; linksTooLong: boolean };

export type PublishJobStatus = "queued" | "running" | "reviewing" | "done" | "failed" | "cancelled";

export type PublishJob = {
  id: string;
  print_id: string;
  provider: string;
  status: PublishJobStatus;
  step: string | null;
  visibility: PublishVisibility;
  error: { code: string; message?: string | null } | null;
  url: string | null;
  created_at: string;
  finished_at: string | null;
  /** Once it's done, the model's links, its new page among them (from a fetch of one run only). */
  site_links?: SiteLink[] | null;
  /** The model's revision those links were read at; missing from a server before revisions. */
  site_links_revision?: number;
};

/** A refusal of the wizard's answers, by the code the backend gave (TITLE_LONG, PICTURE_COUNT, …). */
export class PublishError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "PublishError";
  }
}

async function call<T>(path: string, init: RequestInit = {}, fallback = "Publishing failed"): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: authHeaders(init.body ? { "Content-Type": "application/json" } : {}),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    const { message, code } = await readCodedError(res, fallback);
    throw new PublishError(message, code);
  }
  return res.json() as Promise<T>;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const publishApi = {
  form: (printId: string, provider: string) => call<PublishForm>(`/print/${printId}/publish/${provider}`),
  check: (printId: string, provider: string, plateId: string, printer: PublishPrinter | null) =>
    call<PublishCheck>(`/print/${printId}/publish/${provider}/check`, post({ plate_id: plateId, printer })),
  descriptionLengths: (description: string, signal?: AbortSignal) =>
    call<DescriptionLengths>("/publish/description-length", { ...post({ description }), signal }),
  start: (printId: string, provider: string, input: PublishInput) =>
    call<PublishJob>(`/print/${printId}/publish/${provider}`, post(input)),
  jobs: async (printId: string) => (await call<{ jobs: PublishJob[] }>(`/print/${printId}/publish-jobs`)).jobs,
  job: (jobId: string) => call<PublishJob>(`/publish-jobs/${jobId}`),
  cancel: (jobId: string) => call<PublishJob>(`/publish-jobs/${jobId}/cancel`, post({})),
};
