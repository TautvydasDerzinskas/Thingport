# Provider development

How a provider (a model site Thingport imports from) is built, what the existing ones do about each site's quirks,
and the steps to add one. How users set them up is in [PROVIDER_SETUP.md](PROVIDER_SETUP.md).

## How a provider is put together

Everything a provider does of its own lives in four folders:

| Folder                          | What's in it                                                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `providers/<id>/`               | `manifest.ts` (what it is, typed by `providers/_lib/types.ts`), `urls.ts` (its links, read and written the same in all three packages) with `urls.fixtures.json`, `docs.ts` |
| `backend/src/providers/<id>/`   | `api.ts`, `index.ts` (import, lists, trending, details), `session.ts` and `connection.ts` for a sign-in, `browse.ts`, `sync.ts`, `categories.json`                          |
| `frontend/src/providers/<id>/`  | `CollectionTile.tsx`, and only what the generic UI can't do                                                                                                                 |
| `extension/src/providers/<id>/` | What Grab does on its pages: `content.ts`, `session.ts`, and anything else of its own                                                                                       |

Shared code reaches a provider only through the tables that wire providers in:

- **Backend:** `PROVIDERS` in `backend/src/providers/registry.ts` (`ProviderBackend`), and routes of its own in
  `providers/routes.ts`, with `providerBodyLimits` there for a route whose body outgrows the global JSON parser's
  100 kB (OwlCAD's exports).
- **App:** `COLLECTION_TILES` in `frontend/src/providers/collectionTiles.ts`, and `PROVIDER_UI` in `overrides.ts`.
- **Grab:** `CONTENT_MODULES` (`content.ts`), `SESSION_SOURCES` (`sessions.ts`), `CAPTURE` (`accounts.ts`) and
  `PROVIDER_HANDLERS` and the event hooks (`background.ts`), all in `extension/src/providers/`.

Where shared code still has to name a provider, a comment there says why, and the top of the provider's backend
`index.ts` lists every such place in all three packages. Keep that list current.

### Generated files

`npm run providers:sync` (`scripts/sync-providers.mjs`) writes these. The pre-commit hook runs it, and CI fails when
they're out of date (`npm run providers:check`). Never edit them by hand:

- In each of `backend/`, `frontend/` and `extension/`: `src/providers/<id>/manifest.generated.ts` and
  `urls.generated.ts`, `src/providers/_lib/*.generated.ts`, and `src/providers/index.generated.ts` (`PROVIDER_IDS`,
  `MANIFESTS`, `ABOUT`, `URLS`, `TRENDING_PROVIDER_IDS`).
- `docs/assets/providers/<docsSlug>.svg`, the docs logo, drawn from the manifest's logo.
- The list and the comparison table in `docs/PROVIDER_SETUP.md`, between its `<!-- providers:… -->` markers.
- The bug form's Provider options (`.github/ISSUE_TEMPLATE/bug_report.yml`) and a `provider: <name>` label for each in
  `.github/labels.yml`, between their `# providers:…` comments. The website's "Report a problem" links fill the form
  in, and `.github/workflows/issue-provider-label.yml` labels an issue by its answer, which lists it under Known
  problems on the provider's page.
- `web/src/lib/providers.generated.mjs`, the website's provider page entries (`PROVIDER_DOCS`), what each page shows
  besides its Markdown -- its brand accent, its highlight and the facts its links to feature pages are chosen by
  (`PROVIDER_PAGES`) -- and the comparison table at the foot of each (`PROVIDER_COMPARISON`), from the same data as
  `docs/PROVIDER_SETUP.md`'s table.

The generator also checks the manifests. It fails when two providers share an `order` or a trending `rank`, when the
set of built-in Grab sites changes, when an optional site asks for cookies in its manifest, when a `docs.ts`
`about` runs past 240 characters or its `highlight` is missing, too long or links oddly, and when a manifest names
a slicer the app's slicer setting doesn't list (`SLICER_OPTIONS` in `frontend/src/constants/settingsOptions.ts`, which
names them on the website too).

### Storage

A provider needs no column and no migration:

- **Sign-ins:** each user's sign-in and who they are on the site are a `ProviderConnection` row per user, provider
  and auth slot (a region's sign-in is the slot named after it, below). Read and write them through
  `backend/src/providers/connections.ts`. What the `secret` JSON holds is up to the provider's `session.ts`.
- **Instance credentials:** an admin's key is a `Setting` row (Thingiverse's `token.ts`, MyMiniFactory's
  `apiKey.ts`).
- **Category ids:** the site's ids for the starter categories are `backend/src/providers/<id>/categories.json`,
  keyed by path (`"Parent/Child"`). New users' categories get them, and so do existing users' starter categories,
  once, at the first startup after the provider is added (`seedProviderCategoryIds` in
  `services/categorySiteIds.ts`).

A table of the provider's own is the exception, and it goes in `schema.prisma`: Printables' `ProviderListing`, and
`GrabImport`, the imports waiting for Grab, which MakerOnline, OwlCAD and MakerWorld share, told apart by its
`provider`.

### Regions: a second site with its own accounts

A site that runs a second site for one country, with the same pages but its own API, uploads and accounts
(VoxelShare's www.voxelshare.cn, Snapmaker Space's space.snapmaker.cn), is a region of the same provider, not a provider
of its own:

- **Manifest:** `regions` lists each, with its `id` (stored, so it never changes), `name`, `site`, `hosts` (among the
  provider's own), `endpoints`, and `trending.moreUrl` where it has a trending list of its own. Its sign-in is a user
  auth slot named after it (`{ slot: "cn", scope: "user", ... }`), and its origins go in `extension.origins` beside the
  main site's. The generator fails a region whose hosts or site aren't the provider's, or that has no such slot.
- **Ids:** what's read from a region is kept as `<region>-<id>` (`regionalId` and `splitRegionalId`,
  `providers/_lib/regions.ts`), so a print's link (`modelUrl`) and every later read go back to that site; the main
  site's stay as they are. Authors too, as a region's accounts are its own. `urls.ts` reads either site's links and
  writes each id's back to its own. The same model from both sites is two models, as a print keeps only its provider
  and id.
- **Backend:** the provider's own code splits the id and reads that site's API with that site's sign-in; a sourced
  import's `requireAuth` gets the model's id for that. Its trending's `region(userId)` picks which site's list a user
  sees; each is kept apart, with its own "more" link. Its `ownedPrinters` asks every site signed in to.
- **App:** one tile in Configuration → Providers, connected by any site's sign-in (`signInStatus` in
  `frontend/src/providers/overrides.ts`). Its connect form switches between the sites, and its menu offers the ones
  not connected yet. Each region needs `connect.<region>.steps` and `.placeholder`, and `status.<region>.expired` and
  `.expiredStatus`, under `providers.<id>`. A region added to a site Grab already ran on needs a step saying how those
  who allowed Grab there before allow the region too: the browser's site access, as Grab has no popup control for it.
