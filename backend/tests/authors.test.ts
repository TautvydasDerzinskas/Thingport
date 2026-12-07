import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { URLS } from "../src/providers/index.generated";
import { authorProfileUrl } from "../src/services/authorProfileUrl";
import {
  authorIdByName,
  editAuthor,
  isAuthorLinked,
  linkUnattributedPrints,
  upsertAuthorFromImport,
} from "../src/services/authorService";
import { createPrint } from "../src/services/printCreation";
import type { ImportedAuthorInfo } from "../src/services/importResolvers";
import { getLicenseFiles, setLicenseFiles } from "../src/services/settingsService";
import { place } from "../src/modelFiles/journal";
import { HttpError } from "../src/utils/fileUtils";

// The journal as it is, with `place` open to a test that has another file take a path as it's placed.
vi.mock("../src/modelFiles/journal", async (importOriginal) => {
  const journal = await importOriginal<typeof import("../src/modelFiles/journal")>();
  return { ...journal, place: vi.fn<typeof journal.place>(journal.place) };
});

// The service as it is, with the claim lookup open to a test that has it fail.
vi.mock("../src/services/authorService", async (importOriginal) => {
  const service = await importOriginal<typeof import("../src/services/authorService")>();
  return { ...service, isAuthorLinked: vi.fn<typeof service.isAuthorLinked>(service.isAuthorLinked) };
});

const stage = vi.hoisted(() => ({
  // The next transaction fails before it starts, as when the database drops the connection.
  transactionFails: false,
  // Run as it fails: what happened meanwhile.
  beforeFailing: null as (() => Promise<unknown>) | null,
  // The next interactive transaction's client, as its callback is to see it.
  transactionClient: null as ((tx: Record<string, unknown>) => Record<string, unknown>) | null,
}));
vi.mock("../src/db", async (original) => {
  const actual = await original<typeof import("../src/db")>();
  return {
    ...actual,
    prisma: new Proxy(actual.prisma, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (prop === "$transaction" && stage.transactionClient) {
          const client = stage.transactionClient;
          stage.transactionClient = null;
          return (run: (tx: Record<string, unknown>) => Promise<unknown>) =>
            (value as (run: (tx: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>).call(target, (tx) =>
              run(client(tx)),
            );
        }
        if (prop !== "$transaction" || !stage.transactionFails) return value;
        stage.transactionFails = false;
        const meanwhile = stage.beforeFailing;
        stage.beforeFailing = null;
        return async () => {
          await meanwhile?.();
          throw new Error("connection lost");
        };
      },
    }),
  };
});

// Name-only models link to an author record, but only when the match is unambiguous.

const app = createApp();
const stamp = Date.now();
let userId: string;
let memberToken: string;
let adminToken: string;

beforeAll(async () => {
  // The admin first, as admin.test.ts does: on an empty database the first account is made the owner, and a member
  // registered first and then demoted would leave a second owner behind.
  const email = `author-admin-${stamp}@example.com`;
  const admin = await request(app)
    .post("/api/register")
    .send({ displayName: "Author Admin", email, password: "password123" });
  if (!admin.body.user?.id)
    throw new Error(`Couldn't register the admin: ${admin.status} ${JSON.stringify(admin.body)}`);
  await prisma.user.update({ where: { id: admin.body.user.id }, data: { role: "ADMIN" } });
  // Logged in again after the role changes, as admin.test.ts does.
  adminToken = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;

  const res = await request(app)
    .post("/api/register")
    .send({
      displayName: "Author Linking Test",
      email: `author-linking-${stamp}@example.com`,
      password: "password123",
    });
  if (res.body.user?.role !== "MEMBER") {
    throw new Error(`Couldn't register the member: ${res.status} ${JSON.stringify(res.body)}`);
  }
  userId = res.body.user.id;
  memberToken = (
    await request(app)
      .post("/api/login")
      .send({ email: `author-linking-${stamp}@example.com`, password: "password123" })
  ).body.token;
  if (!adminToken || !memberToken) throw new Error("Couldn't sign in the admin and the member");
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

const STL =
  "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";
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

describe("two first imports of an author at once", () => {
  it("keeps the later one's profile when both miss the row", async () => {
    const info = { ...authorInfo("makerworld", "first-race", `Racer ${stamp}`), bio: "This import's bio" };
    const upsert = prisma.author.upsert.bind(prisma.author);
    // The other import creates the author between this one's read and its create, so the create fails for real.
    const spied = vi
      .spyOn(prisma.author, "upsert")
      .mockImplementationOnce(((args: Parameters<typeof upsert>[0]) =>
        prisma.author
          .create({ data: { ...args.create, bio: "The other import's bio" } })
          .then(() => prisma.author.create({ data: args.create }))) as never);
    let author;
    try {
      author = await upsertAuthorFromImport(info);
    } finally {
      spied.mockRestore();
    }

    expect(author).not.toBeNull();
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author!.id } })).bio).toBe("This import's bio");
  });
});

