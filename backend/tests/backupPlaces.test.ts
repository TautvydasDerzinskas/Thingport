import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma, setActiveClient } from "../src/db";
import { reopenLanesForTest, settleDetached } from "../src/modelFiles/lane";
import { closeBackups, holdBackup, reopenBackupsForTest } from "../src/services/backup/busy";
import { cancelCopies, copyNow, copyProgress, placeWork, startCopies } from "../src/services/backup/copies";
import { newKey, Sealer, sealedSize, unlockKey } from "../src/services/backup/crypt";
import { reopenGateForTest } from "../src/services/backup/gate";
import { bytes, readAll } from "../src/services/backup/place";
import { changePlace, changePlaces, PLACES_KEY, readPlaces } from "../src/services/backup/places";
import { restoreEnd, startRestore } from "../src/services/backup/restore";
import { openStore, startBackup } from "../src/services/backup/runs";
import { DEFAULT_BACKUP_SETTINGS, readBackupState, saveBackupSettings } from "../src/services/backup/settings";
import { S3Place, s3Limits } from "../src/services/backup/s3";
import type { BackupInfo } from "../src/services/backup/store";
import { s3Address } from "../src/routes/adminBackupPlaces";
import { ACCESS_KEY, BUCKET, FakeS3, fakeS3Fields, SECRET_KEY } from "./helpers/fakeS3";
import { hasPgTools } from "./migrateFixture";

// Copying backups to a place (src/services/backup/copies.ts): what gets there is whole and comes back whole, a copy cut
// off goes on from what it sent, and nothing is deleted there that a backup needs.

vi.hoisted(() => {
  process.env.FILE_STORAGE += "-places";
  process.env.BACKUP_DIR = `${process.env.FILE_STORAGE}/no-such-folder`;
});

const app = createApp();
const FOLDER = path.join(STORAGE, "places-test");
const MB = 1024 * 1024;
const s3 = new FakeS3();
const exit = vi.fn<() => void>();
const never = new AbortController().signal;
let admin: { id: string; token: string; email: string };
const auth = () => ({ Authorization: `Bearer ${admin.token}` });

