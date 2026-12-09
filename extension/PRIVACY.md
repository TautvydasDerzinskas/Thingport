# Thingport Grab privacy policy

_Effective 9 December 2026._

Thingport Grab is a browser extension that imports 3D-printing models from MakerWorld, Printables,
Thingiverse and, once you allow them, MyMiniFactory, Snapmaker Space, MakerOnline, Creality Cloud, NexPrint, Thangs, Cults3D, eufyMake, Pinshape, Toymakr3D, Makerables, CGTrader, GrabCAD, Meshy, PIXUP, Fab365, 3DExport, QIDI Maker, VoxelShare, YouMagine, Redpah and OwlCAD into **your own self-hosted Thingport instance**, and converts MakerWorld files for
other slicers in your browser. It has no servers of its own: the
extension's developer never receives any of your data, and nothing is shared with anyone else.

## What the extension stores

Everything below is kept in your browser's local extension storage, on your device only, except
the list of recent imports, which is synced between your browsers as described below.

Where an entry says a sign-in is sent again only when it changes, it is also sent again when you point the extension
at a different Thingport instance, or sign in to it as someone else: what was sent before went to that other
instance or account, so the new one has to be told.

- **Your Thingport connection:** the address of your Thingport instance, the email of the account you connected, and
  one of two things. If you paired the extension with your instance, the connection your instance issued for this
  browser when you approved it -- a token, with no password. If you entered credentials instead, your email and
  password as you entered them, so the extension can sign in again when its session expires.
- **A pairing in progress:** from when you press **Pair with Thingport**, the address you entered and the time, so the
  pairing can go on if your browser closes the popup to ask for access to your instance, and so the popup can fill
  that address in again. It's replaced the next time you press it, deleted once the approval tab opens or you sign in
  with a password instead, and never resumed once 15 minutes old. Then, while you approve the extension on your
  instance, a random one-time secret, the address of your instance and the browser's number for the tab the extension
  opened there. That's deleted once the pairing finishes or is cancelled, or that tab is closed, and it can't finish a
  pairing more than 15 minutes old.
- **A session token** your Thingport instance issues when the extension signs in, and when it expires.
- **Your settings:** whether the extension is switched on, which Offline features are on (Adapt 3MFs' Download
  adapted button, Thingiverse dark mode and hidden Thingiverse ads), whether your Thingport account is an admin's,
  and whether your instance gives everyone an import queue of their own, so the import panel knows whether to offer
  **Add to the queue**. Which optional sites you turned on is kept by your browser, as the access you granted.
- **Adapt 3MFs' settings:** the slicers you picked in it, your printers (each by its id in the extension's own printer
  list, with its nozzle), where its button goes, and for each Thingport instance and email address you connected
  to, which of them it has given that account (see below), so each account is offered them once. Also which copy
  (its slicer and printer) **Download adapted** was last asked for, kept as you click, so its button offers that one
  again; the file itself isn't kept. And for each of those accounts, what its Thingport instance last said of its
  slicers and printers: the slicers, each printer's id, name, nozzle, bed, height and number of extruders, which
  printer each slicer's copies are made for, and which slicers get the file as it is, so copies are still made for
  them while the instance can't be reached. The printer list itself comes with the extension: nothing is downloaded
  for it.
- **Recent imports:** the title, a link, the address of the page it was imported from and of that page's picture of
  it, for the last five models you imported through the extension, shown in its toolbar popup. This list is kept in your browser's sync storage, so it
  appears in the extension on your other browsers and devices where you're signed in to the same
  browser account and have sync on. It travels through your browser vendor's sync service (Google,
  Mozilla or Microsoft) under that service's own privacy terms. It doesn't include your email or
  password: entries are tied to your Thingport account by a one-way hash of your instance address
  and email. The picture loads from the site the model came from; where there's none, the model's thumbnail is
  fetched from your Thingport instance and kept in local storage on each device, not synced.
- **Your Printables, Thingiverse and MyMiniFactory usernames,** as last sent to your Thingport instance, so they're
  only sent again when they change, and when it last read your Printables collections and likes.
- **Your MakerWorld sign-in (its `token` cookie),** as last saved to your Thingport account's MakerWorld setting, so
  it's only saved there again when it changes.
- **Your Printables sign-in (its `auth.access_token` cookie),** as last sent to your Thingport
  instance, so it's only sent again when it changes.
- **Your MyMiniFactory sign-in (its `PHPSESSID` cookie),** as last sent to your Thingport instance, so it's only sent
  again when it changes.
