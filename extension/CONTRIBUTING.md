# Developing Thingport Grab

How to work on the Thingport Grab browser extension: running it locally, how the code is laid out,
building and packaging it for each browser's store, and how releases are signed. What the extension
does and how to install it is in the **[README](README.md)**; the branch, commit and pull request
workflow shared by the whole repo is in the root **[CONTRIBUTING.md](../CONTRIBUTING.md)**.

## Getting started

The extension is TypeScript, bundled with [esbuild](https://esbuild.github.io/), with styles in
SCSS. You need Node.js 24 or newer. Everything below runs from this `extension/` folder:

```bash
npm install
npm run dev         # build dist/chrome and rebuild on every change
npm run dev:firefox # same for dist/firefox
```

Load the build output as an unpacked extension, and reload it (the circular arrow on its card in
`chrome://extensions`, or **Reload** in `about:debugging`) after a rebuild:

- **Chrome / Edge**: `chrome://extensions` -> **Developer mode** -> **Load unpacked** -> `dist/chrome`
  (or `dist/edge`).
- **Firefox**: `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on** ->
  `dist/firefox/manifest.json`.
- **Safari** (macOS, Safari 18 or newer, Xcode): Safari runs the Chrome build, but only from inside a Mac app. Make
  the app once with Xcode's converter, which references the files in `dist/chrome` instead of copying them (it
  warns that Safari has no `downloads`, which Grab does without):

  ```bash
  xcrun safari-web-extension-converter dist/chrome --project-location ../../thingport-grab-safari \
    --app-name "Thingport Grab" --bundle-identifier net.thingport.ThingportGrab --macos-only --swift --no-open --no-prompt
  ```

  Check that the app's bundle identifier is a prefix of the extension's (the converter can write them
  differently), build and run the app in Xcode (Sign to Run Locally is enough), then in Safari: **Settings ->
  Advanced -> Show features for web developers**, **Settings -> Developer -> Allow unsigned extensions** (Safari turns
  it off again when it quits), and tick Thingport Grab under **Settings -> Extensions**. Safari runs content scripts
  only on sites the user allows, so choose **Always Allow on This Website** on the provider sites and the instance.
  After a rebuild, build the app again and reload the pages already open. The converter's project isn't part of
  this repository: keep it outside the checkout, as above.

  Without Xcode's editor, `npm run zip:safari` does the same from the command line: it builds `dist/chrome`, converts
  it into a throwaway project in `dist/safari` (fixing the app's bundle identifier), builds the app unsigned into
  `dist/safari-build/Build/Products/Release/Thingport Grab.app` and zips it to `dist/zips/thingport-grab-safari.zip`.
  To sign it, see [Safari app signing](#one-time-setup-safari-app-signing-optional).

### Layout

```
src/
  shared/       code used by more than one script: storage keys, provider URL matching,
                the typed message protocol (messages.ts), API types, the inline icon
  background/   background script -- config/auth and pairing with an instance (pairing.ts), every
                signed-in request to the Thingport instance, imports, the sign-ins sent on
                (sessionSync.ts), recent imports, which provider site each tab is on
                (providerTab.ts), toolbar icon
  content/      content script -- the floating icon and the note under it, its panel flows
                (panels/), the setup dialog, overlays, and the model's picture and name read off
                the page (pageModel.ts); MakerWorld's page data, download-URL resolution and guided
                collection import are in providers/makerworld/; Download adapted is adapted/, with each
                site's part in providers/<id>/adaptSite.ts
    styles/     its SCSS, compiled into the bundle and injected into its shadow root
  adapter/      the 3MF adapter, copied from the backend (*.generated.ts)
  adapting/     what Grab makes of a site's 3MF with it, and the worker that runs it
  printers/     the reader of the printer catalogue in public/printers/: the popup lists printers from it, a copy
                for one takes its recipe from it
  providers/    each provider's own code in <id>/, beside the copies of its manifest and links
                (*.generated.ts), and the tables that wire them in (content, sessions, accounts,
                background); Thingiverse's dark mode and hidden ads are thingiverse/index.ts, a
                second content script that runs at document_start
  popup/        toolbar popup (popup.html, its script and styles/); the sites in two columns, led
                by the card for the site the active tab is on, are sites.ts; Adapt 3MFs' row and its
                settings and Add printer views over the popup are adapt.ts (subview.ts, menu.ts)
  styles/       SCSS design tokens and mixins shared by the popup and the content UI
  assets/       the Thingport icon SVG (inlined into the bundles)
public/         copied into every build as-is: the toolbar icon PNGs, and printers/, the printer catalogue
                cut from the backend's (npm run printers:sync at the root)
scripts/        build.ts, manifest.ts (per-browser manifest), zip.ts, screenshots.ts
```

The content script and the popup don't call the Thingport instance themselves. The one exception is the popup's
`/health` probe while an address is being typed, which carries no credentials and needs no host permission. Everything
else is a message to the background script, which owns the credentials and the instance's host permission. Every
message and its reply is typed in `src/shared/messages.ts`.

On the web app's special days, Grab's icon in the popup and on pages wears the sidebar logo's seasonal overlay
(`src/shared/seasonalMark.ts`). `src/shared/season.ts` and `src/assets/seasonal/` are copies of
`frontend/src/utils/season.ts` and `frontend/src/assets/logos/seasonal/`, for the same reason as the adapter below:
change them together. Each overlay's main prop is brought in as a badge from where it sits past the end of the logo's
name; `PROPS` in `seasonalMark.ts` moves that box for the seasons whose prop sits elsewhere. `npm run
preview:seasonal -- out.html` renders every edition, in the popup and on a page, light and dark, to check them.

`src/adapter/` is the backend's `backend/src/adapter/`, copied by `npm run adapter:sync` at the repository's root (the
Mozilla source zip can only hold this folder): change it there. `src/shared/slicers.ts` mirrors the web app's slicer
names. The adapter runs in a worker, bundled into the content script as a string through the build's `?worker`
imports; where a page's CSP blocks that worker, it runs on the page's main thread instead.

`public/printers/` is the backend's printer catalogue cut down to what a copy for a printer needs, written by `npm run
printers:sync` at the repository's root from `backend/assets/printers/`: never edit it here. `src/printers/catalogue.ts`
reads it: the popup lists printers from its index, and a copy for a printer takes its recipe from the adapter's
`printerRecipe`, as the server does; [docs/PRINTERS_DEVELOPMENT.md](../docs/PRINTERS_DEVELOPMENT.md#grabs-copy) says
what's in it. Grab draws printers (`src/shared/printerArt.ts`) rather than carry their pictures, and the slicers' marks
are the web app's, from `src/adapter/slicers/marks.generated.ts`.

Colors, spacing and type live in `src/styles/_tokens.scss`. Colors are CSS custom properties with a
light and a dark palette (the dark one is Thingport's navy): the popup and the in-page UI both follow
the browser's color scheme.

### Adding a provider site

The checklist for a whole provider is in [docs/PROVIDER_DEVELOPMENT.md](../docs/PROVIDER_DEVELOPMENT.md#adding-a-provider). Grab's
part:

- Its manifest's `extension` entry (`providers/<id>/manifest.ts`) says how Grab reaches its site. Make it
  `site: "optional"`: new host access in an update makes Chrome and Edge switch the extension off for every user until
  they approve it, so `npm run providers:sync` keeps the built-in sites, the ones in `manifest.json`, to the first
  three. An optional site is listed in the popup under **Providers**, where clicking it, or **Enable all**, asks for
  access to it; once granted, the background registers the content script there. Users who had granted all-sites
  access earlier get it straight away. On the site's own pages the popup leads with its card, which shows the `about`
  of its `providers/<id>/docs.ts`, translated as `providerAbout.<id>` in every `src/shared/locales/*.json`.
- What Grab does on its pages goes in `src/providers/<id>/`, entered in `CONTENT_MODULES` (`src/providers/content.ts`),
  which tsc insists on for every provider.
- A sign-in the background sends the instance goes in `SESSION_SOURCES` (`src/providers/sessions.ts`), with
  `src/providers/<id>/session.ts` where it can't be declared. The account Grab reports from its pages goes in
  `CAPTURE` (`src/providers/accounts.ts`), and background handlers, alarms or tab events of its own in
  `src/providers/background.ts`.

Don't add the provider to `scripts/edge-certification-notes.txt`: it covers optional sites as a group, and Edge
rejects notes of 2,000 characters or more (`npm run check:edge-notes`).

### Before opening a pull request

- `npm run verify` passes (typecheck, lint, unit tests, the Edge notes check, all three builds).
- The commit type says what the change means for users -- `feat:`, `fix:`, or `!` for breaking --
  since it decides the next version (see [Versioning](#versioning-how-the-next-version-is-picked)).
- The change works in Chrome **and** Firefox: load `dist/chrome` and `dist/firefox` and try it on
  the provider pages it touches. The background runs as a service worker in Chrome/Edge but as an
  event page in Firefox, so keep top-level background code free of anything only one supports.
- If it changes anything visible, run `npm run screenshots` and commit the updated images.
- If it adds a runtime message, add it to `src/shared/messages.ts` so both ends stay typed.
- Text a user reads goes through `t()` (`src/shared/i18n.ts`), or `backgroundText()` in the background, which never
  sets a language, with its key in every `src/shared/locales/*.json`. Placeholders take single braces (`{site}`) and
  nothing picks plural forms, so a number goes in as a label (`Printers: {count}`), or the code picks a key's `_one` or
  `_other` variant itself (`missingProfilesHint_one`). `src/shared/i18n.test.ts` fails on a missing key or a
  placeholder a translation dropped. Call `t()` when drawing, not at module level: a page's language is set after its
  modules load.
- Provider URL patterns live in `providers/<id>/urls.ts` at the repo root, shared with the web app
  and backend: change them there, run `npm run providers:sync` at the root, and add a case to
  `providers/<id>/urls.fixtures.json`.

### Scripts

| Command                                                 | What it does                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| `npm run dev` / `dev:firefox`                           | Watch build of `dist/chrome` / `dist/firefox`                             |
| `npm run build`                                         | Builds `dist/chrome`, `dist/firefox` and `dist/edge`                      |
| `npm run build:chrome` / `build:firefox` / `build:edge` | Builds one browser                                                        |
| `npm run zip`                                           | Builds everything and packages the store zips (below)                     |
| `npm run zip:chrome` / `zip:firefox` / `zip:edge`       | Same for one store                                                        |
| `npm run zip:safari`                                    | Builds the Safari app from the Chrome build (macOS with Xcode)            |
| `npm run typecheck`                                     | `tsc --noEmit`                                                            |
| `npm run lint`                                          | oxlint (also run on commit by the repo's pre-commit hook)                 |
| `npm run lint:firefox`                                  | Builds for Firefox and runs `web-ext lint` on the result                  |
| `npm run screenshots`                                   | Regenerates the README screenshots (see below)                            |
| `npm run store-assets`                                  | Renders the store logo, promotional tiles and PNG screenshots (see below) |
| `npm run verify`                                        | Typecheck + lint + tests + Edge notes check + build                       |
| `npm run release:dry-run`                               | Shows the next version semantic-release would release, and why            |

The only difference between the browser builds is `manifest.json` (see `scripts/manifest.ts`):
Chrome and Edge run the background as a service worker, Firefox as an event page
(`background.scripts`) with its `browser_specific_settings.gecko` block. Safari runs the Chrome build as it is: it
has no downloads API (`background/downloadCapture.ts` does without it), and doesn't report the approval tab's
`#fragment` through `tabs.onUpdated`, so pairing also watches that tab itself (`watchPendingPairing` in
`background/pairing.ts`). Safari 18 is the first whose cookies API returns the HttpOnly cookies the sign-ins Grab
sends on need. The version comes from `package.json`.

## Store submission

`npm run zip` writes one upload-ready zip per store to `dist/zips/`, each with `manifest.json` at
its root:

| File                         | Where it goes                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `thingport-grab-chrome.zip`  | [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole)                   |
| `thingport-grab-edge.zip`    | [Microsoft Edge Add-ons Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview) |
| `thingport-grab-firefox.zip` | [addons.mozilla.org Developer Hub](https://addons.mozilla.org/developers/)                              |
| `thingport-grab-sources.zip` | AMO too -- it asks for the source whenever the submitted code comes out of a build step                 |

The bundles aren't minified, so reviewers can read them as-is; the sources zip lets them rebuild
them byte-for-byte with `npm ci && npm run build:firefox`. Upload the zips from a
[versioned release](#releases-ci) (`thingport-grab-v*` on the releases page), never a hand-bumped
build -- every store rejects a version it has already seen, and versions come from semantic-release.

### Store listings

None of these IDs are secret. The ones a workflow needs are also repo **variables** (Settings >
Secrets and variables > Actions > Variables), so they don't have to be hard-coded in a workflow.

**Microsoft Edge Add-ons** (live; new versions are published by CI, see
[Publishing to Edge automatically](#publishing-to-edge-automatically)):

|                    | Value                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| Listing            | https://microsoftedge.microsoft.com/addons/detail/kahfidpmojfocohinlmglnfoaimocbol                 |
| Extension (CRX) ID | `kahfidpmojfocohinlmglnfoaimocbol` -- repo variable `EDGE_EXTENSION_ID`                            |
| Product ID         | `8c5f106c-5a45-438f-8e0b-2d0c0584d253` -- repo variable `EDGE_PRODUCT_ID`, used by the publish API |
| Store ID           | `0RDCKH3TMN7G`                                                                                     |

**Firefox Add-ons** (live; new versions are published by CI, see
[Publishing to Firefox Add-ons automatically](#publishing-to-firefox-add-ons-automatically)):

|           | Value                                                       |
| --------- | ----------------------------------------------------------- |
| Listing   | https://addons.mozilla.org/firefox/addon/thingport-grab/    |
| Add-on ID | `grab@thingport.app` -- `gecko.id` in `scripts/manifest.ts` |

**Chrome Web Store** (live; new versions are published by CI, see
[Publishing to the Chrome Web Store automatically](#publishing-to-the-chrome-web-store-automatically)):

|              | Value                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| Listing      | https://chromewebstore.google.com/detail/nmblahmglpbplmfcggghdgohohlaeiee |
| Extension ID | `nmblahmglpbplmfcggghdgohohlaeiee` -- repo variable `CHROME_EXTENSION_ID` |
| Publisher ID | repo secret `CWS_PUBLISHER_ID`, used by the publish API                   |

Edge also issued a public key for the listing. Don't add it to the manifest (`key`) of the store
builds -- the stores set that themselves. It's only useful for giving an unpacked development build
the same extension ID as the store version.

### Store listing images

`npm run store-assets` renders everything a listing asks for into `docs/store/`, from the HTML
templates in `store-assets/` (styled like the website's social card):

| File                          | Size     | Use                                                                                                  |
| ----------------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `logo.png`                    | 300x300  | Store logo                                                                                           |
| `store-icon.png`              | 128x128  | Chrome Web Store icon -- transparent, 96x96 artwork with 16px padding                                |
| `tile-small.png`              | 440x280  | Small promotional tile                                                                               |
| `tile-large.png`              | 1400x560 | Large promotional tile -- the extension's real panel (its compiled stylesheet) on a placeholder page |
| `screenshots/1-providers.png` | 1280x800 | The logo among every site Grab works on, and what it does                                            |
| `screenshots/2-popup.png`     | 1280x800 | The popup: not connected yet, then its Providers, Appearance and History tabs                        |
| `screenshots/3-features.png`  | 1280x800 | Extra features: Download adapted beside each site's own button, and Thingiverse's dark theme         |
| `screenshots/4-sites.png`     | 1280x800 | Every site's logo, over five model pages' corners with Grab's button or panel                        |

Chrome takes five screenshots at most. The popup pictures come from `docs/screenshots/popup-*.png`, the corners from
`npm run screenshots -- --corners`, which visits a model page on every site, and the Download adapted pictures from
`npm run screenshots -- --adapted`, which visits one on each site it works on until Grab's button shows (a model needs
a 3MF for one), so run those first when the pictures need refreshing. A site added since uses the example model its
manifest names, unless `CORNER_SITES` in `scripts/screenshots.ts` pins another or `--<site>=<url>` names one, and sale
banners are hidden so a picture doesn't date. Store listings can't be changed through the stores' APIs, so these are
uploaded by hand. They show live provider
pages, so check them before uploading: a front-page model can be someone else's trademarked
character, and Printables pages carry its own ads. Pick neutral models with
`npm run screenshots -- --makerworld=<url> --printables=<url> --thingiverse=<url>`. MyMiniFactory uses a fixed free
model and collection (its front page is mostly paid miniatures, some not safe for work); `--myminifactory=<url>` and
`--myminifactory-collection=<url>` change them. The screenshot build has all-sites access already granted, since
Playwright can't click the browser's permission prompt.

### Regenerating the screenshots

```bash
npx playwright install chromium # once
npm run screenshots
```

This builds the Chrome version, opens a Chromium window with it loaded (visible, not headless:
Printables' Cloudflare check turns headless browsers away), and serves a small mock Thingport
instance locally so the popup and panels show realistic data without a real account. The provider
pages are the live sites -- by default the first models linked from each site's front page; pass
`-- --makerworld=<url> --thingiverse=<url> --printables=<url>` to pick specific ones.

## Releases (CI)

Two workflows, for two different jobs.

**Every merge -- `.github/workflows/extension-release.yml`.** Runs on every push and pull request
touching this folder: typecheck, lint, the Chrome/Edge build, `web-ext lint` on the Firefox
build, and an unsigned build of the Safari app on macOS. It publishes nothing.

**Versioned releases -- `.github/workflows/extension-store-release.yml`.** Only when you start it on
`main` (**Actions > Extension store release > Run workflow**, with `main` picked as the branch, or
`gh workflow run extension-store-release.yml --ref main`; a run on any other branch fails at once),
it releases whatever changed in the extension since
the last release, with [semantic-release](https://semantic-release.gitbook.io/) (see below): bumps
the version, writes `CHANGELOG.md`, commits both to `main`, tags it, creates a GitHub release with
the store zips, and publishes to the Chrome Web Store, Edge Add-ons and Firefox Add-ons. It also
moves the `extension-latest` release to the same build -- `thingport-grab-chrome.zip`,
`thingport-grab-edge.zip` and a `thingport-grab-firefox.xpi` signed through AMO's unlisted channel --
for installing by hand (the in-app Download page links the store listings instead). The Safari app,
`thingport-grab-safari.zip`, goes to both releases too: signed and notarized once the
[Apple credentials](#one-time-setup-safari-app-signing-optional) are set up, unsigned until then. AMO rejects a
version number it has already seen, and the listed submission takes the real one, so the `.xpi`
carries the run number as an extra segment (e.g. `1.1.2.456`). If nothing releasable changed, the
run just ends.

### Versioning: how the next version is picked

Nobody edits `version` in `package.json` by hand -- semantic-release derives it from the
[Conventional Commit](https://www.conventionalcommits.org/) messages since the last release tag
(`thingport-grab-v<version>`). Only commits that changed files under `extension/` count
(`semantic-release-monorepo`, configured in `.releaserc.json`), so backend, frontend and web
commits never move the extension's version. Of those:

| Commit                                                             | Release                |
| ------------------------------------------------------------------ | ---------------------- |
| `feat: ...`                                                        | minor -- 1.2.0 → 1.3.0 |
| `fix: ...`, `perf: ...`                                            | patch -- 1.2.0 → 1.2.1 |
| `feat!: ...`, or a `BREAKING CHANGE:` footer                       | major -- 1.2.0 → 2.0.0 |
| `docs:`, `refactor:`, `chore:`, `ci:`, `test:`, `style:`, `build:` | none on its own        |

The highest one wins, so three fixes and one feature since the last release are one minor release.
Two things follow from this:

- **Pick the type for extension users, not for the code.** A "refactor" that changes what users
  see or fixes something for them is a `fix:` or `feat:` -- otherwise it's never released.
- **Mark breaking changes**, e.g. when the extension starts needing a newer Thingport server:
  `feat!: require Thingport 2.x for ...`. Without the `!` (or footer) it's only a minor bump.

The commit messages also become the changelog and the GitHub release notes, so write them for a
reader.

To see what the next release would be, without releasing anything:

```bash
npm run release:dry-run
```

### Publishing to the Chrome Web Store automatically

The store release's `publish-chrome` job publishes each new version to the Chrome Web Store,
through the [Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api)
(`scripts/publish-chrome.ts`): it signs in as the publisher's service account, uploads the exact
`thingport-grab-chrome.zip` the release built, waits for Google to process it, and submits it for
review. The update reaches users once Google's review passes, usually within a few days.

Like the other publish jobs it can be retried on its own with **Re-run failed jobs**, and it skips
itself (with a notice in the run) until the credentials below exist. To test the script by hand:

```bash
npm run zip:chrome
CHROME_EXTENSION_ID=nmblahmglpbplmfcggghdgohohlaeiee CWS_PUBLISHER_ID=... \
  CWS_SERVICE_ACCOUNT_KEY="$(cat path/to/key.json)" \
  npx tsx scripts/publish-chrome.ts dist/zips/thingport-grab-chrome.zip
```

### Publishing to Edge automatically

The store release's `publish-edge` job publishes each new version to Microsoft Edge Add-ons,
through the [Edge Add-ons Update API](https://learn.microsoft.com/microsoft-edge/extensions/update/api/using-addons-api)
(`scripts/publish-edge.ts`): it uploads the exact `thingport-grab-edge.zip` the release built,
waits for Microsoft to process it, and submits it for certification. Microsoft's review then takes
anywhere from hours to a few days before the update reaches users.

It's a job of its own so it can be retried on its own. Edge takes one submission at a time: if the
previous version is still in certification, the job fails with `InProgressSubmission` -- once
Microsoft has finished, open the failed run and use **Re-run failed jobs**. (The release itself,
tag and changelog included, is already done at that point and isn't repeated.)

Edge wants complete certification notes (under 2,000 characters) with every submission, and may fail
one that only points at an earlier one. The job sends
[scripts/edge-certification-notes.txt](scripts/edge-certification-notes.txt) with the version and
the release link filled in; edit that file when testing steps or permissions change. The script
refuses to upload if the filled-in notes are too long.

Reviewers need a Thingport server to test against. If the optional repo secret
`EDGE_REVIEW_TEST_SERVER` is set, its text goes into the notes (e.g. "Use the test server
https://… with email … and password …."). Without it, the notes tell the reviewer how to start a
server of their own with `install.sh`. Keep reviewer login details in that secret only: this repo
is public.

To test the script against Edge by hand, with the credentials below in your environment:

```bash
npm run zip:edge
EDGE_PRODUCT_ID=... EDGE_CLIENT_ID=... EDGE_API_KEY=... \
  npx tsx scripts/publish-edge.ts dist/zips/thingport-grab-edge.zip
```

### Publishing to Firefox Add-ons automatically

The store release's `publish-firefox` job submits each new version to the public listing on
addons.mozilla.org with `web-ext sign --channel listed`: it unpacks the exact
`thingport-grab-firefox.zip` the release built, and attaches `thingport-grab-sources.zip` and a
note for reviewers on how to rebuild from it. It doesn't wait for approval -- Mozilla can hold a
version for manual review before the update reaches users.

It uses the same `AMO_JWT_ISSUER` / `AMO_JWT_SECRET` secrets as the per-merge signing (see
[AMO signing credentials](#one-time-setup-amo-signing-credentials)), and like `publish-edge` it's
a job of its own, so a failed submission can be retried with **Re-run failed jobs**. The two
channels never clash over version numbers: per-merge unlisted builds carry the run number as a
fourth segment, listed releases are the plain `package.json` version.

### Signing a Firefox build by hand

You need a Mozilla Add-on Developer account's API credentials (see below), and a version in the
built manifest that AMO hasn't signed before:

```bash
npm run build:firefox
npx web-ext sign --source-dir dist/firefox --channel unlisted \
  --api-key "$AMO_JWT_ISSUER" --api-secret "$AMO_JWT_SECRET"
```

### One-time setup: Chrome Web Store publishing credentials

The job signs in as a Google Cloud service account that's linked to the store's publisher account:

1. In the [Google Cloud Console](https://console.cloud.google.com/), pick (or create) a project and
   enable the **Chrome Web Store API** (search for it in the top bar).
2. **IAM & Admin > Service Accounts > Create service account.** It needs no roles or permissions.
3. Open the service account, go to **Keys > Add key > Create new key > JSON**. The browser
   downloads the key file; Google keeps no copy, so if it's lost, create a new key and delete the
   old one on the same page.
4. In the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole),
   open **Account** and add the service account's email (`...@<project>.iam.gserviceaccount.com`,
   also the key file's `client_email`). A publisher can only have one service account.
5. Add the key file and the publisher ID (shown in the dashboard's publisher settings) as repo
   secrets, then delete the local key file:

   ```bash
   gh secret set CWS_SERVICE_ACCOUNT_KEY < path/to/key.json
   gh secret set CWS_PUBLISHER_ID # paste the publisher ID when prompted
   ```

6. `CHROME_EXTENSION_ID` is already a repo **variable** (see [Store listings](#store-listings)).

Service account keys don't expire, but an organization policy can block creating them
(`iam.disableServiceAccountKeyCreation`) -- a personal Google account isn't affected.

### One-time setup: Edge publishing credentials

The job skips itself (with a notice in the run) until these exist:

1. Sign in to [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview) with
   the account that owns the listing.
2. Under **Microsoft Edge**, open **Publish API**. If it offers to **enable the new experience**,
   click **Enable** -- the workflow uses the API-key version (v1.1).
3. Click **Create API credentials** (it can take a minute). The page then shows a **Client ID** and
   an **API key**, with the key's expiry date. Copy the key now; it isn't shown again.
4. Add them as repo secrets -- **Settings > Secrets and variables > Actions > Secrets**, or from
   this repo's folder:

   ```bash
   gh secret set EDGE_CLIENT_ID # paste the Client ID when prompted
   gh secret set EDGE_API_KEY   # paste the API key when prompted
   ```

5. `EDGE_PRODUCT_ID` is already a repo **variable** (see [Store listings](#store-listings)).

**API keys expire.** Partner Center shows each key's expiry date; before then, create a new key on
the same page and replace `EDGE_API_KEY` (the Client ID stays the same). An expired key makes the
job fail with HTTP 401 and a message saying so.

### One-time setup: AMO signing credentials

Firefox requires every extension -- even self-distributed, unlisted ones -- to be signed by
Mozilla before it will install. The workflow needs two repo secrets to do this automatically:

1. Create a free account at [addons.mozilla.org](https://addons.mozilla.org) if you don't have one.
2. Go to [Manage API Keys](https://addons.mozilla.org/en-US/developers/addon/api/key/) and generate
   a new API key/secret pair.
3. In the GitHub repo, add them as **Settings > Secrets and variables > Actions** secrets named
   `AMO_JWT_ISSUER` (the API key) and `AMO_JWT_SECRET` (the API secret).

No manual submission through the AMO web UI is needed first -- `web-ext sign --channel unlisted`
creates the add-on listing (hidden, unlisted) on its first run.

The extension's Firefox identity (`browser_specific_settings.gecko.id` in `scripts/manifest.ts`,
currently `grab@thingport.app`) is what ties every signed version together as updates to the same
add-on -- changing it later creates an unrelated add-on from Mozilla's point of view, so avoid
changing it once builds have been signed and distributed.

`browser_specific_settings.gecko.data_collection_permissions` is declared as `["none"]` -- Mozilla
requires every add-on to disclose this (as of policy effective 2025-11-03) and rejects signing
without it. This only covers data sent _off-device to the extension's developer or a third party
it controls_ -- the credentials/cookies this extension sends to your own self-hosted Thingport
instance don't count, since that's a destination you configure and control, not the developer. If
that ever changes (e.g. adding telemetry to a Thingport-operated service), update this declaration
to match.

### One-time setup: Safari app signing (optional)

Safari extensions ship inside a Mac app. Without these credentials, releases attach an unsigned app: it works, but
macOS blocks it when downloaded until the quarantine flag is removed, and Safari runs it only with **Settings ->
Developer -> Allow unsigned extensions** on, which Safari turns off each time it quits. An app signed with a Developer
ID and notarized by Apple opens normally and, on Safari 18.4 or newer (the first to load such extensions), needs
neither; older Safari still needs Allow unsigned extensions. (Distributing through the Mac App Store instead is a
different process, not covered here.)

What it takes:

- A paid [Apple Developer Program](https://developer.apple.com/programs/) membership (US$99/year). Only the
  membership's **Account Holder** can create a Developer ID certificate; a free Apple account or an "Apple
  Development" certificate can't sign apps for distribution.
- Nothing to register for the app itself: its bundle identifiers (`net.thingport.ThingportGrab` and
  `net.thingport.ThingportGrab.Extension`, in `scripts/safari.sh`) need no App ID, and its entitlements (sandbox,
  outgoing connections, user-selected files) need no provisioning profile.

1. **Developer ID certificate.** In Xcode: **Settings -> Accounts**, add the Apple ID, select the team -> **Manage
   Certificates** -> **+** -> **Developer ID Application**. (Or on the web: Keychain Access -> Certificate Assistant
   -> Request a Certificate From a Certificate Authority, saved to disk; upload it at
   [Certificates](https://developer.apple.com/account/resources/certificates/add) as **Developer ID Application**,
   download the `.cer` and open it.) Keychain Access -> **My Certificates** then shows "Developer ID Application:
   _Name_ (_TEAMID_)" with its private key. The 10-character team ID is also under
   [Membership details](https://developer.apple.com/account).
2. **Export it for CI.** In Keychain Access, right-click that certificate -> **Export**, format **.p12**, with a strong
   password. This file is the private key: keep it out of the repository and delete it once it's in GitHub.
3. **Notarization key.** [App Store Connect -> Users and Access -> Integrations -> Team Keys](https://appstoreconnect.apple.com/access/integrations/api)
   -> **+**, access **Developer**. Download the `AuthKey_<KEY ID>.p8` (Apple offers it only once) and note the
   **Key ID** and the **Issuer ID** above the list.
4. **Add them to the repository** (**Settings > Secrets and variables > Actions**), here with `gh`, which reads each
   value from stdin or a prompt so it never lands in the shell history:

   ```bash
   gh variable set APPLE_TEAM_ID --body TEAMID
   base64 -i DeveloperID.p12 | gh secret set APPLE_DEVELOPER_ID_P12_BASE64
   gh secret set APPLE_DEVELOPER_ID_P12_PASSWORD # prompts for the .p12 password
   base64 -i AuthKey_KEYID.p8 | gh secret set APPLE_NOTARY_KEY_P8_BASE64
   gh secret set APPLE_NOTARY_KEY_ID    # prompts
   gh secret set APPLE_NOTARY_ISSUER_ID # prompts
   ```

The next versioned release signs, notarizes and staples the app (`publish-safari` in
`extension-store-release.yml`): it imports the certificate into a throwaway keychain, runs `npm run zip:safari` with
the `SAFARI_*` variables below, and deletes the keychain and key afterwards. With the certificate but no notarization
key it signs only and warns, since Gatekeeper still blocks a downloaded copy; the `extension-latest` notes treat that
build like an unsigned one (untested whether Safari loads a signed-only extension without Allow unsigned extensions). If
the job fails, `extension-latest` goes without the Safari app until a release has one again. A certificate that doesn't match
`APPLE_TEAM_ID` fails the job. The per-change builds in `extension-release.yml` never sign: they run pull request code.

**Signing locally**, with the certificate in your login keychain: store the notarization key once, then build:

```bash
xcrun notarytool store-credentials thingport-notary --key AuthKey_KEYID.p8 --key-id KEYID --issuer ISSUER-ID
SAFARI_SIGN_TEAM_ID=TEAMID SAFARI_NOTARY_PROFILE=thingport-notary npm run zip:safari
```

`scripts/safari.sh` lists the variables: `SAFARI_SIGN_TEAM_ID` picks the team's Developer ID certificate
(`SAFARI_SIGN_IDENTITY` picks one by name or SHA-1 instead), and `SAFARI_NOTARY_PROFILE` or
`SAFARI_NOTARY_KEY_PATH`/`_KEY_ID`/`_ISSUER` turn on notarization. Xcode builds the app signed ad hoc and the
script signs it again, extension first, with the hardened runtime and a secure timestamp, keeping Xcode's sandbox
entitlements but dropping `get-task-allow` (which notarization rejects). It then submits it with `notarytool`,
staples the ticket and checks it with `spctl`.

## Regenerating the icons

The toolbar icon PNGs (`public/icons/thingport-icon-{color,dark}-{16,32,48,128}.png`) and
`src/assets/thingport-icon-color.svg` (inlined into the popup header and the in-page UI) are
rendered once from `frontend/src/assets/logos/thingport-icon-{color,dark}.svg` and checked in
rather than built on the fly -- with a tighter `viewBox` than the source files use. The source
SVGs' own 80x80 canvas leaves a fairly generous margin around the glyph (fine at logo size, but at
a 16-19px toolbar icon it reads as "too small" -- most of the square is empty). This crops to the
glyph's actual bounding box (including its stroke width) plus a small ~6% padding: `4 4 72 72`
instead of `0 0 80 80`. Regenerate (e.g. after the source SVGs change) from the repo root -- if the
glyph's proportions change, recompute the crop rather than reusing `4 4 72 72` as-is:

```bash
node -e "
const sharp = require('./backend/node_modules/sharp');
const fs = require('fs');
const sizes = [16, 32, 48, 128];
const jobs = [
  ['frontend/src/assets/logos/thingport-icon-color.svg', 'extension/public/icons/thingport-icon-color', 'extension/src/assets/thingport-icon-color.svg'],
  ['frontend/src/assets/logos/thingport-icon-dark.svg', 'extension/public/icons/thingport-icon-dark', null],
];
(async () => {
  for (const [src, outBase, svgOut] of jobs) {
    const svg = fs.readFileSync(src, 'utf8').replace('viewBox=\"0 0 80 80\"', 'viewBox=\"4 4 72 72\"');
    if (svgOut) fs.writeFileSync(svgOut, svg);
    for (const size of sizes) {
      await sharp(Buffer.from(svg), { density: 384 }).resize(size, size).png().toFile(\`\${outBase}-\${size}.png\`);
    }
  }
})();
"
```
