// GENERATED from providers/crealitycloud/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// Its own mark is grey in shades of opacity; these are the greens of its favicon, face by face.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "crealitycloud",
  name: "Creality Cloud",
  order: 7,
  site: "https://www.crealitycloud.com",
  docsSlug: "creality-cloud",
  hosts: ["crealitycloud.com"],
  credentialHosts: { "crealitycloud-api": { exact: ["www.crealitycloud.com"] } },
  brand: {
    logo: {
      viewBox: "0 -30 1084 1084",
      color: "#06AE4A",
      path: "M271.36 0L542.117647 185.012706l-271.058823 183.115294-271.058824-183.115294z",
      layers: [
        { color: "#31BA4F", d: "M0 185.012706l271.058824 183.115294 0.421647 472.847059L0 661.985882z" },
        { color: "#005F33", d: "M812.634353 0L1084.235294 185.012706l-271.058823 183.175529-271.058824-183.175529z" },
        {
          color: "#116A2A",
          d: "M1084.235294 185.012706l-271.088941 183.115294-1.385412 474.473412L1084.235294 661.985882z",
        },
        {
          color: "#127136",
          d: "M542.117647 185.012706l271.058824 183.115294-270.968471 186.729412L271.058824 368.128z",
        },
        { color: "#1F813A", d: "M813.176471 368.128l-270.968471 186.729412L542.087529 1024l269.70353-181.398588z" },
        { color: "#2AA545", d: "M271.058824 368.128l270.998588 186.729412L542.117647 1024l-271.058823-183.055059z" },
      ],
    },
    accent: "#1AC686",
  },
  signIn: "user",
  sessionCookies: { token: "model_token", user: "model_user_id" },
  auth: [
    {
      slot: "default",
      scope: "user",
      fields: [{ name: "token", multiline: true }],
      legacyEndpoint: { path: "crealitycloud-session", method: "PATCH" },
    },
  ],
  modelNoun: "models",
  helpers: { grab: "recommended", flaresolverr: "none" },
  slicers: ["crealityprintlink"],
  capabilities: {
    collections: true,
    likes: true,
    profiles: true,
    paidModels: false,
    ownLists: "signIn",
    categoryIds: "number",
    trending: { kind: "recommended", moreUrl: "https://www.crealitycloud.com/", rank: 8 },
    adapted3mfs: ["bambu"],
    // Its own limits, found by trying: a longer title, a tenth picture or a 21st tag and it makes no model.
    publish: {
      titleMax: 60,
      tagsMax: 20,
      content: "profiles",
      profileTitleMax: 60,
      minPictures: 1,
      maxPictures: 9,
      profilePictures: 1,
      sources: ["original", "remix", "reupload"],
      visibilities: ["private", "public"],
    },
  },
  examples: {
    model: "https://www.crealitycloud.com/model-detail/example-model",
    list: "https://www.crealitycloud.com/collection/3d-model-collection-AbCdEf",
    browse: "https://www.crealitycloud.com/collection/…",
  },
  errorCodes: { session: "crealitycloud_session" },
  legacy: { lists: [{ path: "crealitycloud-list", idsField: "model_ids" }], profiles: "crealitycloud-profiles" },
  extension: { site: "optional", origins: ["*://*.crealitycloud.com/*"] },
} as const satisfies ProviderManifest;