- **Your Snapmaker Space sign-in (its access token),** and your sign-in to its China site, space.snapmaker.cn, as
  last sent to your Thingport instance, so each is only sent again when it changes.
- **Your MakerOnline sign-in (its access token),** as last sent to your Thingport instance, so it's only sent again
  when it changes.
- **Your Creality Cloud sign-in (its `model_token` and `model_user_id` cookies),** as last sent to your Thingport
  instance, so it's only sent again when it changes.
- **Your NexPrint sign-in (its `auth_token` cookie),** as last sent to your Thingport instance, so it's only sent again
  when it changes.
- **Your Thangs sign-in (its `accessToken` and `refreshToken` cookies),** as last sent to your Thingport instance, so
  it's only sent again when it changes.
- **Your Cults3D sign-in (its `_session_id` and `cf_clearance` cookies, and your browser's User-Agent),** as last sent
  to your Thingport instance, so it's only sent again when it changes.
- **Your eufyMake sign-in (the auth token and user id its site keeps in the page's own storage as `mk-userinfo`),**
  as last sent to your Thingport instance, so it's only sent again when it changes.
- **Your Pinshape sign-in (its `remember_token` and `session` cookies),** as last sent to your Thingport instance, so
  it's only sent again when it changes.
- **Your Toymakr3D sign-in (its `toymakr3dcom_session` cookie and the `remember_web_…` one beside it),** as last sent
  to your Thingport instance, so it's only sent again when it changes.
- **Your Makerables sign-in (its `__session` cookie, which the site splits across `__session__0`, `__session__1`, …
  when it outgrows one),** as last sent to your Thingport instance, so it's only sent again when it changes.
- **Your CGTrader sign-in (its `_cgtrader_session_id` cookie, and the `aws-waf-token` cookie AWS's bot check gave this
  browser for the site),** as last sent to your Thingport instance, so it's only sent again when it changes.
- **Your GrabCAD sign-in (its `_grabcad_session` cookie),** as last sent to your Thingport instance, so it's only sent
  again when it changes.
- **Your Meshy sign-in (its `sb-auth-auth-token` cookie, which the site splits across `sb-auth-auth-token.0`, `.1`, …
  when it outgrows one, with its `meshy_device_id` and `aws-waf-token` cookies beside it),** as last sent to your
  Thingport instance, so it's only sent again when it changes.
- **Your PIXUP sign-in (its `_phrozen_session` cookie),** as last sent to your Thingport instance, so it's only sent
  again when it changes.
- **Your Fab365 sign-in (the `accessToken` and `refreshToken` its site keeps in the page's own storage),** as last sent
  to your Thingport instance, so it's only sent again when it changes.
- **Your 3DExport sign-in (its `nm_userid` and `nm_hash` cookies),** as last sent to your Thingport instance, so it's
  only sent again when it changes.
- **Your QIDI Maker sign-in (its `token` cookie),** as last sent to your Thingport instance, so it's only sent again
  when it changes.
- **Your VoxelShare sign-in (its `token` cookie),** and your sign-in to its China site, www.voxelshare.cn, as last
  sent to your Thingport instance, so each is only sent again when it changes.
- **Your YouMagine sign-in (its `youmagine_com_session_01` cookie),** as last sent to your Thingport instance, so it's
  only sent again when it changes.
- **Your Redpah sign-in (the `redpah_auth_token` its site keeps in the page's own storage),** as last sent to your
  Thingport instance, so it's only sent again when it changes.
- **Which site each tab is on:** for every open tab showing one of the sites above, that site's name and the
  browser's number for the tab, so the popup can put the site you're looking at first -- it can't read the
  address of your tab itself. No address is kept, only which of the supported sites it is. A tab's entry is
  deleted as soon as the tab leaves those sites or is closed, and all of them when the browser starts.
- **Recently viewed:** the address, title and picture link of the last 10 model pages you opened on the sites the
  extension runs on, shown in its popup's **History** tab. They're kept in this browser only, never synced or sent
  anywhere; **Clear** in that tab deletes them.
- **Collection import progress:** while a MakerWorld collection import is running, the list of
  model pages still to visit, so it can carry on across page loads. It's deleted when the import
  ends.

## What the extension sends, and where

The extension only communicates with **your Thingport instance** (the address you entered) and with
the **provider site you're on**. The one exception: once you've allowed Snapmaker Space, it also renews your
Snapmaker sign-in at id.snapmaker.com, and your China site sign-in at id.snapmaker.cn, every few hours while the
browser is open, even with no Snapmaker page open (see below); and while your Thingport instance is waiting for a fresh
Printables sign-in, to publish one of your models there or to import one, it renews your Printables sign-in at
printables.com, even with no Printables page open (see below). And when you open the popup's **History** tab, the pictures of your recently viewed models load straight
from the image servers of the sites you viewed them on, without saying which page asked for them.

**To your Thingport instance:**

- While you type its address into the popup's setup form: a request to that address's public health check, to see
  whether it can pair, which carries nothing of yours.
- After each sign-in, and until your instance has answered once: a request to the same health check, to see whether it
  gives everyone an import queue of their own, which carries nothing of yours either.
- To sign in: the connection your instance issued when you paired the extension with it, or, if you entered
  credentials instead, your email and password.
- When you pair the extension: the name of your browser and its operating system, such as "Chrome on macOS" (worked
  out from the browser's User-Agent), and a one-way hash of the one-time secret, in the address of the approval page
  it opens on your instance. Your instance shows that name beside the connection in your Thingport profile. Once you
  approve, the extension sends the code your instance put on that page and the secret itself, and receives the
  connection.
- When you disconnect: the connection, so your instance removes it, and the session token, so it ends.
- The address of each model page you open on any of the sites above, to check whether you've already imported that
  model. This happens when the page opens, so the extension
  knows whether to show its button. On a MakerWorld collection page, the same check runs for each
  model in the collection when you open the extension's panel there.
- The address of whatever you import, and your choice of collection, when you import it or add it to your instance's
  import queue; with the queue, and with an OwlCAD export, also the model's name as its page shows it.
  Where the page got a MakerWorld model's download link from MakerWorld, its import carries that link and the model's
  details as the page holds them (its title, summary, tags, pictures, creator and categories, its print profiles' names
  and pictures, and which of its files are generator scripts), so your instance needn't ask MakerWorld for them again.
  Where your instance can't read a Thingiverse thing marked NSFW (Thingiverse shows those only to a signed-in account
  that allows them), its import from the thing's page carries the thing's details as thingiverse.com gave them to your
  tab (its title, description, tags, pictures, creator, license and file list), and your instance downloads its files
  from Thingiverse. Your Thingiverse sign-in isn't sent.
- On a collection, likes or bookmarks page, when you open the extension's panel: the page's address, to check whether
  that list is synced. When you turn sync on: the list's name and the ids of the models listed in it, so your instance
  knows which models are new later.
- When a model page opens on a site **Download adapted** works on (MakerWorld, Printables, Creality Cloud, Snapmaker
  Space, NexPrint, MakerOnline, eufyMake, QIDI Maker or VoxelShare) with Adapt 3MFs on, and when you open the toolbar popup: a request for your
  slicers and printers in your Thingport instance's Configuration. Adapt 3MFs uses them in place of its own: they
  decide whether **Download adapted** is shown and which copies it makes. While the instance can't be reached, what
  it said last for the account stands in, or Adapt 3MFs' own if it has never answered; an instance from before
  printers leaves Adapt 3MFs' own printers in use.
- When you connect the extension to a Thingport account for the first time: the slicers you picked in Adapt 3MFs, if
  that account has no slicers picked yet, and your printers in it with their nozzles, if it has no printers yet. Once
  per account, so ones you remove there aren't sent again; what couldn't go then (the instance didn't answer, or
  doesn't keep printers yet) goes the next time you connect.
- If you're logged into MakerWorld in this browser: your MakerWorld session cookie, when you import from MakerWorld or
  open the extension's panel on one of its model pages. MakerWorld requires it to download files. The extension also
  saves it to your Thingport account's MakerWorld setting, so imports made from Thingport's own web app work too.
- If you're logged into Printables in this browser: your Printables access token (its `auth.access_token` cookie),
  whenever it changed since last sent. Your Thingport instance uses it only to download the files of the Printables
  models you import, which Printables gives only to signed-in users, and to publish your models to Printables when you
  ask it to. Every 10 minutes while the browser is open, the extension asks your instance whether it's waiting for a
  fresh Printables sign-in (the token lasts about two hours): while a publish run waits for one, or for half an hour
  after an import needed one. Only then does it renew it (see below) and send the new one.
- If you're logged into MyMiniFactory in this browser, and have allowed the extension there: your MyMiniFactory
  session cookie (`PHPSESSID`), when you open a MyMiniFactory page and it changed since last sent. Your Thingport
  instance uses it to download the models in your MyMiniFactory library, such as ones you bought.
- If you're signed in to Snapmaker Space in this browser, and have allowed the extension there: your Snapmaker access
  token, when you open a Snapmaker Space page and every few hours while the browser is open, whenever it changed since
  last sent. Your Thingport instance uses it to download Snapmaker models and to read your likes and bookmarks there.
  Its China site, space.snapmaker.cn, has accounts of its own: your sign-in there is read from that site's cookies
  and sent, renewed and used the same way, for its own models, likes and bookmarks.
- If you're signed in to MakerOnline in this browser, and have allowed the extension there: your MakerOnline access
  token, when you open a MakerOnline page and it changed since last sent. Your Thingport instance uses it to read your
  likes and private collections there.
- If you're signed in to Creality Cloud in this browser, and have allowed the extension there: your Creality Cloud
  sign-in (its `model_token` and `model_user_id` cookies, and when they expire), when you open a Creality Cloud page and
  it changed since last sent. Your Thingport instance uses it to download Creality Cloud models and to read your likes
  there.
- If you're signed in to NexPrint in this browser, and have allowed the extension there: your NexPrint sign-in (its
  `auth_token` cookie, and when it expires), when you open a NexPrint page and it changed since last sent. Your
  Thingport instance uses it to download NexPrint models.
- If you're signed in to Thangs in this browser, and have allowed the extension there: your Thangs sign-in (its
  `accessToken` and `refreshToken` cookies), when you open a Thangs page and it changed since last sent. Your Thingport
  instance uses it to download Thangs models and read your collections there, and renews it with Thangs' own sign-in
  service as it runs out.
- If you're signed in to Cults3D in this browser, and have allowed the extension there: your Cults3D sign-in (its
  `_session_id` cookie), the `cf_clearance` cookie Cloudflare gave this browser for the site, and your browser's
  User-Agent, which that cookie is tied to, when you open a signed-in Cults3D page and they changed since last sent.
  Your Thingport instance uses them to add free models to your Cults3D downloads and to download your models from
  there, as this browser would.
- If you're signed in to Toymakr3D in this browser, and have allowed the extension there: your Toymakr3D sign-in (its
  `toymakr3dcom_session` cookie and the `remember_web_…` one that signs you in again once that runs out), when you
  open a signed-in Toymakr3D page and it changed since last sent. Your Thingport instance uses it to download
  Toymakr3D models, the free ones included, and to read the products you liked there.
- If you're signed in to eufyMake in this browser, and have allowed the extension there: your eufyMake sign-in (the
  auth token and user id the site keeps in the page's own storage as `mk-userinfo`, which the extension reads from an
  open makeitreal.eufymake.com tab the way the site does), when it changed since last sent. Your Thingport instance
  uses it to read the models you liked there; its models import without it.
