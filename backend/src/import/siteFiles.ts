import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import {
  IMPORT_BROWSER_USER_AGENT,
  IMPORT_EXTRAS_TOTAL_MS,
  IMPORT_EXTRA_TIMEOUT_MS,
  IMPORT_MAX_BYTES,
} from "../config";
import { createLogger } from "../logger";
import { fromSiteOf, kindOfStored, type Kind } from "../files/kinds";
import { isJunk, keptFileName, normalizeFileName } from "../files/names";
import { assertNoLane } from "../modelFiles/lane";
import { stagingPath } from "../modelFiles/staging";
import { isCloudflareChallenge, looksLikeCloudflareBlock } from "../services/flaresolverr";
import { rawFetch } from "../services/guardedFetch";
import { sha256OfRegularFile } from "../services/fileReuse";
import { extractArchiveEntryToFile } from "../utils/archiveReader";
import type { NewModelFile } from "../services/printCreation";
import { folderLevels, normalizeFolder, siteFilePlace } from "../utils/fileFolder";
import { guessMimeFromPath, HttpError } from "../utils/fileUtils";

// A site's other files: what it lists beside the model's own -- instructions, documents, drawings, pictures not in
// its gallery, archives -- kept as supporting files up to the limit an admin sets (import_supporting_files). A
// provider only offers them (kit.offerFiles); the import plans them on the listing, by the name each will be kept
// under, fetches each as an optional download, and keeps what fits. Nothing here can fail an import: a file that
// doesn't come, or doesn't fit, is left out and listed with why.

const log = createLogger("import");

/** The most site files one model keeps. */
export const SITE_FILES_MAX_COUNT = 100;
/** How much one import downloads for a model's site files, as a multiple of the limit: what was read and then left
 *  out (a copy of a gallery photo, a file cut off at the limit) counts, and so do the gallery photos fetched to compare
 *  with, so files that are all left out can't make an import download without end. */
export const SITE_FILES_DOWNLOAD_FACTOR = 2.5;
/** How many links one signer is asked for at once: a site may count a download for each (Printables). */
const SIGN_BATCH = 5;

/** A signer's refusal a run of restores stops on: a sign-in turned down or a block, which it throws with its site's
 *  code (PROVIDER_DEVELOPMENT.md), or a 401. */
const turnedAway = (err: unknown) => err instanceof HttpError && (err.code !== undefined || err.status === 401);

/**
 * Asks a site for links to files it listed, where it hands them out only on request (Printables' download links, each
 * of which counts a download): a few at a time as the import comes to them, after their listed sizes were checked
 * against the limit. A file missing from the answer didn't come; a throw leaves those asked for out, and a 429 stops
 * the site's files there. A signer changes no state: a refusal of one optional file never marks a sign-in turned down.
 * It's asked once for each batch, so possibly several times for one model, and `signal` aborts once the import's time is
 * up: one asking file by file stops there, its links coming too late to be used.
 */
export type LinkSigner = (
  files: readonly OfferedFile[],
  options: { signal: AbortSignal },
) => Promise<ReadonlyMap<OfferedFile, string>>;

/** A file a site lists beside a model's own. */
export type OfferedFile = {
  /** Its name as the site lists it. */
  name: string;
  /** Where it downloads from, or the signer that hands out its link. */
  url: string | LinkSigner;
  /** The site's id for it, which its signer asks by. */
  id?: string;
  /** Its size as the site lists it, when it does: a file it says is too big is never asked for. */
  size?: number | null;
  /** The folder it's in on the site. */
  folder?: string | null;
  /** What a zip offered whole holds, where its name can't say (one of 3DExport's formats): what's kept is judged by
   *  that kind instead of the zip's. */
  holds?: Kind;
  /** The model's own file, asked for again only by a restore: a CAD file a design with no mesh brought, which its
   *  import kept whatever the limit, and so does the restore. */
  own?: boolean;
};

/** An entry of a zip the import downloaded, beside the model's own files in it: offered by the import's zip path, never
 *  by a provider, and read from the zip rather than fetched. */
export type ZipEntryOffer = Omit<OfferedFile, "url"> & {
  /** Its name as the zip stores it. */
  entry: string;
  /** The name it's kept under where the provider names it apart from the zip (QIDI Maker's, after the model): `name`
   *  stays where it was on the site, which a restore finds it by. */
  keptAs?: string;
};

