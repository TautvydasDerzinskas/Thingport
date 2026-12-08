import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { listedSize, listSkippedFiles, noteSkippedFiles, SKIPPED_LISTED_MAX } from "../src/services/importSkipped";

// The site files an import left out, listed on its job: kept by noteSkippedFiles, read by the job's card.

const app = createApp();
const stamp = Date.now();
type Account = { id: string; token: string };
let owner: Account;
let other: Account;
let admin: Account;
const auth = (account: Account) => ({ Authorization: `Bearer ${account.token}` });

async function register(label: string, role: "ADMIN" | "MEMBER" = "MEMBER"): Promise<Account> {
  const email = `import-skipped-${label}-${stamp}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: label, email, password: "password123" });
  if (res.status !== 200) throw new Error(`register ${label}: ${res.status} ${JSON.stringify(res.body)}`);
  await prisma.user.update({ where: { id: res.body.user.id }, data: { role } });
  const login = await request(app).post("/api/login").send({ email, password: "password123" });
  return { id: res.body.user.id, token: login.body.token };
}

const finishedJob = (userId: string) =>
  prisma.importJob.create({
    data: { userId, type: "LINKS", status: "DONE", sourceUrl: "https://www.thingiverse.com/thing:1", total: 1 },
  });

const widget = { id: "print-widget", name: "widget", title: "Articulated Widget" };

beforeAll(async () => {
  owner = await register("owner");
  other = await register("other");
  admin = await register("admin", "ADMIN");
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [owner.id, other.id, admin.id] } } });
});

describe("a job's files not kept", () => {
  it("lists each with why, under the model's name as it was, in the order they came", async () => {
    const job = await finishedJob(owner.id);
    await noteSkippedFiles(job.id, widget, [
      { name: "manual.pdf", reason: "fetch", size: 2048 },
      { name: "setup.exe", reason: "kind" },
    ]);
    await noteSkippedFiles(job.id, { id: "print-gear", name: "gear", title: null }, [
      { name: "big.step", reason: "limit", size: 9_000_000 },
    ]);
    expect((await listSkippedFiles(job.id)).map(({ id: _id, ...file }) => file)).toEqual([
      { print_id: "print-widget", model: "Articulated Widget", name: "manual.pdf", reason: "fetch", size: 2048 },
      { print_id: "print-widget", model: "Articulated Widget", name: "setup.exe", reason: "kind", size: null },
      { print_id: "print-gear", model: "gear", name: "big.step", reason: "limit", size: 9_000_000 },
    ]);
  });

  it("keeps a size only when it's a whole number of bytes, past 2 GiB too", async () => {
    const job = await finishedJob(owner.id);
    await noteSkippedFiles(job.id, widget, [
      { name: "a.zip", reason: "off", size: 3_000_000_000 },
      { name: "b.pdf", reason: "limit", size: -1 },
      { name: "c.pdf", reason: "limit", size: 1.5 },
      { name: "d.pdf", reason: "limit", size: 2 ** 53 },
      { name: "e.pdf", reason: "limit", size: 0 },
    ]);
    expect((await listSkippedFiles(job.id)).map((file) => file.size)).toEqual([3_000_000_000, null, null, null, 0]);
    // An import's own answer (skipped_files) goes by the same rule, so it never says what the job's list won't.
    expect([3_000_000_000, -1, 1.5, 2 ** 53, 0, null, undefined].map(listedSize)).toEqual([
      3_000_000_000,
      null,
      null,
      null,
      0,
      null,
      null,
    ]);
  });

  it(`stops adding at ${SKIPPED_LISTED_MAX} for a job, however many models it brings in`, async () => {
    const job = await finishedJob(owner.id);
    const many = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `${prefix}-${index}.pdf`, reason: "limit" as const }));
    await noteSkippedFiles(job.id, widget, many("first", SKIPPED_LISTED_MAX - 1));
    await noteSkippedFiles(job.id, { ...widget, id: "print-2" }, many("second", 5));
    await noteSkippedFiles(job.id, { ...widget, id: "print-3" }, many("third", 5));
    const listed = await listSkippedFiles(job.id);
    expect(listed).toHaveLength(SKIPPED_LISTED_MAX);
    expect(listed.at(-1)).toMatchObject({ print_id: "print-2", name: "second-0.pdf" });
  });

  it("goes with its job", async () => {
    const job = await finishedJob(owner.id);
    await noteSkippedFiles(job.id, widget, [{ name: "manual.pdf", reason: "fetch" }]);
    await prisma.importJob.delete({ where: { id: job.id } });
    expect(await prisma.importSkippedFile.count({ where: { jobId: job.id } })).toBe(0);
  });

  it("is counted on the job in the queue, and read by its owner or an admin only", async () => {
    const job = await finishedJob(owner.id);
    await noteSkippedFiles(job.id, widget, [
      { name: "manual.pdf", reason: "fetch" },
      { name: "photo.jpg", reason: "gallery" },
    ]);
    const queue = await request(app).get("/api/import/queue").set(auth(owner)).expect(200);
    const card = (queue.body.jobs as { id: string; skipped_count: number }[]).find((row) => row.id === job.id);
    expect(card?.skipped_count).toBe(2);

    const own = await request(app).get(`/api/import/jobs/${job.id}/skipped`).set(auth(owner)).expect(200);
    expect(own.body.map((file: { name: string }) => file.name)).toEqual(["manual.pdf", "photo.jpg"]);
    await request(app).get(`/api/import/jobs/${job.id}/skipped`).set(auth(other)).expect(404);

    const any = await request(app).get(`/api/admin/import-queue/jobs/${job.id}/skipped`).set(auth(admin)).expect(200);
    expect(any.body).toEqual(own.body);
    await request(app).get(`/api/admin/import-queue/jobs/${job.id}/skipped`).set(auth(other)).expect(403);
  });

  it("counts 0 on a job that left nothing out", async () => {
    const job = await finishedJob(owner.id);
    const queue = await request(app).get("/api/import/queue").set(auth(owner)).expect(200);
    expect((queue.body.jobs as { id: string; skipped_count: number }[]).find((row) => row.id === job.id)).toMatchObject(
      {
        skipped_count: 0,
      },
    );
    expect((await request(app).get(`/api/import/jobs/${job.id}/skipped`).set(auth(owner)).expect(200)).body).toEqual(
      [],
    );
  });
});
