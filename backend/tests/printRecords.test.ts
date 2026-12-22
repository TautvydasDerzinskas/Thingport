import fs from "node:fs";
import { join } from "node:path";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";

const app = createApp();
let token: string;
let otherToken: string;
let id: string;
const users: string[] = [];
const auth = () => ({ Authorization: `Bearer ${token}` });
const input = { printedOn: "2026-01-15", quantity: 2, printer: "A1", filament: "PLA", notes: "0.2 mm layers" };

beforeAll(async () => {
  for (let i = 0; i < 2; i++) {
    const res = await request(app)
      .post("/api/register")
      .send({
        displayName: "Print records",
        email: `print-records-${Date.now()}-${i}@example.com`,
        password: "password123",
      });
    if (res.status !== 200) throw new Error("Registration failed");
    users.push(res.body.user.id);
    if (i === 0) token = res.body.token;
    else otherToken = res.body.token;
  }
  const upload = await request(app)
    .post("/api/upload")
    .set(auth())
    .attach(
      "files",
      Buffer.from(
        "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n",
      ),
      "part.stl",
    );
  if (upload.status !== 200) throw new Error("Upload failed");
  id = upload.body.prints[0].id;
});
afterAll(async () => {
  if (id) await request(app).delete(`/api/print/${id}`).set(auth());
  await prisma.user.deleteMany({ where: { id: { in: users } } });
});

it("records backdated metadata and quantity, persists history, and removes only that record's copies", async () => {
  // A download or a slicer open isn't a print.
  expect((await request(app).post(`/api/print/${id}/download`).set(auth())).body.print_count).toBe(0);
  expect(
    (await request(app).post(`/api/print/${id}/download`).set(auth()).send({ kind: "slicer" })).body.print_count,
  ).toBe(0);
  const saved = await request(app).post(`/api/print/${id}/print-records`).set(auth()).send(input);
  expect(saved.status).toBe(201);
  expect(saved.body.print_count).toBe(2);
  const history = await request(app).get(`/api/print/${id}/print-records`).set(auth());
  expect(history.status).toBe(200);
  expect(history.body).toHaveLength(1);
  expect(history.body[0]).toMatchObject({
    ...input,
    printedOn: "2026-01-15T00:00:00.000Z",
    printerId: null,
    filamentColor: null,
  });
  const recordId = history.body[0].id;
  const denied = await request(app)
    .delete(`/api/print/${id}/print-records/${recordId}`)
    .set({ Authorization: `Bearer ${otherToken}` });
  expect(denied.status).toBe(404);
  const removed = await request(app).delete(`/api/print/${id}/print-records/${recordId}`).set(auth());
  expect(removed.status).toBe(200);
  expect(removed.body.print_count).toBe(0);
  expect((await request(app).delete(`/api/print/${id}/print-records/${recordId}`).set(auth())).status).toBe(404);
  expect((await prisma.print.findUniqueOrThrow({ where: { id } })).printCount).toBe(0);
});

it("asks after a download or slicer open while unprinted, until its owner answers No or records a print", async () => {
  expect((await request(app).get(`/api/print/${id}`).set(auth())).body.print_ask).toBeNull();
  const opened = await request(app).post(`/api/print/${id}/download`).set(auth()).send({ kind: "slicer" });
  expect(opened.body.print_ask).toMatchObject({ kind: "slicer" });
  expect(Date.parse(opened.body.print_ask.at)).toBeGreaterThan(Date.now() - 60_000);
  // Still asked on a later visit.
  expect((await request(app).get(`/api/print/${id}`).set(auth())).body.print_ask).toMatchObject({ kind: "slicer" });

  expect(
    (
      await request(app)
        .delete(`/api/print/${id}/print-ask`)
        .set({ Authorization: `Bearer ${otherToken}` })
    ).status,
  ).toBe(404);
  // A "No" to an older question leaves a newer download's.
  const stale = await request(app)
    .delete(`/api/print/${id}/print-ask`)
    .query({ at: "2026-01-01T00:00:00.000Z" })
    .set(auth());
  expect(stale.status).toBe(200);
  expect(stale.body.print_ask).toMatchObject({ at: opened.body.print_ask.at });
  expect((await request(app).delete(`/api/print/${id}/print-ask`).query({ at: "yesterday" }).set(auth())).status).toBe(
    400,
  );
  const no = await request(app)
    .delete(`/api/print/${id}/print-ask`)
    .query({ at: opened.body.print_ask.at })
    .set(auth());
  expect(no.status).toBe(200);
  expect(no.body.print_ask).toBeNull();
  expect((await request(app).get(`/api/print/${id}`).set(auth())).body.print_ask).toBeNull();

  // Asked again by the next download, and answered by a record.
  expect((await request(app).post(`/api/print/${id}/download`).set(auth())).body.print_ask).toMatchObject({
    kind: "download",
  });
  const saved = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, quantity: 1 });
  expect(saved.body.print_ask).toBeNull();
  // A printed model isn't asked, and removing its last record doesn't ask again.
  await request(app).post(`/api/print/${id}/download`).set(auth());
  const [record] = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  const removed = await request(app).delete(`/api/print/${id}/print-records/${record.id}`).set(auth());
  expect(removed.body).toMatchObject({ print_count: 0, print_ask: null });
});

