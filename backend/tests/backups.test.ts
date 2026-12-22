import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { BACKUP_DIR, STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { pauseTurns, settleDetached, withModel } from "../src/modelFiles/lane";
import {
  backupBusy,
  beginBackup,
  closeBackups,
  holdBackup,
  reopenBackupsForTest,
  stopBackup,
} from "../src/services/backup/busy";
import { backupFolder, openStore, startBackup } from "../src/services/backup/runs";
import { backupTick, changeBackupSettings, dueSlot } from "../src/services/backup/schedule";
import { DEFAULT_BACKUP_SETTINGS, readBackupState } from "../src/services/backup/settings";
import { KnownFiles } from "../src/services/backup/snapshot";
import { type BackupInfo, backupRoot, BackupStore } from "../src/services/backup/store";
import { dumpDatabase } from "../src/services/backup/dump";
import { holdMigrationBusy } from "../src/services/migrate/busy";
import { prepareFromDump } from "../src/services/migrate/runs";
import { TAR_END, tarHeader, tarPadding, tarSize } from "../src/utils/tarWriter";
import { faults } from "./harness";
import { hasPgTools } from "./migrateFixture";

// Storage of its own: a backup copies all of it, and the suite's other files leave thousands of files in theirs. Set
// before anything loads config.ts, which reads it once.
const hold = vi.hoisted(() => {
  process.env.FILE_STORAGE += "-backups";
  // Never a real one, which pruning would delete from: there's no such folder, so they go in the storage above.
  process.env.BACKUP_DIR = `${process.env.FILE_STORAGE}-no-such-folder`;
  /** For the pause a backup takes: what's done instead of it, what's waited for before it, and a call once it waits. */
  return {} as { instead?: () => null; first?: () => Promise<void>; waiting?: () => void };
});
vi.mock("../src/modelFiles/lane", async (original) => {
  const lane = await original<typeof import("../src/modelFiles/lane")>();
  const pauseHere = async (ms: number, signal?: AbortSignal) => {
    if (hold.instead) return hold.instead();
    // Not awaited when there's none: the pause is taken in the same step as it's asked for.
    if (hold.first) await hold.first();
    const paused = lane.pauseTurns(ms, signal);
    hold.waiting?.();
    return paused;
  };
  return { ...lane, pauseTurns: pauseHere };
});

// Backups (src/services/backup): what one holds, that the next takes only what changed, and that the database and the
// files in it are of one moment.

const app = createApp();
const FOLDER = path.join(STORAGE, "backup-test");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "thingport-backup-"));
const sha = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");

let admin: { id: string; token: string };
let member: { id: string; token: string };

async function account(role: "ADMIN" | "MEMBER") {
  const email = `backup-${role.toLowerCase()}-${crypto.randomBytes(4).toString("hex")}@example.com`;
  const password = "test-password-1";
  await request(app).post("/api/register").send({ email, password, displayName: "Backup" }).expect(200);
  const user = await prisma.user.update({ where: { email }, data: { role } });
  const login = await request(app).post("/api/login").send({ email, password }).expect(200);
  return { id: user.id, token: login.body.token as string };
}

