// Makerables' bundle: this folder, providers/makerables/ at the repository's root (its manifest and links, which all
// three packages share), the app's frontend/src/providers/makerables/ and Grab's extension/src/providers/makerables/.
// Wired in by providers/registry.ts here, frontend/src/providers/collectionTiles.ts in the app, and the tables in
// extension/src/providers/ in Grab.
//
// Outside them, and why:
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.
// - Its category names, in frontend/src/components/categoryMapping/providerCategories.json with every provider's.

import fs from "node:fs/promises";
import { z } from "zod";
import type { OfferedFile } from "../../import/siteFiles";
import { createLogger } from "../../logger";
import type { NewPlateInput } from "../../services/printCreation";
import { HttpError } from "../../utils/fileUtils";
import { firstAtEachPlace, joinFolders, siteFilePlace } from "../../utils/fileFolder";
import { detailsOf } from "../details";
import { MANIFESTS } from "../index.generated";
import type { ImportKit, ProviderDetails, ProviderLists, ProviderTrending, SourcedImport } from "../types";
import {
  fetchMakerablesMachineFiles,
  fetchMakerablesModelFiles,
  fetchMakerablesPopular,
  fetchMakerablesSaved,
  isMakerablesFileHost,
  isMakerablesProjectId,
  MAKERABLES_SAVED_NAME,
  MakerablesAuthError,
  MakerablesForbiddenError,
  MakerablesRateLimitError,
  type MakerablesFile,
  type MakerablesModelResolution,
  parseMakerablesSavedUrl,
  resolveMakerablesProject,
} from "./api";
import {
  getUserMakerablesAccount,
  MAKERABLES_CONNECT,
  makerablesToken,
  markMakerablesSessionRejected,
} from "./session";

const log = createLogger("makerables");
const SESSION_CODE = MANIFESTS.makerables.errorCodes.session;
const FILE_FAILED = "Makerables didn't hand over one of this project's files. Try the import again in a while.";
const BLOCKED =
  "Makerables blocked the file download (rate limit). This usually clears after a while -- wait, then retry the same import.";

/** Makerables' errors as the HttpErrors an import reports; a rejected sign-in is remembered, so the app can say so. */
async function makerablesFailure(userId: string, err: unknown): Promise<unknown> {
  if (err instanceof MakerablesAuthError) {
    await markMakerablesSessionRejected(userId);
    // 400, not 401: the frontend treats any 401 as an expired Thingport session.
    return new HttpError(400, err.message, SESSION_CODE);
  }
  if (err instanceof MakerablesRateLimitError) return new HttpError(429, err.message);
  if (err instanceof MakerablesForbiddenError) return new HttpError(403, err.message);
  return err;
}

type Project = MakerablesModelResolution & {
  /** Its Model Files tab. */
  modelFiles: MakerablesFile[];
  /** Its NC Files and CAM Files tabs, each file in its tab's folder. */
  machineFiles: (MakerablesFile & { folder: string })[];
};

const isZip = (file: MakerablesFile) => /\.zip$/i.test(file.name);

/** The design on its Model Files tab: its mesh files and scripts, and zips of them. */
const designOf = (files: readonly MakerablesFile[], kit: Pick<ImportKit, "isImportableFile">) =>
  files.filter((file) => kit.isImportableFile(file.name) || isZip(file));

/** What else the project stands on (K3) when no mesh or laser file came of its design, a zip's included: the CAD and
 *  sliced files of its Model Files tab, as they are; of several at one place, the first. */
const standingOf = (
  files: readonly MakerablesFile[],
  design: readonly MakerablesFile[],
  downloaded: readonly NewPlateInput[],
  kit: Pick<ImportKit, "isMeshFile" | "isOwnWithoutMesh">,
) =>
  downloaded.some((input) => kit.isMeshFile(input.filename))
    ? []
    : firstAtEachPlace(
        files.filter((file) => !design.includes(file) && kit.isOwnWithoutMesh(file.name)),
        siteFilePlace,
      );

const offerOf = (file: MakerablesFile & { folder?: string }): OfferedFile => ({
  name: file.name,
  url: file.url,
  size: file.size,
  folder: file.folder ?? null,
});

/** A project is one print of its Model Files -- the CAD and mesh files it was cut from, which its page keeps on a tab
 *  of their own; the rest of that tab, and its NC and CAM files, are kept beside it. They sit on Makerables' CDN open
 *  to anyone, so nothing about an import needs a sign-in. */
