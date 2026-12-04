/** "printables.com/@me" is what most people paste: it's a web address all the same. */
export const withScheme = (value: string) => {
  const trimmed = value.trim();
  return trimmed && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? `https://${trimmed}` : trimmed;
};

/** What the backend takes: a web address, http or https -- never a javascript: one, which would run when opened. */
export const isWebAddress = (value: string) => {
  // Browsers' URL parsers let a space through that the server's refuses.
  if (/\s/.test(value)) return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
