import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { STORAGE } from "../src/config";
import { prisma } from "../src/db";
import { reopenLanesForTest, settleDetached } from "../src/modelFiles/lane";
import { clearHere } from "../src/services/backup/away";
import { reopenBackupsForTest } from "../src/services/backup/busy";
import { copyNow } from "../src/services/backup/copies";
import { type DriveConfig, driveLimits, DrivePlace, openFolder } from "../src/services/backup/drive";
import { beginSignIn, endSignIn, google } from "../src/services/backup/driveSignIn";
import { reopenGateForTest } from "../src/services/backup/gate";
import { bytes, readAll } from "../src/services/backup/place";
import { changePlaces, PLACES_KEY, readPlaces } from "../src/services/backup/places";
import { restoreEnd, startRestore } from "../src/services/backup/restore";
import { startBackup } from "../src/services/backup/runs";
import { readBackupSettings, readBackupState } from "../src/services/backup/settings";
import type { BackupInfo } from "../src/services/backup/store";
import { CLIENT_ID, CLIENT_SECRET, FakeDrive } from "./helpers/fakeDrive";
import { hasPgTools } from "./migrateFixture";

// Google Drive as a place for backups (src/services/backup/drive.ts), and backups that aren't kept on the server
// (away.ts), which it's most often used for.

vi.hoisted(() => {
  process.env.FILE_STORAGE += "-drive";
  process.env.BACKUP_DIR = `${process.env.FILE_STORAGE}/no-such-folder`;
});

const app = createApp();
const FOLDER = path.join(STORAGE, "drive-test");
const MB = 1024 * 1024;
const drive = new FakeDrive();
const never = new AbortController().signal;
const client = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
let admin: { id: string; token: string; email: string };
const auth = () => ({ Authorization: `Bearer ${admin.token}` });

const write = (name: string, data: string | Buffer) => {
  fs.mkdirSync(FOLDER, { recursive: true });
  fs.writeFileSync(path.join(FOLDER, name), data);
};
const read = (name: string) => fs.readFileSync(path.join(FOLDER, name));
const signIn = async () => {
  const { body } = await request(app).post("/api/login").send({ email: admin.email, password: "test-password-1" });
  admin.token = body.token as string;
};
const post = (at: string, body: object) => request(app).post(`/api/admin/backups/places${at}`).set(auth()).send(body);

/** Signs in to Google as the page has an admin do it, and gives what the place is then connected with. */
async function signedIn(place?: string) {
  const { body } = await post(
    "/drive/sign-in",
    place ? { place } : { client_id: CLIENT_ID, client_secret: CLIENT_SECRET },
  );
  return { kind: "drive", sign_in: body.id as string, address: drive.allow(body.url as string) };
}
const connect = async (extra: object = {}) => post("", { ...(await signedIn()), ...extra });
const overview = async () => (await request(app).get("/api/admin/backups").set(auth()).expect(200)).body;
const place = async () => (await readPlaces())[0];
const saveSettings = (extra: object) =>
  request(app)
    .put("/api/admin/backups/settings")
    .set(auth())
    .send({ schedule: "off", time: "03:00", weekday: 0, time_zone: "UTC", keep: 3, ...extra });
async function backUp(by: string | null = admin.id): Promise<BackupInfo | null> {
  const made = await startBackup(by).finished;
  await settleDetached();
  return made;
}
const removeHere = () => fs.rmSync(path.join(STORAGE, ".backups"), { recursive: true, force: true });
const here = (what: string) => {
  const folder = path.join(STORAGE, ".backups", what);
  return fs.existsSync(folder)
    ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).length
    : 0;
};
const infos = () => drive.names("sets/").filter((name) => name.endsWith("/info.json"));

async function clear() {
  await settleDetached();
  removeHere();
  for (const folder of [path.join(STORAGE, ".restore"), FOLDER]) fs.rmSync(folder, { recursive: true, force: true });
  await prisma.setting.deleteMany({ where: { key: { in: ["backup_settings", "backup_state", PLACES_KEY] } } });
  drive.reset();
}

beforeAll(async () => {
  driveLimits.waitMs = 1;
  restoreEnd.exit = vi.fn<() => void>();
  await drive.start();
  Object.assign(google, { signIn: `${drive.address}/auth`, token: `${drive.address}/token`, api: drive.address });
  const email = `drive-${crypto.randomBytes(4).toString("hex")}@example.com`;
  await request(app).post("/api/register").send({ email, password: "test-password-1", displayName: "D" }).expect(200);
  const { id } = await prisma.user.update({ where: { email }, data: { role: "ADMIN" } });
  admin = { id, email, token: "" };
  await signIn();
});
beforeEach(clear);
afterEach(() => {
  reopenGateForTest();
  reopenLanesForTest();
  reopenBackupsForTest();
});
afterAll(async () => {
  await clear();
  await drive.stop();
  await prisma.user.deleteMany({ where: { id: admin.id } });
});

