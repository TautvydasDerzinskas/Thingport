import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { printOutsByIds } from "../src/services/printLoader";
import { SITE_LINK_LIMIT } from "../src/services/siteLinkService";

const app = createApp();
const stamp = Date.now();
const STL = "solid test\nendsolid test";
const originalFetch = global.fetch;
const fetchSpy = vi.fn<typeof fetch>(async () => new Response("not found", { status: 404 }));

let token: string;
let otherToken: string;
let modelNumber = 0;
const auth = (as = token) => ({ Authorization: `Bearer ${as}` });

async function register(name: string) {
  const email = `sitelinks-${name}-${stamp}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: name, email, password: "password123" });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

async function upload(as = token) {
  const res = await request(app)
    .post("/api/upload")
    .set(auth(as))
    .attach("files", Buffer.from(STL), `sitelink-${stamp}-${++modelNumber}.stl`);
  expect(res.status).toBe(200);
  return res.body.prints[0] as { id: string; name: string };
}

const add = (printId: string, url: string, as = token) =>
  request(app).post(`/api/print/${printId}/site-links`).set(auth(as)).send({ url });
const remove = (printId: string, linkId: string, as = token) =>
  request(app).delete(`/api/print/${printId}/site-links/${linkId}`).set(auth(as));

describe("a model's pages on other sites", () => {
  beforeAll(async () => {
    token = await register("owner");
    otherToken = await register("other");
  });

  beforeEach(() => {
    fetchSpy.mockClear();
    global.fetch = fetchSpy;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("adds a page by its link alone, written as the site writes it, and fetches nothing", async () => {
    const model = await upload();

    const res = await add(model.id, "printables.com/model/123456-example-model?lang=en");

    expect(res.status).toBe(200);
    expect(res.body.print.site_links).toEqual([
      {
        id: expect.any(String),
        provider: "printables",
        url: expect.stringMatching(/^https:\/\/www\.printables\.com\/model\/123456/),
        added_by: "owner",
        created_at: expect.any(String),
      },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    const detail = await request(app).get(`/api/print/${model.id}`).set(auth());
    expect(detail.body.site_links).toHaveLength(1);
  });

  it("keeps one of each page, however its link is written, oldest first", async () => {
    const model = await upload();
    expect((await add(model.id, "https://www.printables.com/model/42-cart")).status).toBe(200);
    expect((await add(model.id, "https://makerworld.com/en/models/1234567-coin")).status).toBe(200);

    // Asked again, as after an addition whose answer was lost: answered with the model, which has it once.
    const again = await add(model.id, "https://printables.com/model/42/?x=1#photo");

    expect(again.status).toBe(200);
    expect(again.body.print.site_links).toHaveLength(2);
    const links = await prisma.printSiteLink.findMany({ where: { printId: model.id }, orderBy: { createdAt: "asc" } });
    expect(links.map((link) => [link.provider, link.externalId])).toEqual([
      ["printables", "42"],
      ["makerworld", "1234567"],
    ]);
  });

  it("gives each listed model its sites for its card, one per link in the order they were added", async () => {
    const linked = await upload();
    const plain = await upload();
    expect((await add(linked.id, "https://www.thingiverse.com/thing:7001")).status).toBe(200);
    expect((await add(linked.id, "https://www.printables.com/model/7002-x")).status).toBe(200);
    const sites = { [linked.id]: ["thingiverse", "printables"], [plain.id]: [] };

    const list = await request(app).get("/api/prints").set(auth());
    expect(list.status).toBe(200);
    const listed = (list.body as { id: string; site_link_providers: string[] }[]).filter((p) => p.id in sites);
    expect(Object.fromEntries(listed.map((p) => [p.id, p.site_link_providers]))).toEqual(sites);
    // Collections, search and others' models load theirs by id.
    const { userId } = await prisma.print.findUniqueOrThrow({ where: { id: linked.id } });
    const byId = await printOutsByIds(userId, [linked.id, plain.id]);
    expect(Object.fromEntries([...byId].map(([id, p]) => [id, p.site_link_providers]))).toEqual(sites);
    const detail = await request(app).get(`/api/print/${linked.id}`).set(auth());
    expect(detail.body.site_link_providers).toEqual(sites[linked.id]);
  });

  it("refuses what isn't a model's page on a site it knows", async () => {
    const model = await upload();
    for (const url of [
      "https://example.com/my-coin",
      "https://www.printables.com/@username/collections/12345-x",
      "javascript:alert(1)",
      " ",
    ]) {
      const res = await add(model.id, url);
      expect({ url, status: res.status }).toEqual({ url, status: 400 });
    }
    expect((await add(model.id, "https://example.com/my-coin")).body.code).toBe("NOT_A_MODEL_LINK");
    expect(await prisma.printSiteLink.count({ where: { printId: model.id } })).toBe(0);
  });

  it("refuses the page the model was imported from", async () => {
    const model = await upload();
    await prisma.print.update({
      where: { id: model.id },
      data: { sourceProvider: "printables", sourceExternalId: "777" },
    });

    const res = await add(model.id, "https://www.printables.com/model/777-imported");

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SITE_LINK_IS_SOURCE");
  });

  it(`stops at ${SITE_LINK_LIMIT} links`, async () => {
    const model = await upload();
    await prisma.printSiteLink.createMany({
      data: Array.from({ length: SITE_LINK_LIMIT }, (_, i) => ({
        printId: model.id,
        provider: "printables",
        externalId: String(1000 + i),
        url: `https://www.printables.com/model/${1000 + i}`,
      })),
    });

    const res = await add(model.id, "https://www.printables.com/model/5000-one-more");

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SITE_LINK_LIMIT");
  });

  it("lets only the model's owner add or remove one", async () => {
    const model = await upload();
    const added = await add(model.id, "https://www.printables.com/model/314-pi");
    const linkId = added.body.print.site_links[0].id as string;

    expect((await add(model.id, "https://www.printables.com/model/315-pi", otherToken)).status).toBe(404);
    expect((await remove(model.id, linkId, otherToken)).status).toBe(404);
    // Another of the user's own models doesn't reach it either.
    const mine = await upload();
    expect((await remove(mine.id, linkId)).status).toBe(404);
    expect(await prisma.printSiteLink.count({ where: { id: linkId } })).toBe(1);
  });

  it("raises the model's revision with each one added or removed, so its page can order their answers", async () => {
    const model = await upload();
    const revision = async () =>
      (await prisma.print.findUniqueOrThrow({ where: { id: model.id }, select: { revision: true } })).revision;
    const before = await revision();

    const added = await add(model.id, "https://www.printables.com/model/111-a");
    expect(added.body.print.revision).toBeGreaterThan(before);
    expect(added.body.print.revision).toBe(await revision());
    // A page it has already changes nothing.
    const kept = await revision();
    expect((await add(model.id, "https://www.printables.com/model/111-a")).body.print.revision).toBe(kept);
    expect(await revision()).toBe(kept);

    const removed = await remove(model.id, added.body.print.site_links[0].id as string);
    expect(removed.body.print.revision).toBeGreaterThan(added.body.print.revision);
  });

  it("removes one, and its model's deletion removes the rest", async () => {
    const model = await upload();
    const first = await add(model.id, "https://www.printables.com/model/101-a");
    await add(model.id, "https://www.printables.com/model/102-b");
    const linkId = first.body.print.site_links[0].id as string;

    const res = await remove(model.id, linkId);

    expect(res.status).toBe(200);
    expect(res.body.print.site_links.map((link: { url: string }) => link.url)).toEqual([
      expect.stringContaining("/model/102"),
    ]);
    expect((await remove(model.id, linkId)).status).toBe(404);

    expect((await request(app).delete(`/api/print/${model.id}`).set(auth())).status).toBe(200);
    expect(await prisma.printSiteLink.count({ where: { printId: model.id } })).toBe(0);
  });

  it("adds and removes one at a time per model, so the limit holds and a merge can't undo a removal", async () => {
    const model = await upload();
    await prisma.printSiteLink.createMany({
      data: Array.from({ length: SITE_LINK_LIMIT - 1 }, (_, i) => ({
        printId: model.id,
        provider: "printables",
        externalId: String(3000 + i),
        url: `https://www.printables.com/model/${3000 + i}`,
      })),
    });
    // At one under the limit, two different pages at once: one gets the last place.
    const both = await Promise.all([
      add(model.id, "https://www.printables.com/model/4001-a"),
      add(model.id, "https://www.printables.com/model/4002-b"),
    ]);
    expect(both.map((res) => res.status).toSorted()).toEqual([200, 409]);
    expect(both.find((res) => res.status === 409)!.body.code).toBe("SITE_LINK_LIMIT");
    expect(await prisma.printSiteLink.count({ where: { printId: model.id } })).toBe(SITE_LINK_LIMIT);
    // A page it has already isn't refused for the limit: the last place may be the one an answer was lost for.
    expect((await add(model.id, "https://www.printables.com/model/3000")).status).toBe(200);

    // While a merge holds the model's row, a removal waits for it.
    const link = await prisma.printSiteLink.findFirstOrThrow({ where: { printId: model.id } });
    let release!: () => void;
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const held = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Print" WHERE id = ${model.id} FOR UPDATE`;
      locked();
      await new Promise<void>((resolve) => (release = resolve));
    });
    await holding;
    let done = false;
    const removal = remove(model.id, link.id).then((res) => {
      done = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    release();
    await held;
    expect((await removal).status).toBe(200);
  });

  it("refuses a merge that would leave the kept model past the limit", async () => {
    const kept = await upload();
    const other = await upload();
    await prisma.printSiteLink.createMany({
      data: Array.from({ length: SITE_LINK_LIMIT }, (_, i) => ({
        printId: kept.id,
        provider: "printables",
        externalId: String(5000 + i),
        url: `https://www.printables.com/model/${5000 + i}`,
      })),
    });
    // A page the kept model has already joins nothing, so it merges.
    await add(other.id, "https://www.printables.com/model/5000-same");
    const third = await upload();
    expect(
      (
        await request(app)
          .post("/api/prints/merge")
          .set(auth())
          .send({ primary_id: kept.id, ids: [other.id] })
      ).status,
    ).toBe(200);
    await add(third.id, "https://www.printables.com/model/6000-new");

    const res = await request(app)
      .post("/api/prints/merge")
      .set(auth())
      .send({ primary_id: kept.id, ids: [third.id] });

    expect([res.status, res.body.code]).toEqual([409, "SITE_LINK_LIMIT"]);
    expect(await prisma.print.count({ where: { id: third.id } })).toBe(1);
    expect(await prisma.printSiteLink.count({ where: { printId: kept.id } })).toBe(SITE_LINK_LIMIT);
  });

  it("gives a merged model the pages of the models merged into it", async () => {
    const kept = await upload();
    const other = await upload();
    await add(kept.id, "https://www.printables.com/model/201-shared");
    await add(other.id, "https://www.printables.com/model/201-shared");
    await add(other.id, "https://www.printables.com/model/202-own");

    const res = await request(app)
      .post("/api/prints/merge")
      .set(auth())
      .send({ primary_id: kept.id, ids: [other.id] });

    expect(res.status).toBe(200);
    const links = await prisma.printSiteLink.findMany({ where: { printId: kept.id } });
    expect(links.map((link) => link.externalId).toSorted()).toEqual(["201", "202"]);
  });
});
