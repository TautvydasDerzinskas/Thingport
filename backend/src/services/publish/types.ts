// Publishing a model to a provider: what the wizard asks and gets, and what a provider's publisher does with it.
import type { PublishRules } from "../../providers/_lib/types.generated";
import type { ThreeMfCheckResult, ThreeMfPrinter } from "../threeMfCheck/types";

export type PublishSource = PublishRules["sources"][number];
export type PublishVisibility = PublishRules["visibilities"][number];

/** A print profile to publish: one of the model's 3MFs. */
export type PublishProfileInput = {
  plateId: string;
  title: string;
  /** The model's pictures to show with it, by id: a photo of it printed, on a site that asks for one. */
  pictures: string[];
  /** The printer to publish it for, where its file isn't for one of the site's (ThreeMfCheckResult.needsPrinter). */
  printer: ThreeMfPrinter | null;
};

/** One of the model's files to publish as it is, on a site that takes files (PublishRules.content "files"): a model
 *  file (a plate) or another of its files (supporting, or the prepared print). */
export type PublishFileInput = { id: string; kind: "plate" | "file" };

/** The wizard's answers, as the publish route takes them. */
export type PublishInput = {
  title: string;
  /** The short line beside the title, on a site with one (PublishRules.summaryMax); empty otherwise. */
  summary: string;
  /** Markdown, as the model's own description is: the publisher writes it as the site wants it. */
  description: string;
  tags: string[];
  /** The site's category, by its id there. */
  categoryId: string | null;
  /** A Thingport licence id, one of those the site offers (PublishOptions.licenses). */
  license: string;
  source: PublishSource;
  /** A remix's or a reupload's original: the page it was changed from, or posted from. */
  originalUrl: string | null;
  /** What a remix changed, on a site that asks for it apart (PublishRules.remixNote); empty otherwise. */
  remixNote: string;
  /** Whether it was made with AI, on a site that asks (PublishRules.aiGenerated); null unanswered. */
  aiGenerated: boolean | null;
  /** The model's pictures by id, its cover first. */
  pictures: string[];
  /** Its 3MFs as print profiles, on a site that takes those (content "profiles"). */
  profiles: PublishProfileInput[];
  /** Its files as they are, on a site that takes those (content "files"). */
  files: PublishFileInput[];
  visibility: PublishVisibility;
};

/** What the site offers to pick from. */
export type PublishOptions = {
  categories: { id: string; name: string; parentId: string | null }[];
  /** Thingport licence ids, in the order the site lists them. */
  licenses: string[];
  /** The licences a remix of one may take, by Thingport id, where the site says (Printables does); a remix keeps its
   *  original's licence where it doesn't. */
  remixLicenses?: Record<string, string[]>;
};

/** The wizard's starting point: the answers as the model gives them, what the site offers, and why it can't be
 *  published yet, if it can't. */
export type PublishPrepared = {
  provider: string;
  input: PublishInput;
  options: PublishOptions;
  /** Its source's page, for a model that has one: published, it's a remix or a reupload of that page and credits it. */
  sourceUrl: string | null;
  /** For a model from another site, the licences it may go under as each source the site takes (a reupload keeps its
   *  original's, a remix what that licence allows); none where that licence forbids it. Null for a model of its own. */
  sourceLicenses: Partial<Record<PublishSource, string[]>> | null;
  /** The model's 3MFs, each a print profile it can publish. */
  profiles: { plateId: string; filename: string; title: string }[];
  /** The model's files, on a site that takes files: its model files, and its supporting files and prepared print. */
  files: { id: string; kind: "plate" | "file"; filename: string; folder: string | null; role: string }[];
  /** Each with the address it's shown at, from the same read as the list. */
  pictures: { id: string; generated: boolean; url: string }[];
  problems: PublishProblem[];
};

/** Why a model can't be published as it is. */
export type PublishProblem =
  /** No sign-in to the site, or one it turned down. */
  | "not-signed-in"
  /** No 3MF to publish as a print profile, on a site that takes those. */
  | "no-profiles"
  /** No model file or print to publish, on a site that takes files. */
  | "no-files"
  /** Its source's licence allows none of what the site takes from another's model, or the site doesn't offer it. */
  | "license-forbids"
  /** It came from this same site. */
  | "already-there";

export type PublishProfileCheck = ThreeMfCheckResult;

/** How far a run got, as the app shows it. */
export type PublishStatus = "queued" | "running" | "reviewing" | "done" | "failed" | "cancelled";

/** Why a run stopped: `code` the app translates, `message` the site's own words where it gave them. */
export type PublishError = { code: string; message?: string | null };

/** What a provider's publisher is handed for a run, and reports back through. */
export type PublishRun = {
  jobId: string;
  userId: string;
  printId: string;
  input: PublishInput;
  /** What it kept between steps on an earlier try: the site's ids, the files it uploaded. */
  state: Record<string, unknown>;
  /** Keeps `state` and the step shown, before the next call that could be cut short. Once the run is cancelled it
   *  keeps them, then throws: a publisher saves before each call to the site, so it stops before the next one. */
  save(update: { state?: Record<string, unknown>; step?: string; status?: "running" | "reviewing" }): Promise<void>;
  /** The model's draft on the site, where the user can finish or remove it: the run's link until it has a page, though a
   *  later step fails. Never among the model's links. */
  drafted(url: string): Promise<void>;
  /** The model's page on the site is there from now on, though the run goes on: it's among the model's links, and
   *  stays the run's link if a later step fails. */
  published(url: string): Promise<void>;
  /** Waits between checks on a review; resolves early, with false, once the run is cancelled. */
  wait(ms: number): Promise<boolean>;
  cancelled(): boolean;
};

/** Where the model is on the site once it's done: its page, or its draft's. */
export type PublishOutcome = { url: string; externalId: string | null; draft: boolean };

export type ProviderPublisher = {
  /** What the site offers to pick from, for the user. */
  options(userId: string): Promise<PublishOptions>;
  /** Whether the user is signed in to the site as publishing needs. */
  signedIn(userId: string): Promise<boolean>;
  /** Sends the model, going on from `run.state` where an earlier try stopped. "pending" while the site is still
   *  reviewing what was sent: the run gives way to others and looks again later. Throws PublishFailure. */
  publish(run: PublishRun): Promise<PublishOutcome | "pending">;
};

/** A run's end the app can name. `retry` for one worth trying again (the site out of reach), which the run is, a few
 *  times, before it fails. `siteMessage` is the site's own words, where it gave them. */
export class PublishFailure extends Error {
  readonly siteMessage: string | null;
  constructor(
    readonly code: string,
    message?: string | null,
    readonly retry = false,
  ) {
    super(message ?? code);
    this.name = "PublishFailure";
    this.siteMessage = message ?? null;
  }
}
