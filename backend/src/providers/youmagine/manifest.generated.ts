// GENERATED from providers/youmagine/manifest.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// Its logo: a white "Y" over an underline, on its blue square. The square is the base path, so on a dark background it
// recedes and leaves the mark, as eufyMake's hexagon does.
import type { ProviderManifest } from "../_lib/types.generated";

export default {
  id: "youmagine",
  name: "YouMagine",
  order: 24,
  site: "https://youmagine.com",
  docsSlug: "youmagine",
  hosts: ["youmagine.com"],
  credentialHosts: { "youmagine-session": { exact: ["youmagine.com"] } },
  // Where a download link sends a signed-in user: the file on its storage, unsigned.
  endpoints: { files: "https://ym-uploads.nyc3.digitaloceanspaces.com" },
  brand: {
    logo: {
      color: "#164DB2",
      path: "M0 0H24V24H0Z",
      layers: [
        {
          d:
            "M6.92 5.15 L11.19 10.78 A1.08 1.08 0 0 0 12.91 9.47 L8.64 3.85 A1.08 1.08 0 0 0 6.92 5.15Z M15.35 3.86 " +
            "L11.18 9.48 A1.08 1.08 0 0 0 12.91 10.77 L17.08 5.14 A1.08 1.08 0 0 0 15.35 3.86Z M10.97 10.12 L10.97 " +
            "15.47 A1.08 1.08 0 0 0 13.12 15.47 L13.12 10.12 A1.08 1.08 0 0 0 10.97 10.12Z M6.23 20.65 L17.77 20.65 " +
            "A0.77 0.77 0 0 0 17.77 19.1 L6.23 19.1 A0.77 0.77 0 0 0 6.23 20.65Z",
          color: "#FFFFFF",
        },
      ],
    },
    accent: "#164DB2",
  },
  // Its designs are anyone's to read; their files, the free ones' too, go only to a signed-in user.
  signIn: "user",
  // Rails' cookie-stored session is the whole sign-in, issued anew with every answer; no remember-me cookie sits beside
  // it, even with "Remember me" ticked. A visitor gets one too.
  sessionCookies: { session: "youmagine_com_session_01" },
  auth: [{ slot: "default", scope: "user", fields: [{ name: "session", multiline: true }] }],
  modelNoun: "models",
  helpers: { grab: "recommended", flaresolverr: "none" },
  capabilities: {
    // The user's wishlist, their own to see. Its likes page lists none of them (2026-12-04), so they can't be read.
    collections: true,
    likes: false,
    profiles: false,
    paidModels: true,
    ownLists: "signIn",
    // Its RC categories and their subcategories, which its design pages name.
    categoryIds: "number",
    // The home page's "Featured designs", hand-picked by its team.
    trending: { kind: "featured", moreUrl: "https://youmagine.com/", rank: 23 },
  },
  examples: {
    model: "https://youmagine.com/designs/1c823618-3a51-458d-b509-2f42bd1fe6b6",
    list: "https://youmagine.com/wishlists",
    browse: "https://youmagine.com/wishlists",
  },
  errorCodes: { session: "youmagine_session" },
  extension: { site: "optional", origins: ["*://youmagine.com/*", "*://*.youmagine.com/*"] },
} as const satisfies ProviderManifest;