describe("an import that replaces an author's links", () => {
  it("keeps their page on the site that only the old links had, when the import brings none", async () => {
    const externalId = `legacy-page-${stamp}`;
    const id = `printables:${externalId}`;
    // From before profileUrl: the page the site gave without its scheme, which the migration passed over.
    await prisma.author.create({
      data: {
        id,
        provider: "printables",
        externalId,
        name: `Legacy ${stamp}`,
        links: [`printables.com/@legacy${stamp}`],
      },
    });
    await upsertAuthorFromImport({
      ...authorInfo("printables", "legacy-page", `Legacy ${stamp}`),
      links: ["https://shop.example.com/legacy"],
    });
    const author = await prisma.author.findUniqueOrThrow({ where: { id } });
    expect(author.links).toEqual(["https://shop.example.com/legacy"]);
    expect(author.profileUrl).toBe(`https://printables.com/@legacy${stamp}`);
  });

  it("keeps it too when the page stored for them is on another site, as the migration copied for some", async () => {
    const externalId = `offsite-page-${stamp}`;
    const id = `printables:${externalId}`;
    await prisma.author.create({
      data: {
        id,
        provider: "printables",
        externalId,
        name: `Offsite ${stamp}`,
        links: ["https://shop.example.com/offsite", `https://www.printables.com/@offsite${stamp}`],
        profileUrl: "https://shop.example.com/offsite",
      },
    });
    await upsertAuthorFromImport({
      ...authorInfo("printables", "offsite-page", `Offsite ${stamp}`),
      links: ["https://shop.example.com/new"],
    });
    const author = await prisma.author.findUniqueOrThrow({ where: { id } });
    expect(author.links).toEqual(["https://shop.example.com/new"]);
    expect(author.profileUrl).toBe(`https://www.printables.com/@offsite${stamp}`);
  });
});

describe("an import that finds the author made again meanwhile", () => {
  it("has their LICENSE.txt files follow its names, as after a rename", async () => {
    const info = authorInfo("makerworld", "made-again", `Made again ${stamp}`);
    const { id } = (await upsertAuthorFromImport(info))!;
    // The row isn't there when the refresh locks it (deleted with its last model) and is by its writes (another import
    // made it again). Same names: only the missing row says the files may name someone else.
    stage.transactionClient = (tx) =>
      new Proxy(tx, {
        get: (target, prop) =>
          prop === "$queryRaw"
            ? (...args: unknown[]) =>
                (target.$queryRaw as (...a: unknown[]) => Promise<unknown>)(...args).then(() => [])
            : Reflect.get(target, prop),
      });
    const findMany = vi.spyOn(prisma.print, "findMany");
    let calls: unknown[][];
    try {
      await upsertAuthorFromImport(info);
      calls = [...findMany.mock.calls];
    } finally {
      stage.transactionClient = null;
      findMany.mockRestore();
    }
    expect(calls).toContainEqual([expect.objectContaining({ where: expect.objectContaining({ authorId: id }) })]);
  });
});