- **Grab:** the region's sign-in is `SESSION_SOURCES["<id>:<region>"]`, with its `slot`; a page sends the region it's
  on (`regionOfHost`) with `SYNC_PROVIDER_SESSION`. Turning the site on asks for the region's origins too, but the site
  counts as on with its main site's alone (`shared/optionalSites.ts`), so a region added in an update doesn't switch
  the site off for those who allowed it before; Grab runs in the region once its origins are allowed as well.

## Strategies the existing providers use

Sites differ most in four things: how the backend reaches them, how a sign-in is kept, where files come from, and
how lists are read. When a new site resembles one of these, copy that provider's approach.

### Reaching the site

| Approach                                          | Providers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Official API with an instance key                 | Thingiverse (an admin's App Token, else the user's own OAuth token), MyMiniFactory (an admin's API key as `?key=`)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Official API with the user's key                  | Cults3D's GraphQL API (nickname + API key) for models, likes, printlists and orders, though never files                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Public GraphQL API, no sign-in                    | Printables (`api.printables.com` answers unauthenticated, unlike the Cloudflare-gated site, except for files' download links: signed out, those need a Cloudflare Turnstile token only a browser makes, so imports send the user's sign-in)                                                                                                                                                                                                                                                                                                    |
| The site's own private API (what its pages call)  | Snapmaker, MakerOnline, Creality Cloud, NexPrint, Thangs, eufyMake, Makerables, GrabCAD, Meshy, QIDI Maker, VoxelShare, Redpah. Most wrap answers in a `code` of their own, so check that, not the HTTP status; GrabCAD's and Redpah's answer with plain statuses, a GrabCAD visitor's `/members/me` with a 204. Creality Cloud refuses any call without its full set of `__cxy_*` headers; QIDI Maker any without its `X-*` ones, a timestamp within a minute of its clock (each answer gives its time) and a nonce it hasn't seen among them |
| Model pages plus the maker's cloud API            | MakerWorld (page data, and `api.bambulab.com` with the user's cookie)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Its pages' HTML, rendered on the server           | Pinshape, Toymakr3D, 3DExport and YouMagine, read with cheerio. Pinshape's own calls answer with more HTML (`{success, html, pagination}`), 3DExport's with that HTML inside JSON, and their redirects are their answers: Pinshape's `/index` for a missing model, `/auth/login` for a refused sign-in; Toymakr3D's `/login` for one; Toymakr3D's and 3DExport's canonical page for a link whose name is wrong                                                                                                                                 |
| Its pages' data, as the JSON they hold or ask for | CGTrader: its listings answer JSON to a page's own script, a model page hands its React components their data as `data-react-props`, and `/products/<slug>.js`, the script the page loads to learn who's looking, says whether the user bought the model. Its redirect to `/not_found` is its 404                                                                                                                                                                                                                                              |
| A Firebase app's public endpoints                 | OwlCAD: its gallery is a Firestore collection read over REST, its library parts are Firebase Storage objects, and its one call is a Cloud Function, all answering without a sign-in. Firestore answers a document that isn't there with 403, not 404                                                                                                                                                                                                                                                                                           |

**Cloudflare:**

- `browserFetchOrigins` in the manifest lists the exact HTTPS origins that need a browser's TLS handshake
  (`backend/src/utils/browserFetch.ts`). Include every affected origin, including CDN and download hosts, as with
  Thingiverse, MyMiniFactory and Thangs. Headers and cookies don't help where Cloudflare distinguishes the handshake.
  It's Chrome's, except for the origins in `browserFetchFirefoxOrigins`, which get Firefox 128's: Thingiverse's CDN
  turns Chrome's away. When a host starts refusing files, try each of impit's browsers against it before anything else.
- FlareSolverr is a fallback for declared pages and API reads (`services/flaresolverr.ts`). A manifest's
  `solverRoutes` owns exact hosts, anchored path patterns, allowed query names and route-specific `credentials`
  (`query` names or `cookies: true`). Only those HTTPS destinations may enter the solver; ordinary query fields
  cannot carry credentials. Callers cannot override this policy. API tokens belong on API routes only.
  `encodedSpaceSegment` permits `%20` in a single pathname segment where needed for usernames; encoded delimiters,
  controls and double encoding remain rejected.
  `helpers.flaresolverr` describes the provider's recommendation. Configuring the global solver URL enables
  fallback for all declared routes; clearing it disables every solve, including warm page-proxy cache requests.
  Thingiverse and MyMiniFactory still try guarded direct transport first and solve a 429, a declared Cloudflare
  challenge, or a non-JSON 403 from Cloudflare. A 401 rejects either provider's instance credential; a JSON 403
  rejects Thingiverse's App Token, while MyMiniFactory also uses 403 for nonpublic resources and leaves it as an
  inaccessible resource. An unsolved Cloudflare HTML 403 is a block, not proof of a rejected credential.
- Solver navigation can redirect or load third parties outside Thingport's per-hop destination guard. A declaration
  permits credential exposure to the configured solver and potentially its logs; it does not constrain the browser's
  later requests. Document that trust requirement and recommend a private, isolated solver. Binary downloads,
  authenticated Cults3D calls and MakerWorld's `api.bambulab.com` cloud API are unsupported; Cults3D's declaration is
  for public pages only. Regenerate all manifest copies with `npm run providers:sync`.
- Creality Cloud only needs a browser's User-Agent. So does GrabCAD's CloudFront, which turns away a request without
  one, its pictures and files included; the import pipeline's own downloads send one.
- Cults3D's site gets past no challenge at all. Its downloads use the browser's own `cf_clearance`, sent with the
  User-Agent it was issued to and from the browser's IP address, which Grab hands over.

**AWS WAF:** CGTrader's bot check is AWS's, which challenges with a 202 and `x-amzn-waf-action` rather than a
Cloudflare page. A browser passing it gets an `aws-waf-token` cookie, which, unlike Cloudflare's clearance, isn't tied
to the browser or its address, so the backend sends one with every request: the browser's, which Grab hands over with
the sign-in, or one FlareSolverr's browser got by running the challenge (`cookiesViaFlaresolverr`, which waits for its
script, as FlareSolverr doesn't know to). A challenge is answered once with a fresh one (`cgtrader/waf.ts`). Meshy's
guards its pages but not the API its provider reads, so it only sends the browser's token along when Grab hands one over.

### Keeping a sign-in

`signIn` and `auth` in the manifest declare what's needed, and the provider's `session.ts` keeps it:

