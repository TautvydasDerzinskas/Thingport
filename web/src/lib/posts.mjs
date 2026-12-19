// Which blog posts the site shows. A post is hidden while it is a draft, and (in a build) while its
// `pubDate` is still to come: the daily build of `main` (.github/workflows/web-pages.yml) publishes it on its date.

/**
 * @param {{ draft?: boolean, pubDate: Date }} data a post's frontmatter
 * @param {Date} now the cutoff: a post dated exactly then is published
 * @param {boolean} [preview] show future-dated posts too (the dev server), drafts stay hidden
 */
export function isPublished(data, now, preview = false) {
  if (data.draft) return false;
  if (preview) return true;
  return data.pubDate.getTime() <= now.getTime();
}

// One cutoff for the whole build, so the index, the pages, the home page and the feed always agree.
export const BUILD_TIME = new Date();

/** The filter for `getCollection("blog", ...)`. `npm run dev` previews future-dated posts; a build hides them. */
export function isVisiblePost({ data }) {
  return isPublished(data, BUILD_TIME, import.meta.env?.DEV === true);
}
