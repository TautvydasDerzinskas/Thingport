// GENERATED from providers/_lib/types.ts by scripts/sync-providers.mjs. Don't edit it here:
// change providers/ and run npm run providers:sync.
// What a provider declares about itself. The generator (scripts/sync-providers.mjs) copies providers/ into the backend,
// frontend and extension, so nothing here may import from outside it. Manifests are pure data and import only types;
// a provider's urls.ts may use _lib/ too.

/** How much a provider leans on a helper: Thingport Grab or FlareSolverr. */
export type Need = "required" | "recommended" | "optional" | "none";

/** What Thingport needs before importing: nothing, the admin's instance key, each user's own sign-in, both, or a
 *  user's sign-in that only some things need. */
export type SignIn = "none" | "admin" | "user" | "adminUser" | "userOptional";

export type Logo = {
  /** Defaults to 0 0 24 24, Simple Icons' box. */
  viewBox?: string;
  /** A hex colour, or "currentColor" for a black-and-white mark that takes the text colour. */
  color: `#${string}` | "currentColor";
  path: string;
  fillRule?: "evenodd";
  /** Shapes in colours of their own, drawn after `path`; `fillRule` as on the mark itself, for one with holes. */
  layers?: readonly { d: string; color: `#${string}`; fillRule?: "evenodd" }[];
};

/** The regions a site can have beside its main one: a site of its own, with accounts of its own. */
export type RegionId = "cn";

/**
 * A region of a provider's site with accounts of its own, beside its main site: VoxelShare's China site. Its hosts,
 * credential hosts and Grab origins are the provider's too (the manifest's `hosts`, `credentialHosts` and
 * `extension.origins` list them); a region only tells code which site a link or a model is on. Models and lists read
 * from a region are kept under their id with the region in front (`cn-123`, _lib/regions.ts), so they're read from
 * there again, and the region's sign-in is the auth slot named after it.
 */
export type Region = {
  /** Stored in what's kept from it and sent by clients: never change it. */
  id: RegionId;
  /** As the app names it beside the main site, where it can't translate it: "China". */
  name: string;
  site: `https://${string}`;
  /** Its domains, subdomains included: some of the provider's `hosts`. */
  hosts: readonly string[];
  /** Its APIs and file hosts, by what they serve, as the provider's `endpoints` give the main site's. */
  endpoints?: Readonly<Record<string, `https://${string}`>>;
  /** Its own trending list, where it has one apart from the main site's: the page the panel's "more" opens. Which of
   *  them a user sees is the provider's backend's call (its trending's `region`). */
  trending?: { moreUrl: `https://${string}` };
};

