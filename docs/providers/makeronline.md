# <img src="../assets/providers/makeronline.svg" alt="" width="36" height="36" align="absmiddle"> MakerOnline

Anycubic's model platform, with print profiles, designer contests and free and paid models. Its details and public
collections need nothing, but its files are handed only to its own pages, so they always come through Thingport Grab.

| At a glance    |                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------- |
| Sign-in        | None to read; your own sign-in for your likes, private collections and publishing                 |
| Thingport Grab | **Required** -- every MakerOnline file is downloaded by Grab, in a makeronline.com page           |
| FlareSolverr   | Not used                                                                                          |
| Imports        | Models with print profiles, collections, your likes, [synced](../guides/synced-collections.md)    |
| Publishing     | [Your models](../features/publishing.md) as drafts, private or public, as Anycubic print profiles |

## How it works

MakerOnline's download call wants a token that only its own anti-bot script makes, in a real makeronline.com page. So
[Thingport Grab](../../extension/README.md), allowed on MakerOnline from its popup, does the downloading:

- On a model page, Grab's panel imports it straight away, with the print profile you pick (or the designer's, or all of
  them), just like MakerWorld.
- A MakerOnline link pasted in Thingport, a collection or your likes imported in Thingport, and new models in a synced
  collection **wait for Grab**. The next time you open any makeronline.com page in a browser with Grab, it imports
  them there and files them where they were meant to go. A model that fails three times is dropped, with a
  notification saying why.

When MakerOnline wants a puzzle solved before it hands over a file, as it sometimes does, Grab shows the site's own
puzzle on the page you're importing from, as its Download button does; solve it and the import goes on. Imports waiting
for Grab can't show one, as nobody asked for them on that page: if one stops at a puzzle, import a model from its page,
solve the puzzle there, then reload.

A print profile that's a G-code, alone or zipped, comes in with the G-code for its plate.

With **Include supporting files** on, Grab also signs the model's other files, kept as
[supporting files](../features/supporting-files.md) within the admin's limit: everything it lists beside a print profile
but its script, or beside a model without profiles its guides and pictures. Grab asks for them after the model's own
files, within 15 seconds each and a minute in all, and shows no puzzle for them: one it doesn't sign is listed as not
kept, and the model imports without it. One that goes missing later comes back the same way: **Restore** on the model's
page waits for Grab's next visit to makeronline.com, which puts back only those files.

Its print profiles are Anycubic Slicer Next projects; other slicers open them as
[adapted 3MFs](../features/adapted-3mf.md), and Grab's **Download adapted**, under a model's Download, saves one made for
yours. Like the site's own Download, it needs your MakerOnline sign-in.

## Publishing

[Publish your models](../features/publishing.md) to makeronline.com with the sign-in imports use: Thingport sends them
itself, with no Grab needed, as MakerOnline asks for its anti-bot token only to download. Each 3MF goes as a print
profile for an Anycubic printer Anycubic Slicer Next has presets for (the Kobra S1, Kobra 3, the Kobra 2 family and
others): a Bambu Studio, OrcaSlicer or PrusaSlicer project is made an Anycubic Slicer Next one for the printer you pick,
sent with its first plate's picture. MakerOnline slices each profile as it's sent, and lists the other Kobras it prints
on; one it can't slice stops the publish with its reason, before the model is made.

It takes a title of up to 100 characters, a description, which it needs, tags of up to 20 characters, and original
models and remixes, not reuploads; it asks whether AI helped make the model. The first picture is the cover, with up to
20 of the model's pictures in all. Each print profile shows the picture picked for it, else its first plate's picture,
and its title followed by the model's description, cut to the 1,000 characters MakerOnline's form allows.

A draft holds only the first print profile picked: add the rest on MakerOnline as you finish it, from the run's link to
its upload form. A private model is out at once, with every print profile. A public one goes through MakerOnline's
review once every profile is added, which can take hours: until it's out, the run's link opens its page, which only you
can see. Its page is among the model's links once it's out, and a model the review turns down is reported with its
reviewer's note.

## Setup: your sign-in

Per-user (**Configuration → Providers → MakerOnline**), only for your likes, private collections and publishing. Opening
makeronline.com signed in, with Grab allowed there, connects it. By hand:

1. Sign in at [makeronline.com](https://www.makeronline.com).
2. Open DevTools (`F12`, or `Cmd+Option+I` on macOS).
3. Chrome/Edge: **Application** tab > **Cookies** > `https://www.makeronline.com`. Firefox: **Storage** tab >
   **Cookies**.
4. Copy the value of the cookie named `mo_access_token`. (The whole `Cookie` header works too.)
5. Right-click **MakerOnline** in **Configuration → Providers**, choose **Connect** and paste it.

It lasts about three months; Grab sends the new one whenever you sign in again.
