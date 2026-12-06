import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { getSocialSettings, setSocialSettings, setToolsAccess } from "../src/services/settingsService";
import { lentPrintIds } from "../src/services/toolLending";
import { setToolsRepoForTest, toolFetchSettled } from "../src/services/toolsService";

// A print queue's requests: a writer lets the people their entries reach move them (helpers), and an entry lends the
// writer's own model to those people while social features are on.

const app = createApp();
const stamp = Date.now();
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const SCRIPT = "export default function mount({ root }) { root.textContent = 'hi'; }";
const STL =
  "solid p\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid p\n";

type Person = { token: string; id: string };
let admin: Person;
let mum: Person;
let dad: Person;
let son: Person;
let repo: string;
let toolId: string;
let socialBefore: boolean;

async function register(name: string): Promise<Person> {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: name, email: `helpers-${name}-${stamp}@example.com`, password: "password123" });
  return { token: res.body.token as string, id: res.body.user.id as string };
}

async function upload(person: Person, name: string): Promise<string> {
  const res = await request(app).post("/api/upload").set(auth(person.token)).attach("files", Buffer.from(STL), name);
  return res.body.prints[0].id as string;
}

/** The queue tool as the repository would hold it; `shared` as its metadata says. */
function writeRepo(shared: object | null = { helpers: true, lendModels: true }) {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.mkdirSync(path.join(repo, "queue", "locales"), { recursive: true });
  fs.writeFileSync(path.join(repo, "index.json"), JSON.stringify({ tools: ["queue"] }));
  fs.writeFileSync(
    path.join(repo, "queue", "tool.json"),
    JSON.stringify({ name: "Queue", author: "Tests", locales: ["en"], ...(shared ? { shared } : {}) }),
  );
  fs.writeFileSync(path.join(repo, "queue", "tool.js"), SCRIPT);
  fs.writeFileSync(
    path.join(repo, "queue", "locales", "en.json"),
    JSON.stringify({
      "notify.printed": "{who} printed {name}",
      "notify.copies.one": "{who} printed {count} copy",
      "notify.copies.other": "{who} printed {count} copies",
    }),
  );
  // Read afresh: the repository's files are cached between reads.
  setToolsRepoForTest({ dir: repo });
}

async function install(): Promise<string> {
  const res = await request(app).post("/api/admin/tools/queue/install").set(auth(admin.token));
  expect(res.status).toBe(200);
  await toolFetchSettled(res.body.id);
  return res.body.id as string;
}

const share = (person: Person, key: string, body: object) =>
  request(app).put(`/api/tools/${toolId}/shared/${key}`).set(auth(person.token)).send(body);
const list = async (person: Person) =>
  (await request(app).get(`/api/tools/${toolId}/shared`).set(auth(person.token))).body.entries as {
    key: string;
    value: unknown;
    mine: boolean;
    editable: boolean;
    model_id: string | null;
    user: { id: string };
  }[];
const audience = (person: Person, body: object) =>
  request(app).put(`/api/tools/${toolId}/audience`).set(auth(person.token)).send(body);
const replace = (person: Person, body: object) =>
  request(app).post(`/api/tools/${toolId}/replace-entry`).set(auth(person.token)).send(body);
const readModel = (person: Person, id: string) => request(app).get(`/api/print/${id}`).set(auth(person.token));

beforeAll(async () => {
  admin = await register("admin");
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
  admin.token = (
    await request(app)
      .post("/api/login")
      .send({ email: `helpers-admin-${stamp}@example.com`, password: "password123" })
  ).body.token;
  mum = await register("mum");
  dad = await register("dad");
  son = await register("son");
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-helpers-"));
  setToolsRepoForTest({ dir: repo });
  await setToolsAccess({ audience: "everyone", userIds: [], userTools: false });
  socialBefore = (await getSocialSettings()).enabled;
  await setSocialSettings({ enabled: true });
});

afterEach(async () => {
  await setSocialSettings({ enabled: true });
  await request(app).delete("/api/admin/tools/queue").set(auth(admin.token));
});

afterAll(async () => {
  await setSocialSettings({ enabled: socialBefore });
  setToolsRepoForTest();
  fs.rmSync(repo, { recursive: true, force: true });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, mum.id, dad.id, son.id] } } });
});

