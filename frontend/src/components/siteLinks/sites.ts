// Which of a model's sites its badges show, on its page and on its card.
import type { Print } from "../../api/prints";
import { importProviderInfo } from "../../constants/importProviders";
import { MANIFESTS, isProviderId } from "../../providers/index.generated";
import { MAX_SOURCE_LOGOS } from "../syncSources";

/** Past this many icons, a model's sites merge into one ring with how many there are, as a collection's sources do. */
export const MAX_SITE_ICONS = MAX_SOURCE_LOGOS;

export const siteLabel = (provider: string) => importProviderInfo(provider)?.label ?? provider;

/** The colour a site draws its own things in, for its segment of the ring. */
export const siteAccent = (provider: string) => (isProviderId(provider) ? MANIFESTS[provider].brand.accent : null);

/** The sites named as a list in the reader's language: "Printables, Thangs and Cults". */
export const siteList = (providers: string[], language: string) =>
  new Intl.ListFormat(language, { type: "conjunction" }).format(providers.map(siteLabel));

/** A model's sites, its source's first, and whether they're past MAX_SITE_ICONS and merge into one ring. An upload's
 *  Thingport mark takes the source's place among the icons, though it isn't a site. */
export function siteStack(source: string | null | undefined, links: string[]): { sites: string[]; merged: boolean } {
  return { sites: source ? [source, ...links] : links, merged: 1 + links.length > MAX_SITE_ICONS };
}

/** The model without the links removed on its page: an answer built before a removal went through (a favourite's, an
 *  edit's, an add's) can't bring one back. */
export function withoutRemovedLinks(print: Print, removed: ReadonlySet<string>): Print {
  if (!removed.size || !print.site_links) return print;
  const siteLinks = print.site_links.filter((link) => !removed.has(link.id));
  if (siteLinks.length === print.site_links.length) return print;
  return { ...print, site_links: siteLinks, site_link_providers: siteLinks.map((link) => link.provider) };
}
