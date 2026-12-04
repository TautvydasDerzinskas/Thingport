// GENERATED from providers/makeronline/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// Its mark is black and white, the two diamonds of its logo, so the mark follows the theme.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "makeronline",
  name: "MakerOnline",
  order: 6,
  site: "https://www.makeronline.com",
  docsSlug: "makeronline",
  hosts: ["makeronline.com"],
  credentialHosts: {
    "makeronline-api": { exact: ["www.makeronline.com"] },
    "makeronline-site": { exact: ["makeronline.com", "www.makeronline.com"] },
  },
  brand: {
    logo: {
      viewBox: "0.15 -10.2 50 50",
      color: "currentColor",
      path: "M13.036 4.95V.25l11.99 11.988v4.701L13.035 4.951Zm11.99 12.296L12.917 5.14.812 17.246l12.106 12.106 12.107-12.106Zm24.452 0L37.371 5.14 25.265 17.246 37.37 29.352l12.107-12.106ZM12.807.25.817 12.238v4.701l11.99-11.988V.25Zm24.674 4.7V.25l11.99 11.988v4.701L37.48 4.951Zm-.23-4.7L25.263 12.238v4.701l11.99-11.988V.25Z",
      fillRule: "evenodd",
    },
    // Anycubic's blue: MakerOnline's own mark is black and white.
    accent: "#1F7AE0",
  },
  signIn: "userOptional",
  sessionCookies: { token: "mo_access_token" },
  auth: [
    {
      slot: "default",
      scope: "user",
      fields: [{ name: "token" }],
      legacyEndpoint: { path: "makeronline-session", method: "PATCH" },
    },
  ],
  modelNoun: "models",
  helpers: { grab: "required", flaresolverr: "none" },
  slicers: ["anycubicslicernext"],
  capabilities: {
    collections: true,
    likes: true,
    profiles: true,
    paidModels: false,
    ownLists: "signIn",
    categoryIds: "number",
    trending: { kind: "trending", moreUrl: "https://www.makeronline.com/", rank: 4 },
    adapted3mfs: ["bambu"],
    // As its upload page (/upload) takes a model: each tag up to 20 characters, a description, 1 to 20 pictures and one
    // for each print profile, and whether AI helped make it.
    publish: {
      titleMax: 100,
      content: "profiles",
      profileTitleMax: 100,
      profilePictures: 1,
      tagMax: 20,
      descriptionRequired: true,
      minPictures: 1,
      maxPictures: 20,
      sources: ["original", "remix"],
      aiGenerated: true,
      visibilities: ["draft", "private", "public"],
    },
  },
  examples: {
    model: "https://www.makeronline.com/en/model/Example-Model/123456.html",
    list: "https://www.makeronline.com/en/user/collectionDetail/…/123456.html",
    browse: "https://www.makeronline.com/en/user/collectionDetail/…/….html",
  },
  errorCodes: { needsGrab: "makeronline_grab" },
  legacy: { lists: [{ path: "makeronline-list", idsField: "model_ids" }] },
  extension: { site: "optional", origins: ["*://*.makeronline.com/*"] },
} as const satisfies ProviderManifest;
