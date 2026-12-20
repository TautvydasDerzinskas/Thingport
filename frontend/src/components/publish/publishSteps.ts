// What the publish wizard's steps still need, and where it opens: the logic of PublishDialog, kept apart to be tested.
import { Marked, type Token, type Tokens } from "marked";
import type {
  DescriptionLengths,
  PublishCheck,
  PublishForm,
  PublishInput,
  PublishJob,
  PublishPrinter,
  PublishSource,
} from "../../api/publish";
import type { PublishRules } from "../../providers/_lib/types.generated";

export type PublishStep = "details" | "pictures" | "profiles" | "files" | "send";

/** The steps for a site: its print profiles' step where it takes 3MFs as those, its files' where it takes files. */
export const stepsFor = (rules: PublishRules): PublishStep[] => [
  "details",
  "pictures",
  rules.content === "profiles" ? "profiles" : "files",
  "send",
];

// The server's Markdown, read as it reads a description before it goes to a site (services/publish/description.ts).
const markdown = new Marked({ gfm: true, breaks: true });
const PUBLIC_IMAGE = /^https:\/\//i;

// Named references to a space, which HTML reads as one; any other reference stands for something seen.
const SPACE_REFS = new Set([
  "Tab",
  "NewLine",
  "nbsp",
  "NonBreakingSpace",
  "ensp",
  "emsp",
  "emsp13",
  "emsp14",
  "numsp",
  "puncsp",
  "thinsp",
  "ThinSpace",
  "hairsp",
  "VeryThinSpace",
  "MediumSpace",
  "ThickSpace",
]);

