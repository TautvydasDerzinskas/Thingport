import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Prisma } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { invalidateAllowlist } from "../src/federation/allowlist";
import {
  deletionFrom,
  joiningFrom,
  joinRefusedFrom,
  leavingFrom,
  localPerson,
  MAX_GROUP_MEMBERS,
  membersWithin,
  placeNote,
  readListedRooms,
  RetryLater,
  roomChanged,
  roomFrom,
  type IncomingNote,
} from "../src/federation/chats";
import { publicRooms } from "../src/federation/publish";
import { resetRuntime } from "../src/federation/runtime";
import { clearFederationSettingsCache, updateFederationSettings } from "../src/federation/settings";
import { joinAskedThere, messageArrived, messageDeletedThere } from "../src/services/chatService";
import { getSocialSettings, setSocialSettings } from "../src/services/settingsService";
import { readablePrintWhere } from "../src/services/socialService";
import { blockedBy, sessionOf } from "./helpers/locks";

const app = createApp();
const ORIGIN = "http://192.0.2.70:8000";
const PARTNER = "http://203.0.113.90";
const OTHER = "http://203.0.113.91";
const KEYS = ["federation", "public_url"];

type Account = { token: string; id: string };
async function register(name: string): Promise<Account> {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: name, email: `fc-${name.toLowerCase()}-${Date.now()}@example.com`, password: "password123" });
  if (res.status !== 200) throw new Error(`Couldn't register ${name}: ${res.status}`);
  return { token: res.body.token, id: res.body.user.id };
}
const auth = (account: Account) => ({ Authorization: `Bearer ${account.token}` });
const actorOf = (origin: string) => new URL(`${origin}/api/ap/actors/instance`);
const person = (origin: string, name: string) => ({
  id: `${origin}/api/ap/actors/${name.toLowerCase()}`,
  name,
  preferredUsername: name.toLowerCase(),
  icon: null,
});
let counter = 0;
const note = (fields: Partial<IncomingNote> & Pick<IncomingNote, "to">): IncomingNote => ({
  id: `${PARTNER}/api/ap/messages/n${++counter}-${Date.now()}`,
  attributedTo: person(PARTNER, "Ruta"),
  context: null,
  text: "Hi there",
  attachments: [],
  ...fields,
});
const deliveries = async (origin: string) =>
  (await prisma.federationDelivery.findMany({ where: { origin }, orderBy: { createdAt: "asc" } })).map(
    (row) => row.activity as Record<string, unknown> & { object: Record<string, unknown> },
  );
/** Sending is started and not waited for, as in the app. */
const until = async <T>(fn: () => Promise<T | null | false | undefined>): Promise<T> => {
  for (let n = 0; n < 50; n++) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out");
};

let savedSocial: Awaited<ReturnType<typeof getSocialSettings>>;
let savedSettings: { key: string; value: Prisma.JsonValue }[];
let admin: Account;
let local: Account;
let partnerId: string;
let otherId: string;
let rutaId: string;
let tomasId: string;
const localActor = () => `${ORIGIN}/api/ap/actors/${local.id}`;

beforeAll(async () => {
  savedSocial = await getSocialSettings();
  savedSettings = await prisma.setting.findMany({ where: { key: { in: KEYS } } });
  admin = await register("ChatAdmin");
  local = await register("Linas");
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
  await setSocialSettings({ enabled: true, chats: true });
  await prisma.setting.upsert({
    where: { key: "public_url" },
    create: { key: "public_url", value: ORIGIN },
    update: { value: ORIGIN },
  });
  await updateFederationSettings({ enabled: true });
  resetRuntime();
  await prisma.peer.deleteMany({ where: { origin: { in: [PARTNER, OTHER] } } });
  const peer = (origin: string, name: string) =>
    prisma.peer.create({
      data: {
        origin,
        name,
        status: "ACTIVE",
        actorUrl: actorOf(origin).href,
        inboxUrl: `${origin}/api/ap/inbox`,
        connectedAt: new Date(),
      },
    });
  partnerId = (await peer(PARTNER, "Makerspace")).id;
  otherId = (await peer(OTHER, "Print club")).id;
  invalidateAllowlist();
  // Listed: they share something, so Explore and the people picker know them.
  const listed = (peerId: string, origin: string, name: string) =>
    prisma.remotePerson.create({
      data: { peerId, apId: person(origin, name).id, username: name.toLowerCase(), displayName: name, listed: true },
    });
  rutaId = (await listed(partnerId, PARTNER, "Ruta")).id;
  tomasId = (await listed(otherId, OTHER, "Tomas")).id;
});

afterAll(async () => {
  await prisma.chat.deleteMany({ where: { members: { some: { userId: { in: [admin.id, local.id] } } } } });
  await prisma.federationDelivery.deleteMany({ where: { origin: { in: [PARTNER, OTHER] } } });
  await prisma.peer.deleteMany({ where: { origin: { in: [PARTNER, OTHER] } } });
  await setSocialSettings(savedSocial);
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  for (const row of savedSettings) {
    await prisma.setting.create({ data: { key: row.key, value: row.value as Prisma.InputJsonValue } });
  }
  clearFederationSettingsCache();
  invalidateAllowlist();
  resetRuntime();
});

describe("direct messages with partners' people", () => {
  it("keeps a message from someone elsewhere once, and tells the person it's for", async () => {
    const newbie = person(PARTNER, "Newbie");
    const message = note({
      attributedTo: newbie,
      to: [localActor()],
      attachments: [{ href: `${PARTNER}/api/ap/models/x1`, name: "Bin" }],
    });
    const placed = await placeNote(actorOf(PARTNER), message, false);
    expect(placed).toMatchObject({ hostedHere: false });
    await messageArrived({ ...placed!, peerId: placed!.peer.id });
    // A retried delivery isn't kept twice.
    await messageArrived({ ...placed!, peerId: placed!.peer.id });
    expect(await prisma.chatMessage.count({ where: { apId: message.id } })).toBe(1);

    const chats = await request(app).get("/api/chats").set(auth(local));
    const chat = chats.body.chats.find((item: { id: string }) => item.id === placed!.chatId);
    expect(chat.other).toMatchObject({
      display_name: "Newbie",
      remote: { handle: "newbie@203.0.113.90", instance: { name: "Makerspace", origin: PARTNER }, profile_id: null },
    });
    const messages = await request(app).get(`/api/chats/${placed!.chatId}/messages`).set(auth(local));
    expect(messages.body.messages).toEqual([
      expect.objectContaining({
        body: "Hi there",
        sender: expect.objectContaining({
          display_name: "Newbie",
          remote: expect.objectContaining({ handle: "newbie@203.0.113.90" }),
        }),
        // Not in the index yet: named, not opened.
        attachments: [expect.objectContaining({ name: "Bin", model: null })],
      }),
    ]);
    await until(async () =>
      prisma.notification.findFirst({
        where: { userId: local.id, type: "chat", internalPath: `/chats/${placed!.chatId}` },
      }),
    );
    // Known from a chat only: not on Explore.
    const explore = await request(app).get("/api/explore").set(auth(local));
    expect(explore.body.elsewhere.people.map((item: { display_name: string }) => item.display_name)).not.toContain(
      "Newbie",
    );
  });

  it("has a partner try again what can't be taken yet, rather than lose it", async () => {
    // Chats off here for now: kept there and sent again.
    await setSocialSettings({ enabled: true, chats: false });
    try {
      await expect(placeNote(actorOf(PARTNER), note({ to: [localActor()] }), false)).rejects.toBeInstanceOf(RetryLater);
    } finally {
      await setSocialSettings({ enabled: true, chats: true });
    }
    // A message of a room of theirs before the room itself.
    const room = `${PARTNER}/api/ap/rooms/not-yet-${Date.now()}`;
    await expect(placeNote(actorOf(PARTNER), note({ to: [room], context: room }), true)).rejects.toBeInstanceOf(
      RetryLater,
    );
  });

  it("believes a partner only of its own people", async () => {
    const to = [localActor()];
    // Someone on another partner, sent by this one.
    expect(await placeNote(actorOf(PARTNER), note({ to, attributedTo: person(OTHER, "Tomas") }), false)).toBeNull();
    // Passed on by someone, for direct messages.
    expect(await placeNote(actorOf(PARTNER), note({ to }), true)).toBeNull();
    // To nobody here, or to two people at once.
    expect(await placeNote(actorOf(PARTNER), note({ to: [`${ORIGIN}/api/ap/actors/instance`] }), false)).toBeNull();
    expect(
      await placeNote(actorOf(PARTNER), note({ to: [localActor(), `${ORIGIN}/api/ap/actors/${admin.id}`] }), false),
    ).toBeNull();
    // Not a partner now: nothing taken.
    await prisma.peer.update({ where: { id: partnerId }, data: { status: "BLOCKED" } });
    try {
      expect(await placeNote(actorOf(PARTNER), note({ to }), false)).toBeNull();
    } finally {
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
    }
    // Paused, after the inbox let it through: sent again once it's resumed.
    await prisma.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } });
    try {
      await expect(placeNote(actorOf(PARTNER), note({ to }), false)).rejects.toBeInstanceOf(RetryLater);
    } finally {
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
    }
  });

  it("writes back to their instance, with only models shared on Explore", async () => {
    const opened = await request(app).post("/api/chats/direct").set(auth(local)).send({ remote_person_id: rutaId });
    expect(opened.status).toBe(200);
    expect(opened.body.other.remote.profile_id).toBe(rutaId);
    const sent = await request(app)
      .post(`/api/chats/${opened.body.id}/messages`)
      .set(auth(local))
      .send({ body: "Hello Rūta" });
    expect(sent.status).toBe(200);
    const create = await until(async () =>
      (await deliveries(PARTNER)).find((item) => item.type === "Create" && item.object.content === "<p>Hello Rūta</p>"),
    );
    expect(create).toMatchObject({
      actor: `${ORIGIN}/api/ap/actors/instance`,
      to: [person(PARTNER, "Ruta").id],
      object: { type: "Note", attributedTo: expect.objectContaining({ id: localActor(), name: "Linas" }) },
    });
    // A model that isn't shared couldn't be opened there.
    const upload = await request(app)
      .post("/api/upload")
      .set(auth(local))
      .attach("files", tmpFile("private.stl", "solid p endsolid"));
    const unshared = await request(app)
      .post(`/api/chats/${opened.body.id}/messages`)
      .set(auth(local))
      .send({ body: "", print_ids: [upload.body.prints[0].id] });
    expect(unshared.status).toBe(400);
    expect(unshared.body.code).toBe("not_shared_model");
    // Their instance paused: nothing's written that would be read here only.
    await prisma.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } });
    try {
      const paused = await request(app)
        .post(`/api/chats/${opened.body.id}/messages`)
        .set(auth(local))
        .send({ body: "?" });
      expect(paused.status).toBe(409);
      expect(paused.body.code).toBe("partner_unavailable");
    } finally {
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
    }
    // Connected instances off: nothing new is written for them meanwhile.
    await updateFederationSettings({ enabled: false });
    try {
      const off = await request(app).post(`/api/chats/${opened.body.id}/messages`).set(auth(local)).send({ body: "?" });
      expect(off.status).toBe(409);
      expect(off.body.code).toBe("federation_off");
      // Without a Public URL nothing can be addressed to them: refused, the message left as it was for later.
      await prisma.setting.update({ where: { key: "public_url" }, data: { value: "" } });
      try {
        const unaddressed = await request(app)
          .delete(`/api/chats/${opened.body.id}/messages/${sent.body.id}`)
          .set(auth(local));
        expect(unaddressed.status).toBe(409);
        expect(unaddressed.body.code).toBe("no_public_url");
        const kept = await prisma.chatMessage.findUniqueOrThrow({ where: { id: sent.body.id } });
        expect(kept).toMatchObject({ deletedAt: null, body: "Hello Rūta" });
      } finally {
        await prisma.setting.update({ where: { key: "public_url" }, data: { value: ORIGIN } });
      }
      // One's own message can still be deleted: queued for them, and sent once they're on again.
      const deleted = await request(app)
        .delete(`/api/chats/${opened.body.id}/messages/${sent.body.id}`)
        .set(auth(local));
      expect(deleted.status).toBe(200);
      expect(
        (await deliveries(PARTNER)).some(
          (item) => item.type === "Delete" && (item.object as unknown) === create.object.id,
        ),
      ).toBe(true);
    } finally {
      await updateFederationSettings({ enabled: true });
    }
  });

  it("lists partners' people to write to, after this instance's", async () => {
    const res = await request(app).get("/api/chats/people?q=tom").set(auth(local));
    expect(res.body.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: tomasId, remote: expect.objectContaining({ handle: "tomas@203.0.113.91" }) }),
      ]),
    );
  });
});