type Offer = OfferedFile | (ZipEntryOffer & { zip: string });

export type SkipReason =
  /** Not a kind kept from a site: a program, a CG scene, a system file. */
  | "kind"
  /** The limit is Off: the admin's, or the import's switch (Q11). */
  | "off"
  /** It doesn't fit in what's left of the limit, or the model has as many site files as it keeps. */
  | "limit"
  /** A file of the same name and folder came first. */
  | "same-name"
  /** A byte-for-byte copy of one of the model's gallery photos. */
  | "gallery"
  /** It didn't come: refused, blocked, broken off or not in time, or the site turned an earlier one away. */
  | "fetch";

export type SkippedFile = { name: string; reason: SkipReason; size?: number | null };

/** A kept file, ready for createPrint. */
export type KeptSiteFile = NewModelFile & { importedFrom: string; size: number };

type Planned = Offer & { filename: string; folderKept: string | null; picture: boolean; from: string };

/** What's left of the limit as an import keeps files; never below 0, and never more given back than was taken. */
export class SiteFilesBudget {
  private used = 0;
  constructor(readonly limit: number) {}

  get left(): number {
    return Math.max(0, this.limit - this.used);
  }

  fits(bytes: number): boolean {
    return bytes <= this.left;
  }

  take(bytes: number): void {
    if (!this.fits(bytes)) throw new Error("Over the limit on a site's files");
    this.used += bytes;
  }

  giveBack(bytes: number): void {
    this.used = Math.max(0, this.used - bytes);
  }
}

/** Where a file was on the site, as PrintFile.importedFrom keeps it. */
const fromOf = (file: Offer) => siteFilePlace(file);

/** `folder` without the leading levels it shares with `lost`. */
function withoutLost(folder: string | null | undefined, lost: readonly string[]): string | null {
  const levels = folderLevels(normalizeFolder(folder));
  let shared = 0;
  while (shared < lost.length && levels[shared] === lost[shared]) shared++;
  return normalizeFolder(levels.slice(shared));
}

/**
 * For each place a restore asks for (`wanted`, where a file was when it was kept), the one of `places` that is it now:
 * the same place, or else the only one that differs from it by top folders alone, as a zip whose own files share more
 * or fewer of them now loses another number ("CAD/hinge.f3d" for "hinge.f3d"). Keyed by the place now.
 */
export function placesAsked(wanted: ReadonlySet<string>, places: readonly string[]): Map<string, string> {
  const asked = new Map<string, string>();
  for (const place of places) if (wanted.has(place)) asked.set(place, place);
  const filled = new Set(asked.values());
  const rest = [...new Set(places)].filter((place) => !asked.has(place));
  const open = [...wanted].filter((want) => !filled.has(want));
  const near = (place: string, want: string) => place.endsWith(`/${want}`) || want.endsWith(`/${place}`);
  for (const want of open) {
    const found = rest.filter((place) => near(place, want));
    // The only place near it, and near no other place asked for: else whose file it is can't be told.
    if (found.length === 1 && open.filter((other) => near(found[0], other)).length === 1) asked.set(found[0], want);
  }
  return asked;
}

/**
 * Which offered files to fetch, in the order the site lists them, before any is asked for: each by the name and
 * folder it will be kept under, so two of one name, or one named as a plate (`taken`, lower case "folder/name"), are
 * asked for once; a kind kept from no site, and one whose listed size doesn't fit what's left of the limit, never.
 * Sizes are taken from the budget as listed; the fetch takes the real size instead (SiteFilesSession.collect).
 */