- If you're signed in to Pinshape in this browser, and have allowed the extension there: your Pinshape sign-in (its
  `remember_token` and `session` cookies), when you open a signed-in Pinshape page and it changed since last sent.
  Your Thingport instance uses it to download Pinshape models; its collections and likes are read without it.
- When you connect your own Thingiverse account in Thingport (**Configuration → Providers → Your Thingiverse account**):
  the sign-in Thingiverse puts in the address of the page it sends you back to once you allow your app (its
  `access_token`), and the `state` your instance gave that sign-in. Only an address whose `state` begins `thingport.`,
  as every sign-in Thingport starts does, is read and sent to your instance, which keeps the sign-in only for the exact
  `state` it's waiting for and turns any other away. Once it's kept, the extension closes that tab, unless you've gone
  on to another page in it. Your instance uses it to publish to Thingiverse as you, and to read Thingiverse while its
  admin has set no App Token.
- On OwlCAD, once you've allowed it there: the geometry of a CAD project you import from its page, and of each one
  waiting on your Thingport instance to be imported. OwlCAD stores no file for a project -- its own editor builds one
  in the page -- so the extension opens the project in a tab of its own, exports it there and sends the bytes to your
  instance. It asks your instance for the waiting ones on each owlcad.com page. OwlCAD needs no sign-in, so none is
  read or sent.
