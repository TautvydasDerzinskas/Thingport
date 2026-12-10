# <img src="../assets/providers/redpah.svg" alt="" width="36" height="36" align="absmiddle"> Redpah

A 3D print file marketplace at [redpah.com](https://redpah.com), the one with the big red elephant, open since 2014:
designers sell their files there or give them away, from jewelry and art to household fixes and toys. Its free models
and their files are anyone's; your likes, and the paid models you bought, need your own sign-in.

| At a glance    |                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in        | None for free models; your own sign-in, per user, for your likes and the models you bought                                      |
| Thingport Grab | Recommended -- it sends your sign-in as you visit redpah.com, and marks the paid models you haven't bought                      |
| FlareSolverr   | Not used                                                                                                                        |
| Imports        | Free models and the ones you bought, with their category and licence; your likes, [synced](../guides/synced-collections.md) too |

## How it works

Thingport reads the same API the site's pages do.

- **Models.** Paste a model link (`https://redpah.com/product/<id>/<name>`) in Thingport, or import it from the model
  page with Grab. Only the number counts.
- **Files.** Each of a model's files is downloaded the way its **Download** button does, and a zip is unpacked. The
  script a model is generated from (an OpenSCAD file, say) comes along beside it. Its other files, such as a seller's
  PDF instructions or notes, come in as [supporting files](../features/supporting-files.md), up to the
  [limit on a site's files](../features/storage.md#site-files-kept-per-model), each asked for only once it fits. A model
  of a CAD file and no model file is a model with no plates, standing on it. A lost one comes back from the model's
  page, asked for alone.
- **Paid models.** Buy them on Redpah first; once a model is yours, Thingport imports it with your sign-in, and never
  buys anything. Grab marks a paid model you haven't bought on its page.
- **Likes.** Your likes are at `https://redpah.com/account/favorites`, Redpah's only list of yours: import or sync them
  from there, or pick **Redpah likes** in the sync dialog's Browse tab. Redpah has no collections.
- **Categories.** A model's category is mapped to Thingport's own.
- **Licences.** A model is under the Redpah License -- print it for yourself or as a gift and edit it for yourself,
  but never resell it or pass the file on -- a Creative Commons licence or the public domain, as its seller chose.
- **Trending.** The dashboard's panel shows its free models, those most often taken first.

## What needs a sign-in

| To import                     | Sign-in |
| ----------------------------- | ------- |
| A free model                  | None    |
| A paid model you bought       | Yours   |
| Your likes, once or as a sync | Yours   |

A paid model you haven't bought is refused, with its price. If Redpah turns your stored sign-in down, Thingport says
so in **Configuration → Providers** and goes on importing free models without it.

## Setup: your sign-in

Per-user (**Configuration → Providers → Redpah**), only for your likes and the models you bought. Redpah keeps your
sign-in in the page's storage rather than a cookie.

### Easiest: Thingport Grab

With [Thingport Grab](../../extension/README.md) allowed on Redpah, opening redpah.com while you're signed in connects
your account. Grab reads the sign-in from an open tab, and sends the new one whenever you sign in there again.

### Manual: copy it from your browser

1. Sign in at [redpah.com](https://redpah.com).
2. Open DevTools (`F12`, or `Cmd+Option+I` on macOS).
3. Chrome/Edge: **Application** tab > **Local Storage** > `https://redpah.com`. Firefox: **Storage** tab > **Local
   Storage**.
4. Copy the value of `redpah_auth_token`: a number, a `|` and a long run of letters and digits.

   ```text
   123|abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN01234567
   ```

5. Right-click **Redpah** in **Configuration → Providers**, choose **Connect** and paste it.
