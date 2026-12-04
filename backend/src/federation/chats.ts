import type { Chat, ChatAttachment, ChatMessage, Peer, Prisma, RemotePerson } from "@prisma/client";
import crypto from "node:crypto";
import { z } from "zod";
import { prisma } from "../db";
import { getPublicUrl, getSocialSettings } from "../services/settingsService";
import { sharedPrintIds, sharedPrintOwners } from "../services/socialService";
import { HttpError } from "../utils/fileUtils";
import { paragraphOf } from "../utils/htmlEntities";
import { originOf } from "./addresses";
import { DELIVERY_TRIED_FOR_MS, enqueueActivity, kickDelivery } from "./delivery";
import { avatarIcon } from "./publish";
import { AP_PREFIX, getRuntime, INSTANCE, type Runtime } from "./runtime";
import { isFederationLive } from "./settings";

/** Chats with partners' people (docs/FEDERATION_DEVELOPMENT.md, "Chats"). This instance speaks for its own people:
 *  every activity is the instance actor's, signed with its key, with the person a Note is from embedded as its
 *  `attributedTo`. A partner believes that only of people on that partner's own origin, except in a room hosted on it:
 *  a room is kept by the instance that hosts it, which passes on (`Announce`) what its members elsewhere say. A partner
 *  with members keeps a copy of the room (`Chat.remoteApId`), told its name and members on each change (`Update` of
 *  its `Group`); their people's messages go to the host. A public room is listed to every partner (its Group addressed
 *  to Public), whose people join it by asking its host (`Add` of the person), which sends who's in it and what was
 *  said lately (`Add` of each Note), or refuses (`Reject`). Direct messages: each side keeps its own chat of the two.
 *  Storing what arrives, and notifying, is chatService's; this file is the wire. */

const AS = "https://www.w3.org/ns/activitystreams";
const PUBLIC = `${AS}#Public`;
/** A room's Group addressed to Public (in either form a partner may send it) is listed to every partner. */
export const isPublicAddress = (url: string) => url === PUBLIC || url === "as:Public" || url === "Public";

export type PersonCard = { id: string; name: string; handle: string | null; instance: string; origin: string };
export type IncomingPerson = { id: string; name: string | null; preferredUsername: string | null; icon: string | null };
export type IncomingNote = {
  id: string;
  attributedTo: IncomingPerson | null;
  to: string[];
  context: string | null;
  text: string;
  attachments: { href: string; name: string }[];
  /** When it was written, as its instance says. */
  published?: Date | null;
};
export type IncomingGroup = {
  id: string;
  name: string | null;
  summary: string | null;
  /** When its host changed it; null from one that doesn't say. */
  updated: Date | null;
  members: IncomingPerson[];
  /** Public there: listed to every partner, for their people to join. */
  public?: boolean;
};

/** Thrown to answer a partner with an error, so its delivery tries the activity again later instead of it being lost:
 *  chats are off here for now, or a room's message came before the room. Fedify answers 500 and doesn't count it as
 *  handled. */
export class RetryLater extends Error {}

// A partner's deletion of a message not here yet: kept a while, so the message is dropped when it comes.
const TOMBSTONE_MS = 7 * 24 * 60 * 60 * 1000;
const tombstoneKey = (apId: string) => `thingport:chat-deleted:${apId}`;

/** Whether `apId` was deleted, before it came, by one of `origins` (the instance whose person wrote it, or the room's
 *  host). The record goes once it's used. */
async function deletedBefore(apId: string, origins: (string | null)[]): Promise<boolean> {
  const found = await prisma.federationKv.findUnique({ where: { key: tombstoneKey(apId) } });
  if (!found || (found.expiresAt && found.expiresAt < new Date())) return false;
  const origin = (found.value as { origin?: unknown } | null)?.origin;
  if (typeof origin !== "string" || !origins.includes(origin)) return false;
  await prisma.federationKv.delete({ where: { key: found.key } }).catch(() => {});
  return true;
}

/** Where this instance is, and its actor: all that addressing and queuing something takes. */
export type Here = Pick<Runtime, "origin" | "actorUrl">;

export const personUrl = (at: Here, userId: string) => `${at.origin}${AP_PREFIX}/actors/${userId}`;
const messageUrl = (at: Here, id: string) => `${at.origin}${AP_PREFIX}/messages/${id}`;
export const roomUrl = (at: Here, chatId: string) => `${at.origin}${AP_PREFIX}/rooms/${chatId}`;
// A room's id in its address, as a host makes them (`roomUrl`) and takes them back (`localRoomId`): what's listed from a
// partner is only what that partner would answer a join to.
const ROOM_ID = /^[a-z0-9]{10,40}$/i;

/** A room's address at `peer`, as its rooms are addressed. */
function isRoomOf(peer: Peer, url: string): boolean {
  const prefix = `${peer.origin}${AP_PREFIX}/rooms/`;
  return url.length <= 500 && url.startsWith(prefix) && ROOM_ID.test(url.slice(prefix.length));
}
const modelUrl = (at: Here, printId: string) => `${at.origin}${AP_PREFIX}/models/${printId}`;

/** The id of one of this instance's people, from their actor's address here; null for anything else. */
export function localUserId(runtime: Pick<Runtime, "origin">, url: string): string | null {
  const prefix = `${runtime.origin}${AP_PREFIX}/actors/`;
  const id = url.startsWith(prefix) ? url.slice(prefix.length) : "";
  return /^[a-z0-9]{10,40}$/i.test(id) && id !== "instance" ? id : null;
}

/** A room hosted here, from its Group's address; null for anything else. */
function localRoomId(runtime: Runtime, url: string): string | null {
  const prefix = `${runtime.origin}${AP_PREFIX}/rooms/`;
  const id = url.startsWith(prefix) ? url.slice(prefix.length) : "";
  return ROOM_ID.test(id) ? id : null;
}

export async function live(): Promise<Runtime | null> {
  return (await isFederationLive()) ? getRuntime() : null;
}

/** Here as the runtime has it, without loading it: a chat change made while connected instances are off (a message
 *  deleted, someone joining or leaving, a room changed or deleted) is queued for partners all the same, and sent once
 *  they're on again. */
export async function here(db?: Pick<Prisma.TransactionClient, "setting">): Promise<Here> {
  // In the caller's transaction when it has one: it needn't wait for another connection while holding its own.
  const publicUrl = await getPublicUrl(db);
  // What partners know this instance by: without it nothing can be addressed to them, so the change isn't made (its
  // transaction undone) and can be made again once it's set.
  if (!publicUrl) {
    throw new HttpError(
      409,
      "Set this instance's Public URL first: partners can't be told without it",
      "no_public_url",
    );
  }
  const origin = new URL(publicUrl).origin;
  return { origin, actorUrl: new URL(`${origin}${AP_PREFIX}/actors/${INSTANCE}`) };
}

/** Federation work queued in a transaction of the chat change it follows, so neither is kept without the other. */
type Db = Prisma.TransactionClient;

/** Queues `activity` for `peer`. `chat`: the room's address, or the person a direct chat is with; what's queued for one
 *  goes in order. */
