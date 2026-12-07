---
title: "Thingport 1.9.0: Publish to ten sites, straight from your library"
description: "Thingport 1.9.0 publishes your models to MakerWorld, Printables, Thingiverse and seven more sites. Connected instances share their public chat rooms, you add your own supporting files, and Thingport imports from YouMagine and Redpah. Plus print records, print requests, generated preview pictures and a dashboard that saves."
pubDate: 2026-12-07
tags: ["release", "publishing", "chats", "connected-instances", "supporting-files", "providers"]
video:
  youtube: "gQFdMiqJbfM"
  title: "What's new in Thingport 1.9.0"
  length: "3:37"
  poster: "../../../../release-notes/screenshots/1.9.0-video.webp"
---

Until now, models only came into your Thingport instance. You imported them, sorted them, printed them. But the models
you design yourself had nowhere to go from there, except by hand, one site and one form at a time.

**Not any more.** Thingport 1.9.0 publishes your models to ten sites, straight from your library: MakerWorld,
Printables, Thingiverse and seven more. The title, description, tags and pictures come from the model, each 3MF is
checked the way the site will check it, and one short wizard sends it to one site or to several at once. Then Thingport
waits for each site's review and tells you when your model is out.

There's more in 1.9.0. You can also:

- **Join public chat rooms** on the Thingport instances you're connected to.
- **Add your own supporting files** to your models: instructions, parts lists, READMEs and CAD sources.
- **Import from two more sites**, YouMagine and Redpah.
- **Mark what you've printed**, with a record of each print, and spot printed models at a glance.
- **Print for each other**: the people you share your print queue with can print your requests.
- **Generate preview pictures** of a model on real surfaces, when there's no photo of a print yet.
- **Customize your dashboard and keep it**: a fix makes every change stick.

## Try it on our demo, hosted by Simafri

