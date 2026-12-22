import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import type { BackupPlace } from "../../api/backups";
import { emptyPlace, placeDetail, placeName, placeReady, saveAround } from "./places";

const t = ((key: string) => key.replace("adminSettings.backups.", "")) as unknown as TFunction;
const { secret_key: _secret, ...fields } = emptyPlace();
const place = (extra: Partial<BackupPlace> = {}): BackupPlace => ({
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

describe("saving the settings", () => {
  it("turns places off before, and on after, so none deletes by a number kept that isn't its", async () => {
    const places = [place({ id: "on", enabled: false }), place({ id: "off" }), place({ id: "same" })];
    const done: string[] = [];
    const switchPlace = async (id: string, on: boolean) => void done.push(`${id} ${on}`);
    const save = async () => void done.push("settings");
    await saveAround(places, { on: true, off: false, same: true }, switchPlace, save);
    expect(done).toEqual(["off false", "settings", "on true"]);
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