| Provider       | What's kept                                                                      | How it stays valid                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Printables     | Its two-hour `auth.access_token` cookie (`publish` slot): files, publishing      | **Only the browser renews it**, by Printables' own session: Grab sends each new one, and while a publish waits or an import failed for one (`wanted`), renews it on printables.com. Private lists and likes come from Grab (below) |
| Thingiverse    | An admin's App Token, else each user's own OAuth token (`publish` slot)          | Set once in Settings, checked by `instanceHealth`; the user's is an implicit grant to their own app, which Grab lifts from the callback's `#access_token=` for a `state` that user started (`account.ts`), or pasted               |
| MyMiniFactory  | An admin's API key, plus each user's `PHPSESSID` for paid models                 | The user's session is pasted, or sent by Grab                                                                                                                                                                                      |
| MakerWorld     | The user's cookie                                                                | Grab sends it. A turned-down cookie is marked rejected until a new or re-verified one arrives                                                                                                                                      |
| Snapmaker      | A day-long access token                                                          | **Only Grab renews it.** Refresh tokens are single-use and sign the old holder out, so the backend never refreshes                                                                                                                 |
| MakerOnline    | A JWT good for about 90 days, needed only for likes and own lists                | Grab sends each new one                                                                                                                                                                                                            |
| Creality Cloud | `model_token` + `model_user_id`, set for 7 days                                  | Grab sends each new pair. The expiry is kept only for display, since the token may outlive the cookie                                                                                                                              |
| NexPrint       | `auth_token`, sent as a Bearer token                                             | The site refreshes it as it's used, and Grab sends each new one                                                                                                                                                                    |
| Thangs         | A 7-day access token and a refresh token good for about a year                   | **The backend renews it itself**, a little before expiry, since the refresh token survives use                                                                                                                                     |
| Cults3D        | API key (`default` slot) and the browser's session + clearance (`browser` slot)  | The 20-day session slides with use, the backend's own use included                                                                                                                                                                 |
| eufyMake       | The auth token and user id the site keeps in page storage as `mk-userinfo`       | Grab reads it from an open site tab and sends each new one. Only the likes need it, with the id's MD5 as `Gtoken`                                                                                                                  |
| Pinshape       | Flask-Login's year-long `remember_token`, and the `session` cookie               | Grab sends each new pair, only from a signed-in page: a visitor gets a `session` cookie too                                                                                                                                        |
| Toymakr3D      | Laravel's session cookie and its `remember_web_…` one beside it                  | Grab sends each new pair, only from a signed-in page: a visitor gets a session cookie too                                                                                                                                          |
| Makerables     | Auth0's `__session` cookie, split across `__session__0`, `__session__1`, …       | Grab sends each new set; the backend turns it into the Bearer token the API takes, as the site's own pages do                                                                                                                      |
| CGTrader       | Rails' `_cgtrader_session_id`, and the browser's `aws-waf-token` beside it       | Grab sends each new pair, only while the browser has the signed-in `user_id` cookie: a visitor gets a session too                                                                                                                  |
| GrabCAD        | Rails' `_grabcad_session`, with no remember-me cookie beside it                  | Grab sends each new one, only from a signed-in page. It lasts two days from its last use, Thingport's included                                                                                                                     |
| OwlCAD         | Nothing                                                                          | Its gallery, its files and its one call all answer without a sign-in                                                                                                                                                               |
| Meshy          | Supabase's 15-minute access token and the refresh token in `sb-auth-auth-token`  | **The backend renews it itself**, saving each rotated refresh token before using it, only while it's the one stored                                                                                                                |
| 3DExport       | Its ten-year remember-me pair, `nm_userid` and `nm_hash`                         | Any request turns it into a session of its own; signing out anywhere revokes the hash, which the site then clears                                                                                                                  |
| QIDI Maker     | Its 90-day `token` cookie, out of reach of the page's scripts                    | Grab reads it from the browser's cookies and sends each new one; its CSRF pair only has to match, so it's made up                                                                                                                  |
| VoxelShare     | Its 31-day `token` cookie, a JWT its pages send as a Bearer token                | Grab sends each new one the site renews; its refresh token is never used, as whether a renewal signs out is unknown                                                                                                                |
| YouMagine      | Rails' cookie-stored `youmagine_com_session_01`, no remember-me cookie beside it | Issued anew with every answer, and Grab sends each new one, only from a signed-in page; old copies keep working, even after signing out, but the newest is kept                                                                    |
| Redpah         | Laravel Sanctum's `redpah_auth_token` in page storage, sent as a Bearer token    | Grab reads it from an open site tab and sends each new one. Only likes and bought models need it; one turned down is marked and free imports go on without it                                                                      |

Rules of thumb:

- Never refresh a token the site treats as single-use.
- Keep an expiry only for display unless the site really stops accepting the token then (`honoursExpiry` in
  `connections.ts`, used by Snapmaker and MakerOnline).
- Accept a pasted Cookie header as well as a bare value. `manifest.sessionCookies` names the cookies to pick out,
  and Grab reads the same ones.
