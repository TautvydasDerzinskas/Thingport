# Publish to MakerWorld and Printables

Share a model from your library without leaving Thingport. Pick **Publish to…** in the model's **⋮** menu, on its page
or its card, choose the site, and a short wizard sends its details, pictures and files.

## What you need

- **Your sign-in to the site.** Thingport publishes as you. In **Configuration → Providers**, a site's tile has a small
  publish badge: coloured when publishing works, grey with a slash when it needs your sign-in. Its tooltip says how.
  - **MakerWorld:** connect your account, as for imports.
  - **Printables:** public imports need no sign-in, but publishing does, as do your private collections and likes. Open printables.com signed in, with Thingport Grab,
    and Grab sends it; or right-click Printables and paste it. A publish starts only with a fresh one. It lasts about
    two hours: a publish already going that finds it run out waits, and Grab renews it in your browser while it's
    open.
- **Pictures:** MakerWorld takes 3 to 16, Printables 1 to 100. Real photos of prints suit both best.
- **Files the site takes:**
  - **MakerWorld** takes print profiles: a Bambu Studio 3MF for each, which it slices to check.
  - **Printables** takes the model's files as they are, in their folders: model files, G-codes, supporting files.

## The wizard

It has four steps, and opens on the last one when nothing is missing.

1. **Details:** the title, the description, the site's category, tags and licence, and whose the model is:
   - **Original**, your own design;
   - **Remix** of someone else's, naming the original's link (Printables asks what you changed in a field of its own;
     on MakerWorld, say it in the description, or its moderators remove the remix);
   - **Reupload** on Printables: someone else's model posted as it is, crediting its page.

   Printables also asks for a **summary** (up to 120 characters, started from your description) and whether the model
   was **made with AI**.

2. **Pictures:** click the ones to send, in order. The first is the cover; the star makes another one the cover.
3. **Print profiles** (MakerWorld): tick the 3MFs to publish and give each a title. Each is checked as MakerWorld would
   check it:
   - **Fixed in the copy:** Thingport changes the copy it uploads, such as naming the nozzle, merging objects that print
     into each other, or moving the wipe tower. The file in your library stays as it is.
   - **Fix in Bambu Studio:** something only the slicer can change. MakerWorld will likely turn it down until it's fixed.
   - A 3MF for another brand's printer asks which Bambu Lab printer to publish it for.

   **Files** (Printables): tick the files to send, shown in their folders. One model file or print is needed.

4. **Send:** choose how it goes:
   - **Draft:** left on the site for you to finish there (on MakerWorld, with the first print profile).
   - **Private** (MakerWorld): published for you only. MakerWorld checks it in a few minutes; make it public there.
   - **Public:** for everyone. MakerWorld reviews it first, which takes longer and wants real photos of each print;
     Printables may hold it for approval.

## While it's sent

You can close the wizard: publishing goes on, and you get a notification when it's done or if the site turns it down,
with its reason. Thingport waits for each review, also across a restart. On MakerWorld, a model with several print
profiles goes in turns: the site adds the others once it has approved the first.

Once it's published, its page shows among the model's [links to its other pages](importing.md#links-to-the-models-other-pages).
**Stop** halts the run; what was already sent stays on the site, to finish or delete there.

## Models from other sites

A model you imported from another site goes as a remix of its page there, or on Printables as a reupload, under what
that page's licence allows: a reupload keeps it, a remix keeps it or takes one Printables allows a remix of it. Where
the licence allows neither, the model can't be published. A model imported from a site can't be published back to it.
