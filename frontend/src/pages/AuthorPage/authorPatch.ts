import type { Author, AuthorPatch } from "../../api/authors";
import { editedLinks, isWebAddress } from "../../utils/webAddress";
import { isProfileLink } from "../../utils/authorLinks";

export type AuthorFields = { name: string; bio: string; links: string[] };

/** The editor's starting values. The bio is the one the page shows: the site's translation where there's no bio of its
 *  own, so it can be cleared or reworded like any other. Their page on the site isn't one of the links: it's shown,
 *  and kept, apart from them, so it takes no slot and removing it would change nothing. */
export function authorFields(
  author: Pick<Author, "name" | "bio" | "bio_translated" | "links"> & { profile_url?: string | null },
): AuthorFields {
  const links = (author.links ?? []).filter((link) => !isProfileLink(link, author.profile_url ?? null));
  return { name: author.name ?? "", bio: author.bio || author.bio_translated || "", links };
}

/** What Save sends: the fields that changed, an emptied one as null. Links have to be valid only when they changed: an
 *  author's stored ones can be addresses this form wouldn't take (an import's), and a name-only edit leaves them be. */
export function authorPatch(initial: AuthorFields, draft: AuthorFields): { patch: AuthorPatch; savable: boolean } {
  const patch: AuthorPatch = {};
  const name = draft.name.trim();
  if (name !== initial.name.trim()) patch.name = name || null;
  const bio = draft.bio.trim();
  if (bio !== initial.bio.trim()) patch.bio = bio || null;
  // Both sides as the form keeps them, so a stored "example.com/shop" isn't taken for a change on a name-only edit.
  const { links, changed: linksChanged } = editedLinks(draft.links, initial.links);
  if (linksChanged) patch.links = links;
  const savable = Object.keys(patch).length > 0 && (!linksChanged || links.every(isWebAddress));
  return { patch, savable };
}

/** The form's fields once `sent` is saved, counted from to tell what's still unsaved: what was sent, with the links as
 *  `draft` (the fields it was made from) showed them. Links are compared as typed, so saved read with withScheme a
 *  field left as "example.com/shop" would count as changed. Fields not sent stay as they were. */
export function savedFields(initial: AuthorFields, sent: AuthorPatch, draft: AuthorFields): AuthorFields {
  return {
    name: sent.name !== undefined ? (sent.name ?? "") : initial.name,
    bio: sent.bio !== undefined ? (sent.bio ?? "") : initial.bio,
    links: sent.links !== undefined ? draft.links : initial.links,
  };
}

/** The models on the page, each one's own copy of `author` swapped for this newer one, as just saved or read: a card
 *  shows the name from it. An embedded author is never marked claimed, so that stays as it was. */
export function withAuthor<T extends { author?: Author | null }>(items: T[], author: Author): T[] {
  return items.map((item) =>
    item.author?.id === author.id ? { ...item, author: { ...author, is_linked: item.author.is_linked } } : item,
  );
}