export function planSiteFiles(
  offered: readonly Offer[],
  budget: SiteFilesBudget,
  {
    catalogue = false,
    taken = new Set<string>(),
    lost = [],
    off = budget.limit <= 0,
  }: { catalogue?: boolean; taken?: ReadonlySet<string>; lost?: readonly string[]; off?: boolean } = {},
): { fetch: Planned[]; skipped: SkippedFile[] } {
  const fetch: Planned[] = [];
  const skipped: SkippedFile[] = [];
  const names = new Set(taken);
  // A place stands for the first file offered at it, kept or not: a restore, which finds an entry by its place, then
  // asks for the one it was, never another the site lists by the same name.
  const places = new Set<string>();
  for (const file of offered) {
    // A listed file goes where the model's files went, losing the folders they lost as far as it sits in them; a zip's
    // entries are placed so already (importService's otherZipEntries). Where it was on the site stays as it was.
    const folder = "zip" in file ? normalizeFolder(file.folder) : withoutLost(file.folder, lost);
    const filename = keptFileName(normalizeFileName(("zip" in file && file.keptAs) || file.name), folder);
    const kind = file.holds ?? kindOfStored(filename);
    const skip = (reason: SkipReason) => skipped.push({ name: fromOf(file), reason, size: file.size ?? null });
    const key = `${folder ?? ""}/${filename}`.toLowerCase();
    const place = fromOf(file);
    const placeTaken = places.has(place);
    places.add(place);
    if (file.own) {
      if (placeTaken || names.has(key)) skip("same-name");
      else {
        names.add(key);
        fetch.push({ ...file, filename, folderKept: folder, picture: false, from: fromOf(file) });
      }
      continue;
    }
    if (isJunk(filename) || fromSiteOf(kind, { catalogue }) === "skip") {
      skip("kind");
      continue;
    }
    if (off) {
      skip("off");
      continue;
    }
    if (placeTaken || names.has(key)) {
      skip("same-name");
      continue;
    }
    if (file.size != null && !budget.fits(file.size)) {
      skip("limit");
      continue;
    }
    names.add(key);
    if (file.size != null) budget.take(file.size);
    fetch.push({
      ...file,
      filename,
      folderKept: folder,
      picture: !file.holds && kind === "picture",
      from: fromOf(file),
    });
  }
  return { fetch, skipped };
}

type Fetched = { path: string; bytes: number };

const WEB_PAGE = /^\s*(text\/html|application\/xhtml\+xml)\b/i;

/** One optional download: the file, "limit" when it's bigger than `maxBytes`, "blocked" when the site rate-limits or
 *  challenges the request, or null when it didn't come in time or at all, or came as a web page when it isn't one.
 *  Never throws, and nothing it meets -- a refusal, a block, a sign-in turned down -- changes any state. `onRead`
 *  hears every byte read, kept or not. */
export async function fetchOptional(
  url: string,
  filename: string,
  maxBytes: number,
  timeoutMs: number,
  onRead: (bytes: number) => void = () => undefined,
): Promise<Fetched | "limit" | "blocked" | null> {
  assertNoLane("A download");
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let tempPath: string | null = null;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Not in time")), Math.max(0, deadline - Date.now()));
  });
  late.catch(() => undefined);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const request = rawFetch(url, { "User-Agent": IMPORT_BROWSER_USER_AGENT, Accept: "*/*" });
    const res = await Promise.race([request, late]).catch((err: unknown) => {
      // Not in time: an answer that comes later is let go of rather than left open.
      request.then((answer) => answer.body?.cancel().catch(() => undefined)).catch(() => undefined);
      throw err;
    });
    // Cloudflare's own 403 is a web page from its edge; the site's 403 for one file is a refusal of that file only.
    const edgeBlock =
      res.status === 403 &&
      WEB_PAGE.test(res.headers.get("content-type") ?? "") &&
      looksLikeCloudflareBlock(res.headers);
    if (res.status === 429 || isCloudflareChallenge(res.headers) || edgeBlock) {
      await res.body?.cancel().catch(() => undefined);
      return "blocked";
    }
    // A web page in place of a file that isn't one is a sign-in or error page the link was sent on to.
    if (
      !res.ok ||
      (WEB_PAGE.test(res.headers.get("content-type") ?? "") && !WEB_PAGE.test(guessMimeFromPath(filename)))
    ) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const listed = Number(res.headers.get("content-length"));
    if (Number.isFinite(listed) && listed > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return "limit";
    }
    // Taken first, so a staging failure still cancels the body below rather than leaving it open.
    reader = res.body?.getReader();
    tempPath = await stagingPath("import", path.extname(filename));
    const handle = await fs.open(tempPath, "w");
    let bytes = 0;
    try {
      if (reader) {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), late]);
          if (done) break;
          bytes += value.length;
          onRead(value.length);
          if (bytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            await handle.close();
            await fs.rm(tempPath, { force: true }).catch(() => undefined);
            return "limit";
          }
          await writeWhole(handle, value);
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
    return { path: tempPath, bytes };
  } catch {
    await reader?.cancel().catch(() => undefined);
    if (tempPath) await fs.rm(tempPath, { force: true }).catch(() => undefined);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One entry of a zip the import holds: the file, "limit" when the zip lists it bigger than `maxBytes` (or it unpacks
 *  to more), or null when it can't be read. Never throws. */
async function fromZip(
  zip: string,
  entry: string,
  filename: string,
  listed: number | null | undefined,
  maxBytes: number,
): Promise<Fetched | "limit" | null> {
  let tempPath: string | null = null;
  try {
    tempPath = await stagingPath("import", path.extname(filename));
    const bytes = await extractArchiveEntryToFile(zip, entry, tempPath, maxBytes);
    if (bytes !== null) return { path: tempPath, bytes };
    // Unwritten: over the size, or not a file that can be read out (one stored past the zip's folder, say).
    return listed == null || listed > maxBytes ? "limit" : null;
  } catch {
    if (tempPath) await fs.rm(tempPath, { force: true }).catch(() => undefined);
    return null;
  }
}

/** A write can take less than it's given without failing; what's left is written until none is. */
export async function writeWhole(handle: Pick<FileHandle, "write">, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
    if (bytesWritten <= 0) throw new Error("Nothing more could be written");
    offset += bytesWritten;
  }
}

