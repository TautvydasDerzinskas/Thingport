import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import {
  abandon,
  abort,
  beginOp,
  commit,
  mismatchedFiles,
  OperationUnsettledError,
  place,
  reconcileAtBoot,
  removalOf,
  unsettledOperations,
  type Entry,
  type Op,
} from "../../src/modelFiles/journal";
import { withModel } from "../../src/modelFiles/lane";
import { BOOT_ID, stagingPath } from "../../src/modelFiles/staging";
import { syncEntry } from "../../src/modelFiles/storageFs";
import { dropPendingRows, managedPrintFilePath, saveFileFromTemp } from "../../src/services/printFileService";
import { testHealth } from "../../src/services/systemHealthService";
import { checkLibraryInvariants, faults, pauseAt, useStorageKit } from "../harness";
import { disputeTransactions } from "../helpers/transactions";

// The journal (src/modelFiles/journal.ts): files first, rows last, one row decides. A supporting file's save is its
// first user: what a failed commit, a lost answer or a crash leaves is settled, never guessed.

const app = createApp();
const kit = useStorageKit(app);

/** A file staged on the storage disk, as an upload is. */
async function staged(bytes: Buffer = kit.distinctBytes()): Promise<string> {
  const file = await stagingPath("test");
  fs.writeFileSync(file, bytes);
  return file;
}

async function newModel() {
  const owner = await kit.user();
  return { owner, model: await kit.model(owner) };
}

const operations = (printId: string) => prisma.modelOperation.findMany({ where: { printId } });

/** A file's inode, size and modified time, as a copy across disks is journalled. */
function stampOf(at: string) {
  const stat = fs.statSync(at, { bigint: true });
  return { path: at, ino: String(stat.ino), size: Number(stat.size), mtimeNs: String(stat.mtimeNs) };
}

/** An operation an earlier boot committed and didn't finish cleaning up after. */
async function committedWith(printId: string, entries: Entry[]) {
  await prisma.modelOperation.create({
    data: {
      id: `op-${kit.nonce()}`,
      printId,
      kind: "remove",
      status: "COMMITTED",
      bootId: "crashed",
      entries: entries as never,
    },
  });
}

