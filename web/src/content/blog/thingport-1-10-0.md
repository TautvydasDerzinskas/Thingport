---
title: "Thingport 1.10.0: Every file a model comes with, and one container to run it all"
description: "Thingport 1.10.0 finishes the Supporting files feature: imports keep a model's instructions and CAD sources, uploads sort themselves, and missing files come back. Studio's panels go where you want them, the storage browser finds and frees space, Explore gets a search, and Thingport now runs in one container."
pubDate: 2026-12-20
tags: ["release", "one-container", "supporting-files", "studio", "storage", "self-hosting"]
decor: winter
---

Just in time for the holidays, Thingport 1.10.0 is here: a present for your library, wrapped and ready to unpack.

A model is more than its STL. There's the assembly guide, the parts list, the CAD source you'll want when something
doesn't fit, the README that says which way up to print it. Until now, most of that stayed behind on the site you got
the model from.

**Not any more.** Thingport 1.10.0 finishes the **Supporting files feature**. Imports keep every file a model comes
with, uploads and zips sort themselves, and a file that goes missing comes back from its site in a click. Everything
you need to print a model, in one place, in your library.

There's more in 1.10.0. You can also:

- **Run Thingport in one container**: one image, one version, simpler to run and to update.
- **Put Studio's panels where you want them**: left, right, bottom or floating over your design.
- **See what fills your storage**, and free it up, with a real storage browser.
- **Search Explore** for the models and collections people share.
- **See the slicer settings** of the 3MFs you upload yourself.

## Thingport moves into one container

Thingport has always run as two containers, the web app and the server, beside a database. From 1.10.0, it runs in
**one**: the web app and the server in a single image, with one version for both. It can even bring its own database, for
setups that want nothing else running.

![The update check on a two-container instance: one container is here, with How to move](../../../../release-notes/screenshots/1.10.0-one-container.webp)

It's simpler to run and simpler to update, and it's what NAS app stores, such as Unraid's, TrueNAS's and CasaOS's, can
list. Moving over takes a few minutes and keeps everything: your models and files, your accounts and settings, and your
address, so the Thingport Grab extension, the Thingport Bridge desktop helper, MCP clients and API tokens carry on as
they were.

**The two-container setup isn't going anywhere yet.** It keeps working and gets every update until **Thingport 2.0.0**,
which is at least five releases away. But that's where Thingport is heading, so we encourage everyone to move over when it suits you. The update
check in Administration says which setup your Thingport instance runs, and links straight to the guide. Everything's in
[Move to one container](/docs/guides/one-container/), with steps for Unraid, TrueNAS SCALE, CasaOS and Portainer.

## Supporting files: every file a model comes with

In 1.8.0, supporting files got a tab of their own on a model's page. In 1.9.0, you could add your own. Now the feature
is complete: **imports keep them too**.

![Christmas snowflake ornaments from MakerWorld, with the guides and CAD source its import kept](../../../../release-notes/screenshots/1.10.0-supporting-files.webp)

- **Every site that offers them**: Thingiverse, Printables, MakerWorld, Cults3D, MyMiniFactory and the rest. A model's
  instructions, parts lists, drawings, CAD sources and extra pictures come in beside it, each marked with the site it
  came from.
- **Up to a limit your admin sets**, under **Site files kept per model** on the Administration → Storage page, so
  nobody's disk fills up with someone else's renders.
- **An Include supporting files switch** on each import, in the Thingport Grab extension too, for when you only want the
  model files.

And when a file goes missing from storage, a folder deleted by mistake or a backup restored without it, the model says
so. **Restore from** the site fetches it again into its own place, or **Remove entries** drops it. To do that across your
whole library at once, the repair dialog has a new **Supporting files** tab.

![Two files gone from storage, and Restore from MakerWorld to bring them back](../../../../release-notes/screenshots/1.10.0-missing-files.webp)

More in [Supporting files](/docs/features/supporting-files/).

## Uploads that sort themselves

Drop in a few files, a folder or a zip, and Thingport works out what becomes a model. When there's a real choice to
make, one **Import as** dialog asks it: **One model**, **Per folder** or **Per file**, with a count of what each makes,
such as "2 models · 3 plates · 1 supporting file", before anything is saved. Tick the files you want and leave out the
rest.

![Import as: a folder of Christmas decorations, three models with their guides and pictures](../../../../release-notes/screenshots/1.10.0-import-as.webp)

Nothing is skipped quietly any more. READMEs, PDFs and CAD sources are kept beside the model as supporting files, and a
design that's only a script, a CAD file or a sliced file becomes a model of its own, with **Customize** or **Download**
on its page. More in [Upload files and ZIPs](/docs/guides/upload-files/).

## Studio's panels, where you want them