describe("a Google Drive", () => {
  async function config(): Promise<DriveConfig> {
    const { id, url } = beginSignIn(client);
    return openFolder(await endSignIn(id, drive.allow(url), never), "Backups", never);
  }
  const names = async (at: DrivePlace, prefix: string) => {
    const found: string[] = [];
    for await (const { name } of at.list(prefix, never)) found.push(name);
    return found.toSorted();
  };

  it("takes a big file in parts, gives any of it back, and writes over it", async () => {
    const at = new DrivePlace(await config());
    const data = crypto.randomBytes(33 * MB);
    await at.put("objects/a", data.length, bytes(data.subarray(0, 7 * MB), data.subarray(7 * MB)), never);
    expect((await readAll(at.read("objects/a", never))).equals(data)).toBe(true);
    const some = await readAll(at.read("objects/a", never, { start: 5, end: 20 * MB }));
    expect(some.equals(data.subarray(5, 20 * MB))).toBe(true);
    // By another instance of it, which knows no ids.
    const again = new DrivePlace(await config());
    await again.put("objects/a", 3, bytes(Buffer.from("new")), never);
    expect(drive.names()).toEqual(["objects/a"]);
    expect((await readAll(at.read("objects/a", never))).toString()).toBe("new");
    await expect(readAll(at.read("objects/none", never))).rejects.toThrow("objects/none");
  });

  it("goes on with an upload cut off, or taken only in part", async () => {
    const at = new DrivePlace(await config());
    const data = crypto.randomBytes(20 * MB);
    let puts = 0;
    drive.before = ({ method }) => {
      if (method !== "PUT") return;
      puts += 1;
      return puts === 1 ? "drop" : puts === 3 ? { status: 503, reason: "backendError" } : undefined;
    };
    await at.put("objects/a", data.length, bytes(data), never);
    drive.before = null;
    drive.takes = 5 * MB;
    await at.put("objects/b", data.length, bytes(data), never);
    for (const name of ["objects/a", "objects/b"]) {
      expect((await readAll(at.read(name, never))).equals(data)).toBe(true);
    }
  });

  it("keeps nothing of a file whose bytes ended in an error", async () => {
    const failing = async function* () {
      yield Buffer.alloc(20 * MB);
      throw new Error("damaged");
    };
    const at = new DrivePlace(await config());
    await expect(at.put("objects/a", 20 * MB, failing(), never)).rejects.toThrow("damaged");
    expect(drive.names()).toEqual([]);
  });

  it("lists by part, page after page, also what a listing doesn't show yet, and deletes", async () => {
    const at = new DrivePlace(await config());
    for (const name of ["sets/1", "sets/2", "sets/3", "packs/1", "place.json"]) {
      await at.put(name, 1, bytes(Buffer.from("1")), never);
    }
    drive.unlisted.add("sets/3");
    expect(await names(at, "sets/")).toEqual(["sets/1", "sets/2", "sets/3"]);
    await at.remove("sets/2", never);
    await at.remove("sets/9", never);
    expect(await names(at, "sets/")).toEqual(["sets/1", "sets/3"]);
    expect(await names(at, "place")).toEqual(["place.json"]);
    expect(drive.names()).toEqual(["packs/1", "place.json", "sets/1", "sets/3"]);
  });

  it("asks for a new token when its own is refused, and waits when it's asked too much", async () => {
    const at = new DrivePlace(await config());
    await at.put("place.json", 1, bytes(Buffer.from("1")), never);
    drive.expire();
    let times = 0;
    drive.before = () => (++times <= 2 ? { status: 403, reason: "userRateLimitExceeded" } : undefined);
    expect((await readAll(at.read("place.json", never))).toString()).toBe("1");
  });

  it.each([
    [{ status: 403, reason: "storageQuotaExceeded" }, "place_full"],
    [{ status: 403, reason: "accessNotConfigured" }, "drive_off"],
    [{ status: 403, reason: "somethingElse" }, "place_failed"],
  ])("says why it can't be used: %j", async (answer, code) => {
    const at = new DrivePlace(await config());
    drive.before = () => answer;
    await expect(at.put("objects/a", 1, bytes(Buffer.from("1")), never)).rejects.toMatchObject({ code });
  });

  it("writes nothing to a folder in the trash", async () => {
    const saved = await config();
    drive.folder().trashed = true;
    const put = new DrivePlace(saved).put("objects/a", 1, bytes(Buffer.from("1")), never);
    await expect(put).rejects.toMatchObject({ code: "drive_folder_gone" });
  });
});

