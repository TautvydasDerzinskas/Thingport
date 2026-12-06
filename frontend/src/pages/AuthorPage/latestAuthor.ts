import type { Author } from "../../api/authors";

/** Of the author on screen and a copy that just came (from a read, a save or a claim), the one the server wrote last.
 *  Answers can arrive in any order, so it's the copy's own time that counts, not when it came. A copy as new as the one
 *  on screen replaces it, and one of another author always does. Whether they're claimed comes from the copy that saw
 *  it last, as `linkageNewer` says. */
export function latestAuthor(current: Author | null, incoming: Author, linkageNewer = true): Author {
  if (!current || current.id !== incoming.id) return incoming;
  const latest = Date.parse(incoming.updated_at) >= Date.parse(current.updated_at) ? incoming : current;
  // Whether they're claimed isn't in the author's own row (a claim doesn't change its time), so it's ordered apart:
  // `linkageNewer` says whether the copy that came saw it later than the one shown did.
  const isLinked = linkageNewer ? incoming.is_linked : current.is_linked;
  return latest.is_linked === isLinked ? latest : { ...latest, is_linked: isLinked };
}

/** The author on screen, or the copy a model of theirs in `items` carries if one was written later: a list read after
 *  a save someone else made has it, while the page's own read came before. Only a later copy replaces it, and it keeps
 *  whether they're claimed: a model's copy never says. */
export function withNewerEmbedded(current: Author | null, items: { author?: Author | null }[]): Author | null {
  if (!current) return current;
  let latest = current;
  for (const { author } of items) {
    if (author?.id === current.id && Date.parse(author.updated_at) > Date.parse(latest.updated_at)) latest = author;
  }
  return latest === current ? current : { ...latest, is_linked: current.is_linked };
}
