// Redpah's bundle: this folder, providers/redpah/ at the repository's root (its manifest and links, which all three
// packages share), the app's frontend/src/providers/redpah/ and Grab's extension/src/providers/redpah/. Wired in by
// providers/registry.ts here, frontend/src/providers/collectionTiles.ts in the app, and the tables in
// extension/src/providers/ in Grab.
//
// Outside them, and why:
// - The app's text for it, under its id in frontend/src/i18n/locales/*.json, where all of the app's text is kept.
// - Its category names, in frontend/src/components/categoryMapping/providerCategories.json with every provider's.
// - Its Redpah License, in services/licenseCatalog.ts with every site's own licence.

import fs from "node:fs/promises";
import { z } from "zod";
import { isJunk, normalizeFileName } from "../../files/names";
import type { NewPlateInput } from "../../services/printCreation";
import { HttpError } from "../../utils/fileUtils";
import { detailsOf } from "../details";
import { MANIFESTS } from "../index.generated";
import type { ProviderDetails, ProviderList, ProviderLists, ProviderTrending, SourcedImport } from "../types";
import {
  fetchRedpahLikes,
  fetchRedpahPopular,
  isRedpahFileHost,
  isRedpahLikesUrl,
  REDPAH_LIKES_NAME,
  RedpahAuthError,
  type RedpahAuth,
  redpahDownloadUrl,
  type RedpahModelResolution,
  redpahPrice,
  resolveRedpahModel,
} from "./api";
import { getUserRedpahAuth, markRedpahSessionRejected, REDPAH_CONNECT } from "./session";

const SESSION_CODE = MANIFESTS.redpah.errorCodes.session;
const BLOCKED = "Redpah's file storage turned the download away. Wait a while, then retry the same import.";
const FILE_FAILED = "Redpah didn't hand over one of this model's files. Try the import again in a while.";

/** Redpah's errors as the HttpErrors an import reports, remembering a sign-in it turned down. */
async function redpahFailure(userId: string, err: unknown, auth?: RedpahAuth | null): Promise<unknown> {
  if (err instanceof RedpahAuthError) {
    await markRedpahSessionRejected(userId, auth ?? undefined);
    // 400, not 401: the frontend treats any 401 as an expired Thingport session.
    return new HttpError(400, err.message, SESSION_CODE);
  }
  return err;
}

function paidRefusal(price: number, signedIn: boolean): HttpError {
  const bought = signedIn
    ? "Buy it on redpah.com first."
    : "If you bought it, connect Redpah in Configuration > Providers or visit it with Thingport Grab; otherwise buy it on redpah.com first.";
  return signedIn
    ? new HttpError(
        403,
        `This is a paid Redpah model (${redpahPrice(price)}) you haven't bought: Thingport imports the ones you own. ${bought}`,
      )
    : new HttpError(
        400,
        `This is a paid Redpah model (${redpahPrice(price)}): Thingport imports the ones you bought. ${bought}`,
        SESSION_CODE,
      );
}

/** Whose import it is, and the sign-in it goes on with: none once Redpah turned the stored one down mid-import. */
type ImportAuth = { userId: string; auth: RedpahAuth | null };

/** A model's details are anyone's to read, and so are a free model's files; a paid one's go to those who bought it,
 *  with their sign-in. Each file is fetched by the link its own download call signs, as the site's Download button
 *  does, a zip unpacked; files neither a plate nor its generating script takes (its PDFs and notes) are left out. A sign-in Redpah turns down is
 *  remembered and the import goes on without it, as only a paid model needs one. */