describe("connecting a Google Drive", () => {
  it("takes the address the sign-in ended at, and never answers with its secrets", async () => {
    const { body } = await connect({ password: "correct horse" }).then((res) => (expect(res.status).toBe(201), res));
    expect(body).toMatchObject({
      kind: "drive",
      folder: "Thingport backups",
      email: "me@example.com",
      encrypted: true,
    });
    const saved = await place();
    const { refreshToken } = (saved as { drive: DriveConfig }).drive;
    const said = JSON.stringify([body, await overview()]);
    for (const secret of [CLIENT_SECRET, refreshToken, saved.key!]) expect(said).not.toContain(secret);
    expect(drive.names()).toEqual(["owner.json", "place.json"]);
  });

  it("says why it couldn't, and may be asked again with the same sign-in", async () => {
    const codeOf = async (body: object) => (await post("", body)).body.code;
    const mine = await signedIn();
    expect(await codeOf({ ...mine, address: "http://localhost/?code=1&state=other" })).toBe("drive_address");
    expect(await codeOf({ ...mine, address: "nonsense" })).toBe("drive_address");
    expect(await codeOf({ ...mine, sign_in: crypto.randomUUID() })).toBe("drive_expired");
    const denied = new URL(mine.address);
    denied.searchParams.delete("code");
    denied.searchParams.set("error", "access_denied");
    expect(await codeOf({ ...mine, address: denied.toString() })).toBe("drive_refused");
    drive.before = () => ({ status: 403, reason: "accessNotConfigured" });
    expect(await codeOf(mine)).toBe("drive_off");
    drive.before = null;
    // Without the scheme, as some browsers copy it.
    expect((await post("", { ...mine, address: mine.address.replace("http://", "") })).status).toBe(201);
    drive.scope = "openid";
    expect(await codeOf(await signedIn())).toBe("drive_refused");
    expect((await post("/drive/sign-in", { client_id: "mine", client_secret: "x" })).body.code).toBe("drive_project");
  });

  it("is signed in to again with the client it has, to the same folder only", async () => {
    const { body } = await connect();
    await settleDetached();
    await changePlaces((all) => all.map((one) => ({ ...one, removing: ["20260101-000000-aaaa"] })));
    drive.signedOut = true;
    drive.expire();
    await copyNow();
    await settleDetached();
    expect((await place()).error!.code).toBe("drive_signed_out");
    drive.signedOut = false;
    // Its name in Drive is anyone's to change.
    drive.folder().name = "Mine";
    const again = async () =>
      request(app)
        .put(`/api/admin/backups/places/${body.id}`)
        .set(auth())
        .send(await signedIn(body.id));
    expect((await again()).status).toBe(200);
    await settleDetached();
    expect((await place()).error).toBeNull();
    drive.files.delete(drive.folder().id);
    expect((await again()).body.code).toBe("drive_folder_gone");
  });
});

describe.skipIf(!hasPgTools)("backups to a Google Drive", () => {
  it.each([null, "correct horse"])(
    "restore on a new server (password: %s)",
    async (password) => {
      const big = crypto.randomBytes(20 * MB);
      write("part.stl", "original");
      write("big.stl", big);
      await connect({ password });
      const made = await backUp();
      expect((await place()).error).toBeNull();
      removeHere();
      fs.rmSync(FOLDER, { recursive: true });
      await changePlaces(() => []);
      expect((await connect({ password })).body.code).toBe("place_taken");
      const { body } = await connect({ password, take_over: true });
      expect(body.backups).toBe(1);
      expect(await startRestore(made!.id, { safety: false }, admin.id).finished).toBeNull();
      await settleDetached();
      expect([read("part.stl").toString(), read("big.stl").equals(big)]).toEqual(["original", true]);
      reopenGateForTest();
      await signIn();
    },
    90_000,
  );
});

