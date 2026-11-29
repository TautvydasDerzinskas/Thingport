# Publish to MakerWorld

Share a model from your library on MakerWorld without leaving Thingport. Pick **Publish to MakerWorld** in the model's
**⋮** menu, on its page or its card, and a short wizard sends its details, pictures and print profiles.

## What you need

- **A MakerWorld sign-in** in **Configuration → Providers**: Thingport publishes as you.
- **A Bambu Studio 3MF** for each print profile. MakerWorld slices every profile to check it, so it takes projects for
  Bambu Lab printers, not STLs or sliced files.
- **Three pictures or more** of the model, up to 16. Real photos of prints suit MakerWorld best.

## The wizard

It has four steps, and opens on the last one when nothing is missing.

1. **Details:** the title (up to 50 characters), description, MakerWorld category, tags and licence, and whether the
   model is your **Original** or a **Remix** of someone else's, which names the original's link. A remix should say what
   you changed: MakerWorld removes remixes that don't.
2. **Pictures:** click the ones to send, in order. The first is the cover; the star makes another one the cover.
3. **Print profiles:** tick the 3MFs to publish and give each a title. Each is checked as MakerWorld would check it:
   - **Fixed in the copy:** Thingport changes the copy it uploads, such as naming the nozzle, merging objects that print
     into each other, or moving the wipe tower. The file in your library stays as it is.
   - **Fix in Bambu Studio:** something only the slicer can change. MakerWorld will likely turn it down until it's fixed.
   - A 3MF for another brand's printer asks which Bambu Lab printer to publish it for.
4. **Send:** choose how it goes:
   - **Draft:** left on MakerWorld with the first print profile, for you to finish there.
   - **Private:** published for you only. MakerWorld checks it in a few minutes; make it public on MakerWorld when
     you're ready.
   - **Public:** for everyone, once MakerWorld has reviewed it. That takes longer, and it wants real photos of each print.

## While it's sent

You can close the wizard: publishing goes on, and you get a notification when it's done or if MakerWorld turns it down,
with its reason. MakerWorld takes one print profile when a model is first sent and adds the others after it has
approved it, so a model with several goes in turns. Thingport waits for each review, also across a restart.

Once it's published, its MakerWorld page shows among the model's [links to its other pages](importing.md#links-to-the-models-other-pages).
**Stop** halts the run; what was already sent stays on MakerWorld, to finish or delete there.

## Models from other sites

A model you imported from another site goes as a **remix** of its page there, under that page's licence, and only where
the licence allows remixes. Models imported from MakerWorld can't be published back to it.