- Grab's sign-out (a session source's `signedOut`) carries `signed_out_of`, the value of the sign-in it last sent. A
  connection with a `signOut` clears only while that's still the one stored, so a sign-in pasted in Thingport since
  stays (3DExport's); without one, the sign-out goes to `save` and clears whatever is there.

### Getting files

- **The shared pipeline** (`sourcedImport` in the registry: `requireAuth`, `resolveModel`, `mapError`, …) covers
  most providers. The provider resolves a model to its files and the pipeline does the rest.
- **Generator scripts** come along with a model's files. Choose what to download with `kit.isImportableFile`: any file
  a plate takes, and a `.scad` script, which is kept beside the model as a supporting file so it can be generated
  again. `kit.isModelFile` says only what may become a plate, so filtering by it drops the scripts. Where the site says
  a model's creator kept its script back, report it in `meta.parametricSource` with `withheld: true`, as MakerWorld
  does for a design whose `.scad` files are all `protected`: the model then shows "Script not shared" rather than
  looking as if Thingport lost the script.
- **Folders**: where the site keeps a model's files in folders, set each file's `folder` on the `NewPlateInput` it
  gives back (levels joined by "/"), as Printables (`stls { folder }`), GrabCAD (`folder_path`), MyMiniFactory (an
  archive's paths) and PIXUP (its variants and file groups) do; an archive's own folders (a zip's, or a tar's:
  `.tar`, `.tar.gz`, `.tgz`, read by `utils/archiveReader.ts`) are kept by `kit.downloadSignedFile` already, so join a file's folder to theirs (`joinFolders`). Anything a source says is cleaned by
  `normalizeFolder` (`utils/fileFolder.ts`), and the folders every file of a model shares are dropped. A file's name is
  then unique within its folder, not the model.
- **A site's other files** (instructions, documents, drawings, pictures not in its gallery, archives that don't hold the
  design) are only offered: `kit.offerFiles([{ name, url, size?, folder? }])`, with the size the site lists where it
  lists one. The import decides what's kept (`import/siteFiles.ts`): by the kind table's `fromSite` (a catalogue site's,
  one in `SITE_FILES_CATALOGUE` that lists a design in many formats, by `fromCatalogue`), within the admin's limit,
  after the model's files, each as an optional download that never fails the import or puts the provider in a penalty
  state. So don't count bytes, filter by kind or download one of them in the provider, and never put one through
  `mapError`. Where a site hands out a file's link only on request (one a download is counted for), offer a `LinkSigner`
  as its `url` with the site's `id` for it: the import calls it with the files it plans to fetch, after their listed
  sizes were checked, a few at a time as it comes to them, so possibly several times for one model, and it changes no
  state (Printables). Its `signal` aborts once the import's time is up: one that asks file by file stops there. A site
  turning it away throws as an `HttpError`, with no state changed: 429 for coming too often, the session code for a
  sign-in turned down, `CLOUDFLARE_BLOCKED_CODE` for a block (Pinshape). An import goes on without those files, and a
  restore of many models stops on them. A site
  that lists its files gives a restore the list with `listSiteFiles`, set `"listed"` in `SITE_FILES_RESTORE`. With no
  mesh or laser file among a listing site's model files, the model's own are the scripts, CAD and sliced files it lists
  (`kit.isOwnWithoutMesh`, K3), of several at one place only the first (`firstAtEachPlace`); give a CAD file's input
  `importedFrom`, where it was on the site, so a restore finds it. With no mesh among what came, a design file that
  didn't come, or one the model stands on, fails the import (502, or 429 when the site turned it away), rather than keep
  the model as the rest, looking whole. Every provider says what it does with them in
  `import/siteFilesCoverage.ts`, and one that offers them is named in importing.md's list (a test holds the two to each
  other). Thingiverse, Printables and the catalogue sites offer everything they don't import; a format a site packs in a
  zip of its own is offered whole, with the kind of files it `holds` (3DExport). A repair offers nothing (`offerFiles`
  does nothing there); a profile added to a model later does, within what's left of the limit. A site that hands over a
  zip asks
  `kit.downloadSignedFile(file, isFileHost, blocked, { others: true })`: what the zip holds beside the design is offered
  for it, read from the zip, and a zip with no mesh or laser file in it brings its CAD and sliced files as the model's
  own. Pass `folder` and `names` when the provider puts the files it gets back in a folder or renames them, so the offered ones go where those
  do (PIXUP's file groups). A zip the provider holds already, one it put back together, goes through
  `kit.openZip(zipPath, { others: true, names })` the same way (QIDI Maker). A site that lists a model's files with
  their links hands them all to `kit.downloadListedFiles(files, isFileHost, { blocked, failed })`: the design comes as
  the model's, with no mesh among all of it the files the model stands on too, and the rest is offered, a zip that
  gives the model nothing whole (NexPrint, VoxelShare).
  A print profile's file comes by `kit.downloadSignedFile` with `{ profile: true }`: its first mesh, laser or sliced
  file, a G-code alone or zipped included, is the profile's plate, the first input back, and with `others` the rest of
  its zip is offered, scripts as well; a profile with none of those brings nothing. Where a site's profiles do bring
  such files, name it in `SITE_FILES_FROM_PROFILES`, so a restore asks each of a model's profiles in turn. A file's `url` is fetched without the provider's credentials, each within
  `IMPORT_EXTRA_TIMEOUT_MS` and all of one import's within `IMPORT_EXTRAS_TOTAL_MS`.
- **MakerWorld** imports through the shared link import in `services/importService.ts`, which every page link of no
  provider's goes through too (`LINK_PROVIDER`). It pauses after a CAPTCHA until a manual retry (`liftHolds`). Grab
  clears one on the page for an import started there: the refusal (HTTP 418) names a Geetest `captchaId`, which the
  site's own `window.onRetry` shows, putting the answer in a header to send the refused request again with
  (`extension/src/providers/makerworld/puzzle.ts`). An import started in the app that the CAPTCHA stops also waits in
  `GrabImport` for someone with a paired Grab (`grabFallback`, `providers/makerworld/grabImports.ts`), as well as
  failing: Grab offers it on the next makerworld.com page it sees, resolves its file there once the puzzle is solved
  and posts it to `/import/makerworld/waiting/:id`, which counts the link done in the import it failed in. It also paces
  its calls (`IMPORT_MAKERWORLD_CALL_DELAY_MS`), and downloads a model with no print profiles as a zip of its raw
  files (`rawFilesZip`). Its 3MFs are Bambu Studio projects, so Grab offers them converted for other slicers
  (`adapted3mfs`); the app reads what kind of 3MF each file is itself.
- **Download adapted in Grab** (`adapted3mfs`): a site whose models come as 3MFs lists their kinds ("bambu",
  "prusa", "plain"), and Grab's popup offers it under Adapt 3MFs' Sites. Grab then needs a site of its own for it
  (`extension/src/content/adapted/site.ts`): how its model's 3MFs are listed and downloaded in the page with the
  user's own sign-in, where its own open or download button is, and how its theme shows. MakerWorld's and
  Printables' and the others are in their `providers/<id>/adaptSite.ts`, and a test holds the two lists to each other.
  Where the site's files come from one app (Creality Print, Snapmaker Orca, Elegoo Slicer, Anycubic Slicer Next, QIDI
  Studio, Flash Studio), the site gives a typical file of it (`formats`: `orcaFamilyFormat` for an app that writes OrcaSlicer's names
  for settings, `bambuFamilyFormat` for QIDI Studio, which keeps Bambu Studio's), so each slicer is offered a copy only where it needs one; where the page
  picks the print profile, the site says which (`selected`). MakerOnline keeps its pick only in its page's own store,
  so Grab puts a watcher there (`WATCH_MAKERONLINE_PICK`) that copies it onto the page for `selected` to read.
- **MakerOnline** can't download server-side at all: the download call needs a Risk-Token that only the site's
  anti-bot script makes in a real page. It uses `customImport` with a `grabQueue`. The backend plans the files, Grab
  gets their links signed on a makeronline.com page, and imports started elsewhere wait in `GrabImport` until the
  user's next visit (`errorCodes.needsGrab`). Where MakerOnline answers 1003, it wants its puzzle solved first: for an
  import started on the page, Grab shows the site's own (`$nuxt.$initCaptcha`) and asks again with its answer
  (`signInPage.ts`); imports waiting for Grab show none, as nobody asked for them there. Download adapted gets its
  file's link signed the same way (`SIGN_MAKERONLINE_FILE`), puzzle included.
- **Cults3D** "orders" a free model for nothing, as its Download button does. An order line's download page then
  redirects to a signed CloudFront link that needs no credentials.
- **Snapmaker** and **NexPrint** return file links signed for whoever asked, so files only download with the user's
  token, even where the details are public.
- **Creality Cloud** links can name a model by an alias, so `keptId` maps the alias to the id it's kept under.
- **Pinshape**'s download link for each file redirects a signed-in user to a signed S3 link, and anyone else to its
  sign-in page, which is how a refused sign-in shows.
- **Toymakr3D** hands over one zip of a model's files, which the import unpacks: its download page redirects a
  signed-in user to a signed CloudFront link and anyone else to its sign-in page. A bought model's zip is
  watermarked per buyer and built when it's first asked for, so until it's ready that page shows the progress
  instead, which the provider reports as "come back in a minute" rather than a failure.
- **Makerables** keeps a project's files on its CDN unsigned, so an import needs no sign-in at all. They sit on three
  tabs -- NC programs, CAM projects and the model files the other two were cut from. The model files are imported, and
  the NC and CAM files offered as its other files, kept within the admin's limit. A project named by its id is kept
  under the slug its page gives as canonical (`canonicalId` and `keptId`, as Creality Cloud's alias is).
- **CGTrader** lists a model's files one by one on its download page, each redirecting a signed-in user to a signed
  CloudFront link, a free model's and a bought one's alike. It often has the same mesh in many formats, so only what
  a plate takes and the zips that may hold some are fetched first, its OBJs only when those brought nothing. Free
  downloads are limited per account, which `/items/<id>/can-download-item-files` answers 403 for, as the site asks
  before each (`errorCodes.downloadLimit`).
- **GrabCAD** lists a model's files folder by folder, anyone's to read, each with its API's download link, which
  answers a signed-in user with where the file is on the site's own host. Its models are mostly CAD parts, the same part
  in several formats, so only what a plate takes and the zips its `system` says are of one are fetched first, its OBJs
  and zips of a CAD system's own files only when those brought nothing.
- **OwlCAD** has two kinds of model. A library part is a GLB in Firebase Storage, which the backend converts to the STL
  OwlCAD itself would place; it converts a CAD project that is nothing but an imported mesh too. Any other CAD project
  has no file anywhere -- its document is a script only OwlCAD's kernel turns into geometry -- so Grab opens it in
  OwlCAD's editor, in a tab of its own, and exports it there through the editor's automation bridge
  (`window.owlcadAgent.exportMesh`), which refuses a model over 250,000 triangles. Like MakerOnline it uses
  `customImport` with a `grabQueue`: Grab first asks the backend whether a model needs the editor at all
  (`/import/owlcad/plan`), and imports started elsewhere wait in `GrabImport` for the user's next owlcad.com visit
  (`errorCodes.needsGrab`).
- **Meshy** has no file to take: its viewer streams an encrypted format of its own. A download is Meshy converting the
  model for the signed-in account (`asset-url`), counted against its downloads, and the provider asks for the 3MF,
  which comes print-ready where the STL is the raw mesh in metres. A community model needs a Pro or Studio plan, which
  Meshy answers with a 402, and a used-up month is `errorCodes.downloadLimit`.
- **3DExport** links each of a model's formats separately on a signed-in user's page, a free model's and one they
  own alike, each redirecting to a signed S3 link to that format's zip. A CG model comes in a dozen, so only the formats
  a plate takes are fetched, its OBJ or GLB only when those brought nothing. Every POST of its pages wants the session's
  id as a CSRF token beside the cookie; its listings page on with such a POST, answering the next page's HTML in JSON.
- **QIDI Maker** keeps every file on a public CDN, so an import needs no sign-in. Its own Download first counts the
  download on the user's account; the provider doesn't, to keep a sync's imports out of the user's download history.
  A model without print profiles comes from the zip the site makes of its files, most of which it writes without a
  central directory: `qidimaker/zipRepair.ts` rebuilds one from the entries' own headers before it's unpacked.
- **VoxelShare** gives every file as a link on its image host signed for about a day, to anyone, so an import needs no
  sign-in; its own Download then reports the download, which the provider doesn't. A model without print profiles
  brings its own files, many of them kept zipped one by one (`0_<name>.zip`), so the download is named as a zip and
  unpacked. Many of its models are copies of other sites', and `sourceInfo.url` says whose: the description credits it.
  Its listing pages carry hidden links that only a crawler follows; the provider reads nothing but its JSON API.
- **YouMagine** lists a design's files as its designer uploaded them, models or zips, and links each one's download only
  on a signed-in user's page, for a design that's free, a giveaway or theirs; a sold one they haven't bought links its
  purchase there instead. A download link redirects to the file on its DigitalOcean storage, public to anyone with its
  address. Its pages hold no data of their own, and it has no API: everything is read from the HTML, including the
  licence, the name of its badge picture (`/assets/<code>-<digest>.svg`).
- **Redpah** gives a free model's files to anyone and a paid one's only to a buyer, signed in: each file's own
  download call answers a link on S3 signed for half an hour, as its Download button uses. A model's details are read
  with the user's token where there is one, so its `purchased` says whether a paid model is theirs. A token it turns
  down is marked rejected and the import goes on without it, as only a paid model needs one.
- **Repairs** (`services/modelRepairService.ts`) fetch a model's lost files again through the provider's own import
  (`sourcedImport`'s `downloadModel`, or the link import) and replace the model's plates, keeping its other files that
  are still on disk. A provider with a `grabQueue` has
  the model wait for Grab instead, so its `customImport.addToExisting` has to put the files back when `kit.filesMissing`
  says they're gone (`kit.replaceFiles`), as MakerOnline's and OwlCAD's do.

### Lists, trending and categories

- `capabilities.collections` and `likes` make the registry type require `lists`, `sync` and `browse`. Where the
  site's name for its lists differs, `docs.ts` relabels them ("Bookmarks", "Printlists").
- `ownLists`: `"signIn"` finds the user's own lists through their sign-in; `"username"` asks for a username.
- **Printables likes are private to their owner.** Grab reads them, and private collections, on a visit and pushes
  them (`printables/push.ts`). Syncs and the Browse tab then read what was pushed (`listings.ts`).
- **MakerWorld lists** import only through Grab, on their own pages, paced against the site's limits
  (`listImport: "grab"`). A sync turned on from the app brings only models added from then on (`syncsNewOnly`).
- **Trending** declares its list's `kind` (trending, popular, featured or recommended) and its `rank` on the
  dashboard panel, or `false` where the site has no such list.
- **Owned printers** (`ownedPrinters`): where the site's printer maker lists the user's printers to its sign-in, the
  provider gives them to Find my printers in Configuration → Printer, read only when the user asks. Only each
  printer's model, matched to the printer catalogue by `brandOwnedPrinters` (`providers/ownedPrinters.ts`), and its
  nozzle are read: never its serial, name, address or keys.
- **Category ids** are numbers for most sites. Thangs has no ids, so its are paths (`categoryIds: "path"`), and so are
  CGTrader's: the `<category>/<subcategory>` a model's address names; GrabCAD's and Meshy's, their categories' slugs;
  and OwlCAD's, the label a model carries (`Printer Parts`). A GrabCAD model is in several, which it lists alphabetically, so the
  broad ones are put last. Pinshape's model pages don't say their category at all (`categoryIds: "none"`): its imports
  come uncategorized, its `categories.json` is empty, and the category mapping shows no row for it.
- **A list with no address of its own.** Snapmaker's likes and bookmarks share one page, whose own address
  (`?tab=interactions`) doesn't say which of the two is shown, so Thingport adds `&list=likes` or `&list=bookmarks`
  to tell them apart. Makerables' saved projects are a tab of a profile that the site keeps in React state rather
  than in the URL at all, so Thingport adds `?tab=saved`, and Meshy's workspace is whoever's signed in, so Thingport
  keeps it as `/workspace?user=<id>`. Each provider's `examples.list` shows the form it keeps,
  which is what a sync holds the list by.
- **Categories a model's page doesn't say.** Toymakr3D's pages name no category either, but its category listings do,
  so its provider reads those once and keeps the model-to-category index for a few hours. Its "All Products",
  "Free Download" and "Premium" menu entries are price buckets rather than subjects, and are left out.

### Licences

Every provider says what licence a model has, so the model page can show it, the grid can filter by what it allows and
a LICENSE.txt can go beside its files (`services/licenseService.ts`, `licenseFile.ts`):

- **The catalogue** is `backend/src/services/licenseCatalog.ts`: each licence Thingport knows, by its SPDX id where it
  has one (`CC-BY-NC-SA-4.0`) or an id of its own for a site's licence (`sdfl`, `cults-pu`), with what it allows of
  `share` (pass the files on unchanged), `remix` and `commercial`, and whether it asks for credit or for remixes under
  the same licence. What's unclear in a licence's text counts as not allowed. Add a licence there before mapping to
  it; an owner can pick any of the standard ones in Edit model, never a site's own.
- **The mapping** goes in `backend/src/providers/<id>/license.ts`, with the site's table of codes. Sites number their
  licences differently (MakerOnline's 2 is BY-SA, Snapmaker's 2 is BY-NC), so each keeps its own. `ccLicenseId`,
  `licenseIdFromUrl` and `licenseIdFromText` read the usual forms. It returns a `ProviderLicense`: the catalogue id
  (null for one Thingport doesn't know, shown by its `label` and `terms`; a code missing from the table is kept that
  way, allowing nothing, rather than dropped, so a mapping that adds it reads the model again), the site's own `raw`
  value, and only where this model differs from the licence, `allows` or `requires` (MyMiniFactory's per-model
  permissions, Toymakr3D's terms forbidding sharing what CC BY-NC-ND would allow). A site licence's own wording goes in
  `terms` when the site sends it with each model (MakerWorld, Printables, Snapmaker); otherwise it's the catalogue's
  `text`.
- **At import**, the metadata builder sets `meta.license` from the response it already read: `null` when the site says
  the model has none, absent when this read didn't look. An absent licence is read once the import settles, as for
  MakerWorld through Grab, whose cut-down design has no licence.
- **Older imports** are read when their owner opens them, one model at a time. `details.read`'s `license` is used,
  unless the registry entry gives `license(userId, externalId, stored)`: for a lighter request than `details.read` makes
  (MakerWorld's anonymous design, a page without the tags call), none at all (PIXUP, GrabCAD and Meshy's community posts
  have one licence for every model), or what the stored description says (CGTrader's older imports). Throw when the site
  can't be read now (it's asked again a day later, or at once when the owner retries); return `undefined` when it
  answered without saying, such as a page without the model's data. Respect the site's pacing.
- A licence its owner picked is never replaced by what the site lists.

### Errors and limits

`errorCodes` names the codes clients act on:

- `session`: the sign-in is missing or was turned down;
- `downloadLimit`: the account's downloads are used up for now (MakerWorld's and Thangs' daily ones, CGTrader's free
  ones);
- `needsGrab`: only Grab can fetch the files (MakerOnline, OwlCAD), or read the model on the site's page (an NSFW
  Thingiverse thing, which Grab reads in the user's tab and sends as `thingiverse_thing`).

`authStopText` and `stopTexts` explain why a batch stopped.

### What a site needs of a 3MF

A site that takes 3MFs as print profiles (MakerWorld) says what it needs of one in `publishThreeMf` on its `PROVIDERS`
entry (`ThreeMfRules`, `services/threeMfCheck/types.ts`): the slicer it opens uploads in, the brand its profiles are for
(and `printers`, where it takes only some of the brand's: Snapmaker Space the U1, MakerOnline those Anycubic Slicer Next
has presets for, as no copy can be made for another; `nozzles`, where it takes only some sizes: eufyMake no 0.25 mm, so
a profile with a 0.25 mm nozzle picked gets no copy until another is, whatever nozzle the project was made with), and
the checks that find what it would turn down; `project` and `sliced` run whether it
lists them or not. The check reads and writes Bambu Studio's layout (`reads: "bambu"`); a PrusaSlicer project is still
checked, converted to that layout. A site whose slicer reads PrusaSlicer's (eufyMake Studio) names a stand-in in
`checkAs`, a slicer reading Bambu Studio's that has the brand's printers (OrcaSlicer for AnkerMake's), whose project the
checks read; see [A slicer reading PrusaSlicer's layout](#a-slicer-reading-prusaslicers-layout). `checkThreeMf` runs the
checks on a file, and `fixThreeMf` writes the copy to upload in its place to a path no file has yet. Use that path only
where `written` is true: a file that needs nothing, or something only the slicer can fix, gets no copy. The file itself
never changes. Each issue's `fix` is what a copy would change, or none where only the slicer can make it: it doesn't
mean a copy was written (one still waiting for a printer, `needsPrinter`, gets none). One about a plate names it
(`plate`, else null for the whole file), and one about objects names them (`objects`).

- `project`: a project of the site's slicer for one of the printers it takes (the brand's, or those `printers` names).
  The 3MF adapter makes it one where it isn't: a PrusaSlicer project converted, an OrcaSlicer one retagged, another
  printer's moved onto Bambu's preset. A file for none of them, such as a Snapmaker J1 project on Snapmaker Space,
  waits for one of them to be picked (`needsPrinter`).
- `nozzle`: names its nozzle (`printer_variant`, `nozzle_diameter`). Bambu Studio's command line crashes without it.
- `overlapping-objects`: objects whose solids print into each other, made one object with a part each. Bambu Studio
  and the Orca slicers print each object from the bed up, so an inlay sitting in its pocket as an object of its own
  counts.
- `wipe-tower`: the tower of a plate the slicer prints one on (more than one filament, supports' included, or smooth
  timelapse) on the bed and off its objects, sized as the project's settings size it.
  One Thingport places is sized larger where that fits, as MakerWorld's check builds a bigger tower, else as the
  project sizes it, and kept as far from what's printed as it can be, up to 10 mm.
- `off-bed` and `sliced`: left to the slicer.

Every site that takes print profiles lists `overlapping-objects`, as every slicer behind them prints each object from the
bed up (`backend/tests/publish.test.ts` pins it). A publisher that converts files sends nothing of a profile with an
issue only the slicer can fix, and the run names it: no copy is made then, not even the one for the site's printer, so
the file would go as another printer's.

A slicer that asks for a printer when it opens another app's project (Creality Print) keeps doing so for Open in
slicer; a site whose servers read only that slicer's own projects names its Application in `ownTag` (Creality Cloud's
`Creality_Print V7.3.0.6149 Release`), and the copy is then made for the printer picked, under that tag.

#### A slicer reading PrusaSlicer's layout

A PrusaSlicer project holds every setting rather than naming presets to load, so the copy for such a site
(`services/threeMfCheck/prusaCopy.ts`) carries all of the slicer's own presets' values for the printer, with the
designer's changes laid over them (support mode, fuzzy skin, ironing mode and seam too, the project's and each object's, and a part's fuzzy skin and ironing mode), a layer height only where the
printer prints it: one it can't gives way to the print preset's for the plate, and to the plate's for an object. What's
on the plate is checked against the printer preset's bed and height, not ones the project sets. Thingport has those for
eufyMake Studio 3D alone:
`backend/assets/slicers/eufystudio3d.json`, written by `npm run printers:eufystudio3d -- "<eufyMake Studio 3D.app>"`
from the vendor bundle in its installer, and read by `printers/eufyStudioPresets.ts`, which picks a print preset for the
filament at the nearest layer height and the filament preset nearest its colour. A material or finish the printer has no
print of goes on the nearest it has (an ASA on ABS's, a matte PLA on the plain PLA's), or its everyday one (plain nylon,
HIPS), and the check says so (`no-material-preset`, fixed by `nearest-preset`): the wizard tells the user its settings
are lost. So it does for an object's settings for some of its heights (Bambu Studio's layer ranges, `height-ranges`,
fixed by `drop-height-ranges`), which PrusaSlicer's layout doesn't keep; a range changing only the filament goes with
the colours.
`backend/tests/eufyStudioPresets.test.ts` pins the result against projects eufyMake Studio saved itself. When a new
eufyMake Studio comes out, regenerate it and check it against a few of its projects. The script refuses a bundle that
lacks a printer, nozzle or preset the copies need, or has a condition naming a setting the bundle doesn't give (the
slicer would read its default), and mends the bundle's known typos (a colour with the letter O for a
zero, a default print for another nozzle).

