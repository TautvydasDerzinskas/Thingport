import { afterEach, describe, expect, it, vi } from "vitest";
import { isUnboughtYoumagineModel, youmagineSignedIn } from "./content";

const SLUG = "ampro-axial-scx10-ii-ford-f100-super-charger-assembly";
const MODEL = `https://youmagine.com/designs/${SLUG}`;
const BUY = `/designs/${SLUG}`;
const DOWNLOAD = `/designs/${SLUG}/download/11e58877-4943-4cbd-9ced-d0e53dbbeee4`;

/** A design page, cut down to what's read of it: whether the button behind a signed-in user's picture is there, and
 *  the links of its files table's action column -- each file's download, or the design's own page to buy it. */
function page(signedIn: boolean, links: string[]) {
  vi.stubGlobal("document", {
    getElementById: (id: string) => (signedIn && id === "user-menu-button" ? {} : null),
    querySelectorAll: (selector: string) =>
      selector === "#files a[href]" ? links.map((href) => ({ getAttribute: () => href })) : [],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a YouMagine design the user hasn't bought", () => {
  it("is one their page offers to sell them rather than download", () => {
    page(true, [BUY]);
    expect(youmagineSignedIn()).toBe(true);
    expect(isUnboughtYoumagineModel(MODEL)).toBe(true);
  });

  it("isn't one that's free or theirs, with its downloads listed", () => {
    page(true, [DOWNLOAD]);
    expect(isUnboughtYoumagineModel(MODEL)).toBe(false);
  });

  it("never blocks a visitor, whose page asks them to sign in for any file, nor any page but a design's", () => {
    page(false, []);
    expect(youmagineSignedIn()).toBe(false);
    expect(isUnboughtYoumagineModel(MODEL)).toBe(false);
    page(true, [BUY]);
    expect(isUnboughtYoumagineModel("https://youmagine.com/wishlists")).toBe(false);
  });
});
