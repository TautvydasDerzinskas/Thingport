// "example.com:8443/shop" starts like a scheme ("example.com:") but is a host and its port.
const HOST_WITH_PORT = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d+(?:[/?#]|$)/i;

/** "printables.com/@me" is what most people paste: it's a web address all the same. */
export const withScheme = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return HOST_WITH_PORT.test(trimmed) || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? `https://${trimmed}` : trimmed;
};

/** What the backend takes: a web address, http or https -- never a javascript: one, which would run when opened. */
export const isWebAddress = (value: string) => {
  // A URL parser lets a space through in the path; the server's webAddress (routes/profile.ts) refuses one too.
  if (/\s/.test(value)) return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
