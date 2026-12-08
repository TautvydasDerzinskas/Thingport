import fs from "node:fs/promises";
import path from "node:path";
import { STORAGE } from "../../../config";
import { prisma } from "../../../db";
import { createLogger } from "../../../logger";
import { parseModelUrl } from "../../../providers/index.generated";
import { mimeFromContentType } from "../../../utils/fileUtils";
import { LEGACY, kindOfStored, standAloneOf } from "../../../files/kinds";
import { normalizeFileName } from "../../../files/names";
import { normalizeTags } from "../../../utils/tagNormalization";
import { addPrintsToCollection, normalizeCollectionName } from "../../collectionService";
import { licenseById, licenseIdFromText, type ProviderLicense } from "../../licenseCatalog";
import { licenseData } from "../../licenseService";
import { isPreparedPrintFilename } from "../../preparedPrint";
import { createPrint, discardPrintOrThrow, type NewPlateInput } from "../../printCreation";
import { addUploadedPreviewImages } from "../../uploadService";
import { MigrateError } from "../errors";
import { MIGRATE_FOLDER, PLAIN_ID } from "../merge";
import {
  filePathOf,
  idOf,
  type ManyfoldClient,
  type ManyfoldCollection,
  type ManyfoldCreator,
  type ManyfoldFile,
  type ManyfoldModel,
} from "./api";

// Bringing Manyfold's models into Thingport's own: a model with at least one 3D file becomes a model here, with its
// 3D files as its plates in the folders they were in, its pictures as its gallery and its other files beside them. Its
// tags, licence, creator (by name), caption and notes come along; a link to a site Thingport imports from becomes its
// source. Collections, which nest there, become each person's own, named after the ones above them: "Minis / Dragons".
// Manyfold's sensitive flag, its comments, permissions and which files are presupported have nowhere to go.

const log = createLogger("migrate");

const IMAGE_EXTS = LEGACY.libraryImage;
const MAX_FAILURES = 50;
const STOPS = new Set(["manyfold_lost", "manyfold_unreachable", "manyfold_key", "manyfold_slow_down"]);

export type ManyfoldOptions = {
  /** Manyfold usernames, and the person here each one's models go to. Everyone else's go to the admin. */
  owners: { username: string; userId: string }[];
  collections: boolean;
};

export type ManyfoldReport = {
  models: {
    brought: number;
    /** An earlier run of this or another migration from the same Manyfold brought it. */
    earlier: number;
    /** It has no 3D file Thingport takes. */
    noFiles: number;
    /** In its owner's library already, imported from the page it links to. */
    alreadyHere: number;
    failed: number;
  };
  files: { copied: number; missing: number };
  collections: { brought: number; merged: number };
  failures: { kind: string; name: string; error: string }[];
};

export type ManyfoldProgress = { phase: "owners" | "models" | "collections"; done: number; total: number };

/** A licence by its SPDX id, as Manyfold names it; one Thingport doesn't know is kept as it's named. */
export function manyfoldLicense(spdx: string | undefined): ProviderLicense | null {
  const raw = spdx?.trim();
  if (!raw) return null;
  // Someone's own licence, never one it's named after ("LicenseRef-My-Modified-MIT" isn't MIT).
  if (raw.startsWith("LicenseRef-")) return { id: null, raw, label: raw.slice("LicenseRef-".length) };
  const id =
    licenseById(raw)?.id ??
    licenseById(raw.replace(/-(only|or-later)$/, ""))?.id ??
    licenseIdFromText(raw.replace(/-/g, " ")) ??
    null;
  return id ? { id, raw } : { id: null, raw, label: raw.replace(/^LicenseRef-/, "") };
}

/** Tags as Thingport keeps them, without the "!new" Manyfold puts on everything it finds. */
export function manyfoldTags(keywords: string[] | undefined): string[] {
  return normalizeTags((keywords ?? []).filter((tag) => tag && !tag.startsWith("!")));
}

/** The files' contents one after another, each read only once the one before is done with. */
async function* readEach(files: string[]): AsyncGenerator<Buffer> {
  for (const file of files) yield await fs.readFile(file);
}

/** The model's notes: its caption, its description and the links that aren't its source. */
export function manyfoldNotes(model: ManyfoldModel, sourceLink: string | null): string | null {
  const parts: string[] = [];
  if (model.caption?.trim()) parts.push(`*${model.caption.trim()}*`);
  if (model.description?.trim()) parts.push(model.description.trim());
  const links = (model.links ?? []).filter((link) => link.url && link.url !== sourceLink);
  if (links.length) parts.push(links.map((link) => `- [${link.text?.trim() || link.url}](${link.url})`).join("\n"));
  return parts.length ? parts.join("\n\n") : null;
}

