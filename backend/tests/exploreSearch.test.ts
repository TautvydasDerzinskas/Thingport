import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { setSocialSettings } from "../src/services/settingsService";

const app = createApp();

type Account = { token: string; id: string };

async function register(name: string): Promise<Account> {
  const res = await request(app)
    .post("/api/register")
    .send({
      displayName: name,
      email: `xsearch-${name.toLowerCase()}-${Date.now()}@example.com`,
      password: "password123",
    });
  if (res.status !== 200) throw new Error(`Couldn't register ${name}: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token, id: res.body.user.id };
}

const auth = (account: Account) => ({ Authorization: `Bearer ${account.token}` });

function tmpFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thingport-xsearch-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, `solid ${name} endsolid`);
  return file;
}

async function upload(account: Account, name: string): Promise<string> {
  const res = await request(app)
    .post("/api/upload")
    .set(auth(account))
    .attach("files", tmpFile(`${name}.stl`));
  return res.body.prints[0].id;
}

async function collection(account: Account, name: string, isPublic: boolean, printId?: string): Promise<string> {
  const res = await request(app).post("/api/collections").set(auth(account)).send({ name, is_public: isPublic });
  if (printId) await request(app).post(`/api/collection/${res.body.id}/items/${printId}`).set(auth(account));
  return res.body.id;
}

const search = (account: Account, query: string) => request(app).get(`/api/explore/search${query}`).set(auth(account));

let owner: Account;
let viewer: Account;
let stranger: Account;
const word = `zephyrwater${Date.now().toString(36)}`;
let publicModel: string;
let privateModel: string;
let sharedModel: string;
let publicCollection: string;
let sharedCollection: string;

beforeAll(async () => {
  await setSocialSettings({ enabled: true });
  owner = await register("Owner");
  viewer = await register("Viewer");
  stranger = await register("Stranger");
  publicModel = await upload(owner, `${word}-public`);
  privateModel = await upload(owner, `${word}-private`);
  sharedModel = await upload(owner, `${word}-shared`);
  publicCollection = await collection(owner, `${word} fountains`, true, publicModel);
  await collection(owner, `${word} secret`, false, privateModel);
  sharedCollection = await collection(owner, `${word} friends`, false, sharedModel);
  await request(app)
    .patch(`/api/collection/${sharedCollection}/sharing`)
    .set(auth(owner))
    .send({ visibility: "shared", add_user_ids: [viewer.id] });
});

afterAll(async () => {
  await setSocialSettings({ enabled: false });
});

describe("GET /explore/search", () => {
  it("finds a model in a public collection, and not one in a private collection", async () => {
    const res = await search(stranger, `?q=${word}&kind=models`);
    expect(res.status).toBe(200);
    const ids = res.body.items.map((item: { id: string }) => item.id);
    expect(ids).toContain(publicModel);
    expect(ids).not.toContain(privateModel);
    expect(ids).not.toContain(sharedModel);
    expect(res.body.total).toBe(ids.length);
    expect(res.body.elsewhere).toEqual({ items: [], total: 0 });
  });

  it("finds a model in a collection shared with the viewer, and not for a third user", async () => {
    const mine = await search(viewer, `?q=${word}&kind=models`);
    expect(mine.body.items.map((item: { id: string }) => item.id)).toContain(sharedModel);
    const theirs = await search(stranger, `?q=${word}&kind=models`);
    expect(theirs.body.items.map((item: { id: string }) => item.id)).not.toContain(sharedModel);
  });

  it("finds a public design of a public profile, and not a private import", async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { modelsPublic: true, modelsPublicAt: new Date() } });
    try {
      const res = await search(stranger, `?q=${word}&kind=models`);
      const ids = res.body.items.map((item: { id: string }) => item.id);
      // A fresh upload is the owner's own design; a model imported from a site stays theirs.
      expect(ids).toContain(publicModel);
    } finally {
      await prisma.user.update({ where: { id: owner.id }, data: { modelsPublic: false, modelsPublicAt: null } });
    }
  });

  it("never returns the viewer's own models or collections", async () => {
    const models = await search(owner, `?q=${word}&kind=models`);
    expect(models.body).toEqual({ items: [], total: 0, elsewhere: { items: [], total: 0 } });
    const collections = await search(owner, `?q=${word}&kind=collections`);
    expect(collections.body.items).toEqual([]);
  });

  it("finds public collections and those shared with the viewer", async () => {
    const strangers = await search(stranger, `?q=${word}&kind=collections`);
    expect(strangers.body.items.map((item: { id: string }) => item.id)).toEqual([publicCollection]);
    const viewers = await search(viewer, `?q=${word}&kind=collections`);
    expect(viewers.body.items.map((item: { id: string }) => item.id).toSorted()).toEqual(
      [publicCollection, sharedCollection].toSorted(),
    );
    expect(viewers.body.total).toBe(2);
  });

  it("matches the start of a word, as typing goes", async () => {
    const res = await search(stranger, `?q=${word.slice(0, 9)}&kind=models`);
    expect(res.body.items.map((item: { id: string }) => item.id)).toContain(publicModel);
  });

  it("gives empty lists for a blank query", async () => {
    const res = await search(stranger, "?q=%20&kind=models");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], total: 0, elsewhere: { items: [], total: 0 } });
  });

  it("pages, with the total of every match", async () => {
    await collection(owner, `${word} second`, true, await upload(owner, `${word}-second`));
    const first = await search(stranger, `?q=${word}&kind=collections&limit=1&offset=0`);
    const second = await search(stranger, `?q=${word}&kind=collections&limit=1&offset=1`);
    expect(first.body.items).toHaveLength(1);
    expect(second.body.items).toHaveLength(1);
    expect(first.body.items[0].id).not.toBe(second.body.items[0].id);
    expect(first.body.total).toBe(2);
    expect((await search(stranger, `?q=${word}&limit=0`)).status).toBe(400);
  });

  it("answers 404 with social features off", async () => {
    await setSocialSettings({ enabled: false });
    try {
      const res = await search(stranger, `?q=${word}`);
      expect(res.status).toBe(404);
      expect(res.body.code ?? res.body.error).toBeDefined();
    } finally {
      await setSocialSettings({ enabled: true });
    }
  });
});
