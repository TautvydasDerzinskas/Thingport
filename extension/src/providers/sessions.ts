// How each provider's sign-in reads from this browser's cookies (eufyMake's from its pages' storage), for
// background/sessionSync.ts, and each of its regions' by `provider:region`. One without is signed in some other way
// (an admin's key, the user's own API key or username) or not at all.

import type { SessionKey, SessionSource } from "../background/sessionSync";
import { crealitycloudSession } from "./crealitycloud/session";
import { cults3dSession } from "./cults3d/session";
import { eufymakeSession } from "./eufymake/session";
import { makeronlineSession } from "./makeronline/background";
import { myminifactorySession } from "./myminifactory/session";
import { nexprintSession } from "./nexprint/session";
import { pinshapeSession } from "./pinshape/session";
import { printablesSession } from "./printables/session";
import { snapmakerChinaSession, snapmakerSession } from "./snapmaker/session";
import { thangsSession } from "./thangs/session";
import { makerablesSession } from "./makerables/session";
import { toymakr3dSession } from "./toymakr3d/session";
import { cgtraderSession } from "./cgtrader/session";
import { grabcadSession } from "./grabcad/session";
import { meshySession } from "./meshy/session";
import { pixup3dSession } from "./pixup3d/session";
import { fab365Session } from "./fab365/session";
import { threedexportSession } from "./threedexport/session";
import { qidimakerSession } from "./qidimaker/session";
import { voxelshareChinaSession, voxelshareSession } from "./voxelshare/session";
import { youmagineSession } from "./youmagine/session";
import { redpahSession } from "./redpah/session";

export const SESSION_SOURCES: Partial<Record<SessionKey, SessionSource>> = {
  myminifactory: myminifactorySession,
  snapmaker: snapmakerSession,
  "snapmaker:cn": snapmakerChinaSession,
  makeronline: makeronlineSession,
  crealitycloud: crealitycloudSession,
  nexprint: nexprintSession,
  thangs: thangsSession,
  cults3d: cults3dSession,
  eufymake: eufymakeSession,
  pinshape: pinshapeSession,
  printables: printablesSession,
  toymakr3d: toymakr3dSession,
  makerables: makerablesSession,
  cgtrader: cgtraderSession,
  grabcad: grabcadSession,
  meshy: meshySession,
  pixup3d: pixup3dSession,
  fab365: fab365Session,
  threedexport: threedexportSession,
  qidimaker: qidimakerSession,
  voxelshare: voxelshareSession,
  "voxelshare:cn": voxelshareChinaSession,
  youmagine: youmagineSession,
  redpah: redpahSession,
};
