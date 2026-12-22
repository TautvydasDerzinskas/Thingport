/** `width` and `height` are the image's own; badgeSize() works out the size it's shown at. */
type Badge = { src: string; width: number; height: number };

export type FeaturedSite = {
  name: string;
  href: string;
  badge: Badge;
  /** The site's badge for dark backgrounds, if it has one. */
  badgeDark?: Badge;
};

/**
 * The sites in the home page's "Featured on" strip, in order. Some check that their badge is on the page, so the link
 * and the image's address stay exactly as in the snippet they give, not a copy of the image on this site.
 */
export const FEATURED_ON: FeaturedSite[] = [
  {
    name: "Self-Hosted.Directory",
    href: "https://self-hosted.directory",
    badge: { src: "https://self-hosted.directory/badge-light.svg", width: 245, height: 54 },
    badgeDark: { src: "https://self-hosted.directory/badge-dark.svg", width: 245, height: 54 },
  },
];

const AREA = 200 * 44;
const MAX_WIDTH = 220;
const MAX_HEIGHT = 56;

/** About the same area for every badge, so a square one doesn't look tiny beside a wide one. */
export function badgeSize({ width, height }: Badge) {
  const ratio = width / height;
  const shown = Math.min(MAX_HEIGHT, Math.sqrt(AREA / ratio), MAX_WIDTH / ratio);
  return { width: Math.round(shown * ratio), height: Math.round(shown) };
}