- If you're signed in to Makerables in this browser, and have allowed the extension there: your Makerables sign-in
  (its `__session` cookie, split across `__session__0`, `__session__1`, … when it outgrows one), when you open a
  Makerables page and it changed since last sent. Your Thingport instance uses it to read the projects you saved
  there, which only you can see; its projects and their files need no sign-in at all.
- If you're signed in to CGTrader in this browser, and have allowed the extension there: your CGTrader sign-in (its
  `_cgtrader_session_id` cookie), and the `aws-waf-token` cookie AWS's bot check gave this browser for the site, when
  you open a CGTrader page signed in and either changed since last sent. Your Thingport instance uses them to download
  CGTrader models, the free ones included, and to read the models you liked and wishlisted there, which only you can
  see.
- If you're signed in to GrabCAD in this browser, and have allowed the extension there: your GrabCAD sign-in (its
  `_grabcad_session` cookie), when you open a signed-in GrabCAD page and it changed since last sent. Your Thingport
  instance uses it to download GrabCAD models; its models' details and anyone's likes are read without it.
- If you're signed in to Meshy in this browser, and have allowed the extension there: your Meshy sign-in (its
  `sb-auth-auth-token` cookie, split across `sb-auth-auth-token.0`, `.1`, … when it outgrows one), with this browser's
  `meshy_device_id` cookie and the `aws-waf-token` cookie AWS's bot check gave it for the site, when you open a Meshy
  page and any of them changed since last sent. They're sent only to your own Thingport instance, which uses them to
  download Meshy models -- Meshy converts each one for your account -- and to read your own generations there, which
  only you can see; its posts and collections are read without them.