describe("an import whose refresh of the author fails", () => {
  it("makes the author again when they were deleted before the refresh, rather than hand back a row that's gone", async () => {
    const id = `makerworld:refresh-gone-${stamp}`;
    stage.transactionFails = true;
    // Their last model is deleted between the upsert and the refresh.
    stage.beforeFailing = () => prisma.author.delete({ where: { id } });
    let author;
    try {
      author = await upsertAuthorFromImport(authorInfo("makerworld", "refresh-gone", `Gone ${stamp}`));
    } finally {
      stage.transactionFails = false;
      stage.beforeFailing = null;
    }
    expect(author?.id).toBe(id);
    expect(await prisma.author.findUnique({ where: { id } })).toMatchObject({ name: `Gone ${stamp}` });
  });

  it("still hands back the author it made, so its model is linked to them", async () => {
    stage.transactionFails = true;
    let author;
    try {
      author = await upsertAuthorFromImport(authorInfo("makerworld", "refresh-fails", `Refresh ${stamp}`));
      // The refresh did run into the failure.
      expect(stage.transactionFails).toBe(false);
    } finally {
      stage.transactionFails = false;
    }
    expect(author).toMatchObject({ id: `makerworld:refresh-fails-${stamp}`, name: `Refresh ${stamp}` });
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

  it("keeps an author an admin edited, so the next import of them doesn't undo the edits", async () => {
    const edited = (await upsertAuthorFromImport(authorInfo("makerworld", "orphan-edited", `Orphan ${stamp}`)))!;
    await editAuthor(edited.id, { bio: `Admin bio ${stamp}` });
    const name = `orphan-edited-${stamp}`;
    const going = await prisma.print.create({
      data: { userId, name, nameNormalized: name, authorId: edited.id },
    });

    expect((await request(app).delete(`/api/print/${going.id}`).set(auth(memberToken))).status).toBe(200);

    expect(await prisma.author.findUnique({ where: { id: edited.id } })).toMatchObject({
      bio: `Admin bio ${stamp}`,
      bioEdited: true,
    });
  });
});

describe("reading an author", () => {
  it("says one that isn't there is gone, with a code the page can tell from a proxy's 404", async () => {
    const res = await request(app).get(`/api/author/makerworld:gone-${stamp}`).set(auth(memberToken));
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "AUTHOR_NOT_FOUND" });
  });
});

