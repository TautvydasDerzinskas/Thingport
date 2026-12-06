import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import {
  authorIdByName,
  editAuthor,
  linkUnattributedPrints,
  upsertAuthorFromImport,
} from "../src/services/authorService";
import { createPrint } from "../src/services/printCreation";
import type { ImportedAuthorInfo } from "../src/services/importResolvers";

// Name-only models link to an author record, but only when the match is unambiguous.

const app = createApp();
const stamp = Date.now();
let userId: string;
let memberToken: string;

beforeAll(async () => {
  const res = await request(app)
    .post("/api/register")
    .send({
      displayName: "Author Linking Test",
      email: `author-linking-${stamp}@example.com`,
      password: "password123",
    });
  userId = res.body.user.id;
  // The first account on an empty database is made an admin: this one is a member whichever file runs first.
  await prisma.user.update({ where: { id: userId }, data: { role: "MEMBER" } });
  memberToken = (
    await request(app)
      .post("/api/login")
      .send({ email: `author-linking-${stamp}@example.com`, password: "password123" })
  ).body.token;
});

async function unattributedPrint(label: string, provider: string, creator: string | null) {
  const name = `${label} ${stamp}`;
  return prisma.print.create({
    data: {
      userId,
      name,
      nameNormalized: name.toLowerCase(),
      creator,
      sourceProvider: provider,
      sourceExternalId: `${label}-${stamp}`,
    },
  });
}

function authorInfo(
  provider: string,
  externalId: string,
  name: string | null,
  handle: string | null = null,
): ImportedAuthorInfo {
  return {
    provider,
    externalId: `${externalId}-${stamp}`,
    name,
    handle,
    bio: null,
    bioTranslated: null,
    links: [],
    avatarUrl: null,
    backgroundUrl: null,
  };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const authorOf = async (printId: string) => (await prisma.print.findUniqueOrThrow({ where: { id: printId } })).authorId;

describe("linking earlier imports to their author", () => {
  it("links a model once its author is imported, matching the name regardless of case", async () => {
    const print = await unattributedPrint("case", "makerworld", `mclanesmemories${stamp}`);
    const author = await upsertAuthorFromImport(authorInfo("makerworld", "case", `McLanesMemories${stamp}`));
    expect(await authorOf(print.id)).toBe(author!.id);
  });

  it("matches the handle too, with or without a leading @", async () => {
    const print = await unattributedPrint("handle", "printables", `@maker_${stamp}`);
    const author = await upsertAuthorFromImport(authorInfo("printables", "handle", "Display Name", `maker_${stamp}`));
    expect(await authorOf(print.id)).toBe(author!.id);
  });

  it("never links across providers", async () => {
    const print = await unattributedPrint("provider", "thingiverse", `SameName${stamp}`);
    await upsertAuthorFromImport(authorInfo("makerworld", "provider", `SameName${stamp}`));
    expect(await authorOf(print.id)).toBeNull();
  });

  it("leaves a name two known authors share alone rather than guessing", async () => {
    await upsertAuthorFromImport(authorInfo("makerworld", "twin-a", `Twin${stamp}`));
    await upsertAuthorFromImport(authorInfo("makerworld", "twin-b", `twin${stamp}`));
    const print = await unattributedPrint("ambiguous", "makerworld", `Twin${stamp}`);
    // Imported again, as the next model of theirs would be: still two authors with that name.
    await upsertAuthorFromImport(authorInfo("makerworld", "twin-a", `Twin${stamp}`));
    expect(await authorOf(print.id)).toBeNull();
  });

  it("doesn't touch a model already linked to someone, or one whose author was reset", async () => {
    const other = await upsertAuthorFromImport(authorInfo("makerworld", "other", `Someone Else ${stamp}`));
    const linked = await unattributedPrint("linked", "makerworld", `Taken${stamp}`);
    await prisma.print.update({ where: { id: linked.id }, data: { authorId: other!.id } });
    const reset = await unattributedPrint("reset", "makerworld", null);
    await upsertAuthorFromImport(authorInfo("makerworld", "taken", `Taken${stamp}`));
    expect(await authorOf(linked.id)).toBe(other!.id);
    expect(await authorOf(reset.id)).toBeNull();
  });

  it("links every model an author already saved matches, as on startup", async () => {
    // Saved straight away, without the import that would link the model at once.
    const author = await prisma.author.create({
      data: {
        id: `makerworld:startup-${stamp}`,
        provider: "makerworld",
        externalId: `startup-${stamp}`,
        name: `Startup Author ${stamp}`,
      },
    });
    const print = await unattributedPrint("startup", "makerworld", `@startup author ${stamp}`);
    expect(await linkUnattributedPrints()).toBeGreaterThanOrEqual(1);
    expect(await authorOf(print.id)).toBe(author.id);
  });
});

describe("importing a model with only its author's name", () => {
  const STL =
    "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
  const importNamed = async (label: string, provider: string, creator: string) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "authors-")), "part.stl");
    fs.writeFileSync(file, STL);
    const name = `${label} ${stamp}`;
    const { print } = await createPrint(
      userId,
      { title: name, creator, sourceProvider: provider, sourceExternalId: `${label}-${stamp}` },
      name,
      [{ filename: "part.stl", tempFilePath: file }],
      { describe: false, classify: false },
    );
    return print;
  };

  it("gets the author another import saved, by name or handle", async () => {
    const author = await upsertAuthorFromImport(authorInfo("printables", "known", `Known ${stamp}`, `known_${stamp}`));
    expect((await importNamed("by-name", "printables", `known ${stamp}`)).authorId).toBe(author!.id);
    expect((await importNamed("by-handle", "printables", `@KNOWN_${stamp}`)).authorId).toBe(author!.id);
  });

  it("gets nobody for another provider's author, or a name two authors share", async () => {
    await upsertAuthorFromImport(authorInfo("thingiverse", "elsewhere", `Elsewhere ${stamp}`));
    expect((await importNamed("other-site", "printables", `Elsewhere ${stamp}`)).authorId).toBeNull();
    await upsertAuthorFromImport(authorInfo("printables", "pair-a", `Pair ${stamp}`));
    await upsertAuthorFromImport(authorInfo("printables", "pair-b", `pair ${stamp}`));
    expect((await importNamed("shared-name", "printables", `Pair ${stamp}`)).authorId).toBeNull();
  });
});