export class ManyfoldImport {
  readonly report: ManyfoldReport = {
    models: { brought: 0, earlier: 0, noFiles: 0, alreadyHere: 0, failed: 0 },
    files: { copied: 0, missing: 0 },
    collections: { brought: 0, merged: 0 },
    failures: [],
  };
  private owner = new Map<string, string>();
  private collectionNames = new Map<string, string>();
  private creators = new Map<string, string | null>();
  /** Each person's collections here by name, made or found. */
  private collectionsHere = new Map<string, string>();
  /** The model here that's being made, until its files and pictures are all in. */
  half: string | null = null;

  constructor(
    private readonly client: ManyfoldClient,
    private readonly runId: string,
    private readonly options: ManyfoldOptions,
    private readonly adminId: string,
    /** Manyfold model ids brought before; each one brought now is added. */
    readonly done: Set<string>,
    private readonly onProgress: (progress: ManyfoldProgress) => void,
    /** Keeps `done` and `half` as each model is made and as it's whole, so a run the server stopped doesn't bring a
     *  model twice, or leave one half-made. */
    private readonly keep: () => Promise<void> = async () => undefined,
  ) {}

  private fail(kind: string, name: string, err: unknown) {
    log.warn("couldn't bring a Manyfold model over", { kind, name, error: err });
    if (this.report.failures.length < MAX_FAILURES) {
      this.report.failures.push({ kind, name, error: err instanceof Error ? err.message : String(err) });
    }
  }

  async run(): Promise<ManyfoldReport> {
    this.onProgress({ phase: "owners", done: 0, total: this.options.owners.length });
    for (const [index, { username, userId }] of this.options.owners.entries()) {
      const { refs } = await this.client.modelRefs(username);
      for (const ref of refs) if (!this.owner.has(idOf(ref))) this.owner.set(idOf(ref), userId);
      this.onProgress({ phase: "owners", done: index + 1, total: this.options.owners.length });
    }
    if (this.options.collections) await this.readCollections();
    const { refs } = await this.client.modelRefs();
    for (const [index, ref] of refs.entries()) {
      const id = idOf(ref);
      if (this.done.has(id)) this.report.models.earlier += 1;
      else {
        try {
          await this.bring(ref["@id"], id);
        } catch (err) {
          // Manyfold gone, or the key revoked: every model after would fail the same way. A model half-made that
          // couldn't be removed stops it too, so it isn't left behind once `half` names the next.
          if (this.half || (err instanceof MigrateError && STOPS.has(err.code))) throw err;
          this.report.models.failed += 1;
          this.fail("model", ref.name ?? id, err);
        }
      }
      this.onProgress({ phase: "models", done: index + 1, total: refs.length });
    }
    await fs
      .rm(path.join(STORAGE, MIGRATE_FOLDER, this.runId), { recursive: true, force: true })
      .catch(() => undefined);
    return this.report;
  }

  /** Every collection's name, with the names of the ones it's in before it. */
  private async readCollections() {
    const refs = await this.client.collections();
    this.onProgress({ phase: "collections", done: 0, total: refs.length });
    const byId = new Map<string, ManyfoldCollection>();
    for (const [index, ref] of refs.entries()) {
      byId.set(idOf(ref), await this.client.json<ManyfoldCollection>(ref["@id"]));
      this.onProgress({ phase: "collections", done: index + 1, total: refs.length });
    }
    for (const [id, collection] of byId) {
      const names: string[] = [];
      let at: ManyfoldCollection | undefined = collection;
      for (let depth = 0; at && depth < 16; depth++) {
        names.unshift(at.name?.trim() || idOf(at));
        at = at.isPartOf ? byId.get(idOf(at.isPartOf)) : undefined;
      }
      this.collectionNames.set(id, names.join(" / ").slice(0, 200));
    }
  }

  private async creatorName(ref: ManyfoldModel["creator"]): Promise<string | null> {
    if (!ref?.["@id"]) return null;
    const id = idOf(ref);
    if (!this.creators.has(id)) {
      // Only one that's gone is left out: Manyfold or the key failing stops the run before the model is made.
      const creator = await this.client.json<ManyfoldCreator>(ref["@id"]).catch((err: unknown) => {
        if (err instanceof MigrateError && err.code === "manyfold_error" && err.values.status === 404) return null;
        throw err;
      });
      this.creators.set(id, creator?.name?.trim() || null);
    }
    return this.creators.get(id) ?? null;
  }

