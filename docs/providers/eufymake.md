# <img src="../assets/providers/eufymake.svg" alt="" width="36" height="36" align="absmiddle"> eufyMake

eufyMake's (Anker's) Make it Real, at [makeitreal.eufymake.com](https://makeitreal.eufymake.com): community models
sorted into its own categories. Its models and their files need nothing; only your likes and publishing need your
sign-in. It has no collections. Some of its models have print files, eufyMake Studio projects their designers made, which
Thingport imports as print profiles.

| At a glance    |                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| Sign-in        | None to import; your own sign-in for your likes and publishing                                                |
| Thingport Grab | Recommended -- it sends your sign-in as you visit makeitreal.eufymake.com                                     |
| FlareSolverr   | Not used                                                                                                      |
| Imports        | Models with their print files, with their category; your likes, [synced](../guides/synced-collections.md) too |
| Publishing     | [Your models](../features/publishing.md), private or public, their 3MFs as eufyMake Studio print profiles     |

## How it works

Paste a model link (`https://makeitreal.eufymake.com/models/<id>/<name>/`) in Thingport, or import it from the model
page with Grab. A model is one print:

- **With print files** (eufyMake's print profiles), an import brings one of them: the first, unless the link names
  another with Thingport's `#profileId-<id>`. The designer's or all of them can be picked as for other sites' print
  profiles, and come to the same, as every print file there is its designer's own. Those left out can be added later.
- **Without**, it brings the model files; where the model only offers them as a zip, the zip is unpacked, and what
  else it holds (a README, instructions) is kept as [supporting files](../features/supporting-files.md), up to the
  [limit on a site's files](../features/storage.md#site-files-kept-per-model). A lost one comes back from the model's
  page, which downloads the zip again. Print files bring nothing more, as each repeats the model.

Your likes are on your own page, `https://makeitreal.eufymake.com/user/me/`. That page opens on your own models, and
its **Liked** tab doesn't change the address, so Thingport takes the address as your likes: import or sync it from
there, or pick **eufyMake likes** in the sync dialog's Browse tab.

eufyMake turns away more than a few requests a second; Thingport waits and tries again, and reports a rate limit when
that isn't enough.

Its print files are eufyMake Studio projects, and its models' own 3MFs mostly Bambu Studio ones; other slicers open them
as [adapted 3MFs](../features/adapted-3mf.md). Thingport Grab's **Download adapted**, under a model's Download once you
allow Grab there, saves one made for yours, without your sign-in.

## Publishing

[Publish your models](../features/publishing.md) to it with the sign-in imports use. eufyMake takes print profiles of
eufyMake Studio's for its AnkerMake M5 and M5C, which read PrusaSlicer's layout and print one filament:

- A Bambu Studio, OrcaSlicer or PrusaSlicer project goes as eufyMake Studio's own for the printer and nozzle you pick,
  with all the settings of its presets for that printer, the filament nearest yours in colour, and the settings you
  changed from your process preset on top.
- PrusaSlicer's layout has one bed, so a project of several plates goes as a print profile for each, named by its title
  and the plate's number.
- A part printed in another filament prints in the one most of its plate is in: a multi-colour model goes in one colour,
  as the wizard warns.
- A project of eufyMake Studio's for the printer you pick goes as it is.

It takes a title of up to 100 characters, a description of up to 3,000, which it needs and gets as plain text (measured
as that, each link's address written out), and up to 20 tags. Its form takes no space or punctuation in a tag, so a tag splits at one into several, and a word longer than 30
characters is left out. It takes original models and remixes, not reuploads, and from 1 to 16 pictures, the first the
cover. Each print profile shows its plate's picture.

eufyMake makes every model public, so a private one is locked straight after it's made, as **Lock** in your list of
models there does; for that moment it can be seen. If eufyMake won't lock it, the run says it's public, links to its
page and tries again a few times (not once eufyMake turned your sign-in down): until it's locked, lock or delete it in
your list there. A request whose answer was lost, or came without the model's id, is looked for in that list at once and
locked, a Stop meanwhile or not. Where that list can't be read, the run stops without a link rather than make the model
again: the model may be there, public, so look for it in your list and lock or delete it. eufyMake shows no review: the
model's page is there once it's made.

## Setup: your sign-in

Per-user (**Configuration → Providers → eufyMake**), for your likes and publishing. Opening makeitreal.eufymake.com signed in,
with Grab allowed there, connects it. eufyMake keeps the sign-in in the page's storage rather than a cookie, so Grab
reads it from an open tab. By hand:

1. Sign in at [makeitreal.eufymake.com](https://makeitreal.eufymake.com).
2. Open DevTools (`F12`, or `Cmd+Option+I` on macOS).
3. Chrome/Edge: **Application** tab > **Local Storage** > `https://makeitreal.eufymake.com`. Firefox: **Storage**
   tab > **Local Storage**.
4. Copy the whole value of `mk-userinfo`. Since October 2026, the site stores it base64-encoded, so it is one long
   line of letters and digits: usually starting `JTdC` (that is `%7B`, the `{` of the JSON inside), or `ZXhw` when
   the site has stamped it with an expiry (`exp@`). Builds before that kept the JSON as it was, starting
   `{"user_id":`. Any of these is fine -- paste it as it comes.

   ```text
   JTdCJTIydXNlcl9pZCUyMiUzQSUyMj...JTIyJTdE
   ```

5. Right-click **eufyMake** in **Configuration → Providers**, choose **Connect** and paste it.

Both the `X-Auth-Token` and `Gtoken` request headers of a signed-in request to `aiot-wapi-eu.ankermake.com` work
instead, one per line:

```text
X-Auth-Token: 0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a6978
Gtoken: 9e8d7c6b5a4938271605f4e3d2c1b0a9
```

The token on its own doesn't: eufyMake refuses a request without the `Gtoken`, and it can't be worked out from the
token -- it is the MD5 of your user id.

Grab sends the new one whenever you sign in there again.