describe("editing an author", () => {
  let previousLicenseFiles = true;

  beforeAll(async () => {
    previousLicenseFiles = await getLicenseFiles();
    await setLicenseFiles(true);
  });

  afterAll(async () => {
    // Files share one database; leave the setting as this file found it.
    await setLicenseFiles(previousLicenseFiles);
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

  it("refuses a save with nothing it knows to change, as a misspelt field, and counts no write", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-empty", `Empty ${stamp}`)))!;
    for (const body of [{}, { display_name: "New name" }]) {
      const res = await request(app).patch(`/api/author/${author.id}`).set(auth(adminToken)).send(body);
      expect(res.status).toBe(400);
    }
    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      name: `Empty ${stamp}`,
      version: author.version,
    });
  });

  it("keeps as many links as an import stored, but adds none past the limit", async () => {
    const links = Array.from({ length: 7 }, (_, i) => `https://example.com/link-${i}`);
    const author = (await upsertAuthorFromImport({
      ...authorInfo("makerworld", "edit-many", `Many ${stamp}`),
      links,
    }))!;
    const send = (sent: string[]) =>
      request(app).patch(`/api/author/${author.id}`).set(auth(adminToken)).send({ links: sent });
    const more = await send([...links, "https://example.com/link-7"]);
    expect(more.status).toBe(400);
    expect(more.body.detail).toBe("Up to 7 links");
    expect((await send(links.slice(1))).status).toBe(200);

    // An author with fewer keeps to the limit.
    const few = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-few", `Few ${stamp}`)))!;
    const res = await request(app)
      .patch(`/api/author/${few.id}`)
      .set(auth(adminToken))
      .send({ links: links.slice(0, 6) });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe("Up to 5 links");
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

  it("drops the old bio's translation when an import brings a new bio without one, and keeps the bio for a translation alone", async () => {
    const info = {
      ...authorInfo("makerworld", "bio-translation", `Site name ${stamp}`),
      bio: "Senas aprašymas",
      bioTranslated: "Old bio",
    };
    const author = (await upsertAuthorFromImport(info))!;

    await upsertAuthorFromImport({ ...info, bio: null, bioTranslated: "Old bio, retranslated" });
    let after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.bio).toBe("Senas aprašymas");
    expect(after.bioTranslated).toBe("Old bio, retranslated");

    await upsertAuthorFromImport({ ...info, bio: "Naujas aprašymas", bioTranslated: null });
    after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.bio).toBe("Naujas aprašymas");
    expect(after.bioTranslated).toBeNull();
  });

  it("keeps the translation when an import brings the same bio without one", async () => {
    const info = {
      ...authorInfo("makerworld", "bio-same", `Site name ${stamp}`),
      bio: "Labas",
      bioTranslated: "Hello",
    };
    const author = (await upsertAuthorFromImport(info))!;

    await upsertAuthorFromImport({ ...info, bioTranslated: null });
    let after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.bio).toBe("Labas");
    expect(after.bioTranslated).toBe("Hello");

    await upsertAuthorFromImport({ ...info, bioTranslated: "Hi" });
    after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.bioTranslated).toBe("Hi");
  });

  it("keeps an edit saved while an import was on its way", async () => {
    const info = { ...authorInfo("makerworld", "edit-race", `Site name ${stamp}`), bio: "Site bio" };
    const author = (await upsertAuthorFromImport(info))!;
    const upsert = prisma.author.upsert.bind(prisma.author);
    // The admin's save lands after the import has begun, before it reads the author.
    const spied = vi
      .spyOn(prisma.author, "upsert")
      .mockImplementationOnce(((args: Parameters<typeof upsert>[0]) =>
        editAuthor(author.id, { name: `Fixed ${stamp}`, bio: "Admin bio" }).then(() => upsert(args))) as never);
    try {
      await upsertAuthorFromImport({ ...info, name: `New site name ${stamp}`, bio: "New site bio" });
    } finally {
      spied.mockRestore();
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

  it("says when a LICENSE.txt kept the old name, and Retry rewrites it from the name stored now, saving nothing", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "edit-license", `Licensed ${stamp}`)))!;
    const upload = await request(app)
      .post("/api/upload")
      .set(auth(memberToken))
      .attach("files", Buffer.from(STL), `licensed-${stamp}.stl`);
    const printId = upload.body.prints[0].id as string;
    // LICENSE.txt names the author when the model has no creator of its own.
    await prisma.print.update({ where: { id: printId }, data: { authorId: author.id, creator: null } });
    await request(app).post(`/api/print/${printId}/meta`).set(auth(memberToken)).send({ license: "MIT" }).expect(200);
    const [file] = await prisma.printFile.findMany({ where: { printId, role: "LICENSE" } });
    const licensePath = path.join(STORAGE, file.storagePath);
    expect(fs.readFileSync(licensePath, "utf8")).toContain(`Licensed ${stamp}`);

    // A folder where the rewrite writes its temporary file: the write fails, as on a full or read-only disk. The name
    // is the one writeAtomically in src/services/licenseFile.ts gives it (`${destination}.${process.pid}.tmp`): if
    // that changes, change this too, or the write succeeds and this test fails.
    const blocker = `${licensePath}.${process.pid}.tmp`;
    fs.mkdirSync(blocker);
    try {
      const res = await request(app)
        .patch(`/api/author/${author.id}`)
        .set(auth(adminToken))
        .send({ name: `Renamed ${stamp}` });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: `Renamed ${stamp}`, license_sync_failed: true });
      expect(fs.readFileSync(licensePath, "utf8")).toContain(`Licensed ${stamp}`);
      // Another admin renames them while the files still can't be written.
      const later = await request(app)
        .patch(`/api/author/${author.id}`)
        .set(auth(adminToken))
        .send({ name: `Later ${stamp}` });
      expect(later.body.license_sync_failed).toBe(true);
    } finally {
      fs.rmSync(blocker, { recursive: true, force: true });
    }

    await request(app).post(`/api/author/${author.id}/license-files`).set(auth(memberToken)).expect(403);
    // The first admin's Retry: the files take the name stored now, and the later name stands.
    const retried = await request(app).post(`/api/author/${author.id}/license-files`).set(auth(adminToken));
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ name: `Later ${stamp}`, license_sync_failed: false });
    const text = fs.readFileSync(licensePath, "utf8");
    expect(text).toContain(`Later ${stamp}`);
    expect(text).not.toContain(`Licensed ${stamp}`);
  });

  it("counts a LICENSE.txt another file's path kept from being placed as one left to retry", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "license-taken", `Taken ${stamp}`)))!;
    const upload = await request(app)
      .post("/api/upload")
      .set(auth(memberToken))
      .attach("files", Buffer.from(STL), `taken-${stamp}.stl`);
    const printId = upload.body.prints[0].id as string;
    await prisma.print.update({ where: { id: printId }, data: { authorId: author.id, creator: null } });
    const real = vi.mocked(place).getMockImplementation()!;
    // Each LICENSE.txt finds its path taken as it's placed; every other file goes in as usual.
    vi.mocked(place).mockImplementation(async (op, staged, candidates) => {
      if (candidates.some((candidate) => path.basename(candidate) === "LICENSE.txt")) throw new HttpError(409, "Taken");
      return real(op, staged, candidates);
    });
    try {
      await request(app).post(`/api/print/${printId}/meta`).set(auth(memberToken)).send({ license: "MIT" }).expect(200);
      expect(await prisma.printFile.count({ where: { printId, role: "LICENSE" } })).toBe(0);
      const res = await request(app)
        .patch(`/api/author/${author.id}`)
        .set(auth(adminToken))
        .send({ name: `Renamed ${stamp}` });
      expect(res.body).toMatchObject({ name: `Renamed ${stamp}`, license_sync_failed: true });
    } finally {
      vi.mocked(place).mockImplementation(real);
    }
  });

  const isLicence = (candidates: string[]) => candidates.some((c) => path.basename(c) === "LICENSE.txt");

  /** An author with a model whose LICENSE.txt couldn't be placed when its licence was saved: one for a Retry to write. */
  async function withLicenceToWrite(externalId: string) {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", externalId, `Retry ${stamp}`)))!;
    const upload = await request(app)
      .post("/api/upload")
      .set(auth(memberToken))
      .attach("files", Buffer.from(STL), `${externalId}-${stamp}.stl`);
    const printId = upload.body.prints[0].id as string;
    await prisma.print.update({ where: { id: printId }, data: { authorId: author.id, creator: null } });
    const real = vi.mocked(place).getMockImplementation()!;
    vi.mocked(place).mockImplementation(async (op, staged, candidates) => {
      if (isLicence(candidates)) throw new HttpError(409, "Taken");
      return real(op, staged, candidates);
    });
    try {
      await request(app).post(`/api/print/${printId}/meta`).set(auth(memberToken)).send({ license: "MIT" }).expect(200);
    } finally {
      vi.mocked(place).mockImplementation(real);
    }
    return { author, real };
  }

  it("answers a Retry with the author as the rewrite left them, and keeps it offered after a write meanwhile", async () => {
    const { author, real } = await withLicenceToWrite("retry-after");
    // Another save lands while the Retry writes it: it may have renamed them and back, and the names alone can't say.
    let saved = 0;
    vi.mocked(place).mockImplementation(async (op, staged, candidates) => {
      if (isLicence(candidates)) {
        saved = (await prisma.author.update({ where: { id: author.id }, data: { version: { increment: 1 } } })).version;
      }
      return real(op, staged, candidates);
    });
    try {
      const res = await request(app).post(`/api/author/${author.id}/license-files`).set(auth(adminToken)).expect(200);
      expect(saved).toBeGreaterThan(author.version);
      expect(res.body).toMatchObject({ version: saved, license_sync_failed: true });
    } finally {
      vi.mocked(place).mockImplementation(real);
    }
  });

  it("doesn't call a Retry done when the author was renamed while it wrote: the files may name them as before", async () => {
    const { author, real } = await withLicenceToWrite("retry-renamed");
    vi.mocked(place).mockImplementation(async (op, staged, candidates) => {
      // The text placed was made from the name before this one.
      if (isLicence(candidates))
        await prisma.author.update({ where: { id: author.id }, data: { name: `Midway ${stamp}` } });
      return real(op, staged, candidates);
    });
    try {
      const res = await request(app).post(`/api/author/${author.id}/license-files`).set(auth(adminToken)).expect(200);
      expect(res.body).toMatchObject({ name: `Midway ${stamp}`, license_sync_failed: true });
    } finally {
      vi.mocked(place).mockImplementation(real);
    }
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
    const upload = await request(app)
      .post("/api/upload")
      .set(auth(memberToken))
      .attach("files", Buffer.from(STL), `licence-${stamp}.stl`);
    const printId = upload.body.prints[0].id as string;
    // LICENSE.txt names the author when the model has no creator of its own.
    await prisma.print.update({ where: { id: printId }, data: { authorId: author.id, creator: null } });
    await request(app).post(`/api/print/${printId}/meta`).set(auth(memberToken)).send({ license: "MIT" }).expect(200);
    const [file] = await prisma.printFile.findMany({ where: { printId, role: "LICENSE" } });
    const licensePath = path.join(STORAGE, file.storagePath);

    const read = prisma.author.findUnique.bind(prisma.author);
    // The import renames them, and rewrites their files, between the save's read and its write.
    const findUnique = vi.spyOn(prisma.author, "findUnique").mockImplementationOnce(((
      args: Parameters<typeof read>[0],
    ) =>
      read(args).then(async (found) => {
        await upsertAuthorFromImport({ ...info, name: `Site rename ${stamp}` });
        return found;
      })) as never);
    try {
      await editAuthor(author.id, { name: `Licence name ${stamp}` });
    } finally {
      findUnique.mockRestore();
    }

    const text = fs.readFileSync(licensePath, "utf8");
    expect(text).toContain(`Licence name ${stamp}`);
    expect(text).not.toContain(`Site rename ${stamp}`);
  });
  it("rewrites LICENSE.txt when an import begun before the author existed renames the one another import made", async () => {
    const info = authorInfo("makerworld", "first-crossing", `First import ${stamp}`);
    let licensePath = "";
    const upsert = prisma.author.upsert.bind(prisma.author);
    // The other import makes the author, and their model's LICENSE.txt, before this one's upsert reads the row.
    const spied = vi.spyOn(prisma.author, "upsert").mockImplementationOnce(((args: Parameters<typeof upsert>[0]) =>
      (async () => {
        const author = (await upsertAuthorFromImport(info))!;
        const upload = await request(app)
          .post("/api/upload")
          .set(auth(memberToken))
          .attach("files", Buffer.from(STL), `first-crossing-${stamp}.stl`);
        const printId = upload.body.prints[0].id as string;
        await prisma.print.update({ where: { id: printId }, data: { authorId: author.id, creator: null } });
        await request(app).post(`/api/print/${printId}/meta`).set(auth(memberToken)).send({ license: "MIT" });
        const [file] = await prisma.printFile.findMany({ where: { printId, role: "LICENSE" } });
        licensePath = path.join(STORAGE, file.storagePath);
        return upsert(args);
      })()) as never);
    try {
      await upsertAuthorFromImport({ ...info, name: `Second import ${stamp}` });
    } finally {
      spied.mockRestore();
    }

    const text = fs.readFileSync(licensePath, "utf8");
    expect(text).toContain(`Second import ${stamp}`);
    expect(text).not.toContain(`First import ${stamp}`);
  });

  it("saves nothing when it can't tell whether the author is claimed", async () => {
    const author = (await upsertAuthorFromImport(authorInfo("makerworld", "claim-lookup", `Lookup ${stamp}`)))!;
    vi.mocked(isAuthorLinked).mockRejectedValueOnce(new Error("connection lost"));
    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ name: `Renamed ${stamp}` });
    expect(res.status).toBe(500);
    expect((await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).name).toBe(`Lookup ${stamp}`);
  });

  it("raises the author's version with every write, so the page can tell the later of two copies", async () => {
    const info = authorInfo("makerworld", "versioned", `Versioned ${stamp}`);
    const created = (await upsertAuthorFromImport(info))!;
    const { author: edited } = await editAuthor(created.id, { bio: "Admin bio" });
    expect(edited.version).toBeGreaterThan(created.version);
    const imported = (await upsertAuthorFromImport({ ...info, handle: `versioned_${stamp}` }))!;
    expect(imported.version).toBeGreaterThan(edited.version);
    const read = await request(app).get(`/api/author/${created.id}`).set(auth(memberToken));
    expect(read.body.version).toBe(imported.version);
    // And when the row was made: an author made again after being deleted starts their version over.
    expect(read.body.created_at).toBe(created.createdAt.toISOString());
  });

  it("doesn't match a model on a name an admin gave someone else", async () => {
    const alice = (await upsertAuthorFromImport(authorInfo("makerworld", "edited-alice", `Alice${stamp}`)))!;
    await editAuthor(alice.id, { name: `Bob${stamp}` });
    const bob = (await upsertAuthorFromImport(authorInfo("makerworld", "real-bob", `Bob${stamp}`)))!;
    expect(await authorIdByName("makerworld", `Bob${stamp}`)).toBe(bob.id);
  });
});