PrusaSlicer has one bed, so a project of several plates goes as a copy per plate (`several-plates`, the check's
`plates` saying which have something on them, `options.plate` picking one); its printers print one filament, so every
part goes in the one most of the plate's triangles print in, every instance counted and painted triangles in the
filament they're painted (`several-filaments`): the colours are lost, which the wizard says. The copy is for the
nozzle picked, from the slicer's presets for it, whatever the stand-in has (OrcaSlicer has no M5C 0.8 mm). The slicer's
own project for the printer, its preset and `nozzle_diameter` both the printer's and needing nothing, goes as it is.

Anything else the slicer refuses (a layer too thin to print) still reaches the site. Prove a new check with the site's
own slicer on real files, not only `backend/tests/threeMfCheck.test.ts`. MakerWorld and Snapmaker Space run all three
of `overlapping-objects`, `wipe-tower` and `off-bed`, each proven with its slicer's command line (Bambu Studio's,
Snapmaker Orca's): both turned down a coin whose inlays were objects of their own. Snapmaker Space's publisher sends
nothing of a profile with an issue only the slicer can fix, as no U1 copy is made of it then.

### Publishing

A site models can be published to says so in its manifest, `capabilities.publish` (`PublishRules`): what of the model
goes (`content`: its 3MFs as print profiles, MakerWorld's, or its files as they are, in their folders, Printables'),
how long a title, a summary and a print profile's title may be, how many tags it takes and how long each may be
(`tagsMax`, `tagMax`, where the site limits them), whether it keeps only the tags it has already (`listedTagsOnly`),
needs a description (`descriptionRequired`) and how long one may be (`descriptionMax`, counted as the site gets it,
`descriptionAs`: HTML's text, Markdown, or plain text with each web or email link's address written out), how many pictures it takes,
whose a model may be
(`sources`: `original`, `remix`, `reupload`), whether a remix says what it changed apart (`remixNote`), whether it asks
about AI (`aiGenerated`), and how it may go (`visibilities`: a `draft` left on the site, `private`, `public`). The
wizard checks a form against these before anything is sent, and the publish route again.