/**
 * One import's site files: the limit it started with, what its provider offered, and once its model files are in,
 * the ones kept and the ones left out. A provider never counts bytes; it only offers (Review risk: one budget).
 */
export class SiteFilesSession {
  private readonly offered: Offer[] = [];
  /** The zips whose entries are offered, kept until the session is disposed. */
  private readonly held: string[] = [];

  /** Taken from the limit before `collect` (reserve). */
  private reserved = 0;
  /** How many files were reserved, which count against SITE_FILES_MAX_COUNT as the site's files kept. */
  private reservedCount = 0;

  /** `only`: where on the site the files to keep were (PrintFile.importedFrom), for a restore of a model's missing ones;
   *  any other file offered is passed over without a word. `own`: which of those are the model's own (OfferedFile.own),
   *  whichever way the site offers them. `keeping`: what the model keeps of its site's files already, for one that's
   *  there (a profile added to it), taken from the limit and the count it keeps. */
  constructor(
    readonly limitBytes: number,
    private readonly options: {
      catalogue?: boolean;
      only?: ReadonlySet<string>;
      own?: ReadonlySet<string>;
      keeping?: { bytes: number; count: number };
    } = {},
  ) {}

  /** Takes `bytes` from the limit for a site file kept some other way (a restore's CAD file that came out of the zip
   *  as a model file); false, taking nothing, when they don't fit. */
  reserve(bytes: number): boolean {
    if (this.reservedCount >= SITE_FILES_MAX_COUNT) return false;
    if (this.reserved + bytes > Math.min(this.limitBytes, IMPORT_MAX_BYTES)) return false;
    this.reserved += bytes;
    this.reservedCount++;
    return true;
  }

  /** For a restore (`only`), whether every place it asks for is on offer already, each at that very place, so no more
   *  need be downloaded. One near it only (placesAsked) may be another's, which a later download could hold exactly. */
  get offersAll(): boolean {
    const { only } = this.options;
    if (!only) return false;
    const places = new Set(this.offered.map(fromOf));
    return [...only].every((want) => places.has(want));
  }

  /** What the provider lists beside the model's files; the import decides what of it to keep. */
  offer = (files: readonly OfferedFile[]): void => {
    this.offered.push(...files);
  };

  /** A downloaded zip's other entries. The session takes the zip, and removes it when it's disposed. */
  offerZip = (zip: string, entries: readonly ZipEntryOffer[]): void => {
    this.held.push(zip);
    this.offered.push(...entries.map((entry) => ({ ...entry, zip })));
  };

  /** Removes the zips it holds; called once the import is done with them, whether or not it got that far. */
  async dispose(): Promise<void> {
    const held = this.held.splice(0);
    await Promise.all(held.map((zip) => fs.rm(zip, { force: true }).catch(() => undefined)));
  }

