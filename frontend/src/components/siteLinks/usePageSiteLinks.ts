import { useCallback, useState } from "react";
import type { Print, SiteLink } from "../../api/prints";
import type { ModelSnapshot } from "../../pages/ModelDetailPage/modelSnapshot";

/** The model without the links removed on its page: an answer built before a removal went through can't bring one
 *  back. */
export function withoutRemovedLinks(print: Print, removed: ReadonlySet<string>): Print {
  if (!removed.size || !print.site_links) return print;
  const siteLinks = print.site_links.filter((link) => !removed.has(link.id));
  if (siteLinks.length === print.site_links.length) return print;
  return { ...print, site_links: siteLinks, site_link_providers: siteLinks.map((link) => link.provider) };
}

/** The model with a publish run's links joined to its own: it adds its page and takes none away, as another run's,
 *  ending first, can come after it with fewer, and a look at a run can answer after a later one. */
export function withLinksAdded(print: Print, added: SiteLink[]): Print {
  const have = new Set((print.site_links ?? []).map((page) => page.id));
  const fresh = added.filter((page) => !have.has(page.id));
  if (!fresh.length) return print;
  const siteLinks = [...(print.site_links ?? []), ...fresh];
  return { ...print, site_links: siteLinks, site_link_providers: siteLinks.map((page) => page.provider) };
}

/** A model's links on its page, its source among them. Only what changes them sets them: an addition joins its links
 *  to those shown (a publish run's, shown without a revision, can be newer than its answer), the source's link sets
 *  the source and the links (it takes the page it links out of them, by the ids it names), a removal one link. Any
 *  other
 *  answer, a favourite's or an edit's, can be older than an addition or the source's link and would undo it, so what
 *  it doesn't change stays as shown; an addition's can be older than the source's link, so the source stays. A
 *  removal that went through is taken from the model as it's shown, not from its answer, which can be older than an
 *  addition's too; and every answer after is read past it. An answer for the model before, which can arrive after
 *  another has opened (the header's menu stays across models, and a copy can finish then), is dropped. */
export function pageSiteLinks() {
  const removed = new Set<string>();
  const read = (print: Print) => withoutRemovedLinks(print, removed);
  const elsewhere = (shown: Print | null, answer: Print) => shown !== null && shown.id !== answer.id;
  const sourceOf = (print: Print) => ({ source_provider: print.source_provider, source_url: print.source_url });
  /** The source's link's answer: its source, and its links joined to those shown, past those removed here. `gone`: the
   *  links it took out (the page now its source); one it lacks for another reason, added meanwhile, say, stays. */
  const withSource = (shown: Print | null, answer: Print, gone: readonly string[] = []) => {
    if (elsewhere(shown, answer)) return shown;
    // The page it took for the source leaves the links for good: a publish run's list from before can't bring it back.
    for (const id of gone) removed.add(id);
    const own = read(answer);
    if (!shown?.site_links) return own;
    const joined = withLinksAdded(read(shown), own.site_links ?? []);
    return { ...own, site_links: joined.site_links, site_link_providers: joined.site_link_providers };
  };
  return {
    withSource,
    /** An addition's answer: its links and those shown it lacks, past those removed here, and the source shown. An
     *  addition takes no link away, and a removal on the page is in `removed`. */
    withLinks: (shown: Print | null, answer: Print) => {
      if (elsewhere(shown, answer)) return shown;
      if (!shown) return read(answer);
      const own = read(answer);
      return { ...(shown.site_links ? withLinksAdded(own, read(shown).site_links ?? []) : own), ...sourceOf(shown) };
    },
    /** Any other answer: the links and the source shown stay. */
    other: (shown: Print | null, answer: Print) => {
      if (elsewhere(shown, answer)) return shown;
      if (!shown) return read(answer);
      const source = sourceOf(shown);
      return shown.site_links
        ? { ...answer, ...source, site_links: shown.site_links, site_link_providers: shown.site_link_providers }
        : { ...read(answer), ...source };
    },
    /** An addition's answer older than the model shown: its links joined to those shown (withLinksAdded), past those
     *  removed here, as a later addition's answer can have shown one it lacks. */
    linksFromOlder: (shown: Print | null, answer: Print) => {
      if (!shown || elsewhere(shown, answer)) return shown;
      return withLinksAdded(shown, read(answer).site_links ?? []);
    },
    /** The source's link's answer older than the model shown: its source and its links only. */
    sourceFromOlder: (shown: Print | null, answer: Print, gone: readonly string[] = []) => {
      if (!shown || elsewhere(shown, answer)) return shown;
      const taken = withSource(shown, answer, gone);
      return (
        taken && {
          ...shown,
          ...sourceOf(answer),
          site_links: taken.site_links,
          site_link_providers: taken.site_link_providers,
        }
      );
    },
    /** A publish run's links as it ended, joined to those shown (withLinksAdded), past those removed here. */
    withAddedLinks: (shown: Print | null, printId: string, added: SiteLink[]) => {
      if (!shown || shown.id !== printId) return shown;
      return withLinksAdded(
        shown,
        added.filter((page) => !removed.has(page.id)),
      );
    },
    /** Takes a removal that went through; what it gives drops the link from the model as it's shown. */
    remove: (linkId: string) => {
      removed.add(linkId);
      return (print: Print | null) => print && read(print);
    },
  };
}

/** The model page's updates, as pageSiteLinks takes them, through the page's snapshot (modelSnapshot): an answer older
 *  than the model shown gives only its links, or its source, when it's the one that changed them. */
export function usePageSiteLinks(snapshot: ModelSnapshot) {
  const [links] = useState(pageSiteLinks);
  /** Any answer that doesn't change the links. */
  const update = useCallback((answer: Print) => snapshot.answer(answer, links.other), [links, snapshot]);
  /** An addition's answer. */
  const updateLinks = useCallback(
    (answer: Print) => snapshot.answer(answer, links.withLinks, links.linksFromOlder),
    [links, snapshot],
  );
  /** The source's link's answer, with the ids of the links it took out. */
  const updateSource = useCallback(
    (answer: Print, gone: readonly string[] = []) =>
      snapshot.answer(
        answer,
        (shown, next) => links.withSource(shown, next, gone),
        (shown, next) => links.sourceFromOlder(shown, next, gone),
      ),
    [links, snapshot],
  );
  /** A publish run's links as it ended. */
  const addLinks = useCallback(
    (printId: string, added: SiteLink[]) => snapshot.edit((shown) => links.withAddedLinks(shown, printId, added)),
    [links, snapshot],
  );
  const remove = useCallback((linkId: string) => snapshot.edit(links.remove(linkId)), [links, snapshot]);
  return { update, updateLinks, updateSource, addLinks, remove };
}