Publishing uses the sign-in imports do. Where it came before imports needed one (Printables), it's a sign-in slot of
its own, `publish`, which Thingport Grab sends like any other and imports read too. Its tile connects that one
(`tileSlot` in `frontend/src/providers/overrides.ts`), so it reads as not connected without it.

Its backend entry then has `publish` (`ProviderPublisher`, `services/publish/types.ts`): `options` (its categories and
the Thingport licence ids it offers), `signedIn`, and `publish`, which sends one run. `services/publish/` does the rest:
the wizard's starting point from the model, the checks, the `PublishJob` row and a runner that takes one at a time.

- `publish` goes on from `run.state` and keeps every id the site hands back with `run.save` before its next call, so a
  run a restart cut short doesn't repeat what it recorded. A call the site took just before a restart, with its id not
  saved yet, can be made again: a second draft there, say.
- Once the run is cancelled, `run.save` keeps what it's given and then throws, so saving before each call to the site
  stops the run before the next one. `run.wait` resolves early with false.
- `run.published(url)` once the site has made the model's page, while the run goes on: it's among the model's links
  even if a later step fails.
- A site that makes every model public whatever it's sent (eufyMake) gets a private one locked straight after, before
  the run saves again: a Stop, which throws at the next save, then can't leave it out.
- A review that's still going returns `"pending"`: the run gives way and comes round again later.
- Throw `PublishFailure` with a code the app translates (`models.publish.errors`) and the site's own words, `retry` for
  one worth trying again (the site out of reach).
