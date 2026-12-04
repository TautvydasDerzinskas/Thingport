import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { identifySourceModel } from "../src/sources/sourceUrls";
import { parseSyncSource } from "../src/services/collectionSyncService";
import { parseMakerworldModelUrl } from "../src/providers/makerworld/api";
import { parseSnapmakerModelUrl } from "../src/providers/snapmaker/api";
import { parseMakeronlineModelUrl, isMakeronlineLikesUrl } from "../src/providers/makeronline/api";
import { parseCrealitycloudModelUrl, parseCrealitycloudLikesUrl } from "../src/providers/crealitycloud/api";
import { parseNexprintModelUrl } from "../src/providers/nexprint/api";
import { parseThingiverseLikesUrl } from "../src/providers/thingiverse/api";
import { parsePrintablesLikesUrl } from "../src/providers/printables/api";
import { isThangsLikesUrl } from "../src/providers/thangs/api";
import { parseCults3dLikesUrl } from "../src/providers/cults3d/api";
import { parseSnapmakerListUrl } from "../src/providers/snapmaker/api";
import { isEufymakeLikesUrl, parseEufymakeModelUrl } from "../src/providers/eufymake/api";
import { parsePinshapeLikesUrl } from "../src/providers/pinshape/api";
import { isToymakr3dLikesUrl } from "../src/providers/toymakr3d/api";
import { parseMakerablesSavedUrl } from "../src/providers/makerables/api";
import { parseCgtraderListUrl } from "../src/providers/cgtrader/api";
import { parseGrabcadLikesUrl } from "../src/providers/grabcad/api";
import { parsePixup3dWishlistUrl } from "../src/providers/pixup3d/api";
import { isFab365LikesUrl } from "../src/providers/fab365/api";
import { isThreedexportDefaultUrl } from "../src/providers/threedexport/api";
import { isQidimakerLikesUrl, parseQidimakerModelUrl } from "../src/providers/qidimaker/api";
import { isVoxelshareLikesUrl, parseVoxelshareModelUrl } from "../src/providers/voxelshare/api";
import { isYoumagineWishlistUrl } from "../src/providers/youmagine/api";
import { isRedpahLikesUrl } from "../src/providers/redpah/api";

type Expected = {
  provider: string | null;
  kind: "model" | "list" | null;
  externalId?: string;
  requestedProfileId?: string;
  listKind?: "collection" | "likes" | "bookmarks";
};
type Case = { url: string; expect: Expected; divergent?: { backend?: Expected | null } };

const root = path.resolve(__dirname, "../../providers");
const cases = fs
  .readdirSync(root, { withFileTypes: true })
  .flatMap((entry) =>
    entry.isDirectory() && !entry.name.startsWith("_")
      ? (JSON.parse(fs.readFileSync(path.join(root, entry.name, "urls.fixtures.json"), "utf8")) as Case[])
      : [],
  );

function profileOf(provider: string, url: string): string | null {
  // requestedProfileOf in importService is private; these are the exported parsers of the providers with profiles.
  if (provider === "makerworld") return parseMakerworldModelUrl(url)?.requestedInstanceId ?? null;
  if (provider === "snapmaker") return parseSnapmakerModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "makeronline") return parseMakeronlineModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "crealitycloud") return parseCrealitycloudModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "nexprint") return parseNexprintModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "eufymake") return parseEufymakeModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "qidimaker") return parseQidimakerModelUrl(url)?.requestedProfileId ?? null;
  if (provider === "voxelshare") return parseVoxelshareModelUrl(url)?.requestedProfileId ?? null;
  return null;
}

function listKindOf(provider: string, url: string): Expected["listKind"] {
  if (provider === "snapmaker") return parseSnapmakerListUrl(url)?.list ?? "collection";
  if (provider === "makerables" && parseMakerablesSavedUrl(url)) return "bookmarks";
  if (provider === "cgtrader" && parseCgtraderListUrl(url) === "wishlist") return "bookmarks";
  if (provider === "threedexport" && isThreedexportDefaultUrl(url)) return "bookmarks";
  if (provider === "youmagine" && isYoumagineWishlistUrl(url)) return "bookmarks";
  if (
    (provider === "thingiverse" && parseThingiverseLikesUrl(url)) ||
    (provider === "printables" && parsePrintablesLikesUrl(url)) ||
    (provider === "makeronline" && isMakeronlineLikesUrl(url)) ||
    (provider === "crealitycloud" && parseCrealitycloudLikesUrl(url)) ||
    (provider === "thangs" && isThangsLikesUrl(url)) ||
    (provider === "cults3d" && parseCults3dLikesUrl(url)) ||
    (provider === "eufymake" && isEufymakeLikesUrl(url)) ||
    (provider === "pinshape" && parsePinshapeLikesUrl(url)) ||
    (provider === "toymakr3d" && isToymakr3dLikesUrl(url)) ||
    (provider === "cgtrader" && parseCgtraderListUrl(url) === "likes") ||
    (provider === "grabcad" && parseGrabcadLikesUrl(url)) ||
    (provider === "pixup3d" && parsePixup3dWishlistUrl(url)) ||
    (provider === "fab365" && isFab365LikesUrl(url)) ||
    (provider === "qidimaker" && isQidimakerLikesUrl(url)) ||
    (provider === "voxelshare" && isVoxelshareLikesUrl(url)) ||
    (provider === "redpah" && isRedpahLikesUrl(url))
  )
    return "likes";
  return "collection";
}

describe("provider URL corpus (backend)", () => {
  it("contains every provider and both positive and negative cases", () => {
    expect(cases).toHaveLength(222);
    expect(new Set(cases.map((item) => item.expect.provider).filter(Boolean)).size).toBe(25);
  });

  it.each(cases)("$url", ({ url, expect: common, divergent }) => {
    const expected =
      divergent?.backend === null ? { provider: null, kind: null } : { ...common, ...divergent?.backend };
    const model = identifySourceModel(url);
    const list = parseSyncSource(url);
    const actual: Expected = model
      ? { provider: model.provider, kind: "model", externalId: model.externalId }
      : list
        ? {
            provider: list.provider,
            kind: "list",
            externalId: list.externalId,
            listKind: listKindOf(list.provider, url),
          }
        : { provider: null, kind: null };
    if (model) {
      const profile = profileOf(model.provider, url);
      if (profile !== null) actual.requestedProfileId = profile;
    }
    expect(actual).toEqual(expected);
  });
});