describe("rooms with partners' people", () => {
  it("hosts a room with them: their instances told who's in it, and passed what the others say", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Print farm", is_public: false, member_ids: [local.id], remote_member_ids: [rutaId, tomasId] });
    expect(created.status).toBe(200);
    const roomId = created.body.id;
    expect(created.body).toMatchObject({ member_count: 4, instances: 3, hosted_by: null });
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const told = await until(async () =>
      (await deliveries(OTHER)).find((item) => item.type === "Update" && item.object.id === room),
    );
    expect((told.object.attachment as { id: string }[]).map((member) => member.id)).toEqual(
      expect.arrayContaining([localActor(), person(PARTNER, "Ruta").id, person(OTHER, "Tomas").id]),
    );
    const detail = await request(app).get(`/api/chats/${roomId}`).set(auth(local));
    expect(detail.body.members.filter((member: { remote: unknown }) => member.remote)).toHaveLength(2);

    // Rūta writes from her instance: kept, and passed on to the other partner, not back to hers.
    const said = note({ to: [room], context: room, text: "Baseplates tonight" });
    const placed = await placeNote(actorOf(PARTNER), said, false);
    expect(placed).toMatchObject({ chatId: roomId, hostedHere: true });
    await messageArrived({ ...placed!, peerId: placed!.peer.id });
    await until(async () =>
      (await deliveries(OTHER)).find((item) => item.type === "Announce" && item.object.id === said.id),
    );
    expect((await deliveries(PARTNER)).some((item) => item.type === "Announce" && item.object.id === said.id)).toBe(
      false,
    );
    // Someone there who isn't in it.
    expect(
      await placeNote(
        actorOf(PARTNER),
        note({ to: [room], context: room, attributedTo: person(PARTNER, "Stranger") }),
        false,
      ),
    ).toBeNull();

    // A partner paused meanwhile: what's said waits for it, in order, rather than being skipped.
    await prisma.peer.update({ where: { id: otherId }, data: { status: "PAUSED" } });
    try {
      const posted = await request(app)
        .post(`/api/chats/${roomId}/messages`)
        .set(auth(admin))
        .send({ body: "While away" });
      expect(posted.status).toBe(200);
      expect(
        (await deliveries(OTHER)).some((item) => item.type === "Create" && item.object.content === "<p>While away</p>"),
      ).toBe(true);
    } finally {
      await prisma.peer.update({ where: { id: otherId }, data: { status: "ACTIVE" } });
    }

    // Rūta leaves: the others are told.
    const before = (await deliveries(OTHER)).length;
    // The update is queued with her leaving, in one transaction: nothing else to call.
    expect(await leavingFrom(actorOf(PARTNER), person(PARTNER, "Ruta").id, room)).toBe(roomId);
    const after = await deliveries(OTHER);
    expect(after.length).toBeGreaterThan(before);
    expect(((after.at(-1)!.object.attachment as { id: string }[]) ?? []).map((member) => member.id)).not.toContain(
      person(PARTNER, "Ruta").id,
    );
  });

  it("sends a partner what was said lately each time someone of its comes in, not again for someone in it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Second shift", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Made below, and gone in `finally` only if it was.
    let egleId: string | null = null;
    try {
      expect(
        (await request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send({ body: "Night run" })).status,
      ).toBe(200);
      const history = async () =>
        (await deliveries(PARTNER)).filter((item) => item.type === "Add" && item.target === room);
      const egle = await prisma.remotePerson.create({
        data: {
          peerId: partnerId,
          apId: person(PARTNER, "Egle").id,
          username: "egle",
          displayName: "Egle",
          listed: true,
        },
      });
      egleId = egle.id;
      const add = () =>
        request(app)
          .patch(`/api/chats/rooms/${roomId}`)
          .set(auth(admin))
          .send({ add_remote_member_ids: [egle.id] });
      // Someone else of Rūta's instance, with her in it already: its copy may have gone with its last, meanwhile.
      expect((await add()).status).toBe(200);
      expect((await history()).map((item) => item.object.content)).toEqual(["<p>Night run</p>"]);
      // Added again while in it: nothing again.
      expect((await add()).status).toBe(200);
      expect(await history()).toHaveLength(1);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
      if (egleId) await prisma.remotePerson.delete({ where: { id: egleId } });
    }
  });

  it("lets a room with them be left, changed and deleted while connected instances are off, for them to hear later", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Night shift", is_public: false, member_ids: [local.id], remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    await updateFederationSettings({ enabled: false });
    try {
      // Nothing new for them meanwhile: a message, or another of their people.
      const said = await request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send({ body: "?" });
      expect(said.body.code).toBe("federation_off");
      const adding = await request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ add_remote_member_ids: [tomasId] });
      expect(adding.body.code).toBe("federation_off");
      // What they can hear about later is made, and queued for them in order: exactly that, and nothing else.
      const before = (
        await prisma.federationDelivery.findMany({ where: { origin: PARTNER }, select: { id: true } })
      ).map((row) => row.id);
      expect((await request(app).post(`/api/chats/${roomId}/leave`).set(auth(local))).status).toBe(200);
      const renamed = await request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ name: "Day shift" });
      expect(renamed.status).toBe(200);
      expect((await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin))).status).toBe(200);
      const queued = (
        await prisma.federationDelivery.findMany({
          where: { origin: PARTNER, id: { notIn: before } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      ).map((row) => row.activity as Record<string, unknown> & { object: Record<string, unknown> | string });
      expect(
        queued.map((item) => [
          item.type,
          typeof item.object === "string" ? item.object : item.object.id,
          typeof item.object === "string" ? undefined : item.object.name,
        ]),
      ).toEqual([
        ["Update", room, "Night shift"],
        ["Update", room, "Day shift"],
        ["Delete", room, undefined],
      ]);
      const left = (queued[0].object as Record<string, unknown>).attachment as { id: string }[];
      expect(left.map((member) => member.id)).not.toContain(localActor());
    } finally {
      await updateFederationSettings({ enabled: true });
    }
  });

  it("keeps a copy of a partner's room, with this instance's people it names", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/r${Date.now()}`,
      name: "Makerspace crew",
      summary: "Tool wall",
      updated: new Date(Date.now() - 60_000),
      members: [
        { id: localActor(), name: "Linas", preferredUsername: null, icon: null },
        person(PARTNER, "Ruta"),
        person("http://198.51.100.40", "Faraway"),
      ],
    };
    const copy = await roomFrom(actorOf(PARTNER), group);
    expect(copy?.chatId).toBeTruthy();
    const detail = await request(app).get(`/api/chats/${copy!.chatId}`).set(auth(local));
    expect(detail.body).toMatchObject({
      name: "Makerspace crew",
      hosted_by: { name: "Makerspace", origin: PARTNER },
      can_manage: false,
      joined: true,
    });
    expect(detail.body.members.map((member: { display_name: string }) => member.display_name)).toEqual(
      expect.arrayContaining(["Ruta", "Faraway"]),
    );
    // Someone else's room: not this instance's to edit.
    expect(
      (await request(app).patch(`/api/chats/rooms/${copy!.chatId}`).set(auth(admin)).send({ name: "x" })).status,
    ).toBe(404);

    // An older update, tried again late, changes nothing.
    expect(
      await roomFrom(actorOf(PARTNER), { ...group, name: "Old name", updated: new Date(Date.now() - 120_000) }),
    ).toBeNull();
    expect((await prisma.chat.findUniqueOrThrow({ where: { id: copy!.chatId } })).name).toBe("Makerspace crew");

    // Its host passes on what anyone in it says.
    const relayed = note({
      id: `http://198.51.100.40/api/ap/messages/far-${Date.now()}`,
      to: [group.id],
      context: group.id,
      attributedTo: person("http://198.51.100.40", "Faraway"),
    });
    const placed = await placeNote(actorOf(PARTNER), relayed, true);
    expect(placed).toMatchObject({ chatId: copy!.chatId, hostedHere: false });
    // Not from another instance than its host.
    expect(await placeNote(actorOf(OTHER), { ...relayed, id: `${relayed.id}-2` }, true)).toBeNull();

    // Writing in it goes to its host.
    const sent = await request(app)
      .post(`/api/chats/${copy!.chatId}/messages`)
      .set(auth(local))
      .send({ body: "On my way" });
    expect(sent.status).toBe(200);
    await until(async () =>
      (await deliveries(PARTNER)).find((item) => item.type === "Create" && item.object.context === group.id),
    );

    // Taken out of it: the copy goes.
    expect(
      await roomFrom(actorOf(PARTNER), { ...group, updated: new Date(), members: [person(PARTNER, "Ruta")] }),
    ).toMatchObject({
      removed: [local.id],
    });
    expect(await prisma.chat.count({ where: { remoteApId: group.id } })).toBe(0);
  });

  it("deletes a message only for the partner it was its to delete", async () => {
    const message = note({ to: [localActor()] });
    const placed = await placeNote(actorOf(PARTNER), message, false);
    await messageArrived({ ...placed!, peerId: placed!.peer.id });
    expect(await deletionFrom(actorOf(OTHER), message.id)).toBeNull();
    const gone = await deletionFrom(actorOf(PARTNER), message.id);
    expect(gone).toMatchObject({ kind: "message", chatId: placed!.chatId });
    if (gone?.kind === "message") {
      await messageDeletedThere(gone.chatId, gone.messageId, { hostedHere: gone.hostedHere, peerId: gone.peer.id });
    }
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { apId: message.id } })).deletedAt).not.toBeNull();

    // Deleted before it came (it was tried again later): when it comes, it's not kept.
    const late = note({ to: [localActor()] });
    expect(await deletionFrom(actorOf(PARTNER), late.id)).toBeNull();
    expect(await placeNote(actorOf(PARTNER), late, false)).toBeNull();
    expect(await prisma.chatMessage.count({ where: { apId: late.id } })).toBe(0);
  });
});

