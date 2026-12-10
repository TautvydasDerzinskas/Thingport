# <img src="../assets/providers/youmagine.svg" alt="" width="36" height="36" align="absmiddle"> YouMagine

A 3D printing community at [youmagine.com](https://youmagine.com), started by Ultimaker in 2013 and now a MyMiniFactory
company focused on RC: printable car, truck, boat and plane parts and whole kits, sold by their designers or given away
free. Its designs are anyone's to read; their files go only to a signed-in user, and a sold design's only once it's
theirs.

| At a glance    |                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in        | Your own YouMagine sign-in, per user, for the files and your wishlist                                                               |
| Thingport Grab | Recommended -- it sends your sign-in as you visit youmagine.com, and marks the paid designs you haven't bought                      |
| FlareSolverr   | Not used                                                                                                                            |
| Imports        | Free designs, giveaways and the ones you bought; your wishlist, [synced](../guides/synced-collections.md) too; RC categories mapped |

## How it works

YouMagine has no API of its own, so Thingport reads its pages, as it does for Toymakr3D and 3DExport.

- **Designs.** Paste a design link (`https://youmagine.com/designs/<name>`) in Thingport, or import it from the design's
  page with Grab.
- **Files.** A design brings its files as its designer uploaded them: models, or zips Thingport unpacks. Signed in, a
  design's page links each file's download, which is what Thingport fetches. The number some older files' names start
  with (`606eab52836de_`) is left off.
- **Other files.** What a design's page lists under **Other files** -- readmes, documents, CAD files -- comes in as
  [supporting files](../features/supporting-files.md), up to the
  [limit on a site's files](../features/storage.md#site-files-kept-per-model); of several by one name, the first the page
  lists. A design of a CAD file and no model is a model with no plates, standing on it. A lost one comes back from the
  model's page, asked for alone.
- **Free designs and giveaways.** Both import with your sign-in alone. "Free" is a design anyone shares, usually under
  a Creative Commons licence; "Giveaway" is one a designer who sells on YouMagine gives away, under its Premium Content
  License.
- **Paid designs.** Buy them on YouMagine first; once a design is yours, Thingport imports it, and never buys anything.
  Grab marks a paid design you haven't bought on its page. A bought design's download hasn't been tried against a real
  purchase yet: it's expected to show the same downloads a free one does.
- **Wishlist.** Your wishlist is at `https://youmagine.com/wishlists`, shown to you alone, so Thingport reads it with
  your sign-in. Import it, or sync it so designs come in as you add them. A sync takes paid designs in too, as the page
  doesn't say which you bought: one you haven't bought is refused and counts as failed, and later checks don't try it
  again. Once you've bought it, **Retry** it under **Needs attention** in the import queue.
- **Likes.** Not read: YouMagine's likes page doesn't list the designs you liked, so add the ones you want to your
  wishlist instead.
- **Browse tab.** With your sign-in, the sync dialog lists your wishlist.
- **Categories.** A design's RC category and its type (crawler, buggy, hull, wing...) are mapped to Thingport's own.
  Designs outside RC carry no category, so theirs is left to you or the AI suggestion.
- **Licences.** The badge on a design's page: a Creative Commons licence, CC0, GPL, LGPL or BSD, or its Premium Content
  License, which lets you print the files for yourself and nothing more.
- **Trending.** The dashboard's panel shows the designs its team features on its home page.

## Setup: your sign-in

Per-user (**Configuration → Providers → YouMagine**). YouMagine keeps you signed in with one cookie,
`youmagine_com_session_01`, which it issues anew with every page. Thingport keeps the newest one it was given, as your
browser does.

### Easiest: Thingport Grab

With [Thingport Grab](../../extension/README.md) allowed on YouMagine, opening youmagine.com while you're signed in
connects your account, and sends your sign-in on whenever it changes there.

### Manual: copy it from your browser

1. Sign in at [youmagine.com](https://youmagine.com).
2. Open DevTools (`F12`, or `Cmd+Option+I` on macOS).
3. Go to the **Network** tab, reload the page and click any request to youmagine.com.
4. Copy its `Cookie` request header, which holds `youmagine_com_session_01`.
5. Right-click **YouMagine** in **Configuration → Providers**, choose **Connect** and paste it.
