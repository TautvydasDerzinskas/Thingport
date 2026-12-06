import type { AuthorPatch } from "../../api/authors";
import { isWebAddress, withScheme } from "../../utils/webAddress";

export type AuthorFields = { name: string; bio: string; links: string[] };

/** What Save sends: the fields that changed, an emptied one as null. Links have to be valid only when they changed: an
 *  author's stored ones can be addresses this form wouldn't take (an import's), and a name-only edit leaves them be. */
export function authorPatch(initial: AuthorFields, draft: AuthorFields): { patch: AuthorPatch; savable: boolean } {
  const patch: AuthorPatch = {};
  const name = draft.name.trim();
  if (name !== initial.name.trim()) patch.name = name || null;
  const bio = draft.bio.trim();
  if (bio !== initial.bio.trim()) patch.bio = bio || null;
  // Both sides as the form keeps them, so a stored "example.com/shop" isn't taken for a change on a name-only edit.
  const links = draft.links.map(withScheme).filter(Boolean);
  const linksChanged = links.join("\n") !== initial.links.map(withScheme).filter(Boolean).join("\n");
  if (linksChanged) patch.links = links;
  const savable = Object.keys(patch).length > 0 && (!linksChanged || links.every(isWebAddress));
  return { patch, savable };
}
