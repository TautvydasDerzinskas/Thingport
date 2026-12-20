# Import from MakerWorld, Printables, Thingiverse and more

Thingport keeps a real copy of every model you import: its files, photos, title, description, tags, author and a link
back to where it came from. If the original page disappears, the model is still in your library.

It imports from 25 sites: MakerWorld, Printables, Thingiverse, MyMiniFactory, Snapmaker Space, MakerOnline, Creality
Cloud, NexPrint, Thangs, Cults3D, eufyMake, Pinshape, OwlCAD, Toymakr3D, Makerables, CGTrader, GrabCAD, Meshy, PIXUP,
Fab365, 3DExport, QIDI Maker, VoxelShare, YouMagine and Redpah.

## Ways to import

- **Paste a link.** Click **Add → Import** and paste a model link from any of them, or a direct link to a model,
  sliced, script or CAD file: a script or CAD file comes in as a model with no 3D files. A direct link to a ZIP or TAR
  becomes one model of the files in it, each in its folder, as an upload of them would. Paste several links, one per line, and they join the [import queue](#the-import-queue) as one import. You can also
  paste a link straight into the search bar. **Include supporting files**, under the links, keeps the
  [site's other files](#what-comes-with-a-model) or none, for that import. It starts on, or as you left it last in that
  browser, and is off when your admin keeps none of them.
- **Use Thingport Grab.** The [browser extension](../../extension/README.md) adds a Thingport button to model pages on
  all 25 sites (MakerWorld, Printables and Thingiverse straight away, the others once you allow them, with a single
  click in its popup), so you can import without leaving the page, file the model into a collection or a new one, and
  import whole collections. Its import panel has the same **Include supporting files** switch, which it remembers for
  every import it makes. **Pair with Thingport** in its popup connects it: you approve the browser in Thingport, and
  no password is saved in the extension. This is the recommended way to import.
- **Or use the bookmarklet.** Without the extension, drag the [bookmarklet](../guides/bookmarklet.md) to your
  bookmarks bar: clicking it on a model's page opens Thingport with the link already in the import dialog.
- **Import a collection or your likes.** Paste the link of a collection or another list, and pick which models to
  bring in. Besides collections, your private ones on PIXUP, 3DExport, QIDI Maker and VoxelShare included, that's anyone's likes on
  Thingiverse, Cults3D, Pinshape and GrabCAD, anyone's PIXUP wishlist, your own likes on Creality Cloud, Thangs,
  eufyMake, Toymakr3D, CGTrader, QIDI Maker, VoxelShare and Redpah, your CGTrader and YouMagine wishlists, your Fab365 favourites, your 3DExport Default
  Collection and the projects you saved on Makerables. MakerWorld collections, and your Snapmaker Space likes and bookmarks from your profile's
  Interactions tab, are imported with Thingport Grab. [Providers](../PROVIDER_SETUP.md#at-a-glance) shows which lists
  each site has.
- **MakerOnline, and OwlCAD's CAD projects, go through Thingport Grab.** MakerOnline hands out its files only to its
  own pages, and an OwlCAD CAD project has no file until OwlCAD's own editor builds one. So a MakerOnline link pasted
  in Thingport, a MakerOnline collection or your likes imported here, a synced MakerOnline collection and an OwlCAD
  CAD project pasted here all wait for Grab: the next time you open the site in a browser with Grab, it imports them
  there.
- **Keep a collection in sync.** A [synced collection](../guides/synced-collections.md) imports models added to it on
  the provider later, on its own.

## What comes with a model

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/50_model_print_profiles.png">
  <img src="../../frontend/src/assets/screenshots/light/50_model_print_profiles.png" alt="A model's print profiles as picture tiles, the picked one with its print time, filament, plates, printer and settings" width="100%">
</picture>

- Its model files, or on MakerWorld, Snapmaker Space, MakerOnline, Creality Cloud, NexPrint, eufyMake, QIDI Maker and VoxelShare its
  print profiles instead, where it has any: the one the link points to, all of the designer's, or the community's too. Each
  profile becomes its own file on the model. Ones left out, or that failed, can be added later: while the model in your
  library lacks any of the page's profiles, Thingport Grab shows its icon there and adds just those. Profiles the model
  has aren't downloaded again, though a file from before Thingport kept track of profiles may be, once, to recognise
  which profile it is. The model page shows them as profiles, above **Open**: each one's name, whether the designer or
  the community made it (the designer's come first), its print time, filament by colour, plates, printer and settings,
  from the site and from the profile's own 3MF. The [3D preview](3d-previews.md) shows the picked profile's plates. A
  model imported before Thingport kept these reads them the first time you open it. How they're shown, or whether to
  show them as plain files instead, is in [Appearance](appearance.md).
- The folders its files are in, where the designer sorted them into some: the folders on Printables and GrabCAD,
  PIXUP's file groups, MyMiniFactory's archives, Makerables' uploaded zips (each a folder named after it), the folders
  inside any zip a site hands over (Cults3D's, for one), or a model copied from a
  [connected instance](connected-instances.md). They are often its variants (sizes, supported or not), so the model
  page lists the files under a heading for each folder, and a folder that every file is in, such as one named after the
  model, is left out. Files in different folders may share a name. What a computer leaves in a zip (`__MACOSX`,
  `.DS_Store`, `._` files, `Thumbs.db`, `desktop.ini` and other hidden files) is never imported, nor offered when you
  pick a zip's files. [File kinds](file-kinds.md) lists what Thingport reads each file as.
- **The site's other files**, the ones it lists beside the model's: instructions, documents, drawings, pictures not in
  its gallery and archives, as [supporting files](supporting-files.md), up to **Site files kept per model** (100 MB
  unless an admin picks another; see [storage](storage.md#site-files-kept-per-model)). A picture that copies one of the
  gallery's photos byte for byte, a program, a CG scene and what a computer leaves among files are never kept, and a
  site's `LICENSE.txt` is kept as `LICENSE (original).txt` beside the one Thingport writes. A file that doesn't come,
  or doesn't fit, is left out: the model imports without it, and its import in the queue shows **N files not kept**,
  which opens their names and why. With **Include supporting files** off, an import keeps none of them, though the
  model's own files, a script or a CAD file it stands on, still come. Each one kept remembers where it was on the site, so one lost later
  [comes back](supporting-files.md#when-a-file-is-missing) from the model's page. So far these come from what
  **Thingiverse**, **Printables**, **Makerables**, **Pinshape**, **YouMagine** and **Redpah** list (Printables' G-codes,
  SLA files and CAD files, Makerables' NC and CAM files and YouMagine's "Other files" among them), from what the zip of
  **MakerWorld**, **Cults3D**, **Toymakr3D**, **PIXUP**, **Fab365** and **Thangs**, and the archives or library files of
  **MyMiniFactory**, hold beside the design, from the design's raw files on a MakerWorld model imported by a print
  profile (a profile's 3MF carries none, and asking for them uses one of the account's daily downloads, so only when
  the design lists such a file, and through Thingport Grab only from a version with the switch), and from the
  documents and pictures of the catalogue sites, **CGTrader**,
  **GrabCAD** and **3DExport**, never the design in its other formats. From the print-profile sites, **NexPrint**,
  **Creality Cloud**, **eufyMake**, **Snapmaker Space**, **VoxelShare** and **QIDI Maker**, they're what a profile's zip
  holds beside its plate (eufyMake's, VoxelShare's and QIDI Maker's profiles are one 3MF each), what a model without
  profiles lists or zips beside its design, Snapmaker Space's documents and VoxelShare's listed files; a profile added
  later to a model you have brings its own, within what's left of the limit beside the files the model keeps.
  **MakerOnline** hands its files only to Thingport Grab, so its extras come when Grab signs them: everything the model
  lists beside a profile but its script, or beside a model without profiles what makes nothing on its own (a guide, a
  picture). Grab signs them after the model's own files, within 15 seconds each and a minute in all, showing no puzzle
  for them; one it doesn't sign is listed as not kept. Only a Grab version with the switch signs them, and an import
  that waits for Grab keeps the switch it was started with. On
  NexPrint, Creality Cloud, Snapmaker Space and MakerOnline, a profile of only a G-code imports with it as its plate. Where a site hands over a model's files in one
  archive (a `.zip`, `.tar`, `.tar.gz` or `.tgz`), it's opened when it holds the design; a `.7z` or `.rar` is kept as a
  file. A zip from one of those seven with no model or laser file in it still imports when it holds a CAD, sliced or
  script file: its sliced files are plates, and its CAD files and scripts make a model with no plates. A design with no
  model or laser file from one of the sites that list their files, or the catalogue sites, imports the same way from the
  ones it lists, except from a zip Pinshape lists, whose CAD files don't import yet. A zip with none of those, only a PDF say, doesn't import from the zip sites, and from MakerWorld it's
  the model's file itself. PIXUP still leaves out a variant of nothing but sliced files before downloading it.
- The OpenSCAD script it was generated from, where its creator shared one, whichever site it came from, so it can be
  [customised and generated again](supporting-files.md#models-you-can-generate-again). MakerWorld also says when a
  creator kept the script back, and the model is marked **Script not shared**. On a MakerWorld page, Thingport Grab
  says before you import whether the script comes along.
- The photo gallery, the formatted description, tags and, where the site gives one, its category, which Thingport maps
  to your own [categories](organize-and-search.md).
- The author, where the site names one, with their avatar and profile, linked to an [author page](authors.md).
- Its [licence](licenses.md), as the site lists it, with any terms the site or creator added.

If a detail couldn't be fetched at the time, such as the author, **Fetch missing details** on the model page tries
again.

## Link a model you already have

A model you uploaded yourself can be linked to its page on any of the 25 sites, without importing it again. Choose
**Link to a provider** in the model page's **⋮** menu, or on the Models page with the Folders view on, in a card's **⋮**
menu or, with exactly one model selected, the selection toolbar. Paste the model's link, check the preview, and link it.

- **What it brings:** the page's pictures, description, tags, author and licence, and the provider's badge and link. The
  pictures go ahead of your own, so its cover becomes the model's, and your own stay. Tags are added to yours. The
  description and author replace what's there, where the site has them, and that can't be undone. A title you set stays.
- **What it leaves alone:** your files. Nothing is downloaded, so the page's other files and print profiles don't come.
- **Category:** the model stays where it is. If the site's category maps to one of yours, it's suggested on the model
  page, to accept or reject like an AI suggestion, and works without AI. An AI run replaces it with its own answer, or
  clears it if nothing fits.

A linked model counts as imported from then on, so importing the same link later won't bring the page's files. On sites
with print profiles, importing a link to one of its profiles still adds that profile. A page can only be linked to one
model.

## Links to the model's other pages

A model can also show where else it is: its page on another site, as a small badge beside its source's badge on the
model's picture. Hover the picture and click **+**, or choose **Add a link to another site** in the model page's **⋮**
menu, and paste the page's link. Only the link is kept: nothing is read from the site, so it works offline, and the
model's details stay as they are. A click on a badge opens the page, and right-click opens its menu to copy or remove
the link. On a touch screen a tap opens that menu, with **Open** first. Past three sites, the badges merge into one ring
of the sites' colours with how many there are, as a collection's sources do: click it to see them all. The model's card
in a list shows them the same way. A model can have up to 30 links, and its source's page isn't one of them: linking a
model to a page it has a link to makes that page its source and removes the link.

## The import queue

Imports run one at a time for the whole server, in the order they were added. Whatever you add in Thingport joins this
line: the **Add** dialog closes straight away and tells you your place, and a notification says what came in when it's
done. A model you already have is never imported twice, so importing the same collection again only brings in what's
new.

Everyone has their own queue, under **Add** in the top bar, which opens onto your imports at a glance: how many are in
each section below, what's running or needs you, and **Open** for the queue itself. **Add** also shows imports you
started: a ring while one runs, your place while one waits, with the details in its tooltip, a tick when they've
finished, and a badge when one needs attention or all that's left is on hold. Other people's imports never move it, and
your [synced collections](../guides/synced-collections.md#how-it-works) only reach it through that badge. **Import** at
the top of the queue starts another without leaving it.

- **Importing** is what's running. **Pause** stops a list of links after the link it's on. Anything else that's running
  goes on to its end.
- **Needs attention** is what failed or was cut off, with the reason. A MakerWorld import its CAPTCHA stopped reads
  **Waiting for puzzle** instead, if you have [Thingport Grab](../../extension/README.md) paired: a banner over the
  queue sends you to MakerWorld with **Solve on MakerWorld**, where Grab offers to open MakerWorld's puzzle and then
  finishes the imports. **Retry** still works once the CAPTCHA clears.
- **Waiting** is what's **In line**, which starts by itself, and what's **On hold**, which doesn't until you start it.
  **Hold** takes an import out of the line.
- **Finished** keeps what's done until you clear it. An import that left some of a site's other files out says how
  many under its name; open it to see which, and why.

**Start** and **Retry** put an import at the back of the line, so nobody's number ever goes up. Each section also has a
button for all of its imports at once.

Other people's imports show in your line as **Private import** rows, which say nothing about whose or what they are.
Admins can switch the dialog from **Mine** to **Everyone** to see everyone's imports by person and act on them.

### What's outside the line

**Add to the queue** in Thingport Grab sends a link to your queue, where it stays on hold until you start it. To have
those links go straight into the line, turn on **Start links from Grab automatically** under the dialog's cog. It's your
own setting, and links already on hold stay there.

Grab's **Import** button and [MCP](../guides/mcp.md) imports start at once, beside the line: they don't wait for it, and
it doesn't wait for them. A single model brought in that way isn't listed in the queue. Longer ones from Grab, such as a
collection on most sites, show under **Importing**, and can't start while one of your imports is running, a synced
collection included. API clients start at once too, unless they
[ask for the line](../PROVIDER_DEVELOPMENT.md#what-never-changes).

[Synced collections](../guides/synced-collections.md#how-it-works) run in a lane of their own, beside the line too.

### What can be retried

Fix the cause first, such as a sign-in. What **Retry** does then depends on the import:

| Import                              | Retry                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| A link or a list of links           | Runs the links that failed, and any it never reached.                                               |
| A collection, likes, print profiles | Runs the whole request again, skipping what's already in your library.                              |
| A ZIP                               | Isn't offered: nothing records which files came in. Delete it and start a new import with the rest. |

A collection or print profiles started with Grab's **Import** button, or before Thingport had this queue, saved no
request, so it can't be retried either. Import it again instead: what you already have is skipped.

### After a restart

Imports in line keep their place, and imports on hold stay on hold. What was running when the server stopped:

- **A link or a list of links:** the link it was on is marked done if its model was saved before the stop, or failed
  if it wasn't, in which case nothing of it is in your library: retry it. The rest carry on from the same place in the
  line.
- **A collection, likes, a ZIP or print profiles:** it goes to **Needs attention**, as some of it may already be in your
  library. Check before retrying.
- **A synced collection:** it [carries on by itself](../guides/synced-collections.md#how-it-works).
- **Anything started outside the line:** it isn't picked up again.

An import that shows no activity for an hour also stops with an error, so the line moves on. If **Retry** isn't offered
on it, restart the server.

### For admins

- `IMPORT_STALL_LIMIT_MINUTES`, added to the `thingport` service's `environment` in `docker-compose.yml` (`backend` on
  the two-container setup), sets how long an import may show no activity before that happens. The default is `60`.
- Switching the database under **Administration → Connections** is refused while anything is importing, in the line or
  outside it. Pause it or let it finish, then try again.
- Going back to an older version: imports in line never run there, and its import queue page can fail to load while
  there are any. Before you pin the older image, run this on the database, and they show there as paused:

  ```sql
  UPDATE "ImportJob" SET "status" = 'PAUSED' WHERE "status" = 'QUEUED';
  ```

- On the two-container setup, keep the frontend and backend images on the same version. An older frontend has no queue for members to open, so a
  link they send with Grab's **Add to the queue** stays on hold, and only an admin on the old page can start it.

## Before you start

MakerWorld needs your session cookie, Printables your own sign-in for its files (Thingport Grab sends it) and
Thingiverse an App Token set by an admin, while eufyMake, OwlCAD, Makerables, QIDI Maker and VoxelShare work with no
setup, and so do Redpah's free models. The other sites each need a key or your own sign-in, which Thingport Grab mostly
hands over for you. MakerOnline's files come only through Grab, and CGTrader's downloads also need Grab or
[FlareSolverr](../PROVIDER_SETUP.md#flaresolverr) to get past its bot check. [Providers](../PROVIDER_SETUP.md) compares
what each one needs, with a setup page per site. Admins can also
[turn a provider off](../PROVIDER_SETUP.md#turning-a-provider-off) for the whole instance, and then nothing is imported
from it.

Imported models can be categorized and their descriptions cleaned up on the way in with the optional
[AI features](../guides/ai.md).