describe("helpers", () => {
  it("lets the people a writer's entries reach move them once allowed, never remove them or give them another model", async () => {
    writeRepo();
    toolId = await install();
    const model = await upload(mum, "helpers-request.stl");
    const other = await upload(mum, "helpers-other.stl");
    const job = { status: "queued", name: "Bracket" };
    expect((await share(mum, "job:1", { value: job, model })).status).toBe(204);
    const theirs = { key: "job:1", store: "shared", value: job };
    const printing = { ...theirs, value: { ...job, status: "printing" } };

    // Not until she says so.
    expect(await list(dad)).toMatchObject([{ key: "job:1", mine: false, editable: false }]);
    expect((await replace(dad, { previous: theirs, next: printing, owner: mum.id })).status).toBe(403);
    const before = await request(app).get(`/api/tools/${toolId}/audience`).set(auth(mum.token));
    expect(before.body).toMatchObject({ everyone: true, helpers: false, lends_models: true });

    const allowed = await audience(mum, { everyone: true, userIds: [], helpers: true });
    expect(allowed.body).toMatchObject({ everyone: true, helpers: true });
    expect(await list(dad)).toMatchObject([{ key: "job:1", editable: true }]);
    expect(await list(mum)).toMatchObject([{ key: "job:1", mine: true, editable: true }]);

    // Only over what was read: a stale read changes nothing.
    const stale = { ...theirs, value: { ...job, status: "printed" } };
    expect((await replace(dad, { previous: stale, next: printing, owner: mum.id })).status).toBe(409);
    expect((await replace(dad, { previous: theirs, next: printing, owner: mum.id })).status).toBe(204);
    const after = await prisma.toolSharedData.findMany({ where: { toolId } });
    expect(after.map((row) => [row.userId, row.key, row.value, row.printId])).toEqual([
      [mum.id, "job:1", printing.value, model],
    ]);

    // A value only: not removed, moved under another key or to storage, nor about another model.
    expect((await replace(dad, { previous: printing, next: null, owner: mum.id })).status).toBe(400);
    expect(
      (await replace(dad, { previous: printing, next: { ...printing, key: "job:2" }, owner: mum.id })).status,
    ).toBe(400);
    expect(
      (await replace(dad, { previous: printing, next: { ...printing, store: "storage" }, owner: mum.id })).status,
    ).toBe(400);
    expect(
      (await replace(dad, { previous: printing, next: { ...printing, model: other }, owner: mum.id })).status,
    ).toBe(400);
    expect((await request(app).delete(`/api/tools/${toolId}/shared/job:1`).set(auth(dad.token))).status).toBe(204);
    expect(await prisma.toolSharedData.count({ where: { toolId, userId: mum.id } })).toBe(1);

    // Kept to her son, her entries no longer reach Dad, nor does his help.
    await audience(mum, { everyone: false, userIds: [son.id], helpers: true });
    expect(await list(dad)).toEqual([]);
    expect((await replace(dad, { previous: printing, next: theirs, owner: mum.id })).status).toBe(403);
    expect(await list(son)).toMatchObject([{ editable: true }]);
    // And taken back: nobody helps.
    await audience(mum, { everyone: false, userIds: [son.id], helpers: false });
    expect(await list(son)).toMatchObject([{ editable: false }]);
  });

  it("tells the writer in the tool's words, with the helper's own name, and only for a change that's kept", async () => {
    writeRepo();
    toolId = await install();
    const model = await upload(mum, "helpers-notify.stl");
    const job = { status: "printing", name: "Bracket" };
    await share(mum, "job:1", { value: job, model });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    const notify = { key: "notify.printed", values: { name: "Bracket", who: "Someone else" }, tone: "success" };
    const previous = { key: "job:1", store: "shared", value: job };
    const next = { ...previous, value: { ...job, status: "printed" } };

    expect((await replace(dad, { previous: next, next, owner: mum.id, notify })).status).toBe(409);
    expect(await prisma.notification.count({ where: { userId: mum.id, type: "tool" } })).toBe(0);

    expect((await replace(dad, { previous, next, owner: mum.id, notify })).status).toBe(204);
    const told = await prisma.notification.findMany({ where: { userId: mum.id, type: "tool" } });
    expect(told).toHaveLength(1);
    expect(told[0].title).toBe("dad printed Bracket");
    expect(told[0].message).toEqual({
      key: "tool",
      values: { name: "Bracket", who: "dad", toolId, toolKey: "notify.printed", tone: "success" },
    });
    expect(told[0].internalPath).toBe(`/tools?open=${toolId}&model=${model}`);
    // A notification is for someone else's entry: one's own change tells nobody.
    await share(dad, "job:mine", { value: job });
    const mine = { key: "job:mine", store: "shared", value: job };
    expect((await replace(dad, { previous: mine, next: { ...mine, value: next.value }, notify })).status).toBe(204);
    expect(await prisma.notification.count({ where: { userId: dad.id, type: "tool" } })).toBe(0);
  });

  it("colours a notification by the tool's tone only, never by one of its values", async () => {
    writeRepo();
    toolId = await install();
    const job = { status: "printing", name: "Clip" };
    await share(mum, "job:2", { value: job });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    const previous = { key: "job:2", store: "shared", value: job };
    const next = { ...previous, value: { ...job, status: "printed" } };
    const notify = { key: "notify.printed", values: { name: "Clip", tone: "constructor" } };
    expect((await replace(dad, { previous, next, owner: mum.id, notify })).status).toBe(204);
    const told = await prisma.notification.findFirst({
      where: { userId: mum.id, type: "tool" },
      orderBy: { createdAt: "desc" },
    });
    expect(told?.message).toEqual({
      key: "tool",
      values: { name: "Clip", who: "dad", toolId, toolKey: "notify.printed" },
    });
  });

  it("titles a notification by its key where the tool has no such label, even a name every object has", async () => {
    writeRepo();
    toolId = await install();
    const job = { status: "printing", name: "Peg" };
    await share(mum, "job:3", { value: job });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    const previous = { key: "job:3", store: "shared", value: job };
    const next = { ...previous, value: { ...job, status: "printed" } };
    expect((await replace(dad, { previous, next, owner: mum.id, notify: { key: "constructor" } })).status).toBe(204);
    const told = await prisma.notification.findFirst({
      where: { userId: mum.id, type: "tool" },
      orderBy: { createdAt: "desc" },
    });
    expect(told?.title).toBe("constructor");
  });

  it("keeps a title from the tool's English plural form for a count", async () => {
    writeRepo();
    toolId = await install();
    const job = { status: "printing", name: "Peg" };
    await share(mum, "job:6", { value: job });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    const one = { ...job, status: "printed", count: 1 };
    const two = { ...one, count: 2 };
    const at = (value: object) => ({ key: "job:6", store: "shared", value });
    const notify = (count: number) => ({ key: "notify.copies", values: { count } });
    expect((await replace(dad, { previous: at(job), next: at(one), owner: mum.id, notify: notify(1) })).status).toBe(
      204,
    );
    expect((await replace(dad, { previous: at(one), next: at(two), owner: mum.id, notify: notify(2) })).status).toBe(
      204,
    );
    const told = await prisma.notification.findMany({
      where: { userId: mum.id, type: "tool" },
      orderBy: { createdAt: "desc" },
      take: 2,
    });
    // Made a moment apart, so they may share a time: compared in any order.
    expect(told.map((each) => each.title).toSorted()).toEqual(["dad printed 1 copy", "dad printed 2 copies"]);
  });

  it("counts a helper's change against the writer's space, and says whose space is full", async () => {
    writeRepo();
    toolId = await install();
    const big = "x".repeat(262_000);
    for (let i = 0; i < 20; i += 1) await share(mum, `big:${i}`, { value: big });
    const job = { status: "waiting" };
    await share(mum, "job:4", { value: job });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    const previous = { key: "job:4", store: "shared", value: job };
    const next = { ...previous, value: { status: "printing", note: big } };
    const refused = await replace(dad, { previous, next, owner: mum.id });
    expect(refused.status).toBe(413);
    expect(refused.body.detail).toBe("Their entries in this tool already fill the 5 MB it shares for them");
  });

  it("compares lending with what was read: a writer who stopped it meanwhile isn't overruled", async () => {
    writeRepo();
    toolId = await install();
    const model = await upload(mum, "helpers-lend.stl");
    const job = { status: "printing", name: "Hook" };
    await share(mum, "job:5", { value: job, model, lend: true });
    await audience(mum, { everyone: true, userIds: [], helpers: true });
    expect((await list(dad)).find((entry) => entry.key === "job:5")).toMatchObject({ lend: true });
    // Mum stops lending it, keeping its value.
    await share(mum, "job:5", { value: job, model, lend: false });
    const previous = { key: "job:5", store: "shared", value: job, lend: true };
    const next = { ...previous, value: { ...job, status: "printed" } };
    expect((await replace(dad, { previous, next, owner: mum.id })).status).toBe(409);
    const kept = await prisma.toolSharedData.findFirst({ where: { toolId, userId: mum.id, key: "job:5" } });
    expect(kept?.lends).toBe(false);
    // Her own replace compares lending where it says what it read, and not where it doesn't, as before.
    expect((await replace(mum, { previous, next: { ...next, model } })).status).toBe(409);
    const unsaid = { key: "job:5", store: "shared", value: job };
    expect((await replace(mum, { previous: unsaid, next: { ...unsaid, model } })).status).toBe(204);
  });

  it("saves the helpers choice and whom entries reach together: a refused save changes neither", async () => {
    writeRepo();
    toolId = await install();
    await audience(mum, { everyone: true, userIds: [], helpers: false });
    const refused = await audience(mum, { everyone: false, userIds: [dad.id, "nobody-here"], helpers: true });
    expect(refused.status).toBe(400);
    expect(await prisma.toolHelpers.count({ where: { toolId, userId: mum.id } })).toBe(0);
    expect(await prisma.toolAudience.count({ where: { toolId, userId: mum.id } })).toBe(0);
  });

  it("is offered only by a repository tool whose metadata allows it", async () => {
    writeRepo(null);
    toolId = await install();
    await share(mum, "job:1", { value: { n: 1 } });
    const asked = await audience(mum, { everyone: true, userIds: [], helpers: true });
    expect(asked.body).toMatchObject({ helpers: null, lends_models: false });
    expect(await prisma.toolHelpers.count({ where: { toolId } })).toBe(0);
    expect(await list(dad)).toMatchObject([{ editable: false }]);
    const previous = { key: "job:1", store: "shared", value: { n: 1 } };
    expect((await replace(dad, { previous, next: { ...previous, value: { n: 2 } }, owner: mum.id })).status).toBe(403);
  });
});