it("edits a record in place, its copies moving the count, and only its owner's", async () => {
  const saved = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, quantity: 1, printer: "", filament: "", notes: "" });
  const [record] = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  expect(saved.body.print_count).toBe(1);
  const change = { ...input, quantity: 3, printerId: "bambulab-p1s", filamentColor: "#FFAA00" };
  const denied = await request(app)
    .put(`/api/print/${id}/print-records/${record.id}`)
    .set({ Authorization: `Bearer ${otherToken}` })
    .send(change);
  expect(denied.status).toBe(404);
  expect(
    (await request(app).put(`/api/print/${id}/print-records/${record.id}`).set(auth()).send({ quantity: 0 })).status,
  ).toBe(400);
  const edited = await request(app).put(`/api/print/${id}/print-records/${record.id}`).set(auth()).send(change);
  expect(edited.status).toBe(200);
  expect(edited.body.print_count).toBe(3);
  const history = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    id: record.id,
    printedOn: "2026-01-15T00:00:00.000Z",
    quantity: 3,
    printer: "Bambu Lab P1S",
    printerId: "bambulab-p1s",
    filament: "PLA",
    filamentColor: "#ffaa00",
    notes: "0.2 mm layers",
  });
  await request(app).delete(`/api/print/${id}/print-records/${record.id}`).set(auth());
});

it("tags each record on its own, normalized as a model's tags, and replaces them on an edit", async () => {
  const untagged = await request(app).post(`/api/print/${id}/print-records`).set(auth()).send(input);
  expect(untagged.status).toBe(201);
  const tagged = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, quantity: 1, tags: ["  for:alice ", "gift", "GIFT", ""] });
  expect(tagged.status).toBe(201);
  const history = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  const byQuantity = new Map(history.map((record: { quantity: number }) => [record.quantity, record]));
  expect(byQuantity.get(2)).toMatchObject({ tags: [] });
  expect(byQuantity.get(1)).toMatchObject({ tags: ["For:alice", "Gift"] });
  expect((await request(app).get(`/api/print/${id}`).set(auth())).body.tags).toEqual([]);

  const recordId = (byQuantity.get(1) as { id: string }).id;
  const edited = await request(app)
    .put(`/api/print/${id}/print-records/${recordId}`)
    .set(auth())
    .send({ ...input, quantity: 1, tags: ["Repair"] });
  expect(edited.status).toBe(200);
  const after = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  expect(after.find((record: { id: string }) => record.id === recordId)).toMatchObject({ tags: ["Repair"] });

  for (const record of after) await request(app).delete(`/api/print/${id}/print-records/${record.id}`).set(auth());
});

