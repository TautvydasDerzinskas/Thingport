# <img src="../assets/providers/thingiverse.svg" alt="" width="36" height="36" align="absmiddle"> Thingiverse

One of the oldest and largest libraries of user-made 3D printable designs, most of them openly licensed. Thingport reads
it through an App Token an admin sets once for the whole instance, or through each user's own Thingiverse account.

| At a glance    |                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------- |
| Sign-in        | One App Token for everyone, set by an admin, or [your own account](#your-own-thingiverse-account) |
| Thingport Grab | Optional -- imports straight from Thingiverse pages, and connects your own account                |
| FlareSolverr   | **Recommended** -- without it, imports fail whenever Cloudflare challenges the server             |
| Imports        | Models, collections, anyone's likes, [synced collections](../guides/synced-collections.md)        |
| Publishing     | Files and pictures, as a draft or public, with [your own account](#your-own-thingiverse-account)  |

## What comes in

- Every model file of the thing, its photos, description, tags, category and author.
- The thing's other files (instructions, documents, drawings, pictures not in its gallery), up to
  [Site files kept per model](../features/storage.md#site-files-kept-per-model). A thing whose design is only in an
  archive (`.zip`, `.tar`, `.tar.gz` or `.tgz`) has it opened. A thing with no mesh or laser file takes its G-code, CAD
  and script files as its own: a G-code becomes a plate, the CAD files kept beside it, and with no G-code either, a
  script or CAD file makes it a model with no plates, standing on it.
- Collections, and anyone's **Likes** page, to import or keep in sync.
- Things marked NSFW, with [Grab or your own account](#nsfw-things).

## Setup

Instance-wide and admin-configured (**Configuration → Providers → Thingiverse**, or **Administration → Providers →
Thingiverse App Token**): one token serves every user's Thingiverse imports. Other users see Thingiverse as connected
once an admin has set it up. Without one, each user can connect [their own account](#your-own-thingiverse-account)
instead.

1. Sign in to Thingiverse, then go to [thingiverse.com/apps/create](https://www.thingiverse.com/apps/create).
2. Register a new app. The name and description don't matter; pick an Application Type that doesn't ask for a redirect
   URL, such as "Desktop" or "Mobile" -- a "Web App" asks for OAuth details you don't need.
3. Thingiverse shows an **App Token** for it. It's not your password, but a permanent credential tied to that app.
4. Right-click **Thingiverse** in Thingport's **Configuration → Providers**, choose **Connect** and paste it. Thingport
   checks the token with Thingiverse before storing it, so a mistyped or revoked one is turned down at once.

Treat the token like a password. If it's ever exposed, revoke it from your Thingiverse account's Apps page and make a
new one.

## Your own Thingiverse account

Each user can connect their own Thingiverse account. [Publishing](../features/publishing.md) to Thingiverse needs it,
and while an admin has set no App Token, your imports use it too, so you can import from Thingiverse without asking an
admin. Only your own imports and publishing use it, nobody else's. Its tile's corner badge turns from grey to coloured
once publishing works.

Thingiverse hands a sign-in only to an app, so you register one of your own first. It takes a minute, once:

1. Sign in to Thingiverse, go to [thingiverse.com/developers/my-apps](https://www.thingiverse.com/developers/my-apps)
   and create an app. Any name and description will do. Set its **Callback URL** to exactly
   `https://www.thingiverse.com/`.
2. Right-click **Thingiverse** in Thingport's **Configuration → Providers** and choose **Your Thingiverse account**.
   Paste your app's **Client ID** (not its secret or App Token) and click **Next**.
3. Click **Allow on Thingiverse**, and allow your app on the page that opens. Thingiverse then lands on its home page:
   - With [Thingport Grab](../../extension/README.md) paired with your Thingport instance, that's it: Grab hands the
     sign-in to Thingport and closes the tab.
   - Without it, copy the whole address of that page (it ends in `access_token=…`) and paste it under **No Grab?** in
     the dialog.

Thingport checks the sign-in with Thingiverse before keeping it, then shows whose account it is. Once you've allowed
your app, Thingiverse skips its Allow page, so connecting again goes straight through.

If Thingiverse later turns the sign-in down (say you deleted the app), Thingiverse shows as signed out under
**Configuration → Providers** from the next time Thingport reads Thingiverse with it: connect again from the same menu
item. **Disconnect** there makes Thingport forget the sign-in; to revoke it on Thingiverse too, delete the app from your
apps page.

## NSFW things

Thingiverse shows a thing marked NSFW (not safe for work) only to a signed-in account that has NSFW content turned on
in its settings. The App Token isn't an account, so Thingport can't read those things with it. It imports them one of
two ways:

- **With [Thingport Grab](../../extension/README.md):** open the thing on thingiverse.com while signed in and click
  **Import** in Grab's panel. Grab reads the thing in your tab and hands it to your Thingport instance, which downloads
  its files as usual.
- **With [your own account](#your-own-thingiverse-account):** once it's connected and allows NSFW content, imports
  from the app, collections and synced collections read NSFW things with it.

Otherwise the import fails with a message saying so. In a collection, those things count as unavailable, and the rest
come in.

## FlareSolverr

Thingiverse sits behind Cloudflare, which sometimes challenges servers. Set up
[FlareSolverr](../PROVIDER_SETUP.md#flaresolverr) under **Administration → Connections** so those imports get
through.

Configuring the URL under **Administration → Connections → FlareSolverr** enables this fallback. Requests try the
guarded direct connection first. On a 429 or Cloudflare challenge, the fallback sends the App Token, or the user's own
account's token (`access_token`), in the URL to the configured solver; ordinary credential rejections do not use it. The
solver and its logs may receive this secret. Use a private, isolated solver: its browser navigation and third-party
requests are outside Thingport's per-hop destination guard. Clearing the solver URL disables fallback for every provider
and leaves direct requests active.
