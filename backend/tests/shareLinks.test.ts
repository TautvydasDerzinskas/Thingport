import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { profileProject } from "./helpers/profileProject";
import { setPreviewMode, setShareLinkSettings } from "../src/services/settingsService";
import {
  forgetShareLinkUse,
  inZipPlace,
  LINK_LIMITS,
  rememberedUses,
  takePlace,
  VISITOR_LIMITS,
  ZIPS_AT_ONCE,
} from "../src/services/shareLinkLimits";

const app = createApp();
const RUN = Date.now();

type Account = { token: string; id: string };

async function register(name: string): Promise<Account> {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: name, email: `links-${name.toLowerCase()}-${RUN}@example.com`, password: "password123" });
  if (res.status !== 200) throw new Error(`Couldn't register ${name}: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.token, id: res.body.user.id };
}

const auth = (account: Account) => ({ Authorization: `Bearer ${account.token}` });

async function upload(account: Account, name: string): Promise<string> {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-links-")), name);
  fs.writeFileSync(file, `solid ${name} endsolid`);
  const res = await request(app).post("/api/upload").set(auth(account)).attach("files", file);
  return res.body.prints[0].id;
}

let alex: Account;
let bea: Account;
let admin: Account;
let stand: string;
let hook: string;

const make = (printId: string, as: Account = alex) =>
  request(app).put(`/api/print/${printId}/share-link`).set(auth(as)).send({});
const change = (id: string, body: Record<string, unknown>, as: Account = alex) =>
  request(app).patch(`/api/share-links/${id}`).set(auth(as)).send(body);
const pathOf = (link: { url: string }) => link.url.slice(link.url.indexOf("/s/"));
/** What someone with only the link gets. */
const visit = (url: string) => request(app).get(`/api${url}`);

beforeAll(async () => {
  alex = await register("Alex");
  bea = await register("Bea");
  admin = await register("Ada");
  await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
  await prisma.user.update({ where: { id: alex.id }, data: { role: "MEMBER" } });
  stand = await upload(alex, "phone-stand.stl");
  hook = await upload(alex, "headphone-hook.stl");
});

beforeEach(async () => {
  forgetShareLinkUse();
  await setShareLinkSettings({ enabled: true });
  await prisma.shareLink.deleteMany({ where: { userId: { in: [alex.id, bea.id] } } });
});

afterAll(async () => {
  await setShareLinkSettings({ enabled: false });
});

describe("making a share link", () => {
  it("gives a model one link, the same each time, with downloads on for 30 days", async () => {
    const first = await make(stand);
    expect(first.body).toMatchObject({ created: true, link: { allow_download: true, expired: false, opens: 0 } });
    const days = (Date.parse(first.body.link.expires_at) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    const again = await make(stand);
    expect(again.body).toMatchObject({ created: false, link: { id: first.body.link.id, url: first.body.link.url } });
  });

  it("makes one when asked twice at once", async () => {
    const [a, b] = await Promise.all([make(stand), make(stand)]);
    expect(a.body.link.id).toBe(b.body.link.id);
    expect([a.body.created, b.body.created].filter(Boolean)).toHaveLength(1);
  });

  it("is only for one's own models", async () => {
    expect((await make(stand, bea)).status).toBe(404);
    expect((await make(stand, admin)).status).toBe(404);
  });

  it("warns where the licence forbids sharing, and still lets the owner share", async () => {
    await prisma.print.update({
      where: { id: hook },
      data: {
        license: { id: "all-rights-reserved", source: "user", v: 1, raw: "All rights reserved" },
        licenseReadAt: new Date(),
      },
    });
    const made = await make(hook);
    expect(made.body.link).toMatchObject({ allow_download: true, model: { sharing_forbidden: true } });
    expect((await make(stand)).body.link.model.sharing_forbidden).toBe(false);
  });
});

describe("opening a share link", () => {
  it("shows the model to anyone, and nothing about its owner but name and avatar", async () => {
    const { link } = (await make(stand)).body;
    const res = await visit(pathOf(link));
    expect(res.status).toBe(200);
    expect(res.headers["x-robots-tag"]).toContain("noindex");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(Object.keys(res.body.shared_by).toSorted()).toEqual(["avatar_url", "display_name", "id"]);
    expect(Object.keys(res.body.model).toSorted()).toEqual([
      "creator",
      "files",
      "license",
      "notes",
      "plates",
      "preview_images",
      "render_url",
      "source_provider",
      "source_url",
      "tags",
      "title",
      "total_size",
    ]);
    expect(JSON.stringify(res.body)).not.toContain("@example.com");
    // Every address on the page goes through the link.
    expect(res.body.model.plates[0].url).toContain(`${pathOf(link)}/plate/`);
  });

  it("sends the file and the zip while downloads are on", async () => {
    const { link } = (await make(stand)).body;
    const { model } = (await visit(pathOf(link))).body;
    const file = await visit(model.plates[0].url);
    expect(file.status).toBe(200);
    expect(file.headers["content-disposition"]).toContain("phone-stand.stl");
    const zip = await visit(`${pathOf(link)}/download.zip`);
    expect(zip.status).toBe(200);
    expect(zip.headers["content-disposition"]).toContain(".zip");
  });

  it("shows the build plates' pictures of its own 3MF, for viewing too", async () => {
    const file = await profileProject(fs.mkdtempSync(path.join(os.tmpdir(), "thingport-links-")), "clips.3mf");
    const res = await request(app).post("/api/upload").set(auth(alex)).attach("files", file);
    const model = res.body.prints[0];
    const { link } = (await make(model.id)).body;
    await change(link.id, { allow_download: false });
    const picture = `/plate/${model.plates[0].id}/profile-plate`;
    const shown = await visit(`${pathOf(link)}${picture}/1.png`);
    expect([shown.status, shown.headers["content-type"]]).toEqual([200, "image/png"]);
    expect((await visit(`${pathOf(link)}${picture}/99.png`)).status).toBe(404);
    const other = (await make(stand)).body.link;
    expect((await visit(`${pathOf(other)}${picture}/1.png`)).status).toBe(404);
  });

  it("keeps the zip and the files beside the plates back when it's view only", async () => {
    const { link } = (await make(stand)).body;
    const plate = await prisma.plate.findFirstOrThrow({ where: { printId: stand } });
    const extra = await prisma.printFile.create({
      data: {
        printId: stand,
        filename: "assembly.pdf",
        role: "SUPPORTING",
        storagePath: `x/${RUN}.pdf`,
        size: 1,
        mime: "application/pdf",
      },
    });
    try {
      expect((await change(link.id, { allow_download: false })).body.allow_download).toBe(false);
      expect((await visit(`${pathOf(link)}/download.zip`)).status).toBe(403);
      expect((await visit(`${pathOf(link)}/files/${extra.id}`)).status).toBe(403);
      // The 3D preview draws an STL in the browser, so that one still goes out; a 3MF's preview is the server's.
      expect((await visit(`${pathOf(link)}/plate/${plate.id}/file/a.stl`)).status).toBe(200);
      await prisma.plate.update({ where: { id: plate.id }, data: { filename: "phone-stand.3mf" } });
      expect((await visit(`${pathOf(link)}/plate/${plate.id}/file/a.3mf`)).status).toBe(403);
      // With the server's previews off there's nothing to draw it from, so none is offered.
      const drawable = async () => (await visit(pathOf(link))).body.model.plates[0].caps.preview3d;
      expect(await drawable()).toBe(true);
      await setPreviewMode("disabled");
      expect(await drawable()).toBe(false);
      await change(link.id, { allow_download: true });
      expect(await drawable()).toBe(true);
    } finally {
      await setPreviewMode("automatic");
      await prisma.plate.update({ where: { id: plate.id }, data: { filename: plate.filename } });
      await prisma.printFile.delete({ where: { id: extra.id } });
    }
  });

  it("opens that one model and no other, even for its signed-in owner", async () => {
    const { link } = (await make(stand)).body;
    const other = await prisma.plate.findFirstOrThrow({ where: { printId: hook } });
    for (const rest of [
      `plate/${other.id}/file/a.stl`,
      `plate/${other.id}/thumb.jpg`,
      `plate/${other.id}/render.png`,
      `plate/${other.id}/preview.glb`,
    ]) {
      const res = await visit(`${pathOf(link)}/${rest}`).set(auth(alex));
      expect({ rest, status: res.status }).toEqual({ rest, status: 404 });
    }
    // Nor the app's own routes: they still want a sign-in, and an unknown path under a link stops there.
    expect((await visit(`/print/${stand}`)).status).toBe(401);
    expect((await visit(`${pathOf(link)}/print/${stand}`)).status).toBe(404);
  });

  it("counts openings, but not a page opened again", async () => {
    const { link } = (await make(stand)).body;
    await visit(pathOf(link));
    await visit(`${pathOf(link)}?again=1`);
    await expect.poll(async () => (await prisma.shareLink.findUniqueOrThrow({ where: { id: link.id } })).opens).toBe(1);
  });
});

describe("a link that doesn't work", () => {
  it("answers the same whether it's expired, deleted, switched off or made up", async () => {
    const { link } = (await make(stand)).body;
    const answers = [await visit("/s/AAAAAAAAAAAAAAAAAAAAAA"), await visit("/s/short")];
    await prisma.shareLink.update({ where: { id: link.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    answers.push(await visit(pathOf(link)));
    // A new expiry brings it back, at the same address.
    expect((await change(link.id, { expires_in_days: null })).body).toMatchObject({ expired: false, expires_at: null });
    expect((await visit(pathOf(link))).status).toBe(200);
    await setShareLinkSettings({ enabled: false });
    answers.push(await visit(pathOf(link)));
    await setShareLinkSettings({ enabled: true });
    await request(app).delete(`/api/share-links/${link.id}`).set(auth(alex));
    answers.push(await visit(pathOf(link)));
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(answers[0].body);
    }
    // Asked for again, the model gets a new address.
    expect((await make(stand)).body.link.url).not.toBe(link.url);
  });

  it("stops with its model", async () => {
    const gone = await upload(alex, "short-lived.stl");
    const { link } = (await make(gone)).body;
    await request(app).delete(`/api/print/${gone}`).set(auth(alex));
    expect((await visit(pathOf(link))).status).toBe(404);
  });
});

describe("the lists", () => {
  it("shows people their own links and an admin everyone's, who can delete any", async () => {
    const hasLinks = async (as: Account) => (await request(app).get("/api/social").set(auth(as))).body.has_share_links;
    const { link } = (await make(stand)).body;
    expect([await hasLinks(alex), await hasLinks(bea)]).toEqual([true, false]);
    const mine = await request(app).get("/api/share-links").set(auth(alex));
    expect(mine.body.map((row: { id: string }) => row.id)).toEqual([link.id]);
    expect(mine.body[0]).not.toHaveProperty("owner");
    expect((await request(app).get("/api/share-links").set(auth(bea))).body).toEqual([]);
    expect((await request(app).get("/api/share-links/all").set(auth(bea))).status).toBe(403);
    const all = await request(app).get("/api/share-links/all").set(auth(admin));
    expect(all.body.find((row: { id: string }) => row.id === link.id).owner).toMatchObject({ id: alex.id });

    expect((await change(link.id, { allow_download: false }, bea)).status).toBe(404);
    expect((await request(app).delete(`/api/share-links/${link.id}`).set(auth(bea))).status).toBe(404);
    expect((await request(app).delete(`/api/share-links/${link.id}`).set(auth(admin))).status).toBe(200);
    expect(await hasLinks(alex)).toBe(false);
  });

  it("is gone while share links are off, and says so to the app", async () => {
    await make(stand);
    await setShareLinkSettings({ enabled: false });
    expect((await request(app).get("/api/share-links").set(auth(alex))).body.code).toBe("share_links_off");
    expect((await make(stand)).body.code).toBe("share_links_off");
    expect((await request(app).get("/api/social").set(auth(alex))).body).toMatchObject({
      share_links: false,
      has_share_links: false,
    });
  });

  it("lets only an admin switch them", async () => {
    const patch = (as: Account) =>
      request(app).patch("/api/share-links/settings").set(auth(as)).send({ enabled: true });
    expect((await patch(alex)).status).toBe(403);
    expect((await patch(admin)).body).toEqual({ enabled: true });
  });
});

describe("the download limit", () => {
  it("turns away a visitor past theirs until an answer ends", () => {
    const req = { header: () => undefined, socket: { remoteAddress: "192.0.2.1" } } as never;
    const ended: (() => void)[] = [];
    const res = { setHeader: () => undefined, once: (_event: string, done: () => void) => ended.push(done) } as never;
    for (let i = 0; i < VISITOR_LIMITS.atOnce; i++) takePlace(req, res, `link-${i}`);
    expect(() => takePlace(req, res, "link-x")).toThrow("Too many downloads");
    ended[0]();
    expect(() => takePlace(req, res, "link-x")).not.toThrow();
  });

  const visitor = (address: string) => ({ header: () => undefined, socket: { remoteAddress: address } }) as never;
  const answer = (destroyed = false) => {
    const res = Object.assign(new EventEmitter(), { destroyed, setHeader: () => undefined });
    const leave = () => {
      res.destroyed = true;
      res.emit("close");
    };
    return { res: res as never, leave };
  };

  it("keeps no place for a visitor who left while their file was looked up", () => {
    const from = visitor("192.0.2.2");
    for (let i = 0; i < VISITOR_LIMITS.atOnce; i++)
      expect(() => takePlace(from, answer(true).res, `gone-${i}`)).toThrow("The visitor has left");
    expect(() => takePlace(from, answer().res, "gone-x")).not.toThrow();
  });

  it("remembers no visitor turned away by the link's limit, nor one who only had previews", () => {
    const watching = Array.from({ length: LINK_LIMITS.atOnce }, (_, n) => {
      const { res, leave } = answer();
      takePlace(visitor(`198.51.100.${n}`), res, "watched", "preview");
      return leave;
    });
    const before = rememberedUses();
    for (let n = 0; n < 50; n++)
      expect(() => takePlace(visitor(`203.0.113.${n}`), answer().res, "watched", "preview")).toThrow("Too many");
    expect(rememberedUses()).toBe(before);
    watching.forEach((leave) => leave());
    expect(rememberedUses()).toBe(0);
  });

  it("gives a zip's place back once it's written as well as sent", async () => {
    const zip = (n: number, send: () => Promise<void>, to = answer().res) =>
      inZipPlace(visitor(`192.0.2.${10 + n}`), to, `zip-${n}`, send);
    const written: (() => void)[] = [];
    const left = Array.from({ length: ZIPS_AT_ONCE }, (_, n) => {
      const { res, leave } = answer();
      const sending = zip(n, () => new Promise<void>((done) => written.push(done)), res);
      leave();
      return sending;
    });
    await expect(zip(5, async () => undefined)).rejects.toThrow("Too many downloads");
    written.forEach((done) => done());
    await Promise.all(left);

    // Written, but still on its way to someone: that place is taken too.
    const slow = answer();
    await Promise.all([zip(6, async () => undefined, slow.res), zip(7, async () => undefined)]);
    await expect(zip(8, async () => undefined)).rejects.toThrow("Too many downloads");
    slow.leave();
    await expect(zip(9, async () => undefined)).resolves.toBeUndefined();
  });
});
