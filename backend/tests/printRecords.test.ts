import { beforeAll, afterAll, expect, it } from "vitest";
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

it("records backdated metadata and quantity, persists history, and removes only the manual count", async () => {
  await request(app).post(`/api/print/${id}/download`).set(auth());
  const saved = await request(app).post(`/api/print/${id}/print-records`).set(auth()).send(input);
  expect(saved.status).toBe(201);
  expect(saved.body.print_count).toBe(3);
  const history = await request(app).get(`/api/print/${id}/print-records`).set(auth());
  expect(history.status).toBe(200);
  expect(history.body).toHaveLength(1);
  expect(history.body[0]).toMatchObject({ ...input, printedOn: "2026-01-15T00:00:00.000Z" });
  const recordId = history.body[0].id;
  const denied = await request(app)
    .delete(`/api/print/${id}/print-records/${recordId}`)
    .set({ Authorization: `Bearer ${otherToken}` });
  expect(denied.status).toBe(404);
  const removed = await request(app).delete(`/api/print/${id}/print-records/${recordId}`).set(auth());
  expect(removed.status).toBe(200);
  expect(removed.body.print_count).toBe(1);
  expect((await request(app).delete(`/api/print/${id}/print-records/${recordId}`).set(auth())).status).toBe(404);
  expect((await prisma.print.findUniqueOrThrow({ where: { id } })).printCount).toBe(1);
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
  const merged = await request(app)
    .post("/api/prints/merge")
    .set(auth())
    .send({ primary_id: id, ids: [id, other.id] });
  expect(merged.status).toBe(200);
  const history = await request(app).get(`/api/print/${id}/print-records`).set(auth());
  expect(history.body).toHaveLength(1);
  expect(history.body[0]).toMatchObject({ notes: input.notes, quantity: input.quantity });
  expect((await prisma.print.findUniqueOrThrow({ where: { id } })).printCount).toBe(3);
});