describe("a supporting file's save", () => {
  it("places the staged upload by a rename, keeping its inode, and leaves no operation behind", async () => {
    const { owner, model } = await newModel();
    const upload = await staged();
    const { ino } = fs.statSync(upload);
    await saveFileFromTemp(owner.id, model.print.id, upload, "guide.pdf", "application/pdf");
    const row = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id, filename: "guide.pdf" } });
    expect(fs.statSync(managedPrintFilePath(row)).ino).toBe(ino);
    expect(fs.existsSync(upload)).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("saves a staged file kept read-only, as a copy of a read-only source is", async () => {
    const { owner, model } = await newModel();
    const upload = await staged();
    fs.chmodSync(upload, 0o444);
    await saveFileFromTemp(owner.id, model.print.id, upload, "kept.pdf", "application/pdf");
    const row = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id, filename: "kept.pdf" } });
    expect(fs.existsSync(managedPrintFilePath(row))).toBe(true);
    expect(await operations(model.print.id)).toEqual([]);
  });

  it("flushes a read-only staged file on Windows through a handle that may write, made writable first", async () => {
    const upload = await staged();
    fs.chmodSync(upload, 0o444);
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    // Refused as Windows refuses a read-only file, whoever runs the tests (root may open it anyway).
    const open = vi
      .spyOn(fsPromises, "open")
      .mockRejectedValueOnce(Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }));
    let flags: unknown[];
    try {
      await syncEntry(upload);
      flags = open.mock.calls.map(([, flag]) => flag);
    } finally {
      open.mockRestore();
      Object.defineProperty(process, "platform", platform);
    }
    expect(flags).toEqual([fs.constants.O_RDWR, fs.constants.O_RDWR]);
    expect(fs.statSync(upload).mode & 0o200).toBe(0o200);
  });

  it("takes the file back when its commit rolls back, with no row", async () => {
    const { owner, model } = await newModel();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(saveFileFromTemp(owner.id, model.print.id, await staged(), "lost.pdf", null)).rejects.toThrow(
        "rolled back",
      );
      expect(failed.unconsumed()).toEqual([]);
    } finally {
      failed.mockRestore();
    }
    expect(await prisma.printFile.count({ where: { printId: model.print.id, filename: "lost.pdf" } })).toBe(0);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps the file when its commit went through but the answer was lost", async () => {
    const { owner, model } = await newModel();
    const lost = disputeTransactions({ caller: "commit", outcome: "commit unanswered" });
    try {
      await saveFileFromTemp(owner.id, model.print.id, await staged(), "kept.pdf", null);
      expect(lost.unconsumed()).toEqual([]);
    } finally {
      lost.mockRestore();
    }
    const row = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id, filename: "kept.pdf" } });
    expect(fs.existsSync(managedPrintFilePath(row))).toBe(true);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("places nothing when the look at the place fails", async () => {
    const { owner, model } = await newModel();
    // The first look is at the staged file, the second at its place.
    faults.at("fileState:journal.place", 2, "EIO");
    await expect(saveFileFromTemp(owner.id, model.print.id, await staged(), "eio.pdf", null)).rejects.toThrow(/EIO/);
    expect(await prisma.printFile.count({ where: { printId: model.print.id, filename: "eio.pdf" } })).toBe(0);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("places across disks by a copy beside its place, and leaves no partial file", async () => {
    const { owner, model } = await newModel();
    faults.at("rename:journal.place", 1, "EXDEV");
    await saveFileFromTemp(owner.id, model.print.id, await staged(), "across.pdf", null);
    const row = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id, filename: "across.pdf" } });
    const folder = path.dirname(managedPrintFilePath(row));
    expect(fs.readdirSync(folder).filter((name) => name.endsWith(".part"))).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes back a copy across disks that fails before its rename", async () => {
    const { owner, model } = await newModel();
    const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
    faults.at("rename:journal.place", 1, "EXDEV");
    // The look at the staged file, at the place, then at the copy beside it.
    faults.at("fileState:journal.place", 3, "EIO");
    await expect(saveFileFromTemp(owner.id, model.print.id, await staged(), "half.pdf", null)).rejects.toThrow(/EIO/);
    expect(fs.readdirSync(folder).filter((name) => name.endsWith(".part"))).toEqual([]);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("leaves no folder a failed save made", async () => {
    const { owner, model } = await newModel();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(
        saveFileFromTemp(owner.id, model.print.id, await staged(), "deep.pdf", null, { folder: "Made/For it" }),
      ).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
    expect(fs.readdirSync(folder)).not.toContain("Made");
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers 503 for a file it couldn't take back, which the next start takes", async () => {
    const { owner, model } = await newModel();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    faults.at("remove:journal.undo", 1, "EIO");
    try {
      // Unsettled until the file is taken back: the model's next turn, or the next start, tries again (Lane 8).
      await expect(saveFileFromTemp(owner.id, model.print.id, await staged(), "stuck.pdf", null)).rejects.toMatchObject(
        { status: 503, code: "still_settling" },
      );
    } finally {
      failed.mockRestore();
    }
    const [aborted] = await operations(model.print.id);
    expect(aborted.status).toBe("ABORTED");
    expect(await reconcileAtBoot({ bootIds: [BOOT_ID] })).toMatchObject({ unknown: 0 });
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps the prepared print a given role takes the place of, as a supporting file with its file", async () => {
    const { owner, model } = await newModel();
    await saveFileFromTemp(owner.id, model.print.id, await staged(), "first.gcode", null, { role: "PREPARED" });
    const first = await prisma.printFile.findFirstOrThrow({ where: { printId: model.print.id, role: "PREPARED" } });
    await saveFileFromTemp(owner.id, model.print.id, await staged(), "second.gcode", null, { role: "PREPARED" });
    // Nothing is removed: the print before is one of the model's files still.
    const kept = await prisma.printFile.findUniqueOrThrow({ where: { id: first.id } });
    expect(kept.role).toBe("SUPPORTING");
    expect(fs.existsSync(managedPrintFilePath(kept))).toBe(true);
    const second = await prisma.printFile.findFirstOrThrow({
      where: { printId: model.print.id, filename: "second.gcode" },
    });
    expect(second.role).toBe("PREPARED");
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    expect(print.preparedFileId).toBe(second.id);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});

describe("settling at start-up", () => {
  /** An operation of a boot that crashed: placed at `at`, never committed. */
  async function crashedAfterPlacing(printId: string, at: string): Promise<Op> {
    return withModel(printId, "crashing", async (lane) => {
      const begun = await beginOp(lane, "add-files", { printId });
      if (!("op" in begun)) throw new Error("no operation");
      await place(begun.op, await staged(), [at]);
      await prisma.modelOperation.update({ where: { id: begun.op.id }, data: { bootId: "crashed" } });
      return begun.op;
    });
  }

  it("takes back what a crashed operation placed and never committed", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "half.pdf");
    await crashedAfterPlacing(model.print.id, at);
    expect(fs.existsSync(at)).toBe(true);
    expect(await reconcileAtBoot({ bootIds: ["crashed"] })).toMatchObject({ aborted: 1, unknown: 0 });
    expect(fs.existsSync(at)).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
  });

  it("leaves a file it was to remove that's no longer the one it journalled, and counts it", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "changed.txt");
    fs.writeFileSync(at, "as journalled");
    const removal = await removalOf(at);
    fs.writeFileSync(at, "changed since, by something else");
    await prisma.modelOperation.create({
      data: {
        id: `op-${kit.nonce()}`,
        printId: model.print.id,
        kind: "remove",
        status: "COMMITTED",
        bootId: "crashed",
        entries: [removal] as never,
      },
    });
    const before = mismatchedFiles();
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(fs.readFileSync(at, "utf8")).toBe("changed since, by something else");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(at);
  });

  it("leaves a file to remove that another took the place of, though its size and modified time match", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "replaced.txt");
    fs.writeFileSync(at, "as journalled");
    const removal = (await removalOf(at)) as Extract<Entry, { t: "remove" }>;
    // Made beside it while it still holds its inode, so the replacement's can't be the same.
    const beside = `${at}.new`;
    fs.writeFileSync(beside, "another file!");
    const now = fs.statSync(beside, { bigint: true });
    expect(String(now.ino)).not.toBe(removal.identity!.ino);
    fs.renameSync(beside, at);
    // Only its inode tells it apart.
    const entry = {
      ...removal,
      identity: { ...removal.identity!, size: Number(now.size), mtimeNs: String(now.mtimeNs) },
    };
    await committedWith(model.print.id, [entry]);
    const before = mismatchedFiles();
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(fs.readFileSync(at, "utf8")).toBe("another file!");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(at);
  });

  it("keeps the original of a move across disks whose copy is gone, and counts it", async () => {
    const { model } = await newModel();
    const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
    const from = path.join(folder, "original.txt");
    const to = path.join(folder, "copy.txt");
    fs.writeFileSync(from, "the bytes");
    fs.writeFileSync(to, "the bytes");
    const copy = stampOf(to);
    const removal = (await removalOf(from)) as Extract<Entry, { t: "remove" }>;
    fs.rmSync(to);
    await committedWith(model.print.id, [{ ...removal, copy }]);
    const before = mismatchedFiles();
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(fs.readFileSync(from, "utf8")).toBe("the bytes");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(from);
  });

  it("keeps the original of a move across disks whose copy changed in place since, and counts it", async () => {
    const { model } = await newModel();
    const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
    const from = path.join(folder, "original.txt");
    const to = path.join(folder, "copy.txt");
    fs.writeFileSync(from, "the bytes");
    fs.writeFileSync(to, "the bytes");
    const copy = stampOf(to);
    const removal = (await removalOf(from)) as Extract<Entry, { t: "remove" }>;
    // Cut short where it is: the same inode, other bytes.
    fs.truncateSync(to, 3);
    await committedWith(model.print.id, [{ ...removal, copy }]);
    const before = mismatchedFiles();
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(fs.readFileSync(from, "utf8")).toBe("the bytes");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(from);
    fs.rmSync(to);
  });

  it("looks at a copied original last, after its copy, so one put in its place meanwhile is left", async () => {
    const { model } = await newModel();
    const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
    const from = path.join(folder, "original.txt");
    const to = path.join(folder, "copy.txt");
    fs.writeFileSync(from, "the bytes");
    fs.writeFileSync(to, "the bytes");
    const copy = stampOf(to);
    const removal = (await removalOf(from)) as Extract<Entry, { t: "remove" }>;
    await committedWith(model.print.id, [{ ...removal, copy }]);
    const atCopy = pauseAt("fileState:journal.remove", 1, { path: to });
    const before = mismatchedFiles();
    // Tracked, and waited for however the change below goes, so it never runs on into another test.
    const reconciling = kit.start(() => reconcileAtBoot({ bootIds: ["crashed"] }));
    await atCopy.reachedBy(reconciling);
    try {
      fs.writeFileSync(`${from}.new`, "another file");
      fs.renameSync(`${from}.new`, from);
    } finally {
      atCopy.release();
      await reconciling;
    }
    expect(fs.readFileSync(from, "utf8")).toBe("another file");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(from);
    fs.rmSync(to);
  });

  it.skipIf(process.platform === "win32")(
    "keeps a copied original when a link has taken its copy's place",
    async () => {
      const { model } = await newModel();
      const folder = path.join(STORAGE, path.dirname(model.plates[0].storagePath));
      const from = path.join(folder, "original.txt");
      const to = path.join(folder, "copy.txt");
      fs.writeFileSync(from, "the bytes");
      fs.writeFileSync(to, "the bytes");
      const copy = stampOf(to);
      const removal = (await removalOf(from)) as Extract<Entry, { t: "remove" }>;
      await committedWith(model.print.id, [{ ...removal, copy }]);
      // The copy put aside, a link to it at its place: the copy isn't where it landed.
      fs.renameSync(to, `${to}.real`);
      fs.symlinkSync(`${to}.real`, to);
      const before = mismatchedFiles();
      await reconcileAtBoot({ bootIds: ["crashed"] });
      expect(fs.readFileSync(from, "utf8")).toBe("the bytes");
      expect(mismatchedFiles()).toBe(before + 1);
      fs.rmSync(from);
      fs.rmSync(to);
      fs.rmSync(`${to}.real`);
    },
  );

  it("counts an earlier boot's operation whose clean-up hasn't finished as unsettled", async () => {
    const { model } = await newModel();
    const before = await unsettledOperations();
    const id = `op-${kit.nonce()}`;
    await prisma.modelOperation.create({
      data: {
        id,
        printId: model.print.id,
        kind: "add-files",
        status: "ABORTED",
        bootId: "crashed",
        entries: [{ t: "temp", path: path.join(STORAGE, `.gone-${kit.nonce()}.part`) }] as never,
      },
    });
    expect(await unsettledOperations()).toBe(before + 1);
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(await unsettledOperations()).toBe(before);
  });

  it("counts an earlier boot's operation whose undo fails again once, though its next turn retries it too", async () => {
    const { model } = await newModel();
    const before = await unsettledOperations();
    const temp = path.join(STORAGE, `.stuck-${kit.nonce()}.part`);
    fs.writeFileSync(temp, "left by a crash");
    await prisma.modelOperation.create({
      data: {
        id: `op-${kit.nonce()}`,
        printId: model.print.id,
        kind: "add-files",
        status: "ABORTED",
        bootId: "crashed",
        entries: [{ t: "temp", path: temp }] as never,
      },
    });
    faults.at("remove:journal.undo", 1, "EIO");
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(await unsettledOperations()).toBe(before + 1);
    // Lane 8: the model's next turn takes it back.
    await withModel(model.print.id, "next", async () => undefined);
    expect(await unsettledOperations()).toBe(before);
    expect(fs.existsSync(temp)).toBe(false);
  });

  it("reports an unsettled operation also where the disk can't say its space", async () => {
    const { model } = await newModel();
    await prisma.modelOperation.create({
      data: {
        id: `op-${kit.nonce()}`,
        printId: model.print.id,
        kind: "add-files",
        status: "ABORTED",
        bootId: "crashed",
        entries: [{ t: "temp", path: path.join(STORAGE, `.gone-${kit.nonce()}.part`) }] as never,
      },
    });
    const statfs = vi.spyOn(fsPromises, "statfs").mockRejectedValue(new Error("not supported here"));
    try {
      const { components } = await testHealth("storage");
      expect(components.find((c) => c.component === "storage")?.result).toMatchObject({
        status: "warning",
        code: "unsettled_operations",
        facts: { path: STORAGE },
      });
    } finally {
      statfs.mockRestore();
      await reconcileAtBoot({ bootIds: ["crashed"] });
    }
  });

  it("drops the rows a save left at the placeholder path before files came first", async () => {
    const { model } = await newModel();
    await prisma.printFile.create({
      data: {
        printId: model.print.id,
        filename: "old.pdf",
        mime: "application/pdf",
        role: "SUPPORTING",
        storagePath: "pending",
      },
    });
    expect(await reconcileAtBoot({ bootIds: [], dropPending: dropPendingRows })).toMatchObject({ pendingRows: 1 });
    expect(await prisma.printFile.count({ where: { printId: model.print.id, storagePath: "pending" } })).toBe(0);
  });
});