describe.skipIf(!hasPgTools)("backups not kept on the server", () => {
  it("has to have somewhere else, and stays off once it hasn't", async () => {
    expect((await saveSettings({ keep_here: false })).body.code).toBe("nowhere");
    const { body } = await connect();
    await saveSettings({ keep_here: false }).expect(200);
    expect((await overview()).settings.keep_here).toBe(false);
    await request(app).delete(`/api/admin/backups/places/${body.id}`).set(auth()).expect(204);
    expect((await readBackupSettings()).keepHere).toBe(true);
  });

  it("go straight there, only what's new each time, and restore from there", async () => {
    write("part.stl", "original");
    write("big.stl", crypto.randomBytes(5 * MB));
    const old = await backUp();
    await connect();
    await settleDetached();
    await saveSettings({ keep_here: false }).expect(200);
    await settleDetached();
    // The one there was is in the Drive too, so it goes from here.
    expect([infos().length, here("sets"), here("objects")]).toEqual([1, 0, 0]);

    write("new.stl", crypto.randomBytes(5 * MB));
    const before = drive.names("objects/");
    const second = await backUp();
    expect(second!.addedBytes).toBeGreaterThan(5 * MB);
    expect(second!.addedBytes).toBeLessThan(10 * MB);
    expect(drive.names("objects/")).toHaveLength(before.length + 1);
    expect([infos().length, here("sets"), here("objects")]).toEqual([2, 0, 0]);
    expect((await overview()).backups.map((one: { on_server: boolean }) => one.on_server)).toEqual([false, false]);
    // What's cleared there after it is only what no backup names.
    expect((await place()).unsettled).toBe(false);

    write("part.stl", "changed");
    expect(await startRestore(old!.id, { safety: true }, admin.id).finished).toBeNull();
    await settleDetached();
    expect([read("part.stl").toString(), fs.existsSync(path.join(FOLDER, "new.stl"))]).toEqual(["original", false]);
    expect([infos().length, here("sets")]).toEqual([3, 0]);
    reopenGateForTest();
    await signIn();
  }, 90_000);

  it("stay here when the Drive hasn't got them any more, or can't be asked", async () => {
    write("part.stl", "original");
    await connect();
    await backUp();
    for (const [id, { name }] of drive.files) if (name.startsWith("sets/")) drive.files.delete(id);
    drive.before = () => ({ status: 403, reason: "storageQuotaExceeded" });
    await saveSettings({ keep_here: false }).expect(200);
    await settleDetached();
    expect(here("sets")).toBeGreaterThan(0);
    drive.before = null;
    await clearHere();
    expect(here("sets")).toBeGreaterThan(0);
    expect((await place()).backups).toEqual([]);
    // It's copied there again, and goes from here then.
    await copyNow();
    await settleDetached();
    await clearHere();
    expect([infos().length, here("sets")]).toEqual([1, 0]);
  }, 60_000);

  it.each(["/database.dump", "objects/"])(
    "stay here when their %s was deleted from the Drive",
    async (lost) => {
      write("big.stl", crypto.randomBytes(5 * MB));
      await connect();
      await backUp();
      for (const [id, { name }] of drive.files) if (name.includes(lost)) drive.files.delete(id);
      await saveSettings({ keep_here: false }).expect(200);
      await settleDetached();
      expect([infos().length, here("sets") > 0, here("objects")]).toEqual([1, true, 1]);
      drive.asked.length = 0;
      await clearHere();
      expect(drive.asked).toEqual([]);
    },
    60_000,
  );

  it("needs no room for the library here", async () => {
    write("big.stl", crypto.randomBytes(5 * MB));
    await connect();
    await saveSettings({ keep_here: false }).expect(200);
    let most = 0;
    drive.before = () => void (most = Math.max(most, here("objects")));
    expect(await backUp()).not.toBeNull();
    expect(most).toBe(0);
  }, 60_000);

  it("fails when no place takes it, and the next goes on from what was sent", async () => {
    for (const name of ["a", "b", "c"]) write(`${name}.stl`, crypto.randomBytes(5 * MB));
    await connect();
    await saveSettings({ keep_here: false }).expect(200);
    let started = 0;
    drive.before = ({ method, path: at }) =>
      method === "POST" && at.startsWith("/upload/") && ++started > 2
        ? { status: 403, reason: "storageQuotaExceeded" }
        : undefined;
    expect(await backUp()).toBeNull();
    expect((await readBackupState()).error!.code).toBe("place_full");
    expect((await place()).error!.code).toBe("place_full");
    drive.before = null;
    const sent = drive.names("objects/");
    // Tried again on its own meanwhile, which leaves them.
    await copyNow();
    await settleDetached();
    expect(drive.names("objects/")).toEqual(sent);
    expect((await place()).error).toBeNull();
    drive.asked.length = 0;
    expect(await backUp()).not.toBeNull();
    expect(drive.names("objects/")).toHaveLength(3);
    expect(drive.names("objects/")).toEqual(expect.arrayContaining(sent));
    expect([infos().length, here("sets"), here("objects")]).toEqual([1, 0, 0]);
  }, 60_000);

  it("keeps a file that changes while it's sent", async () => {
    write("a.stl", crypto.randomBytes(5 * MB));
    await connect();
    await saveSettings({ keep_here: false }).expect(200);
    let changed = false;
    drive.before = ({ method, path: at }) => {
      if (method !== "POST" || !at.startsWith("/upload/") || changed) return;
      changed = true;
      write("a.stl", Buffer.alloc(5 * MB, "changed"));
    };
    const made = await backUp();
    expect(made!.unreadable).toBe(0);
    fs.rmSync(path.join(FOLDER, "a.stl"));
    expect(await startRestore(made!.id, { safety: false }, admin.id).finished).toBeNull();
    await settleDetached();
    expect(read("a.stl").subarray(0, 7).toString()).toBe("changed");
    reopenGateForTest();
    await signIn();
    await clearHere();
  }, 60_000);
});