const write = (name: string, data: string | Buffer) => {
  const file = path.join(FOLDER, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
const read = (name: string) => fs.readFileSync(path.join(FOLDER, name));

async function signIn() {
  const { body } = await request(app).post("/api/login").send({ email: admin.email, password: "test-password-1" });
  admin.token = body.token as string;
}

/** Backs up, and waits for what's copied after it. */
async function backUp(by: string | null = admin.id): Promise<BackupInfo> {
  const made = await startBackup(by).finished;
  if (!made) throw new Error(`No backup: ${JSON.stringify((await readBackupState()).error)}`);
  await settleDetached();
  return made;
}

const connect = (extra: object = {}) =>
  request(app)
    .post("/api/admin/backups/places")
    .set(auth())
    .send({ ...fakeS3Fields(s3), ...extra });
const overview = async () => (await request(app).get("/api/admin/backups").set(auth()).expect(200)).body;
const place = async () => (await readPlaces())[0];
const removeHere = () => fs.rmSync(path.join(STORAGE, ".backups"), { recursive: true, force: true });

async function clear() {
  await settleDetached();
  removeHere();
  for (const folder of [path.join(STORAGE, ".restore"), FOLDER]) fs.rmSync(folder, { recursive: true, force: true });
  await prisma.setting.deleteMany({ where: { key: { in: ["backup_settings", "backup_state", PLACES_KEY] } } });
  s3.reset();
}

beforeAll(async () => {
  s3Limits.waitMs = 1;
  restoreEnd.exit = exit;
  await s3.start();
  const email = `places-${crypto.randomBytes(4).toString("hex")}@example.com`;
  await request(app)
    .post("/api/register")
    .send({ email, password: "test-password-1", displayName: "Places" })
    .expect(200);
  const { id } = await prisma.user.update({ where: { email }, data: { role: "ADMIN" } });
  admin = { id, email, token: "" };
  await signIn();
});
beforeEach(clear);
afterEach(async () => {
  // One a failed test left waiting would hold up all the tests after it.
  await cancelCopies();
  reopenGateForTest();
  reopenLanesForTest();
  reopenBackupsForTest();
  exit.mockClear();
});
afterAll(async () => {
  await clear();
  await s3.stop();
  await prisma.user.deleteMany({ where: { id: admin.id } });
});

describe("a bucket", () => {
  const open = (extra: object = {}) =>
    new S3Place({
      endpoint: s3.address,
      region: s3.region,
      bucket: BUCKET,
      folder: "a/b",
      accessKey: ACCESS_KEY,
      secretKey: SECRET_KEY,
      ...extra,
    });

  it("takes a big file in parts, and gives any part of it back", async () => {
    const data = crypto.randomBytes(33 * MB);
    await open().put("big", data.length, bytes(data.subarray(0, 7 * MB), data.subarray(7 * MB)), never);
    expect(s3.asked.filter(({ query }) => query.has("partNumber"))).toHaveLength(3);
    expect(s3.files.get("a/b/big")!.equals(data)).toBe(true);
    const some = await readAll(open().read("big", never, { start: 5, end: 20 * MB }));
    expect(some.equals(data.subarray(5, 20 * MB))).toBe(true);
  });

  it("keeps nothing of a file whose bytes ended in an error", async () => {
    const failing = async function* () {
      yield Buffer.alloc(20 * MB);
      throw new Error("damaged");
    };
    await expect(open().put("big", 20 * MB, failing(), never)).rejects.toThrow("damaged");
    expect([s3.files.size, s3.uploads.size]).toEqual([0, 0]);
  });

  it("goes on where a broken connection stopped it, and tries again what the service failed at", async () => {
    const data = crypto.randomBytes(200_000);
    await open().put("file", data.length, bytes(data), never);
    let times = 0;
    s3.before = () => (++times <= 2 ? "cut" : times === 3 ? { status: 503, code: "SlowDown" } : undefined);
    expect((await readAll(open().read("file", never))).equals(data)).toBe(true);
    expect(s3.asked.at(-1)!.range).toBe("bytes=150000-");
  });

  it("reads a big file slower than a server that then closes the connection sends it", async () => {
    // Read with Node's fetch, this ends the process.
    const data = crypto.randomBytes(16 * MB);
    await open().put("file", data.length, bytes(data), never);
    s3.closing = true;
    const parts: Buffer[] = [];
    for await (const part of open().read("file", never)) {
      parts.push(part);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(Buffer.concat(parts).equals(data)).toBe(true);
  });

  it("lists all its files, page after page, and deletes one", async () => {
    for (const name of ["x/1", "x/2", "x/3", "x/4", "x/5", "y/1"])
      await open().put(name, 1, bytes(Buffer.from("1")), never);
    await open().remove("x/3", never);
    const names = [];
    for await (const { name } of open().list("x/", never)) names.push(name);
    expect(names).toEqual(["x/1", "x/2", "x/4", "x/5"]);
  });

  it.each([
    ["isn't one", "true"],
    ["was cut short", "<ListBucketResult><Contents><Key>a/b/one</Key><Size>1</Size></Contents>"],
    ["goes on without saying where", "<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>"],
  ])("takes no list that %s for a whole one", async (_, text) => {
    s3.before = () => ({ text });
    const all = async () => {
      const names: string[] = [];
      for await (const { name } of open().list("", never)) names.push(name);
      return names;
    };
    await expect(all()).rejects.toMatchObject({ code: "place_failed" });
  });

  it("clears uploads never finished", async () => {
    s3.uploads.set("left", { name: "a/b/big", parts: new Map() });
    s3.uploads.set("others", { name: "elsewhere", parts: new Map() });
    await open().tidy(never);
    expect([...s3.uploads.keys()]).toEqual(["others"]);
  });

  it("stops clearing them once it's told to", async () => {
    for (const id of ["one", "two"]) s3.uploads.set(id, { name: `a/b/${id}`, parts: new Map() });
    const stop = new AbortController();
    s3.before = ({ method }) => void (method === "DELETE" && stop.abort());
    await expect(open().tidy(stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect([...s3.uploads.keys()]).toEqual(["two"]);
  });

  it.each([
    [{ secretKey: "wrong" }, "place_denied"],
    [{ accessKey: "wrong" }, "place_denied"],
    [{ bucket: "no-such-bucket" }, "place_no_bucket"],
    [{ region: "us-east-1" }, "place_region"],
    [{ endpoint: "http://127.0.0.1:1" }, "place_unreachable"],
  ])("says why it can't be used: %j", async (wrong, code) => {
    await expect(open(wrong).put("file", 1, bytes(Buffer.from("1")), never)).rejects.toMatchObject({ code });
  });
});

describe("a service's address", () => {
  it("goes by the region on Amazon, and carries it on Backblaze", () => {
    const at = (service: "aws" | "r2" | "b2" | "other", address = "", region = "") =>
      s3Address({ service, address, region });
    expect(at("aws", "", "eu-central-1").endpoint).toBe("https://s3.eu-central-1.amazonaws.com");
    expect(at("b2", "s3.eu-central-003.backblazeb2.com")).toEqual({
      endpoint: "https://s3.eu-central-003.backblazeb2.com",
      region: "eu-central-003",
    });
    expect(at("r2", "https://abc.r2.cloudflarestorage.com/").region).toBe("auto");
    expect(at("other", "http://192.168.1.20:9000/")).toEqual({
      endpoint: "http://192.168.1.20:9000",
      region: "us-east-1",
    });
    expect(() => at("other", "")).toThrow("Not an address");
    expect(() => at("other", "http://user:pass@nas")).toThrow("Not an address");
  });
});

describe("encryption", () => {
  const sealer = new Sealer(crypto.randomBytes(32));
  const seal = (data: Buffer) => readAll(sealer.seal("a", bytes(data)));

  it.each([0, 1, MB - 1, MB, MB + 1, 3 * MB])("gives %i bytes back, at the length it says", async (size) => {
    const data = crypto.randomBytes(size);
    const sealed = await seal(data);
    expect(sealed.length).toBe(sealedSize(size));
    // In pieces that end anywhere.
    const pieces = [sealed.subarray(0, 7), sealed.subarray(7, 100), sealed.subarray(100)];
    expect((await readAll(sealer.open("a", bytes(...pieces)))).equals(data)).toBe(true);
  });

  it("refuses what was changed, cut, moved or stands in for another", async () => {
    const sealed = await seal(crypto.randomBytes(3 * MB));
    const chunk = MB + 16;
    const changed = Buffer.from(sealed);
    changed[2 * MB] ^= 1;
    const swapped = Buffer.concat([
      sealed.subarray(0, 16),
      sealed.subarray(16 + chunk, 16 + 2 * chunk),
      sealed.subarray(16, 16 + chunk),
      sealed.subarray(16 + 2 * chunk),
    ]);
    for (const bad of [changed, swapped, sealed.subarray(0, 16 + 2 * chunk), sealed.subarray(0, 10), Buffer.alloc(0)]) {
      await expect(readAll(sealer.open("a", bytes(bad)))).rejects.toMatchObject({ code: "damaged" });
    }
    await expect(readAll(sealer.open("b", bytes(sealed)))).rejects.toMatchObject({ code: "damaged" });
  });

  it("opens the key with its password only", async () => {
    const { key, locked } = await newKey("correct horse");
    expect((await unlockKey(locked, "correct horse"))!.equals(key)).toBe(true);
    expect(await unlockKey(locked, "correct hose")).toBeNull();
  });
});

describe("what a place is without", () => {
  const info = (id: string, trigger: "auto" | "manual") => ({ id, createdAt: id, trigger }) as BackupInfo;
  const ids = (all: BackupInfo[]) => all.map(({ id }) => id);

  it("is every backup made by hand and the newest automatic ones, newest first", () => {
    const local = [info("1", "manual"), info("2", "auto"), info("3", "auto"), info("4", "auto")];
    const work = placeWork(local, [info("3", "auto")], 2);
    expect([ids(work.copy), ids(work.prune)]).toEqual([["4", "1"], []]);
  });

  it("never copies one only to delete it", () => {
    const there = [info("7", "auto"), info("8", "auto"), info("9", "auto"), info("0", "manual")];
    const work = placeWork([info("1", "auto")], there, 2);
    expect([ids(work.copy), ids(work.prune)]).toEqual([[], ["7"]]);
  });
});

describe("connecting a place", () => {
  it("leaves only what the place is, and never answers with its secrets", async () => {
    const { body } = await connect({ password: "correct horse" }).expect(201);
    expect(body).toMatchObject({ bucket: BUCKET, folder: "thingport", encrypted: true, enabled: true, error: null });
    await settleDetached();
    expect(s3.names()).toEqual(["thingport/owner.json", "thingport/place.json"]);
    const { key } = await place();
    const said = JSON.stringify([body, await overview()]);
    for (const secret of [SECRET_KEY, key!, "correct horse"]) expect(said).not.toContain(secret);
    expect(s3.files.get("thingport/place.json")!.toString()).not.toContain(key!);
  });

  it("says why it couldn't, and adds nothing", async () => {
    expect((await connect({ secret_key: "wrong" }).expect(409)).body.code).toBe("place_denied");
    expect((await connect({ address: "nowhere at all" }).expect(400)).body.code).toBe("place_address");
    await connect({ folder: "../up" }).expect(400);
    await connect({ password: "short" }).expect(400);
    s3.before = ({ method }) => (method === "DELETE" ? { status: 403, code: "AccessDenied" } : undefined);
    expect((await connect().expect(409)).body.code).toBe("place_denied");
    expect(await readPlaces()).toEqual([]);
  });

  it("is for admins", async () => {
    await prisma.user.update({ where: { id: admin.id }, data: { role: "MEMBER" } });
    try {
      expect((await connect()).status).toBe(403);
    } finally {
      await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
    }
  });

  it("asks for the password of one that has one, and before taking it from another instance", async () => {
    await connect({ password: "correct horse" }).expect(201);
    expect((await connect({ password: "correct horse" }).expect(409)).body.code).toBe("place_already");
    // As another instance sees it.
    const theirs = await readPlaces();
    await changePlaces(() => []);
    const codeOf = async (extra: object) => (await connect(extra).expect(409)).body.code;
    expect(await codeOf({})).toBe("place_password_needed");
    expect(await codeOf({ password: "wrong horse" })).toBe("place_password");
    expect(await codeOf({ password: "correct horse" })).toBe("place_taken");
    await connect({ password: "correct horse", take_over: true }).expect(201);
    expect((await place()).key).toBe(theirs[0].key);
  });

  it("is changed only to where the same place is", async () => {
    const { body } = await connect().expect(201);
    const put = (extra: object) =>
      request(app)
        .put(`/api/admin/backups/places/${body.id}`)
        .set(auth())
        .send({ ...fakeS3Fields(s3), secret_key: "", ...extra });
    await put({}).expect(200);
    expect((await place()).s3.secretKey).toBe(SECRET_KEY);
    expect((await put({ folder: "another" }).expect(409)).body.code).toBe("place_changed");
    expect((await put({ secret_key: "wrong" }).expect(409)).body.code).toBe("place_denied");
    expect((await place()).s3).toMatchObject({ folder: "thingport", secretKey: SECRET_KEY });
  });

  it("is forgotten with its backups left there, free for another instance", async () => {
    const { body } = await connect().expect(201);
    await request(app).delete(`/api/admin/backups/places/${body.id}`).set(auth()).expect(204);
    expect(await readPlaces()).toEqual([]);
    expect(s3.names()).toEqual(["thingport/place.json"]);
    await connect().expect(201);
  });
});

describe("the places kept", () => {
  it("aren't written to a database switched to while they're changed", async () => {
    await connect().expect(201);
    await settleDetached();
    const upsert = vi.fn<() => void>();
    const other = { $use: () => undefined, $disconnect: async () => undefined, setting: { upsert } };
    try {
      await changePlaces((places) => {
        setActiveClient(other as unknown as PrismaClient, "postgresql://other");
        return places;
      }).catch(() => undefined);
    } finally {
      setActiveClient(new PrismaClient(), process.env.DATABASE_URL!);
    }
    expect(upsert).not.toHaveBeenCalled();
    expect(await readPlaces()).toHaveLength(1);
  });

  it("are cleared of what a copy cut off left there, with nothing else to do", async () => {
    await connect().expect(201);
    await settleDetached();
    await changePlaces(() => []);
    s3.files.set(`thingport/packs/${"0".repeat(32)}`, Buffer.from("left"));
    await connect({ take_over: true }).expect(201);
    await settleDetached();
    expect(s3.names()).toEqual(["thingport/owner.json", "thingport/place.json"]);
    expect((await place()).unsettled).toBe(false);
  });
});

describe.skipIf(!hasPgTools)("copying backups to a place", () => {
  const packs = () => s3.names("thingport/packs/");
  const objects = () => s3.names("thingport/objects/");
  const infos = () => s3.names("thingport/sets/").filter((name) => name.endsWith("/info.json"));

  it("sends a backup with its small files together, and later only what's new", async () => {
    for (let n = 0; n < 30; n++) write(`small-${n}.jpg`, `picture ${n}`);
    write("big.stl", crypto.randomBytes(5 * MB));
    await connect().expect(201);
    const first = await backUp();
    expect([packs().length, objects().length, infos().length]).toEqual([1, 1, 1]);
    write("small-30.jpg", "one more");
    s3.asked.length = 0;
    const second = await backUp();
    expect([packs().length, objects().length, infos().length]).toEqual([2, 1, 2]);
    expect(s3.asked.filter(({ method, name }) => method === "PUT" && name.includes("objects/"))).toEqual([]);
    const { backups, copying, places } = await overview();
    const { id } = await place();
    expect(backups.map((one: { id: string }) => one.id)).toEqual([second.id, first.id]);
    expect(backups[0]).toMatchObject({ on_server: true, places: [id] });
    expect([copying, places[0].backups]).toEqual([null, 2]);
    // Nothing is due, so nothing is asked.
    s3.asked.length = 0;
    startCopies();
    await settleDetached();
    expect(s3.asked).toEqual([]);
  }, 60_000);

  it("copies the backups there were before the place", async () => {
    write("part.stl", "part");
    const { id } = await backUp();
    await connect().expect(201);
    await settleDetached();
    expect(infos()).toEqual([`thingport/sets/${id}/info.json`]);
  }, 60_000);

  it("gives nothing away of an encrypted one, by its names either", async () => {
    write("known.stl", "a file everybody has");
    write("big.stl", Buffer.alloc(5 * MB, "a big file everybody has"));
    await connect({ password: "correct horse" }).expect(201);
    await backUp();
    const everything = Buffer.concat([...s3.files.values()]);
    for (const word of ["everybody has", "known.stl", admin.email, "PGDMP", "createdAt"]) {
      expect(everything.includes(word)).toBe(false);
    }
    const big = crypto.createHash("sha256").update(read("big.stl")).digest("hex");
    expect(objects()).toHaveLength(1);
    expect(objects()[0]).not.toContain(big);
  }, 60_000);

  it("goes on after a failure from what it sent, and tells every admin once", async () => {
    for (const name of ["a", "b", "c"]) write(`${name}.stl`, crypto.randomBytes(5 * MB));
    await connect().expect(201);
    let sent = 0;
    s3.before = ({ method, name }) =>
      method === "PUT" && !name.includes("test-") && (++sent > 2 || name.includes("/sets/"))
        ? { status: 403, code: "AccessDenied" }
        : undefined;
    const told = () => prisma.notification.count({ where: { userId: admin.id, title: "A backup couldn't be copied" } });
    const before = await told();
    const { id } = await backUp();
    const got = objects().length + packs().length;
    expect(got).toBeGreaterThan(0);
    expect(infos()).toEqual([]);
    let state = await overview();
    expect(state.error).toBeNull();
    expect(state.places[0].error.code).toBe("place_denied");
    expect(state.backups[0]).toMatchObject({ id, on_server: true, places: [] });
    await copyNow();
    await settleDetached();
    expect(await told()).toBe(before + 1);

    // Not tried again at each tick.
    s3.asked.length = 0;
    startCopies();
    await settleDetached();
    expect(s3.asked).toEqual([]);

    s3.before = null;
    const kept = [...objects(), ...packs()];
    await request(app)
      .post(`/api/admin/backups/places/${(await place()).id}/copy`)
      .set(auth())
      .expect(204);
    await settleDetached();
    state = await overview();
    expect(state.places[0].error).toBeNull();
    expect(state.backups[0].places).toHaveLength(1);
    expect([...objects(), ...packs()]).toEqual(expect.arrayContaining(kept));
    expect(s3.asked.filter(({ method, name }) => method === "PUT" && kept.includes(name))).toEqual([]);
  }, 60_000);

  /** Starts a backup whose copy waits on its first file, and resolves once it does. */
  async function untilCopying(): Promise<BackupInfo> {
    const waiting = new Promise<void>((resolve) => {
      s3.before = ({ method, name }) => {
        if (method !== "PUT" || !/objects|packs/.test(name)) return;
        resolve();
        return "hang";
      };
    });
    const made = await startBackup(admin.id).finished;
    await waiting;
    return made!;
  }

  it("holds neither a backup nor a model while it copies, and is stopped until the next one", async () => {
    write("part.stl", "part");
    await connect().expect(201);
    await untilCopying();
    const { copying, running } = await overview();
    expect([copying.place, running]).toEqual([(await place()).id, null]);
    expect(copying.total_bytes).toBeGreaterThan(0);
    // Another backup is made meanwhile.
    write("part.stl", "another");
    expect(await startBackup(admin.id).finished).not.toBeNull();
    await request(app).post("/api/admin/backups/copying/cancel").set(auth()).expect(204);
    s3.before = null;
    await settleDetached();
    expect(copyProgress()).toBeNull();
    startCopies();
    await settleDetached();
    expect(infos()).toEqual([]);
    expect((await overview()).places[0]).toMatchObject({ stopped: true, error: null });
    await request(app).post("/api/admin/backups/copying/cancel").set(auth()).expect(409);
    await backUp();
    expect(infos()).toHaveLength(3);
  }, 60_000);

  it("is cut off by a stop of the server, and goes on at the next start", async () => {
    write("part.stl", "part");
    await connect().expect(201);
    await untilCopying();
    closeBackups();
    await settleDetached();
    s3.before = null;
    startCopies();
    await settleDetached();
    expect(infos()).toEqual([]);
    reopenBackupsForTest();
    startCopies();
    await settleDetached();
    expect(infos()).toHaveLength(1);
    expect((await place()).error).toBeNull();
  }, 60_000);

  it("deletes a backup everywhere, also the one being copied, with what only it had", async () => {
    write("part.stl", "first");
    write("big.stl", crypto.randomBytes(5 * MB));
    await connect().expect(201);
    const first = await backUp();
    fs.rmSync(path.join(FOLDER, "big.stl"));
    write("part.stl", "second");
    const second = await untilCopying();
    const remove = (id: string) => request(app).delete(`/api/admin/backups/${id}`).set(auth());
    await remove(second.id).expect(204);
    s3.before = null;
    await settleDetached();
    expect(infos()).toEqual([`thingport/sets/${first.id}/info.json`]);
    const third = await backUp();
    expect(objects()).toHaveLength(1);
    const release = holdBackup(first.id);
    await remove(first.id).expect(409);
    release();
    await remove(first.id).expect(204);
    await settleDetached();
    expect(infos()).toEqual([`thingport/sets/${third.id}/info.json`]);
    expect(objects()).toEqual([]);
    expect((await overview()).backups).toHaveLength(1);
    // One only there.
    removeHere();
    await remove(third.id).expect(204);
    await settleDetached();
    expect(s3.names()).toEqual(["thingport/owner.json", "thingport/place.json"]);
    await remove(third.id).expect(404);
  }, 90_000);

  it("deletes one a place has without this server knowing, its last answer lost", async () => {
    write("part.stl", "part");
    const { body } = await connect().expect(201);
    const made = await backUp();
    await changePlace(body.id, () => ({ backups: [], unsettled: true }));
    await request(app).delete(`/api/admin/backups/${made.id}`).set(auth()).expect(204);
    await settleDetached();
    expect(infos()).toEqual([]);
    expect(await place()).toMatchObject({ backups: [], removing: [] });
  }, 60_000);

  it("reads a backup from another place when one's copy can't be read, and offers no download of half of one", async () => {
    write("part.stl", "original");
    await connect().expect(201);
    await connect({ folder: "second" }).expect(201);
    const { id } = await backUp();
    removeHere();
    const download = () => request(app).get(`/api/admin/backups/${id}/download`).set(auth());
    s3.files.set(`thingport/sets/${id}/manifest.json.gz`, Buffer.from("not a manifest"));
    await download().expect(200);
    s3.files.delete(`second/sets/${id}/database.dump`);
    expect((await download().expect(409)).body.code).toBe("damaged");
  }, 60_000);

  it("reads a backup from where all of it is", async () => {
    write("part.stl", "original");
    await connect().expect(201);
    await connect({ folder: "second" }).expect(201);
    const { id } = await backUp();
    const download = () => request(app).get(`/api/admin/backups/${id}/download`).set(auth());
    fs.rmSync((await openStore()).dumpPath(id));
    await download().expect(200);
    s3.files.delete(`thingport/sets/${id}/database.dump`);
    await download().expect(200);
    s3.files.delete(`second/sets/${id}/database.dump`);
    expect((await download().expect(409)).body.code).toBe("damaged");
  }, 60_000);

  it("reads a backup from a place when the disk here can't read its own", async () => {
    write("part.stl", "original");
    await connect().expect(201);
    const { id } = await backUp();
    // A folder in its place can't be read by anyone, root included.
    const manifest = path.join((await openStore()).setPath(id), "manifest.json");
    fs.rmSync(manifest);
    fs.mkdirSync(manifest);
    const download = () => request(app).get(`/api/admin/backups/${id}/download`).set(auth());
    await download().expect(200);
    s3.files.delete(`thingport/sets/${id}/manifest.json.gz`);
    expect((await download()).status).toBeGreaterThanOrEqual(500);
  }, 60_000);

  it("keeps as many automatic ones there as here", async () => {
    await saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, schedule: "daily", keep: 3 }, "2026-01-01");
    await connect().expect(201);
    const byHand = await backUp();
    for (let n = 0; n < 4; n++) {
      write("part.stl", `version ${n}`);
      await backUp(null);
    }
    expect(infos()).toHaveLength(4);
    expect(infos()).toContain(`thingport/sets/${byHand.id}/info.json`);
    expect((await place()).unsettled).toBe(false);
  }, 90_000);

  it("deletes by how many are to be kept once it has copied, not as it was when it started", async () => {
    const save = (keep: number) =>
      saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, schedule: "daily", keep }, "2026-01-01");
    await save(3);
    await connect().expect(201);
    for (let n = 0; n < 4; n++) {
      write("part.stl", `version ${n}`);
      if (n === 3) {
        s3.before = async ({ method, name }) => {
          if (method === "PUT" && name.endsWith("/info.json")) await save(7);
        };
      }
      await backUp(null);
    }
    expect(infos()).toHaveLength(4);
  }, 90_000);

  it("deletes no automatic ones there while they're off, as on a new server that's to restore one", async () => {
    await saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, schedule: "daily", keep: 7 }, "2026-01-01");
    await connect().expect(201);
    for (let n = 0; n < 4; n++) {
      write("part.stl", `version ${n}`);
      await backUp(null);
    }
    removeHere();
    await changePlaces(() => []);
    await saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS, keep: 3 }, "2026-01-01");
    await connect({ take_over: true }).expect(201);
    await settleDetached();
    expect((await place()).unsettled).toBe(false);
    expect(infos()).toHaveLength(4);
  }, 90_000);

  it("deletes nothing while a backup there can't be read", async () => {
    write("part.stl", "first");
    await connect().expect(201);
    const first = await backUp();
    write("part.stl", "second");
    const second = await backUp();
    removeHere();
    s3.files.set(`thingport/sets/${first.id}/manifest.json.gz`, Buffer.from("not a manifest"));
    const before = packs();
    await request(app).delete(`/api/admin/backups/${second.id}`).set(auth()).expect(204);
    await settleDetached();
    expect(infos()).toHaveLength(1);
    expect(packs()).toEqual(before);
  }, 60_000);

  it("stops at another instance's having taken the folder over", async () => {
    write("part.stl", "part");
    await connect().expect(201);
    s3.files.set("thingport/owner.json", Buffer.from(JSON.stringify({ owner: "another" })));
    await backUp();
    expect((await place()).error!.code).toBe("place_taken");
    expect(infos()).toEqual([]);
    const { id } = await place();
    await request(app).post(`/api/admin/backups/places/${id}/copy`).set(auth()).send({ take_over: true }).expect(204);
    await settleDetached();
    expect((await place()).error).toBeNull();
    expect(infos()).toHaveLength(1);
    s3.files.set("thingport/place.json", Buffer.from(JSON.stringify({ format: 1, id: crypto.randomUUID() })));
    await backUp();
    expect((await place()).error!.code).toBe("place_changed");
  }, 60_000);

  it("doesn't take a damaged backup for a good one, and copies the others", async () => {
    write("part.stl", "good");
    const good = await backUp();
    write("part.stl", "bad!");
    const bad = await backUp();
    const store = await openStore();
    const { sha256 } = (await store.manifest(bad.id))!.files.find(({ path: at }) => at === "places-test/part.stl")!;
    fs.writeFileSync(store.objectPath(sha256), "bad?");
    await connect().expect(201);
    await settleDetached();
    expect(infos()).toEqual([`thingport/sets/${good.id}/info.json`]);
    expect((await place()).error!.code).toBe("damaged");
  }, 60_000);

  it("does nothing more for one turned off but delete", async () => {
    write("part.stl", "part");
    const { body } = await connect().expect(201);
    const first = await backUp();
    const set = (enabled: boolean) =>
      request(app).put(`/api/admin/backups/places/${body.id}/enabled`).set(auth()).send({ enabled }).expect(200);
    await set(false);
    const second = await backUp();
    expect(infos()).toEqual([`thingport/sets/${first.id}/info.json`]);
    await request(app).delete(`/api/admin/backups/${first.id}`).set(auth()).expect(204);
    await settleDetached();
    expect(infos()).toEqual([]);
    await set(true);
    await settleDetached();
    expect(infos()).toEqual([`thingport/sets/${second.id}/info.json`]);
  }, 60_000);

  it.each([null, "correct horse"])(
    "restores on a new server from the place alone (password: %s)",
    async (password) => {
      const big = crypto.randomBytes(5 * MB);
      write("part.stl", "original");
      write("copy.stl", "original");
      write("empty.txt", "");
      write("big.stl", big);
      await connect({ password }).expect(201);
      const { id } = await backUp();
      // The server is gone, and a new one connects to the place.
      removeHere();
      fs.rmSync(FOLDER, { recursive: true });
      write("since.stl", "since");
      await changePlaces(() => []);
      const { body } = await connect({ password, take_over: true }).expect(201);
      expect(body.backups).toBe(1);
      expect((await overview()).backups[0]).toMatchObject({ id, on_server: false, places: [body.id] });

      // As a file too.
      const { headers, body: file } = await request(app)
        .get(`/api/admin/backups/${id}/download`)
        .set(auth())
        .buffer()
        .parse((res, done) => {
          const parts: Buffer[] = [];
          res.on("data", (part: Buffer) => parts.push(part)).on("end", () => done(null, Buffer.concat(parts)));
        })
        .expect(200);
      expect(file.length).toBe(Number(headers["content-length"]));
      expect(file.includes(big)).toBe(true);

      expect(await startRestore(id, { safety: false }, admin.id).finished).toBeNull();
      await settleDetached();
      expect(["part.stl", "copy.stl", "empty.txt"].map((name) => read(name).toString())).toEqual([
        "original",
        "original",
        "",
      ]);
      expect(read("big.stl").equals(big)).toBe(true);
      expect(fs.existsSync(path.join(FOLDER, "since.stl"))).toBe(false);
      expect(fs.readdirSync(path.join(STORAGE, ".restore"))).toEqual([]);
      expect(exit).toHaveBeenCalledOnce();
      // The place connected now, not the one the backup's database had.
      expect((await readPlaces()).map((one) => one.id)).toEqual([body.id]);
      reopenGateForTest();
      await signIn();
    },
    90_000,
  );

  it("changes nothing when what's in the place is damaged or out of reach", async () => {
    write("part.stl", "original");
    await connect().expect(201);
    const { id } = await backUp();
    removeHere();
    write("part.stl", "newer!!");
    const [pack] = packs();
    const whole = s3.files.get(pack)!;
    const broken = Buffer.from(whole);
    broken.set(Buffer.from("0"), broken.indexOf("original"));
    s3.files.set(pack, broken);
    const failed = async () => {
      const failure = await startRestore(id, { safety: false }, admin.id).finished;
      await settleDetached();
      return failure?.code;
    };
    expect(await failed()).toBe("damaged");
    s3.before = () => ({ status: 500, code: "InternalError" });
    expect(await failed()).toBe("place_failed");
    await request(app).get(`/api/admin/backups/${id}/download`).set(auth()).expect(409);
    expect(read("part.stl").toString()).toBe("newer!!");
    expect(exit).not.toHaveBeenCalled();
  }, 60_000);
});