async function send(
  runtime: Here,
  peer: Pick<Peer, "id" | "origin" | "inboxUrl">,
  chat: string,
  activity: Record<string, unknown>,
  tx?: Db,
): Promise<void> {
  if (!peer.inboxUrl) return;
  await enqueueActivity(
    {
      origin: peer.origin,
      inboxUrl: peer.inboxUrl,
      peerId: peer.id,
      orderKey: chat,
      activity: {
        "@context": AS,
        id: `${runtime.origin}${AP_PREFIX}/activities/${crypto.randomUUID()}`,
        actor: runtime.actorUrl.href,
        ...activity,
      },
    },
    tx,
  );
}

/** Sends what was queued in a transaction, once it's committed. */
export function kick(): void {
  kickDelivery();
}

/** One of this instance's people, as a Note names them. */
export async function localPerson(runtime: Here, userId: string, db: Db = prisma): Promise<Record<string, unknown>> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { displayName: true, username: true } });
  // From what's kept here only, in the caller's transaction: it's read inside ones holding a room's lock (a message's,
  // a join's history), which mustn't wait on Gravatar.
  const icon = await avatarIcon(runtime, userId, { offline: true, db });
  return {
    id: personUrl(runtime, userId),
    type: "Person",
    name: user?.displayName.slice(0, 120) ?? "Someone",
    preferredUsername: user?.username ?? undefined,
    icon: icon ? { type: "Image", url: icon } : undefined,
  };
}

/** Someone a message came from, as it said, for showing them while they're not (or no longer) known here. */
export function cardOf(person: IncomingPerson): PersonCard {
  const origin = originOf(person.id) ?? "";
  const host = origin ? new URL(origin).host : "";
  return {
    id: person.id,
    name: (person.name || person.preferredUsername || host || "Someone").slice(0, 120),
    handle: person.preferredUsername ? `${person.preferredUsername.toLowerCase().slice(0, 30)}@${host}` : null,
    instance: host,
    origin,
  };
}

type StoredMessage = ChatMessage & { attachments: ChatAttachment[] };

/** A message as a Note: one written here by one of its people, or one from elsewhere this instance passes on. */
async function noteOf(runtime: Here, message: StoredMessage, context: string | null, to: string[], db: Db = prisma) {
  const card = message.remoteSenderCard as PersonCard | null;
  const attributedTo =
    message.senderId && !card
      ? await localPerson(runtime, message.senderId, db)
      : card
        ? { id: card.id, type: "Person", name: card.name, preferredUsername: card.handle?.split("@")[0] }
        : null;
  return {
    id: message.apId ?? messageUrl(runtime, message.id),
    type: "Note",
    // None for one whose writer's account is gone: only a room's history, from its host, is taken so (placeNote).
    ...(attributedTo ? { attributedTo } : {}),
    to,
    ...(context ? { context } : {}),
    content: paragraphOf(message.body),
    source: { content: message.body, mediaType: "text/plain" },
    published: message.createdAt.toISOString(),
    attachment: message.attachments.flatMap((attachment) =>
      attachment.printId
        ? [{ type: "Link", href: modelUrl(runtime, attachment.printId), name: attachment.name }]
        : attachment.remoteModelApId
          ? [{ type: "Link", href: attachment.remoteModelApId, name: attachment.name }]
          : [],
    ),
  };
}

type ChatWithRemote = Chat & {
  remoteMembers: { person: RemotePerson & { peer: Peer } }[];
  hostPeer: Peer | null;
};

async function chatWithRemote(chatId: string, db: Db = prisma): Promise<ChatWithRemote | null> {
  return db.chat.findUnique({
    where: { id: chatId },
    include: { remoteMembers: { include: { person: { include: { peer: true } } } }, hostPeer: true },
  });
}

/** The partners with people in a chat hosted here, now. */
export async function partnersOf(chatId: string): Promise<string[]> {
  const rows = await prisma.chatRemoteMember.findMany({
    where: { chatId },
    select: { person: { select: { peerId: true } } },
  });
  return [...new Set(rows.map((row) => row.person.peerId))];
}

// Sent to while paused too: delivery keeps what's queued for a paused partner, in order, until it's resumed.
const reachable = (peer: Peer | null | undefined): peer is Peer =>
  Boolean(peer && (peer.status === "ACTIVE" || peer.status === "PAUSED"));
const REACHABLE = { in: ["ACTIVE", "PAUSED"] as ("ACTIVE" | "PAUSED")[] };
// A room's update, kept well inside what a partner's inbox takes (256 KiB), however long its members' names.
const GROUP_BUDGET = 200 * 1024;
/** Who a room's update names, at most: what a partner takes of it. */
export const MAX_GROUP_MEMBERS = 1000;
// What was said lately in a room, sent to a partner whose person just came into it: a page, as someone here sees.
const HISTORY_MESSAGES = 50;
// Public rooms a partner lists, at most.
export const MAX_LISTED_ROOMS = 200;
// How long a host has to answer a join before a room list leaving its room out takes the joiner out: as long as the
// asking's delivery may keep trying, then its answer's, and an hour more. An answer, however late, comes within that
// unless one of the two was given up on; and while it's queued, nothing said in the room after it comes before it.
const JOIN_ANSWER_MS = 2 * DELIVERY_TRIED_FOR_MS + 60 * 60 * 1000;
// How far ahead of this instance's clock a partner's room list may be dated: past that, it isn't taken.
const MAX_CLOCK_AHEAD_MS = 5 * 60 * 1000;
// How long a partner's room it stopped listing is remembered, against a listing read before that.
const UNLISTED_KEPT_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------------
// Sending

/** A message written here, sent on to wherever else it's read: the other person's instance, every partner with members
 *  in a room hosted here, or the host of a room hosted elsewhere. */
export async function messageWritten(chatId: string, messageId: string, tx?: Db): Promise<void> {
  const db = tx ?? prisma;
  const runtime = await live();
  const chat = await chatWithRemote(chatId, db);
  if (!runtime || !chat) return;
  const message = await db.chatMessage.findUnique({ where: { id: messageId }, include: { attachments: true } });
  if (!message || message.deletedAt || !message.senderId) return;
  const id = messageUrl(runtime, message.id);
  const sent = { ...message, apId: id };
  if (chat.hostPeerId) {
    if (!reachable(chat.hostPeer) || !chat.remoteApId) return;
    const note = await noteOf(runtime, sent, chat.remoteApId, [chat.remoteApId], db);
    await send(runtime, chat.hostPeer, chat.remoteApId, { type: "Create", to: [chat.remoteApId], object: note }, tx);
  } else if (chat.kind === "DIRECT") {
    const other = chat.remoteMembers[0]?.person;
    if (!other || !reachable(other.peer)) return;
    const note = await noteOf(runtime, sent, null, [other.apId], db);
    await send(runtime, other.peer, other.apId, { type: "Create", to: [other.apId], object: note }, tx);
  } else {
    const room = roomUrl(runtime, chat.id);
    const note = await noteOf(runtime, sent, room, [room], db);
    for (const peer of peersIn(chat)) await send(runtime, peer, room, { type: "Create", to: [room], object: note }, tx);
  }
  await db.chatMessage.updateMany({ where: { id: message.id, apId: null }, data: { apId: id } });
}