// Character references, as Markdown reads them: each ends in `;`, a number of up to 7 digits (6 in hex). HTML reads a
// number of any length, also without its `;`, and the one space of the names it reads without one (nbsp).
const TEXT_REF = /&(?:#(?<dec>\d{1,7})|#[xX](?<hex>[\da-fA-F]{1,6})|(?<name>\w+));/g;
const HTML_REF = /&(?:#(?<dec>\d+);?|#[xX](?<hex>[\da-fA-F]+);?|(?<name>\w+);|(?<bare>nbsp))/g;

// The private character the server holds code blocks by, which it leaves out of raw HTML's words.
const CODE_MARK = 0xe000;

/** Text with its character references to a space read as one, as a browser shows it: blank only if that's blank. A
 *  reference to a character HTML can't have is shown as one (U+FFFD). In raw HTML (`HTML_REF`), the server's code
 *  mark is left out, written or referred to. */
const spacesRead = (text: string, refs = TEXT_REF) =>
  (refs === HTML_REF ? text.replaceAll(String.fromCodePoint(CODE_MARK), "") : text).replace(
    refs,
    (ref: string, ...args: unknown[]) => {
      const { dec, hex, name, bare } = args.at(-1) as Partial<Record<"dec" | "hex" | "name" | "bare", string>>;
      const named = name ?? bare;
      if (named) return SPACE_REFS.has(named) ? " " : ref;
      const code = dec ? Number(dec) : Number.parseInt(hex ?? "", 16);
      if (code === CODE_MARK && refs === HTML_REF) return "";
      const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return valid && !String.fromCodePoint(code).trim() ? " " : ref;
    },
  );

// A tag's attributes, to its end: a `>` inside a quoted value is still the tag's.
const ATTRS = String.raw`(?:[^>"'=]|=\s*"[^"]*(?:"|$)|=\s*'[^']*(?:'|$)|[="'])*`;
// Elements whose content HTML reads as text, tags and all, to their end tag: a textarea's and a title's with their
// references read, the others' as written. A plaintext's runs to the end.
const RAW_TEXT = "textarea|title|xmp|iframe|noembed|noframes|noscript";
// The end tag of the element a group names, attributes and all, as HTML ends a script or a text element at one.
const END = (group: number) => `<\\/\\${group}(?=[\\s/>]|$)${ATTRS}>?`;
// Raw HTML read from the start as HTML is (a comment ends at --> or --!>, or at once with <!--> or <!--->): a comment, a script or a style with all in it, an element whose content is
// text, a plaintext, any other tag, a doctype. Whichever starts first is taken whole, so one inside another's attribute
// is that one's.
const HTML_PARTS = new RegExp(
  String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style)(?=[\s/>]|$)${ATTRS}>?[\s\S]*?(?:${END(1)}|$)|<(${RAW_TEXT})(?=[\s/>]|$)${ATTRS}>?([\s\S]*?)(?:${END(2)}|$)|<plaintext(?=[\s/>]|$)${ATTRS}>?([\s\S]*)|<\/?[A-Za-z]${ATTRS}>?|<[!?][^>]*>?`,
  "gi",
);

/** Raw HTML's text: without its tags, comments, scripts and styles, an element's content that's text kept. Text taken
 *  as written has its `&` written as a reference, so nothing in it reads as a space. */
const htmlText = (html: string) =>
  html.replace(HTML_PARTS, (_part, _hidden?: string, raw?: string, content?: string, plain?: string) => {
    if (raw !== undefined)
      return /^(?:textarea|title)$/i.test(raw) ? (content ?? "") : (content ?? "").replaceAll("&", "&amp;");
    return plain === undefined ? "" : plain.replaceAll("&", "&amp;");
  });

/** Whether raw HTML shows words, which go as text. */
const htmlShowsWords = (html: string) => spacesRead(htmlText(html), HTML_REF).trim() !== "";

/** Whether some of these show on a site: words, or a picture off the open web. Of raw HTML only a block's words go (a
 *  tag in a line of text has its words in the text), and no picture in it, nor a picture this instance keeps, whose alt
 *  text goes with it. */
function showsAnything(tokens: Token[]): boolean {
  return tokens.some((token) => {
    if (token.type === "html") return token.block && htmlShowsWords(token.text);
    if (token.type === "def") return false;
    if (token.type === "image") return PUBLIC_IMAGE.test(token.href);
    if (token.type === "list") return showsAnything(token.items);
    if (token.type === "table") {
      const cells = [...token.header, ...token.rows.flat()];
      return cells.some((cell: Tokens.TableCell) => showsAnything(cell.tokens));
    }
    if ("tokens" in token && token.tokens) return showsAnything(token.tokens);
    if (!("text" in token) || typeof token.text !== "string") return false;
    // Code shows its references as written; text shows what they stand for.
    const literal = token.type === "code" || token.type === "codespan" || ("escaped" in token && token.escaped);
    return (literal ? token.text : spacesRead(token.text)).trim() !== "";
  });
}

/** Whether a description, though written, shows nothing on a site once what doesn't go there is left out: pictures this
 *  instance keeps, and raw HTML's tags. The server refuses it on a site that needs a description. */
export function showsNothing(description: string): boolean {
  return Boolean(description.trim()) && !showsAnything(markdown.lexer(description));
}

/** What a step lacks, by the key its message is under (models:publish.missing.*). */
export type Missing =
  | "title"
  | "titleLong"
  | "tagLong"
  | "tagCount"
  | "description"
  | "descriptionPicturesOnly"
  | "descriptionLinksLong"
  | "descriptionLong"
  | "summary"
  | "summaryLong"
  | "category"
  | "source"
  | "license"
  | "originalUrl"
  | "remixNote"
  | "aiGenerated"
  | "pictures"
  | "profiles"
  | "profileTitle"
  | "printer"
  | "cantPublish"
  | "checking"
  | "files";

/** The longest tag the publish route takes, trimmed as it trims them. */
export const TAG_MAX = 100;

/** Characters a tag may have on the site: its own limit, where it takes fewer than Thingport. */
export const tagMaxOf = (rules: PublishRules) => rules.tagMax ?? TAG_MAX;
/** Characters a description may have on the site: its own limit, else Thingport's. */
export const descriptionMaxOf = (rules: PublishRules) => rules.descriptionMax ?? DESCRIPTION_MAX;
/** The longest description the publish route takes. */
export const DESCRIPTION_MAX = 100_000;
/** The most a description may come to with its links' and pictures' addresses written out, on any site: the server's
 *  CONVERTED_MAX, which it says a description is past (DescriptionLengths.linksTooLong). */
export const LINKS_MAX = 1_000_000;
/** The description's length as the site counts it toward its limit: as it gets it (descriptionAs), once the server has
 *  measured it, else as typed. */
export const descriptionLengthOf = (description: string, rules: PublishRules, measured: DescriptionLengths | null) =>
  rules.descriptionAs && measured ? measured[rules.descriptionAs] : description.length;

/** How many tags go, counted as the publish route counts them: trimmed, each once. */
export const tagCount = (tags: string[]) => new Set(tags.map((tag) => tag.trim())).size;

/** The print profiles a run sends: a draft holds only the first. */
export const sentProfiles = (input: PublishInput) =>
  input.visibility === "draft" ? input.profiles.slice(0, 1) : input.profiles;

/** A check's request: what it found holds only for the printer it was asked about. */
export const checkId = (plateId: string, printer: PublishPrinter | null) => JSON.stringify([plateId, printer]);

/** The catalogue's printers a site's print profiles can be for: its brand's, and of those the ones it names, where it
 *  names some (Snapmaker Space the U1 alone), each with the nozzles it takes profiles for (eufyMake no 0.25 mm). */
export const sitePrinters = <P extends { id: string; brand: string; nozzles: string[] }>(
  printers: P[],
  form: Pick<PublishForm, "printer_brand" | "printer_ids" | "printer_nozzles">,
): P[] =>
  printers
    .filter((p) => p.brand === form.printer_brand && (!form.printer_ids || form.printer_ids.includes(p.id)))
    .flatMap((p) => {
      const taken = form.printer_nozzles;
      if (!taken) return [p];
      const nozzles = p.nozzles.filter((n) => taken.some((t) => Number(t) === Number(n)));
      return nozzles.length ? [{ ...p, nozzles }] : [];
    });

/** The checks by plate, from those kept by request: each profile's for the printer it has now, none (still checking)
 *  until that one's back. */
export const checksByPlate = (
  input: PublishInput,
  byRequest: Record<string, PublishCheck>,
): Record<string, PublishCheck | undefined> =>
  Object.fromEntries(input.profiles.map((p) => [p.plate_id, byRequest[checkId(p.plate_id, p.printer)]]));

/** A 3MF the site can't take at all, whatever the copy changes. */
const UNPUBLISHABLE = new Set(["unreadable", "sliced", "not-a-project"]);

export function blockingIssue(check: PublishCheck | undefined): string | null {
  return check?.issues.find((issue) => UNPUBLISHABLE.has(issue.problem))?.problem ?? null;
}

/** Fixes whose copy loses something the 3MF had: its colours, material settings or height range settings. */
const LOSSY_FIXES = new Set(["one-filament", "nearest-preset", "drop-height-ranges"]);

export const isLossyFix = (fix: string | null): boolean => fix !== null && LOSSY_FIXES.has(fix);

/** Where a print profile stands: still being checked, unable to go (a 3MF the site can't take, or something only the
 *  slicer can fix, which the sites refuse), waiting for a printer, able to go with a fix that loses something, or simply
 *  ready. */
export type ProfileStatus = "checking" | "cannot" | "printer" | "note" | "ready";

/** Null for one with no result once the site's check failed: it isn't being checked any more. */
export function profileStatus(
  check: PublishCheck | undefined,
  printer: PublishPrinter | null,
  checkFailed = false,
): ProfileStatus | null {
  if (!check) return checkFailed ? null : "checking";
  if (blockingIssue(check) || check.issues.some((issue) => !issue.fix)) return "cannot";
  if (check.needs_printer && !printer) return "printer";
  return check.issues.some((issue) => isLossyFix(issue.fix)) ? "note" : "ready";
}

export function isWebLink(text: string | null): boolean {
  try {
    const url = new URL(text ?? "");
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** The licences the model may go under as it's sent: any the site offers, for a model of its own. */
export function licensesFor(form: PublishForm, input: PublishInput): string[] {
  return form.source_licenses ? (form.source_licenses[input.source] ?? []) : form.options.licenses;
}

/** What several sites are sent alike: entered once, each site's own answers beside them. */
export type SharedAnswers = Pick<
  PublishInput,
  "title" | "description" | "tags" | "license" | "source" | "original_url" | "pictures"
>;

/** A site's answers with the shared ones in them: the pictures it takes at most, the first ones, the cover first. */
export function siteInput(input: PublishInput, shared: SharedAnswers, rules: PublishRules): PublishInput {
  return { ...input, ...shared, pictures: shared.pictures.slice(0, rules.maxPictures) };
}

/** The licences every one of the sites offers the model under, as it goes. */
export function sharedLicenses(sites: { form: PublishForm; input: PublishInput }[]): string[] {
  const [first, ...rest] = sites.map(({ form, input }) => licensesFor(form, input));
  return (first ?? []).filter((id) => rest.every((offered) => offered.includes(id)));
}

/** Whose the model can be on every one of the sites: what each takes, and for a model from another site only what its
 *  licence allows there (never as an original). */
export function sharedSources(sites: { form: PublishForm; rules: PublishRules }[]): PublishSource[] {
  const all: PublishSource[] = ["original", "remix", "reupload"];
  return all.filter((source) =>
    sites.every(({ form, rules }) =>
      rules.sources.includes(source) && form.source_licenses
        ? source !== "original" && (form.source_licenses[source]?.length ?? 0) > 0
        : rules.sources.includes(source),
    ),
  );
}

/** What each step still needs before the model can be sent. A profile's check still running counts, so Publish
 *  waits for it. `measured`: the description's lengths as the server counts them (useDescriptionLengths). */
export function missingByStep(
  form: PublishForm,
  input: PublishInput,
  rules: PublishRules,
  checks: Record<string, PublishCheck | undefined>,
  measured: DescriptionLengths | null = null,
): Record<PublishStep, Missing[]> {
  const details: Missing[] = [];
  // Counted as they're sent, trimmed.
  const sentTitle = input.title.trim();
  if (!sentTitle) details.push("title");
  else if (sentTitle.length > rules.titleMax) details.push("titleLong");
  if (input.tags.some((tag) => tag.trim().length > tagMaxOf(rules))) details.push("tagLong");
  if (rules.tagsMax && tagCount(input.tags) > rules.tagsMax) details.push("tagCount");
  if (rules.descriptionRequired && !input.description.trim()) details.push("description");
  else if (rules.descriptionRequired && showsNothing(input.description)) details.push("descriptionPicturesOnly");
  else if (measured?.linksTooLong) details.push("descriptionLinksLong");
  else if (descriptionLengthOf(input.description, rules, measured) > descriptionMaxOf(rules)) {
    details.push("descriptionLong");
  }
  if (rules.summaryMax) {
    const sentSummary = input.summary.trim();
    if (!sentSummary) details.push("summary");
    else if (sentSummary.length > rules.summaryMax) details.push("summaryLong");
  }
  if (!input.category_id) details.push("category");
  if (!rules.sources.includes(input.source)) details.push("source");
  if (!input.license || !licensesFor(form, input).includes(input.license)) details.push("license");
  if (input.source !== "original" && !isWebLink(input.original_url)) details.push("originalUrl");
  if (rules.remixNote && input.source === "remix" && !input.remix_note.trim()) details.push("remixNote");
  if (rules.aiGenerated && input.ai_generated === null) details.push("aiGenerated");

  const pictures: Missing[] =
    input.pictures.length < rules.minPictures || input.pictures.length > rules.maxPictures ? ["pictures"] : [];

  const profiles: Missing[] = [];
  if (rules.content === "profiles") {
    if (!input.profiles.length) profiles.push("profiles");
    // A profile a draft leaves out can't hold it back.
    for (const profile of sentProfiles(input)) {
      const check = checks[profile.plate_id];
      const title = profile.title.trim();
      if (!title || title.length > (rules.profileTitleMax ?? Infinity)) profiles.push("profileTitle");
      if (!check) profiles.push("checking");
      else if (blockingIssue(check)) profiles.push("cantPublish");
      else if (check.needs_printer && !profile.printer) profiles.push("printer");
    }
  }

  // A site that takes files wants one it can print: a model file or the prepared print.
  const roles = new Map(form.files.map((f) => [`${f.kind}:${f.id}`, f.role]));
  const files: Missing[] =
    rules.content === "files" &&
    !input.files.some((f) => f.kind === "plate" || roles.get(`file:${f.id}`) === "PREPARED")
      ? ["files"]
      : [];
  return { details, pictures, profiles: [...new Set(profiles)], files, send: [] };
}

/** Where the wizard opens: the first step that needs something, else Send, ready to go. */
export function openingStep(steps: PublishStep[], missing: Record<PublishStep, Missing[]>): PublishStep {
  return steps.find((step) => missing[step].length) ?? "send";
}

/** A run still going, which the wizard shows instead of its steps. */
export const isOpenJob = (job: PublishJob | null | undefined) =>
  !!job && (job.status === "queued" || job.status === "running" || job.status === "reviewing");

/** The run a start whose answer didn't come made, among the model's runs, or one going there already: one still going,
 *  or one that wasn't there before it (`before`), however far it got. */
export const lostRunOf = (runs: PublishJob[], site: string, before: ReadonlySet<string>) =>
  runs.find((j) => j.provider === site && (isOpenJob(j) || !before.has(j.id))) ?? null;

/** A run's step as the app names it: its key under models:publish.progress, and the numbers it carries. */
export function jobStep(job: Pick<PublishJob, "status" | "step">): { key: string; values?: Record<string, number> } {
  // A run a fresh sign-in woke is queued until it goes on: it still says what it waited for.
  if (job.status === "queued" && job.step === "sign-in") return { key: "signIn" };
  if (job.status !== "running" && job.status !== "reviewing") return { key: job.status };
  const profile = /^profile (\d+) of (\d+)$/.exec(job.step ?? "");
  if (profile) return { key: "profile", values: { n: Number(profile[1]), total: Number(profile[2]) } };
  // Waiting for a fresh sign-in, which Thingport Grab renews and sends (Printables').
  if (job.step === "sign-in") return { key: "signIn" };
  if (job.status === "reviewing" || job.step === "reviewing") return { key: "reviewing" };
  if (job.step === "draft" || job.step === "reading") return { key: job.step };
  return { key: "uploading" };
}
