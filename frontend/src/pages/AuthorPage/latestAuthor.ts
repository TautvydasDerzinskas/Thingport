import type { Author } from "../../api/authors";

/** Of the author on screen and a copy that just came (from a read, a save or a claim), the one the server wrote last.
 *  Answers can arrive in any order, so it's the copy's own time that counts, not when it came. A copy as new as the one
 *  on screen replaces it, and one of another author always does. Whether they're claimed comes from the copy that saw
 *  it last, as `linkageNewer` says. */
export function latestAuthor(current: Author | null, incoming: Author, linkageNewer = true): Author {
  if (!current || current.id !== incoming.id) return incoming;
  const latest = incoming.version >= current.version ? incoming : current;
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
    if (author?.id === id && (!newest || author.version > newest.version)) newest = author;
  }
  return newest;
}

/** The author on screen, or the copy a model of theirs in `items` carries if one was written later: a list read after
 *  a save someone else made has it, while the page's own read came before. Only a later copy replaces it, and it keeps
 *  whether they're claimed: a model's copy never says. */
export function withNewerEmbedded(current: Author | null, items: { author?: Author | null }[]): Author | null {
  if (!current) return current;
  let latest = current;
  for (const { author } of items) {
    if (author?.id === current.id && author.version > latest.version) latest = author;
  }
  return latest === current ? current : { ...latest, is_linked: current.is_linked };
}