- If you're signed in to PIXUP in this browser, and have allowed the extension there: your PIXUP sign-in (its
  `_phrozen_session` cookie), when you open a signed-in PIXUP page and it changed since last sent. Your Thingport
  instance uses it to download the PIXUP models you own, placing a $0 order for a free one first as the site's own
  Download button does; its models, wishlists and collections are read without it.
- If you're signed in to Fab365 in this browser, and have allowed the extension there: your Fab365 sign-in (the
  `accessToken` and `refreshToken` the site keeps in the page's own storage, which the extension reads from an open
  fab365.net tab the way the site does), when it changed since last sent. Your Thingport instance uses it to download
  Fab365 models, the free ones included, and to read your favourites there, which only you can see, and renews it with
  Fab365's own sign-in service as it runs out.
- If you're signed in to 3DExport in this browser, and have allowed the extension there: your 3DExport sign-in (its
  `nm_userid` and `nm_hash` cookies), when you open a 3DExport page and it changed since last sent; when you've signed
  out there, the extension tells your instance to forget the one it sent. Your Thingport instance uses it to download
  3DExport models, the free ones included, and to read your own collections there; its models and anyone's public
  collections are read without it.
- If you're signed in to QIDI Maker in this browser, and have allowed the extension there: your QIDI Maker sign-in (its
  `token` cookie), when you open a QIDI Maker page and it changed since last sent; when you've signed out there, the
  extension tells your instance to forget the one it sent. Your Thingport instance uses it to read your likes there, and
  sends it to QIDI Maker with every collection it reads, so your own private ones read too; anyone's public collections
  need no sign-in. Its models and their files are read without it.
- If you're signed in to VoxelShare in this browser, and have allowed the extension there: your VoxelShare sign-in (its
  `token` cookie), when you open a VoxelShare page and it changed since last sent; when you've signed out there, the
  extension tells your instance to forget the one it sent. Its China site, www.voxelshare.cn, has accounts of its own:
  your sign-in there is read from its `token` cookie when you open one of its pages, and sent and forgotten the same
  way. Your Thingport instance uses it to read your likes and your
  own collections there, and sends it to VoxelShare with every collection it reads, so your own private ones read in
  full; anyone's public collections need no sign-in. Its models and their files are read without it.
- If you're signed in to YouMagine in this browser, and have allowed the extension there: your YouMagine sign-in (its
  `youmagine_com_session_01` cookie), when you open a signed-in YouMagine page and it changed since last sent. YouMagine
  issues a new one with every page, so it's sent on most visits. Your Thingport instance sends it to YouMagine when it
  imports a design, with the request for the design's page and for each of its files, the free ones' included; when it
  reads your wishlist there, which only you can see; and when it's sent, to see whose account it is. A design's details,
  when Thingport looks one up or fills in a model's details, and the site's featured designs are read without it.