export const redpahImport: SourcedImport<ImportAuth, RedpahModelResolution> = {
  requireAuth: async (userId) => ({ userId, auth: await getUserRedpahAuth(userId) }),
  async resolveModel(productId, who) {
    try {
      return await resolveRedpahModel(productId, who.auth);
    } catch (err) {
      if (!(err instanceof RedpahAuthError) || !who.auth) throw err;
      await markRedpahSessionRejected(who.userId, who.auth);
      who.auth = null;
      return resolveRedpahModel(productId, null);
    }
  },
  mapError: (userId, err, who) => redpahFailure(userId, err, who?.auth),
  missingMessage: "This Redpah model could not be found. Its seller may have taken it down.",
  noFilesMessage: "This Redpah model has no files Thingport can import.",
  async downloadModel({ userId }, resolved, who, _requested, kit) {
    let { auth } = who;
    if (resolved.price > 0 && !resolved.purchased) throw paidRefusal(resolved.price, Boolean(auth));
    // What a computer left beside the files (`._parts.zip`) isn't downloaded at all. The rest go by their names as
    // Thingport would keep them, as isImportableFile reads them: `parts.zip.` is a zip too.
    const wanted = resolved.files.filter(
      (file) => !isJunk(file.name) && (kit.isImportableFile(file.name) || /\.zip$/i.test(normalizeFileName(file.name))),
    );
    const downloaded: NewPlateInput[] = [];
    try {
      for (const file of wanted) {
        let url: string | "refused";
        try {
          url = await redpahDownloadUrl(resolved.productId, file.id, auth);
        } catch (err) {
          // Turned down since the details were read: a free model's files come without it.
          if (!(err instanceof RedpahAuthError) || !auth) throw err;
          await markRedpahSessionRejected(userId, auth);
          auth = who.auth = null;
          url = await redpahDownloadUrl(resolved.productId, file.id, null);
        }
        // A model that's free, or the user's: a paid one they haven't bought was refused above.
        if (url === "refused") {
          if (!auth) throw new HttpError(400, REDPAH_CONNECT, SESSION_CODE);
          throw new HttpError(403, "Redpah won't hand over this model's files to your account.");
        }
        // Null when it didn't download at all: one missing file fails the import, rather than leave the model in the
        // library without it, looking whole.
        const got = await kit.downloadSignedFile(
          { url, name: normalizeFileName(file.name) },
          isRedpahFileHost,
          BLOCKED,
        );
        if (got === null) throw new HttpError(502, FILE_FAILED);
        downloaded.push(...got);
      }
      return downloaded;
    } catch (err) {
      await Promise.all(downloaded.map((input) => fs.rm(input.tempFilePath!, { force: true }).catch(() => undefined)));
      throw await redpahFailure(userId, err, auth);
    }
  },
};

export const redpahTrending: ProviderTrending = { fetch: (_userId, limit) => fetchRedpahPopular(limit) };

/** The user's likes, the only list of theirs Redpah has. */
async function likesOf(userId: string, url: string): Promise<ProviderList & { title: string }> {
  if (!isRedpahLikesUrl(url)) throw new HttpError(400, "Not a link to your Redpah likes");
  const auth = await getUserRedpahAuth(userId);
  if (!auth) throw new HttpError(400, REDPAH_CONNECT, SESSION_CODE);
  try {
    const likes = await fetchRedpahLikes(auth);
    return {
      title: REDPAH_LIKES_NAME,
      total: likes.total,
      truncated: likes.truncated,
      entries: likes.entries.map((e) => ({ externalId: e.productId, title: e.title, cover: e.cover })),
    };
  } catch (err) {
    throw await redpahFailure(userId, err, auth);
  }
}

export const redpahLists: ProviderLists = {
  async read(userId, url) {
    const list = await likesOf(userId, url);
    if (!list.entries.length) throw new HttpError(400, `"${list.title}" is empty`);
    return list;
  },
  modelIds: z
    .array(
      z
        .string()
        .regex(/^\d{1,12}$/)
        .transform((id) => String(Number(id))),
    )
    .min(1)
    .max(1000),
  async start(userId, url) {
    const { title } = await likesOf(userId, url);
    return { batch: { title: async () => title } };
  },
};

/** Its models' details, which need no sign-in. */
export const redpahDetails: ProviderDetails = {
  read: async (_userId, productId) => detailsOf(await resolveRedpahModel(productId)),
  missingMessage: redpahImport.missingMessage,
};
