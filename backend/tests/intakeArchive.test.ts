import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { ownArchiveFiles } from "../src/intake/archive";
import { createUploadedModel } from "../src/services/uploadService";
import { extractZipEntriesToPrints, listZipEntries } from "../src/services/zipService";
import { useStorageKit } from "./harness";
import { contentOf, zipOf } from "./intake/files";
import { zip } from "./providers/support";

// An archive that holds nothing but another is opened down to it (D4-H), whatever the zip left after its name; and a
// model an import makes is described once, by the import, after its pictures are in.

const described = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("../src/services/aiDescriptionService", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/aiDescriptionService")>();
  return { ...original, enqueueAiDescription: (_userId: string, printId: string) => described.ids.push(printId) };
});

const app = createApp();
const kit = useStorageKit(app);

afterEach(() => {
  described.ids = [];
});

async function written(name: string, bytes: Buffer): Promise<string> {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "thingport-test-")), name);
  await fs.writeFile(file, bytes);
  return file;
}

describe("an archive holding nothing but another", () => {
  it("opens one whose name ends in a space, from a link", async () => {
    const seed = kit.nonce();
    const outer = await written("outer.zip", await zipOf({ "inner.zip ": { "frog.stl": null } }, seed));
    const files = await ownArchiveFiles(outer);
    expect(files.map((file) => file.originalname)).toEqual(["frog.stl"]);
    await Promise.all(files.map((file) => fs.rm(file.path, { force: true })));
  });

  it("opens one whose name ends in a space, picked from a zip", async () => {
    const owner = await kit.user();
    const outer = await written("outer.zip", await zipOf({ "inner.zip ": { "frog.stl": null } }, kit.nonce()));
    const { prints, failed } = await extractZipEntriesToPrints(owner.id, outer, ["inner.zip "], { mode: "one" });
    expect([prints.map((print) => print.plates.map((plate) => plate.filename)), failed]).toEqual([[["frog.stl"]], []]);
  });
});

describe("a link's zip, listed to pick from", () => {
  it("is refused past the import's unpack limit, or when it can't be read, as the import would refuse it", async () => {
    // Its directory says its one file unpacks to 3.75 GB.
    const bomb = Buffer.from(await zip(`bomb:${kit.nonce()}`, { "part.stl": Buffer.alloc(4096) }));
    bomb.writeUInt32LE(0xf0000000, bomb.indexOf(Buffer.from("PK\x01\x02", "latin1")) + 24);
    await expect(listZipEntries(await written("bomb.zip", bomb))).rejects.toMatchObject({
      status: 413,
      code: "archive_too_large",
    });
    // A zip by its first bytes, with no directory at its end.
    const damaged = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(64, 7)]);
    await expect(listZipEntries(await written("damaged.zip", damaged))).rejects.toMatchObject({
      status: 400,
      code: "archive_unreadable",
    });
  });
});

describe("an upload's description", () => {
  it("is asked for when the model is made, unless the caller describes it once it's complete", async () => {
    const owner = await kit.user();
    const upload = async (describes?: boolean) => {
      const file = await written("vase.stl", await contentOf("vase.stl", kit.nonce()));
      return createUploadedModel(
        owner.id,
        { title: null, notes: null, tags: [], categoryId: null, categorySource: null },
        [{ path: file, originalname: "vase.stl", mimetype: "model/stl" }],
        { record: false, describe: describes },
      );
    };
    const asked = await upload();
    const left = await upload(false);
    expect(described.ids).toContain(asked.id);
    expect(described.ids).not.toContain(left.id);
  });
});