Studio's side panels used to stay where they were put. Now each of them, **Profiles**, **Properties**, **Print** and
**Parameters**, has a coloured icon on a rail at the edge of the view.

![Studio arranged: Profiles on the left, Properties on the right, Print along the bottom](../../../../release-notes/screenshots/1.10.0-studio-panels.webp)

- **Drag an icon** to the left, right or bottom rail, or onto the view to float the panel as a window.
- **Pin a panel** to keep it open beside its rail, or unpin it to have it open over the view and close when you're done.
- **Profiles are boxes** holding their plates, with their preset, material and filament colours on top.
- **Double-click** anything in the tree, and the panel for it opens: an object opens Properties, a profile or a plate
  opens Print.

Lost track? **Reset layout** in the status bar puts every panel back. More in [Studio](/docs/guides/studio/).

## See what fills your storage, and free it up

**Browse files** on the Administration → Storage page is now a real storage browser. A folder tree sits beside the list,
and every folder shows its size, split by kind, and its share of the folder it's in. **Search all storage**, or pick a
chip, such as Pictures, Supporting files or **Missing**, to list every matching file across all folders, the biggest
first.

![Browse files, searching all storage for christmas: every match, the biggest first](../../../../release-notes/screenshots/1.10.0-storage-browser.webp)

Every file has a **⋮** menu to download it, open its model, restore it from its site or delete it. Model files and
pictures are never deleted from here.

Need room? **Free up space** has a new **Supporting files** task. Pick the kinds and formats to clear, such as the
renders and archives that came with imports, and a dry run shows how many files and how much space would go, and whose
they are, before you start. **Show these files** lists them in the storage browser. Files people added themselves stay
by default. More in [Storage](/docs/features/storage/#free-up-space).

## Also new

- **Search Explore**: Explore has a search box for the models and collections people share, on your Thingport instance
  and on connected instances.
- **Your own 3MFs show their slicer settings**: upload a 3MF from Bambu Studio, OrcaSlicer, PrusaSlicer or Cura, and its
  page shows the printer, layers, infill and plates, and the time and filament when it was sliced, just like a 3MF
  imported from MakerWorld.
- **Printed or not printed, as a filter**: the models filters have **All**, **Printed** and **Not printed**, in place of
  the Most printed sort.
- **Sliced files show their own picture**: a G-code plate's card shows the picture its slicer saved in it.
- **Set the upload size limit once**: one `UPLOAD_MAX_MB` line in `.env` sets it for the web server and Thingport alike.
  See [Size limit](/docs/guides/upload-files/#size-limit).
- The Publishing wizard trades its warning boxes for short notes, and says when a site wants real photos.
- On the dashboard, dropping a panel onto one of its size swaps them, and a new widget goes on top.
- One click on the count chip clears a selection of models.

## Fixes

- Thingiverse downloads work again, and NSFW things import through the Thingport Grab extension or your own Thingiverse
  sign-in.
- The model page's **⋮** menu no longer scrolls into empty space.

## Thank you

Thanks to everyone whose reports and requests made it into 1.10.0:

- [scubanarc](https://github.com/scubanarc) asked for everything Thingiverse offers with a model, not only its model
  files: imports from every site now keep a model's other files.
- [bwh](https://github.com/bwh) asked why the READMEs in uploaded folders didn't show: uploads, folders, zips and the
  consume folder now keep them as supporting files.
- [pleasantone](https://github.com/pleasantone) asked for designs published only as CAD files, now kept as models, and
  reported Thingiverse's NSFW things failing to import, now fixed.
- [JcMinarro](https://github.com/JcMinarro) asked for script-only things with no STL, which now import as models you
  can customize.
- [nraboy](https://github.com/nraboy) asked for the slicer settings of an uploaded 3MF.
- [WantPinkHair](https://github.com/WantPinkHair) asked to set the upload size limit in one place.
- [IaMs12](https://github.com/IaMs12) asked for a search across the models and collections people share.

Keep them coming: the [issues](https://github.com/TautvydasDerzinskas/Thingport/issues) are where the next release
starts.

## Get it

On the one-container setup, or still on two, pull the new images and restart, as in [Updating](/docs/install/#updating):

```bash
docker compose pull && docker compose up -d
```

Built from a checkout instead? Pull the code and build the images again:

```bash
git pull && docker compose up -d --build
```

Then, when you have a few minutes, [move to one container](/docs/guides/one-container/). The Thingport Grab extension
updates itself through your browser's extension store.

## Happy holidays

That's the last release of 2026. Thank you to everyone who ran Thingport this year, imported and printed with it, and
reported, asked and suggested what made it better. Wishing you all a happy festive season, a warm and restful break,
and a happy New Year. See you in 2027, with plenty more to print.