  /**
   * Fetches what fits, in the order offered, up to SITE_FILES_MAX_COUNT files and SITE_FILES_DOWNLOAD_FACTOR times the
   * limit downloaded. `taken`: the model files' names ("folder/name", any case), which a site
   * file of the same name doesn't take. `lost`: the folders every one of the model's files was in, which they lost
   * (withoutSharedTop), as levels. `gallery`: the model's gallery photos, which a site picture copying one
   * byte for byte doesn't repeat (D4-I); they're only fetched when a site picture is kept, to compare.
   */
  async collect({
    taken = [],
    gallery = [],
    lost = [],
  }: {
    taken?: readonly { filename: string; folder?: string | null }[];
    gallery?: readonly { url: string; filename: string }[];
    lost?: readonly string[];
  } = {}): Promise<{ files: KeptSiteFile[]; skipped: SkippedFile[]; blocked: boolean; refused?: unknown }> {
    const keeping = this.options.keeping ?? { bytes: 0, count: 0 };
    const budget = new SiteFilesBudget(
      Math.max(0, Math.min(this.limitBytes, IMPORT_MAX_BYTES) - this.reserved - keeping.bytes),
    );
    let downloadLeft = budget.limit * SITE_FILES_DOWNLOAD_FACTOR;
    const takenNames = new Set(
      taken.map((file) => `${normalizeFolder(file.folder) ?? ""}/${normalizeFileName(file.filename)}`.toLowerCase()),
    );
    const { only, catalogue, own: ownNames } = this.options;
    // A restore's, each at the place its file was kept, which is how it's matched to its entry.
    const asked = only && placesAsked(only, this.offered.map(fromOf));
    const placed = asked
      ? this.offered.flatMap((file) => {
          const at = asked.get(fromOf(file));
          if (at === undefined) return [];
          const slash = at.lastIndexOf("/");
          return [at === fromOf(file) ? file : { ...file, folder: slash < 0 ? null : at.slice(0, slash) }];
        })
      : this.offered;
    const offered = placed.map((file) => (ownNames?.has(fromOf(file)) ? { ...file, own: true } : file));
    // Off is the admin's, not a limit used up by a file kept some other way (reserve).
    const off = this.limitBytes <= 0;
    const { fetch, skipped } = planSiteFiles(offered, budget, { catalogue, taken: takenNames, lost, off });
    const files: KeptSiteFile[] = [];
    // The site's files kept, those kept some other way and those the model has among them: its own aren't counted.
    let counted = this.reservedCount + keeping.count;
    const deadline = Date.now() + IMPORT_EXTRAS_TOTAL_MS;
    let galleryHashes: Promise<{ hashes: Set<string>; blocked: boolean }> | null = null;
    // Once the site turns a request away for coming too often, or challenges it, nothing more is asked of it.
    let blocked = false;
    // What the site's signer threw otherwise, as a sign-in it turned down: an import goes on without those files, and a
    // restore of many models stops on it.
    let refused: unknown;
    const timeLeft = () => Math.min(IMPORT_EXTRA_TIMEOUT_MS, deadline - Date.now());
    const downloads = { left: () => downloadLeft, read: (bytes: number) => (downloadLeft -= bytes) };
    // Links a site hands out on request, asked of its signer as the files come up, a few at a time from the one in
    // hand: so a limit used up, a site turning one away or the time running out asks for none past it.
    const signed = new Map<OfferedFile, string>();
    const signing = new Set<Planned>();
    const linkOf = async (file: OfferedFile & Planned): Promise<string | null> => {
      const sign = file.url;
      if (typeof sign === "string") return sign;
      if (!signing.has(file)) {
        const batch = fetch
          .slice(fetch.indexOf(file))
          .filter((one): one is OfferedFile & Planned => !("zip" in one) && one.url === sign && !signing.has(one))
          .slice(0, SIGN_BATCH);
        for (const one of batch) signing.add(one);
        // Held to what's left of the import's time: links that come later are let go of, and their files left out. The
        // signer is told when it runs out, so one asking file by file asks no more.
        const late = new AbortController();
        let timer: NodeJS.Timeout | undefined;
        const lateness = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              late.abort();
              reject(new Error("Not in time"));
            },
            Math.max(0, deadline - Date.now()),
          );
        });
        lateness.catch(() => undefined);
        const asking = sign(batch, { signal: late.signal });
        asking.catch(() => undefined);
        try {
          for (const [one, link] of await Promise.race([asking, lateness])) signed.set(one, link);
        } catch (err) {
          if (err instanceof HttpError && err.status === 429) blocked = true;
          // A sign-in turned down or a block outranks an ordinary error, and no later one takes its place.
          else if (refused === undefined || (!turnedAway(refused) && turnedAway(err))) refused = err;
          log.warn("a site gave no links to its other files", { files: batch.length, err });
        } finally {
          clearTimeout(timer);
        }
      }
      return signed.get(file) ?? null;
    };
    for (const file of fetch) {
      const skip = (reason: SkipReason, size: number | null = file.size ?? null) =>
        skipped.push({ name: file.from, reason, size });
      // The model's own file is held to an import's size, never to the limit.
      const own = file.own === true;
      // The size it was planned at is what's held for it until it comes; then the size it came at is.
      const planned = own ? 0 : (file.size ?? 0);
      budget.giveBack(planned);
      // One read from a zip already here costs no download, and has no site to turn it away or wait for.
      const inZip = "zip" in file;
      if (!own && (counted >= SITE_FILES_MAX_COUNT || (!inZip && downloadLeft <= 0) || budget.left <= 0)) {
        skip("limit");
        continue;
      }
      if (!inZip && (blocked || timeLeft() <= 0)) {
        skip("fetch");
        continue;
      }
      const url = inZip ? null : await linkOf(file);
      if (!inZip && !url) {
        skip("fetch");
        continue;
      }
      const room = own ? IMPORT_MAX_BYTES : budget.left;
      const got = inZip
        ? await fromZip(file.zip, file.entry, file.filename, file.size, room)
        : await fetchOptional(
            url!,
            file.filename,
            own ? room : Math.min(room, downloadLeft),
            timeLeft(),
            own ? undefined : downloads.read,
          );
      if (got === "blocked") blocked = true;
      if (got === "limit") {
        skip("limit");
        continue;
      }
      if (!got || got === "blocked") {
        skip("fetch");
        continue;
      }
      if (file.picture) {
        galleryHashes ??= hashesOf(gallery, timeLeft, downloads);
        const sha = await sha256OfRegularFile(got.path).catch(() => null);
        const gallerySeen = await galleryHashes;
        // Turned away while fetching the gallery: this file is in hand, the ones after it aren't asked for.
        if (gallerySeen.blocked) blocked = true;
        if (sha && gallerySeen.hashes.has(sha)) {
          await fs.rm(got.path, { force: true }).catch(() => undefined);
          skip("gallery", got.bytes);
          continue;
        }
      }
      if (!own) {
        budget.take(got.bytes);
        counted++;
      }
      files.push({
        tempFilePath: got.path,
        filename: file.filename,
        folder: file.folderKept,
        mime: guessMimeFromPath(file.filename),
        // A site's sliced file is kept beside the model's files, never as its prepared print (D8).
        role: "SUPPORTING",
        importedFrom: file.from,
        size: got.bytes,
      });
    }
    if (skipped.length) log.info("left out some of a site's files", { skipped: skipped.length, kept: files.length });
    return { files, skipped, blocked, refused };
  }
}

