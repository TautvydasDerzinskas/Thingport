// GENERATED from providers/redpah/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// Its logo: the red elephant of its name, traced from the site's favicon, with the ear, eye and tusk cut out of it.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "redpah",
  name: "Redpah",
  order: 25,
  site: "https://redpah.com",
  docsSlug: "redpah",
  hosts: ["redpah.com"],
  credentialHosts: { "redpah-api": { exact: ["api.redpah.com"] } },
  // Its JSON API, which its pages call, and where its pictures and its download links' files are kept.
  endpoints: { api: "https://api.redpah.com/api", files: "https://s3.amazonaws.com" },
  brand: {
    logo: {
      viewBox: "0 0 44 44",
      color: "#B5262D",
      fillRule: "evenodd",
      path:
        "M26.98 1.96 22.65 4.44 21.18 5.47 19.59 7.13 18.94 8.07 18.39 9.08 17.72 10.75 17.28 12.21 16.9 14.11 16.75 " +
        "15.65 16.83 16.95 17.02 18.02 17.45 19.44 17.97 20.7 18.71 22.05 19.71 23.37 20.83 24.46 22.3 25.6 20.45 " +
        "23.56 19.29 21.72 18.8 20.58 18.4 19.37 18.12 18.01 18 16.86 18.06 15.52 18.26 14.12 19.01 11.43 19.56 10.1 " +
        "20.13 9.05 20.81 8.11 21.62 7.25 22.99 6.19 27.82 3.44 30.26 3.55 31.4 3.7 33 4.22 34.62 5.03 36.19 6 37.5 " +
        "7 38.73 8.22 40.01 9.79 41.01 11.31 41.99 13.18 42.67 14.88 43.27 16.89 43.73 19.18 43.97 21.49 44.02 23.76 " +
        "43.88 26.26 43.62 28.66 43.27 30.44 42.65 32.46 41.92 34.08 39.74 37.54 38.9 38.6 37.8 39.75 36.42 40.95 " +
        "35.2 41.8 33.95 42.39 32.94 42.64 32.14 42.69 31.2 42.6 30.64 42.34 30.1 41.9 30.14 40.8 30.28 40.27 31.47 " +
        "37.84 33.4 33.1 37 32.5 32.91 30.57 30 28.9 29.04 29.5 28.6 29.9 28.34 30.43 28.23 31.01 28.2 31.6 28.4 " +
        "32.7 30.6 32.8 30.5 34.1 30.26 35.15 28.9 39 28.5 40.5 25 40.6 21.6 40.5 21.42 37.08 21.19 36.04 20.86 " +
        "35.25 20.2 34.3 19.54 33.73 18.54 33.19 17.46 32.91 16.42 33.06 15.48 33.54 14.68 34.29 14.01 35.21 13.42 " +
        "36.47 13.15 37.49 13 40.5 9.8 40.6 6.6 40.5 5.34 39.29 4.36 37.61 2.52 33.05 0.76 29.52 0.39 28.23 0.1 " +
        "26.06 -0.01 24.02 0.02 20.99 0.14 18.98 0.36 17.49 0.75 15.79 1.33 14.06 1.96 12.58 2.81 11 3.79 9.51 4.76 " +
        "8.31 5.84 7.19 7.19 6.01 8.42 5.09 9.95 4.14 11.58 3.3 13.03 2.72 14.73 2.22 16.74 1.81 18.48 1.6 20.5 1.5 " +
        "22.57 1.56 24.5 1.75 27.4 2.5ZM32.25 21.5a1.15 1.15 0 1 0 2.3 0a1.15 1.15 0 1 0 -2.3 0Z",
    },
    accent: "#B5262D",
  },
  // Free models download for anyone; the user's likes, and the paid models they bought, need their sign-in.
  signIn: "userOptional",
  // A Laravel Sanctum token, which the site keeps in its pages' storage (`redpah_auth_token`), not in a cookie.
  auth: [{ slot: "default", scope: "user", fields: [{ name: "token" }] }],
  modelNoun: "models",
  helpers: { grab: "recommended", flaresolverr: "none" },
  capabilities: {
    collections: false,
    likes: true,
    profiles: false,
    paidModels: true,
    ownLists: "signIn",
    // Its ten categories, one to a model.
    categoryIds: "number",
    // Its free models, those most often taken first: its own "Most Purchased" sort with the Free price filter.
    trending: { kind: "popular", moreUrl: "https://redpah.com/?sort=most_purchased&price=free", rank: 24 },
  },
  examples: {
    model: "https://redpah.com/product/1234/phone-stand",
    list: "https://redpah.com/account/favorites",
    browse: "https://redpah.com/account/favorites",
  },
  errorCodes: { session: "redpah_session" },
  extension: { site: "optional", origins: ["*://redpah.com/*", "*://*.redpah.com/*"] },
} as const satisfies ProviderManifest;