const as = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}` });
const write = (name: string, data: string) => {
  const file = path.join(FOLDER, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
};

async function backUp(): Promise<BackupInfo> {
  const made = await startBackup(admin.id).finished;
  if (!made) throw new Error(`No backup: ${JSON.stringify((await readBackupState()).error)}`);
  return made;
}

const entryOf = async (store: BackupStore, id: string, name: string) =>
  (await store.manifest(id))!.files.find((file) => file.path === `backup-test/${name}`);

beforeAll(async () => {
  admin = await account("ADMIN");
  member = await account("MEMBER");
});

beforeEach(async () => {
  await settleDetached();
  fs.rmSync(path.join(STORAGE, ".backups"), { recursive: true, force: true });
  fs.rmSync(FOLDER, { recursive: true, force: true });
  await prisma.setting.deleteMany({ where: { key: { in: ["backup_settings", "backup_state"] } } });
});

afterAll(async () => {
  await settleDetached();
  fs.rmSync(path.join(STORAGE, ".backups"), { recursive: true, force: true });
  fs.rmSync(FOLDER, { recursive: true, force: true });
  await prisma.setting.deleteMany({ where: { key: { in: ["backup_settings", "backup_state"] } } });
  await prisma.user.deleteMany({ where: { id: { in: [admin.id, member.id] } } });
});

describe("when an automatic backup is due", () => {
  const daily = { schedule: "daily", time: "03:00", weekday: 0, timeZone: "Europe/Vilnius" } as const;

  it("goes by the admin's own time zone", () => {
    // 01:30 UTC is 03:30 in Vilnius.
    expect(dueSlot(daily, new Date("2026-12-22T01:30:00Z"))).toBe("2026-12-22");
    expect(dueSlot(daily, new Date("2026-12-22T00:30:00Z"))).toBe("2026-12-21");
    expect(dueSlot({ ...daily, timeZone: "UTC" }, new Date("2026-12-22T01:30:00Z"))).toBe("2026-12-21");
  });

  it("is due once on the days the clocks change, the skipped hour included", () => {
    // Vilnius goes from 03:00 to 04:00 on 2026-03-29, and from 04:00 to 03:00 on 2026-10-25.
    expect(dueSlot(daily, new Date("2026-03-29T00:59:00Z"))).toBe("2026-03-28");
    expect(dueSlot(daily, new Date("2026-03-29T01:00:00Z"))).toBe("2026-03-29");
    expect(dueSlot(daily, new Date("2026-10-25T00:30:00Z"))).toBe("2026-10-25");
    expect(dueSlot(daily, new Date("2026-10-25T01:30:00Z"))).toBe("2026-10-25");
  });

  it("takes the last such weekday for a weekly one", () => {
    const weekly = { ...daily, schedule: "weekly", weekday: 1 } as const;
    // Tuesday the 22nd: Monday was the 21st.
    expect(dueSlot(weekly, new Date("2026-12-22T12:00:00Z"))).toBe("2026-12-21");
    expect(dueSlot(weekly, new Date("2026-12-21T00:30:00Z"))).toBe("2026-12-14");
  });
});

describe("holding every model", () => {
  it("waits for turns under way, and keeps ones asked for meanwhile until it's released", async () => {
    const order: string[] = [];
    let end!: () => void;
    const held = new Promise<void>((resolve) => (end = resolve));
    const first = withModel("pause-1", "first", async () => {
      await held;
      order.push("first");
    });
    const pausing = pauseTurns(5_000);
    const second = withModel("pause-2", "second", async () => void order.push("second"));
    end();
    const release = await pausing;
    expect(release).not.toBeNull();
    await first;
    // Everything that can run by now has: a turn that isn't held needs no more than this.
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(["first"]);
    release!();
    await second;
    expect(order).toEqual(["first", "second"]);
  });

  it("gives up, holding nothing, when a turn doesn't end in time", async () => {
    let end!: () => void;
    const held = new Promise<void>((resolve) => (end = resolve));
    const slow = withModel("pause-3", "slow", () => held);
    expect(await pauseTurns(30)).toBeNull();
    await withModel("pause-4", "after", async () => undefined);
    end();
    await slow;
  });
});

describe("the tar a backup is downloaded as", () => {
  it("is read by tar, with long and non-ASCII names, at the size worked out first", () => {
    const dir = tmp();
    const names = ["short.txt", `${"folder/".repeat(20)}deep.stl`, "Žaislai/Šuo ąžuolas.3mf", "模型/龙.stl"];
    const files = names.map((name, i) => ({ name, size: i * 300, mtime: new Date("2026-01-02T03:04:05Z") }));
    const parts = files.flatMap((file) => [
      tarHeader(file),
      Buffer.alloc(file.size, "x"),
      Buffer.alloc(tarPadding(file.size)),
    ]);
    const tar = Buffer.concat([...parts, TAR_END]);
    expect(tar.length).toBe(tarSize(files));
    fs.writeFileSync(path.join(dir, "t.tar"), tar);
    execFileSync("tar", ["-xf", "t.tar"], { cwd: dir });
    for (const file of files) expect(fs.statSync(path.join(dir, file.name)).size).toBe(file.size);
    expect(fs.statSync(path.join(dir, "short.txt")).mtime).toEqual(files[0].mtime);
  });

  it("has a folder even when there's nothing in it", () => {
    const dir = tmp();
    const empty = tarHeader({ name: "backup/storage/", size: 0, mtime: new Date(), mode: 0o755 });
    // Said by its type: not every tar goes by the slash.
    expect(empty.toString("latin1", 156, 157)).toBe("5");
    fs.writeFileSync(path.join(dir, "t.tar"), Buffer.concat([empty, TAR_END]));
    execFileSync("tar", ["-xf", "t.tar"], { cwd: dir });
    expect(fs.readdirSync(path.join(dir, "backup/storage"))).toEqual([]);
  });

  it("says a size past 8 GB in a pax record", () => {
    const header = tarHeader({ name: "big.3mf", size: 9 * 1024 ** 3, mtime: new Date(0) });
    expect(header.length).toBe(512 * 3);
    expect(header.subarray(512, 1024).toString("utf8")).toContain("size=9663676416\n");
  });
});

describe("who may use backups", () => {
  it("lets only admins in", async () => {
    await request(app).get("/api/admin/backups").expect(401);
    await request(app).get("/api/admin/backups").set(as(member)).expect(403);
    await request(app).post("/api/admin/backups").set(as(member)).expect(403);
    const download = await request(app).get("/api/admin/backups/20261222-030000-abcd/download").set(as(member));
    expect(download.status).toBe(403);
  });

  it("starts with automatic backups off", async () => {
    const { body } = await request(app).get("/api/admin/backups").set(as(admin)).expect(200);
    expect(body.settings.schedule).toBe("off");
    expect(body).toMatchObject({ running: null, error: null, backups: [] });
    expect(body.folder).toMatchObject({ path: path.join(STORAGE, ".backups"), mounted: false, same_disk: true });
    expect(await backupTick()).toBe(false);
  });

  it("refuses settings that aren't any", async () => {
    const good = {
      schedule: "daily",
      time: "03:00",
      weekday: 0,
      time_zone: "Europe/Vilnius",
      keep: 7,
      keep_here: true,
    };
    const put = (body: object) => request(app).put("/api/admin/backups/settings").set(as(admin)).send(body);
    await put(good).expect(200, good);
    for (const bad of [{ time: "24:00" }, { time_zone: "Mars/Base" }, { keep: 5 }, { weekday: 7 }])
      expect((await put({ ...good, ...bad })).status).toBeGreaterThanOrEqual(400);
  });

  it("answers 404 for a backup there isn't, and for no backup's id", async () => {
    for (const id of ["20261222-030000-abcd", "..%2F..%2Fetc"]) {
      await request(app).get(`/api/admin/backups/${id}/download`).set(as(admin)).expect(404);
      expect((await request(app).delete(`/api/admin/backups/${id}`).set(as(admin))).status).toBe(404);
    }
  });
});

describe.skipIf(!hasPgTools)("making backups", () => {
  it("holds the files and the database, and leaves out what isn't the library's", async () => {
    write("a/part.stl", "solid a");
    write("a/copy.stl", "solid a");
    write("Žaislai/šuo.3mf", "dog");
    for (const folder of [".staging/other", ".migrate/run", "adapted-3mf/x"]) {
      fs.mkdirSync(path.join(STORAGE, folder), { recursive: true });
      fs.writeFileSync(path.join(STORAGE, folder, "left-out"), "no");
    }
    const { body } = await request(app).post("/api/admin/backups").set(as(admin)).expect(202);
    expect(body.running).toMatchObject({ step: "looking" });
    await request(app).post("/api/admin/backups").set(as(admin)).expect(409);
    await settleDetached();
    for (const folder of [".staging/other", ".migrate/run", "adapted-3mf/x"])
      fs.rmSync(path.join(STORAGE, folder), { recursive: true });

    const listed = (await request(app).get("/api/admin/backups").set(as(admin)).expect(200)).body;
    expect(listed.backups).toHaveLength(1);
    expect(listed.backups[0]).toMatchObject({ trigger: "manual", unreadable: 0 });
    const store = await openStore();
    const manifest = (await store.manifest(listed.backups[0].id))!;
    const paths = manifest.files.map((file) => file.path);
    expect(paths).toEqual(
      expect.arrayContaining(["backup-test/a/part.stl", "backup-test/a/copy.stl", "backup-test/Žaislai/šuo.3mf"]),
    );
    expect(paths.filter((name) => name.includes("left-out") || name.startsWith("."))).toEqual([]);
    // One object for the two files of the same bytes.
    expect((await entryOf(store, manifest.info.id, "a/copy.stl"))!.sha256).toBe(sha("solid a"));
    expect(fs.readFileSync(store.objectPath(sha("solid a")), "utf8")).toBe("solid a");
    expect(fs.readFileSync(store.dumpPath(manifest.info.id)).subarray(0, 5).toString()).toBe("PGDMP");
    // It holds password hashes: only the app's user reads it.
    expect(fs.statSync(store.dumpPath(manifest.info.id)).mode & 0o077).toBe(0);
    expect(fs.statSync(store.root).mode & 0o077).toBe(0);
  });

  it("takes only what's new or changed the next time, and knows a file that was only renamed", async () => {
    write("same.stl", "same");
    write("edited.stl", "before");
    const moved = write("old-name.stl", "moved");
    await backUp();
    fs.renameSync(moved, path.join(FOLDER, "new-name.stl"));
    write("edited.stl", "after!!");
    write("new.stl", "brand new");
    const store = await openStore();
    const before = await store.objects();
    const second = await backUp();
    const after = await store.objects();
    expect([...after.keys()].filter((key) => !before.has(key)).toSorted()).toEqual(
      [sha("after!!"), sha("brand new")].toSorted(),
    );
    const { database } = (await store.manifest(second.id))!;
    expect(second.addedBytes).toBe(database.size + "after!!".length + "brand new".length);
    expect((await entryOf(store, second.id, "new-name.stl"))!.sha256).toBe(sha("moved"));
  });

  it("writes an object again that was cut short", async () => {
    write("part.stl", "whole file");
    await backUp();
    const store = await openStore();
    fs.writeFileSync(store.objectPath(sha("whole file")), "who");
    await backUp();
    expect(fs.readFileSync(store.objectPath(sha("whole file")), "utf8")).toBe("whole file");
  });

  it("goes on without a file it can't read, and says so", async () => {
    const locked = write("locked.stl", "secret");
    write("fine.stl", "fine");
    // In every pass: two while people work, then one each side of the dump.
    for (const pass of [1, 2, 3, 4]) faults.at("open:backup.file", pass, "EACCES", { path: locked });
    const made = await backUp();
    expect(made.unreadable).toBe(1);
    const manifest = (await (await openStore()).manifest(made.id))!;
    expect(manifest.unreadable).toEqual(["backup-test/locked.stl"]);
    expect(manifest.files.some((file) => file.path === "backup-test/fine.stl")).toBe(true);
    const told = await prisma.notification.findFirst({ where: { userId: admin.id }, orderBy: { createdAt: "desc" } });
    expect(told!.message).toEqual({ key: "backupIncomplete", values: { count: 1 } });
  });

  it("stops reading the dump when it's cancelled after pg_dump has ended", async () => {
    const { signal } = new AbortController();
    // As pg_dump would be stopped by a real one.
    signal.throwIfAborted = () => {
      throw new Error("cancelled");
    };
    await expect(dumpDatabase(path.join(tmp(), "database.dump"), signal, async () => true)).rejects.toThrow(
      "cancelled",
    );
  });

  it("holds a picture replaced while the database was dumped, both the old one and the new", async () => {
    const old = write("old.jpg", "old picture");
    const next = path.join(FOLDER, "new.jpg");
    const tool = path.join(tmp(), "pg_dump");
    const script = `#!/bin/sh\npg_dump "$@" || exit 1\nprintf 'new picture' > '${next}'\nrm '${old}'\n`;
    fs.writeFileSync(tool, script, { mode: 0o755 });
    vi.stubEnv("PG_DUMP_PATH", tool);
    try {
      const made = await backUp();
      const store = await openStore();
      expect((await entryOf(store, made.id, "old.jpg"))!.sha256).toBe(sha("old picture"));
      expect((await entryOf(store, made.id, "new.jpg"))!.sha256).toBe(sha("new picture"));
      expect(fs.readFileSync(store.objectPath(sha("old picture")), "utf8")).toBe("old picture");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("counts every backup's dump in what they take, and a file they share once", async () => {
    write("part.stl", "shared");
    const made = [await backUp(), await backUp()];
    const store = await openStore();
    let expected = made.reduce((sum, { id }) => sum + fs.statSync(store.dumpPath(id)).size, 0);
    for (const size of (await store.objects()).values()) expected += size;
    expect((await backupFolder()).used_bytes).toBe(expected);
  });

  it("reads a file again that the disk failed to read once", async () => {
    const bad = write("bad.stl", "bad sector");
    faults.at("open:backup.file", 1, "EIO", { path: bad });
    const made = await backUp();
    expect(made.unreadable).toBe(0);
    expect((await entryOf(await openStore(), made.id, "bad.stl"))!.sha256).toBe(sha("bad sector"));
  });

  it("holds the files of a migrated model that wasn't filed, and nothing else of Migrate's", async () => {
    const at = (run: string) => path.join(STORAGE, ".migrate", run, "part.stl");
    for (const run of ["unfiled", "other"]) {
      fs.mkdirSync(path.dirname(at(run)), { recursive: true });
      fs.writeFileSync(at(run), run);
    }
    const storagePath = path.join(".migrate", "unfiled", "part.stl");
    const { id } = await prisma.print.create({
      data: {
        userId: admin.id,
        name: "Unfiled",
        nameNormalized: "unfiled",
        plates: { create: { filename: "part.stl", position: 0, mime: "model/stl", size: 7, storagePath } },
      },
    });
    try {
      const made = await backUp();
      const { files } = (await (await openStore()).manifest(made.id))!;
      expect(files.map((file) => file.path).filter((name) => name.startsWith(".migrate"))).toEqual([
        ".migrate/unfiled/part.stl",
      ]);
    } finally {
      await prisma.print.delete({ where: { id } });
      fs.rmSync(path.join(STORAGE, ".migrate"), { recursive: true, force: true });
    }
  });

  it("tells a file of another disk from one with the same inode", () => {
    const file = { path: "a", size: 1, mtimeNs: "5", dev: "1", ino: "9", ctimeNs: "5", sha256: sha("x") };
    const known = new KnownFiles([file], new Map([[file.sha256, 1]]));
    expect(known.sha256({ ...file, path: "renamed" })).toBe(file.sha256);
    expect(known.sha256({ ...file, path: "elsewhere", dev: "2" })).toBeNull();
  });

  it("deletes a backup with only the files no other holds", async () => {
    write("kept.stl", "kept");
    write("gone.stl", "gone");
    const first = await backUp();
    fs.rmSync(path.join(FOLDER, "gone.stl"));
    const second = await backUp();
    const store = await openStore();
    const release = holdBackup(first.id);
    await request(app).delete(`/api/admin/backups/${first.id}`).set(as(admin)).expect(409);
    release();
    await request(app).delete(`/api/admin/backups/${first.id}`).set(as(admin)).expect(204);
    expect((await store.list()).map((backup) => backup.id)).toEqual([second.id]);
    const objects = await store.objects();
    expect(objects.has(sha("kept"))).toBe(true);
    expect(objects.has(sha("gone"))).toBe(false);
  });

  it("deletes no file while a backup's manifest can't be read", async () => {
    write("kept.stl", "only in the damaged one");
    const damaged = await backUp();
    const store = await openStore();
    fs.writeFileSync(path.join(store.setPath(damaged.id), "manifest.json"), "{");
    fs.rmSync(path.join(FOLDER, "kept.stl"));
    await backUp();
    expect((await store.objects()).has(sha("only in the damaged one"))).toBe(true);
  });

  it("leaves nothing behind when it's stopped, and doesn't call that a failure", async () => {
    write("part.stl", "stopped");
    const { finished } = startBackup(admin.id);
    await request(app).post("/api/admin/backups/cancel").set(as(admin)).expect(204);
    expect(await finished).toBeNull();
    const store = await openStore();
    expect(await store.list()).toEqual([]);
    expect((await store.objects()).size).toBe(0);
    expect((await readBackupState()).error).toBeNull();
    expect(backupBusy()).toBe(false);
    await request(app).post("/api/admin/backups/cancel").set(as(admin)).expect(409);
  });

  it("stops the database's dump before it takes the room kept free", async () => {
    const dir = tmp();
    const tool = path.join(dir, "pg_dump");
    // Never ends by itself.
    fs.writeFileSync(tool, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
    vi.stubEnv("PG_DUMP_PATH", tool);
    try {
      const { signal } = new AbortController();
      const dumped = dumpDatabase(path.join(dir, "database.dump"), signal, async () => false);
      await expect(dumped).rejects.toMatchObject({ code: "no_space" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("isn't started without room for a dump as big as the last", async () => {
    await backUp();
    const real = await fs.promises.statfs(STORAGE);
    // Just the room kept free, and none for the dump: no file has changed.
    const statfs = vi.spyOn(fsPromises, "statfs");
    statfs.mockResolvedValue({ ...real, bsize: 1, bavail: 512 * 1024 * 1024 + 1 } as never);
    try {
      expect(await startBackup(admin.id).finished).toBeNull();
      const { error } = await readBackupState();
      expect(error).toMatchObject({ code: "no_space" });
      expect(error!.message).toContain("bytes more");
    } finally {
      statfs.mockRestore();
    }
  });

  it("holds nothing when it's cancelled before the pause, though no turn is under way", async () => {
    expect(await pauseTurns(1_000, AbortSignal.abort())).toBeNull();
    await withModel("cancel-3", "after", async () => undefined);
  });

  it("lets models change again at once when it's cancelled while it waits for a long turn", async () => {
    let end!: () => void;
    const slow = withModel("cancel-1", "slow", () => new Promise<void>((resolve) => (end = resolve)));
    try {
      const waiting = new Promise<void>((resolve) => (hold.waiting = resolve));
      const { finished } = startBackup(admin.id);
      await waiting;
      stopBackup();
      expect(await finished).toBeNull();
      await withModel("cancel-2", "after", async () => undefined);
      expect((await readBackupState()).error).toBeNull();
    } finally {
      delete hold.waiting;
      end();
      await slow;
    }
  }, 15_000);

  it("isn't a failure when it's cancelled as the wait for the models runs out", async () => {
    hold.instead = () => {
      stopBackup();
      return null;
    };
    try {
      expect(await startBackup(admin.id).finished).toBeNull();
      expect((await readBackupState()).error).toBeNull();
      hold.instead = () => null;
      expect(await startBackup(admin.id).finished).toBeNull();
      expect((await readBackupState()).error).toMatchObject({ code: "models_busy" });
    } finally {
      delete hold.instead;
    }
  });

  it("still shows as running when it ends while the page's list is read, as the list may be of before", async () => {
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    try {
      // Held before its pause: it has read the list for itself by then.
      const there = new Promise<void>((resolve) => {
        hold.first = () => {
          resolve();
          return gate;
        };
      });
      const { finished } = startBackup(admin.id);
      await there;
      const list = BackupStore.prototype.list;
      vi.spyOn(BackupStore.prototype, "list").mockImplementationOnce(async function (this: BackupStore) {
        const before = await list.call(this);
        go();
        await finished;
        return before;
      });
      const { body } = await request(app).get("/api/admin/backups").set(as(admin)).expect(200);
      expect(body.backups).toEqual([]);
      expect(body.running).not.toBeNull();
    } finally {
      go();
      delete hold.first;
      vi.restoreAllMocks();
    }
  });

  it("says why it failed until one succeeds, and tells the admin", async () => {
    process.env.PG_DUMP_PATH = "/nonexistent/pg_dump";
    try {
      expect(await startBackup(admin.id).finished).toBeNull();
    } finally {
      delete process.env.PG_DUMP_PATH;
    }
    const failed = (await request(app).get("/api/admin/backups").set(as(admin))).body;
    expect(failed.error).toMatchObject({ code: "no_dump_tool" });
    expect(failed.backups).toEqual([]);
    const told = await prisma.notification.findFirst({ where: { userId: admin.id }, orderBy: { createdAt: "desc" } });
    expect(told).toMatchObject({ message: { key: "backupFailed" }, internalPath: "/admin-backups" });
    await backUp();
    expect((await readBackupState()).error).toBeNull();
  });

  it("isn't started while a migration runs", async () => {
    const release = holdMigrationBusy();
    try {
      const { body } = await request(app).post("/api/admin/backups").set(as(admin)).expect(409);
      expect(body.code).toBe("migrating");
    } finally {
      release();
    }
  });

  it("keeps a migration from starting or being discarded while it runs", async () => {
    const mine = beginBackup()!;
    try {
      const given = { file: "old.dump", name: "old.dump", uploaded: false, folder: "old" };
      await expect(prepareFromDump(admin.id, given)).rejects.toMatchObject({ status: 409, code: "backing_up" });
      // An upload is turned away before it's received, so with no file sent it isn't the missing file that's told.
      const early = await request(app).post("/api/admin/migrate/thingport").set(as(admin)).expect(409);
      expect(early.body.code).toBe("backing_up");
      const discard = await request(app).delete("/api/admin/migrate/any").set(as(admin)).expect(409);
      expect(discard.body.code).toBe("backing_up");
    } finally {
      mine.done();
    }
  });

  it("keeps backups in the folder mounted for them, unless that's in the storage folder", async () => {
    const inside = { path: path.join(STORAGE, ".backups"), mounted: false };
    expect(await backupRoot()).toEqual(inside);
    try {
      for (const taken of [STORAGE, write("mine/x", "x").slice(0, -2)]) {
        fs.symlinkSync(taken, BACKUP_DIR);
        expect(await backupRoot()).toEqual(inside);
        fs.rmSync(BACKUP_DIR);
      }
      fs.mkdirSync(BACKUP_DIR);
      expect(await backupRoot()).toEqual({ path: BACKUP_DIR, mounted: true });
    } finally {
      fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
    }
  });

  it("runs once a day when it's on, and keeps only as many as asked for", async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 11, day, 4));
    const settings = { ...DEFAULT_BACKUP_SETTINGS, schedule: "daily", keep: 3 } as const;
    const byHand = await backUp();
    await changeBackupSettings(settings, at(1));
    expect(await backupTick(at(1))).toBe(false);
    for (let day = 2; day <= 6; day++) {
      // Busy when it's due: still due after.
      const other = beginBackup()!;
      expect(await backupTick(at(day))).toBe(false);
      other.done();
      expect(await backupTick(at(day))).toBe(true);
      await settleDetached();
      expect(await backupTick(at(day))).toBe(false);
    }
    const left = await (await openStore()).list();
    expect(left.filter((backup) => backup.trigger === "auto")).toHaveLength(3);
    expect(left.some((backup) => backup.id === byHand.id)).toBe(true);
  }, 60_000);

  it("doesn't use a day up when a deletion takes the place as it's being recorded", async () => {
    await changeBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, schedule: "daily" }, new Date("2026-12-01T04:00:00Z"));
    const save = prisma.setting.upsert;
    let other: ReturnType<typeof beginBackup> = null;
    const spy = vi.spyOn(prisma.setting, "upsert").mockImplementation(((args: Parameters<typeof save>[0]) => {
      other ??= beginBackup();
      return save(args);
    }) as never);
    try {
      expect(await backupTick(new Date("2026-12-02T04:00:00Z"))).toBe(true);
      await settleDetached();
    } finally {
      spy.mockRestore();
      (other as ReturnType<typeof beginBackup>)?.done();
    }
    expect((await (await openStore()).list()).map((backup) => backup.trigger)).toEqual(["auto"]);
  });

  it("tells the page when one came and went between two looks", async () => {
    const look = async () => (await request(app).get("/api/admin/backups/progress").set(as(admin)).expect(200)).body;
    const { changes } = (await request(app).get("/api/admin/backups").set(as(admin)).expect(200)).body;
    expect(await look()).toMatchObject({ running: null, changes });
    await backUp();
    const after = await look();
    expect(after.running).toBeNull();
    expect(after.changes).not.toBe(changes);
    const off = { schedule: "off", time: "03:00", weekday: 1, time_zone: "UTC", keep: 7 };
    await request(app).put("/api/admin/backups/settings").set(as(admin)).send(off).expect(200);
    expect((await look()).changes).not.toBe(after.changes);
  });

  it("downloads as one tar holding the storage folder and a dump that restores", async () => {
    write("a/part.stl", "solid part");
    write("Žaislai/šuo.3mf", "dog");
    const made = await backUp();
    const answer = await request(app)
      .get(`/api/admin/backups/${made.id}/download?token=${admin.token}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const tar = answer.body as Buffer;
    expect(Number(answer.headers["content-length"])).toBe(tar.length);
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "b.tar"), tar);
    execFileSync("tar", ["-xf", "b.tar"], { cwd: dir });
    const entries = execFileSync("tar", ["-tf", "b.tar"], { cwd: dir, encoding: "utf8" }).split("\n");
    expect(entries).toContain(`thingport-backup-${made.id}/storage/`);
    const folder = path.join(dir, `thingport-backup-${made.id}`);
    expect(fs.readFileSync(path.join(folder, "storage/backup-test/a/part.stl"), "utf8")).toBe("solid part");
    const names = fs.readdirSync(path.join(folder, "storage/backup-test")).map((name) => name.normalize("NFC"));
    expect(names).toContain("Žaislai");
    const listing = execFileSync("pg_restore", ["--list", path.join(folder, "database.dump")], { encoding: "utf8" });
    expect(listing).toContain("TABLE DATA public Print");
    expect(JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8")).info.id).toBe(made.id);
  });

  it("refuses to send a backup with a file missing", async () => {
    write("part.stl", "lost later");
    const made = await backUp();
    fs.rmSync((await openStore()).objectPath(sha("lost later")));
    const { body } = await request(app).get(`/api/admin/backups/${made.id}/download`).set(as(admin)).expect(409);
    expect(body.code).toBe("damaged");
  });

  it("clears what a crash left before the next one", async () => {
    const store = await openStore();
    const partial = store.partialPath("20260101-000000-abcd");
    fs.mkdirSync(partial, { recursive: true });
    fs.mkdirSync(path.join(store.root, "tmp"), { recursive: true });
    fs.writeFileSync(path.join(store.root, "tmp", "half"), "x");
    await backUp();
    expect(fs.existsSync(partial)).toBe(false);
    expect(fs.readdirSync(path.join(store.root, "tmp"))).toEqual([]);
  });

  it("stops when the server does", async () => {
    const { finished } = startBackup(admin.id);
    expect(stopBackup()).toBe(true);
    expect(await finished).toBeNull();
  });

  it("isn't started once the server is stopping, and stays due for the next start", async () => {
    await changeBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, schedule: "daily" }, new Date("2026-12-01T04:00:00Z"));
    const due = new Date("2026-12-02T04:00:00Z");
    closeBackups();
    try {
      expect(await backupTick(due)).toBe(false);
      expect(() => startBackup(admin.id)).toThrow("running already");
    } finally {
      reopenBackupsForTest();
    }
    expect(await backupTick(due)).toBe(true);
    await settleDetached();
  });
});
