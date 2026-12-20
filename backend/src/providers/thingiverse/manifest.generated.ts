// GENERATED from providers/thingiverse/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "thingiverse",
  name: "Thingiverse",
  order: 3,
  site: "https://www.thingiverse.com",
  docsSlug: "thingiverse",
  hosts: ["thingiverse.com"],
  credentialHosts: { "thingiverse-api": { exact: ["api.thingiverse.com"] } },
  // `site`: the API thingiverse.com's own pages call, which turns away anything but a browser on them.
  endpoints: {
    api: "https://api.thingiverse.com",
    site: "https://www.thingiverse.com/api",
    files: "https://cdn.thingiverse.com",
  },
  brand: {
    logo: {
      color: "#248BFB",
      path: "M11.955.005C5.425-.152-.091 5.485.007 11.805c-.235 6.756 5.537 12.25 12.052 12.196C18.621 23.9 23.912 18.595 24 12.03 24.031 5.483 18.505-.18 11.955.005zm-.047 1.701a10.276 10.276 0 0 1 7.36 17.529 10.275 10.275 0 0 1-17.556-7.287C1.71 6.308 6.268 1.728 11.907 1.706zm-5.55 4.781c-.322 0-.358.033-.358.361v2.248c0 .351.04.391.398.391h3.823c.274 0 .274.004.274.265v9.736a.176.176 0 0 0 .051.146c.04.038.093.059.148.053h2.555c.247-.003.283-.035.283-.28v-9.32c0-.124.004-.239 0-.39s.055-.21.218-.21h3.9c.319.004.35-.032.35-.344V6.855c0-.34-.024-.363-.37-.363h-5.626z",
    },
    accent: "#5575FE",
  },
  signIn: "admin",
  auth: [
    {
      slot: "default",
      scope: "instance",
      fields: [{ name: "access_token" }],
      legacyEndpoint: { path: "thingiverse", method: "POST" },
    },
    // Each user's own: a token from their own Thingiverse app, which publishing needs and imports fall back to.
    { slot: "publish", scope: "user", fields: [{ name: "token", secret: true }] },
  ],
  modelNoun: "things",
  helpers: { grab: "optional", flaresolverr: "recommended" },
  solverRoutes: [
    {
      host: "api.thingiverse.com",
      path: /^\/(?:things\/\d+(?:\/categories)?|users\/[\w.%-]+(?:\/likes|\/collections)?|collections\/\d+(?:\/things)?|popular)$/,
      query: ["page", "per_page"],
      credentials: { query: ["access_token"] },
    },
    { host: "www.thingiverse.com", path: /^\/thing:\d+\/?$/, query: [] },
  ],
  browserFetchOrigins: [
    "https://thingiverse.com",
    "https://www.thingiverse.com",
    "https://api.thingiverse.com",
    "https://cdn.thingiverse.com",
  ],
  // Since December 2026 its CDN answers Chrome's handshake with 403 "Not Found" for every file.
  browserFetchFirefoxOrigins: ["https://cdn.thingiverse.com"],
  slicers: ["cura"],
  capabilities: {
    collections: true,
    likes: true,
    profiles: false,
    paidModels: false,
    ownLists: "username",
    categoryIds: "number",
    trending: { kind: "popular", moreUrl: "https://www.thingiverse.com/search?sort=popular&type=things", rank: 5 },
    // With each user's own sign-in. It cuts a title at 255 characters and kept 100 tags of 100 characters; it won't
    // publish a Thing without a description. It has no reuploads, and no remix of another site's page: that's credited
    // in the description. Thingport's own cap on pictures.
    publish: {
      titleMax: 255,
      content: "files",
      descriptionRequired: true,
      minPictures: 1,
      maxPictures: 20,
      sources: ["original", "remix"],
      visibilities: ["draft", "public"],
    },
  },
  examples: {
    model: "https://www.thingiverse.com/thing:1234567",
    list: "https://www.thingiverse.com/username/collections/12345-example-collection",
    browse: "https://www.thingiverse.com/…/collections/…",
  },
  // An NSFW Thing the instance's reads aren't shown, which Grab reads in the user's tab.
  errorCodes: { needsGrab: "thingiverse_nsfw" },
  legacy: {
    lists: [
      { path: "thingiverse-likes", kinds: ["likes"], idsField: "thing_ids" },
      { path: "thingiverse-collection", kinds: ["collection"], idsField: "thing_ids" },
    ],
  },
  extension: { site: "builtin", origins: ["*://*.thingiverse.com/*"] },
} as const satisfies ProviderManifest;