  /** One model, with its files, into its owner's library. */
  private async bring(link: string, id: string) {
    // It names the model's folder while its files come, so ".." would be the folder above.
    if (!PLAIN_ID.test(id)) throw new Error("This model's id isn't one Manyfold makes");
    const model = await this.client.json<ManyfoldModel>(link);
    const userId = this.owner.get(id) ?? this.adminId;
    const sourceLink = (model.links ?? []).find((item) => item.url && parseModelUrl(item.url))?.url ?? null;
    const source = sourceLink ? parseModelUrl(sourceLink) : null;
    if (source) {
      const here = await prisma.print.findFirst({
        where: { userId, sourceProvider: source.provider, sourceExternalId: source.externalId },
        select: { id: true },
      });
      if (here) {
        // Still put in its collections: a collection whose models are all here already would be left out otherwise.
        if (this.options.collections) await this.addToCollections(userId, here.id, model);
        this.done.add(id);
        this.report.models.alreadyHere += 1;
        return;
      }
    }
    const creator = await this.creatorName(model.creator);
    const temp = path.join(STORAGE, MIGRATE_FOLDER, this.runId, id);
    try {
      const plates: NewPlateInput[] = [];
      const images: { file: string; preview: boolean }[] = [];
      const others: { file: string; name: string; mime: string; folder: string | null }[] = [];
      for (const [index, part] of (model.hasPart ?? []).entries()) {
        const file = await this.client.json<ManyfoldFile>(part["@id"]);
        const relative = filePathOf(file.contentUrl);
        if (!relative || !file.contentUrl) {
          this.report.files.missing += 1;
          continue;
        }
        const name = normalizeFileName(path.posix.basename(relative));
        const folder = path.posix.dirname(relative) === "." ? null : path.posix.dirname(relative);
        const local = path.join(temp, `${index}-${name}`);
        if (!(await this.client.download(file.contentUrl, local))) {
          this.report.files.missing += 1;
          continue;
        }
        this.report.files.copied += 1;
        const ext = path.extname(name).toLowerCase();
        const mime = mimeFromContentType(file.encodingFormat, name);
        if (LEGACY.renderable.has(ext) || kindOfStored(name) === "laser") {
          plates.push({ filename: name, mime, tempFilePath: local, folder });
        } else if (IMAGE_EXTS.has(ext)) images.push({ file: local, preview: idOf(part) === idOf(model.preview_file) });
        else others.push({ file: local, name, mime, folder });
      }
      // With no model or laser file, its sliced files are its plates; with none of those either, it stands on a script
      // or CAD file kept beside them (Q15). One of only documents and pictures has nothing to stand on.
      if (!plates.length) {
        const sliced = others.filter((other) => kindOfStored(other.name) === "sliced");
        for (const other of sliced) {
          plates.push({ filename: other.name, mime: other.mime, tempFilePath: other.file, folder: other.folder });
        }
        others.splice(0, others.length, ...others.filter((other) => !sliced.includes(other)));
      }
      if (!plates.length && !others.some((other) => standAloneOf(kindOfStored(other.name)) === "p0")) {
        this.report.models.noFiles += 1;
        return;
      }
      const license = manyfoldLicense(model["spdx:license"]?.licenseId);
      // Its other files in the same create. A model has one prepared print: any more are kept beside it.
      let prepared = false;
      const files = others.map((other) => {
        const role: "PREPARED" | "SUPPORTING" =
          !prepared && isPreparedPrintFilename(other.name) ? "PREPARED" : "SUPPORTING";
        prepared ||= role === "PREPARED";
        return { tempFilePath: other.file, filename: other.name, mime: other.mime, role, folder: other.folder };
      });
      const { print } = await createPrint(
        userId,
        {
          notes: manyfoldNotes(model, sourceLink),
          tags: manyfoldTags(model.keywords),
          creator,
          sourceProvider: source ? source.provider : null,
          sourceExternalId: source ? source.externalId : null,
          licenseColumns: license ? licenseData(license, "user", null) : undefined,
        },
        model.name?.trim() || id,
        plates,
        { describe: false, classify: false, files },
      );
      // Kept before its pictures come, so a run the server stops here discards it when started again instead of keeping
      // it half-made, or making it twice.
      this.half = print.id;
      try {
        await this.keep();
        // Its preview first, as it was there.
        const ordered = images.toSorted((a, b) => Number(b.preview) - Number(a.preview));
        if (ordered.length) await addUploadedPreviewImages(print.id, readEach(ordered.map((image) => image.file)));
        // Here too, so a model left out of its collection isn't kept to be brought again by the next run.
        if (this.options.collections) await this.addToCollections(userId, print.id, model);
      } catch (err) {
        // `half` is cleared only once the model is gone: one that couldn't be removed stops the run (see run) and
        // stays `half`, for the next start to remove.
        await discardPrintOrThrow(print.id);
        this.half = null;
        throw err;
      }
      this.done.add(id);
      this.half = null;
      this.report.models.brought += 1;
      await this.keep();
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async addToCollections(userId: string, printId: string, model: ManyfoldModel) {
    for (const ref of model.isPartOf ?? []) {
      const name = this.collectionNames.get(idOf(ref));
      if (!name) continue;
      const key = `${userId}\u0000${name}`;
      let collectionId = this.collectionsHere.get(key);
      if (!collectionId) {
        const nameNormalized = normalizeCollectionName(name);
        const here = await prisma.collection.findFirst({ where: { userId, nameNormalized }, select: { id: true } });
        if (here) {
          collectionId = here.id;
          this.report.collections.merged += 1;
        } else {
          collectionId = (await prisma.collection.create({ data: { userId, name, nameNormalized } })).id;
          this.report.collections.brought += 1;
        }
        this.collectionsHere.set(key, collectionId);
      }
      await addPrintsToCollection(collectionId, [printId]);
    }
  }
}
