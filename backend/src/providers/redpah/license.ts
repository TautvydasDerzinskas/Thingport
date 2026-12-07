import type { ProviderLicense } from "../../services/licenseCatalog";

// Redpah's licences by the id a model's details give (`license.id`), as its upload form offers them and its badges
// link them: its own Redpah License, Creative Commons' six at 4.0, and the public domain mark, which it names "Public
// Domain Dedication" but links the mark's deed for.
const LICENSES: Record<string, string> = {
  1: "redpah",
  2: "CC-BY-4.0",
  3: "CC-BY-SA-4.0",
  4: "CC-BY-ND-4.0",
  5: "CC-BY-NC-4.0",
  6: "CC-BY-NC-SA-4.0",
  7: "CC-BY-NC-ND-4.0",
  8: "public-domain",
};

/** The licence a model's details name; null when they name none. An id not mapped yet is kept as one Thingport
 *  doesn't know, by the site's name for it, which allows nothing until a mapping names it and the model is read
 *  again. */
export function redpahLicenseFrom(value: unknown): ProviderLicense | null {
  if (!value || typeof value !== "object") return null;
  const { id, name } = value as { id?: unknown; name?: unknown };
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  const raw = String(id);
  const known = LICENSES[raw];
  if (known) return { id: known, raw };
  return { id: null, raw, label: typeof name === "string" && name.trim() ? name.trim() : `Redpah licence ${raw}` };
}
