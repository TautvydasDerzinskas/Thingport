// "example.com:8443/shop" starts like a scheme ("example.com:") but is a host and its port.
const HOST_WITH_PORT = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d+(?:[/?#]|$)/i;
// "https:example.com" parses as a web address, but a page served over https takes it for a path on the instance.
const SCHEME_WITHOUT_SLASHES = /^(https?):\/?(?!\/)/i;

/** "printables.com/@me" is what most people paste: it's a web address all the same. */
export const withScheme = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (SCHEME_WITHOUT_SLASHES.test(trimmed)) return trimmed.replace(SCHEME_WITHOUT_SLASHES, "$1://");
  return HOST_WITH_PORT.test(trimmed) || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? `https://${trimmed}` : trimmed;
};

/** The longest link the server keeps (PROFILE_LINK_MAX_LENGTH), counted with the scheme withScheme adds. */
export const LINK_MAX_LENGTH = 500;

/** A web address to open, http or https, whatever its length: an import's links aren't held to an edit's limit. Never
 *  a javascript: one, which would run when opened. */
export const isHttpAddress = (value: string) => {
  // The server's webAddress (routes/profile.ts) refuses, as here, a space and a missing "//", which URL parsers let by.
  if (/\s/.test(value) || !/^https?:\/\//i.test(value)) return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** What the backend takes in an edit: a web address no longer than it keeps. */
export const isWebAddress = (value: string) => value.trim().length <= LINK_MAX_LENGTH && isHttpAddress(value);

/** The links a form would save, each as withScheme reads it, blanks left out, and whether the fields differ from the
 *  stored ones: a stored "https:example.com" left as it is is no change, even if it would be saved mended, while one the
 *  form mended (as it does on leaving the field) is, and is saved as shown. */
export function editedLinks(draft: string[], stored: string[]): { links: string[]; changed: boolean } {
  const typed = draft.map((link) => link.trim()).filter(Boolean);
  const before = stored.map((link) => link.trim()).filter(Boolean);
  const changed = typed.length !== before.length || typed.some((link, i) => link !== before[i]);
  return { links: typed.map(withScheme), changed };
}
