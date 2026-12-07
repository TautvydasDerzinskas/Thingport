import type { Author, AuthorPatch } from "../../api/authors";
import { authorOrder } from "./latestAuthor";

/** Per author, whether a save left LICENSE.txt to rewrite, and the copy of the author that outcome came with. */
export type LicenseRetries = ReadonlyMap<string, { left: boolean; author: Pick<Author, "created_at" | "version"> }>;

/** After a save or Retry that rewrote the author's LICENSE.txt, or tried to: whether one is left, unless an outcome
 *  that came with a later copy of the author has already said. Answers can come in any order, and a save's success
 *  that comes after a later save's failure doesn't clear it. A Retry writes nothing to the author and comes with the
 *  copy it found, so one after a failed save counts. */
export function withLicenseOutcome(retries: LicenseRetries, author: Author, left: boolean): LicenseRetries {
  const known = retries.get(author.id);
  if (known && authorOrder(author, known.author) < 0) return retries;
  if (known?.left === left && authorOrder(author, known.author) === 0) return retries;
  const next = new Map(retries);
  next.set(author.id, { left, author: { created_at: author.created_at, version: author.version } });
  return next;
}

/** What a save or Retry says of LICENSE.txt. `left`: whether one is left to rewrite, or null when it didn't try, as a
 *  save without the name leaves the files be. `retryLeft`: whether the editor still offers Retry, which after a save
 *  that didn't try is `pending`, what an earlier one said. */
export function licenseOutcome(
  retry: boolean,
  sent: AuthorPatch,
  failed: boolean,
  pending: boolean,
): { left: boolean | null; retryLeft: boolean } {
  const left = retry || sent.name !== undefined ? failed : null;
  return { left, retryLeft: left ?? pending };
}
