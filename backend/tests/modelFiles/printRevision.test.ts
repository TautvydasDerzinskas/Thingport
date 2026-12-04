import fs from "node:fs";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { prisma } from "../../src/db";
import { withModel } from "../../src/modelFiles/lane";
import { stagingPath } from "../../src/modelFiles/staging";
import { setPrintTags, updatePrintMeta } from "../../src/services/printEditService";
import { saveFileFromTemp } from "../../src/services/printFileService";
import { createPrint } from "../../src/services/printCreation";
import { addSiteLink } from "../../src/services/siteLinkService";
import { pauseAt, track, useStorageKit } from "../harness";

// Print.revision: it rises with every change to a model, and GET /print/:id reads the model in one snapshot, so the
// page can tell an older answer from a newer one.

const app = createApp();
const kit = useStorageKit(app);

async function staged(): Promise<string> {
  const file = await stagingPath("test");
  fs.writeFileSync(file, kit.distinctBytes());
  return file;
}

const rowOf = (printId: string) =>
  prisma.print.findUniqueOrThrow({ where: { id: printId }, select: { revision: true, updatedAt: true } });

describe("a model's revision", () => {
  it("rises once with each commit of a turn, and leaves updatedAt, which partners read, alone", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const before = await rowOf(model.print.id);

    // A journalled save commits once.
    await saveFileFromTemp(owner.id, model.print.id, await staged(), "guide.pdf", "application/pdf");
    expect(await rowOf(model.print.id)).toEqual({ revision: before.revision + 1, updatedAt: before.updatedAt });

    // So does a turn's own transaction.
    await withModel(model.print.id, "test", (lane) => lane.tx(async () => undefined));
    expect(await rowOf(model.print.id)).toEqual({ revision: before.revision + 2, updatedAt: before.updatedAt });
  });

  it("comes back from a new model's create as its commit left it", async () => {
    const owner = await kit.user();
    const source = await staged();
    fs.writeFileSync(source, "solid r\nendsolid r\n");
    const { print } = await createPrint(owner.id, { title: `Fresh ${Date.now()}` }, "Fresh", [
      { filename: "fresh.stl", tempFilePath: source },
    ]);
    const { revision } = await rowOf(print.id);
    expect(revision).toBeGreaterThan(0);
    expect(print.revision).toBe(revision);
  });

  it("rises with every other write of the model's row: an edit, its tags, a favourite", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const seen = [(await rowOf(model.print.id)).revision];
    const rose = async () => {
      seen.push((await rowOf(model.print.id)).revision);
      expect(seen.at(-1)).toBeGreaterThan(seen.at(-2)!);
    };

    await updatePrintMeta(owner.id, model.print.id, { notes: "Printed in PETG" });
    await rose();
    await setPrintTags(owner.id, model.print.id, ["petg"]);
    await rose();
    await request(app).post(`/api/print/${model.print.id}/favorite`).set(owner.auth).expect(200);
    await rose();
    await request(app).delete(`/api/print/${model.print.id}/favorite`).set(owner.auth).expect(200);
    await rose();
  });

  it("is read with the model in one snapshot, while a commit lands between its reads", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner);
    const { revision } = await rowOf(model.print.id);
    const reading = pauseAt("read:print", 1, { path: model.print.id });
    const answer = track(Promise.resolve(request(app).get(`/api/print/${model.print.id}`).set(owner.auth)));
    try {
      await reading.reachedBy(answer);
      // Saved after the row was read and before its files and links are.
      await saveFileFromTemp(owner.id, model.print.id, await staged(), "guide.pdf", "application/pdf");
      await addSiteLink(owner.id, model.print.id, "https://www.printables.com/model/123456-snapshot");
    } finally {
      reading.release();
    }

    // Read as it was when its row was: no file, and a revision below the save's.
    const before = (await answer).body;
    expect(before.revision).toBeGreaterThanOrEqual(revision);
    expect(before.supporting_files).toEqual([]);
    expect(before.site_links).toEqual([]);
    const after = (await request(app).get(`/api/print/${model.print.id}`).set(owner.auth).expect(200)).body;
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.supporting_files.map((file: { filename: string }) => file.filename)).toEqual(["guide.pdf"]);
    expect(after.site_links).toHaveLength(1);
  });
});