Want to see all this before you install anything? The [live demo](https://demo.thingport.net) runs on a managed VPS
from <a href="https://www.simafri.com/en/managed-vps/" rel="sponsored">Simafri</a>, who sponsor its hosting. Thank you,
Simafri! And if you'd like a Thingport instance of your own on a server someone else keeps running, their
<a href="https://www.simafri.com/en/managed-vps/" rel="sponsored">managed VPS hosting</a> is a great place to start.

## Publish to ten sites, straight from your library

Made something worth sharing? The new **Publishing feature** sends a model from your library to **MakerWorld**,
**Printables**, **Thingiverse**, **Creality Cloud**, **NexPrint**, **QIDI Maker**, **VoxelShare**, **Snapmaker Space**,
**MakerOnline** or **eufyMake**.

![Publishing to MakerWorld: the details, filled in from the model](../../../../release-notes/screenshots/1.9.0-publish-wizard.webp)

Pick **Publish to…** in the model's **⋮** menu, and a short wizard does the rest:

- **Details:** the title, description, tags and licence come from the model. You fill in only what the site asks for,
  such as its category.
- **Pictures:** click the ones to send, in order. The first is the cover.
- **Files:** for the sites that take print profiles, each 3MF is checked the way the site will check it. Thingport
  fixes what it can in the copy it sends, makes it for one of the site's printers, and tells you if something only the
  site's slicer can change.
- **Send:** as a draft, privately or for everyone.

Several sites in mind? **Publish to… → Several sites…** sends it to all of them in one go: what they share is typed
once, and each site's own questions wait under its name. Then close the wizard. Publishing goes on in the background,
waits for each site's review, even across a restart, and a notification tells you when your model is out, or why a site
turned it down.

![Publish to several sites: what they share, typed once](../../../../release-notes/screenshots/1.9.0-publish-several.webp)

Thingport publishes as you. Connect your accounts in the Configuration dialog under **Providers**, where a small badge
on each site says whether publishing is ready. Thingiverse now takes your own account, and the Thingport Grab
extension keeps your Printables and Snapmaker Space sign-ins fresh. Once it's out, the model's page shows its new home
beside its source. More in [Publishing](/docs/features/publishing/).

## Generate preview pictures of your prints

Most sites want photos before a model goes up, and most models in a library have none. The new **Generate** button
under Pictures in the Edit model dialog puts your model on real wood, a workbench, a leather pad or a wool mat, lit like
a real room, so it looks like a photo, not a screenshot. Pick an angle and a surface for each picture, and they're added
when you save.

![Generate pictures in the Edit model dialog: one model on white oak, a leather pad and a wool mat](../../../../release-notes/screenshots/1.9.0-generated-pictures.webp)

Studio can add them too, when you save a design as a new model. It all happens in your browser, so it works offline. More in
[Pictures on real surfaces](/docs/features/3d-previews/#pictures-on-real-surfaces).

## Public chat rooms, shared with connected instances

Connected instances already let you chat with a partner instance's people, one to one or in a private room an admin set
up. Now **public rooms** cross over too. People on a partner instance find them under **Rooms on partners** in Chats
and join on their own, no admin needed, with the room's latest messages there to catch up on. Your people can join
theirs the same way.

![Rooms on partners in Chats: public rooms on two connected instances, to join](../../../../release-notes/screenshots/1.9.0-rooms-on-partners.webp)

A makerspace's #help room, a club's print-of-the-week: one room for everyone, whichever Thingport instance they're on.
More in [Connected instances](/docs/features/connected-instances/#chats).

## Supporting files: add your own

In 1.8.0, a model's instructions, parts lists and READMEs got a tab of their own on its page. Now the **Supporting files
feature** takes its next big step: **add them to your own models**.

![The Files section of the Edit model dialog: a README, an assembly guide, a parts list and a CAD source](../../../../release-notes/screenshots/1.9.0-supporting-files-add.webp)

- **Drop files on the Supporting files tab**, or pick **Add files**, and a toast says where each one went: a 3D model
  becomes a plate, a sliced file the prepared print when there's none yet, and anything else, from a PDF to a CAD
  source, a supporting file.
- **Rename any file**, model files included, and change what it is: make a plate a supporting file, or a sliced file
  the print.
- **The Edit model dialog** has a new **Files** section, with the model files in their order and the supporting files
  below, and a **Pictures** section. Both save each change as you make it.

What's still to come: imports that bring in every file a site has, not only the model files. That's next. More in
[Supporting files](/docs/features/supporting-files/).

## Import from YouMagine and Redpah

Two more sites for your library:

- **[YouMagine](/docs/providers/youmagine/)**, the RC community: printable car, truck, boat and plane parts and whole
  kits. Its free, giveaway and bought designs, and your wishlist.
- **[Redpah](/docs/providers/redpah/)**, the marketplace with the big red elephant. Its free models need no sign-in at
  all, and the ones you bought and your likes come with yours.

That makes **25 sites** Thingport imports from, and the Thingport Grab extension sends your sign-in on both.

![Administration → Providers, newest first: Redpah and YouMagine lead the 25](../../../../release-notes/screenshots/1.9.0-providers.webp)

## Printed or not, at a glance

Every model's page now says **Printed** or **Not printed**, and printed models get a check mark on their cards. Click
the chip to **Mark as printed** in one go, or **Add print record** with the date, the number of copies, the printer,
the filament and a note. **Print history** keeps them all.

![Printed on a model's page, with its print records](../../../../release-notes/screenshots/1.9.0-printed.webp)

Downloading a model or opening it in your slicer no longer counts as a print. Instead, Thingport asks: **Did you print
it?** One click answers. A model you'd downloaded before keeps one print record, so nothing you've printed goes
missing. More in [Record a completed print](/docs/guides/tools/#record-a-completed-print).

## Print for each other with the Print queue tool

One printer, a household of people who want things printed. The **Print queue tool** now takes requests: in its
sharing dialog, pick **See and print them** for the people you trust with your queue. They get **Print it** on your
cards, your models open to them while they wait, and when they mark one printed, you get a notification.

![The Print queue tool: Print it on someone else's requests](../../../../release-notes/screenshots/1.9.0-print-requests.webp)

An admin updates the tool on the Administration → Tools page. More in the
[Print queue's README](/community/tools/print-queue/).

## Dashboard changes that stick

This one's a fix, but a big one. Every new account starts on the dashboard's **Homepage** template, and it couldn't
be saved: a panel you added, moved or removed was back after a reload, without a word. Now every change saves, and if
a save ever fails, Thingport tells you instead of quietly dropping it.

## Also new

- **Several print profiles in one Studio design**: group a design's plates into profiles, each its own 3MF with its
  own print settings, as MakerWorld does. Save to Thingport adds them all to the model, and **Open all in Studio**
  brings a model's profiles back together. More in [Studio](/docs/guides/studio/#plates-colors-and-export).
- **Studio's Parameters panel floats** over the view, so you see the model change as you try values. Drag it, resize
  it, or pin it beside Properties as a tab.
- **Studio plates in the order you want**: drag them into order, hide the ones you don't want saved or exported, and
  pick the plate whose picture the saved model gets. A new design asks for its name first.
- **Bookmark your tools**: **Bookmark tool** pins a tool to the sidebar, and one click opens it over whatever page
  you're on.
- **Sign in with single sign-on only**: an admin can turn off email and password on the Administration → Auth page,
  so everyone signs in through your OIDC provider. See [Require OIDC](/docs/guides/single-sign-on/#require-oidc).
- **Fix an author's details**: an admin can correct an author's name, bio and links from the **⋮** menu on their
  author page, and later imports keep the fix.
- **Where else a model lives**: add a model's page on another site, and it shows as a badge beside its source.
- **Why the logo is dressed up**: on a holiday, point at the sidebar's logo, or the icon in the Thingport Grab
  extension's popup, and a card says what day it is.
- **Safer files**: every change to a model's files takes its turn, a new model is saved whole or not at all, and the
  consume folder checks a file again before removing it.
- A partner instance's model shows its description under the pictures and its supporting files in a tab, as your own
  models do.
- Dashboard tabs that don't fit get scroll arrows, the weather widget speaks German, and newer German texts read better.

## Fixes

- The dark theme no longer flashes white while a page loads.
- On macOS, the Thingport Bridge desktop helper reaches your server on the local network again.
- Print queue cards show the date, not only the time.
- Open adapted follows each slicer's own rules more closely, so more of a designer's settings come through.
- In Studio's 3MFs, touching bodies such as an inlay print together instead of into each other, and a Bambu printer's
  nozzle is named.
- API tokens allowed Studio designs get Studio's newer tools too.

## Thank you

Thanks to everyone whose code is in this release:

- [joriswill](https://github.com/joriswill) found and fixed the dashboard that wouldn't save, and made Thingport say so
  when a save fails. Also: scroll arrows for dashboard tabs that don't fit, the weather widget in German with each
  language's own way of writing the forecast, the Homepage template's "Thingport Blog" title, and a polish of the newer
  German texts.
- [michaelfox](https://github.com/michaelfox) added recording completed prints from the model page, which the Printed
  or not feature grew from.
- [DarkCeltic](https://github.com/DarkCeltic) added **Edit author**, so an admin can correct an author's name, bio and
  links.
- [SeoliteQ](https://github.com/SeoliteQ) made the dark theme paint straight away on load, instead of light first.

And thanks to everyone whose reports and requests made it into 1.9.0:

- [gearaddict](https://github.com/gearaddict) asked for documentation uploaded apart from the model files, and
  [joriswill](https://github.com/joriswill) reported supporting files from the consume folder that didn't show: both
  are answered by adding your own supporting files.
- [SeoliteQ](https://github.com/SeoliteQ) asked for tools in the sidebar and the date on print queue cards, both done,
  and for printed status in the library and printing for someone else, which the Printed or not feature and print
  requests answer in part.
- [popy2k14](https://github.com/popy2k14) asked for print requests between the people on one instance.
- [lars-solberg](https://github.com/lars-solberg) asked for Studio's Parameters panel beside the view.
- [parkerreno](https://github.com/parkerreno) asked to turn off email and password sign-in.
- [CandidB](https://github.com/CandidB) reported the Thingport Bridge desktop helper not reaching a local server on
  macOS.
- [DarkCeltic](https://github.com/DarkCeltic) asked for several sites per author, a first part of which **Edit
  author** brings.

Keep them coming: the [issues](https://github.com/TautvydasDerzinskas/Thingport/issues) are where the next release
starts.

## Get it

Pull the new images and restart, as in [Updating](/docs/install/#updating):

```bash
docker compose pull && docker compose up -d
```

Built from a checkout instead? Pull the code and build the images again:

```bash
git pull && docker compose up -d --build
```

Update the frontend and backend together. The Print queue tool shows an **Update** on the Administration → Tools page
for print requests. The Thingport Grab extension updates itself through your browser's extension store. The Thingport
Bridge desktop helper doesn't: on a Mac, install the new one from the
[`bridge-latest` release](https://github.com/TautvydasDerzinskas/Thingport/releases/tag/bridge-latest) over the old one
so it can reach your server again.

Happy printing, and happy publishing.