- If you're signed in to Redpah in this browser, and have allowed the extension there: your Redpah sign-in (the
  `redpah_auth_token` the site keeps in the page's own storage, which the extension reads from an open redpah.com tab
  the way the site does), when it changed since last sent; when it next finds you signed out there, on a redpah.com
  page it reads, the extension tells your instance to forget the one it sent (closing the site after signing out
  doesn't, until a redpah.com page is open again). Your Thingport instance sends it to Redpah to read your likes there;
  when it imports a model, with the request for the model's details and for each of its files, the free ones' included
  (a paid model's need it, to show you bought it); and when you connect it in Thingport, to see whose account it is. A
  model's details, when Thingport looks one up or fills in a model's details, and the site's free models on the
  dashboard are read without it.
- On MakerOnline: the download links MakerOnline gives the page for the files of a model you import, or of the models
  waiting on your Thingport instance for the extension (it asks your instance for that list on each MakerOnline page).
  Your instance downloads the files from those links.
- If you're logged into Printables, Thingiverse or MyMiniFactory in this browser: your username there, when it
  first sees it or it changes, so Thingport's web app can list your collections on that site when
  you pick one to sync with.
- If you're logged into Printables in this browser, at most once an hour while you're on its pages:
  your Printables collections (names, model counts and a few model pictures, private collections
  included), the models you liked there, and the models in the private collections you sync. Only
  you can see these on Printables, so this is how Thingport can sync them.

**To MakerWorld, Printables, Thingiverse, MyMiniFactory, Snapmaker Space, MakerOnline, Creality Cloud, NexPrint, Thangs, Cults3D, eufyMake, Pinshape, Toymakr3D, Makerables, CGTrader, GrabCAD, Meshy, PIXUP, Fab365, 3DExport, QIDI Maker, VoxelShare, YouMagine, Redpah and OwlCAD:**

- On MakerWorld, to find a model's download link, the extension asks MakerWorld's own website for
  it, the same way the page does when you click Download, using your existing MakerWorld session.
  It may also click the page's own Download button and read the link from the download that
  starts; that download is cancelled and removed from your download history straight away, so no
  file is saved. Where MakerWorld wants a puzzle solved first, during an import you started on its page, the
  extension shows MakerWorld's own puzzle on that page, as its Download button does, and sends MakerWorld the
  puzzle's answer with the next ask. On any MakerWorld page it asks your Thingport instance whether imports you
  started there wait for MakerWorld's puzzle; if they do, it offers them, and only once you click **Solve** does it
  open the puzzle and ask MakerWorld for their download links, the same way, sending the links to your instance.
- When you click **Download adapted** on a MakerWorld, Printables, Creality Cloud, Snapmaker Space, NexPrint,
  MakerOnline, eufyMake, QIDI Maker or VoxelShare model page, the extension
  downloads that model's file from the site, as the page's own Download button would, converts it inside your
  browser for the slicer and printer you chose, using the printer list it carries, and saves the result to your
  downloads. The file isn't sent anywhere else.
- On a Printables model page, while Adapt 3MFs is on, the extension asks Printables' own API which 3MFs
  the model has, the same way the page does, using your existing Printables session if you're signed in. When
  you click **Download adapted** there, it asks it for that file's download link, as the page's own Download
  does.
- On a Creality Cloud, Snapmaker Space or NexPrint model page you allowed the extension on, while Adapt 3MFs is
  on, the extension asks the site's own API which print profiles the model has, the same way the page does,
  without your sign-in. When you click **Download adapted** there, it asks the site for that profile's download
  link with the sign-in the page keeps for itself (its session cookie), as the page's own Download does.
- On a MakerOnline model page you allowed the extension on, while Adapt 3MFs is on, the extension asks MakerOnline's
  own API which print profiles and 3MFs the model has, the same way the page does, without your sign-in. It also has
  the page note on itself which profile you pick, from the page's own state, so the button can follow it. When you
  click **Download adapted** there, it has the page ask for that file's download link, with the sign-in the page keeps
  (its session cookie) and the token MakerOnline's own anti-bot script makes, as the page's own Download does.
- On an eufyMake model page you allowed the extension on, while Adapt 3MFs is on, the extension asks eufyMake's API
  (aiot-wapi-eu.ankermake.com) which 3MFs the model has, the same way the page does, without your sign-in. When you
  click **Download adapted** there, it asks again for a fresh link and downloads the file from eufyMake's file host,
  also without your sign-in.
- On a QIDI Maker model page you allowed the extension on, while Adapt 3MFs is on, the extension asks QIDI Maker's own
  API which print profiles the model has, the same way the page does, without your sign-in. When you click **Download
  adapted** there, it downloads the picked profile's file from QIDI Maker's file host, also without your sign-in, so
  the download isn't counted on your account there.
- On a VoxelShare model page you allowed the extension on, while Adapt 3MFs is on, the extension asks VoxelShare's own
  API (api.voxelshare.com) which print profiles the model has, the same way the page does, without your sign-in, and
  reads which one you picked from the page's own list. When you click **Download adapted** there, it asks again for a
  fresh link and downloads the profile's file from VoxelShare's image host, also without your sign-in, so the download
  isn't reported to your account there.
- On a MakerWorld collection import, the extension moves your tab from one model page to the next,
  just as if you were clicking through them.
- While your Thingport instance is waiting for a fresh Printables sign-in, for a publish run or for half an hour after
  an import needed one: one request to printables.com's own sign-in renewal (`/auth/refresh`), with your existing
  Printables session, as the site renews it itself, even with no Printables page open. Nothing is sent when it isn't
  waiting.
- On Printables, once per open tab, the extension asks Printables' own API which account you're
  logged in as, the same way the page does, using your existing Printables session. At most once an
  hour it also asks it, the same way, for your collections, your liked models and the models in
  the private collections you sync.
- On Snapmaker Space, once you've allowed it there: Snapmaker's sign-in lasts a day, so every few hours while the
  browser is open, when it's running out, the extension renews it at Snapmaker's own sign-in service (id.snapmaker.com)
  the same way the site does, sending it the refresh token from the site's cookies, and writes the renewed sign-in
  back into the site's own cookies, so you stay signed in there. Signed in to its China site too, and allowed there,
  it renews that sign-in the same way at the China site's own sign-in service (id.snapmaker.cn), into the China
  site's cookies. When you open the panel on a model page, it also asks Snapmaker's public model API which print profiles the
  model has.
- On MakerOnline, once you've allowed it there: MakerOnline gives its files only to its own pages, so to import a model
  the extension asks MakerOnline's download service for each file's link from the page itself, the same way the page's
  own Download button does, with your existing MakerOnline sign-in and the page's own security check. Where
  MakerOnline wants a puzzle solved first, the extension shows MakerOnline's own puzzle on that page, as its Download
  button does, and sends MakerOnline the puzzle's answer with the next ask. It also asks MakerOnline's public model API
  which print profiles a model has.
- On Creality Cloud, once you've allowed it there: when you open the panel on a model page, the extension asks Creality
  Cloud's public model API which print profiles the model has, the same way the page does, without your sign-in.
- On NexPrint, once you've allowed it there: when you open the panel on a model page, the extension asks NexPrint's
  public model API which print profiles the model has, the same way the page does, without your sign-in.
- On Thangs, once you've allowed it there: when you open the panel on a model page, the extension asks Thangs whether
  your account may download the model, with your existing Thangs sign-in, the same way the page's own Download button
  does. This doesn't download anything.
- On CGTrader, once you've allowed it there: when you open the panel on a model page, the extension asks CGTrader for
  the model's details the page itself loads, with your existing CGTrader sign-in, to see whether you've bought a paid
  model. This doesn't download anything.
- On Redpah, once you've allowed it there: when you open the panel on a model page while signed in there, the
  extension asks Redpah's own API (api.redpah.com) for the model's details, with the sign-in the page keeps, the same
  way the page does, to see whether you've bought a paid model. This doesn't download anything.
- On Thingiverse: when your Thingport instance can't read a thing marked NSFW that you import from its page, the
  extension asks thingiverse.com's own API for that thing from your tab, with the sign-in the page keeps in its own
  storage, the same way the page does. The sign-in stays on thingiverse.com. This doesn't download anything.
- On Meshy, once you've allowed it there: when you open the panel on a post's page, the extension asks Meshy whether
  your account's plan may download the post's model, with the sign-in the page itself keeps, the same way the page
  does before it shows its Download button. This doesn't download anything.
- On OwlCAD, once you've allowed it there: to export a CAD project, the extension opens it in OwlCAD's editor in a
  background tab, has the editor export it there, and closes the tab.

**The extension reads, on supported pages only:** the model's title and main picture, MakerWorld's page data for the
model, the model links listed on collection pages, on Thingiverse and MyMiniFactory your username from the page's
header, on Thingiverse the address it sends you back to once you allow your own app for Thingport, for that sign-in, and the sign-in the page keeps in its own storage, for an NSFW thing you import (above), on Cults3D, Pinshape, Toymakr3D and GrabCAD whether the page shows you signed in, on MyMiniFactory and
Cults3D whether a paid model's page offers you its download, on Meshy the sign-in and device id cookies the page
keeps, for the plan check above, and on Redpah the sign-in the page keeps in its own storage, for the purchase check above. On your Thingport instance, it reads only the address of
the approval page it opens there while you pair it, for the code your instance puts in it. It doesn't read any other
websites.

## What the extension doesn't do

- No analytics, tracking, telemetry or crash reporting.
- No advertising.
- No data sent to the extension's developer, or to any third party.
- No selling or sharing of data.
- No code downloaded from the internet: everything the extension runs is included in it.

## Permissions

| Permission                                       | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage                                          | Keeps the settings and data listed under "What the extension stores".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Cookies                                          | Reads MakerWorld's, Printables', MyMiniFactory's, MakerOnline's, Creality Cloud's, NexPrint's, Thangs', Cults3D's, Pinshape's, Toymakr3D's, Makerables', CGTrader's, GrabCAD's, Meshy's, PIXUP's, 3DExport's and QIDI Maker's session cookies (with Cults3D's Cloudflare clearance, CGTrader's bot-check token and Meshy's device id and bot-check token, which are sent to Thingport with those sign-ins, and CGTrader's `user_id` cookie, which is read only to tell whether you're signed in there and is never sent to Thingport), and reads and renews Snapmaker Space's and, while a publish run waits for one, Printables' sign-in cookies, only on their sites (see above). |
| Downloads                                        | Reads the link from the MakerWorld download it starts, then cancels and removes that download.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Scripting                                        | Adds the import button to MyMiniFactory's, Snapmaker Space's, MakerOnline's, Creality Cloud's, NexPrint's, Thangs', Cults3D's, eufyMake's, Pinshape's, OwlCAD's, Toymakr3D's, Makerables', CGTrader's, GrabCAD's, Meshy's, PIXUP's, Fab365's, 3DExport's and QIDI Maker's pages, and those of sites added later, once you allow them; on MakerOnline it also asks for file links from within the page, on MakerWorld it opens MakerWorld's own puzzle there when an import you started meets one, on eufyMake and Fab365 it reads the sign-in from the page's own storage, and on OwlCAD it exports a CAD project in an editor tab it opens (see above).                            |
| Alarms                                           | Renews the Snapmaker Space sign-in every few hours, once you've allowed Snapmaker Space.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Access to MakerWorld, Printables and Thingiverse | Shows the import button, and the Download adapted button on MakerWorld and Printables, on their pages. On Thingiverse it also applies the dark theme and hides ads, while those Offline features are on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Access to newer model sites (optional)           | Asked for only when you turn sites on under **Providers** in the popup: one at a time by clicking a site, or all of them with **Enable all** (MyMiniFactory, Snapmaker Space, MakerOnline, Creality Cloud, NexPrint, Thangs, Cults3D, eufyMake, Pinshape, OwlCAD, Toymakr3D, Makerables, CGTrader, GrabCAD, Meshy, PIXUP, Fab365, 3DExport, QIDI Maker, and sites added in later updates). You can take this access back in your browser's extension settings.                                                                                                                                                                                                                      |
| Access to your Thingport instance                | Requested for that one address when you set the extension up, so it can talk to your instance and, while you pair it, read the address of the approval page it opens there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Your control over your data

- Change your Thingport connection, disconnect from your instance (which deletes the connection and your sign-in from
  the extension, and asks your instance to remove a paired connection), or switch the extension off, from its
  toolbar popup. Clear your recently viewed models from its **History** tab.
- Remove a paired connection from your Thingport profile at any time: the extension can't sign in with it after that.
- Uninstalling the extension deletes everything it stored on that device. The synced list of recent
  imports can stay in your browser account's sync data while the extension is still installed on
  another of your browsers; clearing your browser's synced data removes it.
- Anything the extension sends to your Thingport instance is stored on your own server, under your
  control, like everything else in your Thingport library.

## Changes

If this policy changes, the updated version is published here with a new effective date. Every
past version is in the project's
[git history](https://github.com/TautvydasDerzinskas/Thingport/commits/main/extension/PRIVACY.md).

## Contact

Questions about this policy or the extension:
[open an issue on GitHub](https://github.com/TautvydasDerzinskas/Thingport/issues).