describe("an author's page on the provider", () => {
  const printablesPage = (handle: string) => `https://www.printables.com/@${handle}`;
  const printablesAuthor = (externalId: string, handle: string) => ({
    ...authorInfo("printables", externalId, `Maker ${stamp}`, handle),
    links: [printablesPage(handle)],
  });

  it("is kept from the import, and stays when an admin takes it out of the links", async () => {
    const author = (await upsertAuthorFromImport(printablesAuthor("page-kept", `kept_${stamp}`)))!;
    expect(author.profileUrl).toBe(printablesPage(`kept_${stamp}`));

    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ links: ["https://example.com/shop"] });
    expect(res.status).toBe(200);
    expect(res.body.links).toEqual(["https://example.com/shop"]);
    expect(res.body.profile_url).toBe(printablesPage(`kept_${stamp}`));
    const read = await request(app).get(`/api/author/${author.id}`).set(auth(memberToken));
    expect(read.body.profile_url).toBe(printablesPage(`kept_${stamp}`));
  });

  it("is saved from the imported links when an admin first edits them, for an author the migration passed over", async () => {
    // From before the column, with the page given without its scheme: the migration left profileUrl empty.
    const author = (await upsertAuthorFromImport(printablesAuthor("page-unmigrated", `bare_${stamp}`)))!;
    await prisma.author.update({
      where: { id: author.id },
      data: { profileUrl: null, links: [`printables.com/@bare_${stamp}`] },
    });

    const res = await request(app).patch(`/api/author/${author.id}`).set(auth(adminToken)).send({ links: [] });
    expect(res.status).toBe(200);
    expect(res.body.profile_url).toBe(`https://printables.com/@bare_${stamp}`);
    const stored = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(stored.profileUrl).toBe(`https://printables.com/@bare_${stamp}`);
  });

  it("is saved from the imported links when an admin first edits them, over a stored page on another site", async () => {
    const author = (await upsertAuthorFromImport(printablesAuthor("page-offsite-edit", `edit_${stamp}`)))!;
    await prisma.author.update({ where: { id: author.id }, data: { profileUrl: "https://example.com/shop" } });

    const res = await request(app).patch(`/api/author/${author.id}`).set(auth(adminToken)).send({ links: [] });
    expect(res.status).toBe(200);
    expect(res.body.profile_url).toBe(printablesPage(`edit_${stamp}`));
    const stored = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(stored.profileUrl).toBe(printablesPage(`edit_${stamp}`));
  });

  it("keeps the page an import saved while an admin's first links edit was on its way", async () => {
    // From before the column, as above: profileUrl empty, the page in the links without its scheme.
    const info = printablesAuthor("page-race", `old_${stamp}`);
    const author = (await upsertAuthorFromImport(info))!;
    await prisma.author.update({
      where: { id: author.id },
      data: { profileUrl: null, links: [`printables.com/@old_${stamp}`] },
    });

    const read = prisma.author.findUnique.bind(prisma.author);
    // The creator's next import, under a new handle, saves their page after the save has read the author.
    const findUnique = vi.spyOn(prisma.author, "findUnique").mockImplementationOnce(((
      args: Parameters<typeof read>[0],
    ) =>
      read(args).then(async (found) => {
        await upsertAuthorFromImport(printablesAuthor("page-race", `new_${stamp}`));
        return found;
      })) as never);
    try {
      await editAuthor(author.id, { links: [] });
    } finally {
      findUnique.mockRestore();
    }

    expect(await prisma.author.findUniqueOrThrow({ where: { id: author.id } })).toMatchObject({
      profileUrl: printablesPage(`new_${stamp}`),
      links: [],
      linksEdited: true,
    });
  });

  it("follows the site on the next import, while the links an admin edited stay", async () => {
    const author = (await upsertAuthorFromImport(printablesAuthor("page-moved", `before_${stamp}`)))!;
    await request(app).patch(`/api/author/${author.id}`).set(auth(adminToken)).send({ links: [] }).expect(200);

    // The creator changed their handle on Printables.
    await upsertAuthorFromImport(printablesAuthor("page-moved", `after_${stamp}`));
    const after = await prisma.author.findUniqueOrThrow({ where: { id: author.id } });
    expect(after.profileUrl).toBe(printablesPage(`after_${stamp}`));
    expect(after.links).toEqual([]);
  });

  it("isn't a stored link that's no creator's page: the migration took an old import's first link, which wasn't always one", async () => {
    const author = (await upsertAuthorFromImport(printablesAuthor("page-offsite", `off_${stamp}`)))!;
    const read = async (stored: string) => {
      await prisma.author.update({ where: { id: author.id }, data: { profileUrl: stored } });
      return (await request(app).get(`/api/author/${author.id}`).set(auth(memberToken))).body.profile_url;
    };
    // A page on another site, and a model of theirs on this one.
    expect(await read("https://example.com/shop")).toBe(printablesPage(`off_${stamp}`));
    expect(await read("https://www.printables.com/model/123456-benchy")).toBe(printablesPage(`off_${stamp}`));
  });

  it("is built from the id where the provider does, whatever the links say", async () => {
    // MakerWorld's links are the creator's bio's.
    const author = (await upsertAuthorFromImport({
      ...authorInfo("makerworld", "page-id", `Maker ${stamp}`),
      links: ["https://www.youtube.com/@maker"],
    }))!;
    const read = await request(app).get(`/api/author/${author.id}`).set(auth(memberToken));
    expect(read.body.profile_url).toBe(URLS.makerworld.authorUrl!(author.externalId));
  });

  it("is never taken from links an admin edited, though the page the provider builds from the id still is", async () => {
    // A Printables import without a handle: no page of theirs, and no links.
    const author = (await upsertAuthorFromImport(authorInfo("printables", "page-edited", `Maker ${stamp}`)))!;
    expect(author.profileUrl).toBeNull();
    const added = printablesPage(`another_${stamp}`);
    const res = await request(app)
      .patch(`/api/author/${author.id}`)
      .set(auth(adminToken))
      .send({ links: [added] });
    expect(res.body).toMatchObject({ links: [added], profile_url: null });

    // MakerWorld authors from before the column keep none stored (the migration leaves them): it's built from the id.
    const maker = (await upsertAuthorFromImport(authorInfo("makerworld", "page-edited", `Maker ${stamp}`)))!;
    await prisma.author.update({ where: { id: maker.id }, data: { profileUrl: null } });
    await request(app)
      .patch(`/api/author/${maker.id}`)
      .set(auth(adminToken))
      .send({ links: [added] })
      .expect(200);
    const read = await request(app).get(`/api/author/${maker.id}`).set(auth(memberToken));
    expect(read.body.profile_url).toBe(URLS.makerworld.authorUrl!(maker.externalId));
  });

  it("takes a link a site gave without its scheme as the https address the page shows", () => {
    const links = ["printables.com/@maker_4242"];
    expect(authorProfileUrl({ provider: "printables", externalId: "1", links })).toBe(
      "https://printables.com/@maker_4242",
    );
  });

  it("is never a Printables model or collection, or a page on another site", () => {
    const found = (links: string[]) => authorProfileUrl({ provider: "printables", externalId: "1", links });
    expect(
      found([
        "https://www.printables.com/model/123456-benchy",
        "https://www.printables.com/@maker/collections/456",
        "https://www.printables.com/de/@maker",
      ]),
    ).toBe("https://www.printables.com/de/@maker");
    expect(found(["https://www.printables.com/model/123456-benchy", "https://example.com/@maker"])).toBeNull();
  });

  it("is never the site's home page, for a site that can't tell a creator's page apart", () => {
    const found = (links: string[]) => authorProfileUrl({ provider: "thingiverse", externalId: "1", links });
    expect(found(["https://www.thingiverse.com/"])).toBeNull();
    expect(found(["https://www.thingiverse.com/", "https://www.thingiverse.com/maker_4242"])).toBe(
      "https://www.thingiverse.com/maker_4242",
    );
  });

  it("passes over a link the site's parsers can't read, rather than fail", () => {
    // A likes page whose nickname is a broken escape: Cults3D's parsers decode it, and throw.
    const links = ["https://cults3d.com/en/users/%E0%A4%A/likes", "https://cults3d.com/en/users/maker_4242"];
    expect(() => URLS.cults3d.parseList(links[0])).toThrow("URI malformed");
    expect(authorProfileUrl({ provider: "cults3d", externalId: "1", links })).toBe(links[1]);
  });

  it("reads a link with a port, or with its scheme's slashes left out, as the web app's editor does", () => {
    const found = (link: string) => authorProfileUrl({ provider: "thingiverse", externalId: "1", links: [link] });
    expect(found("thingiverse.com:443/maker_4242")).toBe("https://thingiverse.com:443/maker_4242");
    expect(found("https:thingiverse.com/maker_4242")).toBe("https://thingiverse.com/maker_4242");
  });

  it("is never an OwlCAD link: it keeps no page for a creator, and their one link is where the part came from", () => {
    const links = ["https://owlcad.com/library/brick-kit"];
    expect(authorProfileUrl({ provider: "owlcad", externalId: "brick maker", links })).toBeNull();
  });

  it("isn't built from an id that isn't one plain segment of the page's path", () => {
    const built = (externalId: string) => authorProfileUrl({ provider: "makerworld", externalId, links: [] });
    expect(built("1/../../models")).toBeNull();
    expect(built("12345")).toBe(URLS.makerworld.authorUrl!("12345"));
  });

  it("has none for a site it doesn't know", () => {
    const links = ["https://example.com/me"];
    expect(authorProfileUrl({ provider: "somewhere-else", externalId: "1", links })).toBeNull();
  });
});