export const makerablesImport: SourcedImport<null, Project> = {
  requireAuth: async () => null,
  async resolveModel(projectId) {
    const project = await resolveMakerablesProject(projectId);
    if (!project) return null;
    const [modelFiles, machineFiles] = await Promise.all([
      fetchMakerablesModelFiles(project.projectId),
      // Never what fails an import: without them, the model comes without its machine files.
      fetchMakerablesMachineFiles(project.projectId).catch((err: unknown) => {
        log.warn("couldn't read a project's NC and CAM files", { project: project.projectId, err });
        return [];
      }),
    ]);
    return { ...project, modelFiles, machineFiles };
  },
  // A link may name a project by its id; the slug its page gives as canonical is what it's kept under.
  canonicalId: (resolved) => resolved.slug,
  mapError: makerablesFailure,
  missingMessage: "This Makerables project could not be found, or isn't public.",
  noFilesMessage: "This Makerables project has no model files Thingport can import.",
  async downloadModel(_target, project, _auth, _requested, kit) {
    // Its tab also holds pictures and the odd native CAD file, which are kept beside the model like its other files.
    const design = designOf(project.modelFiles, kit);
    const downloaded: NewPlateInput[] = [];
    // A design file that didn't come: with no mesh among those that did, what the project stands on is unknown.
    let failed = false;
    const fetchEach = async (files: readonly MakerablesFile[]) => {
      for (const file of files) {
        if (!kit.isImportableFile(file.name) && !isZip(file)) {
          // A CAD or sliced file of a design with no mesh, as it is. One that doesn't come fails the import, rather
          // than leave the model in the library without what it stands on, looking whole.
          const got = await kit.downloadFile(file.url, file.name);
          if (got && "rateLimited" in got) throw new HttpError(429, BLOCKED);
          if (!got) throw new HttpError(502, FILE_FAILED);
          // Remembered by where it was on the site, as a restore's offer names it.
          downloaded.push({ ...got.input, importedFrom: siteFilePlace(offerOf(file)) });
          continue;
        }
        const inputs = await kit.downloadSignedFile(file, isMakerablesFileHost, BLOCKED);
        if (!inputs) {
          failed = true;
          continue;
        }
        // A designer's uploads are often zips named for what's in them ("Replacement Jaws"): with more than one file
        // on the tab, each zip's files keep its name as their folder.
        const folder = design.length > 1 && isZip(file) ? file.name.replace(/\.zip$/i, "") : null;
        downloaded.push(...inputs.map((input) => ({ ...input, folder: joinFolders(folder, input.folder) })));
      }
    };
    let own = design;
    try {
      await fetchEach(design);
      // Rather than a sliced file gone and the project kept as its CAD alone, looking whole.
      if (failed && !downloaded.some((input) => kit.isMeshFile(input.filename))) throw new HttpError(502, FILE_FAILED);
      const standing = standingOf(project.modelFiles, design, downloaded, kit);
      await fetchEach(standing);
      own = [...design, ...standing];
    } catch (err) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw err;
    }
    const kept = new Set(own);
    kit.offerFiles([...project.modelFiles.filter((file) => !kept.has(file)), ...project.machineFiles].map(offerOf));
    return downloaded;
  },
  listSiteFiles: (project, kit) =>
    [
      ...project.modelFiles.filter((file) => !kit.isImportableFile(file.name) && !isZip(file)),
      ...project.machineFiles,
    ].map(offerOf),
};

/** The id a project is kept under, for a link that names it by its id instead. A slug is already it, so only the
 *  rarer id form costs a call. */
export async function makerablesKeptId(externalId: string): Promise<string> {
  if (!isMakerablesProjectId(externalId)) return externalId;
  const resolved = await resolveMakerablesProject(externalId).catch(() => null);
  return resolved?.slug ?? externalId;
}

export const makerablesTrending: ProviderTrending = { fetch: (_userId, limit) => fetchMakerablesPopular(limit) };

/** The user's own saved projects, read with their sign-in; Makerables shows nobody else's. */
async function savedOf(userId: string, url: string) {
  const parsed = parseMakerablesSavedUrl(url);
  if (!parsed) throw new HttpError(400, "Not a link to someone's saved Makerables projects");
  const connected = await getUserMakerablesAccount(userId);
  if (!connected) throw new HttpError(400, MAKERABLES_CONNECT, SESSION_CODE);
  if (connected.account.userId.toUpperCase() !== parsed.userId.toUpperCase()) {
    throw new HttpError(400, "Makerables shows saved projects to their owner only: this list is someone else's.");
  }
  const token = await makerablesToken(userId, connected.cookie);
  return fetchMakerablesSaved(connected.account.userId, token);
}

export const makerablesLists: ProviderLists = {
  async read(userId, url) {
    let listing;
    try {
      listing = await savedOf(userId, url);
    } catch (err) {
      throw await makerablesFailure(userId, err);
    }
    if (!listing.entries.length) throw new HttpError(400, `"${MAKERABLES_SAVED_NAME}" is empty`);
    return {
      title: MAKERABLES_SAVED_NAME,
      total: listing.total,
      truncated: listing.truncated,
      entries: listing.entries.map((entry) => ({ externalId: entry.slug, title: entry.title, cover: entry.cover })),
    };
  },
  modelIds: z
    .array(
      z
        .string()
        .regex(/^[a-z0-9][\w.-]{0,150}$/i)
        .transform((id) => id.toLowerCase()),
    )
    .min(1)
    .max(1000),
  async start(userId, url) {
    if (!parseMakerablesSavedUrl(url)) throw new HttpError(400, "Not a link to someone's saved Makerables projects");
    return {
      batch: {
        async ready() {
          if (!(await getUserMakerablesAccount(userId))) throw new HttpError(503, MAKERABLES_CONNECT);
        },
        title: async () => MAKERABLES_SAVED_NAME,
      },
    };
  },
};

/** Its projects are anyone's to read, files and all. */
export const makerablesDetails: ProviderDetails = {
  read: async (_userId, projectId) => detailsOf(await resolveMakerablesProject(projectId)),
  missingMessage: makerablesImport.missingMessage,
  mapError: makerablesFailure,
};
