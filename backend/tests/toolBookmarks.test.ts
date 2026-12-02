import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { setToolsAccess } from "../src/services/settingsService";

// Tools pinned to the sidebar beside tags and collections: listed while the user may open them, kept while they
// can't, gone with the tool.

const app = createApp();
const stamp = Date.now();
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const SCRIPT = "export default function mount({ root }) { root.textContent = 'hi'; }";

let memberToken: string;
let memberId: string;
let otherToken: string;
let otherId: string;
const repoTools: string[] = [];

async function register(name: string) {
  const res = await request(app)
    .post("/api/register")
    .send({ displayName: name, email: `tool-bookmarks-${name}-${stamp}@example.com`, password: "password123" });
  return { token: res.body.token as string, id: res.body.user.id as string };
}

async function ownTool(token: string, slug: string, name: string): Promise<string> {
  const res = await request(app)
    .put("/api/tools")
    .set(auth(token))
    .send({ slug, metadata: JSON.stringify({ name }), script: SCRIPT });
  expect(res.status).toBe(200);
  return res.body.id;
}

/** An installed repository tool, without the repository. */
async function repoTool(name: string, iconUrl?: string): Promise<string> {
  const tool = await prisma.tool.create({
    data: {
      source: "repo",
      scope: "repo",
      slug: `bookmarked-${name.toLowerCase()}-${stamp}`,
      manifest: { name, ...(iconUrl ? { iconUrl } : {}) },
      script: SCRIPT,
      sha: "x",
    },
  });
  repoTools.push(tool.id);
  return tool.id;
}

const list = async (token = memberToken) => {
  const res = await request(app).get("/api/bookmarks").set(auth(token));
  expect(res.status).toBe(200);
  return res.body as { id: string; type: string; tag?: string; tool_id?: string; name?: string }[];
};

const pin = (toolId: string, token = memberToken) =>
  request(app).post(`/api/tools/${toolId}/bookmark`).set(auth(token));

beforeAll(async () => {
  ({ token: memberToken, id: memberId } = await register("member"));
  ({ token: otherToken, id: otherId } = await register("other"));
  // On an empty database the first sign-up is the admin, who may use every tool.
  await prisma.user.updateMany({ where: { id: { in: [memberId, otherId] } }, data: { role: "MEMBER" } });
});

afterEach(async () => {
  await setToolsAccess({ audience: "everyone", userIds: [], userTools: false });
  await prisma.bookmark.deleteMany({ where: { userId: { in: [memberId, otherId] } } });
});

afterAll(async () => {
  await prisma.tool.deleteMany({ where: { id: { in: repoTools } } });
  await prisma.user.deleteMany({ where: { id: { in: [memberId, otherId] } } });
});