/** The gallery photos' hashes, each fetched as an optional download counted with the site's files: one that doesn't
 *  come, or doesn't fit what's left to download, is compared with nothing. */
async function hashesOf(
  gallery: readonly { url: string; filename: string }[],
  timeLeft: () => number,
  downloads: { left: () => number; read: (bytes: number) => void },
): Promise<{ hashes: Set<string>; blocked: boolean }> {
  const hashes = new Set<string>();
  for (const photo of gallery) {
    if (timeLeft() <= 0 || downloads.left() <= 0) break;
    const got = await fetchOptional(
      photo.url,
      photo.filename,
      Math.min(IMPORT_MAX_BYTES, downloads.left()),
      timeLeft(),
      downloads.read,
    );
    if (got === "blocked") return { hashes, blocked: true };
    if (!got || got === "limit") continue;
    try {
      hashes.add(await sha256OfRegularFile(got.path));
    } catch {
      // Unreadable: compared with nothing.
    } finally {
      await fs.rm(got.path, { force: true }).catch(() => undefined);
    }
  }
  return { hashes, blocked: false };
}

/** Removes kept files' temp copies that weren't saved. */
export async function disposeSiteFiles(files: readonly KeptSiteFile[]): Promise<void> {
  for (const file of files) await fs.rm(file.tempFilePath, { force: true }).catch(() => undefined);
}
