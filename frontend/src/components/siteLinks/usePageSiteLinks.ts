import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { Print } from "../../api/prints";

/** The model without the links removed on its page: an answer built before a removal went through can't bring one
 *  back. */
export function withoutRemovedLinks(print: Print, removed: ReadonlySet<string>): Print {
  if (!removed.size || !print.site_links) return print;
  const siteLinks = print.site_links.filter((link) => !removed.has(link.id));
  if (siteLinks.length === print.site_links.length) return print;
  return { ...print, site_links: siteLinks, site_link_providers: siteLinks.map((link) => link.provider) };
}

/** A model's links on its page, its source among them. Only what changes them sets them (an addition, a source linked, a
 *  removal): any other answer, a favourite's or an edit's, can be older than an addition or the source's link and
 *  would undo it, so the links and the source shown stay. A
 *  removal that went through is taken from the model as it's shown, not from its answer, which can be older than an
 *  addition's too; and every answer after is read past it. An answer for the model before, which can arrive after
 *  another has opened (the header's menu stays across models, and a copy can finish then), is dropped. */
export function pageSiteLinks() {
  const removed = new Set<string>();
  const read = (print: Print) => withoutRemovedLinks(print, removed);
  const elsewhere = (shown: Print | null, answer: Print) => shown !== null && shown.id !== answer.id;
  return {
    /** An answer that can change the links: they're its own, past those removed here. */
    withLinks: (shown: Print | null, answer: Print) => (elsewhere(shown, answer) ? shown : read(answer)),
    /** Any other answer: the links and the source shown stay. */
    other: (shown: Print | null, answer: Print) => {
      if (elsewhere(shown, answer)) return shown;
      if (!shown) return read(answer);
      const source = { source_provider: shown.source_provider, source_url: shown.source_url };
      return shown.site_links
        ? { ...answer, ...source, site_links: shown.site_links, site_link_providers: shown.site_link_providers }
        : { ...read(answer), ...source };
    },
    /** Takes a removal that went through; what it gives drops the link from the model as it's shown. */
    remove: (linkId: string) => {
      removed.add(linkId);
      return (print: Print | null) => print && read(print);
    },
  };
}

/** The model page's updates, as pageSiteLinks takes them. */
export function usePageSiteLinks(setPrint: Dispatch<SetStateAction<Print | null>>) {
  const [links] = useState(pageSiteLinks);
  /** Any answer that doesn't change the links. */
  const update = useCallback((answer: Print) => setPrint((shown) => links.other(shown, answer)), [links, setPrint]);
  /** An addition's or a source link's answer. */
  const updateLinks = useCallback(
    (answer: Print) => setPrint((shown) => links.withLinks(shown, answer)),
    [links, setPrint],
  );
  const remove = useCallback((linkId: string) => setPrint(links.remove(linkId)), [links, setPrint]);
  return { update, updateLinks, remove };
}