describe("what a deleted model leaves behind", () => {
  it("takes its author and the pictures of its tags, and keeps ones another model still needs", async () => {
    const author = (externalId: string, name: string) =>
      prisma.author.create({
        data: { id: `thingiverse:${externalId}`, provider: "thingiverse", externalId, name, links: [] },
      });
    const shared = await author(`shared-${stamp}`, "Shared Author");
    const only = await author(`only-${stamp}`, "Only Author");

    const make = (name: string, authorId: string, tags: string[]) =>
      prisma.print.create({ data: { userId, name, nameNormalized: name.toLowerCase(), authorId, tags } });
    const staying = await make(`staying-${stamp}`, shared.id, ["shared-tag"]);
    const going = await make(`going-${stamp}`, only.id, ["Shared-Tag", "lonely-tag"]);
    // A bookmark and a mosaic exist for both tags, as they would once the tags had been browsed.
    await request(app).post("/api/tags/lonely-tag/bookmark").set(auth(memberToken));
    await request(app).post("/api/tags/shared-tag/bookmark").set(auth(memberToken));

    expect((await request(app).delete(`/api/print/${going.id}`).set(auth(memberToken))).status).toBe(200);

    // The author nothing else is by goes; the one another model is by stays.
    expect(await prisma.author.findUnique({ where: { id: only.id } })).toBeNull();
    expect(await prisma.author.findUnique({ where: { id: shared.id } })).not.toBeNull();
    // The same for the tags: one is still on the model that stayed, the other is on nothing.
    const bookmarked = (await prisma.bookmark.findMany({ where: { userId, type: "TAG" } })).map((mark) =>
      (mark.tag ?? "").toLowerCase(),
    );
    expect(bookmarked).toContain("shared-tag");
    expect(bookmarked).not.toContain("lonely-tag");

    await prisma.print.delete({ where: { id: staying.id } });
  });
});

