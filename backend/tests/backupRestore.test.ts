import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { reopenLanesForTest, settleDetached } from "../src/modelFiles/lane";
import { takePart } from "../src/services/backup/archive";
import { backupBusy } from "../src/services/backup/busy";
import {
  backupMigrations,
  buildDatabase,
  copyHeader,
  dropBuilt,
  readRows,
  RESTORED_KEY,
} from "../src/services/backup/database";
import { reopenGateForTest, restoreProgress } from "../src/services/backup/gate";
import { restoreEnd, settleRestores, startRestore } from "../src/services/backup/restore";
import {
  canHold,
  carryOut,
  isStoragePath,
  type RestorePlan,
  RestoreStaging,
} from "../src/services/backup/restoreFiles";
import { openStore, startBackup } from "../src/services/backup/runs";
import { readBackupState } from "../src/services/backup/settings";
import { openBackup } from "../src/services/backup/source";
import type { BackupInfo } from "../src/services/backup/store";
import { ourMigrations } from "../src/services/migrate/history";
import { hasPgTools, oldInstance, pgEnv, RELEASE_1_0_0_MIGRATIONS } from "./migrateFixture";

// Restoring a backup (src/services/backup/restore.ts): the database and the files go back together or not at all, a
// stop part-way is finished at the next start, and a backup file somebody made up runs nothing here.

const log = vi.hoisted(() => ({ broken: false }));
vi.mock("../src/services/auditLog", async (original) => {
  const real = await original<typeof import("../src/services/auditLog")>();
  const createLog: typeof real.createLog = (...args) =>
    log.broken ? Promise.reject(new Error("no connection")) : real.createLog(...args);
  return { ...real, createLog };
});

// Storage of its own: a restore puts all of it back, and backs up what the suite's other files left there.
vi.hoisted(() => {
  process.env.FILE_STORAGE += "-restore";
  // Never a real one, which these would delete from: there's no such folder, so backups go in the storage above.
  process.env.BACKUP_DIR = `${process.env.FILE_STORAGE}/no-such-folder`;
});

