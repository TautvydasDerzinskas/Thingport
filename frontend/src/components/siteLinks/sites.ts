// Which of a model's sites its badges show, on its page and on its card.
import { importProviderInfo } from "../../constants/importProviders";
import { MANIFESTS, isProviderId } from "../../providers/index.generated";
import { MAX_SOURCE_LOGOS } from "../syncSources";

/** Past this many icons, a model's sites merge into one ring with how many there are, as a collection's sources do. */
export const MAX_SITE_ICONS = MAX_SOURCE_LOGOS;

export const siteLabel = (provider: string) => importProviderInfo(provider)?.label ?? provider;

/** The colour a site draws its own things in, for its segment of the ring. */
export const siteAccent = (provider: string) => (isProviderId(provider) ? MANIFESTS[provider].brand.accent : null);

/** The sites named as a list in the reader's language, each once: "Printables, Thangs and Cults". */
export const siteList = (providers: string[], language: string) =>
  new Intl.ListFormat(language, { type: "conjunction" }).format([...new Set(providers)].map(siteLabel));

/** A model's sites, each once and its source's first, and whether its icons, one per page, are past MAX_SITE_ICONS
 *  and merge into one ring. An upload's Thingport mark takes the source's place among the icons, though it isn't a
 *  site. */
export function siteStack(source: string | null | undefined, links: string[]): { sites: string[]; merged: boolean } {
  return { sites: [...new Set(source ? [source, ...links] : links)], merged: 1 + links.length > MAX_SITE_ICONS };
}
