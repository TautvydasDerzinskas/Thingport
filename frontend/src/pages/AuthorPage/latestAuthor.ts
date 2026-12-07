import type { Author } from "../../api/authors";

type Written = Pick<Author, "created_at" | "version">;

/** Which of two copies of an author the server wrote later: above 0 when `a` is, 0 for the same write. A row made
 *  later wins whatever its version, as an author deleted with their last model and imported again starts over. An
 *  older backend sends neither, and its copies count as the same write: the one that comes last is shown. */
export function authorOrder(a: Written, b: Written): number {
  const made = Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? "");
  return (Number.isNaN(made) ? 0 : made) || (a.version ?? 0) - (b.version ?? 0);
}

/** Whether two copies are of one row: an author deleted and imported again is made anew under the same id, and their
 *  claim went with the old row. An older backend can't say, and its copies count as one row. */
function sameRow(a: Written, b: Written): boolean {
  const made = Date.parse(a.created_at ?? "") - Date.parse(b.created_at ?? "");
  return Number.isNaN(made) || made === 0;
}

/** Of two times the author's row was made, the later, or whichever is known: a row is only ever made again later. */
export function laterRow(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** The row whose claim the page knows after a copy from the author's own endpoints comes: the copy's, if it's the one
 *  whose claim is taken (`linkageNewer`, as latestAuthor has it). A save's answer can't say a claim came after it, so
 *  the claim shown stays the one before, which for a row a model's copy just brought is no one's yet. */
export function claimSeenRow(row: string | undefined, incoming: Written, linkageNewer: boolean): string | undefined {
  return linkageNewer ? laterRow(row, incoming.created_at) : row;
}

/** Whether the page knows if `shown` is claimed: it's of the row last read from the author's own endpoints, made at
 *  `read`, or none has been yet. A model's copy can bring a row made again, and it never says whether that's claimed. */
export function claimKnown(shown: Written, read: string | undefined): boolean {
  return read === undefined || sameRow(shown, { created_at: read });
}

/** Whether copy `a` replaces `b`: a later write, or a copy from an older backend, which can't say, if it `arrived` just
 *  now and so came later. One kept from before and laid over again can't say it did. */
const replaces = (a: Written, b: Written, arrived: boolean) =>
  (arrived && a.version === undefined) || authorOrder(a, b) > 0;

/** Of the author on screen and a copy that just came (from a read, a save or a claim), the one the server wrote last.
 *  Answers can arrive in any order, so it's the copy's own time that counts, not when it came. A copy as new as the one
 *  on screen replaces it, and one of another author always does. Whether they're claimed comes from the copy that saw
 *  it last, as `linkageNewer` says. */
export function latestAuthor(current: Author | null, incoming: Author, linkageNewer = true): Author {
  if (!current || current.id !== incoming.id) return incoming;
  const latest = authorOrder(incoming, current) >= 0 ? incoming : current;
  // A row made again has its own claim, not the old one's.
  if (!sameRow(incoming, current)) return latest;
  // Whether they're claimed isn't in the author's own row (a claim doesn't change its version), so it's ordered apart:
  // `linkageNewer` says whether the copy that came saw it later than the one shown did.
  const isLinked = linkageNewer ? incoming.is_linked : current.is_linked;
  return latest.is_linked === isLinked ? latest : { ...latest, is_linked: isLinked };
}

/** Of `kept` and the copies of author `id` the models in `items` carry, the one written last: kept for the author's own
 *  read when a model list comes before it, as that read may have been answered before the write the list's copy has.
 *  A `kept` of another author is dropped. */
export function newestEmbedded(kept: Author | null, id: string, items: { author?: Author | null }[]): Author | null {
  let newest = kept?.id === id ? kept : null;
  for (const { author } of items) {
    if (author?.id === id && (!newest || replaces(author, newest, true))) newest = author;
  }
  return newest;
}

/** The author on screen, or the copy a model of theirs in `items` carries if one was written later: a list read after
 *  a save someone else made has it, while the page's own read came before. Only a later copy replaces it, and it keeps
 *  whether they're claimed, as a model's copy never says, unless it's of a row made again, which no claim has come to
 *  yet that the page knows of. `arrived`: the items just came, rather than being a copy kept
 *  from before, so an older backend's copy, which can't say when it was written, is taken. */
export function withNewerEmbedded(
  current: Author | null,
  items: { author?: Author | null }[],
  arrived = true,
): Author | null {
  if (!current) return current;
  let latest = current;
  for (const { author } of items) {
    if (author?.id === current.id && replaces(author, latest, arrived)) latest = author;
  }
  if (latest === current) return current;
  return sameRow(latest, current) ? { ...latest, is_linked: current.is_linked } : { ...latest, is_linked: false };
}