const app = createApp();
const FOLDER = path.join(STORAGE, "restore-test");
const RESTORES = path.join(STORAGE, ".restore");
const as = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}` });
const exit = vi.fn<() => void>();

let admin: { id: string; token: string; email: string };

async function signIn(email: string) {
  const { body } = await request(app).post("/api/login").send({ email, password: "test-password-1" }).expect(200);
  return body.token as string;
}

const write = (name: string, data: string) => {
  const file = path.join(FOLDER, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
const read = (name: string) => fs.readFileSync(path.join(FOLDER, name), "utf8");
const there = (name: string) => fs.existsSync(path.join(FOLDER, name));

async function backUp(): Promise<BackupInfo> {
  const made = await startBackup(admin.id).finished;
  if (!made) throw new Error(`No backup: ${JSON.stringify((await readBackupState()).error)}`);
  return made;
}

async function restore(id: string, safety = false) {
  const failure = await startRestore(id, { safety }, admin.id).finished;
  await settleDetached();
  return failure;
}

async function clear() {
  await settleDetached();
  for (const folder of [path.join(STORAGE, ".backups"), path.join(STORAGE, ".migrate"), RESTORES, FOLDER])
    fs.rmSync(folder, { recursive: true, force: true });
  await prisma.setting.deleteMany({ where: { key: { in: ["backup_settings", "backup_state", RESTORED_KEY, "rt"] } } });
}

beforeAll(async () => {
  restoreEnd.exit = exit;
  const email = `restore-${crypto.randomBytes(4).toString("hex")}@example.com`;
  await request(app)
    .post("/api/register")
    .send({ email, password: "test-password-1", displayName: "Restore" })
    .expect(200);
  const { id } = await prisma.user.update({ where: { email }, data: { role: "ADMIN" } });
  admin = { id, email, token: await signIn(email) };
});

beforeEach(clear);
afterEach(() => {
  reopenGateForTest();
  reopenLanesForTest();
  exit.mockClear();
});
afterAll(async () => {
  await clear();
  await prisma.user.deleteMany({ where: { id: admin.id } });
});

describe("reading a dump's rows", () => {
  const rowsOf = async (script: string) => {
    const seen: string[] = [];
    await readRows(Readable.from([Buffer.from(script)]), {
      table: ({ table, columns }) => void seen.push(`${table}(${columns.join(",")})`),
      row: (row) => void seen.push(row.toString()),
      end: () => void seen.push("end"),
    });
    return seen;
  };

  it("takes rows and passes over every statement", async () => {
    const script = `\\restrict x\nSET client_encoding = 'UTF8';\nDROP TABLE "User";\nCOPY public."User" (id, "displayName") FROM stdin;\na\tB\n\\N\t\\\\.\n\\.\n\nSELECT evil();\n`;
    expect(await rowsOf(script)).toEqual(["User(id,displayName)", "a\tB", "\\N\t\\\\.", "end"]);
  });

  it("refuses a row that would end the table early where psql reads it", async () => {
    const start = 'COPY public."User" (id) FROM stdin;\n';
    for (const row of ["\\.\r", "\\. ", "\\.x"])
      await expect(rowsOf(`${start}${row}\n\\! id\n\\.\n`)).rejects.toMatchObject({ code: "damaged" });
    await expect(rowsOf(`${start}a\n`)).rejects.toMatchObject({ code: "damaged" });
  });

  it("refuses names Thingport never gave", () => {
    expect(copyHeader('COPY public."Print" (id, "sourceUrl") FROM stdin;')).toEqual({
      table: "Print",
      columns: ["id", "sourceUrl"],
    });
    for (const line of [
      "COPY pg_catalog.pg_proc (oid) FROM stdin;",
      'COPY public."a"";DROP" (id) FROM stdin;',
      "COPY public.\"User\" (id) FROM PROGRAM 'id';",
    ])
      expect(() => copyHeader(line)).toThrow("unexpected table");
  });
});

describe("paths in a backup", () => {
  it("are storage's own only", () => {
    // Migrate's folder of a run holds models it couldn't file; its uploads are no model's.
    for (const good of ["u-1/Cats/a..b/x.stl", ".migrate/run/x.stl"]) expect(isStoragePath(good)).toBe(true);
    for (const bad of [".migrate/uploads/x", ".migrate/x", ".migrate/../x"]) expect(isStoragePath(bad)).toBe(false);
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "a//b", "", ".backups/x", ".restore/x", "a\\..\\b", "a\0"])
      expect(isStoragePath(bad)).toBe(false);
  });
});

describe("files of a backup", () => {
  it("can't be in one another", () => {
    const hold = (...paths: string[]) => canHold(paths.map((at) => ({ path: at })));
    expect(hold("a/b.stl", "a/c/d.stl", "a/b.stl.png", "ab")).toBe(true);
    expect(hold("a/b/c.stl", "a")).toBe(false);
    expect(hold("a/b", "a/b/c.stl")).toBe(false);
    expect(hold("../a")).toBe(false);
  });
});

describe("putting files in place", () => {
  it("goes on from wherever a stop left it", async () => {
    const plan: RestorePlan = {
      marker: "m",
      steps: [
        { path: "restore-test/changed", put: true },
        { path: "restore-test/added-since", put: false },
        { path: "restore-test/gone/back", put: true },
      ],
    };
    const lay = () => {
      fs.rmSync(FOLDER, { recursive: true, force: true });
      fs.rmSync(RESTORES, { recursive: true, force: true });
      write("changed", "now");
      write("added-since", "extra");
      const folder = path.join(RESTORES, "r");
      fs.mkdirSync(path.join(folder, "new"), { recursive: true });
      fs.mkdirSync(path.join(folder, "old"));
      fs.writeFileSync(path.join(folder, "new/0"), "then");
      fs.writeFileSync(path.join(folder, "new/2"), "back");
      return folder;
    };
    const target = path.join(FOLDER, "changed");
    // Each state a stop can leave the first step in: untouched, the old one set aside, and placed.
    const stops: ((folder: string) => void)[] = [
      () => undefined,
      (folder) => fs.renameSync(target, path.join(folder, "old/0")),
      (folder) => {
        fs.renameSync(target, path.join(folder, "old/0"));
        fs.renameSync(path.join(folder, "new/0"), target);
      },
    ];
    for (const stop of stops) {
      const folder = lay();
      stop(folder);
      for (let run = 0; run < 2; run++) {
        expect(await carryOut(folder, plan)).toEqual([]);
        expect([read("changed"), there("added-since"), read("gone/back")]).toEqual(["then", false, "back"]);
      }
    }
  });
});

describe("putting files in place over what's in the way", () => {
  const lay = (steps: RestorePlan["steps"], files: Record<string, string>) => {
    const folder = path.join(RESTORES, "r");
    for (const name of ["new", "old"]) fs.mkdirSync(path.join(folder, name), { recursive: true });
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), data);
    return { folder, plan: { marker: "m", steps } };
  };

  it("takes the place of a folder, empty or with only what a backup doesn't hold", async () => {
    const steps = ["empty", "nested"].map((name) => ({ path: `restore-test/${name}`, put: true }));
    const { folder, plan } = lay(steps, { "new/0": "a", "new/1": "b" });
    fs.mkdirSync(path.join(FOLDER, "empty"), { recursive: true });
    fs.mkdirSync(path.join(FOLDER, "nested/deeper"), { recursive: true });
    fs.symlinkSync("nowhere", path.join(FOLDER, "nested/deeper/link"));
    expect(await carryOut(folder, plan)).toEqual([]);
    expect([read("empty"), read("nested")]).toEqual(["a", "b"]);
  });

  it("removes a file a stop left behind once it was copied to another disk", async () => {
    write("added", "extra");
    const { folder, plan } = lay([{ path: "restore-test/added", put: false }], { "old/0": "extra" });
    expect(await carryOut(folder, plan)).toEqual([]);
    expect(there("added")).toBe(false);
  });
});

describe.skipIf(!hasPgTools)("restoring", () => {
  it("puts the files and the database back to the backup's moment", async () => {
    write("kept.stl", "kept");
    write("edited.stl", "before");
    write("deleted/part.stl", "deleted");
    await prisma.setting.create({ data: { key: "rt", value: { text: "a\tb\\.\n\\N ž" } } });
    // Migrated models that weren't filed: one in the backup, one since.
    const unfiled = async (run: string) => {
      const storagePath = path.join(".migrate", run, "part.stl");
      fs.mkdirSync(path.dirname(path.join(STORAGE, storagePath)), { recursive: true });
      fs.writeFileSync(path.join(STORAGE, storagePath), run);
      const plates = { create: { position: 0, filename: "part.stl", mime: "model/stl", storagePath } };
      await prisma.print.create({ data: { userId: admin.id, name: run, nameNormalized: run, plates } });
      return path.join(STORAGE, storagePath);
    };
    const then = await unfiled("rt-then");
    const plates = await prisma.plate.count();
    const { id } = await backUp();
    const { ino } = fs.statSync(path.join(FOLDER, "kept.stl"));

    write("edited.stl", "after!");
    fs.rmSync(path.join(FOLDER, "deleted"), { recursive: true });
    write("new/part.stl", "new");
    fs.rmSync(then);
    const since = await unfiled("rt-since");
    await prisma.setting.update({ where: { key: "rt" }, data: { value: "changed" } });
    await prisma.category.create({ data: { name: "Made since", userId: admin.id } });

    expect(await restore(id)).toBeNull();
    expect(exit).toHaveBeenCalledOnce();
    // Nobody is served until the process has started again.
    expect(restoreProgress()?.step).toBe("restarting");
    const { body } = await request(app).get("/api/admin/backups/progress").expect(503);
    expect(body).toMatchObject({ code: "restoring", restoring: { step: "restarting" } });

    expect([read("kept.stl"), read("edited.stl"), read("deleted/part.stl")]).toEqual(["kept", "before", "deleted"]);
    expect(there("new")).toBe(false);
    expect([fs.readFileSync(then, "utf8"), fs.existsSync(since)]).toEqual(["rt-then", false]);
    // What was right already wasn't touched.
    expect(fs.statSync(path.join(FOLDER, "kept.stl")).ino).toBe(ino);
    expect((await prisma.setting.findUnique({ where: { key: "rt" } }))!.value).toEqual({ text: "a\tb\\.\n\\N ž" });
    expect(await prisma.category.count({ where: { name: "Made since" } })).toBe(0);
    expect(await prisma.plate.count()).toBe(plates);
    expect(fs.readdirSync(RESTORES)).toEqual([]);
    expect(await prisma.setting.count({ where: { key: RESTORED_KEY } })).toBe(0);
    // Signed out, a session ended since the backup among them.
    expect(await prisma.session.count()).toBe(0);

    // The tables are as the migrations make them: foreign keys, search and all.
    const [{ keys }] = await prisma.$queryRaw<{ keys: number }[]>`
      SELECT count(*)::int AS keys FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`;
    expect(keys).toBeGreaterThan(50);
    reopenGateForTest();
    admin.token = await signIn(admin.email);
    await request(app).get("/api/admin/backups").set(as(admin)).expect(200);
  }, 90_000);

  it("brings a database from release 1.0.0 up to this one", async () => {
    const database = `tp_restore_old_${crypto.randomBytes(4).toString("hex")}`;
    const dump = path.join(FOLDER, "old.dump");
    fs.mkdirSync(FOLDER, { recursive: true });
    try {
      await oldInstance(database, "restore", path.join(FOLDER, "old"));
      execFileSync("pg_dump", ["-Fc", "--file", dump], { env: pgEnv(database) });
      const { signal } = new AbortController();
      const applied = await backupMigrations(dump, signal);
      expect(applied).toHaveLength(RELEASE_1_0_0_MIGRATIONS);
      await buildDatabase(dump, applied, signal);

      const built = await prisma.$queryRaw<{ name: string }[]>`
        SELECT migration_name AS name FROM thingport_restore."_prisma_migrations"`;
      expect(built.map(({ name }) => name).toSorted()).toEqual([...(await ourMigrations())].toSorted());
      const shape = (schema: string) => prisma.$queryRaw`
        SELECT table_name, column_name, is_nullable, udt_name FROM information_schema.columns
        WHERE table_schema = ${schema} ORDER BY 1, 2`;
      expect(await shape("thingport_restore")).toEqual(await shape("public"));
      const [{ people }] = await prisma.$queryRaw<{ people: number }[]>`
        SELECT count(*)::int AS people FROM thingport_restore."User"`;
      expect(people).toBeGreaterThan(0);
    } finally {
      await dropBuilt();
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
    }
  }, 90_000);

  it("refuses a newer release's", async () => {
    await prisma.$executeRaw`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count)
      VALUES ('rt-newer', 'x', '29990101000000_from_the_future', now(), 1)`;
    try {
      const newer = await backUp();
      expect(await restore(newer.id)).toMatchObject({ code: "newer" });
    } finally {
      await prisma.$executeRaw`DELETE FROM "_prisma_migrations" WHERE id = 'rt-newer'`;
    }
  }, 90_000);

  it("changes nothing when a file of the backup is damaged", async () => {
    write("part.stl", "original");
    const { id } = await backUp();
    write("part.stl", "newer!!");
    const store = await openStore();
    const { sha256 } = (await store.manifest(id))!.files.find((file) => file.path === "restore-test/part.stl")!;
    fs.writeFileSync(store.objectPath(sha256), "0riginal");
    expect(await restore(id)).toMatchObject({ code: "damaged" });
    expect(read("part.stl")).toBe("newer!!");
    expect(exit).not.toHaveBeenCalled();
    expect(restoreProgress()).toBeNull();
    expect(backupBusy()).toBe(false);
    await request(app).get("/api/admin/backups").set(as(admin)).expect(200);
  }, 60_000);

  it("changes nothing when the database can't be replaced, and serves again", async () => {
    write("part.stl", "original");
    const { id } = await backUp();
    write("part.stl", "newer!!");
    await prisma.setting.create({ data: { key: "rt", value: "now" } });
    vi.stubEnv("PSQL_PATH", "/usr/bin/false");
    try {
      expect(await restore(id)).toMatchObject({ code: "restore_failed" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(read("part.stl")).toBe("newer!!");
    expect((await prisma.setting.findUnique({ where: { key: "rt" } }))!.value).toBe("now");
    const { body } = await request(app).get("/api/admin/backups").set(as(admin)).expect(200);
    expect(body.error.code).toBe("restore_failed");
  }, 60_000);

  it("takes no rows for a table of its own making", async () => {
    // What restore_keys holds is run, so a backup mustn't fill it.
    await prisma.$executeRaw`CREATE TABLE public.restore_keys (place text, name text, body text)`;
    try {
      await prisma.$executeRaw`
        INSERT INTO public.restore_keys VALUES ('thingport_restore."Setting"', 'made_up', 'CHECK (true)')`;
      const { id } = await backUp();
      expect(await restore(id)).toMatchObject({ code: "restore_failed" });
      expect(await prisma.$queryRaw`SELECT 1 FROM pg_constraint WHERE conname = 'made_up'`).toEqual([]);
    } finally {
      await prisma.$executeRaw`DROP TABLE public.restore_keys`;
    }
  }, 60_000);

  it("restarts, serving nobody, when something fails once the database is in place", async () => {
    write("part.stl", "original");
    const { id } = await backUp();
    write("part.stl", "newer!!");
    log.broken = true;
    try {
      await restore(id);
    } finally {
      log.broken = false;
    }
    expect(exit).toHaveBeenCalledOnce();
    await request(app).get("/api/admin/backups").expect(503);
    expect(read("part.stl")).toBe("original");
    reopenGateForTest();
    admin.token = await signIn(admin.email);
  }, 60_000);

  it("changes nothing where storage can't be read, and leaves what the backup couldn't read", async () => {
    const locked = path.join(FOLDER, "locked");
    write("locked/part.stl", "original");
    write("other.stl", "other");
    const store = await openStore();
    const whole = await backUp();
    fs.chmodSync(locked, 0);
    try {
      const partial = await backUp();
      expect(partial.unreadable).toBe(1);
      expect(await restore(whole.id)).toMatchObject({ code: "storage_unreadable" });
      expect(exit).not.toHaveBeenCalled();
      const stepsOf = async (name: string) => {
        const staging = new RestoreStaging(
          name,
          store.root,
          (await openBackup(partial.id, new AbortController().signal))!,
          (await store.manifest(partial.id))!,
        );
        await staging.prepare(new AbortController().signal);
        const { steps } = await staging.commit("m");
        await staging.discard();
        return steps.filter((step) => step.path.startsWith("restore-test/"));
      };
      write("since.stl", "since");
      const since = [{ path: "restore-test/since.stl", put: false }];
      expect(await stepsOf("still-locked")).toEqual(since);
      fs.chmodSync(locked, 0o755);
      expect(await stepsOf("readable-again")).toEqual(since);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  }, 60_000);

  it("finishes at the next start what a stop cut off once the database was in place", async () => {
    write("part.stl", "newer");
    const folder = path.join(RESTORES, "cut");
    fs.mkdirSync(path.join(folder, "new"), { recursive: true });
    fs.mkdirSync(path.join(folder, "old"));
    fs.writeFileSync(path.join(folder, "new/0"), "original");
    const plan: RestorePlan = { marker: "cut-marker", steps: [{ path: "restore-test/part.stl", put: true }] };
    fs.writeFileSync(path.join(folder, "plan.json"), JSON.stringify(plan));
    await prisma.setting.create({ data: { key: RESTORED_KEY, value: "cut-marker" } });
    // A start that can't put a file back doesn't go on to serve, and leaves everything for the next.
    fs.chmodSync(FOLDER, 0o555);
    try {
      await expect(settleRestores()).rejects.toThrow("restore-test/part.stl");
    } finally {
      fs.chmodSync(FOLDER, 0o755);
    }
    expect([read("part.stl"), fs.existsSync(folder)]).toEqual(["newer", true]);
    await settleRestores();
    expect(read("part.stl")).toBe("original");
    expect(fs.existsSync(folder)).toBe(false);
  });

  it("drops at the next start one whose database never was", async () => {
    write("part.stl", "newer");
    const folder = path.join(RESTORES, "cut");
    fs.mkdirSync(path.join(folder, "new"), { recursive: true });
    fs.writeFileSync(path.join(folder, "new/0"), "original");
    fs.writeFileSync(
      path.join(folder, "plan.json"),
      JSON.stringify({ marker: "never", steps: [{ path: "restore-test/part.stl", put: true }] }),
    );
    await settleRestores();
    expect(read("part.stl")).toBe("newer");
    expect(fs.existsSync(folder)).toBe(false);
  });

  it("backs up the library first when asked", async () => {
    write("part.stl", "original");
    const { id } = await backUp();
    write("part.stl", "newer!!");
    expect(await restore(id, true)).toBeNull();
    const store = await openStore();
    const [latest] = await store.list();
    expect(latest.id).not.toBe(id);
    const kept = (await store.manifest(latest.id))!.files.find((file) => file.path === "restore-test/part.stl")!;
    expect(fs.readFileSync(store.objectPath(kept.sha256), "utf8")).toBe("newer!!");
    expect(read("part.stl")).toBe("original");
    reopenGateForTest();
    admin.token = await signIn(admin.email);
  }, 90_000);
});

describe.skipIf(!hasPgTools)("bringing back a backup file", () => {
  const download = async (id: string) => {
    const { body } = await request(app)
      .get(`/api/admin/backups/${id}/download`)
      .set(as(admin))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    return body as Buffer;
  };
  const begin = async (size: number) =>
    (await request(app).post("/api/admin/backups/uploads").set(as(admin)).send({ size }).expect(201)).body.id as string;
  const part = (id: string, offset: number, data: Buffer) =>
    request(app)
      .put(`/api/admin/backups/uploads/${id}?offset=${offset}`)
      .set(as(admin))
      .set("Content-Type", "application/octet-stream")
      .send(data);
  const finish = (id: string) => request(app).post(`/api/admin/backups/uploads/${id}/finish`).set(as(admin));

  it("takes it in parts, checks every file, and lists it", async () => {
    write("a/part.stl", "solid part");
    write("Žaislai/šuo.3mf", "dog");
    const { id: backup } = await backUp();
    const file = await download(backup);
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);

    const id = await begin(file.length);
    const half = Math.floor(file.length / 2);
    expect((await part(id, 0, file.subarray(0, half)).expect(200)).body.received).toBe(half);
    // Sent twice, as a browser that lost the answer does.
    expect((await part(id, 0, file.subarray(0, half)).expect(409)).body.code).toBe("wrong_offset");
    const { body } = await request(app).get(`/api/admin/backups/uploads/${id}`).set(as(admin)).expect(200);
    expect(body.received).toBe(half);
    await part(id, half, file.subarray(half)).expect(200);
    expect((await finish(id).expect(200)).body.id).toBe(backup);
    await settleDetached();

    const store = await openStore();
    expect((await store.list()).map((one) => one.id)).toEqual([backup]);
    for (const one of (await store.manifest(backup))!.files)
      expect(fs.statSync(store.objectPath(one.sha256)).size).toBe(one.size);
    expect(backupBusy()).toBe(false);
  }, 60_000);

  it("takes a file whose last part holds only padding", async () => {
    write("part.stl", "solid part");
    const { id: backup } = await backUp();
    const file = await download(backup);
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);
    const id = await begin(file.length);
    // Between the two empty blocks that end a tar.
    await part(id, 0, file.subarray(0, file.length - 512)).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await part(id, file.length - 512, file.subarray(file.length - 512)).expect(200);
    expect((await finish(id).expect(200)).body.id).toBe(backup);
  }, 60_000);

  it("takes a file whose last part was cut off once all of it was here", async () => {
    write("part.stl", "solid part");
    const { id: backup } = await backUp();
    const file = await download(backup);
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);
    const id = await begin(file.length);
    const cutOff = Readable.from(
      (async function* () {
        yield file;
        throw new Error("aborted");
      })(),
    );
    await expect(takePart(id, 0, cutOff)).rejects.toThrow("aborted");
    expect((await finish(id).expect(200)).body.id).toBe(backup);
  }, 20_000);

  it("refuses one whose files are in one another", async () => {
    write("a", "same");
    write("b", "same");
    const { id: backup } = await backUp();
    const file = await download(backup);
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);
    // The manifest's "restore-test/b" made "restore-test", which "restore-test/a" is in; its length kept by a space.
    const made = Buffer.from(file.toString("latin1").replace('"restore-test/b"', '"restore-test"  '), "latin1");
    expect(made.equals(file)).toBe(false);
    const id = await begin(made.length);
    // Refused while the part is still coming, or once it's here.
    const sent = await part(id, 0, made);
    const refused = sent.status === 200 ? await finish(id) : sent;
    expect([refused.status, refused.body.code]).toEqual([409, "not_a_backup"]);
  }, 60_000);

  it("replaces a damaged copy of a file it has already", async () => {
    write("part.stl", "find these bytes");
    const { id: backup } = await backUp();
    const file = await download(backup);
    // Another backup keeps the file here.
    await backUp();
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);
    const store = await openStore();
    const sha256 = crypto.createHash("sha256").update("find these bytes").digest("hex");
    fs.writeFileSync(store.objectPath(sha256), "lost these bytes");
    const id = await begin(file.length);
    await part(id, 0, file).expect(200);
    await finish(id).expect(200);
    expect(fs.readFileSync(store.objectPath(sha256), "utf8")).toBe("find these bytes");
  }, 60_000);

  it("refuses a part that's too large, whether or not it says so", async () => {
    const id = await begin(20 * 1024 * 1024);
    const chunk = Buffer.alloc(1024 * 1024);
    const body = Readable.from(Array.from({ length: 9 }, () => chunk));
    await expect(takePart(id, 0, body)).rejects.toMatchObject({ status: 413 });
    await request(app).delete(`/api/admin/backups/uploads/${id}`).set(as(admin)).expect(204);
    await settleDetached();
  });

  it("refuses what isn't one, a damaged one, and one that's here already, leaving nothing", async () => {
    write("part.stl", "find these bytes");
    const { id: backup } = await backUp();
    const file = await download(backup);
    const send = async (data: Buffer) => {
      const id = await begin(data.length);
      const sent = await part(id, 0, data);
      const { body } = sent.status === 200 ? await finish(id).expect(409) : sent;
      await settleDetached();
      return body.code as string;
    };
    expect(await send(file)).toBe("already_here");
    await request(app).delete(`/api/admin/backups/${backup}`).set(as(admin)).expect(204);
    expect(await send(Buffer.alloc(4096, "x"))).toBe("not_a_backup");
    const broken = Buffer.from(file);
    broken[broken.indexOf("find these bytes")] ^= 1;
    expect(await send(broken)).toBe("damaged");
    const store = await openStore();
    expect(await store.list()).toEqual([]);
    expect((await store.objects()).size).toBe(0);
    expect(backupBusy()).toBe(false);
  }, 60_000);

  it("ends when it's cancelled", async () => {
    const id = await begin(1000);
    await request(app).delete(`/api/admin/backups/uploads/${id}`).set(as(admin)).expect(204);
    await settleDetached();
    expect(backupBusy()).toBe(false);
  });
});