export type ProviderManifest = {
  /** Stored in the database and sent by clients: never change it. */
  id: string;
  name: string;
  /** Where it comes in lists: the legacy three first, as everywhere in the docs. */
  order: number;
  site: string;
  /** The page under docs/providers/ on the website. */
  docsSlug: string;
  /** The provider's domains; their subdomains count too. Its regions' are among them. */
  hosts: readonly string[];
  /** Its site's regions beside its main one, each with accounts of its own; none for most. */
  regions?: readonly Region[];
  /** Exact hosts allowed to receive each kind of this provider's credentials. */
  credentialHosts?: Readonly<Record<string, { exact: readonly string[] }>>;
  /** Its APIs and file hosts, by what they serve, for every package that calls them. */
  endpoints?: Readonly<Record<string, `https://${string}`>>;
  /** `accent`: its own colour for what's drawn in its manner, such as its name chip and its collections' tiles in the
   *  sync dialog. */
  brand: { logo: Logo; accent: `#${string}` };
  /** The site's own word for what it holds, as the sync dialog counts it. */
  modelNoun: "models" | "things" | "objects";
  /** Links to show as examples: a model's, a list's, and the pattern of a list the sync dialog can follow. */
  examples: { model: string; list: string; browse: string };
  signIn: SignIn;
  /** The site's cookies a sign-in is kept in, by what they hold: Grab reads them, the backend picks them out of a
   *  pasted Cookie header. */
  sessionCookies?: Readonly<Record<string, string>>;
  /** The credentials Thingport keeps for it, connected in Configuration → Providers; for Printables, only the one
   *  publishing needs. */
  auth: readonly AuthSlot[];
  helpers: { grab: Need; flaresolverr: Need };
  /** Browser fallback entry points. Exact HTTPS hosts only; browser redirects/subrequests remain outside
   * Thingport's per-hop guard. Credential permissions are scoped to each declared route. */
  solverRoutes?: readonly {
    host: string;
    path: RegExp;
    query: readonly string[];
    /** Permit encoded spaces only in this pathname segment (zero-based, excluding the leading slash). */
    encodedSpaceSegment?: number;
    credentials?: { query?: readonly string[]; cookies?: true };
  }[];
  /** Exact HTTPS origins where Cloudflare rejects Node's TLS handshake. Requests to these origins use impit;
   *  keep the list here so each provider owns its transport exceptions. */
  browserFetchOrigins?: readonly `https://${string}`[];
  /** Those of browserFetchOrigins that turn Chrome's handshake away but take Firefox's: impit sends Firefox's there. */
  browserFetchFirefoxOrigins?: readonly `https://${string}`[];
  capabilities: {
    collections: boolean;
    likes: boolean;
    profiles: boolean;
    paidModels: boolean;
    /** How the sync dialog finds the user's own lists: their sign-in says who they are, or they give a username. */
    ownLists: "signIn" | "username";
    /** What a category is given as this site's ids: numbers, or paths ("Parent/Child") where it has none (Thangs).
     *  "none" where its models don't say their category (Pinshape): its imports bring none, so there's nothing to map. */
    categoryIds: "number" | "path" | "none";
    /** The list the dashboard's trending panel shows: its trending one, or the popular, featured or recommended one
     *  standing in where it has none, and that list's page on the site. `rank` is its place among the panel's
     *  providers. False for a provider with no such list. */
    trending: false | { kind: "trending" | "popular" | "featured" | "recommended"; moreUrl: string; rank: number };
    /** Its lists import only through Thingport Grab, on their own pages, which paces itself against the site's
     *  limits; the import box turns them away. */
    listImport?: "grab";
    /** Turned on from the app, a sync brings only models added from then on, not what the list holds already. */
    syncsNewOnly?: true;
    /** A model with no print profiles downloads by its link as a zip of its raw files, which an import unpacks. */
    rawFilesZip?: true;
    /** The kinds of 3MF its models come as, which Grab's Download adapted offers copies of for other slicers and
     *  printers: "bambu" Bambu Studio projects, "prusa" PrusaSlicer projects, "plain" plain 3MFs with colours. */
    adapted3mfs?: readonly ("bambu" | "prusa" | "plain")[];
    /** Models can be published to it from Thingport, under these rules, which the publish wizard checks before
     *  anything is sent (docs/PROVIDER_DEVELOPMENT.md, Publishing). */
    publish?: PublishRules;
  };
  /** The slicers whose users the sync dialog shows this site to first: its printer maker's own, by the ids in the
   *  app's slicer setting (frontend/src/constants/settingsOptions.ts). */
  slicers?: readonly string[];
  /** The codes of the errors the API answers with, which clients act on: never change them. `session` when the
   *  sign-in is missing or turned down, `downloadLimit` when the account's daily downloads are used up, `needsGrab`
   *  when only Grab can fetch the files, or read the model, on the site's own page. */
  errorCodes: { session?: string; downloadLimit?: string; needsGrab?: string };
  /** The endpoints it had before the generic /import/<id>/list and /profiles ones, kept as aliases of them for
   *  clients that still call them: never change them. Providers added since have none. */
  legacy?: {
    /** `/import/<path>/entries` and `/import/<path>`, for the kinds of list given (any when left out), the picked
     *  models' ids in `idsField`. */
    lists: readonly { path: string; kinds?: readonly ListKind[]; idsField: LegacyIdsField }[];
    /** `/import/<profiles>`. */
    profiles?: string;
  };
  extension: {
    /** "builtin" sites are in Grab's manifest.json, "optional" ones are asked for when the user turns them on. New
     *  providers are always optional: changing the built-in set makes browsers disable Grab until it's approved. */
    site: "builtin" | "optional";
    origins: readonly string[];
    /** A built-in site whose cookies Grab reads: chrome.cookies needs its origins as host permissions, which a
     *  content script's matches don't count as. Optional sites' come with their granted access. */
    cookies?: true;
  };
};

/** What a site asks of a model published to it. */
export type PublishRules = {
  /** Characters a model's title may have. */
  titleMax: number;
  /** A short line beside the title, and the characters it may have, on a site that has one. */
  summaryMax?: number;
  /** What of the model goes: "profiles" its 3MFs, each a print profile on the site (MakerWorld), or "files" its files
   *  as they are, in their folders (Printables). */
  content: "profiles" | "files";
  /** Characters a print profile's title may have, and pictures each needs (a photo of it printed), for "profiles". */
  profileTitleMax?: number;
  profilePictures?: number;
  /** Tags a model may have, where the site limits them: more and it's refused, none dropped. */
  tagsMax?: number;
  /** Characters a tag may have, where the site takes fewer than the 100 Thingport does: a longer one is refused. */
  tagMax?: number;
  /** The site keeps only tags it has already, which its form picks from: a model's tags go where one of its has the same
   *  name, and the rest are left out, as the wizard says. */
  listedTagsOnly?: true;
  /** The site won't publish a model without a description. */
  descriptionRequired?: true;
  /** Characters a description may have, where the site takes fewer than the 100,000 Thingport does, counted as the site
   *  gets it (descriptionAs): a longer one is refused. */
  descriptionMax?: number;
  /** How the site gets a description, which descriptionMax counts it as: "html" its text as a browser reads it,
   *  "markdown" or "text" (plain, each link's address written out) as written. Absent, it's counted as typed. */
  descriptionAs?: "html" | "markdown" | "text";
  /** Pictures of the model it needs at least and takes at most. */
  minPictures: number;
  maxPictures: number;
  /** Whose the model is: "original" its publisher's own, "remix" changed from another, "reupload" another's posted
   *  as it is with credit. A remix and a reupload name the page they're of. */
  sources: readonly ("original" | "remix" | "reupload")[];
  /** A remix says what it changed in a field of its own, not in its description. */
  remixNote?: true;
  /** The site asks whether the model was made with AI, and won't publish it unanswered. */
  aiGenerated?: true;
  /** How it's sent: "draft" left on the site to finish there, "private" seen only by its publisher, "public" for
   *  everyone, which the site may review first. */
  visibilities: readonly ("draft" | "private" | "public")[];
};