- Only the site's licences the run can name go in `options.licenses`, and, where the site says which licences a remix of
  each may take, `options.remixLicenses`. A model from another site goes as a remix or a reupload of its page, under
  what that page's licence allows.
- A run that ends on the site's page adds it to the model's links, `addedBy: "publish"`; a draft adds none.
- Read the model's files and pictures with `services/publish/files.ts` (`readToPublish`, `copyToPublish`,
  `withFileToPublish`), by id, as each is read: a path worked out when the run began is gone once the model's files move
  (a rename), and these go through the file door, with a file that went as it was read tried again.

Prove publishing on the real site with a model of yours, private or as a draft, and delete what it made afterwards: a
site's private API can only be trusted once it has worked. Contract tests with recorded answers come on top
(`backend/tests/publish.test.ts`).

### Choosing for a new site

1. Find what the site's own pages call, and which calls need a sign-in. Record real responses for the contract test.
2. Keep everything server-side if the site allows it, with the sign-in Grab hands over.
3. If Cloudflare blocks Node, declare the affected `browserFetchOrigins` first and try FlareSolverr second.
4. Fall back to Grab doing the work on the site's pages (MakerOnline, OwlCAD) only when nothing server-side works.
5. Prefer the generic shape. When a site doesn't fit, declare the exception rather than bending the shared code:
   `customImport`, `providers/routes.ts`, `PROVIDER_UI`, or a content or session module of its own.

