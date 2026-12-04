import { describe, expect, it } from "vitest";
import { YOUMAGINE_LICENSE_CODES, youmagineLicense, youmagineLicenseCode } from "../../src/providers/youmagine/license";
import { licenseById } from "../../src/services/licenseCatalog";

// YouMagine's licences, by the code its badge pictures are named by. No database, and no requests.

describe("YouMagine licences", () => {
  it("maps every code its upload form offers to a licence in the catalogue", () => {
    for (const [code, id] of Object.entries(YOUMAGINE_LICENSE_CODES)) {
      expect(licenseById(id)).toBeTruthy();
      expect(youmagineLicense(code)).toEqual({ id, raw: code });
    }
    // Its store's own licence lets the files be printed for oneself, and nothing more.
    expect(licenseById("youmagine-premium")).toMatchObject({ family: "site", allows: [] });
  });

  it("keeps a code it doesn't know by name, and reads none from nothing", () => {
    expect(youmagineLicense("ccbysa3")).toEqual({ id: null, raw: "ccbysa3", label: "ccbysa3" });
    expect(youmagineLicense(null)).toBeNull();
    expect(youmagineLicense(" ")).toBeNull();
  });

  it("reads the code from a badge picture's name, its digest aside", () => {
    expect(
      youmagineLicenseCode("/assets/ccbyncsa-e2d34d077ebfe0e95a31a442ea257c5420726fe2ce1c4d65a86f0e55018cf5d1.svg"),
    ).toBe("ccbyncsa");
    expect(youmagineLicenseCode("https://youmagine.com/assets/CC0-0123456789abcdef0123.svg?v=2")).toBe("cc0");
    expect(youmagineLicenseCode("/assets/fallback/noimage-77783caf826c.png")).toBeNull();
    expect(youmagineLicenseCode(undefined)).toBeNull();
  });
});
