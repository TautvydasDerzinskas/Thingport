# <img src="../assets/providers/printables.svg" alt="" width="36" height="36" align="absmiddle"> Printables

Prusa Research's free model repository, formerly PrusaPrinters. Its public API reads models with no account or key,
but it hands a model's files to signed-in users only, so imports need your Printables sign-in, which Thingport Grab
sends.

| At a glance    |                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| Sign-in        | Yours, for the files, private collections, likes and [publishing](../features/publishing.md)              |
| Thingport Grab | Recommended -- sends the sign-in, reads your private collections and likes                                |
| FlareSolverr   | **Recommended** -- without it, imports fail whenever Cloudflare challenges the server                     |
| Imports        | Models, public and private collections, your likes, [synced collections](../guides/synced-collections.md) |

## What comes in

- Its model files and scripts, its photos, description, tags, category and author. A design with no model or laser
  file imports from its CAD, sliced or script files: its sliced files are plates, and a CAD file or script makes a
  model with no plates.
- The other files it lists -- G-codes, SLA files, CAD files beside the model's, documents -- as
  [supporting files](../features/supporting-files.md), up to the
  [limit on a site's files](../features/storage.md#site-files-kept-per-model). Printables counts a download for every
  file link it hands out, so a link is asked for only once the file's listed size fits, and none with the limit Off.
- Public collections, read with nothing.
- Your private collections and your likes. Printables shows these to you alone, so Thingport can't read them on its
  own: with [Thingport Grab](../../extension/README.md) in a browser where you're signed in to Printables, Grab reads
  them while you're on Printables, at most once an hour, and sends them on. Synced ones get new models after your next
  visit rather than on a schedule.
- Its 3MFs come from PrusaSlicer as often as from Bambu Studio; other slicers open them as
  [adapted 3MFs](../features/adapted-3mf.md), and Thingport Grab downloads them adapted on Printables itself.

## Setup

Printables hands a model's files only to signed-in users, or to its own pages after a Cloudflare Turnstile check that
only a browser can pass. So to import, and to [publish your models](../features/publishing.md), Thingport needs your
Printables sign-in: its `auth.access_token` cookie. Open printables.com signed in, with Thingport Grab, and Grab sends
it. Or double-click Printables in **Configuration → Providers** and paste it there: the form's steps show where to
copy it from, the Cookie request header of any printables.com request in your browser's developer tools, which holds
it. Its tile is grey until Thingport has a sign-in, coloured with a tick while it works, and shows a cross once it runs
out.

The sign-in lasts about two hours and only your browser can renew it. Grab sends it when you open Printables, and
each new one the site renews while it's open, so an import started from a Printables page has a fresh one. An import
started later, from the app, the import queue, MCP or a sync, may find it run out: it fails with a request to visit
printables.com signed in. While your browser is open with Grab, Grab also renews it within ten minutes of such a
failure, so retrying then works too. A publish starts only with a fresh one; one already going that finds it run out
waits, and Grab renews it the same way. Without Grab, paste a fresh one when an import or a publish needs it.

Printables sits behind Cloudflare, which sometimes challenges servers. Set up
[FlareSolverr](../PROVIDER_SETUP.md#flaresolverr) under **Administration → Connections** so those imports get
through.