const peersIn = (chat: ChatWithRemote): Peer[] => {
  const peers = new Map(chat.remoteMembers.map(({ person }) => [person.peer.id, person.peer]));
  return [...peers.values()].filter(reachable);
};

/** A message deleted here, deleted wherever else it's kept. `exceptPeerId`: the partner it was deleted from, already
 *  without it. */
export async function messageDeleted(chatId: string, messageId: string, exceptPeerId?: string, tx?: Db): Promise<void> {
  const db = tx ?? prisma;
  const runtime = await here(tx);
  const chat = await chatWithRemote(chatId, db);
  const message = await db.chatMessage.findUnique({ where: { id: messageId }, select: { apId: true, senderId: true } });
  if (!chat || !message) return;
  // One written here and deleted before it went out still has the address it went out under.
  const apId = message.apId ?? (message.senderId ? messageUrl(runtime, messageId) : null);
  if (!apId) return;
  const peers = chat.hostPeerId ? (reachable(chat.hostPeer) ? [chat.hostPeer] : []) : peersIn(chat);
  const order =
    chat.remoteApId ??
    (chat.kind === "DIRECT" ? chat.remoteMembers[0]?.person.apId : null) ??
    roomUrl(runtime, chat.id);
  for (const peer of peers) {
    if (peer.id !== exceptPeerId) await send(runtime, peer, order, { type: "Delete", object: apId }, tx);
  }
}

type GroupMember = { id: string; type: "Person"; name: string; preferredUsername?: string };

/** Everyone in a room as its update names them, no pictures, names cut as far as it takes to stay within the budget.
 *  Addresses alone past it (an instance on a very long host name): no handles, then as many of this instance's own people
 *  as fit. Partners' people (`kept`) are always named, as their instances keep the room by them. */
export function membersWithin(members: GroupMember[], kept: Set<string> = new Set()): GroupMember[] {
  for (const length of [80, 24, 8, 0]) {
    const cut = members.map((member) => ({ ...member, name: member.name.slice(0, length) }));
    if (Buffer.byteLength(JSON.stringify(cut)) <= GROUP_BUDGET) return cut;
  }
  const bare: GroupMember[] = members.map(({ id, type }) => ({ id, type, name: "" }));
  let size = Buffer.byteLength(JSON.stringify(bare));
  while (size > GROUP_BUDGET) {
    const at = bare.findLastIndex((member) => !kept.has(member.id));
    if (at < 0) break;
    size -= Buffer.byteLength(JSON.stringify(bare[at])) + 1;
    bare.splice(at, 1);
  }
  return bare;
}

// When the last room update was dated: each after it, though in the same millisecond, as a partner applies only a
// newer one (a room made public then private at once would otherwise stay listed there).
let lastRoomUpdate = 0;
function roomUpdateTime(): string {
  lastRoomUpdate = Math.max(Date.now(), lastRoomUpdate + 1);
  return new Date(lastRoomUpdate).toISOString();
}

/** A room hosted here, as its partners with members are told it: its name, description and everyone in it, stamped with
 *  when, so a partner never applies an older one over a newer. `formerPeerIds` are told too, so those whose people are no
 *  longer in it drop their copy. A public room is told to every partner, which lists it; `listedBefore` (it was public
 *  until this change) tells every partner too, so they stop listing it. Who's in a private room is only for partners
 *  with people in it. */
