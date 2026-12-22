import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import type { BackupPlace, BackupSettings } from "../../api/backups";
import { emptyPlace, enableDriveUrl, placeDetail, placeName, placeReady, readClientFile, saveAround } from "./places";

const t = ((key: string) => key.replace("adminSettings.backups.", "")) as unknown as TFunction;
const { secret_key: _secret, ...fields } = emptyPlace();
type S3Place = Extract<BackupPlace, { kind: "s3" }>;
const place = (extra: Partial<S3Place> = {}): S3Place => ({
  ...fields,
  id: "p1",
  bucket: "my-backups",
  encrypted: false,
  enabled: true,
  backups: 0,
  error: null,
  stopped: false,
  ...extra,
});

describe("a place in words", () => {
  it("is named by its service, and one of one's own by its address too", () => {
    expect([placeName(t, place()), placeDetail(place())]).toEqual(["Amazon S3", "my-backups/thingport"]);
    const own = place({ service: "other", folder: "", address: "http://192.168.1.20:9000" });
    expect([placeName(t, own), placeDetail(own)]).toEqual(["places.bucket", "my-backups · 192.168.1.20:9000"]);
  });
});

describe("a Google Drive", () => {
  const file = { client_id: "123-abc.apps.googleusercontent.com", client_secret: "s", project_id: "my-backups-1" };

  it("is named with its folder and whose it is", () => {
    const { id, encrypted, enabled, backups, error, stopped } = place();
    const state = { id, encrypted, enabled, backups, error, stopped };
    const drive: BackupPlace = {
      ...state,
      kind: "drive",
      folder: "Backups",
      folder_id: "f",
      email: null,
      client_id: "c",
    };
    expect([placeName(t, drive), placeDetail(drive)]).toEqual(["Google Drive", "Backups"]);
    expect(placeDetail({ ...drive, email: "me@example.com" })).toBe("Backups · me@example.com");
  });

  it("takes its client from Google's file, and tells one of another kind", () => {
    const { project_id: project, ...client } = file;
    expect(readClientFile(JSON.stringify({ installed: file }))).toEqual({ ...client, project });
    expect(readClientFile(JSON.stringify({ web: file }))).toBe("web");
    for (const text of ["", "null", "[]", "{}", '{"installed":{}}']) expect(readClientFile(text)).toBeNull();
  });

  it("is turned on in the client's own project", () => {
    expect(enableDriveUrl(file.client_id, "my-backups-1")).toMatch(/\?project=my-backups-1$/);
    expect(enableDriveUrl(file.client_id, null)).toMatch(/\?project=123$/);
    expect(enableDriveUrl("", null)).not.toContain("?");
  });
});

describe("saving the settings", () => {
  const save = async (places: BackupPlace[], switched: Record<string, boolean>, keepHere: boolean) => {
    const done: string[] = [];
    const settings = { schedule: "daily", time: "03:00", weekday: 0, time_zone: "UTC", keep: 7, keep_here: keepHere };
    await saveAround(places, switched, settings as BackupSettings, {
      switchPlace: async (id, on) => void done.push(`${id} ${on}`),
      saveSettings: async (saved) => {
        done.push(saved.keep_here ? "settings" : "settings, none here");
        return saved;
      },
    });
    return done;
  };

  it("turns places off before, and on after, so none deletes by a number kept that isn't its", async () => {
    const places = [place({ id: "on", enabled: false }), place({ id: "off" }), place({ id: "same" })];
    const switched = { on: true, off: false, same: true };
    expect(await save(places, switched, true)).toEqual(["off false", "settings", "on true"]);
  });

  it("stops keeping backups on the server only once a place that's turned on is", async () => {
    const places = [place({ id: "on", enabled: false })];
    expect(await save(places, { on: true }, false)).toEqual(["settings", "on true", "settings, none here"]);
    expect(await save([place()], {}, false)).toEqual(["settings, none here"]);
  });
});

describe("the form", () => {
  const full = { ...emptyPlace(), region: "eu-central-1", bucket: "b", access_key: "a", secret_key: "s" };

  it("needs a region on Amazon and an address elsewhere", () => {
    expect(placeReady(full, null, false)).toBe(true);
    expect(placeReady({ ...full, region: "" }, null, false)).toBe(false);
    expect(placeReady({ ...full, service: "other", region: "" }, null, false)).toBe(false);
    expect(placeReady({ ...full, service: "other", region: "", address: "http://nas:9000" }, null, false)).toBe(true);
  });

  it("needs a password long enough when it's encrypted, and no secret key for a place there is", () => {
    expect(placeReady(full, "short", false)).toBe(false);
    expect(placeReady(full, "long enough", false)).toBe(true);
    expect(placeReady({ ...full, secret_key: "" }, null, false)).toBe(false);
    expect(placeReady({ ...full, secret_key: "" }, null, true)).toBe(true);
  });
});
