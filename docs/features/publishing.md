# Publish to MakerWorld, Printables, Thingiverse, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline and eufyMake

Share a model from your library without leaving Thingport. Pick **Publish to…** in the model's **⋮** menu, on its page
or its card, choose the site, and a short wizard sends its details, pictures and files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../frontend/src/assets/screenshots/dark/63_model_publish.png">
  <img src="../../frontend/src/assets/screenshots/light/63_model_publish.png" alt="Publish to several sites: MakerWorld, Printables, Thingiverse and Creality Cloud ticked among the ten, the model's title, description, tags and licence entered once" width="100%">
</picture>

## What you need

- **Your sign-in to the site.** Thingport publishes as you. In **Configuration → Providers**, a site's tile has a small
  publish badge: coloured when publishing works, grey with a slash when it needs your sign-in. Its tooltip says how.
  - **MakerWorld**, **Creality Cloud**, **NexPrint**, **QIDI Maker**, **VoxelShare**, **Snapmaker Space**,
    **MakerOnline** and **eufyMake:** connect your account, as for imports. VoxelShare's is its main site's, www.voxelshare.com, and Snapmaker Space's
    space.snapmaker.com's, which lasts a day: keep it renewed with Thingport Grab.
  - **Printables:** public imports need no sign-in, but publishing does, as do your private collections and likes. Open printables.com signed in, with Thingport Grab,
    and Grab sends it; or right-click Printables and paste it. A publish starts only with a fresh one. It lasts about
    two hours: a publish already going that finds it run out waits, and Grab renews it in your browser while it's
    open.
  - **Thingiverse:** connect [your own Thingiverse account](../providers/thingiverse.md#your-own-thingiverse-account),
    through an app of your own there. An admin's App Token, which imports can use, isn't enough: publishing goes as you.
    The wizard's **Connect** opens the same dialog.
- **Pictures:** MakerWorld takes 3 to 16, Printables 1 to 100, Thingiverse 1 to 20, Creality Cloud and NexPrint 1 to 9, QIDI Maker 1 to 10,
  VoxelShare 1 to 7, Snapmaker Space and eufyMake 1 to 16, MakerOnline 1 to 20.
  Real photos of prints suit them best.
- **Files the site takes:**
  - **MakerWorld** takes print profiles: a Bambu Studio 3MF for each, which it slices to check.
  - **Printables** takes the model's files as they are, in their folders: model files, G-codes, supporting files.
  - **Thingiverse** takes them as they are too, but keeps no folders.
  - **Creality Cloud** takes print profiles too: a Creality Print 3MF for one of Creality's printers for each, which it
    slices on upload. A Bambu Studio, OrcaSlicer or PrusaSlicer project goes as Creality Print's own for the printer you
    pick: Creality Cloud reads only those well.
  - **NexPrint** takes print profiles as well: an ElegooSlicer 3MF for one of Elegoo's printers for each. A Bambu
    Studio, OrcaSlicer or PrusaSlicer project goes as one for the Elegoo printer you pick.
  - **QIDI Maker** takes print profiles: a QIDI Studio 3MF for one of QIDI's printers for each. A Bambu Studio,
    OrcaSlicer or PrusaSlicer project goes as QIDI Studio's own for the QIDI printer you pick.
  - **VoxelShare** takes print profiles: a Flash Studio 3MF for one of Flashforge's printers for each, which it reads on
    upload. A Bambu Studio, OrcaSlicer or PrusaSlicer project goes as one for the Flashforge printer you pick.
  - **Snapmaker Space** takes print profiles for the Snapmaker U1 only: a Snapmaker Orca 3MF for it for each. A Bambu
    Studio, OrcaSlicer or PrusaSlicer project goes as one for the U1, and one whose presets name another printer brand
    is turned down, as Snapmaker Space does.
  - **MakerOnline** takes print profiles for Anycubic printers: an Anycubic Slicer Next 3MF for each, which it slices on
    upload. A Bambu Studio, OrcaSlicer or PrusaSlicer project goes as one for the Anycubic printer you pick.
  - **eufyMake** takes print profiles for the AnkerMake M5 and M5C: an eufyMake Studio 3MF for each. A Bambu Studio,
    OrcaSlicer or PrusaSlicer project goes as one for the printer you pick, a print profile for each of its plates, in
    one filament: a multi-colour model goes in one colour.

## The wizard

It has four steps, and opens on the last one when nothing is missing.

1. **Details:** the title, the description, the site's category, tags and licence, and whose the model is:
   - **Original**, your own design;
   - **Remix** of someone else's, naming the original's link (Printables and NexPrint ask what you changed in a field
     of their own; on MakerWorld, say it in the description, or its moderators remove the remix). Thingiverse shows a
     remix of a Thing as remixed from it, and credits any other original at the end of the description, unless its
     link is in the description already;
   - **Reupload** on Printables, Creality Cloud and NexPrint: someone else's model posted as it is, crediting its page.

   Printables also asks for a **summary** (up to 120 characters, started from your description) and whether the model
   was **made with AI**, as MakerOnline does. Thingiverse, VoxelShare, Snapmaker Space, MakerOnline and eufyMake need a
   **description** that shows something there: words, or a picture on the web. Pictures from this instance and HTML's
   tags don't go to a site; the words in HTML go as text. eufyMake takes up to 3,000 characters of it, counted as the plain
   text it gets, each web or email link's address written out, as the wizard counts it. On any site, a description's links and
   pictures may come to up to 1,000,000 characters written out, words and addresses, and the wizard checks it as you
   type. VoxelShare keeps only the **tags** it has already: the others are left out. Snapmaker Space takes up to 20 tags, leaving out one shorter than two characters;
   MakerOnline takes tags of up to 20 characters. eufyMake takes up to 20, and splits one at a space or a punctuation
   mark, as its form does.

2. **Pictures:** click the ones to send, in order. The first is the cover; the star makes another one the cover.
3. **Print profiles** (MakerWorld, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline,
   eufyMake): tick the 3MFs to publish and give each a title.
   Each is checked as the site would check it:
   - **Fixed in the copy:** Thingport changes the copy it uploads, such as naming the nozzle, merging objects that print
     into each other, or moving the wipe tower. The file in your library stays as it is.
   - **Fix in Bambu Studio** (MakerWorld), **Fix in Creality Print** (Creality Cloud), **Fix in ElegooSlicer**
     (NexPrint), **Fix in QIDI Studio** (QIDI Maker), **Fix in Flash Studio** (VoxelShare), **Fix in Snapmaker Orca**
     (Snapmaker Space), **Fix in Anycubic Slicer Next** (MakerOnline) or **Fix in eufyMake Studio** (eufyMake): something only the site's slicer can change. The site will likely turn it down until it's fixed.
   - A 3MF for another printer than the site's asks which of the site's printers to publish it for: Bambu Lab's on
     MakerWorld, Creality's on Creality Cloud, Elegoo's on NexPrint, QIDI's on QIDI Maker, Flashforge's on VoxelShare,
     the Snapmaker U1 on Snapmaker Space, Anycubic's that Anycubic Slicer Next has presets for on MakerOnline, the
     AnkerMake M5 and M5C on eufyMake.

   **Files** (Printables, Thingiverse): tick the files to send, shown in their folders. One model file or print is needed.

4. **Send:** choose how it goes:
   - **Draft** (MakerWorld, Printables, Thingiverse, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline):
     left on the site for you to finish there, with the first print profile where it takes print profiles. On
     Thingiverse it's an unpublished Thing.
   - **Private** (MakerWorld, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline,
     eufyMake): published for you only. MakerWorld checks it in a few minutes and MakerOnline publishes it at once;
     NexPrint, QIDI Maker, VoxelShare and Snapmaker Space review it first as they do a public model; make it public
     there. eufyMake makes every model public, so Thingport locks it straight after: for that moment it can be seen. If
     eufyMake won't lock it, the run says it's public and links to it, and tries again (not once eufyMake turned your
     sign-in down); lock or delete it there.
   - **Public:** for everyone. MakerWorld, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space and
     MakerOnline review it first (eufyMake doesn't), which takes longer and wants real photos of each print; Printables
     may hold it for approval. Thingiverse has no review: Thingport publishes it there and waits for Thingiverse to show
     it as published.

## Several sites at once

Pick **Publish to… → Several sites…** to send the model to more than one site in one go. Tick the sites at the top;
what they all get (title, description, tags, origin, licence and pictures) is entered once, and each site's own answers
sit under its name: its category, its print profiles or files, and what only it asks. The title shows a count for each
site's limit, and a site that takes fewer pictures gets the first ones. **Send** says which sites are ready and what the
others still need, and starts a run on each ready one; each then goes on as a single publish does.

## While it's sent

You can close the wizard: publishing goes on, and you get a notification when it's done or if the site turns it down,
with its reason. Thingport waits for each review, also across a restart. On MakerWorld and QIDI Maker, a model with
several print profiles goes in turns: the others are added once the site has let the model out, and each is reviewed on
its own. VoxelShare takes them all as the model goes for review, and reviews each on its own too; Snapmaker Space gets
them all with the model, and reviews them with it. MakerOnline gets the first with the model and the rest straight after,
before its review.

Once it's published, its page shows among the model's [links to its other pages](importing.md#links-to-the-models-other-pages).
**Stop** halts the run; what was already sent stays on the site, to finish or delete there.

## Models from other sites

A model you imported from another site goes as a remix of its page there, or on Printables, Creality Cloud and NexPrint
as a reupload, under what that page's licence allows: a reupload keeps it, a remix keeps it or takes one Printables
allows a remix of it. Either way it goes only under a licence the site offers: Creality Cloud's are the CC 4.0
licences, CC0 and its own, so a model under CC BY 3.0, say, isn't offered as a reupload there. Where nothing fits, the
model can't be published there. A model imported from a site can't be published back to it.