export async function roomChanged(
  chatId: string,
  formerPeerIds: string[] = [],
  tx?: Db,
  listedBefore = false,
): Promise<void> {
  if (!tx) {
    // On its own (a partner forgotten, say): under the room's row lock, as a change to who's in it takes it, so the
    // roster it reads and the time it's dated with come both before or both after such a change.
    await prisma.$transaction(
      async (own) => {
        await own.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR UPDATE`;
        await roomChanged(chatId, formerPeerIds, own, listedBefore);
      },
      { timeout: 30_000 },
    );
    kickDelivery();
    return;
  }
  const db = tx;
  const runtime = await here(tx);
  const chat = await chatWithRemote(chatId, db);
  if (!chat || chat.kind !== "ROOM" || chat.hostPeerId) return;
  const locals = await db.chatMember.findMany({
    where: { chatId },
    select: { user: { select: { id: true, displayName: true, username: true } } },
  });
  const roster = [
    ...locals.map(({ user }) => ({
      id: personUrl(runtime, user.id),
      type: "Person" as const,
      name: user.displayName,
      preferredUsername: user.username ?? undefined,
    })),
    ...chat.remoteMembers.map(({ person }) => ({
      id: person.apId,
      type: "Person" as const,
      name: person.displayName,
      preferredUsername: person.username ?? undefined,
    })),
  ];
  // As many as a partner takes: a room with partners' people in it is smaller, so theirs are always named.
  const members = membersWithin(
    roster.slice(0, MAX_GROUP_MEMBERS),
    new Set(chat.remoteMembers.map(({ person }) => person.apId)),
  );
  const group = {
    id: roomUrl(runtime, chat.id),
    type: "Group",
    name: chat.name ?? "Room",
    summary: chat.description ?? undefined,
    updated: roomUpdateTime(),
    ...(chat.isPublic ? { to: [PUBLIC] } : {}),
    attachment: members,
  };
  const peers = new Map(peersIn(chat).map((peer) => [peer.id, peer]));
  const everyone = chat.isPublic || listedBefore;
  if (formerPeerIds.length || everyone) {
    const where = everyone ? { status: REACHABLE } : { id: { in: formerPeerIds }, status: REACHABLE };
    for (const peer of await db.peer.findMany({ where })) peers.set(peer.id, peer);
  }
  for (const peer of peers.values()) {
    const theirs = chat.remoteMembers
      .filter(({ person }) => person.peerId === peer.id)
      .map(({ person }) => person.apId);
    // A partner with nobody in a room that isn't public only stops listing it: told no more than which room, and when.
    const object =
      theirs.length || chat.isPublic ? group : { id: group.id, type: "Group", updated: group.updated, attachment: [] };
    // Addressed to the room: its partner's people are in its roster, and listing them again here could take the update
    // past what an inbox takes.
    await send(runtime, peer, group.id, { type: "Update", to: [group.id], object }, tx);
  }
}

/** A room hosted here deleted: its partners drop their copies. */
export async function roomDeleted(chatId: string, peerIds: string[], tx?: Db): Promise<void> {
  const runtime = await here(tx);
  if (!peerIds.length) return;
  for (const peer of await (tx ?? prisma).peer.findMany({ where: { id: { in: peerIds }, status: REACHABLE } })) {
    const room = roomUrl(runtime, chatId);
    await send(runtime, peer, room, { type: "Delete", object: room }, tx);
  }
}

/** Someone here asked to join a public room hosted elsewhere: its host is asked to add them, with their name and
 *  picture, as a message names them. */
export async function roomJoined(chat: Chat, userId: string, tx?: Db): Promise<void> {
  const runtime = await here(tx);
  if (!chat.hostPeerId || !chat.remoteApId) return;
  const host = await (tx ?? prisma).peer.findUnique({ where: { id: chat.hostPeerId } });
  if (!reachable(host)) return;
  const person = await localPerson(runtime, userId, tx);
  await send(runtime, host, chat.remoteApId, { type: "Add", object: person, target: chat.remoteApId }, tx);
}

/** What was said lately in a room hosted here, for `peer`, whose person just came into it: each message added to its
 *  copy, oldest first, after the update that put them in it. */
export async function historyTo(chatId: string, peer: Peer, tx?: Db): Promise<void> {
  const db = tx ?? prisma;
  // Queued with the update that put them in, though connected instances were turned off meanwhile: both go once
  // they're back on.
  const runtime = await here(tx);
  if (!reachable(peer)) return;
  const messages = await db.chatMessage.findMany({
    where: { chatId, deletedAt: null },
    include: { attachments: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: HISTORY_MESSAGES,
  });
  const room = roomUrl(runtime, chatId);
  const shared = await sharedNow(messages, db);
  const open = await openLinksNow(messages, db);
  for (const message of messages.toReversed()) {
    // Only models partners' people may open, as in a message sent with them in it: said before they came, it may carry
    // others, left out, its words going all the same. A link, too, only while what it names is still shared openly.
    const attachments = message.attachments.filter((item) =>
      item.printId ? shared.has(item.printId) : Boolean(item.remoteModelApId && open.has(item.remoteModelApId)),
    );
    if (!message.body.trim() && !attachments.length) continue;
    const note = await noteOf(runtime, { ...message, attachments }, room, [room], db);
    await send(runtime, peer, room, { type: "Add", to: [room], object: note, target: room }, tx);
    // The address it went out under, kept as a message sent live keeps it: a deletion later names it, also once its
    // writer's account is gone.
    await db.chatMessage.updateMany({ where: { id: message.id, apId: null }, data: { apId: note.id as string } });
  }
}

/** The models these messages carry that their senders share on Explore now (postMessage's rule elsewhere): their own,
 *  shared. One query for all of them, as it's read while the join holds the room's lock. */
async function sharedNow(messages: StoredMessage[], db: Db): Promise<Set<string>> {
  const ids = [...new Set(messages.flatMap((message) => message.attachments.flatMap((item) => item.printId ?? [])))];
  const owners = await sharedPrintOwners(ids, db);
  const shared = new Set<string>();
  for (const message of messages) {
    for (const item of message.attachments) {
      if (item.printId && message.senderId && owners.get(item.printId) === message.senderId) shared.add(item.printId);
    }
  }
  return shared;
}

/** The model links these messages carry that are still shared openly: a partner's that its index has off any limited
 *  collection, or one of this instance's own its owner shares on Explore. Nothing for one the index doesn't have. */
async function openLinksNow(messages: StoredMessage[], db: Db): Promise<Set<string>> {
  const hrefs = [
    ...new Set(messages.flatMap((message) => message.attachments.flatMap((item) => item.remoteModelApId ?? []))),
  ];
  if (!hrefs.length) return new Set();
  const theirs = await db.remoteModel.findMany({
    where: { apId: { in: hrefs }, limited: false },
    select: { apId: true },
  });
  // All in the caller's transaction: one waiting on a second connection could wait on the pool its own holds.
  const own = await localModelIds(hrefs, db);
  const ownShared = await sharedPrintIds([...own.values()], db);
  return new Set([
    ...theirs.map((model) => model.apId),
    ...[...own].filter(([, printId]) => ownShared.has(printId)).map(([href]) => href),
  ]);
}

/** A partner's person can't join a room hosted here (it's not public now, or full): their instance takes them out of
 *  its copy. */
export async function joinRefused(peer: Peer, personId: string, room: string): Promise<void> {
  const runtime = await here();
  const asked = { type: "Add", actor: peer.actorUrl ?? undefined, object: personId, target: room };
  await send(runtime, peer, room, { type: "Reject", object: asked });
}

/** A room asked about that isn't hosted here (any more): that partner drops what it keeps of it. */
export async function roomGoneFor(peer: Peer, room: string): Promise<void> {
  await send(await here(), peer, room, { type: "Delete", object: room });
}

/** Someone here left a room hosted elsewhere: its host takes them out. */
export async function roomLeft(chat: Chat, userId: string, tx?: Db): Promise<void> {
  const runtime = await here(tx);
  if (!chat.hostPeerId || !chat.remoteApId) return;
  const host = await (tx ?? prisma).peer.findUnique({ where: { id: chat.hostPeerId } });
  if (!reachable(host)) return;
  const left = { type: "Remove", object: personUrl(runtime, userId), target: chat.remoteApId };
  await send(runtime, host, chat.remoteApId, left, tx);
}

// ---------------------------------------------------------------------------------------------------------------------
// Receiving: what a partner sent, verified by Fedify against its compared key. Each only for an ACTIVE partner, with
// chats on here.

/** The partner `actorId` is, while it's ACTIVE (or `alsoPaused`, for what's answered with a retry while paused). */
async function senderPeer(actorId: URL, alsoPaused = false): Promise<Peer | null> {
  const peer = await prisma.peer.findFirst({
    where: { actorUrl: actorId.href, status: alsoPaused ? { in: ["ACTIVE", "PAUSED"] } : "ACTIVE" },
  });
  if (!peer) return null;
  const { enabled, chats } = await getSocialSettings();
  // Kept at the partner, tried again, until they're back on: nothing's lost meanwhile.
  if (!enabled || !chats) throw new RetryLater("Chats are off here for now");
  return peer;
}

/** The partner `actorId` is, for what it sends while ACTIVE. Paused after the inbox let it through: asked to send it again
 *  once it's resumed (RetryLater), not dropped. Anything else: null, ignored. */
async function sendingPeer(actorId: URL): Promise<Peer | null> {
  const peer = await senderPeer(actorId, true);
  if (peer?.status === "PAUSED") throw new RetryLater("That partner is paused here");
  return peer;
}

/** Whether `peer` is still ACTIVE, under a share lock on its row taken before any room's: a block or pause waits for what
 *  this applies. One paused after the inbox let it through has it sent again once it's resumed. */
async function stillActive(tx: Db, peer: Peer): Promise<boolean> {
  const [host] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Peer" WHERE id = ${peer.id} FOR SHARE`;
  if (host?.status === "PAUSED") throw new RetryLater("That partner is paused here");
  return host?.status === "ACTIVE";
}

/** This instance's own models among `hrefs` (a room's history bringing back what its people sent): each with its id
 *  here, for one still here. Only for showing it to who may read it anyway: a partner's link grants no one anything. */
export async function localModelIds(hrefs: string[], db: Db | typeof prisma = prisma): Promise<Map<string, string>> {
  const publicUrl = hrefs.length ? await getPublicUrl(db) : "";
  if (!publicUrl) return new Map();
  const prefix = `${new URL(publicUrl).origin}${AP_PREFIX}/models/`;
  const named = hrefs.flatMap((href) => {
    const id = href.startsWith(prefix) ? href.slice(prefix.length) : "";
    return /^[a-z0-9]{10,40}$/i.test(id) ? [[href, id] as const] : [];
  });
  if (!named.length) return new Map();
  const kept = await db.print.findMany({ where: { id: { in: named.map(([, id]) => id) } }, select: { id: true } });
  const found = new Set(kept.map((print) => print.id));
  return new Map(named.filter(([, id]) => found.has(id)));
}

/** Someone on `peer`, as a message or room names them: who the index has, or kept from now on as the message said,
 *  unlisted (they may share nothing there). Only someone on that partner's own origin. In `db`'s transaction, if given:
 *  nothing it writes is kept unless that is. */
export async function personOn(
  peer: Peer,
  person: IncomingPerson,
  db: Db | typeof prisma = prisma,
): Promise<RemotePerson | null> {
  if (originOf(person.id) !== peer.origin) return null;
  const card = cardOf(person);
  const found = await db.remotePerson.findUnique({ where: { apId: person.id } });
  if (found) {
    if (found.peerId !== peer.id) return null;
    if (found.listed) return found;
    return db.remotePerson.update({
      where: { id: found.id },
      data: {
        displayName: card.name,
        username: card.handle?.split("@")[0] ?? null,
        avatarUrl: person.icon && originOf(person.icon) === peer.origin ? person.icon : found.avatarUrl,
      },
    });
  }
  // Or kept by a message that came at the same moment: skipped, not failed, which would undo a transaction it's in.
  await db.remotePerson.createMany({
    data: {
      peerId: peer.id,
      apId: person.id,
      displayName: card.name,
      username: card.handle?.split("@")[0] ?? null,
      avatarUrl: person.icon && originOf(person.icon) === peer.origin ? person.icon : null,
      listed: false,
    },
    skipDuplicates: true,
  });
  const kept = await db.remotePerson.findUnique({ where: { apId: person.id } });
  return kept?.peerId === peer.id ? kept : null;
}

export type Arrival = {
  chatId: string;
  note: IncomingNote;
  sender: RemotePerson | null;
  /** Null for a room's history written by someone whose account is gone there. */
  card: PersonCard | null;
};

/** Where a Note from `peer` belongs, if anywhere: a room hosted here (from one of its members on that partner), the copy
 *  of a room that partner hosts, or direct messages with one of this instance's people. */
export async function placeNote(
  actorId: URL,
  note: IncomingNote,
  relayed: boolean,
  history = false,
): Promise<(Arrival & { peer: Peer; hostedHere: boolean }) | null> {
  const peer = await sendingPeer(actorId);
  const runtime = await getRuntime();
  if (!peer || !note.id) return null;
  // Only a room's history, from its host, may say nobody wrote it: one whose writer's account is gone there.
  if (!note.attributedTo && !(history && note.context)) return null;
  const author = note.attributedTo;
  const card = author ? cardOf(author) : null;
  if (await deletedBefore(note.id, [author ? originOf(author.id) : null, peer.origin])) return null;
  if (note.context) {
    const roomId = localRoomId(runtime, note.context);
    if (roomId) {
      // A member on that partner, in a room hosted here: never passed on by anyone but its own instance.
      if (relayed || !author || originOf(note.id) !== peer.origin) return null;
      const member = await prisma.chatRemoteMember.findFirst({
        where: { chatId: roomId, person: { apId: author.id, peerId: peer.id } },
        include: { person: true },
      });
      if (!member) return null;
      return { chatId: roomId, note, sender: member.person, card, peer, hostedHere: true };
    }
    // The copy of a room that partner hosts: whoever it says wrote, as its host passes it on.
    const copy = await prisma.chat.findUnique({ where: { remoteApId: note.context } });
    if (!copy && originOf(note.context) === peer.origin) {
      // A room's history comes after the update that made its copy, in the order they were sent: with no copy, nobody
      // here is in it any more (the last left meanwhile), so it's taken as answered rather than holding up what's
      // after it.
      if (history) return null;
      // Its room's update not here yet (one tried again after a failure can come later): this waits for it.
      throw new RetryLater("That room isn't here yet");
    }
    if (!copy || copy.hostPeerId !== peer.id) return null;
    // Its host's own people kept as known here, pictures and all; anyone else's, as the message names them.
    const sender = !author
      ? null
      : originOf(author.id) === peer.origin
        ? await personOn(peer, author)
        : await prisma.remotePerson.findUnique({ where: { apId: author.id } });
    return { chatId: copy.id, note, sender, card, peer, hostedHere: false };
  }
  // Direct messages: from someone on that partner, to one of this instance's people.
  if (relayed || !author || originOf(author.id) !== peer.origin || originOf(note.id) !== peer.origin) return null;
  const userIds = [...new Set(note.to.flatMap((to) => localUserId(runtime, to) ?? []))];
  if (userIds.length !== 1) return null;
  const user = await prisma.user.findUnique({ where: { id: userIds[0] }, select: { id: true } });
  const sender = user ? await personOn(peer, author) : null;
  if (!user || !sender) return null;
  const chatId = await directChatWith(user.id, sender);
  return { chatId, note, sender, card, peer, hostedHere: false };
}

/** The direct messages between one of this instance's people and someone on a partner, started if there are none. */
export async function directChatWith(userId: string, person: RemotePerson): Promise<string> {
  const directKey = `r:${userId}:${person.apId}`;
  const found = await prisma.chat.findUnique({ where: { directKey }, select: { id: true } });
  if (found) {
    await prisma.chatRemoteMember.createMany({
      data: [{ chatId: found.id, personId: person.id }],
      skipDuplicates: true,
    });
    return found.id;
  }
  try {
    const created = await prisma.chat.create({
      data: {
        kind: "DIRECT",
        directKey,
        members: { create: [{ userId }] },
        remoteMembers: { create: [{ personId: person.id }] },
      },
      select: { id: true },
    });
    return created.id;
  } catch {
    // Started from both sides at the same moment.
    return (await prisma.chat.findUniqueOrThrow({ where: { directKey }, select: { id: true } })).id;
  }
}

/** A message from a partner member of a room hosted here, sent on to its other partners. */
export async function relayToRoom(chatId: string, messageId: string, fromPeerId: string, tx?: Db): Promise<void> {
  const db = tx ?? prisma;
  const runtime = await live();
  const chat = await chatWithRemote(chatId, db);
  if (!runtime || !chat) return;
  const message = await db.chatMessage.findUnique({ where: { id: messageId }, include: { attachments: true } });
  if (!message) return;
  const room = roomUrl(runtime, chat.id);
  const note = await noteOf(runtime, message, room, [room], db);
  for (const peer of peersIn(chat)) {
    if (peer.id !== fromPeerId) await send(runtime, peer, room, { type: "Announce", to: [room], object: note }, tx);
  }
}

/** A room a partner hosts, as it says it is now: the copy here follows, with only those of this instance's people it
 *  names in it; with none of them, it goes. Returns the copy's id and who here was taken out of it. */
export async function roomFrom(
  actorId: URL,
  group: IncomingGroup,
): Promise<{ chatId: string; removed: string[]; peer: Peer } | null> {
  // Paused too: checked again under its row's lock below.
  const peer = await senderPeer(actorId, true);
  const runtime = await getRuntime();
  // Only a room's address on its own host: anything else would be kept as a listing.
  if (!peer || !isRoomOf(peer, group.id)) return null;
  // Every Thingport dates its room updates (since chats with partners came in): one without a date can't be ordered
  // against what's kept here, so it isn't taken, and can't undo a newer listing or someone's asking to join.
  if (!group.updated) return null;
  const locals = new Set(group.members.flatMap((member) => localUserId(runtime, member.id) ?? []));
  const users = await prisma.user.findMany({ where: { id: { in: [...locals] } }, select: { id: true } });
  const memberIds = users.map((user) => user.id);
  // Its host's time, which orders its updates and room lists; one far past this instance's clock is capped, as it would
  // otherwise hold off what comes after (should that clock be put back) until that time came here.
  const updated = new Date(Math.min(group.updated.getTime(), Date.now() + MAX_CLOCK_AHEAD_MS));
  // All of it or none, so a retry after a failure still applies it, while it's an ACTIVE partner: a block waits for it,
  // then drops its rooms' copies; one blocked already gets nothing written.
  return prisma.$transaction(
    async (tx) => {
      // Paused, after the inbox let it through: sent again once it's resumed, so no one it takes out stays in the copy.
      if (!(await stillActive(tx, peer))) return null;
      // Its count only from a roster sent whole: its host cuts one at the cap, or past what fits once every name is cut
      // to nothing, so one like that leaves the count its room list said.
      const whole =
        group.members.length < MAX_GROUP_MEMBERS && (!group.members.length || group.members.some((m) => m.name));
      await listingFrom(tx, peer, { ...group, updated }, whole ? group.members.length : null);
      // Deleted there (marked gone, by a Delete that came first): no late update brings its copy back. Under the
      // listing's row lock, as a deletion takes it, so one at the same moment comes first or after.
      const [mark] = await tx.$queryRaw<{ goneAt: Date | null }[]>`
        SELECT "goneAt" FROM "RemoteRoom" WHERE "apId" = ${group.id} FOR UPDATE`;
      if (mark?.goneAt) return null;
      // Its copy under its row's lock, as joining it here takes it: someone who asked meanwhile is seen, and keeps it.
      const [held] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Chat" WHERE "remoteApId" = ${group.id} FOR UPDATE`;
      const existing = held ? await tx.chat.findUnique({ where: { id: held.id }, include: { members: true } }) : null;
      if (existing && existing.hostPeerId !== peer.id) return null;
      // Only what's newer than what's applied: an older update, tried again late, would put back who was taken out.
      const newer = existing
        ? { id: existing.id, OR: [{ hostUpdatedAt: null }, { hostUpdatedAt: { lt: updated } }] }
        : null;
      // Who asked to join it and hasn't been answered yet: an update sent before their host had their asking leaves
      // them in, while it's public. One no longer public takes them out: what's said in it isn't theirs to read, and
      // they'll be refused.
      // A private one older than a public listing kept here (made private, then public again) came late: it leaves them.
      const listing = group.public
        ? null
        : await tx.remoteRoom.findUnique({ where: { apId: group.id }, select: { listed: true, hostUpdatedAt: true } });
      const stillPublic = group.public || Boolean(listing?.listed && listing.hostUpdatedAt > updated);
      const asking = stillPublic
        ? (existing?.members.filter((member) => member.joinAskedAt).map((member) => member.userId) ?? [])
        : [];
      if (!memberIds.length && !asking.length) {
        if (!existing || !newer) return null;
        const gone = existing.members.map((member) => member.userId);
        const { count } = await tx.chat.deleteMany({ where: newer });
        // Older than what's applied: nothing goes, what told them about it neither.
        if (!count) return null;
        // What told them about it goes with it, in this transaction: a retry finds nothing newer to apply.
        await tx.notification.deleteMany({
          where: { userId: { in: gone }, type: "chat", group: { path: ["chatId"], equals: existing.id } },
        });
        return { chatId: existing.id, removed: gone, peer };
      }
      const data = {
        name: (group.name ?? "Room").slice(0, 80),
        description: group.summary?.slice(0, 300) ?? null,
        hostMembers: group.members.slice(0, MAX_GROUP_MEMBERS).map(cardOf) as unknown as Prisma.InputJsonValue,
        hostUpdatedAt: updated,
      };
      let chatId: string;
      if (existing && newer) {
        const { count } = await tx.chat.updateMany({ where: newer, data });
        if (!count) return null;
        chatId = existing.id;
      } else {
        try {
          chatId = (
            await tx.chat.create({
              data: { kind: "ROOM", isPublic: false, remoteApId: group.id, hostPeerId: peer.id, ...data },
              select: { id: true },
            })
          ).id;
        } catch {
          // Made by another update, or someone here joining, at the same moment: this one goes again, against it.
          throw new RetryLater("That room was being made");
        }
      }
      const before = existing?.members.map((member) => member.userId) ?? [];
      const removed = before.filter((id) => !memberIds.includes(id) && !asking.includes(id));
      await tx.chatMember.deleteMany({ where: { chatId, userId: { in: removed } } });
      // What told them about it goes with them, in this transaction (chatGoneFor clears it again after, in turn with a
      // notification being written): a retry finds nothing newer to apply, so it would be left.
      await tx.notification.deleteMany({
        where: { userId: { in: removed }, type: "chat", group: { path: ["chatId"], equals: chatId } },
      });
      await tx.chatMember.createMany({
        data: memberIds.map((userId) => ({ chatId, userId })),
        skipDuplicates: true,
      });
      // Named in it: their asking is answered.
      await tx.chatMember.updateMany({
        where: { chatId, userId: { in: memberIds }, joinAskedAt: { not: null } },
        data: { joinAskedAt: null },
      });
      return { chatId, removed, peer };
    },
    { timeout: 30_000 },
  );
}

/** Writes `peer`'s listings in a transaction, while it's still an ACTIVE partner: a block waits for it, then forgets
 *  them (remoteIndex.ts); one blocked or disconnected already gets nothing written. */
async function keepListings(peer: Peer, write: (tx: Db) => Promise<void>): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      const still = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "Peer" WHERE id = ${peer.id} AND status = 'ACTIVE' FOR SHARE`;
      if (still.length) await write(tx);
    },
    { timeout: 30_000 },
  );
}

/** A room a partner hosts, as it lists it now: public, for this instance's people to join, or no longer. Only what's
 *  newer than what's kept. One no longer public is kept unlisted, with when: a listing read before can't bring it back.
 *  `memberCount` null leaves the count kept (or its roster's length, for one new here). */
async function listingFrom(tx: Db, peer: Peer, group: IncomingGroup, memberCount: number | null): Promise<void> {
  const updated = group.updated ?? new Date();
  const older = { apId: group.id, peerId: peer.id, goneAt: null, hostUpdatedAt: { lt: updated } };
  if (!group.public) {
    // Unlisted with when, also one not listed here yet: a listing read before, come later, can't list it.
    const unlisting = { where: older, data: { listed: false, hostUpdatedAt: updated } };
    if ((await tx.remoteRoom.updateMany(unlisting)).count) return;
    const created = await tx.remoteRoom.createMany({
      data: [
        {
          peerId: peer.id,
          apId: group.id,
          name: (group.name ?? "Room").slice(0, 80),
          listed: false,
          hostUpdatedAt: updated,
        },
      ],
      skipDuplicates: true,
    });
    // Listed by a read from before at the same moment: unlisted over it, as it's older.
    if (!created.count) await tx.remoteRoom.updateMany(unlisting);
    return;
  }
  const data = {
    listed: true,
    name: (group.name ?? "Room").slice(0, 80),
    description: group.summary?.slice(0, 300) || null,
    ...(memberCount === null ? {} : { memberCount }),
    hostUpdatedAt: updated,
  };
  if ((await tx.remoteRoom.updateMany({ where: older, data })).count) return;
  const { count } = await tx.remoteRoom.createMany({
    data: [{ peerId: peer.id, apId: group.id, ...data, memberCount: memberCount ?? group.members.length }],
    skipDuplicates: true,
  });
  // Made by another listing at the same moment: this one goes over it if it's newer.
  if (!count) await tx.remoteRoom.updateMany({ where: older, data });
}

const listedRoomSchema = z.object({
  id: z.string().max(500),
  type: z.literal("Group"),
  name: z.string().nullish(),
  summary: z.string().nullish(),
  // Within the column's range: one past it is an entry that couldn't be read, not a read that fails.
  "thingport:memberCount": z.number().int().min(0).max(2_147_483_647).nullish(),
});
const listedRoomsSchema = z.object({
  updated: z.string().nullish(),
  totalItems: z.number().int().min(0).nullish(),
  orderedItems: z.array(z.unknown()).max(1000),
});

/** The public rooms `peer` lists, read with what it shares (remoteIndex.ts): what it no longer lists is unlisted,
 *  unless an update newer than this read came meanwhile, or it lists more than it sent. */
export async function readListedRooms(peer: Peer, read: (url: string) => Promise<unknown>): Promise<void> {
  // Before it's asked for: someone here joining after can't be taken out by what it says (its host answers them).
  const askedAt = new Date();
  const body = listedRoomsSchema.parse(await read(`${peer.origin}${AP_PREFIX}/rooms`));
  const asOf = new Date(body.updated || NaN);
  // Dated past this instance's clock by more than clocks drift apart: not taken, as its date would outlast what it says.
  // Within that, its host's time, as it orders the host's room updates too.
  // Undated: nothing to order it against what's kept, so none of it is taken.
  if (Number.isNaN(asOf.getTime())) throw new Error("Its room list has no date that can be read");
  if (asOf.getTime() > Date.now() + MAX_CLOCK_AHEAD_MS) {
    throw new Error(`Its room list is dated ${asOf.toISOString()}, past this instance's clock: not taken`);
  }
  const listed = body.orderedItems
    .flatMap((item) => {
      const room = listedRoomSchema.safeParse(item);
      return room.success && isRoomOf(peer, room.data.id) ? [room.data] : [];
    })
    .slice(0, MAX_LISTED_ROOMS);
  // Every address it sent, its entry read or not: none of those is taken as no longer listed. Only all of them says
  // what it no longer lists: every entry with an address, as many distinct ones as it counts.
  const sent = body.orderedItems.map((item) => (item as { id?: unknown } | null)?.id);
  const ids = new Set(sent.filter((id): id is string => typeof id === "string"));
  const complete =
    ids.size === sent.length && (body.totalItems ?? 0) <= ids.size && body.orderedItems.length <= MAX_LISTED_ROOMS;
  const waitingOut: { chatId: string; userIds: string[] }[] = [];
  await keepListings(peer, async (tx) => {
    if (complete) {
      const omitted = { peerId: peer.id, listed: true, apId: { notIn: [...ids] }, hostUpdatedAt: { lt: asOf } };
      const found = (await tx.remoteRoom.findMany({ where: omitted, select: { apId: true } })).map((room) => room.apId);
      await tx.remoteRoom.updateMany({
        where: { ...omitted, apId: { in: found } },
        data: { listed: false, hostUpdatedAt: asOf },
      });
      // Every copy here of a room it leaves out, unlisted now or before (a join it left waiting then is settled by a later
      // read), with someone still waiting there: they go. Only those who asked long enough before this list was asked
      // for that their host's answer would have come: one that accepted them, its answer delayed a moment, keeps them.
      const answeredBy = new Date(askedAt.getTime() - JOIN_ANSWER_MS);
      const leftOut = await tx.chat.findMany({
        where: {
          hostPeerId: peer.id,
          remoteApId: { notIn: [...ids] },
          members: { some: { joinAskedAt: { not: null, lt: answeredBy } } },
        },
        select: { remoteApId: true },
      });
      waitingOut.push(
        ...(await waitingOutOf(
          tx,
          peer,
          leftOut.flatMap((copy) => copy.remoteApId ?? []),
          answeredBy,
        )),
      );
    }
    // Unlisted, or gone, long enough that no read from before can still come: each by the clock it was marked by.
    await tx.remoteRoom.deleteMany({
      where: {
        peerId: peer.id,
        OR: [
          { listed: false, goneAt: null, hostUpdatedAt: { lt: new Date(asOf.getTime() - UNLISTED_KEPT_MS) } },
          { goneAt: { lt: new Date(Date.now() - UNLISTED_KEPT_MS) } },
        ],
      },
    });
    for (const room of listed) {
      const group = { id: room.id, name: room.name ?? null, summary: room.summary ?? null, updated: asOf, members: [] };
      await listingFrom(tx, peer, { ...group, public: true }, room["thingport:memberCount"] ?? 0);
    }
  });
  if (waitingOut.length) {
    // In turn with a notification being written, as a refusal's are (chatGoneFor).
    const { chatGoneFor } = await import("../services/chatService");
    for (const out of waitingOut) await chatGoneFor(out.chatId, out.userIds);
  }
}

/** Rooms a partner's whole list leaves out, though the update saying so may never have come (given up on after a
 *  failure): whoever here is still waiting on that host goes from each copy, as that update would have taken them out,
 *  so they read nothing said after it stopped being public; a copy with nobody left goes too. Under each listing's row
 *  lock, then its copy's, as a room's update takes them: one a newer update listed meanwhile keeps them. */
async function waitingOutOf(
  tx: Db,
  peer: Peer,
  apIds: string[],
  answeredBy: Date,
): Promise<{ chatId: string; userIds: string[] }[]> {
  const out: { chatId: string; userIds: string[] }[] = [];
  for (const apId of apIds) {
    const [listing] = await tx.$queryRaw<{ listed: boolean }[]>`
      SELECT listed FROM "RemoteRoom" WHERE "apId" = ${apId} FOR UPDATE`;
    if (listing?.listed) continue;
    const [copy] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Chat" WHERE "remoteApId" = ${apId} AND "hostPeerId" = ${peer.id} FOR UPDATE`;
    if (!copy) continue;
    const waiting = await tx.chatMember.findMany({
      // Only those whose host's answer is overdue: asked before `answeredBy`, long enough before the list was read.
      where: { chatId: copy.id, joinAskedAt: { not: null, lt: answeredBy } },
      select: { userId: true },
    });
    if (!waiting.length) continue;
    const userIds = waiting.map((member) => member.userId);
    await tx.chatMember.deleteMany({ where: { chatId: copy.id, userId: { in: userIds } } });
    await tx.notification.deleteMany({
      where: { userId: { in: userIds }, type: "chat", group: { path: ["chatId"], equals: copy.id } },
    });
    await tx.chat.deleteMany({ where: { id: copy.id, members: { none: {} } } });
    out.push({ chatId: copy.id, userIds });
  }
  return out;
}

/** A room a partner deleted, kept a day marked gone, also one not listed here yet: no listing brings it back, whatever its
 *  host's clock said. Nothing for an address that isn't one of its rooms. */
async function markGone(tx: Db, peer: Peer, objectId: string): Promise<void> {
  const where = { apId: objectId, peerId: peer.id };
  const gone = { listed: false, goneAt: new Date() };
  if ((await tx.remoteRoom.updateMany({ where, data: gone })).count || !isRoomOf(peer, objectId)) return;
  const { count } = await tx.remoteRoom.createMany({
    data: [{ ...where, name: "", hostUpdatedAt: gone.goneAt, ...gone }],
    skipDuplicates: true,
  });
  if (!count) await tx.remoteRoom.updateMany({ where, data: gone });
}

/** What a partner deleted: the copy of a room it hosts, or a message, if it was its to delete -- its own person's, or
 *  any in a room it hosts. Returns the message's chat (and whether the room's hosted here, for passing it on). */
export async function deletionFrom(
  actorId: URL,
  objectId: string,
): Promise<
  | { kind: "room"; chatId: string; members: string[] }
  | { kind: "message"; chatId: string; messageId: string; peer: Peer; hostedHere: boolean }
  | null
> {
  const peer = await sendingPeer(actorId);
  if (!peer) return null;
  // A room's gone mark and its copy's removal together, under a share lock on the partner's row while it's ACTIVE, as a
  // room's update takes it: paused meanwhile, it's asked to send it again once it's resumed, with neither written.
  const room = await prisma.$transaction(
    async (tx) => {
      const [host] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM "Peer" WHERE id = ${peer.id} FOR SHARE`;
      if (host?.status === "PAUSED") throw new RetryLater("That partner is paused here");
      if (host?.status !== "ACTIVE") return "ignored" as const;
      await markGone(tx, peer, objectId);
      const [held] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Chat" WHERE "remoteApId" = ${objectId} FOR UPDATE`;
      const copy = held ? await tx.chat.findUnique({ where: { id: held.id }, include: { members: true } }) : null;
      if (!copy) return null;
      if (copy.hostPeerId !== peer.id) return "ignored" as const;
      await tx.chat.delete({ where: { id: copy.id } });
      return { kind: "room" as const, chatId: copy.id, members: copy.members.map((member) => member.userId) };
    },
    { timeout: 30_000 },
  );
  if (room === "ignored") return null;
  if (room) return room;
  const message = await prisma.chatMessage.findUnique({ where: { apId: objectId }, include: { chat: true } });
  if (!message) {
    // Its message may still be on the way (one tried again after a failure comes later): it's dropped when it comes.
    if (/^https?:\/\//i.test(objectId) && objectId.length <= 500) {
      const value = { origin: peer.origin } as Prisma.InputJsonValue;
      const expiresAt = new Date(Date.now() + TOMBSTONE_MS);
      await prisma.federationKv.upsert({
        where: { key: tombstoneKey(objectId) },
        create: { key: tombstoneKey(objectId), value, expiresAt },
        update: { value, expiresAt },
      });
    }
    return null;
  }
  const card = message.remoteSenderCard as PersonCard | null;
  const theirs = card?.origin === peer.origin;
  if (!theirs && message.chat.hostPeerId !== peer.id) return null;
  return {
    kind: "message",
    chatId: message.chatId,
    messageId: message.id,
    peer,
    hostedHere: !message.chat.hostPeerId && message.chat.kind === "ROOM",
  };
}

/** Someone on a partner leaving a room hosted here. Returns the room, for telling its partners. */
export async function leavingFrom(actorId: URL, personId: string, targetId: string): Promise<string | null> {
  const peer = await sendingPeer(actorId);
  const runtime = await getRuntime();
  const roomId = peer ? localRoomId(runtime, targetId) : null;
  if (!peer || !roomId) return null;
  // Out, and the room's update queued for its partners, in one transaction under its lock (as joining and leaving here
  // take it): a retry after a failure does both, and one after they're done finds nothing to do.
  const left = await prisma.$transaction(
    async (tx) => {
      if (!(await stillActive(tx, peer))) return null;
      const held = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
      if (!held.length) return null;
      const { count } = await tx.chatRemoteMember.deleteMany({
        where: { chatId: roomId, person: { apId: personId, peerId: peer.id } },
      });
      if (!count) return null;
      // Its partner told too, though nobody of its is left: a private room's update then only withdraws it there, after any
      // roster still on its way that would make the copy again.
      await roomChanged(roomId, [peer.id], tx);
      return roomId;
    },
    { timeout: 30_000 },
  );
  if (left) kickDelivery();
  return left;
}

/** Someone on a partner asking to join a room hosted here: the partner, if it's theirs to ask for, and the room, null
 *  when it isn't hosted here (any more). chatService adds them, or refuses. */
export async function joiningFrom(
  actorId: URL,
  person: IncomingPerson,
  targetId: string,
): Promise<{ peer: Peer; chatId: string | null } | null> {
  // Paused meanwhile, as the inbox let it through: joinAskedThere has it ask again once it's resumed.
  const peer = await senderPeer(actorId, true);
  const runtime = await getRuntime();
  if (!peer || originOf(person.id) !== peer.origin || originOf(targetId) !== runtime.origin) return null;
  // Not a room's address at all: nothing to answer (a Delete would name something else of this instance's).
  const roomId = localRoomId(runtime, targetId);
  if (!roomId) return null;
  const room = await prisma.chat.findFirst({
    where: { id: roomId, kind: "ROOM", hostPeerId: null },
    select: { id: true },
  });
  return { peer, chatId: room?.id ?? null };
}

/** A partner refusing someone here who asked to join a room it hosts: they're taken out of the copy, if still waiting;
 *  with nobody here left in it, the copy goes. */
export async function joinRefusedFrom(
  actorId: URL,
  personId: string,
  targetId: string,
): Promise<{ chatId: string; userId: string } | null> {
  const peer = await sendingPeer(actorId);
  const runtime = await getRuntime();
  const userId = localUserId(runtime, personId);
  if (!peer || !userId) return null;
  const copy = await prisma.chat.findUnique({ where: { remoteApId: targetId } });
  if (!copy || copy.hostPeerId !== peer.id) return null;
  return prisma.$transaction(async (tx) => {
    if (!(await stillActive(tx, peer))) return null;
    // Under the copy's lock, as a join here holds it: someone who came in meanwhile is seen, and keeps it.
    const held = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "Chat" WHERE id = ${copy.id} FOR UPDATE`;
    if (!held.length) return null;
    const { count } = await tx.chatMember.deleteMany({
      where: { chatId: copy.id, userId, joinAskedAt: { not: null } },
    });
    if (!count) return null;
    // What told them about it goes with them, kept or not: a retried refusal finds them gone and does nothing more.
    // (chatGoneFor clears it again after, in turn with a notification being written.)
    await tx.notification.deleteMany({ where: { userId, type: "chat", group: { path: ["chatId"], equals: copy.id } } });
    await tx.chat.deleteMany({ where: { id: copy.id, members: { none: {} } } });
    return { chatId: copy.id, userId };
  });
}