describe("a keyed operation", () => {
  it("answers a repeat of its key with what the first did, also after a lost answer", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "keyed.bin");
    const clientKey = `op:${kit.nonce()}`;
    const lost = disputeTransactions({ caller: "commit", outcome: "commit unanswered" });
    try {
      await withModel(model.print.id, "keyed", async (lane) => {
        const begun = await beginOp(lane, "add-files", { printId: model.print.id, clientKey });
        if (!("op" in begun)) throw new Error("no operation");
        await place(begun.op, await staged(), [at]);
        await commit(begun.op, async () => "done", {
          result: () => ({ at }),
          reread: async (result) => (result as { at: string }).at,
        });
      });
      expect(lost.unconsumed()).toEqual([]);
    } finally {
      lost.mockRestore();
    }
    const again = await withModel(model.print.id, "keyed", (lane) =>
      beginOp(lane, "add-files", { printId: model.print.id, clientKey }),
    );
    expect(again).toEqual({ replay: { at } });
    fs.rmSync(at);
    await prisma.modelOperation.deleteMany({ where: { clientKey } });
  });

  it("keeps one whose clean-up failed past its 7 days, and lets it go once that's done", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "late.txt");
    fs.writeFileSync(at, "to remove");
    const id = `op-${kit.nonce()}`;
    await prisma.modelOperation.create({
      data: {
        id,
        printId: model.print.id,
        kind: "remove",
        status: "COMMITTED",
        bootId: "crashed",
        clientKey: `op:${kit.nonce()}`,
        entries: [await removalOf(at)] as never,
        settledAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      },
    });
    faults.at("remove:journal.remove", 1, "EIO");
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(await prisma.modelOperation.count({ where: { id } })).toBe(1);
    await reconcileAtBoot({ bootIds: ["crashed"] });
    expect(fs.existsSync(at)).toBe(false);
    expect(await prisma.modelOperation.count({ where: { id } })).toBe(0);
  });
});