it("says where a new record is, and removes one whose edit is in flight by its edited copies", async () => {
  const saved = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, quantity: 1 });
  const [record] = (await request(app).get(`/api/print/${id}/print-records`).set(auth())).body;
  expect(saved.headers.location).toBe(`/api/print/${id}/print-records/${record.id}`);

  let removal: Promise<{ status: number; body: { print_count: number } }> | undefined;
  // An edit to 3 copies holds the model, as the edit route does, while the removal comes in.
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Print" WHERE id = ${id} FOR UPDATE`;
      await tx.printRecord.update({ where: { id: record.id }, data: { quantity: 3 } });
      await tx.print.update({ where: { id }, data: { printCount: 3 } });
      removal = request(app)
        .delete(`/api/print/${id}/print-records/${record.id}`)
        .set(auth())
        .then((res) => res);
      // Until the removal waits at a lock on the model or its record: a pause could pass before it got there.
      await vi.waitFor(
        async () => {
          const parked = await prisma.$queryRaw<unknown[]>`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%"Print%'`;
          expect(parked.length).toBeGreaterThan(0);
        },
        { timeout: 4000, interval: 20 },
      );
    },
    { timeout: 10_000 },
  );
  const removed = await removal!;
  expect(removed.status).toBe(200);
  expect(removed.body.print_count).toBe(0);
  expect((await prisma.print.findUniqueOrThrow({ where: { id } })).printCount).toBe(0);
});

it("names a catalogue printer by the catalogue, keeps the filament's colour, and offers both again", async () => {
  const saved = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, printer: "typed over", printerId: "bambulab-p1s", filamentColor: "#1E1E1E" });
  expect(saved.status).toBe(201);
  const typed = await request(app)
    .post(`/api/print/${id}/print-records`)
    .set(auth())
    .send({ ...input, quantity: 1, printer: "My own build", filament: "pla", filamentColor: "#1e1e1e" });
  expect(typed.status).toBe(201);
  expect(typed.body.print_count).toBe(3);
  const history = await request(app).get(`/api/print/${id}/print-records`).set(auth());
  const byPrinter = new Map(history.body.map((record: { printer: string }) => [record.printer, record]));
  expect(byPrinter.get("Bambu Lab P1S")).toMatchObject({ printerId: "bambulab-p1s", filamentColor: "#1e1e1e" });
  expect(byPrinter.get("My own build")).toMatchObject({ printerId: null });

  const recent = await request(app).get("/api/print-records/recent").set(auth());
  expect(recent.status).toBe(200);
  // One filament as named either way with the same colour, newest first.
  expect(recent.body).toEqual({ printerIds: ["bambulab-p1s"], filaments: [{ name: "pla", color: "#1e1e1e" }] });
  const others = await request(app)
    .get("/api/print-records/recent")
    .set({ Authorization: `Bearer ${otherToken}` });
  expect(others.body).toEqual({ printerIds: [], filaments: [] });

  for (const record of history.body)
    await request(app).delete(`/api/print/${id}/print-records/${record.id}`).set(auth());
});

it("rejects impossible dates, invalid quantities and oversized metadata without changing the count", async () => {
  for (const change of [
    { printedOn: "2026-02-30" },
    { printedOn: "yesterday" },
    { printedOn: "0000-01-01" },
    { quantity: 0 },
    { quantity: 1.5 },
    { quantity: 1000 },
    { notes: "x".repeat(5001) },
    { printerId: "no-such-printer" },
    { filamentColor: "red" },
    { filamentColor: "#12345" },
    { tags: "gift" },
    { tags: ["x".repeat(101)] },
    { tags: Array.from({ length: 51 }, (_, i) => `tag ${i}`) },
  ]) {
    expect(
      (
        await request(app)
          .post(`/api/print/${id}/print-records`)
          .set(auth())
          .send({ ...input, ...change })
      ).status,
    ).toBe(400);
  }
  expect(await prisma.printRecord.count({ where: { printId: id } })).toBe(0);
});

it("requires authentication and ownership for reading and adding history", async () => {
  expect((await request(app).get(`/api/print/${id}/print-records`)).status).toBe(401);
  const other = { Authorization: `Bearer ${otherToken}` };
  expect((await request(app).get(`/api/print/${id}/print-records`).set(other)).status).toBe(404);
  expect((await request(app).post(`/api/print/${id}/print-records`).set(other).send(input)).status).toBe(404);
});

