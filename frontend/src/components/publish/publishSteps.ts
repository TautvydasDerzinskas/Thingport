// What the publish wizard's steps still need, and where it opens: the logic of PublishDialog, kept apart to be tested.
import type { PublishCheck, PublishInput, PublishJob } from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";

export const PUBLISH_STEPS = ["details", "pictures", "profiles", "send"] as const;
export type PublishStep = (typeof PUBLISH_STEPS)[number];

/** What a step lacks, by the key its message is under (models:publish.missing.*). */
export type Missing =
  | "title"
  | "titleLong"
  | "tagLong"
  | "descriptionLong"
  | "category"
  | "license"
  | "originalUrl"
  | "pictures"
  | "profiles"
  | "profileTitle"
  | "printer"
  | "cantPublish"
  | "checking";

/** The longest tag the publish route takes, trimmed as it trims them. */
export const TAG_MAX = 100;
/** The longest description the publish route takes. */
export const DESCRIPTION_MAX = 100_000;

/** The print profiles a run sends: a draft holds only the first. */
export const sentProfiles = (input: PublishInput) =>
  input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;

/** A 3MF the site can't take at all, whatever the copy changes. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);

export function blockingIssue(check: PublishCheck | undefined): string | null {
  return check?.issues.find((issue) => UNPUBLISHABLE.has(issue.problem))?.problem ?? null;
}

export function isWebLink(text: string | null): boolean {
  try {
    const url = new URL(text ?? "");
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** What each step still needs before the model can be sent. A profile's check still running counts, so Publish
 *  waits for it. */
export function missingByStep(
  input: PublishInput,
  rules: PublishRules,
  checks: Record<string, PublishCheck | undefined>,
): Record<PublishStep, Missing[]> {
  const details: Missing[] = [];
  // Counted as it's sent, trimmed.
  const sentTitle = input.title.trim();
  if (!sentTitle) details.push("title");
  else if (sentTitle.length > rules.titleMax) details.push("titleLong");
  if (input.tags.some((tag) => tag.trim().length > TAG_MAX)) details.push("tagLong");
  if (input.description.length > DESCRIPTION_MAX) details.push("descriptionLong");
  if (!input.category_id) details.push("category");
  if (!input.license) details.push("license");
  if (input.source === "remix" && !isWebLink(input.original_url)) details.push("originalUrl");

  const pictures: Missing[] =
    input.pictures.length < rules.minPictures || input.pictures.length > rules.maxPictures ? ["pictures"] : [];

  const profiles: Missing[] = [];
  if (!input.profiles.length) profiles.push("profiles");
  // A profile a draft leaves out can't hold it back.
  for (const profile of sentProfiles(input)) {
    const check = checks[profile.plate_id];
    const title = profile.title.trim();
    if (!title || title.length > rules.profileTitleMax) profiles.push("profileTitle");
    if (!check) profiles.push("checking");
    else if (blockingIssue(check)) profiles.push("cantPublish");
    else if (check.needs_printer && !profile.printer) profiles.push("printer");
  }
  return { details, pictures, profiles: [...new Set(profiles)], send: [] };
}

/** Where the wizard opens: the first step that needs something, else Send, ready to go. */
export function openingStep(missing: Record<PublishStep, Missing[]>): PublishStep {
  return PUBLISH_STEPS.find((step) => missing[step].length) ?? "send";
}

/** A run still going, which the wizard shows instead of its steps. */
export const isOpenJob = (job: PublishJob | null | undefined) =>
  !!job && (job.status === "queued" || job.status === "running" || job.status === "reviewing");

/** A run's step as the app names it: its key under models:publish.progress, and the numbers it carries. */
export function jobStep(job: Pick<PublishJob, "status" | "step">): { key: string; values?: Record<string, number> } {
  if (job.status !== "running" && job.status !== "reviewing") return { key: job.status };
  const profile = /^profile (\d+) of (\d+)$/.exec(job.step ?? "");
  if (profile) return { key: "profile", values: { n: Number(profile[1]), total: Number(profile[2]) } };
  if (job.status === "reviewing" || job.step === "reviewing") return { key: "reviewing" };
  return { key: job.step === "draft" ? "draft" : "uploading" };
}