describe("taking a placement back", () => {
  it("leaves a placed file that changed before its undo, and counts it", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "changed.bin");
    const before = mismatchedFiles();
    await withModel(model.print.id, "changing", async (lane) => {
      const begun = await beginOp(lane, "add-files", { printId: model.print.id });
      if (!("op" in begun)) throw new Error("no operation");
      await place(begun.op, await staged(), [at]);
      fs.writeFileSync(at, "written over since it was placed");
      await abort(begun.op);
    });
    expect(fs.readFileSync(at, "utf8")).toBe("written over since it was placed");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(at);
  });

  it("leaves a file at an unrecorded placement journalled before inodes were, and counts it", async () => {
    const { model } = await newModel();
    const at = path.join(STORAGE, path.dirname(model.plates[0].storagePath), `older-${kit.nonce()}.bin`);
    fs.writeFileSync(at, "looks like what was staged");
    const stat = fs.statSync(at, { bigint: true });
    await prisma.modelOperation.create({
      data: {
        id: `op-${kit.nonce()}`,
        printId: model.print.id,
        kind: "add-files",
        status: "RUNNING",
        bootId: "crashed",
        entries: [
          { t: "place", candidates: [at], staged: { size: Number(stat.size), mtimeNs: String(stat.mtimeNs) } },
        ] as never,
      },
    });
    const before = mismatchedFiles();
    expect(await reconcileAtBoot({ bootIds: ["crashed"] })).toMatchObject({ aborted: 1, unknown: 0 });
    expect(fs.readFileSync(at, "utf8")).toBe("looks like what was staged");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(at);
  });
});

