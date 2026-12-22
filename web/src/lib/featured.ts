export type FeaturedSite = {
  href: string;
  rel: string;
  alt: string;
  /** The light badge, and its own size: badgeSize() works out the one it's shown at. */
  badge: { src: string; width: number; height: number };
  /** The address of the same badge for dark backgrounds, if the site has one. */
  darkSrc?: string;
};

/**
 * The sites in the home page's "Featured on" strip, in order. Some check that their badge is on the page, so the link,
 * its `rel`, the alt text and the image's address stay exactly as in the snippet they give. That's the light badge: the
 * page's HTML has only it, and the strip's script puts the dark one in its place in dark mode.
 */
export const FEATURED_ON: FeaturedSite[] = [
  {
    href: "https://self-hosted.directory",
    rel: "noopener noreferrer",
    alt: "Featured on Self-Hosted.Directory",
    badge: { src: "https://self-hosted.directory/badge-light.svg", width: 245, height: 54 },
    darkSrc: "https://self-hosted.directory/badge-dark.svg",
  },
  {
    href: "https://dang.ai",
    rel: "dofollow noopener",
    alt: "Verified on DANG!",
    badge: { src: "https://assets.dang.ai/badges/dang-verified-light.png", width: 550, height: 198 },
    darkSrc: "https://assets.dang.ai/badges/dang-verified-dark.png",
  },
];

const HEIGHT = 44;
const MAX_WIDTH = 220;

/** One height for every badge, or less for one that would be too wide. */
export function badgeSize({ width, height }: FeaturedSite["badge"]) {
  const ratio = width / height;
  const shown = Math.min(HEIGHT, MAX_WIDTH / ratio);
  return { width: Math.round(shown * ratio), height: Math.round(shown) };
}
