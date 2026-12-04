// What a page of each provider's sends the background, once per tab (content/providerAccount.ts): its sign-in, or who
// the user is there. Only the signed-in account: these pages link to plenty of other people's profiles too.

import { send } from "../shared/messages";
import { regionOfHost, type ProviderId } from "./index.generated";
import { cults3dSignedIn } from "./cults3d/content";
import { grabcadSignedIn } from "./grabcad/content";
import { syncMakeronline } from "./makeronline/content";
import { syncOwlcad } from "./owlcad/content";
import { captureMyminifactoryAccount } from "./myminifactory/account";
import { pinshapeSignedIn } from "./pinshape/content";
import { pixup3dSignedIn } from "./pixup3d/content";
import { fab365SignedIn } from "./fab365/content";
import { toymakr3dSignedIn } from "./toymakr3d/content";
import { syncPrintables } from "./printables/content";
import { youmagineSignedIn } from "./youmagine/content";
import { captureThingiverseAccount } from "./thingiverse/account";

/** The sign-in of the provider's site this page is on: its main one, or one of its regions. */
function syncSession(provider: ProviderId): void {
  void send("SYNC_PROVIDER_SESSION", { provider, region: regionOfHost(provider, location.hostname) });
}

/** What a page of each provider's sends on, once per tab. */
export const CAPTURE: Partial<Record<ProviderId, (id: ProviderId) => void>> = {
  makeronline: () => void syncMakeronline(),
  // It has no sign-in to send on: a visit is only the cue to export the CAD projects waiting for Grab.
  owlcad: () => void syncOwlcad(),
  // Its sign-in downloads the files and reads the likes; a new one comes with each sign-in there.
  crealitycloud: syncSession,
  // Its sign-in downloads the files; the site renews it as it refreshes the token, and each new one is sent on.
  nexprint: syncSession,
  // Its sign-in and Cloudflare clearance open the order and download pages; sent once they change, and only from a
  // signed-in page.
  cults3d: (id) => {
    if (cults3dSignedIn()) syncSession(id);
  },
  // Its sign-in downloads the files; Thingport renews it from the refresh token, so it's sent once it changes.
  thangs: syncSession,
  // Its sign-in downloads the files, and lasts a day: kept fresh by the background, and sent on.
  snapmaker: syncSession,
  // Its sign-in reads the likes; the site keeps it in page storage, which the background reads from this tab.
  eufymake: syncSession,
  // Its sign-in reads the likes and downloads bought models; the site keeps it in page storage, which the background
  // reads from this tab.
  redpah: syncSession,
  // Its sign-in downloads the files; sent once it changes, and only from a signed-in page.
  pinshape: (id) => {
    if (pinshapeSignedIn()) syncSession(id);
  },
  // Its sign-in downloads the files and reads the liked products; sent once it changes, and only from a signed-in page.
  toymakr3d: (id) => {
    if (toymakr3dSignedIn()) syncSession(id);
  },
  // Its sign-in reads the saved projects; only a signed-in visitor has the cookie at all, so each new one is sent on.
  makerables: syncSession,
  // Its sign-in downloads the files and reads the likes and wishlist; sent once it or the bot-check token beside it
  // changes, and only while the browser is signed in (cgtrader/session.ts).
  cgtrader: syncSession,
  // Its sign-in downloads the files; sent once it changes, and only from a signed-in page.
  grabcad: (id) => {
    if (grabcadSignedIn()) syncSession(id);
  },
  // Its sign-in downloads the files and reads the user's generations; Thingport renews it itself, so it's sent once it
  // changes.
  meshy: syncSession,
  // Its sign-in downloads the files and tells which models the user owns; the site issues it anew with every page, so
  // it's sent on each visit, and only from a signed-in page.
  pixup3d: (id) => {
    if (pixup3dSignedIn()) syncSession(id);
  },
  // Its sign-in downloads the files and reads the favourites; the site keeps it in page storage and issues a new access
  // token as it runs out, so it's sent on each visit, and only from a signed-in page.
  fab365: (id) => {
    if (fab365SignedIn()) syncSession(id);
  },
  // Its sign-in downloads the files and reads the user's own collections. Its cookies alone say whether anyone is
  // signed in, so they're read on every visit: a signed-out one clears the sign-in Grab sent, as signing out there
  // revokes it.
  threedexport: syncSession,
  // Its sign-in reads the user's own collections and likes. Only a signed-in visitor has its cookie, so it's read on
  // every visit: a signed-out one clears the sign-in Grab sent.
  qidimaker: syncSession,
  // Its sign-in reads the user's own collections and likes. Only a signed-in visitor has its cookie, and the site
  // renews it as it's used, so it's read on every visit: a signed-out one clears the sign-in Grab sent. Its China
  // site's pages send that site's own.
  voxelshare: syncSession,
  // Its sign-in downloads the files and reads the wishlist; the site issues it anew with every page, so it's sent on
  // each visit, and only from a signed-in page.
  youmagine: (id) => {
    if (youmagineSignedIn()) syncSession(id);
  },
  printables: () => void syncPrintables(),
  myminifactory: captureMyminifactoryAccount,
  thingiverse: captureThingiverseAccount,
};