describe("lending", () => {
  it("opens the writer's own model to the people their entries reach while it lends and social features are on", async () => {
    writeRepo();
    toolId = await install();
    const model = await upload(mum, "helpers-lent.stl");
    const job = { status: "queued", name: "Bracket" };
    expect((await readModel(dad, model)).status).toBe(404);

    // Lending in a tool with helpers is for the people she lets change hers.
    await share(mum, "job:1", { value: job, model, lend: true });
    expect((await readModel(dad, model)).status).toBe(404);
    expect((await audience(mum, { everyone: true, helpers: true })).status).toBe(200);
    expect((await readModel(dad, model)).status).toBe(200);
    expect((await readModel(son, model)).status).toBe(200);

    // Social features off: nobody sees anyone's models, lent or not.
    await setSocialSettings({ enabled: false });
    expect((await readModel(dad, model)).status).toBe(404);
    await setSocialSettings({ enabled: true });

    // Kept to her son: only he.
    await audience(mum, { everyone: false, userIds: [son.id] });
    expect((await readModel(dad, model)).status).toBe(404);
    expect((await readModel(son, model)).status).toBe(200);

    // Letting him only see her prints shuts it at once, though her entry still says it lends.
    await audience(mum, { everyone: false, userIds: [son.id], helpers: false });
    expect((await readModel(son, model)).status).toBe(404);
    expect((await prisma.toolSharedData.findFirstOrThrow({ where: { toolId, key: "job:1" } })).lends).toBe(true);
    await audience(mum, { everyone: false, userIds: [son.id], helpers: true });
    expect((await readModel(son, model)).status).toBe(200);

    // Printed, it lends no more.
    await share(mum, "job:1", { value: { ...job, status: "printed" }, model, lend: false });
    expect((await readModel(son, model)).status).toBe(404);
  });

  it("never lends someone else's model, nor in a tool that doesn't lend or is switched off", async () => {
    writeRepo();
    toolId = await install();
    const model = await upload(mum, "helpers-not-theirs.stl");
    // Dad's entry about Mum's model, as one he could once read: it lends him nothing to pass on, though he lets
    // people help.
    await prisma.toolSharedData.create({
      data: { toolId, userId: dad.id, key: "job:1", value: {}, size: 2, printId: model, lends: true },
    });
    await audience(dad, { everyone: true, helpers: true });
    expect(await lentPrintIds(son.id)).not.toContain(model);

    await prisma.toolSharedData.create({
      data: { toolId, userId: mum.id, key: "job:1", value: {}, size: 2, printId: model, lends: true },
    });
    expect(await lentPrintIds(son.id)).not.toContain(model);
    await audience(mum, { everyone: true, helpers: true });
    expect(await lentPrintIds(son.id)).toContain(model);
    // Her own entries don't lend her anything she hasn't got.
    expect(await lentPrintIds(mum.id)).not.toContain(model);

    await prisma.tool.update({ where: { id: toolId }, data: { enabled: false } });
    expect(await lentPrintIds(son.id)).not.toContain(model);
    await prisma.tool.update({ where: { id: toolId }, data: { enabled: true } });

    // Asked to lend by a tool that doesn't: kept as not lending.
    await request(app).delete("/api/admin/tools/queue").set(auth(admin.token));
    writeRepo(null);
    toolId = await install();
    await share(mum, "job:2", { value: {}, model, lend: true });
    expect((await prisma.toolSharedData.findFirstOrThrow({ where: { toolId, key: "job:2" } })).lends).toBe(false);
    expect((await readModel(dad, model)).status).toBe(404);
  });

  it("lends without anyone let help in a tool that offers no helpers", async () => {
    writeRepo({ lendModels: true });
    toolId = await install();
    const model = await upload(mum, "helpers-plain-lend.stl");
    await share(mum, "job:1", { value: { status: "queued" }, model, lend: true });
    expect((await readModel(dad, model)).status).toBe(200);
  });
});