## Adding a provider

Open an issue first, then:

1. **`providers/<id>/manifest.ts`**. The id is stored in the database and sent by clients, so it never changes. Its
   Grab site is `"optional"`: new built-in host access would switch Grab off for every user until they approve it.
2. **`providers/<id>/urls.ts`**, with cases in `urls.fixtures.json`, and **`providers/<id>/docs.ts`**: the providers
   page's list line and table cells, the website description, and `about` -- two or three sentences on the site itself
   (who runs it, where it came from, what it's known for, not what Thingport does with it), which Thingport Grab's
   popup shows for the site you're on. Its `highlight` is what sets the provider apart once it's in Thingport: a title
   and a sentence or two for its page on the website, with a link to the docs page that says more.
3. **`npm run providers:sync`** writes the generated files listed above.
4. **Backend**, `backend/src/providers/<id>/`: `api.ts`, `index.ts`, `session.ts` and `connection.ts` for a sign-in,
   `browse.ts` and `sync.ts` for its lists, and `categories.json`. Add its entry to `PROVIDERS` in
   `providers/registry.ts`; tsc requires it, with whatever its manifest's capabilities call for. Add any routes of its
   own to `providers/routes.ts`.
5. **Its site's other files**: offer them with `kit.offerFiles`, `kit.downloadListedFiles` for a list of a model's
   files, or `{ others: true }` for a zip, a profile's too (see
   [Getting files](#getting-files)), or say in
   `backend/src/import/siteFilesCoverage.ts` why there are none; tsc requires its entry.
6. **A contract test**, `backend/tests/providers/<id>.contract.test.ts`, using `describeProviderContract`
   (`tests/providers/contract.ts`), with recorded responses in `tests/fixtures/providers/<id>/`. Never call the real
   site from a test. Every provider has one, so a change to the shared import code runs against all of them.
7. **App**, `frontend/src/providers/<id>/`: its `CollectionTile.tsx` entered in `collectionTiles.ts`, and an
   `overrides.ts` entry only if needed. Its text goes under `providers.<id>` in every
   `frontend/src/i18n/locales/*.json`; `frontend/src/providers/strings.test.ts` lists what's missing.
8. **Grab**, `extension/src/providers/<id>/`: its entry in `CONTENT_MODULES`, and its sign-in in `SESSION_SOURCES` if
   Grab hands one over. Its `about` is translated as `providerAbout.<id>` in every `extension/src/shared/locales/*.json`. See [extension/CONTRIBUTING.md](../extension/CONTRIBUTING.md#adding-a-provider-site).
9. **`docs/providers/<docsSlug>.md`**, its own page.
10. If it serves a GET that a dashboard app would read, give it an API token scope (`services/apiTokenScopes.ts`).
11. **Its licences** in `backend/src/providers/<id>/license.ts`, set on `meta.license` (see [Licences](#licences)), with
    a test of the site's whole table in `backend/tests/providers/<id>License.test.ts`.
12. If the site takes 3MFs as print profiles, **what it needs of one** in `publishThreeMf` (see
    [What a site needs of a 3MF](#what-a-site-needs-of-a-3mf)). Its slicer reads Bambu Studio's layout, or PrusaSlicer's
    with Thingport having its presets (eufyMake Studio's); any other needs a reader and writer of its own first.
13. If models can be published to it, **its rules and publisher**: `capabilities.publish` and `publish` (see
    [Publishing](#publishing)), its errors and step names in every locale, and a live check on the real site.

## What never changes

Clients in the wild, older Grab versions from the stores among them, depend on these:

- Provider ids, `errorCodes`, API token scope ids, and region ids, which kept ids and sign-in slots carry.
- The `legacy` endpoints and auth `legacyEndpoint`s in the older manifests, which are aliases of the generic routes.
  `backend/tests/providerFreeze.test.ts` and its route snapshot guard them. Providers added since have none.
- The built-in Grab sites (MakerWorld, Printables, Thingiverse). The `buildManifest` snapshot test fails on any change
  to their matches.
- `CategoryOut`'s `<id>_cat_ids` fields.
- `POST /import/zip` without `mode`, as every Grab's "Choose files" sends it, makes one model of the ticked entries
  (D4-F), filed where the panel says. It made a model of each before: this is the one written exception to the rule
  that a field or route Grab reads keeps its meaning, agreed on 21 Nov. A job stored before then still makes a model of
  each entry. `backend/tests/upgradeCompat.test.ts` replays an older Grab's request, junk and a PDF ticked with it.
- The import routes for a client that doesn't ask for the line with `?queue=1`, which
  `backend/tests/importQueueRoutes.test.ts` guards:
  - `POST /import` (`?async=1` too), `/import/links`, `/import/zip`, `/import/<provider>/list`,
    `/import/<provider>/profiles` and their aliases run at once and answer as they always have, including the 409 a new
    job gets while one of the user's imports is running.
  - `POST /import/queue` keeps its keys and codes, adding `started` and `position`. The link waits on hold, unless its
    owner turned on starting them.
  - `POST /import/jobs/<id>/retry` answers `202 { job_id }`, though the job now joins the line.
  - `GET /import/jobs/<id>` and `GET /admin/import-queue` read `QUEUED` as `RUNNING` (an admin row with
    `runner_live: true`), because older Grab versions take anything else for finished. `GET /import/jobs/active` gives
    only what's really running, and `/import/tasks/<id>` knows nothing of the line.
  - The bulk routes under `/admin/import-queue` keep their shapes and their older, wider meanings.

A client joins the line by adding `?queue=1` to those submit routes, which then answer
`202 { job_id, status: "QUEUED", position }`; `GET /import/jobs/<id>?queue=1` gives the real status, and
`import_queue: true` in `GET /health` says an instance has the line. A request that can't wait still runs at once: one
with `makerworld_cookie`, any `resolved_*`, `makerworld_design`, `notify: false` or a signed link. A list from a provider
that waits for Grab still answers `{ queued, collection_id }`.

Credentials are stored unencrypted in `ProviderConnection` and `Setting`. Encrypting them at rest is a separate,
still-open decision.