describe("an operation abandoned after a failure", () => {
  /** Places a file for the model in an operation of its own, then abandons it over `failure`, in one turn. */
  async function abandoned(printId: string, dest: string, failure: Error): Promise<unknown> {
    return withModel(printId, "test", async (lane) => {
      const begun = await beginOp(lane, "test", { printId });
      if ("replay" in begun) throw new Error("unexpected replay");
      await place(begun.op, await staged(), [dest]);
      return abandon(begun.op, failure);
    });
  }

  it("answers the failure itself once what it placed is taken back", async () => {
    const { model } = await newModel();
    const dest = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "taken-back.bin");
    const failure = new Error("the step after it failed");
    expect(await abandoned(model.print.id, dest, failure)).toBe(failure);
    expect(fs.existsSync(dest)).toBe(false);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers still settling while what it placed couldn't be taken back, and the next turn takes it", async () => {
    const { model } = await newModel();
    const dest = path.join(STORAGE, path.dirname(model.plates[0].storagePath), "left-behind.bin");
    faults.at("remove:journal.undo", 1, "EIO");
    const answer = await abandoned(model.print.id, dest, new Error("the step after it failed"));
    expect(answer).toBeInstanceOf(OperationUnsettledError);
    // Transient, so a queued import that ends so is tried again, as the failure under it would have been.
    expect(answer).toMatchObject({ status: 503, code: "still_settling", transient: true });
    expect(fs.existsSync(dest)).toBe(true);
    await withModel(model.print.id, "look", async () => undefined);
    expect(fs.existsSync(dest)).toBe(false);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("is how every operation that stops on a failure ends, so none answers its own error over one left unsettled", () => {
    // `await abort(op)` then `throw` would answer the failure even when abort couldn't take everything back.
    const src = path.join(__dirname, "../../src");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(at);
        else if (
          entry.name.endsWith(".ts") &&
          /await abort\([^)]*\);\s*\n\s*throw\b/.test(fs.readFileSync(at, "utf8"))
        ) {
          offenders.push(path.relative(src, at));
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});
