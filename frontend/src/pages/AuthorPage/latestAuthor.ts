import type { Author } from "../../api/authors";

/** Of the author on screen and a copy that just came (from a read, a save or a claim), the one the server wrote last.
 *  Answers can arrive in any order, so it's the copy's own time that counts, not when it came. A copy as new as the one
 *  on screen replaces it, and one of another author always does. */
export function latestAuthor(current: Author | null, incoming: Author): Author {
  if (!current || current.id !== incoming.id) return incoming;
  return Date.parse(incoming.updated_at) >= Date.parse(current.updated_at) ? incoming : current;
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