describe("tool bookmarks", () => {
  it("pins a tool after the other bookmarks, once however often it's asked, with its name and icon", async () => {
    const toolId = await repoTool("Calculator", "builtin:mdi/calculator");
    expect((await request(app).post("/api/tags/benchy/bookmark").set(auth(memberToken))).status).toBe(200);
    expect((await pin(toolId)).status).toBe(200);
    const again = await pin(toolId);
    expect(again.status).toBe(200);

    // Each answers with the list as it's now, so the client needn't ask for it again.
    const entries = await list();
    expect(again.body).toEqual(entries);
    expect(entries).toEqual([
      expect.objectContaining({ type: "tag", tag: "Benchy" }),
      expect.objectContaining({
        type: "tool",
        tool_id: toolId,
        name: "Calculator",
        icon_url: "builtin:mdi/calculator",
      }),
    ]);

    const unpin = () => request(app).delete(`/api/tools/${toolId}/bookmark`).set(auth(memberToken));
    expect((await unpin()).status).toBe(200);
    const unpinned = await unpin();
    expect(unpinned.status).toBe(200);
    expect(unpinned.body).toEqual([expect.objectContaining({ type: "tag", tag: "Benchy" })]);
    expect(await list()).toEqual([expect.objectContaining({ type: "tag", tag: "Benchy" })]);
  });

  it("pins a tool once when several tabs ask at the same time", async () => {
    const toolId = await repoTool("Slicer");
    const answers = await Promise.all(Array.from({ length: 6 }, () => pin(toolId)));
    expect(answers.map((answer) => answer.status)).toEqual(Array(6).fill(200));
    expect(await prisma.bookmark.count({ where: { userId: memberId, type: "TOOL", toolId } })).toBe(1);
  });

  it("pins only a tool the user may open", async () => {
    await setToolsAccess({ userTools: true });
    const theirs = await ownTool(otherToken, `theirs-${stamp}`, "Theirs");
    expect((await pin(theirs)).status).toBe(404);

    const disabled = await repoTool("Disabled");
    await prisma.tool.update({ where: { id: disabled }, data: { enabled: false } });
    expect((await pin(disabled)).status).toBe(403);

    await setToolsAccess({ audience: "selected", userIds: [] });
    expect((await pin(await repoTool("Withheld"))).status).toBe(403);
    expect(await list()).toEqual([]);
  });

  it("keeps a tool's bookmark while it can't be opened, unlisted, and has it back in its place after a reorder", async () => {
    const toolId = await repoTool("Planner");
    await request(app).post("/api/tags/alpha/bookmark").set(auth(memberToken));
    expect((await pin(toolId)).status).toBe(200);
    await request(app).post("/api/tags/beta/bookmark").set(auth(memberToken));

    await prisma.tool.update({ where: { id: toolId }, data: { enabled: false } });
    const shown = await list();
    expect(shown.map((entry) => entry.tag)).toEqual(["Alpha", "Beta"]);

    // Only what's listed is given, so the bookmark left out isn't lost by the reorder.
    const [alpha, beta] = shown;
    const reordered = await request(app)
      .post("/api/bookmarks/reorder")
      .set(auth(memberToken))
      .send({ bookmark_ids: [beta.id, alpha.id] });
    expect(reordered.status).toBe(200);
    expect(reordered.body.map((entry: { tag: string }) => entry.tag)).toEqual(["Beta", "Alpha"]);

    await prisma.tool.update({ where: { id: toolId }, data: { enabled: true } });
    expect((await list()).map((entry) => entry.tag ?? entry.name)).toEqual(["Beta", "Alpha", "Planner"]);
  });

  it("hides a user's own tool's bookmark while own tools are turned off", async () => {
    await setToolsAccess({ userTools: true });
    const toolId = await ownTool(memberToken, `mine-${stamp}`, "Mine");
    expect((await pin(toolId)).status).toBe(200);
    expect((await list()).map((entry) => entry.name)).toEqual(["Mine"]);

    await setToolsAccess({ userTools: false });
    expect(await list()).toEqual([]);
    await setToolsAccess({ userTools: true });
    expect((await list()).map((entry) => entry.name)).toEqual(["Mine"]);
  });

  it("refuses a reorder that names a bookmark twice or leaves one out", async () => {
    await request(app).post("/api/tags/alpha/bookmark").set(auth(memberToken));
    await request(app).post("/api/tags/beta/bookmark").set(auth(memberToken));
    const [alpha, beta] = await list();
    for (const ids of [[alpha.id, alpha.id], [alpha.id], [alpha.id, beta.id, "nope"]]) {
      const res = await request(app).post("/api/bookmarks/reorder").set(auth(memberToken)).send({ bookmark_ids: ids });
      expect(res.status).toBe(400);
    }
  });

  it("drops the bookmark with the tool", async () => {
    await setToolsAccess({ userTools: true });
    const toolId = await ownTool(memberToken, `gone-${stamp}`, "Gone");
    expect((await pin(toolId)).status).toBe(200);
    expect((await request(app).delete(`/api/tools/${toolId}`).set(auth(memberToken))).status).toBe(204);
    expect(await prisma.bookmark.count({ where: { userId: memberId, type: "TOOL" } })).toBe(0);
  });
});
