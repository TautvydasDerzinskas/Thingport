import { describe, expect, it } from "vitest";
import type { Print } from "../../api/prints";
import { removedSiteLinks } from "./useRemovedSiteLinks";

const model = (ids: string[]) =>
  ({
    id: "m",
    site_links: ids.map((id) => ({ id, provider: id, url: "", added_by: "owner", created_at: "" })),
    site_link_providers: ids,
  }) as unknown as Print;
const ids = (print: Print | null) => print?.site_links?.map((link) => link.id);

describe("the links removed on a model's page", () => {
  it("takes a removal from the model as it's shown, so a link added while it was on its way stays", () => {
    const links = removedSiteLinks();
    // C's addition answered first, while A's removal was still on its way.
    const shown = links.read(model(["a", "b", "c"]));
    expect(ids(links.remove("a")(shown))).toEqual(["b", "c"]);
    // An answer built before the removal went through doesn't bring A back.
    expect(ids(links.read(model(["a", "b", "c"])))).toEqual(["b", "c"]);
    expect(links.remove("b")(null)).toBeNull();
  });
});