describe("editing an author", () => {
  let adminToken: string;

  beforeAll(async () => {
    const email = `author-admin-${stamp}@example.com`;
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "Author Admin", email, password: "password123" });
    await prisma.user.update({ where: { id: res.body.user.id }, data: { role: "ADMIN" } });
    // Logged in again after the role changes, as admin.test.ts does.
    adminToken = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;
  });

  it("is refused to a member, and changes nothing", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-member", `Member ${stamp}`)))!;
    const res = await request(app).patch(`/api/author/${author.id}`).set(auth(memberToken)).send({ name: "Renamed" });
    expect(res.status).toBe(403);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).name).toBe(`Member ${stamp}`);
  });

  it("saves an admin's name, bio and links, and marks each one edited", async () => {
    const author = (await upsertAuthorFromImport({
      ...authorInfo("makerworld", "edit-admin", `Before ${stamp}`),
      bio: "Site bio",
      bioTranslated: "Translated site bio",
    }))!;
    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ name: `After ${stamp}`, bio: "", links: ["https://example.com/shop"] });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe(`After ${stamp}`);

    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      name: `After ${stamp}`,
      // An emptied bio takes the site's translation with it, or that would show in its place.
      bio: null,
      bioTranslated: null,
      links: ["https://example.com/shop"],
      nameEdited: true,
      bioEdited: true,
      linksEdited: true,
    });
  });

  it("refuses a link that isn't a web address", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-link", `Link ${stamp}`)))!;
    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ links: ["javascript:alert(1)"] });
    expect(res.status).toBe(400);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).linksEdited).toBe(false);
  });

  it("refuses a link with a space, or without the slashes after https:, as the web app does", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-space", `Space ${stamp}`)))!;
    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ links: ["https://example.com/a b"] });
    expect(res.status).toBe(400);
    const noSlashes = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ links: ["https:example.com/shop"] });
    expect(noSlashes.status).toBe(400);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).linksEdited).toBe(false);
  });

  it("keeps an edited field through the next import, and updates the rest", async () => {
    const info = { ...authorInfo("makerworld", "edit-import", `Site name ${stamp}`), bio: "Old site bio" };
    const author = (await upsertAuthorFromImport(info))!;
    await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ name: `Fixed ${stamp}` })
      .expect(200);
    await upsertAuthorFromImport({ ...info, name: `New site name ${stamp}`, bio: "New site bio" });

    const after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.name).toBe(`Fixed ${stamp}`);
    expect(after.bio).toBe("New site bio");
  });

  it("keeps an edit saved while an import was on its way", async () => {
    const info = { ...authorInfo("makerworld", "edit-race", `Site name ${stamp}`), bio: "Site bio" };
    const author = (await upsertAuthorFromImport(info))!;
    const read = prisma.author.findUnique.bind(prisma.author);
    // The admin's save lands after the import has read the author, before it writes.
    const findUnique = vi.spyOn(prisma.author, "findUnique").mockImplementationOnce(((
      args: Parameters<typeof read>[0],
    ) =>
      read(args).then(async (found) => {
        await editAuthor(author.id, { name: `Fixed ${stamp}`, bio: "Admin bio" });
        return found;
      })) as never);
    try {
      await upsertAuthorFromImport({ ...info, name: `New site name ${stamp}`, bio: "New site bio" });
    } finally {
      findUnique.mockRestore();
    }

    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      name: `Fixed ${stamp}`,
      bio: "Admin bio",
      nameEdited: true,
      bioEdited: true,
    });
  });

  it("keeps an edit saved after the import's upsert, before it writes the name", async () => {
    const info = {
      ...authorInfo("makerworld", "edit-race-late", `Site name ${stamp}`),
      links: ["https://example.com/a"],
    };
    const author = (await upsertAuthorFromImport(info))!;
    const upsert = prisma.author.upsert.bind(prisma.author);
    // The upsert's row still says nothing was edited; the admin's save lands right after it.
    const spied = vi.spyOn(prisma.author, "upsert").mockImplementationOnce(((args: Parameters<typeof upsert>[0]) =>
      upsert(args).then(async (row) => {
        await editAuthor(author.id, { name: `Fixed ${stamp}`, links: ["https://example.com/admin"] });
        return row;
      })) as never);
    try {
      await upsertAuthorFromImport({ ...info, name: `New site name ${stamp}`, links: ["https://example.com/b"] });
    } finally {
      spied.mockRestore();
    }

    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      name: `Fixed ${stamp}`,
      links: ["https://example.com/admin"],
    });
  });

  it("still finds an author by the site's name once an admin renames them, for models that know only the name", async () => {
    const info = authorInfo("makerworld", "renamed", `SiteName${stamp}`);
    const author = (await upsertAuthorFromImport(info))!;
    await editAuthor(author.id, { name: `Shown name ${stamp}` });
    const print = await unattributedPrint("renamed", "makerworld", `SiteName${stamp}`);
    // Their next import links it, as it would any model that knows them only by name.
    await upsertAuthorFromImport(info);
    expect(await authorOf(print.id)).toBe(author.id);
    // A rename on the site is followed; the name shown stays the admin's.
    await upsertAuthorFromImport({ ...info, name: `NewSiteName${stamp}` });
    expect(await authorIdByName("makerworld", `NewSiteName${stamp}`)).toBe(author.id);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).name).toBe(`Shown name ${stamp}`);
  });

  it("leaves an author's names from one import when two cross, never the site's name of one and the other's", async () => {
    const info = authorInfo("makerworld", "crossing", `First name ${stamp}`, `first_${stamp}`);
    const author = (await upsertAuthorFromImport(info))!;
    const upsert = prisma.author.upsert.bind(prisma.author);
    // A second import runs from start to end between the first one's upsert and its other writes.
    const spied = vi.spyOn(prisma.author, "upsert").mockImplementationOnce(((args: Parameters<typeof upsert>[0]) =>
      upsert(args).then(async (row) => {
        await upsertAuthorFromImport({ ...info, name: `Second name ${stamp}`, handle: `second_${stamp}` });
        return row;
      })) as never);
    try {
      await upsertAuthorFromImport({ ...info, name: `Third name ${stamp}`, handle: `third_${stamp}` });
    } finally {
      spied.mockRestore();
    }

    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      name: `Third name ${stamp}`,
      sourceName: `Third name ${stamp}`,
      handle: `third_${stamp}`,
    });
  });

  it("rewrites LICENSE.txt for a saved name that matches the one it read: an import may have renamed them since", async () => {
    const info = authorInfo("makerworld", "edit-licence", `Licence name ${stamp}`);
    const author = (await upsertAuthorFromImport(info))!;
    const read = prisma.author.findUnique.bind(prisma.author);
    const findMany = vi.spyOn(prisma.print, "findMany");
    // The import renames them, and rewrites their files, between the save's read and its write.
    const findUnique = vi.spyOn(prisma.author, "findUnique").mockImplementationOnce(((
      args: Parameters<typeof read>[0],
    ) =>
      read(args).then(async (found) => {
        await upsertAuthorFromImport({ ...info, name: `Site rename ${stamp}` });
        findMany.mockClear();
        return found;
      })) as never);
    try {
      await editAuthor(author.id, { name: `Licence name ${stamp}` });
      // syncAuthorLicenseFiles starts by finding the author's models.
      expect(findMany.mock.calls.some(([args]) => args?.where?.authorId === author.id)).toBe(true);
    } finally {
      findUnique.mockRestore();
      findMany.mockRestore();
    }
  });
});
