import { describe, expect, it } from "vitest";
import { redpahMetaFromDetail } from "../../src/providers/redpah/api";
import { redpahLicenseFrom } from "../../src/providers/redpah/license";
import { licenseById, licenseIdFromUrl } from "../../src/services/licenseCatalog";
import { loadFixture } from "./support";

// Redpah's licences as its API lists them (`/licenses`, recorded), each with the badge its pages show, which links the
// licence's deed. No database.

type License = { id: number; name: string; html: string };

const table = () => loadFixture<{ data: License[] }>("redpah", "licenses").data;

describe("Redpah licences", () => {
  it("knows every licence the site lists, each by the deed its badge links", () => {
    const rows = table().map((license) => {
      const deed = (license.html.match(/href="([^"]+)"/)?.[1] ?? "").replace(/^http:/, "https:");
      const read = redpahLicenseFrom(license);
      return {
        name: license.name,
        raw: read?.raw,
        id: read?.id,
        deed: deed.includes("redpah.com/license") ? "redpah" : licenseIdFromUrl(deed),
        known: Boolean(read?.id && licenseById(read.id)),
      };
    });
    expect(rows.map(({ name, id }) => [name, id])).toEqual(rows.map(({ name, deed }) => [name, deed]));
    expect(rows.filter((row) => !row.known).map((row) => row.name)).toEqual([]);
    expect(rows.map((row) => row.raw)).toEqual(table().map((license) => String(license.id)));
    expect(
      table()
        .map((license) => license.id)
        .toSorted(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("puts the licence in the model's details", () => {
    const detail = loadFixture("redpah", "product-free").data;
    expect(redpahMetaFromDetail(detail)!.meta.license).toEqual({ id: "CC-BY-NC-ND-4.0", raw: "7" });
    const paid = loadFixture("redpah", "product-paid").data;
    expect(redpahMetaFromDetail(paid)!.meta.license).toEqual({ id: "CC-BY-NC-4.0", raw: "5" });
  });

  it("reads none where the details name none, and keeps an id it doesn't know by its name", () => {
    for (const license of [undefined, null, {}, { id: 0 }, { id: "2" }, { id: -1 }]) {
      expect(redpahLicenseFrom(license)).toBeNull();
    }
    // Kept, allowing nothing, so a mapping that names it later reads it again.
    expect(redpahLicenseFrom({ id: 9, name: "GNU GPL" })).toEqual({ id: null, raw: "9", label: "GNU GPL" });
    expect(redpahLicenseFrom({ id: 9 })).toEqual({ id: null, raw: "9", label: "Redpah licence 9" });
  });

  it("allows only edits for personal use under its own Redpah License", () => {
    expect(licenseById("redpah")).toMatchObject({
      family: "site",
      allows: ["remix"],
      url: "https://redpah.com/license",
    });
  });
});