function tmpFile(name: string, contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-fc-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

describe("public rooms on partners", () => {
  const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";
  const updatesOf = async (origin: string, room: string) =>
    (await deliveries(origin)).filter((item) => item.type === "Update" && item.object.id === room);

  it("lists a public room hosted here to every partner, without who's in it once it's private", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Benchy club", is_public: true });
    expect(created.status).toBe(200);
    const room = `${ORIGIN}/api/ap/rooms/${created.body.id}`;
    try {
      for (const origin of [PARTNER, OTHER]) {
        const [listed] = await updatesOf(origin, room);
        expect(listed.object.to).toEqual([PUBLIC]);
      }
      // Read with the directory, too, for a partner that missed it.
      const collection = (await publicRooms()) as { orderedItems: Record<string, unknown>[] };
      expect(collection.orderedItems).toContainEqual(
        expect.objectContaining({ id: room, name: "Benchy club", "thingport:memberCount": 1 }),
      );

      // Made private, and renamed in the same edit: every partner told, so they stop listing it, and neither who's in
      // it nor what it's called now.
      expect(
        (
          await request(app)
            .patch(`/api/chats/rooms/${created.body.id}`)
            .set(auth(admin))
            .send({ is_public: false, name: "Secret plans", description: "Hush" })
        ).status,
      ).toBe(200);
      for (const origin of [PARTNER, OTHER]) {
        const last = (await updatesOf(origin, room)).at(-1)!;
        expect(last.object.to).toBeUndefined();
        expect(last.object.attachment).toEqual([]);
        expect(last.object).not.toHaveProperty("name");
        expect(last.object).not.toHaveProperty("summary");
      }
      expect(
        ((await publicRooms()) as { orderedItems: { id: string }[] }).orderedItems.map((item) => item.id),
      ).not.toContain(room);
    } finally {
      await request(app).delete(`/api/chats/rooms/${created.body.id}`).set(auth(admin));
    }
  });

  it("adds a partner's person who asks to join, sending who's in it and what was said lately; refuses once private", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Print talk", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      for (const body of ["First", "Second"]) {
        expect((await request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send({ body })).status).toBe(
          200,
        );
      }
      // From someone whose account is gone since.
      await prisma.chatMessage.create({ data: { chatId: roomId, body: "Third" } });
      const before = (await deliveries(PARTNER)).length;
      const ruta = person(PARTNER, "Ruta");
      // Only for a partner's own people.
      expect(await joiningFrom(actorOf(OTHER), ruta, room)).toBeNull();
      const joining = await joiningFrom(actorOf(PARTNER), ruta, room);
      expect(joining).toMatchObject({ chatId: roomId });
      await joinAskedThere({ ...joining!, person: ruta, room });
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: rutaId } })).toBe(1);
      const sent = (await deliveries(PARTNER)).slice(before);
      const update = sent.findIndex(
        (item) =>
          item.type === "Update" &&
          item.object.id === room &&
          (item.object.attachment as { id: string }[]).some((member) => member.id === ruta.id),
      );
      expect(update).toBeGreaterThanOrEqual(0);
      // Its history after the update that put her in, oldest first.
      const history = sent.filter((item) => item.type === "Add");
      expect(history.map((item) => item.object.content)).toEqual(["<p>First</p>", "<p>Second</p>", "<p>Third</p>"]);
      expect(history[0].object.attributedTo).toMatchObject({ id: `${ORIGIN}/api/ap/actors/${admin.id}` });
      expect(history[2].object).not.toHaveProperty("attributedTo");
      expect(history.every((item) => item.target === room && item.object.context === room)).toBe(true);
      expect(sent.indexOf(history[0])).toBeGreaterThan(update);

      // Private now: Tomas is refused, and his instance told so.
      await request(app).patch(`/api/chats/rooms/${roomId}`).set(auth(admin)).send({ is_public: false });
      const tomas = person(OTHER, "Tomas");
      await joinAskedThere({ ...(await joiningFrom(actorOf(OTHER), tomas, room))!, person: tomas, room });
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: tomasId } })).toBe(0);
      const refused = (await deliveries(OTHER)).find(
        (item) => item.type === "Reject" && item.object.object === tomas.id && item.object.target === room,
      );
      expect(refused?.object.type).toBe("Add");

      // A room that isn't here: gone for the partner asking.
      const gone = `${ORIGIN}/api/ap/rooms/nope${Date.now()}`;
      await joinAskedThere({ ...(await joiningFrom(actorOf(OTHER), tomas, gone))!, person: tomas, room: gone });
      expect(
        (await deliveries(OTHER)).some((item) => item.type === "Delete" && (item.object as unknown) === gone),
      ).toBe(true);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("lists a partner's public room, joins it through its host, and keeps the joiner until it answers", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/p${Date.now()}`,
      name: "Resin corner",
      summary: "Wash and cure",
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      // Nobody here in it: listed, not copied.
      expect(await roomFrom(actorOf(PARTNER), group)).toBeNull();
      expect(await prisma.chat.count({ where: { remoteApId: group.id } })).toBe(0);
      const listing = await request(app).get("/api/chats/partner-rooms").set(auth(local));
      const listed = listing.body.rooms.find((room: { name: string }) => room.name === "Resin corner");
      expect(listed).toMatchObject({
        description: "Wash and cure",
        member_count: 1,
        instance: { name: "Makerspace", origin: PARTNER },
        chat_id: null,
      });

      // Joining: in it at once, and its host asked.
      const joined = await request(app).post(`/api/chats/partner-rooms/${listed.id}/join`).set(auth(local));
      expect(joined.status).toBe(200);
      expect(joined.body).toMatchObject({ joined: true, is_public: true, hosted_by: { origin: PARTNER } });
      const asked = (await deliveries(PARTNER)).find((item) => item.type === "Add" && item.target === group.id);
      expect(asked?.object.id).toBe(localActor());
      const chatId = joined.body.id;

      // An update its host sent before it had the asking leaves them in; the one naming them answers it.
      await roomFrom(actorOf(PARTNER), { ...group, updated: new Date(Date.now() - 30_000) });
      expect(await prisma.chatMember.count({ where: { chatId, userId: local.id } })).toBe(1);
      const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
      await roomFrom(actorOf(PARTNER), {
        ...group,
        updated: new Date(Date.now() - 20_000),
        members: [...group.members, linas],
      });
      const member = await prisma.chatMember.findUniqueOrThrow({
        where: { chatId_userId: { chatId, userId: local.id } },
      });
      expect(member.joinAskedAt).toBeNull();

      // Open already, with something said in it since.
      expect(
        (await request(app).post(`/api/chats/${chatId}/messages`).set(auth(local)).send({ body: "Hello" })).status,
      ).toBe(200);
      const shown = await request(app).get(`/api/chats/${chatId}/messages`).set(auth(local));
      // What was said before: at the time it was said, and not unread.
      const saidAt = new Date(Date.now() - 3_600_000);
      const earlier = note({ to: [group.id], context: group.id, text: "Old news", published: saidAt });
      const placed = await placeNote(actorOf(PARTNER), earlier, true);
      await messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true });
      const kept = await prisma.chatMessage.findUniqueOrThrow({ where: { apId: earlier.id } });
      expect(kept.createdAt.getTime()).toBe(saidAt.getTime());
      // The open room's next poll has it, though it's older than what it shows.
      const polled = await request(app)
        .get(`/api/chats/${chatId}/messages`)
        .query({ after: shown.body.messages.at(-1).id, since: shown.body.now })
        .set(auth(local));
      expect(polled.body.messages.map((message: { body: string }) => message.body)).toContain("Old news");
      // Its writer's account gone there: kept as from nobody, only as history from its host.
      const unsigned = note({
        to: [group.id],
        context: group.id,
        text: "Older news",
        published: saidAt,
        attributedTo: null,
      });
      expect(await placeNote(actorOf(PARTNER), unsigned, true)).toBeNull();
      const placedUnsigned = await placeNote(actorOf(PARTNER), unsigned, true, true);
      await messageArrived({ ...placedUnsigned!, peerId: placedUnsigned!.peer.id, hostedHere: false, earlier: true });
      expect(await prisma.chatMessage.findUniqueOrThrow({ where: { apId: unsigned.id } })).toMatchObject({
        body: "Older news",
        remoteSenderId: null,
        remoteSenderCard: null,
      });
      const list = await request(app).get("/api/chats").set(auth(local));
      expect(list.body.chats.find((chat: { id: string }) => chat.id === chatId)).toMatchObject({ unread: 0 });

      // Someone else here asks, and is refused: out of it, the copy stays for who's in it.
      expect((await request(app).post(`/api/chats/partner-rooms/${listed.id}/join`).set(auth(admin))).status).toBe(200);
      const adminActor = `${ORIGIN}/api/ap/actors/${admin.id}`;
      expect(await joinRefusedFrom(actorOf(PARTNER), adminActor, group.id)).toEqual({ chatId, userId: admin.id });
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(0);
      expect(await prisma.chat.count({ where: { id: chatId } })).toBe(1);
      // Only someone still waiting.
      expect(await joinRefusedFrom(actorOf(PARTNER), localActor(), group.id)).toBeNull();

      // No longer public there: no longer listed.
      await roomFrom(actorOf(PARTNER), {
        ...group,
        public: false,
        updated: new Date(),
        members: [...group.members, linas],
      });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
      const after = await request(app).get("/api/chats/partner-rooms").set(auth(local));
      expect(after.body.rooms.map((room: { name: string }) => room.name)).not.toContain("Resin corner");
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("takes someone still waiting out of a partner's room once it isn't public", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/q${Date.now()}`,
      name: "Closing room",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    try {
      const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      // Made private there before it had the asking: what's said in it now isn't theirs to read.
      await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: new Date() });
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(0);
      expect(await prisma.chatMember.count({ where: { chatId, userId: local.id } })).toBe(1);
      // An admin sees every room here, but reads only those they're in; who's still in it reads on.
      expect((await request(app).get(`/api/chats/${chatId}/messages`).set(auth(admin))).status).toBe(403);
      expect((await request(app).get(`/api/chats/${chatId}/messages`).set(auth(local))).status).toBe(200);
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  /** Holds `change` uncommitted until `done`. `held`: once it's made, or what stopped it before; `waitedOn`: once
   *  `count` sessions wait on what it holds, so the race a test set up has reached it whatever the machine's pace;
   *  `done`: let go and ended, answering what stopped it (null for nothing) without throwing, so cleanup after it runs
   *  whatever happened. */
  const holdOpen = (change: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    let made!: () => void;
    let release!: () => void;
    let holder = 0;
    const making = new Promise<void>((resolve) => (made = resolve));
    const open = new Promise<void>((resolve) => (release = resolve));
    const ended = prisma
      .$transaction(
        async (tx) => {
          holder = await sessionOf(tx);
          await change(tx);
          made();
          await open;
        },
        { timeout: 20_000 },
      )
      .then(
        () => null,
        (err: unknown) => err,
      );
    const held = Promise.race([
      making,
      ended.then((err) => Promise.reject(err ?? new Error("Ended before it was held"))),
    ]);
    // Handled from the start, as a test may await something else first: awaiting it still reports what stopped it.
    held.catch(() => {});
    return {
      held,
      waitedOn: (count = 1) => blockedBy(holder, count),
      done: () => {
        release();
        return ended;
      },
    };
  };

  it("stamps history with when it was saved, for a room already open to pick up however long that took", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/s${Date.now()}`,
      name: "Slow news",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      expect(
        (await request(app).post(`/api/chats/${chatId}/messages`).set(auth(local)).send({ body: "Hello" })).status,
      ).toBe(200);
      const shown = await request(app).get(`/api/chats/${chatId}/messages`).set(auth(local));
      const lastId = shown.body.messages.at(-1).id;
      // Its room held while the history is saved.
      const lock = holdOpen((tx) => tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR UPDATE`);
      // What the save came to, taken from the start: waited for before the room goes, whatever fails first.
      let saving: Promise<unknown> = Promise.resolve(null);
      try {
        await lock.held;
        const earlier = note({
          to: [group.id],
          context: group.id,
          text: "Slow news",
          published: new Date(Date.now() - 3_600_000),
        });
        const placed = await placeNote(actorOf(PARTNER), earlier, true, true);
        saving = messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true }).then(
          () => null,
          (err: unknown) => err,
        );
        await lock.waitedOn();
        // A poll while it's being saved: not there yet.
        const during = await request(app)
          .get(`/api/chats/${chatId}/messages`)
          .query({ after: lastId, since: shown.body.now })
          .set(auth(local));
        expect(during.body.messages.map((message: { body: string }) => message.body)).not.toContain("Slow news");
        const releasedAt = Date.now();
        expect(await lock.done()).toBeNull();
        expect(await saving).toBeNull();
        // Stamped once saved, not when it came: the poll after any that ran meanwhile has it.
        const kept = await prisma.chatMessage.findUniqueOrThrow({ where: { apId: earlier.id } });
        expect(kept.receivedAt!.getTime()).toBeGreaterThanOrEqual(releasedAt);
        const next = await request(app)
          .get(`/api/chats/${chatId}/messages`)
          .query({ after: lastId, since: during.body.now })
          .set(auth(local));
        expect(next.body.messages.map((message: { body: string }) => message.body)).toContain("Slow news");
        // Its stamp lost (the update after it failed): a poll then misses it, and the delivery tried again puts it in
        // the next one.
        await prisma.chatMessage.update({ where: { id: kept.id }, data: { receivedAt: null } });
        const unstamped = await request(app)
          .get(`/api/chats/${chatId}/messages`)
          .query({ after: lastId, since: next.body.now })
          .set(auth(local));
        expect(unstamped.body.messages.map((message: { body: string }) => message.body)).not.toContain("Slow news");
        await messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true });
        expect(await prisma.chatMessage.count({ where: { apId: earlier.id } })).toBe(1);
        const restamped = await request(app)
          .get(`/api/chats/${chatId}/messages`)
          .query({ after: lastId, since: unstamped.body.now })
          .set(auth(local));
        expect(restamped.body.messages.map((message: { body: string }) => message.body)).toContain("Slow news");
      } finally {
        await lock.done();
        await saving;
      }
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
    }
  });

  it("starts the next poll from the last of a whole page of new messages, not from history said after it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Busy room", is_public: false, member_ids: [local.id] });
    const roomId = created.body.id;
    try {
      const start = Date.now() - 3_600_000;
      const anchor = await prisma.chatMessage.create({
        data: { chatId: roomId, senderId: admin.id, body: "Anchor", createdAt: new Date(start) },
      });
      // A whole page and one more since, and history said after them all that got here meanwhile.
      await prisma.chatMessage.createMany({
        data: Array.from({ length: 201 }, (_, n) => ({
          chatId: roomId,
          senderId: admin.id,
          body: `Live ${n}`,
          createdAt: new Date(start + (n + 1) * 1000),
        })),
      });
      await prisma.chatMessage.create({
        data: { chatId: roomId, body: "Late history", createdAt: new Date(start + 300_000), receivedAt: new Date() },
      });
      const first = await request(app)
        .get(`/api/chats/${roomId}/messages`)
        .query({ after: anchor.id, since: new Date(Date.now() - 60_000).toISOString() })
        .set(auth(local));
      const bodies = first.body.messages.map((message: { body: string }) => message.body);
      // Up to the page's last: what's after it comes next time.
      expect(bodies.at(-1)).toBe("Live 199");
      expect(bodies).not.toContain("Late history");
      const next = await request(app)
        .get(`/api/chats/${roomId}/messages`)
        .query({ after: first.body.messages.at(-1).id, since: first.body.now })
        .set(auth(local));
      expect(next.body.messages.map((message: { body: string }) => message.body)).toEqual(
        expect.arrayContaining(["Live 200", "Late history"]),
      );
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("keeps a partner's room someone here is asking to join while an update would take it away", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/k${Date.now()}`,
      name: "Last one out",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    // Someone here asking, as a join here holds the copy, not saved yet when the update naming nobody here comes.
    const joining = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR SHARE`;
      await tx.chatMember.create({ data: { chatId, userId: admin.id, joinAskedAt: new Date() } });
    });
    let leaving: Promise<unknown> = Promise.resolve(null);
    try {
      await joining.held;
      leaving = roomFrom(actorOf(PARTNER), {
        ...group,
        members: [person(PARTNER, "Ruta")],
        updated: new Date(),
      }).then(
        (applied) => applied,
        (err: unknown) => err,
      );
      // Saved once the update waits on it.
      await joining.waitedOn();
      expect(await joining.done()).toBeNull();
      // Applied after it, finding them asking: Linas out, the copy kept for them.
      expect(await leaving).toMatchObject({ chatId, removed: [local.id] });
      expect((await prisma.chatMember.findMany({ where: { chatId } })).map((member) => member.userId)).toEqual([
        admin.id,
      ]);
    } finally {
      await joining.done();
      await leaving;
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps a partner's room someone here came into while another's join there was being refused", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/rf${Date.now()}`,
      name: "Refused meanwhile",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      // The admin asks first: the copy made, them waiting in it.
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      const chatId = (await prisma.chat.findUniqueOrThrow({ where: { remoteApId: group.id } })).id;
      // Someone else here coming in, as a join holds the copy, not saved yet when the admin's refusal comes.
      const joining = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR SHARE`;
        await tx.chatMember.create({ data: { chatId, userId: local.id, joinAskedAt: new Date() } });
      });
      let refusing: Promise<unknown> = Promise.resolve(null);
      try {
        await joining.held;
        refusing = joinRefusedFrom(actorOf(PARTNER), `${ORIGIN}/api/ap/actors/${admin.id}`, group.id).then(
          (refused) => refused,
          (err: unknown) => err,
        );
        await joining.waitedOn();
        expect(await joining.done()).toBeNull();
        // The admin out, the copy kept for who came in.
        expect(await refusing).toEqual({ chatId, userId: admin.id });
        expect((await prisma.chatMember.findMany({ where: { chatId } })).map((member) => member.userId)).toEqual([
          local.id,
        ]);
      } finally {
        await joining.done();
        await refusing;
        await prisma.chat.deleteMany({ where: { id: chatId } });
        await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
      }
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps nothing of an update for anything on a partner that isn't a room's address", async () => {
    const group = { name: "Not a room", summary: null, updated: new Date(), members: [], public: true };
    for (const id of [
      `${PARTNER}/api/ap/collections/n${Date.now()}`,
      `${PARTNER}/api/ap/rooms/n${Date.now()}/more`,
      `${PARTNER}/api/ap/rooms/${"n".repeat(500)}`,
    ]) {
      expect(await roomFrom(actorOf(PARTNER), { ...group, id })).toBeNull();
      expect(await prisma.remoteRoom.count({ where: { apId: id } })).toBe(0);
      // Nor as one its list of rooms gives.
      const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
      // Saying it has more than it sent, so it unlists nothing of the partner's other rooms here.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        totalItems: 2,
        orderedItems: [{ id, type: "Group", name: "Not a room" }],
      }));
      expect(await prisma.remoteRoom.count({ where: { apId: id } })).toBe(0);
    }
  });

  it("writes no copy of a partner's room for a partner blocked while its update was being applied", async () => {
    const id = `${PARTNER}/api/ap/rooms/bl${Date.now()}`;
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    // A block under way: not saved yet when the update comes.
    const block = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "BLOCKED" } }));
    let applying: Promise<unknown> = Promise.resolve(null);
    try {
      await block.held;
      applying = roomFrom(actorOf(PARTNER), {
        id,
        name: "Blocked meanwhile",
        summary: null,
        updated: new Date(),
        members: [person(PARTNER, "Ruta"), linas],
        public: false,
      }).then(
        (applied) => applied,
        (err: unknown) => err,
      );
      await block.waitedOn();
      expect(await block.done()).toBeNull();
      expect(await applying).toBeNull();
      expect(await prisma.chat.count({ where: { remoteApId: id } })).toBe(0);
    } finally {
      await block.done();
      await applying;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await prisma.chat.deleteMany({ where: { remoteApId: id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("unlists a room made private there though a listing read before was being written at the same moment", async () => {
    const id = `${PARTNER}/api/ap/rooms/w${Date.now()}`;
    // A listing read before, being written, not saved yet when the update making it private comes.
    const listing = holdOpen((tx) =>
      tx.remoteRoom.create({
        data: {
          peerId: partnerId,
          apId: id,
          name: "Both at once",
          listed: true,
          hostUpdatedAt: new Date(Date.now() - 60_000),
        },
      }),
    );
    let closing: Promise<unknown> = Promise.resolve(null);
    try {
      await listing.held;
      closing = roomFrom(actorOf(PARTNER), {
        id,
        name: "Both at once",
        summary: null,
        updated: new Date(),
        members: [],
        public: false,
      }).then(
        (applied) => applied,
        (err: unknown) => err,
      );
      await listing.waitedOn();
      expect(await listing.done()).toBeNull();
      expect(await closing).toBeNull();
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: false });
    } finally {
      await listing.done();
      await closing;
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("keeps a room listed whose entry couldn't be read, and takes nothing as gone from a list that isn't whole", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const id = `${PARTNER}/api/ap/rooms/e${Date.now()}`;
    const left = `${id}o`;
    try {
      for (const [apId, name] of [
        [id, "Still there"],
        [left, "Left out"],
      ]) {
        await prisma.remoteRoom.create({
          data: { peerId: partnerId, apId, name, listed: true, hostUpdatedAt: new Date(Date.now() - 60_000) },
        });
      }
      // Sent, with a count that isn't one: not read, and so not taken as gone. The list is whole all the same, so the
      // room it left out is.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        totalItems: 1,
        orderedItems: [{ id, type: "Group", name: "Still there", "thingport:memberCount": -1 }],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: left } })).toMatchObject({ listed: false });
      // The same room twice: not all of them either, the count left out so that's what decides.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        orderedItems: [
          { id: `${id}x`, type: "Group", name: "Other" },
          { id: `${id}x`, type: "Group", name: "Other" },
        ],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
      // A count past what can be kept: that entry not read, and the others kept.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        orderedItems: [
          { id, type: "Group", name: "Still there", "thingport:memberCount": 2_147_483_648 },
          { id: `${id}y`, type: "Group", name: "Readable" },
        ],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: `${id}y` } })).toMatchObject({ listed: true });
      // An entry with no address, which may be any of them.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        orderedItems: [{ type: "Group", name: "Somewhere" }],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [id, left, `${id}x`, `${id}y`] } } });
    }
  });

  it("tells partners a room is gone when another edit made it public just before it was deleted", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Short lived", is_public: false });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Another admin's edit making it public, saved after the deletion read it.
    const publishing = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: true } }));
    let deleting: Promise<unknown> = Promise.resolve(0);
    try {
      await publishing.held;
      deleting = request(app)
        .delete(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await publishing.waitedOn();
      expect(await publishing.done()).toBeNull();
      expect(await deleting).toBe(200);
      expect(
        (await deliveries(OTHER)).some((item) => item.type === "Delete" && (item.object as unknown) === room),
      ).toBe(true);
    } finally {
      await publishing.done();
      await deleting;
      await prisma.chat.deleteMany({ where: { id: roomId } });
    }
  });

  it("keeps a partner's room someone here came into while the last one in it was leaving", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/lv${Date.now()}`,
      name: "Last out",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    // The admin coming in, as a join holds the copy, not saved yet when Linas leaves.
    const joining = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR SHARE`;
      await tx.chatMember.create({ data: { chatId, userId: admin.id, joinAskedAt: new Date() } });
    });
    let leaving: Promise<unknown> = Promise.resolve(0);
    try {
      await joining.held;
      leaving = request(app)
        .post(`/api/chats/${chatId}/leave`)
        .set(auth(local))
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await joining.waitedOn();
      expect(await joining.done()).toBeNull();
      expect(await leaving).toBe(200);
      expect((await prisma.chatMember.findMany({ where: { chatId } })).map((member) => member.userId)).toEqual([
        admin.id,
      ]);
    } finally {
      await joining.done();
      await leaving;
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("leaves a partner's room its host took the one leaving out of meanwhile", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const boss = { id: `${ORIGIN}/api/ap/actors/${admin.id}`, name: "Admin", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/lg${Date.now()}`,
      name: "Taken out",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas, boss],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    // The host's update no longer naming Linas, under the copy's lock, not saved yet when Linas leaves.
    const removing = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR UPDATE`;
      await tx.chatMember.deleteMany({ where: { chatId, userId: local.id } });
    });
    let leaving: Promise<unknown> = Promise.resolve(0);
    try {
      await removing.held;
      leaving = request(app)
        .post(`/api/chats/${chatId}/leave`)
        .set(auth(local))
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await removing.waitedOn();
      expect(await removing.done()).toBeNull();
      expect(await leaving).toBe(200);
      // The copy stays for who's still in it.
      expect((await prisma.chatMember.findMany({ where: { chatId } })).map((member) => member.userId)).toEqual([
        admin.id,
      ]);
    } finally {
      await removing.done();
      await leaving;
      await prisma.chat.deleteMany({ where: { id: chatId } });
    }
  });

  it("tells partners nothing when someone already in a public room joins it again", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Joined twice", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      const before = (await updatesOf(PARTNER, room)).length;
      expect((await request(app).post(`/api/chats/${roomId}/join`).set(auth(local))).status).toBe(200);
      const joined = (await updatesOf(PARTNER, room)).length;
      expect(joined).toBeGreaterThan(before);
      expect((await request(app).post(`/api/chats/${roomId}/join`).set(auth(local))).status).toBe(200);
      expect((await updatesOf(PARTNER, room)).length).toBe(joined);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("tells partners everyone in a public room though someone comes into it during a join or a leave", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Busy door", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const adminActor = `${ORIGIN}/api/ap/actors/${admin.id}`;
    const roster = async () =>
      ((await updatesOf(PARTNER, room)).at(-1)!.object.attachment as { id: string }[])
        .map((member) => member.id)
        .toSorted();
    // The admin coming in at the same moment, put in and not saved yet when `act` starts.
    const alongside = async (act: () => PromiseLike<{ status: number }>) => {
      await prisma.chatMember.deleteMany({ where: { chatId: roomId, userId: admin.id } });
      const coming = holdOpen((tx) => tx.chatMember.create({ data: { chatId: roomId, userId: admin.id } }));
      let acting: Promise<unknown> = Promise.resolve(0);
      try {
        await coming.held;
        acting = Promise.resolve(act()).then(
          (res) => res.status,
          (err: unknown) => err,
        );
        await coming.waitedOn();
        expect(await coming.done()).toBeNull();
        expect(await acting).toBe(200);
      } finally {
        await coming.done();
        await acting;
      }
    };
    try {
      await alongside(() => request(app).post(`/api/chats/${roomId}/join`).set(auth(local)));
      expect(await roster()).toEqual([adminActor, localActor()].toSorted());
      await alongside(() => request(app).post(`/api/chats/${roomId}/leave`).set(auth(local)));
      expect(await roster()).toEqual([adminActor]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("sends a room's history with only the models shared on Explore now", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Show and tell", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Each as soon as it's made, so it goes whatever fails after.
    const prints: string[] = [];
    let collectionId: string | null = null;
    try {
      const make = async (name: string) => {
        const print = await prisma.print.create({
          data: { userId: admin.id, name, nameNormalized: name.toLowerCase() },
        });
        prints.push(print.id);
        return print;
      };
      const out = await make("Out there");
      const kept = await make("Kept here");
      const shown = `Shown ${Date.now()}`;
      collectionId = (
        await prisma.collection.create({
          data: {
            userId: admin.id,
            name: shown,
            nameNormalized: shown.toLowerCase(),
            visibility: "PUBLIC",
            items: { create: [{ printId: out.id }] },
          },
        })
      ).id;
      // Said before anyone from a partner was in it: with a model shared on Explore and one only kept here, and with
      // nothing but that one.
      const say = (fields: { body?: string; print_ids: string[] }) =>
        request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send(fields);
      expect((await say({ body: "Look", print_ids: [out.id, kept.id] })).status).toBe(200);
      expect((await say({ print_ids: [kept.id] })).status).toBe(200);
      const tomas = person(OTHER, "Tomas");
      await joinAskedThere({ ...(await joiningFrom(actorOf(OTHER), tomas, room))!, person: tomas, room });
      const history = (await deliveries(OTHER)).filter((item) => item.type === "Add" && item.target === room);
      expect(
        history.map((item) => [
          item.object.content,
          (item.object.attachment as { name: string }[]).map((link) => link.name),
        ]),
      ).toEqual([["<p>Look</p>", ["Out there"]]]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
      if (collectionId) await prisma.collection.delete({ where: { id: collectionId } });
      await prisma.print.deleteMany({ where: { id: { in: prints } } });
    }
  });

  it("names a partner's people in a room's update however long this instance's addresses, within the budget", async () => {
    // An instance on a very long host name, with a full room: its addresses alone are past what an inbox takes.
    const host = `http://${"h".repeat(240)}.example`;
    const locals = Array.from({ length: 1000 }, (_, n) => ({
      id: `${host}/api/ap/actors/user${String(n).padStart(20, "0")}`,
      type: "Person" as const,
      name: "Someone with a long name",
      preferredUsername: `someone${n}`,
    }));
    const theirs = [`${PARTNER}/api/ap/actors/ruta`, `${OTHER}/api/ap/actors/tomas`];
    const members = membersWithin(
      [...locals, ...theirs.map((id) => ({ id, type: "Person" as const, name: "Them" }))],
      new Set(theirs),
    );
    expect(Buffer.byteLength(JSON.stringify(members))).toBeLessThanOrEqual(200 * 1024);
    expect(members.map((member) => member.id)).toEqual(expect.arrayContaining(theirs));
    expect(members.length).toBeGreaterThan(500);
  });

  it("dates each of a room's updates after the one before, though made in the same millisecond", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Quick changes", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      // Renamed, then made private, at one moment.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date());
      try {
        const edit = (fields: Record<string, unknown>) =>
          request(app).patch(`/api/chats/rooms/${roomId}`).set(auth(admin)).send(fields);
        expect((await edit({ name: "Quicker" })).status).toBe(200);
        expect((await edit({ is_public: false })).status).toBe(200);
      } finally {
        vi.useRealTimers();
      }
      const stamps = (await updatesOf(PARTNER, room)).map((item) => Date.parse(item.object.updated as string));
      expect(stamps).toHaveLength(3);
      expect(stamps[1]).toBeGreaterThan(stamps[0]);
      expect(stamps[2]).toBeGreaterThan(stamps[1]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("clears what told someone about a partner's room with the refusal that takes them out of it", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/rn${Date.now()}`,
      name: "Not for you",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      const about = { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } };
      await prisma.notification.create({
        data: {
          userId: admin.id,
          type: "chat",
          title: "New message",
          group: { key: "chat", chatId, messageId: "m1", at: new Date().toISOString(), count: 1 },
        },
      });
      // Only the refusal: what comes after it (chatGoneFor) may fail, and a retried refusal finds them gone.
      expect(await joinRefusedFrom(actorOf(PARTNER), `${ORIGIN}/api/ap/actors/${admin.id}`, group.id)).toEqual({
        chatId,
        userId: admin.id,
      });
      expect(await prisma.notification.count({ where: about })).toBe(0);
    } finally {
      await prisma.notification.deleteMany({
        where: { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
      });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("tells partners who's left in a room made public while someone was leaving it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Opening up", is_public: false });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      await prisma.chatMember.create({ data: { chatId: roomId, userId: local.id } });
      // An admin's change making it public, not saved yet when Linas leaves.
      const making = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: true } }));
      let leaving: Promise<unknown> = Promise.resolve(0);
      try {
        await making.held;
        leaving = request(app)
          .post(`/api/chats/${roomId}/leave`)
          .set(auth(local))
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await making.waitedOn();
        expect(await making.done()).toBeNull();
        expect(await leaving).toBe(200);
        const last = (await updatesOf(PARTNER, room)).at(-1);
        expect(last?.object.to).toEqual([PUBLIC]);
        expect((last!.object.attachment as { id: string }[]).map((member) => member.id)).toEqual([
          `${ORIGIN}/api/ap/actors/${admin.id}`,
        ]);
      } finally {
        await making.done();
        await leaving;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("doesn't let someone join a room made private while the join was under way", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Closing door", is_public: true });
    const roomId = created.body.id;
    // An admin's change making it private, not saved yet when Linas joins.
    const making = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: false } }));
    let joining: Promise<unknown> = Promise.resolve(0);
    try {
      await making.held;
      joining = request(app)
        .post(`/api/chats/${roomId}/join`)
        .set(auth(local))
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await making.waitedOn();
      expect(await making.done()).toBeNull();
      expect(await joining).toBe(403);
      expect(await prisma.chatMember.count({ where: { chatId: roomId, userId: local.id } })).toBe(0);
    } finally {
      await making.done();
      await joining;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("has a partner paused while what it sent was on the way send it again", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/pz${Date.now()}`,
      name: "Paused host",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    const adminActor = `${ORIGIN}/api/ap/actors/${admin.id}`;
    const earlier = note({
      to: [group.id],
      context: group.id,
      text: "From before",
      published: new Date(Date.now() - 60_000),
    });
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      // Paused after the inbox let them through: answered with a retry, nothing dropped.
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } });
      try {
        await expect(joinRefusedFrom(actorOf(PARTNER), adminActor, group.id)).rejects.toBeInstanceOf(RetryLater);
        await expect(placeNote(actorOf(PARTNER), earlier, true, true)).rejects.toBeInstanceOf(RetryLater);
        // Made private there: the one still waiting would go, once it's applied.
        await expect(
          roomFrom(actorOf(PARTNER), { ...group, public: false, updated: new Date() }),
        ).rejects.toBeInstanceOf(RetryLater);
        await expect(deletionFrom(actorOf(PARTNER), group.id)).rejects.toBeInstanceOf(RetryLater);
        await expect(
          leavingFrom(actorOf(PARTNER), person(PARTNER, "Ruta").id, `${ORIGIN}/api/ap/rooms/somewhere`),
        ).rejects.toBeInstanceOf(RetryLater);
        expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
      } finally {
        await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      }
      // Sent again once it's resumed: both take.
      expect(await joinRefusedFrom(actorOf(PARTNER), adminActor, group.id)).toEqual({ chatId, userId: admin.id });
      expect(await placeNote(actorOf(PARTNER), earlier, true, true)).toMatchObject({ chatId });
      expect(await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: new Date() })).toMatchObject({
        chatId,
      });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
      expect(await deletionFrom(actorOf(PARTNER), group.id)).toMatchObject({ kind: "room", chatId });
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("has a partner paused as its person's leaving was being applied send it again", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Paused leave", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Paused by its admin, not saved yet as Rūta's leaving comes.
    const pausing = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } }));
    let leaving: Promise<unknown> = Promise.resolve(null);
    try {
      await pausing.held;
      leaving = leavingFrom(actorOf(PARTNER), person(PARTNER, "Ruta").id, room).then(
        (left) => left,
        (err: unknown) => err,
      );
      await Promise.race([leaving, pausing.waitedOn().catch(() => {})]);
      expect(await pausing.done()).toBeNull();
      // Answered with a retry, once paused: she's still in it, for when it's resumed.
      expect(await leaving).toBeInstanceOf(RetryLater);
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: rutaId } })).toBe(1);
    } finally {
      await pausing.done();
      await leaving;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("has a host paused as its refusal of a join was being applied send it again", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/pr${Date.now()}`,
      name: "Paused refusal",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    await roomFrom(actorOf(PARTNER), group);
    let release: () => Promise<unknown> = async () => null;
    let refusing: Promise<unknown> = Promise.resolve(null);
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      const chatId = (await prisma.chat.findUniqueOrThrow({ where: { remoteApId: group.id } })).id;
      // Paused by its admin, not saved yet as the host's refusal comes.
      const pausing = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } }));
      release = pausing.done;
      await pausing.held;
      refusing = joinRefusedFrom(actorOf(PARTNER), `${ORIGIN}/api/ap/actors/${admin.id}`, group.id).then(
        (refused) => refused,
        (err: unknown) => err,
      );
      await Promise.race([refusing, pausing.waitedOn().catch(() => {})]);
      expect(await pausing.done()).toBeNull();
      // Answered with a retry, once paused: the admin still waits in the copy, for when it's resumed.
      expect(await refusing).toBeInstanceOf(RetryLater);
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
    } finally {
      await release();
      await refusing;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("tells a partner whose last person left a private room hosted here that it's withdrawn for them", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Last to leave", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      const before = (await deliveries(PARTNER)).length;
      expect(await leavingFrom(actorOf(PARTNER), person(PARTNER, "Ruta").id, room)).toBe(roomId);
      // After any roster still on its way, which would make the copy there again: only which room, and nobody in it.
      const told = (await deliveries(PARTNER))
        .slice(before)
        .find((item) => item.type === "Update" && item.object.id === room);
      expect(told?.object).toMatchObject({ id: room, attachment: [] });
      expect(told?.object.name).toBeUndefined();
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("has a host paused as its room's history was being saved send it again", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/ph${Date.now()}`,
      name: "Paused history",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    const earlier = note({
      to: [group.id],
      context: group.id,
      text: "Said while pausing",
      published: new Date(Date.now() - 60_000),
    });
    // Paused by its admin, not saved yet as the history it let through is kept.
    const pausing = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } }));
    let saving: Promise<unknown> = Promise.resolve(null);
    try {
      const placed = await placeNote(actorOf(PARTNER), earlier, true, true);
      expect(placed).toMatchObject({ chatId });
      await pausing.held;
      saving = messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true }).then(
        () => null,
        (err: unknown) => err,
      );
      await Promise.race([saving, pausing.waitedOn().catch(() => {})]);
      expect(await pausing.done()).toBeNull();
      // Answered with a retry, once paused: nothing kept, for when it's resumed.
      expect(await saving).toBeInstanceOf(RetryLater);
      expect(await prisma.chatMessage.count({ where: { apId: earlier.id } })).toBe(0);
    } finally {
      await pausing.done();
      await saving;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("takes no room update without a date, so it can't undo a newer listing or someone's asking to join", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/ud${Date.now()}`,
      name: "Undated",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      const chatId = (await prisma.chat.findUniqueOrThrow({ where: { remoteApId: group.id } })).id;
      // Private, with no date to order it by: nothing of it taken.
      expect(await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: null })).toBeNull();
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: true });
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("has a host paused as its deletion of a message was being applied send it again", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/pd${Date.now()}`,
      name: "Paused deletion",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    const said = note({
      to: [group.id],
      context: group.id,
      text: "Soon gone",
      published: new Date(Date.now() - 60_000),
    });
    let release: () => Promise<unknown> = async () => null;
    let erasing: Promise<unknown> = Promise.resolve(null);
    try {
      const placed = await placeNote(actorOf(PARTNER), said, true, true);
      await messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true });
      const gone = await deletionFrom(actorOf(PARTNER), said.id);
      expect(gone).toMatchObject({ kind: "message", chatId });
      if (gone?.kind !== "message") throw new Error("Not a message's deletion");
      // Paused by its admin, not saved yet as the deletion it let through is applied.
      const pausing = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } }));
      release = pausing.done;
      await pausing.held;
      erasing = messageDeletedThere(gone.chatId, gone.messageId, {
        hostedHere: gone.hostedHere,
        peerId: gone.peer.id,
      }).then(
        () => null,
        (err: unknown) => err,
      );
      await Promise.race([erasing, pausing.waitedOn().catch(() => {})]);
      expect(await pausing.done()).toBeNull();
      // Answered with a retry, once paused: the message stays, for when it's resumed.
      expect(await erasing).toBeInstanceOf(RetryLater);
      expect(await prisma.chatMessage.findUnique({ where: { apId: said.id } })).toMatchObject({
        body: "Soon gone",
        deletedAt: null,
      });
    } finally {
      await release();
      await erasing;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("queues a joiner's history with the update that put them in, though connected instances went off meanwhile", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Late night", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      expect(
        (await request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send({ body: "Said before" }))
          .status,
      ).toBe(200);
      const tomas = person(OTHER, "Tomas");
      const joining = (await joiningFrom(actorOf(OTHER), tomas, room))!;
      const before = (await deliveries(OTHER)).length;
      // Turned off while the join was being handled: both still queued, for once they're back on.
      await updateFederationSettings({ enabled: false });
      try {
        await joinAskedThere({ ...joining, person: tomas, room });
      } finally {
        await updateFederationSettings({ enabled: true });
      }
      const sent = (await deliveries(OTHER)).slice(before);
      const update = sent.find((item) => item.type === "Update" && item.object.id === room);
      // Addressed to the room, its people only in the roster.
      expect(update?.to).toEqual([room]);
      expect((update!.object.attachment as { id: string }[]).map((member) => member.id)).toContain(tomas.id);
      expect(
        sent.filter((item) => item.type === "Add" && item.target === room).map((item) => item.object.content),
      ).toEqual(["<p>Said before</p>"]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("takes someone still waiting out of a partner's room its whole list leaves out, though the update never came", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/wl${Date.now()}`,
      name: "Gone quiet",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      await prisma.notification.create({
        data: {
          userId: admin.id,
          type: "chat",
          title: "New message",
          group: { key: "chat", chatId, messageId: "m1", at: new Date().toISOString(), count: 1 },
        },
      });
      // Asked long enough ago that its host's answer would have come.
      await prisma.chatMember.updateMany({
        where: { chatId, userId: admin.id },
        data: { joinAskedAt: new Date(Date.now() - 8 * 86_400_000) },
      });
      // Made private there, and its update given up on: the next whole list leaves it out.
      await readListedRooms(peer, async () => ({ updated: new Date().toISOString(), totalItems: 0, orderedItems: [] }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
      // Still waiting: out, with what told them about it. In it already: stays.
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(0);
      expect(await prisma.chatMember.count({ where: { chatId, userId: local.id } })).toBe(1);
      expect(
        await prisma.notification.count({
          where: { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
        }),
      ).toBe(0);
    } finally {
      await prisma.notification.deleteMany({
        where: { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
      });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("answers that its rooms can't be listed while chats are off, rather than with an empty list", async () => {
    const saved = await getSocialSettings();
    await setSocialSettings({ enabled: true, chats: false });
    try {
      // An empty list would read, on a partner, as every room here gone.
      expect(await publicRooms()).toBeNull();
    } finally {
      await setSocialSettings(saved);
    }
  });

  it("deletes neither a partner's room's copy nor its listing when the partner is paused while the deletion is applied", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/dp${Date.now()}`,
      name: "Paused goodbye",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      // Paused, not saved yet when the deletion starts.
      const pausing = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "PAUSED" } }));
      let deleting: Promise<unknown> = Promise.resolve(null);
      try {
        await pausing.held;
        deleting = deletionFrom(actorOf(PARTNER), group.id).then(
          () => null,
          (err: unknown) => err,
        );
        await pausing.waitedOn();
        expect(await pausing.done()).toBeNull();
        expect(await deleting).toBeInstanceOf(RetryLater);
        expect(await prisma.chat.count({ where: { id: chatId } })).toBe(1);
        expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({
          listed: true,
          goneAt: null,
        });
      } finally {
        await pausing.done();
        await deleting;
        await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      }
      // Sent again once it's resumed: both go together.
      expect(await deletionFrom(actorOf(PARTNER), group.id)).toMatchObject({ kind: "room", chatId });
      expect(await prisma.chat.count({ where: { id: chatId } })).toBe(0);
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("sends a room's history with only the model links still shared openly where they're kept", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Show and tell elsewhere", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const stamp = Date.now();
    const open = `${PARTNER}/api/ap/models/open${stamp}`;
    const limited = `${PARTNER}/api/ap/models/limited${stamp}`;
    const unknown = `${PARTNER}/api/ap/models/unknown${stamp}`;
    try {
      await prisma.remoteModel.createMany({
        data: [
          { peerId: partnerId, personId: rutaId, apId: open, title: "Open one" },
          { peerId: partnerId, personId: rutaId, apId: limited, title: "Limited one", limited: true },
        ],
      });
      // Said by Rūta while it was shared openly: one model since only in a collection shared with some people, and one
      // the index doesn't have.
      await prisma.chatMessage.create({
        data: {
          chatId: roomId,
          body: "Mine",
          remoteSenderId: rutaId,
          attachments: {
            create: [
              { name: "Open one", remoteModelApId: open, position: 0 },
              { name: "Limited one", remoteModelApId: limited, position: 1 },
              { name: "Unknown one", remoteModelApId: unknown, position: 2 },
            ],
          },
        },
      });
      const tomas = person(OTHER, "Tomas");
      await joinAskedThere({ ...(await joiningFrom(actorOf(OTHER), tomas, room))!, person: tomas, room });
      const history = (await deliveries(OTHER)).filter((item) => item.type === "Add" && item.target === room);
      expect(
        history.map((item) => [
          item.object.content,
          (item.object.attachment as { name: string }[]).map((link) => link.name),
        ]),
      ).toEqual([["<p>Mine</p>", ["Open one"]]]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
      await prisma.remoteModel.deleteMany({ where: { apId: { in: [open, limited] } } });
    }
  });

  it("keeps someone asking to join a partner's room when a private update older than its listing comes late", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const at = (ago: number) => new Date(Date.now() - ago);
    const id = `${PARTNER}/api/ap/rooms/bo${Date.now()}`;
    const group = { id, name: "Back open", summary: null, members: [person(PARTNER, "Ruta")], public: true };
    try {
      await roomFrom(actorOf(PARTNER), { ...group, updated: at(60_000) });
      // Made private at -50 s and public again since: a read at -20 s lists it, and Linas asks to join.
      await readListedRooms(peer, async () => ({
        updated: at(20_000).toISOString(),
        orderedItems: [{ id, type: "Group", name: "Back open" }],
      }));
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(local))).status).toBe(
        200,
      );
      const copy = await prisma.chat.findUniqueOrThrow({ where: { remoteApId: id } });
      // The private update from -50 s, come late: older than the listing, so it leaves Linas waiting in the copy.
      await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: at(50_000) });
      expect(await prisma.chatMember.count({ where: { chatId: copy.id, userId: local.id } })).toBe(1);
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("takes no room list dated past this instance's clock by more than clocks drift apart", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const kept = `${PARTNER}/api/ap/rooms/ck${Date.now()}`;
    const ahead = `${PARTNER}/api/ap/rooms/ca${Date.now()}`;
    await prisma.remoteRoom.create({
      data: { peerId: partnerId, apId: kept, name: "Kept", listed: true, hostUpdatedAt: new Date(Date.now() - 60_000) },
    });
    try {
      // A day ahead: its date would hold off what's newer for a day, so none of it is taken, and the read says why.
      await expect(
        readListedRooms(peer, async () => ({
          updated: new Date(Date.now() + 86_400_000).toISOString(),
          totalItems: 1,
          orderedItems: [{ id: ahead, type: "Group", name: "From tomorrow" }],
        })),
      ).rejects.toThrow(/past this instance's clock/);
      expect(await prisma.remoteRoom.count({ where: { apId: ahead } })).toBe(0);
      expect(await prisma.remoteRoom.findUnique({ where: { apId: kept } })).toMatchObject({ listed: true });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [kept, ahead] } } });
    }
  });

  it("takes no room list without a date", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const kept = `${PARTNER}/api/ap/rooms/nd${Date.now()}`;
    await prisma.remoteRoom.create({
      data: { peerId: partnerId, apId: kept, name: "Kept", listed: true, hostUpdatedAt: new Date(Date.now() - 60_000) },
    });
    try {
      // Whole and empty, but with nothing to order it against what's kept: it unlists nothing, and the read says why.
      for (const updated of [undefined, null, ""]) {
        await expect(readListedRooms(peer, async () => ({ updated, totalItems: 0, orderedItems: [] }))).rejects.toThrow(
          /no date/,
        );
      }
      expect(await prisma.remoteRoom.findUnique({ where: { apId: kept } })).toMatchObject({ listed: true });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: kept } });
    }
  });

  it("answers nothing to a join whose target isn't a room's address here", async () => {
    // Not a room at all: a Delete in answer would name something else of this instance's.
    expect(
      await joiningFrom(actorOf(OTHER), person(OTHER, "Tomas"), `${ORIGIN}/api/ap/models/abcdefghijkl`),
    ).toBeNull();
  });

  it("keeps no room update's time far past this instance's clock, so a later one still applies", async () => {
    const id = `${PARTNER}/api/ap/rooms/ft${Date.now()}`;
    const group = { id, name: "Ahead", summary: null, members: [person(PARTNER, "Ruta")] };
    try {
      // From a host whose clock runs a day ahead: kept as no later than clocks drift apart past this one.
      await roomFrom(actorOf(PARTNER), { ...group, public: true, updated: new Date(Date.now() + 86_400_000) });
      const listed = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: id } });
      expect(listed.hostUpdatedAt.getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
      // Its next update, made private a moment later: applied, not held off for a day.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: new Date(Date.now() + 86_400_000) });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: false });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("orders a partner's room update and room list by its host's times, though its clock runs a little ahead", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const ahead = (ms: number) => new Date(Date.now() + ms);
    const id = `${PARTNER}/api/ap/rooms/oh${Date.now()}`;
    const group = { id, name: "Two minutes ahead", summary: null, members: [person(PARTNER, "Ruta")] };
    try {
      await roomFrom(actorOf(PARTNER), { ...group, public: true, updated: ahead(60_000) });
      // Made private at its 120 s; a list it dated 110 s, read while it was still public, comes after.
      await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: ahead(120_000) });
      await readListedRooms(peer, async () => ({
        updated: ahead(110_000).toISOString(),
        orderedItems: [{ id, type: "Group", name: "Two minutes ahead" }],
      }));
      // Older by its host's clock, so it doesn't list the room again.
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: false });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("sends a message said as a partner's first person comes in either in their history or to them as it's said", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Just in time", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Rūta coming in, under the room's lock as a join takes it, not saved yet when the message is.
    const coming = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
      await tx.chatRemoteMember.create({ data: { chatId: roomId, personId: rutaId } });
    });
    let posting: Promise<unknown> = Promise.resolve(0);
    try {
      await coming.held;
      posting = request(app)
        .post(`/api/chats/${roomId}/messages`)
        .set(auth(admin))
        .send({ body: "Made it" })
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await coming.waitedOn();
      expect(await coming.done()).toBeNull();
      expect(await posting).toBe(200);
      // Saved after she was in: not in a history read before it, so it goes to her instance as it's said.
      expect(
        (await deliveries(PARTNER)).some(
          (item) => item.type === "Create" && item.object.context === room && item.object.content === "<p>Made it</p>",
        ),
      ).toBe(true);
    } finally {
      await coming.done();
      await posting;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("tells a partner whose first person came in as a message was deleted that it's gone", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Said and unsaid", is_public: true });
    const roomId = created.body.id;
    try {
      const said = await request(app).post(`/api/chats/${roomId}/messages`).set(auth(admin)).send({ body: "Oops" });
      const messageId = said.body.id as string;
      // Rūta coming in, her history read with "Oops" in it, not saved yet when it's deleted.
      const coming = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
        await tx.chatRemoteMember.create({ data: { chatId: roomId, personId: rutaId } });
      });
      let deleting: Promise<unknown> = Promise.resolve(0);
      try {
        await coming.held;
        deleting = request(app)
          .delete(`/api/chats/${roomId}/messages/${messageId}`)
          .set(auth(admin))
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await coming.waitedOn();
        expect(await coming.done()).toBeNull();
        expect(await deleting).toBeLessThan(300);
        // Deleted after she was in: her instance is told, so the history it got doesn't keep it.
        expect(
          (await deliveries(PARTNER)).some(
            (item) => item.type === "Delete" && (item.object as unknown) === `${ORIGIN}/api/ap/messages/${messageId}`,
          ),
        ).toBe(true);
      } finally {
        await coming.done();
        await deleting;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("takes a room's history for a copy whose last one here left as answered, not to be sent again", async () => {
    // The copy went with its last member, its history still on the way: holding it up would hold up what's after it.
    const gone = `${PARTNER}/api/ap/rooms/hl${Date.now()}`;
    const late = note({ to: [gone], context: gone, text: "Too late", published: new Date(Date.now() - 60_000) });
    expect(await placeNote(actorOf(PARTNER), late, true, true)).toBeNull();
    // A live message for a room not here yet still waits for its update.
    await expect(placeNote(actorOf(PARTNER), note({ to: [gone], context: gone }), true)).rejects.toBeInstanceOf(
      RetryLater,
    );
  });

  it("brings back no copy of a partner's room deleted there by an update that comes after the deletion", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/dl${Date.now()}`,
      name: "Deleted there",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      expect(await deletionFrom(actorOf(PARTNER), group.id)).toMatchObject({ kind: "room" });
      // An update queued before the deletion, come after it: kept away.
      expect(await roomFrom(actorOf(PARTNER), { ...group, updated: new Date() })).toBeNull();
      expect(await prisma.chat.count({ where: { remoteApId: group.id } })).toBe(0);
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("names the copy of a partner's room joined as it's listed when it's joined, renamed meanwhile", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/rn${Date.now()}`,
      name: "Resin",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      // Renamed there and its listing written here, not saved yet when Linas joins.
      const renaming = holdOpen((tx) =>
        tx.remoteRoom.update({ where: { id: listing.id }, data: { name: "Resin Lab" } }),
      );
      let joining: Promise<unknown> = Promise.resolve(null);
      try {
        await renaming.held;
        joining = request(app)
          .post(`/api/chats/partner-rooms/${listing.id}/join`)
          .set(auth(local))
          .then(
            (res) => res.body,
            (err: unknown) => err,
          );
        await renaming.waitedOn();
        expect(await renaming.done()).toBeNull();
        expect(await joining).toMatchObject({ name: "Resin Lab" });
      } finally {
        await renaming.done();
        await joining;
        await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
        await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
      }
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("reads a room's roster on its own under the room's lock, after a change to who's in it under way", async () => {
    // Made with Rūta in it (a public room takes no one at its making), then public: every partner's update names her.
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Refreshed", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      expect(
        (await request(app).patch(`/api/chats/rooms/${roomId}`).set(auth(admin)).send({ is_public: true })).status,
      ).toBe(200);
      const named = (await updatesOf(OTHER, room)).at(-1)!;
      expect((named.object.attachment as { id: string }[]).map((member) => member.id)).toContain(
        person(PARTNER, "Ruta").id,
      );
      const before = (await updatesOf(OTHER, room)).length;
      // Rūta taken out under the room's lock, not saved yet when a refresh of its roster (a partner forgotten) starts.
      const removing = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
        await tx.chatRemoteMember.deleteMany({ where: { chatId: roomId, personId: rutaId } });
      });
      let refreshing: Promise<unknown> = Promise.resolve(null);
      try {
        await removing.held;
        refreshing = roomChanged(roomId).then(
          () => null,
          (err: unknown) => err,
        );
        await removing.waitedOn();
        expect(await removing.done()).toBeNull();
        expect(await refreshing).toBeNull();
        // Read after she was out: the new update it sends doesn't put her back.
        expect((await updatesOf(OTHER, room)).length).toBeGreaterThan(before);
        const last = (await updatesOf(OTHER, room)).at(-1)!;
        expect((last.object.attachment as { id: string }[]).map((member) => member.id)).not.toContain(
          person(PARTNER, "Ruta").id,
        );
      } finally {
        await removing.done();
        await refreshing;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("names someone here in what partners are sent from what's kept here, not waiting on Gravatar", async () => {
    const before = await prisma.user.findUniqueOrThrow({
      where: { id: local.id },
      select: { avatarUrl: true, avatarStyle: true },
    });
    // No picture of their own nor a drawn one, and no Gravatar kept: one would be fetched, were it asked for.
    await prisma.user.update({ where: { id: local.id }, data: { avatarUrl: null, avatarStyle: Prisma.DbNull } });
    const fetching = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network in this test"));
    try {
      const at = { origin: ORIGIN, actorUrl: new URL(`${ORIGIN}/api/ap/actors/instance`) };
      const named = await localPerson(at, local.id);
      expect(named).toMatchObject({ id: localActor(), type: "Person" });
      expect(named.icon).toBeUndefined();
      expect(fetching).not.toHaveBeenCalled();
    } finally {
      fetching.mockRestore();
      await prisma.user.update({
        where: { id: local.id },
        data: { avatarUrl: before.avatarUrl, avatarStyle: before.avatarStyle ?? Prisma.DbNull },
      });
    }
  });

  it("withdraws a room from a partner whose first person an edit just before put in it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "In and out", is_public: false });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Rūta put in by another edit, under the room's lock, not saved yet when this one takes her out.
    const inviting = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
      await tx.chatRemoteMember.create({ data: { chatId: roomId, personId: rutaId } });
    });
    let removing: Promise<unknown> = Promise.resolve(0);
    try {
      const before = (await updatesOf(PARTNER, room)).length;
      await inviting.held;
      removing = request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ remove_remote_member_ids: [rutaId] })
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await inviting.waitedOn();
      expect(await inviting.done()).toBeNull();
      expect(await removing).toBe(200);
      // Her instance had someone in it when this took the lock: it's told, with nobody of its left, and drops its copy.
      const sent = (await updatesOf(PARTNER, room)).slice(before);
      expect(sent.length).toBeGreaterThan(0);
      expect((sent.at(-1)!.object.attachment as { id: string }[]).map((member) => member.id)).not.toContain(
        person(PARTNER, "Ruta").id,
      );
    } finally {
      await inviting.done();
      await removing;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("tells a partner whose first person came in as another partner deleted its message there that it's gone", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Taken back", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      // Rūta comes in from her instance, and says something there as a message from it arrives.
      const ruta = person(PARTNER, "Ruta");
      await joinAskedThere({ ...(await joiningFrom(actorOf(PARTNER), ruta, room))!, person: ruta, room });
      const said = note({ to: [room], context: room, attributedTo: ruta, text: "Wrong room" });
      const placed = (await placeNote(actorOf(PARTNER), said, false))!;
      await messageArrived({ ...placed, peerId: placed.peer.id, hostedHere: true });
      // Tomas coming in, his history read with it, not saved yet when Rūta's instance deletes it.
      const coming = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
        await tx.chatRemoteMember.create({ data: { chatId: roomId, personId: tomasId } });
      });
      let deleting: Promise<unknown> = Promise.resolve(null);
      try {
        await coming.held;
        // Its Delete as the inbox has it: resolved to the message, then applied.
        const gone = await deletionFrom(actorOf(PARTNER), said.id!);
        expect(gone).toMatchObject({ kind: "message", chatId: roomId, hostedHere: true });
        if (gone?.kind !== "message") throw new Error("Not taken as the message");
        deleting = messageDeletedThere(gone.chatId, gone.messageId, { hostedHere: true, peerId: gone.peer.id }).then(
          () => null,
          (err: unknown) => err,
        );
        await coming.waitedOn();
        expect(await coming.done()).toBeNull();
        expect(await deleting).toBeNull();
        // Deleted after he was in: his instance is told, so the history it got doesn't keep it.
        expect(
          (await deliveries(OTHER)).some((item) => item.type === "Delete" && (item.object as unknown) === said.id),
        ).toBe(true);
      } finally {
        await coming.done();
        await deleting;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("keeps the address a message first went out under in a room's history, for its deletion after its writer's gone", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Before partners", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      const said = await request(app)
        .post(`/api/chats/${roomId}/messages`)
        .set(auth(admin))
        .send({ body: "Old words" });
      const messageId = said.body.id as string;
      const tomas = person(OTHER, "Tomas");
      await joinAskedThere({ ...(await joiningFrom(actorOf(OTHER), tomas, room))!, person: tomas, room });
      const sentAs = `${ORIGIN}/api/ap/messages/${messageId}`;
      expect(await prisma.chatMessage.findUnique({ where: { id: messageId } })).toMatchObject({ apId: sentAs });
      // Its writer's account gone, then an admin deletes it: Tomas's instance is told, by the address it has.
      await prisma.chatMessage.update({ where: { id: messageId }, data: { senderId: null } });
      expect(
        (await request(app).delete(`/api/chats/${roomId}/messages/${messageId}`).set(auth(admin))).status,
      ).toBeLessThan(300);
      expect(
        (await deliveries(OTHER)).some((item) => item.type === "Delete" && (item.object as unknown) === sentAs),
      ).toBe(true);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("doesn't let someone taken out of a room while their message waited write in it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Shown out", is_public: true });
    const roomId = created.body.id;
    try {
      expect((await request(app).post(`/api/chats/${roomId}/join`).set(auth(local))).status).toBe(200);
      // An admin taking Linas out, under the room's lock, not saved yet when her message is sent.
      const removing = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
        await tx.chatMember.deleteMany({ where: { chatId: roomId, userId: local.id } });
      });
      let posting: Promise<unknown> = Promise.resolve(0);
      try {
        await removing.held;
        posting = request(app)
          .post(`/api/chats/${roomId}/messages`)
          .set(auth(local))
          .send({ body: "Last word" })
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await removing.waitedOn();
        expect(await removing.done()).toBeNull();
        expect(await posting).toBe(403);
        expect(await prisma.chatMessage.count({ where: { chatId: roomId, body: "Last word" } })).toBe(0);
      } finally {
        await removing.done();
        await posting;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("leaves someone who joined a partner's room after its list was asked for to its host's answer", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/fj${Date.now()}`,
      name: "Fresh join",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      // The admin joins while the list is on its way, after it was asked for; it then leaves the room out.
      await readListedRooms(peer, async () => {
        const joined = await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin));
        expect(joined.status).toBe(200);
        return { updated: new Date().toISOString(), totalItems: 0, orderedItems: [] };
      });
      // The room unlisted by it, but asked after the list was: it can't say anything of that join, so the admin stays
      // for the host to answer.
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("lists no partner's room whose address a host wouldn't answer a join to", async () => {
    // Not an id as a host makes them: its host would drop a join to it, leaving the joiner waiting for nothing.
    const odd = `${PARTNER}/api/ap/rooms/workshop`;
    expect(
      await roomFrom(actorOf(PARTNER), {
        id: odd,
        name: "Workshop",
        summary: null,
        members: [],
        public: true,
        updated: new Date(),
      }),
    ).toBeNull();
    expect(await prisma.remoteRoom.count({ where: { apId: odd } })).toBe(0);
  });

  it("doesn't let someone taken out of a room while their deletion waited delete in it", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Shown out again", is_public: true });
    const roomId = created.body.id;
    try {
      expect((await request(app).post(`/api/chats/${roomId}/join`).set(auth(local))).status).toBe(200);
      const said = await request(app)
        .post(`/api/chats/${roomId}/messages`)
        .set(auth(local))
        .send({ body: "Keep this" });
      const messageId = said.body.id as string;
      // An admin taking Linas out, under the room's lock, not saved yet when she deletes her message.
      const removing = holdOpen(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
        await tx.chatMember.deleteMany({ where: { chatId: roomId, userId: local.id } });
      });
      let deleting: Promise<unknown> = Promise.resolve(0);
      try {
        await removing.held;
        deleting = request(app)
          .delete(`/api/chats/${roomId}/messages/${messageId}`)
          .set(auth(local))
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await removing.waitedOn();
        expect(await removing.done()).toBeNull();
        expect(await deleting).toBe(403);
        expect(await prisma.chatMessage.findUnique({ where: { id: messageId } })).toMatchObject({ deletedAt: null });
      } finally {
        await removing.done();
        await deleting;
      }
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("shows a partner's room by its listing's newer name, an update with it missed", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const at = (ago: number) => new Date(Date.now() - ago);
    const group = {
      id: `${PARTNER}/api/ap/rooms/rl${Date.now()}`,
      name: "Resin",
      summary: "Printing in resin",
      updated: at(60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      // Renamed there, its update missed: the room list read since has the new name.
      await readListedRooms(peer, async () => ({
        updated: at(10_000).toISOString(),
        orderedItems: [{ id: group.id, type: "Group", name: "Resin Lab", summary: "Resin, and the lab" }],
      }));
      const shown = await request(app).get(`/api/chats/${chatId}`).set(auth(local));
      expect(shown.body).toMatchObject({ name: "Resin Lab", description: "Resin, and the lab" });
      // An update newer than that listing: its own details again.
      await roomFrom(actorOf(PARTNER), { ...group, name: "Resin Corner", updated: at(0) });
      expect((await request(app).get(`/api/chats/${chatId}`).set(auth(local))).body).toMatchObject({
        name: "Resin Corner",
      });
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("takes out of a partner's room a join it left waiting once its host's answer is overdue, by a later whole list", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/od${Date.now()}`,
      name: "Overdue",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      const empty = async () => ({ updated: new Date().toISOString(), totalItems: 0, orderedItems: [] });
      // Left out while the admin's join is fresh: unlisted, the join left for its host's answer.
      await readListedRooms(peer, empty);
      expect(await prisma.remoteRoom.findUnique({ where: { apId: group.id } })).toMatchObject({ listed: false });
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
      // Waiting 20 minutes: its host's answer may still be on its way, tried again after a failure.
      await prisma.chatMember.updateMany({
        where: { chatId, userId: admin.id },
        data: { joinAskedAt: new Date(Date.now() - 20 * 60_000) },
      });
      await readListedRooms(peer, empty);
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
      // Four days: the asking may have been tried that long before its host had it, and its answer may be tried as long.
      await prisma.chatMember.updateMany({
        where: { chatId, userId: admin.id },
        data: { joinAskedAt: new Date(Date.now() - 4 * 86_400_000) },
      });
      await readListedRooms(peer, empty);
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
      // No answer once both deliveries would have been given up on: the next whole list takes the admin out. Linas, in
      // it, stays.
      await prisma.chatMember.updateMany({
        where: { chatId, userId: admin.id },
        data: { joinAskedAt: new Date(Date.now() - 8 * 86_400_000) },
      });
      await readListedRooms(peer, empty);
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(0);
      expect(await prisma.chatMember.count({ where: { chatId, userId: local.id } })).toBe(1);
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("holds no copy of a partner's room a whole list leaves out while nobody there is waiting on its host", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/nw${Date.now()}`,
      name: "Nobody waiting",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    // Its copy held, as a message being kept there holds it.
    const holding = holdOpen((tx) => tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR UPDATE`);
    let read = false;
    let reading: Promise<unknown> = Promise.resolve(null);
    try {
      await holding.held;
      reading = readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        totalItems: 0,
        orderedItems: [],
      })).then(
        () => {
          read = true;
          return null;
        },
        (err: unknown) => err,
      );
      // Read through without waiting for it, rather than stuck behind it.
      await Promise.race([reading, holding.waitedOn().catch(() => {})]);
      expect(read).toBe(true);
    } finally {
      await holding.done();
      await reading;
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps a join a whole list finds overdue when its host lists the room again as it's read", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/rl${Date.now()}`,
      name: "Listed again",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    let release: () => Promise<unknown> = async () => null;
    let reading: Promise<unknown> = Promise.resolve(null);
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      // Left out, then no answer: the admin's join is overdue.
      await readListedRooms(peer, async () => ({ updated: new Date().toISOString(), totalItems: 0, orderedItems: [] }));
      await prisma.chatMember.updateMany({
        where: { chatId, userId: admin.id },
        data: { joinAskedAt: new Date(Date.now() - 8 * 86_400_000) },
      });
      // Listed again by an update of its host's newer than the next list, not saved yet as that list is read.
      const later = async () => ({
        updated: new Date(Date.now() - 30_000).toISOString(),
        totalItems: 0,
        orderedItems: [],
      });
      const relisting = holdOpen((tx) =>
        tx.remoteRoom.update({ where: { apId: group.id }, data: { listed: true, hostUpdatedAt: new Date() } }),
      );
      release = relisting.done;
      await relisting.held;
      reading = readListedRooms(peer, later).then(
        () => null,
        (err: unknown) => err,
      );
      // The read waits on the listing's lock: it decides only once it holds it.
      await relisting.waitedOn();
      expect(await relisting.done()).toBeNull();
      expect(await reading).toBeNull();
      // Seen under the listing's lock: the admin keeps their place.
      expect(await prisma.chatMember.count({ where: { chatId, userId: admin.id } })).toBe(1);
    } finally {
      await release();
      await reading;
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("puts joins to one partner's room in order, each holding its copy alone until it's saved", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/jo${Date.now()}`,
      name: "One place left",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    // Another join's hold on the copy, as joins took it before (shared), not saved yet when this one starts.
    const other = holdOpen((tx) => tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${chatId} FOR SHARE`);
    let joining: Promise<unknown> = Promise.resolve(0);
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      await other.held;
      joining = request(app)
        .post(`/api/chats/partner-rooms/${listing.id}/join`)
        .set(auth(admin))
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      // It waits for that one, so its Add is saved, and sent, after the other's.
      await other.waitedOn();
      expect(await other.done()).toBeNull();
      expect(await joining).toBe(200);
    } finally {
      await other.done();
      await joining;
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("clears what told someone about a partner's room with the update that takes them out of it", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/cu${Date.now()}`,
      name: "Closing, cleared",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      expect((await request(app).post(`/api/chats/partner-rooms/${listing.id}/join`).set(auth(admin))).status).toBe(
        200,
      );
      await prisma.notification.create({
        data: {
          userId: admin.id,
          type: "chat",
          title: "New message",
          group: { key: "chat", chatId, messageId: "m1", at: new Date().toISOString(), count: 1 },
        },
      });
      // Only the update: what comes after it (chatGoneFor) may fail, and a retry finds nothing newer to apply.
      const applied = await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: new Date() });
      expect(applied?.removed).toContain(admin.id);
      expect(
        await prisma.notification.count({
          where: { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
        }),
      ).toBe(0);
    } finally {
      await prisma.notification.deleteMany({
        where: { userId: admin.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
      });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps what told someone about a partner's room when an older update that would empty it comes late", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/ck${Date.now()}`,
      name: "Kept news",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      await prisma.notification.create({
        data: {
          userId: local.id,
          type: "chat",
          title: "Late roster",
          group: { key: "chat", chatId, messageId: "m1", at: new Date().toISOString(), count: 1 },
        },
      });
      // Sent before the one applied, with nobody here in it: nothing it says is taken.
      expect(
        await roomFrom(actorOf(PARTNER), { ...group, members: [], updated: new Date(Date.now() - 60_000) }),
      ).toBeNull();
      expect(await prisma.chat.count({ where: { id: chatId } })).toBe(1);
      expect(
        await prisma.notification.count({
          where: { userId: local.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
        }),
      ).toBe(1);
    } finally {
      await prisma.notification.deleteMany({
        where: { userId: local.id, type: "chat", group: { path: ["chatId"], equals: chatId } },
      });
      await prisma.chat.deleteMany({ where: { id: chatId } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps a partner room's member count when its update's roster may have been cut", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/mc${Date.now()}`,
      name: "Big hall",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    const listing = () => prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
    try {
      await roomFrom(actorOf(PARTNER), group);
      // As its room list counts it.
      await prisma.remoteRoom.update({ where: { apId: group.id }, data: { memberCount: 1500 } });
      // Every name cut to nothing, as its host does before it leaves anyone out: applied, the count kept.
      const bare = [0, 1, 2].map((n) => ({
        id: person(PARTNER, `P${n}`).id,
        name: "",
        preferredUsername: null,
        icon: null,
      }));
      await roomFrom(actorOf(PARTNER), {
        ...group,
        name: "Cut",
        members: bare,
        updated: new Date(Date.now() - 40_000),
      });
      expect(await listing()).toMatchObject({ name: "Cut", memberCount: 1500 });
      // As many as a partner takes.
      const most = Array.from({ length: MAX_GROUP_MEMBERS }, (_, n) => person(PARTNER, `M${n}`));
      await roomFrom(actorOf(PARTNER), {
        ...group,
        name: "Full",
        members: most,
        updated: new Date(Date.now() - 20_000),
      });
      expect(await listing()).toMatchObject({ name: "Full", memberCount: 1500 });
      // Sent whole: as many as it names.
      await roomFrom(actorOf(PARTNER), {
        ...group,
        members: [person(PARTNER, "Ruta"), person(PARTNER, "Tomas")],
        updated: new Date(),
      });
      expect(await listing()).toMatchObject({ name: "Big hall", memberCount: 2 });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps no message from a partner's person taken out of a room hosted here while it was being kept", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Taken out", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const said = note({ to: [room], context: room, text: "Still in?" });
    // An admin's edit taking Rūta out, under the room's lock, not saved yet as her message is kept.
    const removing = holdOpen(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`;
      await tx.chatRemoteMember.deleteMany({ where: { chatId: roomId, personId: rutaId } });
    });
    let arriving: Promise<unknown> = Promise.resolve(null);
    try {
      const placed = await placeNote(actorOf(PARTNER), said, false);
      expect(placed).toMatchObject({ chatId: roomId, hostedHere: true });
      await removing.held;
      arriving = messageArrived({ ...placed!, peerId: placed!.peer.id }).then(
        () => null,
        (err: unknown) => err,
      );
      await removing.waitedOn();
      expect(await removing.done()).toBeNull();
      expect(await arriving).toBeNull();
      expect(await prisma.chatMessage.count({ where: { apId: said.id } })).toBe(0);
    } finally {
      await removing.done();
      await arriving;
      await prisma.chat.deleteMany({ where: { id: roomId } });
    }
  });

  it("sends on no model its sender stopped sharing while their message waited for the room's lock", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Withdrawn meanwhile", is_public: false, remote_member_ids: [rutaId] });
    const roomId = created.body.id;
    const name = `Shared for now ${Date.now()}`;
    let collectionId: string | null = null;
    let printId: string | null = null;
    let release: () => Promise<unknown> = async () => null;
    let posting: Promise<unknown> = Promise.resolve(null);
    try {
      const print = await prisma.print.create({ data: { userId: admin.id, name, nameNormalized: name.toLowerCase() } });
      printId = print.id;
      collectionId = (
        await prisma.collection.create({
          data: {
            userId: admin.id,
            name,
            nameNormalized: name.toLowerCase(),
            visibility: "PUBLIC",
            items: { create: [{ printId: print.id }] },
          },
        })
      ).id;
      // The room held, as a partner's person coming in holds it while their history is queued.
      const joining = holdOpen((tx) => tx.$queryRaw`SELECT 1 FROM "Chat" WHERE id = ${roomId} FOR UPDATE`);
      release = joining.done;
      await joining.held;
      posting = request(app)
        .post(`/api/chats/${roomId}/messages`)
        .set(auth(admin))
        .send({ body: "Have a look", print_ids: [print.id] })
        .then(
          (res) => ({ status: res.status, code: res.body.code }),
          (err: unknown) => err,
        );
      await joining.waitedOn();
      // No longer shared on Explore, while the message waits.
      await prisma.collection.update({ where: { id: collectionId }, data: { visibility: "PRIVATE" } });
      expect(await joining.done()).toBeNull();
      expect(await posting).toEqual({ status: 400, code: "not_shared_model" });
      expect(await prisma.chatMessage.count({ where: { chatId: roomId, body: "Have a look" } })).toBe(0);
    } finally {
      await release();
      await posting;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
      if (collectionId) await prisma.collection.delete({ where: { id: collectionId } });
      if (printId) await prisma.print.delete({ where: { id: printId } });
    }
  });

  it("refuses partners' people added by an edit as connected instances are turned off at the same moment", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Turned off", is_public: false });
    const roomId = created.body.id;
    // An admin turning connected instances off, not saved yet when the edit adding Rūta checks.
    const turningOff = holdOpen(
      (tx) =>
        tx.$executeRaw`UPDATE "Setting" SET value = jsonb_set(value, '{enabled}', 'false') WHERE key = 'federation'`,
    );
    let editing: Promise<unknown> = Promise.resolve(0);
    try {
      await turningOff.held;
      editing = request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ add_remote_member_ids: [rutaId] })
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await turningOff.waitedOn();
      expect(await turningOff.done()).toBeNull();
      // It waited, and saw them off.
      expect(await editing).toBe(409);
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId } })).toBe(0);
    } finally {
      await turningOff.done();
      await editing;
      clearFederationSettingsCache();
      await updateFederationSettings({ enabled: true });
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("shows a model of this instance's that a room's history brings back only to who may read it here", async () => {
    const linas = { id: localActor(), name: "Linas", preferredUsername: null, icon: null };
    const boss = { id: `${ORIGIN}/api/ap/actors/${admin.id}`, name: "Admin", preferredUsername: null, icon: null };
    const group = {
      id: `${PARTNER}/api/ap/rooms/m${Date.now()}`,
      name: "Back home",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), linas, boss],
      public: false,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    let printId: string | null = null;
    try {
      const print = await prisma.print.create({
        data: { userId: local.id, name: "Spool holder", nameNormalized: "spool holder" },
      });
      printId = print.id;
      const theirs = `${PARTNER}/api/ap/models/x2`;
      const earlier = note({
        to: [group.id],
        context: group.id,
        text: "Mine",
        published: new Date(Date.now() - 60_000),
        attachments: [
          { href: `${ORIGIN}/api/ap/models/${print.id}`, name: "Spool holder" },
          { href: theirs, name: "Theirs" },
        ],
      });
      const placed = await placeNote(actorOf(PARTNER), earlier, true, true);
      await messageArrived({ ...placed!, peerId: placed!.peer.id, hostedHere: false, earlier: true });
      const kept = await prisma.chatMessage.findUniqueOrThrow({
        where: { apId: earlier.id },
        include: { attachments: { orderBy: { position: "asc" } } },
      });
      // Kept as links: a partner's message shares nothing of this instance's with who reads the room.
      expect(kept.attachments.map((item) => [item.printId, item.remoteModelApId])).toEqual([
        [null, `${ORIGIN}/api/ap/models/${print.id}`],
        [null, theirs],
      ]);
      expect(await prisma.print.count({ where: { AND: [{ id: print.id }, await readablePrintWhere(admin.id)] } })).toBe(
        0,
      );
      // Its owner sees it as theirs; someone else in the room, who may not read it, sees no model.
      const modelsFor = async (account: Account) =>
        (await request(app).get(`/api/chats/${chatId}/messages`).set(auth(account))).body.messages
          .find((message: { body: string }) => message.body === "Mine")
          .attachments.map((item: { model: { id: string; remote: boolean } | null }) =>
            item.model ? { id: item.model.id, remote: item.model.remote } : null,
          );
      expect(await modelsFor(local)).toEqual([{ id: print.id, remote: false }, null]);
      expect(await modelsFor(admin)).toEqual([null, null]);
    } finally {
      await prisma.chat.deleteMany({ where: { id: chatId } });
      if (printId) await prisma.print.delete({ where: { id: printId } });
    }
  });

  it("changes a room's members by an edit when another made it private just before", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Closing up", is_public: true });
    const roomId = created.body.id;
    // Another admin's edit making it private, saved after this one read it as public.
    const making = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: false } }));
    let editing: Promise<unknown> = Promise.resolve(0);
    try {
      await making.held;
      editing = request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ add_member_ids: [local.id] })
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await making.waitedOn();
      expect(await making.done()).toBeNull();
      expect(await editing).toBe(200);
      expect(await prisma.chatMember.count({ where: { chatId: roomId, userId: local.id } })).toBe(1);
    } finally {
      await making.done();
      await editing;
      await prisma.chat.deleteMany({ where: { id: roomId } });
    }
  });

  it("joins a partner's room by its copy here, for someone not in it, while it's listed", async () => {
    const adminActor = {
      id: `${ORIGIN}/api/ap/actors/${admin.id}`,
      name: "ChatAdmin",
      preferredUsername: null,
      icon: null,
    };
    const group = {
      id: `${PARTNER}/api/ap/rooms/c${Date.now()}`,
      name: "By its copy",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta"), adminActor],
      public: true,
    };
    const chatId = (await roomFrom(actorOf(PARTNER), group))!.chatId;
    try {
      const joined = await request(app).post(`/api/chats/${chatId}/join`).set(auth(local));
      expect(joined.status).toBe(200);
      expect(joined.body).toMatchObject({ id: chatId, joined: true });
      expect(
        (await deliveries(PARTNER)).some(
          (item) => item.type === "Add" && item.target === group.id && item.object.id === localActor(),
        ),
      ).toBe(true);
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("doesn't join a partner's room unlisted while the join is under way", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/u${Date.now()}`,
      name: "Unlisted soon",
      summary: null,
      updated: new Date(Date.now() - 60_000),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      const unlisting = holdOpen((tx) =>
        tx.remoteRoom.update({ where: { id: listing.id }, data: { listed: false, hostUpdatedAt: new Date() } }),
      );
      let joining: Promise<unknown> = Promise.resolve(0);
      try {
        await unlisting.held;
        joining = request(app)
          .post(`/api/chats/partner-rooms/${listing.id}/join`)
          .set(auth(local))
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await unlisting.waitedOn();
        expect(await unlisting.done()).toBeNull();
        expect(await joining).toBe(404);
        expect(await prisma.chat.count({ where: { remoteApId: group.id } })).toBe(0);
      } finally {
        await unlisting.done();
        await joining;
        await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
        await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
      }
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("keeps a room a partner withdrew before it was listed here out of a listing read before", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const closed = `${PARTNER}/api/ap/rooms/pc${Date.now()}`;
    const gone = `${PARTNER}/api/ap/rooms/pg${Date.now()}`;
    // Each by its host's clock, apart: the read from before, then the withdrawal, then a reopening after it.
    const withdrawn = Date.now() - 10_000;
    try {
      await roomFrom(actorOf(PARTNER), {
        id: closed,
        name: "Closed",
        summary: null,
        members: [],
        public: false,
        updated: new Date(withdrawn),
      });
      await deletionFrom(actorOf(PARTNER), gone);
      await readListedRooms(peer, async () => ({
        updated: new Date(withdrawn - 30_000).toISOString(),
        orderedItems: [
          { id: closed, type: "Group", name: "Closed" },
          { id: gone, type: "Group", name: "Gone" },
        ],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: closed } })).toMatchObject({ listed: false });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: gone } })).toMatchObject({ listed: false });
      // Made public again later: listed.
      await roomFrom(actorOf(PARTNER), {
        id: closed,
        name: "Closed",
        summary: null,
        members: [],
        public: true,
        updated: new Date(withdrawn + 5_000),
      });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: closed } })).toMatchObject({ listed: true });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [closed, gone] } } });
    }
  });

  it("tells partners a room stopped being public when another edit made it so just before", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Flip flop", is_public: false });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    // Another admin's edit making it public, saved after this one read it.
    const publishing = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: true } }));
    let closing: Promise<unknown> = Promise.resolve(0);
    try {
      await publishing.held;
      closing = request(app)
        .patch(`/api/chats/rooms/${roomId}`)
        .set(auth(admin))
        .send({ is_public: false })
        .then(
          (res) => res.status,
          (err: unknown) => err,
        );
      await publishing.waitedOn();
      expect(await publishing.done()).toBeNull();
      expect(await closing).toBe(200);
      // Told, as one no longer public.
      const last = (await updatesOf(OTHER, room)).at(-1);
      expect(last).toBeDefined();
      expect(last!.object.to).toBeUndefined();
    } finally {
      await publishing.done();
      await closing;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("dates its rooms before a change it can't see yet, so a room made public meanwhile stays listed", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Opening soon", is_public: false });
    const roomId = created.body.id;
    let updated!: Date;
    const id = `${PARTNER}/api/ap/rooms/o${Date.now()}`;
    // Made public, its update dated, not saved yet.
    const publishing = holdOpen(async (tx) => {
      await tx.chat.update({ where: { id: roomId }, data: { isPublic: true } });
      updated = new Date();
    });
    try {
      await publishing.held;
      // Read a moment after.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const readAt = Date.now();
      const listing = (await publicRooms()) as { updated: string; orderedItems: { id: string }[] };
      // Dated back past the longest a room's change may stay open (withPartners' 30 s), not only past this one.
      expect(Date.parse(listing.updated)).toBeLessThanOrEqual(readAt - 30_000);
      expect(listing.orderedItems.map((item) => item.id)).not.toContain(`${ORIGIN}/api/ap/rooms/${roomId}`);
      // On a partner: the update first, then this read, which doesn't take the room away.
      const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
      await roomFrom(actorOf(PARTNER), { id, name: "Opening soon", summary: null, members: [], public: true, updated });
      await readListedRooms(peer, async () => ({ updated: listing.updated, totalItems: 0, orderedItems: [] }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: true });
      expect(await publishing.done()).toBeNull();
    } finally {
      await publishing.done();
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("refuses a join that comes while the room is being made private", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Quiet room", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const tomas = person(OTHER, "Tomas");
    const joining = (await joiningFrom(actorOf(OTHER), tomas, room))!;
    // An admin's change under way: made private, not saved yet.
    const making = holdOpen((tx) => tx.chat.update({ where: { id: roomId }, data: { isPublic: false } }));
    let asking: Promise<unknown> = Promise.resolve(null);
    try {
      await making.held;
      asking = joinAskedThere({ ...joining, person: tomas, room }).then(
        () => null,
        (err: unknown) => err,
      );
      await making.waitedOn();
      expect(await making.done()).toBeNull();
      expect(await asking).toBeNull();
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: tomasId } })).toBe(0);
      // And his instance told so, or his join would wait there for an answer.
      const refused = (await deliveries(OTHER)).find(
        (item) => item.type === "Reject" && item.object.object === tomas.id && item.object.target === room,
      );
      expect(refused?.object.type).toBe("Add");
    } finally {
      await making.done();
      await asking;
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("doesn't add someone from a partner being blocked", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Open bench", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    const tomas = person(OTHER, "Tomas");
    const joining = (await joiningFrom(actorOf(OTHER), tomas, room))!;
    // A block under way: not saved yet when the join starts.
    const block = holdOpen((tx) => tx.peer.update({ where: { id: otherId }, data: { status: "BLOCKED" } }));
    let asking: Promise<unknown> = Promise.resolve(null);
    try {
      await block.held;
      asking = joinAskedThere({ ...joining, person: tomas, room }).then(
        () => null,
        (err: unknown) => err,
      );
      await block.waitedOn();
      expect(await block.done()).toBeNull();
      expect(await asking).toBeNull();
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: tomasId } })).toBe(0);
    } finally {
      await block.done();
      await asking;
      await prisma.peer.update({ where: { id: otherId }, data: { status: "ACTIVE" } });
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("has a paused partner send a join again, and takes it once it's resumed", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Paused bench", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      const tomas = person(OTHER, "Tomas");
      // Paused here already as its Add gets past the inbox's door.
      await prisma.peer.update({ where: { id: otherId }, data: { status: "PAUSED" } });
      try {
        const paused = await joiningFrom(actorOf(OTHER), tomas, room);
        expect(paused).not.toBeNull();
        await expect(joinAskedThere({ ...paused!, person: tomas, room })).rejects.toBeInstanceOf(RetryLater);
        expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: tomasId } })).toBe(0);
      } finally {
        await prisma.peer.update({ where: { id: otherId }, data: { status: "ACTIVE" } });
      }
      // Sent again once it's resumed: in.
      const joining = (await joiningFrom(actorOf(OTHER), tomas, room))!;
      await joinAskedThere({ ...joining, person: tomas, room });
      expect(await prisma.chatRemoteMember.count({ where: { chatId: roomId, personId: tomasId } })).toBe(1);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("tells partners of a public room made private or deleted while connected instances are off", async () => {
    // Each room as soon as it's made, so it goes whatever fails.
    const made: string[] = [];
    await updateFederationSettings({ enabled: false });
    try {
      const make = async (name: string) => {
        const created = await request(app).post("/api/chats/rooms").set(auth(admin)).send({ name, is_public: true });
        expect(created.status).toBe(200);
        made.push(created.body.id as string);
        return created.body.id as string;
      };
      const closing = await make("Closing soon");
      const going = await make("Going away");
      expect(
        (await request(app).patch(`/api/chats/rooms/${closing}`).set(auth(admin)).send({ is_public: false })).status,
      ).toBe(200);
      expect((await request(app).delete(`/api/chats/rooms/${going}`).set(auth(admin))).status).toBe(200);
      const closed = `${ORIGIN}/api/ap/rooms/${closing}`;
      const gone = `${ORIGIN}/api/ap/rooms/${going}`;
      for (const origin of [PARTNER, OTHER]) {
        expect((await updatesOf(origin, closed)).map((item) => item.object.to)).toEqual([[PUBLIC], undefined]);
        expect(
          (await deliveries(origin)).some((item) => item.type === "Delete" && (item.object as unknown) === gone),
        ).toBe(true);
      }
    } finally {
      try {
        await prisma.chat.deleteMany({ where: { id: { in: made } } });
      } finally {
        await updateFederationSettings({ enabled: true });
      }
    }
  });

  it("reads the rooms a partner lists, keeping only its own and dropping what it no longer lists", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const stale = `${PARTNER}/api/ap/rooms/stale${Date.now()}`;
    await prisma.remoteRoom.create({
      data: { peerId: partnerId, apId: stale, name: "Stale", hostUpdatedAt: new Date(Date.now() - 60_000) },
    });
    const listedId = `${PARTNER}/api/ap/rooms/l${Date.now()}`;
    // A room's address as rooms go, on another instance: only its origin keeps it out.
    const foreign = `${OTHER}/api/ap/rooms/xforeign${Date.now()}`;
    try {
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        orderedItems: [
          { id: listedId, type: "Group", name: "Filament deals", "thingport:memberCount": 7 },
          { id: foreign, type: "Group", name: "Not theirs" },
        ],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: listedId } })).toMatchObject({
        name: "Filament deals",
        memberCount: 7,
      });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: stale } })).toMatchObject({ listed: false });
      expect(await prisma.remoteRoom.count({ where: { apId: foreign } })).toBe(0);
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [stale, listedId, foreign] } } });
    }
  });

  it("keeps a room a partner stopped listing unlisted against a listing read before, a day long", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const at = (ago: number) => new Date(Date.now() - ago);
    const id = `${PARTNER}/api/ap/rooms/w${Date.now()}`;
    const dropped = `${id}d`;
    const group = { id, name: "Lathe work", summary: null, members: [], public: true, updated: at(60_000) };
    const old = `${PARTNER}/api/ap/rooms/old${Date.now()}`;
    try {
      await roomFrom(actorOf(PARTNER), group);
      await roomFrom(actorOf(PARTNER), { ...group, id: dropped, name: "Lathe tips" });
      // One made private there, the other left out of the whole list it read then.
      await roomFrom(actorOf(PARTNER), { ...group, public: false, updated: at(20_000) });
      await readListedRooms(peer, async () => ({ updated: at(20_000).toISOString(), totalItems: 0, orderedItems: [] }));
      const listing = (ago: number) => async () => ({
        updated: at(ago).toISOString(),
        orderedItems: [
          { id, type: "Group", name: "Lathe work" },
          { id: dropped, type: "Group", name: "Lathe tips" },
        ],
      });
      const names = async () =>
        (await request(app).get("/api/chats/partner-rooms").set(auth(local))).body.rooms
          .map((room: { name: string }) => room.name)
          .filter((name: string) => name.startsWith("Lathe"))
          .toSorted();
      // Read before then: both stay unlisted. Read after: listed again.
      await readListedRooms(peer, listing(40_000));
      expect(await names()).toEqual([]);
      await readListedRooms(peer, listing(0));
      expect(await names()).toEqual(["Lathe tips", "Lathe work"]);

      // Unlisted for over a day: forgotten.
      await prisma.remoteRoom.create({
        data: { peerId: partnerId, apId: old, name: "Old", listed: false, hostUpdatedAt: at(2 * 86_400_000) },
      });
      await readListedRooms(peer, listing(0));
      expect(await prisma.remoteRoom.count({ where: { apId: old } })).toBe(0);
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [id, dropped, old] } } });
    }
  });

  it("keeps a room its host deleted unlisted against a listing read before, whatever its clock, a day long", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const id = `${PARTNER}/api/ap/rooms/d${Date.now()}`;
    const group = { id, name: "Gone soon", summary: null, members: [], public: true };
    try {
      await roomFrom(actorOf(PARTNER), { ...group, updated: new Date(Date.now() - 60_000) });
      await deletionFrom(actorOf(PARTNER), id);
      // Its rooms, read before it went and coming after, dated by a host clock a minute ahead of this one.
      const listing = async () => ({
        updated: new Date(Date.now() + 60_000).toISOString(),
        orderedItems: [{ id, type: "Group", name: "Gone soon" }],
      });
      await readListedRooms(peer, listing);
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: false });
      await roomFrom(actorOf(PARTNER), { ...group, updated: new Date(Date.now() + 60_000) });
      expect(await prisma.remoteRoom.findUnique({ where: { apId: id } })).toMatchObject({ listed: false });

      // Gone for over a day: forgotten.
      await prisma.remoteRoom.update({ where: { apId: id }, data: { goneAt: new Date(Date.now() - 2 * 86_400_000) } });
      await readListedRooms(peer, async () => ({ updated: new Date().toISOString(), orderedItems: [] }));
      expect(await prisma.remoteRoom.count({ where: { apId: id } })).toBe(0);
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });

  it("unlists nothing by a listing cut short", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const kept = `${PARTNER}/api/ap/rooms/k${Date.now()}`;
    const oldest = `${PARTNER}/api/ap/rooms/first${Date.now()}`;
    try {
      await prisma.remoteRoom.create({
        data: { peerId: partnerId, apId: kept, name: "Newest", hostUpdatedAt: new Date(Date.now() - 60_000) },
      });
      // It has more than it sent: the one missing may be past where it stopped.
      await readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        totalItems: 2,
        orderedItems: [{ id: oldest, type: "Group", name: "Oldest" }],
      }));
      expect(await prisma.remoteRoom.findUnique({ where: { apId: kept } })).toMatchObject({ listed: true });
      // What it did send is kept all the same.
      expect(await prisma.remoteRoom.findUnique({ where: { apId: oldest } })).toMatchObject({
        name: "Oldest",
        listed: true,
      });
    } finally {
      await prisma.remoteRoom.deleteMany({ where: { apId: { in: [kept, oldest] } } });
    }
  });

  it("tells partners when someone here joins or leaves a public room, for its member count", async () => {
    const created = await request(app)
      .post("/api/chats/rooms")
      .set(auth(admin))
      .send({ name: "Drop in", is_public: true });
    const roomId = created.body.id;
    const room = `${ORIGIN}/api/ap/rooms/${roomId}`;
    try {
      const members = async () =>
        ((await updatesOf(OTHER, room)).at(-1)!.object.attachment as { id: string }[]).map((member) => member.id);
      expect((await request(app).post(`/api/chats/${roomId}/join`).set(auth(local))).status).toBe(200);
      expect(await members()).toContain(localActor());
      expect((await request(app).post(`/api/chats/${roomId}/leave`).set(auth(local))).status).toBe(200);
      // Still public, with who's still in it.
      const left = (await updatesOf(OTHER, room)).at(-1)!.object;
      expect(left.to).toEqual([PUBLIC]);
      expect((left.attachment as { id: string }[]).map((member) => member.id)).toEqual([
        `${ORIGIN}/api/ap/actors/${admin.id}`,
      ]);
    } finally {
      await request(app).delete(`/api/chats/rooms/${roomId}`).set(auth(admin));
    }
  });

  it("doesn't join a partner's room once the partner is blocked", async () => {
    const group = {
      id: `${PARTNER}/api/ap/rooms/j${Date.now()}`,
      name: "Blocked soon",
      summary: null,
      updated: new Date(),
      members: [person(PARTNER, "Ruta")],
      public: true,
    };
    try {
      await roomFrom(actorOf(PARTNER), group);
      const listing = await prisma.remoteRoom.findUniqueOrThrow({ where: { apId: group.id } });
      // A block under way: not saved yet when the join starts.
      const block = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "BLOCKED" } }));
      let answered: Promise<unknown> = Promise.resolve(0);
      try {
        await block.held;
        answered = request(app)
          .post(`/api/chats/partner-rooms/${listing.id}/join`)
          .set(auth(local))
          .then(
            (res) => res.status,
            (err: unknown) => err,
          );
        await block.waitedOn();
        expect(await block.done()).toBeNull();
        expect(await answered).toBe(404);
        expect(await prisma.chat.count({ where: { remoteApId: group.id } })).toBe(0);
      } finally {
        await block.done();
        await answered;
        await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
        await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
        await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
      }
    } finally {
      await prisma.chat.deleteMany({ where: { remoteApId: group.id } });
      await prisma.remoteRoom.deleteMany({ where: { apId: group.id } });
    }
  });

  it("writes no listings for a partner blocked while its rooms were being read", async () => {
    const peer = await prisma.peer.findUniqueOrThrow({ where: { id: partnerId } });
    const id = `${PARTNER}/api/ap/rooms/b${Date.now()}`;
    // A block under way, saved once the listings read with the partner as it was before wait on it.
    const block = holdOpen((tx) => tx.peer.update({ where: { id: partnerId }, data: { status: "BLOCKED" } }));
    let reading: Promise<unknown> = Promise.resolve(null);
    try {
      await block.held;
      reading = readListedRooms(peer, async () => ({
        updated: new Date().toISOString(),
        orderedItems: [{ id, type: "Group", name: "Too late" }],
      })).then(
        () => null,
        (err: unknown) => err,
      );
      await block.waitedOn();
      expect(await block.done()).toBeNull();
      expect(await reading).toBeNull();
      expect(await prisma.remoteRoom.count({ where: { apId: id } })).toBe(0);
    } finally {
      await block.done();
      await reading;
      await prisma.peer.update({ where: { id: partnerId }, data: { status: "ACTIVE" } });
      await prisma.remoteRoom.deleteMany({ where: { apId: id } });
    }
  });
});
