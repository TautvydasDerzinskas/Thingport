import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { Print } from "../../api/prints";
import { withoutRemovedLinks } from "./sites";

/** The links removed on a model's page. A removal that went through is taken from the model as it's shown then, not
 *  from the removal's answer, which can be older than an addition's; and every answer after is read past them, so one
 *  built before the removal can't bring the link back. */
export function removedSiteLinks() {
  const removed = new Set<string>();
  const read = (print: Print) => withoutRemovedLinks(print, removed);
  return {
    read,
    /** Takes a removal that went through; what it gives drops the link from the model as it's shown. */
    remove: (linkId: string) => {
      removed.add(linkId);
      return (print: Print | null) => print && read(print);
    },
  };
}

export function useRemovedSiteLinks(setPrint: Dispatch<SetStateAction<Print | null>>) {
  const [links] = useState(removedSiteLinks);
  const remove = useCallback((linkId: string) => setPrint(links.remove(linkId)), [links, setPrint]);
  return { remove, withoutRemoved: links.read };
}