/** One field of a credential's connect form, by the name the API takes it under. */
export type AuthField = { name: string; secret?: boolean; multiline?: boolean };

export type AuthSlot = {
  /** "default" is the one its tile connects. Others: Cults3D's "browser" sign-in its downloads need besides its API
   *  key, MyMiniFactory's "instance" API key beside each user's sign-in, and a region's own sign-in, named after it
   *  (VoxelShare's "cn"), which the tile connects too. "publish" is Printables' sign-in, which Thingport Grab sends:
   *  named for publishing, which needed it first, it's what its files need now too, and its tile connects it (the
   *  frontend's PROVIDER_UI). Thingiverse's is each user's own app sign-in, which its imports also fall back to while
   *  an admin has set no App Token. */
  slot: "default" | "browser" | "instance" | "publish" | RegionId;
  /** One credential for the whole instance, which only an admin sets, or each user's own. */
  scope: "instance" | "user";
  fields: readonly AuthField[];
  /** `/settings/<path>`, which it had before /providers/<id>/connection, kept as an alias: never change it. `noGet`
   *  where it had no GET, its state coming with the default slot's. */
  legacyEndpoint?: { path: string; method: "POST" | "PATCH"; noGet?: true };
};

export type ListKind = "collection" | "likes" | "bookmarks";

export type LegacyIdsField = "design_ids" | "thing_ids" | "object_ids" | "model_ids";

/** A model page, by the id Thingport keeps for it and the print profile the link names, if any. */
export type ModelLink = { externalId: string; requestedProfileId: string | null };

/** A list a sync can follow: `externalId` is what it's kept by, `url` its canonical page. `likesOf` names whose likes
 *  they are, where the page belongs to a user other than the signed-in one can be. */
export type ListLink = { kind: ListKind; externalId: string; url: string; likesOf?: string };

/** How a provider's links are read and written, the same in the backend, the app and Grab. */
export type ProviderUrls = {
  /** Whether a host is the site's, as its links are read. */
  isHost(hostname: string): boolean;
  parseModel(url: string): ModelLink | null;
  parseList(url: string): ListLink | null;
  /** The page of a model by its id. */
  modelUrl(externalId: string): string;
  /** A creator's page by the id Thingport keeps for them, where the links their profile gives can't stand in for it
   *  (MakerWorld's are their bio's). */
  authorUrl?(externalId: string): string;
  /** A creator's page on the site, where `authorUrl` can't build one: tells it apart from the site's other pages
   *  (models, collections) among the links a creator has. */
  isAuthorUrl?(url: string): boolean;
};

/** What the docs say of a provider beyond what its manifest shows (docs/PROVIDER_SETUP.md and the website, written by
 *  scripts/sync-providers.mjs): <id>/docs.ts, read by the generator alone -- only `about` reaches the packages, as
 *  index.generated.ts's ABOUT. */
export type ProviderDocs = {
  /** Its line in the providers page's list, after its name: what it needs, in short. */
  summary: string;
  /** The site itself in two or three sentences: who runs it, where it came from, what it's known for -- not what
   *  Thingport does with it. Shown where a provider is introduced rather than listed, as in Grab's popup for the site
   *  you're on, so the generator holds it to ABOUT_MAX_CHARS. */
  about: string;
  /** Its page's description on the website. */
  description: string;
  /** What sets it apart from the others once it's in Thingport: a title and a sentence or two of plain text, shown on
   *  its page on the website, so the generator holds them to HIGHLIGHT_MAX_CHARS (48 and 220 characters). `link` is
   *  the docs page that says more, by its slug on the website with an optional #anchor, as in
   *  "grab#makeronline-files-only-through-grab". */
  highlight: { title: string; text: string; link?: string };
  /** The comparison table's Sign-in cell. */
  signIn: string;
  /** The Collections cell, where the site calls its lists something else. */
  collections?: string;
  /** A footnote to the table, marked on the cells it qualifies. */
  note?: { text: string; on: readonly ("grab" | "likes")[] };
};
