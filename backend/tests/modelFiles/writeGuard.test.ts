import { describe, expect, it } from "vitest";
import { prisma } from "../../src/db";
import { runAsApp } from "../../src/modelFiles/context";
import { bulkImport, settleDetached, startDetached, withModel } from "../../src/modelFiles/lane";
import { guardedWrite } from "../../src/modelFiles/writeGuard";
import { useStorageKit } from "../harness";
import { createApp } from "../../src/app";

// The runtime guard (src/modelFiles/writeGuard.ts): the app's writes to a model's file tables outside a turn of its
// lane throw under tests. A test seeding rows itself has no app context and isn't checked.

const app = createApp();
const kit = useStorageKit(app);

describe("which writes the guard watches", () => {
  it.each([
    [{ model: "Plate", action: "update", args: {} }, "Plate.update"],
    [{ model: "PrintFile", action: "deleteMany", args: {} }, "PrintFile.deleteMany"],
    [{ model: "PreviewImage", action: "create", args: {} }, "PreviewImage.create"],
    [{ model: "DescriptionImage", action: "createMany", args: {} }, "DescriptionImage.createMany"],
    [{ model: "Print", action: "update", args: { data: { assetsPath: "x" } } }, "Print.update"],
    [{ model: "Print", action: "updateMany", args: { data: { preparedFileId: null } } }, "Print.updateMany"],
    [{ model: "Print", action: "create", args: { data: { plates: { create: [] } } } }, "Print.create"],
    [{ model: "Print", action: "upsert", args: { create: {}, update: { files: {} } } }, "Print.upsert"],
    [{ model: "Print", action: "update", args: { data: { preparedFile: { disconnect: true } } } }, "Print.update"],
    [{ model: "Print", action: "delete", args: {} }, "Print.delete"],
    [{ model: "Print", action: "update", args: { data: { name: "x" } } }, null],
    [{ model: "Plate", action: "findMany", args: {} }, null],
    [{ model: "Setting", action: "update", args: {} }, null],
  ] as const)("%o is %s", (params, expected) => {
    expect(guardedWrite(params as never)).toBe(expected);
  });
});

describe("the write guard", () => {
  async function plateOfNewModel() {
    const owner = await kit.user();
    const model = await kit.model(owner);
    return model.plates[0];
  }
  const touch = (plate: { id: string }) =>
    prisma.plate.update({ where: { id: plate.id }, data: { thumbGenerated: false } });

  it("refuses the app's plate write outside a turn", async () => {
    const plate = await plateOfNewModel();
    // Awaited inside: a Prisma query runs only once awaited.
    await expect(runAsApp(async () => await touch(plate))).rejects.toThrow(
      "Plate.update outside a turn of its model's lane",
    );
  });

  it("lets it through in a turn of the model, in Migrate's bulk import, and from a test's own seeding", async () => {
    const plate = await plateOfNewModel();
    await expect(
      runAsApp(async () => await withModel(plate.printId, "guarded", () => touch(plate))),
    ).resolves.toBeTruthy();
    await expect(
      runAsApp(async () => await bulkImport("guarded", (tx) => tx.plate.update({ where: { id: plate.id }, data: {} }))),
    ).resolves.toBeTruthy();
    await expect(touch(plate)).resolves.toBeTruthy();
  });

  it("checks detached work, which is the app's own", async () => {
    const plate = await plateOfNewModel();
    let failure: unknown;
    startDetached("guarded", async () => {
      await touch(plate).catch((error: unknown) => {
        failure = error;
      });
    });
    await settleDetached();
    expect(String(failure)).toContain("outside a turn of its model's lane");
  });
});