it("keeps dated print history when models are merged", async () => {
  const other = await prisma.print.create({
    data: { userId: users[0], name: "Second print", nameNormalized: "second print" },
  });
  const saved = await request(app).post(`/api/print/${other.id}/print-records`).set(auth()).send(input);
  expect(saved.status).toBe(201);
  // Asked about the unprinted one: printed once merged, it isn't asked, nor after its records go.
  await request(app).post(`/api/print/${id}/download`).set(auth());
  const merged = await request(app)
    .post("/api/prints/merge")
    .set(auth())
    .send({ primary_id: id, ids: [id, other.id] });
  expect(merged.status).toBe(200);
  const history = await request(app).get(`/api/print/${id}/print-records`).set(auth());
  expect(history.body).toHaveLength(1);
  expect(history.body[0]).toMatchObject({ notes: input.notes, quantity: input.quantity });
  expect(await prisma.print.findUniqueOrThrow({ where: { id } })).toMatchObject({
    printCount: 2,
    printAskAt: null,
    printAskKind: null,
  });
});

it("migrates a count from downloads to one record dated by the last use, then counts only records", async () => {
  const sql = fs.readFileSync(
    join(process.cwd(), "prisma/migrations/20261231130000_print_count_from_records/migration.sql"),
    "utf8",
  );
  const statements = sql
    .replace(/--.*$/gm, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement && !statement.startsWith("ALTER TABLE"));
  expect(statements).toHaveLength(2);
  const used = await prisma.print.create({
    data: { userId: users[0], name: "Used", nameNormalized: "used", printCount: 3, createdAt: new Date("2025-05-01") },
  });
  const unused = await prisma.print.create({
    data: {
      userId: users[0],
      name: "Never used",
      nameNormalized: "never used",
      printCount: 2,
      createdAt: new Date("2025-07-09T12:00:00Z"),
    },
  });
  const recorded = await prisma.print.create({
    data: { userId: users[0], name: "Recorded", nameNormalized: "recorded", printCount: 5 },
  });
  await prisma.printRecord.create({
    data: { printId: recorded.id, printedOn: new Date("2026-02-01"), quantity: 2, notes: "kept" },
  });
  await prisma.activity.createMany({
    data: [
      { userId: users[0], kind: "download", printId: used.id, createdAt: new Date("2026-03-01T10:00:00Z") },
      { userId: users[0], kind: "slicer", printId: used.id, createdAt: new Date("2026-03-04T22:00:00Z") },
      // Neither another user's nor a different kind dates it.
      { userId: users[1], kind: "download", printId: used.id, createdAt: new Date("2026-04-01T10:00:00Z") },
      { userId: users[0], kind: "delete", printId: used.id, createdAt: new Date("2026-04-02T10:00:00Z") },
    ],
  });
  // The migration's data changes, in a transaction rolled back after: they reach every model in the database.
  const rollback = new Error("rollback");
  let seen: {
    counts: Record<string, number>;
    records: Record<string, { printedOn: Date; quantity: number }[]>;
  } | null = null;
  await prisma
    .$transaction(
      async (tx) => {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        const ids = [used.id, unused.id, recorded.id];
        const prints = await tx.print.findMany({ where: { id: { in: ids } } });
        const records = await tx.printRecord.findMany({ where: { printId: { in: ids } } });
        seen = {
          counts: Object.fromEntries(prints.map((print) => [print.name, print.printCount])),
          records: Object.fromEntries(
            prints.map((print) => [print.name, records.filter((record) => record.printId === print.id)]),
          ),
        };
        throw rollback;
      },
      { timeout: 20_000 },
    )
    .catch((err: unknown) => {
      if (err !== rollback) throw err;
    });
  expect(seen).not.toBeNull();
  const { counts, records } = seen!;
  expect(counts).toEqual({ Used: 1, "Never used": 1, Recorded: 2 });
  expect(records.Used).toEqual([
    expect.objectContaining({ printedOn: new Date("2026-03-04"), quantity: 1, printer: "", filament: "", notes: "" }),
  ]);
  // No use recorded: the day it was added.
  expect(records["Never used"]).toEqual([expect.objectContaining({ printedOn: new Date("2025-07-09"), quantity: 1 })]);
  expect(records.Recorded).toEqual([expect.objectContaining({ quantity: 2, notes: "kept" })]);
  await prisma.print.deleteMany({ where: { id: { in: [used.id, unused.id, recorded.id] } } });
});
