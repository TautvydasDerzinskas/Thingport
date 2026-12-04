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

/** A model's links and the sites they name, to set on another copy of it. */
const linksOf = (print: Print) => ({ site_links: print.site_links, site_link_providers: print.site_link_providers });

/** A model's links on its page, its source among them. Only what changes them sets them: an addition the links, the
 *  source's link the source and the links (it takes the page it links out of them, by the ids it names), a removal one
 *  link. Each raises the model's revision, so an answer newer than the model shown has every link saved before it; a
 *  publish run's, shown without a revision, are kept over one that lacks them until one has them. Any other answer, a
 *  favourite's or an edit's, can be older than an addition or the source's link and would undo it, so what it doesn't
 *  change stays as shown; an addition's can be older than the source's link, so the source stays. A removal that went
 *  through is taken from the model as it's shown, not from its answer, which can be older than an addition's too; and
 *  every answer after is read past it. An older addition's or source's answer is taken like a newer one when it's newer
 *  than the last list taken whole (a newer answer's or a load's), as the answers between only kept the links shown;
 *  one read before that has no link it lacks but ones removed since, and gives none.
 *  An answer for the model before, which can arrive after another has opened (the header's menu stays across models,
 *  and a copy can finish then), is dropped. */
export function pageSiteLinks() {
  const removed = new Set<string>();
  /** A publish run's links, by id with the model they're on and the model's revision the run's list was read at (`at`,
   *  when the server says): a list read before that, without one, may have been read before it was saved, and one
   *  read at or after it, without it, says it was removed since. */
  const published = new Map<string, { printId: string; page: SiteLink; at?: number }>();
  /** The model and revision of the last list of its links taken whole. */
  let listAt: { id: string; revision: number } | null = null;
  const takeList = (print: Print) => {
    if (print.revision === undefined || !print.site_links) return;
    if (listAt?.id === print.id && listAt.revision >= print.revision) return;
    listAt = { id: print.id, revision: print.revision };
  };
  /** Whether an answer's links were read before the last list taken whole. */
  const listBefore = (answer: Print) =>
    listAt?.id === answer.id && answer.revision !== undefined && answer.revision < listAt.revision;
  const read = (print: Print) => withoutRemovedLinks(print, removed);
  /** A publish run's links an answer taken has: saved, so the model's like any other. */
  const confirm = (links: readonly SiteLink[]) => {
    for (const page of links) published.delete(page.id);
  };
  const elsewhere = (shown: Print | null, answer: Print) => shown !== null && shown.id !== answer.id;
  const sourceOf = (print: Print) => ({ source_provider: print.source_provider, source_url: print.source_url });
  /** For a server that doesn't name what a source's link took out: the publish runs' links of the source's site its
   *  answer lacks, one of which it took for the source. Only those: a link already confirmed stays as the answer has it. */
  const sourcedRuns = (answer: Print) => {
    const has = new Set((answer.site_links ?? []).map((page) => page.id));
    return [...published.values()]
      .filter(
        (kept) => kept.printId === answer.id && kept.page.provider === answer.source_provider && !has.has(kept.page.id),
      )
      .map((kept) => kept.page.id);
  };
  /** An answer newer than the model shown: its links, past those removed here, with the publish runs' it lacks. One it
   *  has is the model's for good: an answer after it that lacks it was read after it went. */
  const withPublished = (answer: Print) => {
    const own = read(answer);
    if (!own.site_links) return own;
    takeList(answer);
    confirm(own.site_links);
    // One the run's list had and this list, read at or after it, lacks went since: removed elsewhere.
    for (const [id, kept] of published) {
      const after = kept.at !== undefined && answer.revision !== undefined && answer.revision >= kept.at;
      if (kept.printId === answer.id && after) published.delete(id);
    }
    return withLinksAdded(
      own,
      [...published.values()]
        .filter((kept) => kept.printId === answer.id && !removed.has(kept.page.id))
        .map((kept) => kept.page),
    );
  };
  return {
    /** The source's link's answer: its source and its links. `gone`: the links it took out (the page now its source),
     *  missing from a server before it named them. */
    withSource: (shown: Print | null, answer: Print, gone?: readonly string[]) => {
      if (elsewhere(shown, answer)) return shown;
      // The page it took for the source leaves the links for good: a publish run's list from before can't bring it back.
      for (const id of gone ?? sourcedRuns(answer)) removed.add(id);
      return withPublished(answer);
    },
    /** An addition's answer: its links, and the source shown. */
    withLinks: (shown: Print | null, answer: Print) => {
      if (elsewhere(shown, answer)) return shown;
      return shown ? { ...withPublished(answer), ...sourceOf(shown) } : withPublished(answer);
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
    /** An addition's answer older than the model shown, which a rename's, say, overtook: its links, as a newer answer's
     *  are, when it's newer than the last list taken whole; nothing when read before it. */
    linksFromOlder: (shown: Print | null, answer: Print) => {
      if (!shown || elsewhere(shown, answer) || listBefore(answer) || !answer.site_links) return shown;
      return { ...shown, ...linksOf(withPublished(answer)) };
    },
    /** The source's link's answer older than the model shown: its source, and its links as linksFromOlder takes them,
     *  past the ones it took out. */
    sourceFromOlder: (shown: Print | null, answer: Print, gone?: readonly string[]) => {
      if (!shown || elsewhere(shown, answer)) return shown;
      for (const id of gone ?? sourcedRuns(answer)) removed.add(id);
      const links = listBefore(answer) || !answer.site_links ? read(shown) : withPublished(answer);
      return { ...shown, ...sourceOf(answer), ...linksOf(links) };
    },
    /** A publish run's links as it ended, joined to those shown (withLinksAdded), past those removed here. */
    withAddedLinks: (shown: Print | null, printId: string, added: SiteLink[], revision?: number) => {
      if (!shown || shown.id !== printId) return shown;
      // A run's list read no later than the last list taken whole has nothing that list lacks but ones removed since.
      if (revision !== undefined && listAt?.id === printId && listAt.revision >= revision) return shown;
      const have = new Set((shown.site_links ?? []).map((page) => page.id));
      const fresh = added.filter((page) => !removed.has(page.id));
      for (const page of fresh) if (!have.has(page.id)) published.set(page.id, { printId, page, at: revision });
      return withLinksAdded(shown, fresh);
    },
    /** A load the page showed: its links are a list taken whole, and a publish run's link it has is the model's. What
     *  it gives is the load with the publish runs' links it lacks, as a newer answer's are (withPublished). */
    loaded: (print: Print) => withPublished(print),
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
    (answer: Print, gone?: readonly string[]) =>
      snapshot.answer(
        answer,
        (shown, next) => links.withSource(shown, next, gone),
        (shown, next) => links.sourceFromOlder(shown, next, gone),
      ),
    [links, snapshot],
  );
  /** A publish run's links as it ended. */
  const addLinks = useCallback(
    (printId: string, added: SiteLink[], revision?: number) =>
      snapshot.edit((shown) => links.withAddedLinks(shown, printId, added, revision)),
    [links, snapshot],
  );
  const remove = useCallback((linkId: string) => snapshot.edit(links.remove(linkId)), [links, snapshot]);
  /** A load of the model, sent at `mark` (modelSnapshot). */
  const load = useCallback(
    (answer: Print, mark: number) => {
      if (!snapshot.loaded(answer, mark)) return;
      const shown = links.loaded(answer);
      // A publish run's links it lacks, put back on it: it may have been read before they were saved.
      if (shown !== answer) snapshot.edit((now) => (now?.id === answer.id ? { ...now, ...linksOf(shown) } : now));
    },
    [links, snapshot],
  );
  return { update, updateLinks, updateSource, addLinks, remove, load };
}
