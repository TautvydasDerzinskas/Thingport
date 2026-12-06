import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { prisma } from "../../src/db";
import {
  abort,
  beginOp,
  mismatchedFiles,
  move,
  reconcileAtBoot,
  unsettledOperations,
} from "../../src/modelFiles/journal";
import os from "node:os";
import { withModel } from "../../src/modelFiles/lane";
import { copyOpened, openStored } from "../../src/modelFiles/storageFs";
import { stagingPath } from "../../src/modelFiles/staging";
import { addPlatesToPrint, removePlate, renamePlate } from "../../src/services/printCreation";
import { plateAssetHome } from "../../src/services/modelAssets";
import { plateThumbExists, relocatePrint, reorganizeManagedPrints } from "../../src/services/printService";
import sharp from "sharp";
import { checkLibraryInvariants, faults, pauseAt, useStorageKit, type KitModel } from "../harness";
import { rewriteKeepingTime } from "../helpers/rewriteInPlace";
import { disputeTransactions } from "../helpers/transactions";

// Plates, moves and removals on the journal (src/modelFiles/journal.ts): a model's files move or go in one operation
// whose status decides what a failed commit, a lost answer or a crash left, and a plate's row appears only once its
// file is in place.

const app = createApp();
const kit = useStorageKit(app);

// Every file of a model into a folder named after it: what saving a new structure moves.
const BY_ID = "{category-or-folder}/{model}/{id}/{filename}";

const at = (relative: string) => path.join(STORAGE, relative);
const operations = (printId: string) => prisma.modelOperation.findMany({ where: { printId } });
const rows = (printId: string) =>
  prisma.print.findUniqueOrThrow({
    where: { id: printId },
    include: { plates: { orderBy: { position: "asc" } }, files: { orderBy: { storagePath: "asc" } } },
  });

async function twoPlatesAndNotes(): Promise<KitModel> {
  const owner = await kit.user();
  return kit.model(owner, { plates: ["Left.stl", "Right.stl"], supporting: ["notes.txt"] });
}

/** Lays the model out by BY_ID, as saving that structure does. */
async function relocate(model: KitModel): Promise<number> {
  return relocatePrint(model.print, BY_ID);
}

const inodes = (files: string[]) => files.map((file) => fs.statSync(file).ino);

describe("a move of a model's files", () => {
  it("renames every file and records every place in one commit, leaving no operation", async () => {
    const model = await twoPlatesAndNotes();
    const before = [...model.plates.map((p) => at(p.storagePath)), ...model.files.map((f) => at(f.storagePath))];
    const ino = inodes(before);

    expect(await relocate(model)).toBe(3);

    const after = await rows(model.print.id);
    const now = [...after.plates.map((p) => at(p.storagePath)), ...after.files.map((f) => at(f.storagePath))];
    expect(now.every((file) => path.basename(path.dirname(file)) === model.print.id)).toBe(true);
    expect(inodes(now)).toEqual(ino);
    expect(before.some((file) => fs.existsSync(file))).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "puts every file back when a file it moved is written to in place before the commit, its time put back",
    async () => {
      const model = await twoPlatesAndNotes();
      const before = [...model.plates.map((p) => at(p.storagePath)), ...model.files.map((f) => at(f.storagePath))];
      // The second plate's move, once the first has landed: the first written to in place just then.
      const second = at(model.plates[1].storagePath);
      const looking = pauseAt("fileState:journal.move", 1, { path: second });
      const rename = fsp.rename;
      const renamed: string[] = [];
      const watching = vi.spyOn(fsp, "rename").mockImplementation((async (...args: unknown[]) => {
        await Reflect.apply(rename, fsp, args);
        renamed.push(String(args[1]));
      }) as never);
      const moving = kit.start(() => relocate(model));
      try {
        await looking.reachedBy(moving);
        const first = renamed.find((to) => path.basename(to) === path.basename(before[0]));
        expect(first).toBeDefined();
        await rewriteKeepingTime(first as string);
      } finally {
        looking.release();
      }
      try {
        await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
      } finally {
        watching.mockRestore();
      }
      const after = await rows(model.print.id);
      expect(after.plates.map((p) => p.storagePath)).toEqual(model.plates.map((p) => p.storagePath));
      expect(before.every((file) => fs.existsSync(file))).toBe(true);
    },
  );

  it("puts every file back when a moved file can't be looked at before the commit", async () => {
    const model = await twoPlatesAndNotes();
    const before = [...model.plates.map((p) => at(p.storagePath)), ...model.files.map((f) => at(f.storagePath))];
    // The look at each landed file before the commit: the disk fails the first.
    faults.at("fileState:rename.look", 1, "EIO");
    await expect(relocate(model)).rejects.toMatchObject({ code: "EIO" });
    const after = await rows(model.print.id);
    expect(after.plates.map((p) => p.storagePath)).toEqual(model.plates.map((p) => p.storagePath));
    expect(before.every((file) => fs.existsSync(file))).toBe(true);
    expect(await operations(model.print.id)).toEqual([]);
  });

  it("puts every file back when the commit rolls back, with no row changed", async () => {
    const model = await twoPlatesAndNotes();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(relocate(model)).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    const after = await rows(model.print.id);
    expect(after.plates.map((p) => p.storagePath)).toEqual(model.plates.map((p) => p.storagePath));
    expect(after.plates.every((p) => fs.existsSync(at(p.storagePath)))).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(at(model.plates[0].storagePath)), model.print.id))).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps the files where the rows say when the commit went through but its answer was lost", async () => {
    const model = await twoPlatesAndNotes();
    const lost = disputeTransactions({ caller: "commit", outcome: "commit unanswered" });
    try {
      await relocate(model);
    } finally {
      lost.mockRestore();
    }
    const after = await rows(model.print.id);
    expect(after.plates.every((p) => path.basename(path.dirname(p.storagePath)) === model.print.id)).toBe(true);
    expect(after.plates.every((p) => fs.existsSync(at(p.storagePath)))).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("answers 503 when the outcome can't be read, and the model's next operation settles it first", async () => {
    const model = await twoPlatesAndNotes();
    const before = await unsettledOperations();
    const unread = disputeTransactions(
      { caller: "commit", outcome: "commit unanswered" },
      { caller: "settle", outcome: "fails" },
    );
    try {
      await expect(relocate(model)).rejects.toMatchObject({ status: 503, code: "still_settling" });
    } finally {
      unread.mockRestore();
    }
    expect(await unsettledOperations()).toBe(before + 1);
    // Lane 8: the next operation of the model settles it before it starts.
    await withModel(model.print.id, "next", async (lane) => {
      const begun = await beginOp(lane, "test", { printId: model.print.id });
      if ("op" in begun) await abort(begun.op);
    });
    expect(await unsettledOperations()).toBe(before);
    const after = await rows(model.print.id);
    expect(after.plates.every((p) => fs.existsSync(at(p.storagePath)))).toBe(true);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes back a crashed move at the next start", async () => {
    const model = await twoPlatesAndNotes();
    const from = at(model.plates[0].storagePath);
    const to = path.join(path.dirname(from), model.print.id, "Left.stl");
    await withModel(model.print.id, "crashing", async (lane) => {
      const begun = await beginOp(lane, "relocate", { printId: model.print.id });
      if (!("op" in begun)) throw new Error("no operation");
      // A rename: the file found is the one at its new place.
      const moved = await move(begun.op, from, to);
      expect(moved).not.toBe("missing");
      if (moved === "missing") return;
      // The same file: its change time, which the rename moved, is the only thing to differ.
      expect([moved.now.ino, moved.now.size, moved.now.mtimeNs]).toEqual([
        moved.was.ino,
        moved.was.size,
        moved.was.mtimeNs,
      ]);
      await prisma.modelOperation.update({ where: { id: begun.op.id }, data: { bootId: "crashed" } });
    });
    expect([fs.existsSync(from), fs.existsSync(to)]).toEqual([false, true]);

    expect(await reconcileAtBoot({ bootIds: ["crashed"] })).toMatchObject({ aborted: 1, unknown: 0 });
    expect([fs.existsSync(from), fs.existsSync(to)]).toEqual([true, false]);
    expect(fs.existsSync(path.dirname(to))).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps the row of a file that isn't there, rather than record a place the file never went to", async () => {
    const model = await twoPlatesAndNotes();
    const bytes = fs.readFileSync(at(model.plates[0].storagePath));
    fs.rmSync(at(model.plates[0].storagePath));

    expect(await relocate(model)).toBe(2);

    const after = await rows(model.print.id);
    const gone = after.plates.find((p) => p.id === model.plates[0].id)!;
    expect(gone.storagePath).toBe(model.plates[0].storagePath);
    const moved = after.plates.find((p) => p.id === model.plates[1].id)!;
    expect(path.basename(path.dirname(moved.storagePath))).toBe(model.print.id);
    // Put back for the checks that follow, which look at every model of this file.
    fs.writeFileSync(at(gone.storagePath), bytes);
  });

  it("leaves a moved file that changed before its undo where it is, and counts it", async () => {
    const model = await twoPlatesAndNotes();
    const notes = fs.readFileSync(at(model.files[0].storagePath));
    const before = mismatchedFiles();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    // Held at the undo's first look, by which time every file has moved: one is written to meanwhile.
    const undoing = pauseAt("fileState:journal.undo", 1);
    const moving = kit.start(() => relocate(model));
    try {
      await undoing.reachedBy(moving);
      const moved = path.join(path.dirname(at(model.files[0].storagePath)), model.print.id, "notes.txt");
      fs.writeFileSync(moved, "written to since it moved");
      undoing.release();
      await expect(moving).rejects.toThrow("rolled back");
      expect(fs.readFileSync(moved, "utf8")).toBe("written to since it moved");
      expect(mismatchedFiles()).toBe(before + 1);
      fs.rmSync(path.dirname(moved), { recursive: true });
      fs.writeFileSync(at(model.files[0].storagePath), notes);
    } finally {
      failed.mockRestore();
    }
  });

  it("copies across disks no more of a file than it held when opened", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
    try {
      const from = path.join(dir, "growing.bin");
      fs.writeFileSync(from, "first");
      const opened = await openStored(from, "journal.move");
      try {
        // Added to once open: the copy stops at the size it was opened with, for the checks after to refuse.
        fs.appendFileSync(from, " and more");
        const made = await copyOpened(opened!.handle, path.join(dir, "copy.bin"), opened!.size);
        expect(fs.readFileSync(path.join(dir, "copy.bin"), "utf8")).toBe("first");
        expect(made.size).toBe(5);
      } finally {
        await opened!.handle.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a copy across disks of a file made shorter once opened", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
    try {
      const from = path.join(dir, "shrinking.bin");
      fs.writeFileSync(from, "first and more");
      const opened = await openStored(from, "journal.move");
      try {
        fs.truncateSync(from, 5);
        await expect(copyOpened(opened!.handle, path.join(dir, "copy.bin"), opened!.size)).rejects.toMatchObject({
          code: "ESHORT",
        });
      } finally {
        await opened!.handle.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "gives a copy across disks its source's permissions whatever the umask",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
      const umask = process.umask(0o077);
      try {
        const from = path.join(dir, "shared.bin");
        fs.writeFileSync(from, "shared");
        fs.chmodSync(from, 0o664);
        const opened = await openStored(from, "journal.move");
        try {
          await copyOpened(opened!.handle, path.join(dir, "copy.bin"), opened!.size);
        } finally {
          await opened!.handle.close();
        }
        expect(fs.statSync(path.join(dir, "copy.bin")).mode & 0o777).toBe(0o664);
      } finally {
        process.umask(umask);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("copies a file across disks beside its place, and removes the original once the move commits", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Far.stl"] });
    const from = at(model.plates[0].storagePath);
    const ino = fs.statSync(from).ino;
    faults.at("rename:journal.move", 1, "EXDEV");

    expect(await relocate(model)).toBe(1);

    const [plate] = (await rows(model.print.id)).plates;
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.statSync(at(plate.storagePath)).ino).not.toBe(ino);
    expect(fs.readdirSync(path.dirname(at(plate.storagePath))).some((name) => name.endsWith(".part"))).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps a copy across disks written to in place as the write journalling it fails", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Grown.stl"] });
    faults.at("rename:journal.move", 1, "EXDEV");
    const update = prisma.modelOperation.update.bind(prisma.modelOperation);
    let temp = "";
    const amending = vi.spyOn(prisma.modelOperation, "update").mockImplementation(((
      args: Parameters<typeof update>[0],
    ) => {
      const entries = (args.data as { entries?: unknown }).entries;
      const copy = Array.isArray(entries)
        ? (entries as { t: string; path?: string; copy?: unknown }[]).find((entry) => entry.t === "temp" && entry.copy)
        : undefined;
      if (!copy) return update(args);
      // The copy itself written to, its inode kept, as the write journalling it fails: it's no longer the copy made.
      temp = copy.path!;
      fs.appendFileSync(temp, "more");
      return Promise.reject(new Error("database gone"));
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("database gone");
    } finally {
      amending.mockRestore();
    }
    expect(temp).not.toBe("");
    expect(fs.readFileSync(temp)).toEqual(Buffer.concat([model.plates[0].bytes, Buffer.from("more")]));
    fs.rmSync(temp);
  });

  it("takes back only its own copy across disks though the copy couldn't be journalled", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Far.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    const update = prisma.modelOperation.update.bind(prisma.modelOperation);
    let temp = "";
    const amending = vi.spyOn(prisma.modelOperation, "update").mockImplementation(((
      args: Parameters<typeof update>[0],
    ) => {
      const entries = (args.data as { entries?: unknown }).entries;
      const copy = Array.isArray(entries)
        ? (entries as { t: string; path?: string; copy?: unknown }[]).find((entry) => entry.t === "temp" && entry.copy)
        : undefined;
      if (!copy) return update(args);
      // Another file put at the copy's name as the write journalling the copy fails.
      temp = copy.path!;
      fs.writeFileSync(`${temp}.other`, "another file");
      fs.renameSync(`${temp}.other`, temp);
      return Promise.reject(new Error("database gone"));
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("database gone");
    } finally {
      amending.mockRestore();
    }
    expect(temp).not.toBe("");
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it("refuses a copy across disks cut short once written", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
    const from = path.join(dir, "whole.bin");
    const target = path.join(dir, "copy.bin");
    fs.writeFileSync(from, "every byte of it");
    // Another writer cuts the copy short between its last write and the look at it.
    const open = fsp.open;
    const cutting = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (String(args[0]) !== target) return handle;
      const stat = handle.stat.bind(handle) as (...a: unknown[]) => Promise<unknown>;
      Object.assign(handle, {
        stat: async (...a: unknown[]) => {
          fs.truncateSync(target, 1);
          return stat(...a);
        },
      });
      return handle;
    }) as never);
    const opened = await openStored(from, "journal.move");
    try {
      await expect(copyOpened(opened!.handle, target, opened!.size)).rejects.toMatchObject({ code: "ESHORT" });
    } finally {
      cutting.mockRestore();
      await opened!.handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("takes back only its own copy across disks cut short once written, not a file put at its name", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Cut.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The copy cut short before the look at it, and another file put at its name once its handle closes.
    const open = fsp.open;
    let temp = "";
    const cutting = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (!String(args[0]).endsWith(".part") || args[1] !== "wx" || temp) return handle;
      temp = String(args[0]);
      const stat = handle.stat.bind(handle) as (...a: unknown[]) => Promise<unknown>;
      const close = handle.close.bind(handle);
      Object.assign(handle, {
        stat: async (...a: unknown[]) => {
          fs.truncateSync(temp, 1);
          return stat(...a);
        },
        close: async () => {
          await close();
          fs.writeFileSync(`${temp}.other`, "another file");
          fs.renameSync(`${temp}.other`, temp);
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toMatchObject({ status: 409, code: "file_changed" });
    } finally {
      cutting.mockRestore();
    }
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it("takes back only its own copy across disks that failed part-way, not a file put at its name", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Full.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The disk full at the copy's first write, and another file put at its name once its handle closes.
    const open = fsp.open;
    let temp = "";
    const failing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (!String(args[0]).endsWith(".part") || args[1] !== "wx" || temp) return handle;
      temp = String(args[0]);
      const close = handle.close.bind(handle);
      Object.assign(handle, {
        write: async () => {
          throw Object.assign(new Error("ENOSPC copying"), { code: "ENOSPC" });
        },
        close: async () => {
          await close();
          fs.writeFileSync(`${temp}.other`, "another file");
          fs.renameSync(`${temp}.other`, temp);
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("ENOSPC copying");
    } finally {
      failing.mockRestore();
    }
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it("leaves a file put at a copy's name when the copy is refused before it's opened", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Refused.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    // Once the copy's name is journalled: the original replaced by another file with its bytes, and a file put at
    // the copy's name before the copy could make it.
    const opening = pauseAt("open:journal.move", 1, { path: from });
    const moving = kit.start(() => relocate(model));
    await opening.reachedBy(moving);
    let temp = "";
    try {
      const [op] = await operations(model.print.id);
      const entries = op.entries as { t: string; path?: string }[];
      temp = entries.find((entry) => entry.t === "temp")?.path ?? "";
      expect(temp).not.toBe("");
      fs.mkdirSync(path.dirname(temp), { recursive: true });
      fs.writeFileSync(temp, "another file");
      fs.writeFileSync(`${from}.new`, model.plates[0].bytes);
      fs.renameSync(`${from}.new`, from);
    } finally {
      opening.release();
    }
    await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it("leaves a file put at a copy's name when its own inode couldn't be read once made", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Unread.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The copy made, its first look at itself failing, and another file put at its name once its handle closes.
    const open = fsp.open;
    let temp = "";
    const failing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (!String(args[0]).endsWith(".part") || args[1] !== "wx" || temp) return handle;
      temp = String(args[0]);
      const close = handle.close.bind(handle);
      Object.assign(handle, {
        stat: async () => {
          throw Object.assign(new Error("EIO looking at the copy"), { code: "EIO" });
        },
        close: async () => {
          await close();
          fs.writeFileSync(`${temp}.other`, "another file");
          fs.renameSync(`${temp}.other`, temp);
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("EIO looking at the copy");
    } finally {
      failing.mockRestore();
    }
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it.skipIf(process.platform === "win32")("takes a model's link away with it, leaving what it points at", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["first.stl", "Linked.stl"] });
    const abs = at(model.plates[1].storagePath);
    const real = path.join(path.dirname(path.dirname(abs)), `linked-${kit.nonce()}.stl`);
    fs.renameSync(abs, real);
    fs.symlinkSync(real, abs);
    try {
      await request(app)
        .delete(`/api/print/${model.print.id}`)
        .set({ Authorization: `Bearer ${owner.token}` })
        .expect(200);
      expect(() => fs.lstatSync(abs)).toThrow("ENOENT");
      expect(fs.readFileSync(real)).toEqual(model.plates[1].bytes);
    } finally {
      fs.rmSync(real, { force: true });
    }
  });

  it("takes back only its own copy across disks though the copy couldn't be closed once written", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Far.stl"] });
    const from = at(model.plates[0].storagePath);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The copy's own handle fails to close, once another file is put at its name.
    const open = fsp.open;
    let temp = "";
    const closing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (!String(args[0]).endsWith(".part") || args[1] !== "wx" || temp) return handle;
      temp = String(args[0]);
      const close = handle.close.bind(handle);
      Object.assign(handle, {
        close: async () => {
          await close();
          fs.writeFileSync(`${temp}.other`, "another file");
          fs.renameSync(`${temp}.other`, temp);
          throw Object.assign(new Error("EIO closing the copy"), { code: "EIO" });
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("EIO closing the copy");
    } finally {
      closing.mockRestore();
    }
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it.skipIf(process.platform === "win32")("never moves a link in a model's folder away from its target", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Linked.stl"] });
    const from = at(model.plates[0].storagePath);
    // A link at the plate's place, to its bytes beside it by a relative path.
    fs.renameSync(from, `${from}.real`);
    fs.symlinkSync(`${path.basename(from)}.real`, from);
    try {
      await relocate(model);
      expect(fs.lstatSync(from).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
      expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
    } finally {
      fs.rmSync(from, { force: true });
      fs.renameSync(`${from}.real`, from);
    }
  });

  it.skipIf(process.platform === "win32")(
    "never moves a link put in place of a model's file between its looks",
    async () => {
      const owner = await kit.user();
      const model = await kit.model(owner, { plates: ["Swapped.stl"] });
      const from = at(model.plates[0].storagePath);
      const real = `${from}.real`;
      // At the look right before the rename: the file put aside, a link to it at its place.
      const looking = pauseAt("fileState:journal.source", 1, { path: from });
      const moving = kit.start(() => relocate(model));
      await looking.reachedBy(moving);
      try {
        fs.renameSync(from, real);
        fs.symlinkSync(real, from);
      } finally {
        looking.release();
      }
      try {
        await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
        expect(fs.lstatSync(from).isSymbolicLink()).toBe(true);
        expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
      } finally {
        await moving.catch(() => undefined);
        fs.rmSync(from, { force: true });
        fs.renameSync(real, from);
      }
    },
  );

  it("refuses a copy across disks of an original written to and put back as it's read", async () => {
    const owner = await kit.user();
    // More than one read's worth, so it's written to between two.
    const bytes = Buffer.concat([kit.distinctBytes(64), Buffer.alloc((1 << 20) + 4096, 7)]);
    const model = await kit.model(owner, { plates: [{ name: "Long.stl", bytes }] });
    const from = at(model.plates[0].storagePath);
    // A modified time it can be put back to exactly.
    fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    faults.at("rename:journal.move", 1, "EXDEV");
    const end = bytes.length - 1;
    const writeAt = (byte: number) => {
      const fd = fs.openSync(from, "r+");
      try {
        fs.writeSync(fd, Buffer.from([byte]), 0, 1, end);
      } finally {
        fs.closeSync(fd);
      }
    };
    // Its last byte changed once the first read is done, and put back with its modified time once the second is.
    const open = fsp.open;
    let reads = 0;
    const writing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (String(args[0]) !== from) return handle;
      const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<unknown>;
      Object.assign(handle, {
        read: async (...a: unknown[]) => {
          const got = await read(...a);
          reads++;
          if (reads === 1) writeAt(bytes[end] ^ 0xff);
          if (reads === 2) {
            writeAt(bytes[end]);
            fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
          }
          return got;
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toMatchObject({ status: 409, code: "file_changed" });
    } finally {
      writing.mockRestore();
    }
    expect(reads).toBe(2);
    expect(fs.readFileSync(from).equals(bytes)).toBe(true);
    expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
  });

  it.skipIf(process.platform === "win32")(
    "never opens a link put in place of a model's file it copies across disks",
    async () => {
      const owner = await kit.user();
      const model = await kit.model(owner, { plates: ["Linked.stl"] });
      const from = at(model.plates[0].storagePath);
      faults.at("rename:journal.move", 1, "EXDEV");
      // Right before the copy opens it: the file put aside, a link to it at its place.
      const opening = pauseAt("open:journal.move", 1, { path: from });
      const open = fsp.open;
      const copies: string[] = [];
      const sourceOpens: string[] = [];
      const watching = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]).endsWith(".part")) copies.push(String(args[0]));
        if (String(args[0]) !== from) return Reflect.apply(open, fsp, args);
        try {
          const handle: unknown = await Reflect.apply(open, fsp, args);
          sourceOpens.push("opened");
          return handle;
        } catch (err) {
          sourceOpens.push((err as NodeJS.ErrnoException).code ?? "failed");
          throw err;
        }
      }) as never);
      const moving = kit.start(() => relocate(model));
      try {
        await opening.reachedBy(moving);
        fs.renameSync(from, `${from}.real`);
        fs.symlinkSync(`${from}.real`, from);
      } finally {
        opening.release();
      }
      try {
        await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
        // Its open refused the link, and nothing was read through it: no copy was begun.
        expect(sourceOpens).toEqual(["ELOOP"]);
        expect(copies).toEqual([]);
        expect(fs.lstatSync(from).isSymbolicLink()).toBe(true);
        expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
      } finally {
        watching.mockRestore();
        fs.rmSync(from, { force: true });
        fs.renameSync(`${from}.real`, from);
      }
    },
  );

  it("refuses a copy across disks of an original written to in place once it's copied, its modified time put back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Rewritten.stl"] });
    const from = at(model.plates[0].storagePath);
    const bytes = model.plates[0].bytes;
    // A modified time it can be put back to exactly.
    fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    faults.at("rename:journal.move", 1, "EXDEV");
    const writeLast = (byte: number) => {
      const fd = fs.openSync(from, "r+");
      try {
        fs.writeSync(fd, Buffer.from([byte]), 0, 1, bytes.length - 1);
      } finally {
        fs.closeSync(fd);
      }
      fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    };
    // The move's look at the original once it's copied: its last byte changed just before, same size and time.
    const looking = pauseAt("fileState:journal.move", 2, { path: from });
    const moving = kit.start(() => relocate(model));
    await looking.reachedBy(moving);
    try {
      writeLast(bytes[bytes.length - 1] ^ 0xff);
    } finally {
      looking.release();
    }
    try {
      await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
      expect(fs.readFileSync(from)[bytes.length - 1]).toBe(bytes[bytes.length - 1] ^ 0xff);
      expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
    } finally {
      writeLast(bytes[bytes.length - 1]);
    }
  });

  it("refuses a copy across disks of an original written to in place before it's opened, its modified time put back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Early.stl"] });
    const from = at(model.plates[0].storagePath);
    const bytes = model.plates[0].bytes;
    fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    faults.at("rename:journal.move", 1, "EXDEV");
    const writeLast = (byte: number) => {
      const fd = fs.openSync(from, "r+");
      try {
        fs.writeSync(fd, Buffer.from([byte]), 0, 1, bytes.length - 1);
      } finally {
        fs.closeSync(fd);
      }
      fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    };
    // Right before the copy opens it, after the move's first look: same size and time, other bytes.
    const opening = pauseAt("open:journal.move", 1, { path: from });
    const open = fsp.open;
    const copies: string[] = [];
    const watching = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith(".part")) copies.push(String(args[0]));
      return Reflect.apply(open, fsp, args);
    }) as never);
    const moving = kit.start(() => relocate(model));
    try {
      await opening.reachedBy(moving);
      writeLast(bytes[bytes.length - 1] ^ 0xff);
    } finally {
      opening.release();
    }
    try {
      await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
      expect(copies).toEqual([]);
      expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
    } finally {
      watching.mockRestore();
      writeLast(bytes[bytes.length - 1]);
    }
  });

  it("refuses to rename an original written to in place as its target is looked at, its modified time put back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Renamed.stl"] });
    const from = at(model.plates[0].storagePath);
    const bytes = model.plates[0].bytes;
    fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    const writeLast = (byte: number) => {
      const fd = fs.openSync(from, "r+");
      try {
        fs.writeSync(fd, Buffer.from([byte]), 0, 1, bytes.length - 1);
      } finally {
        fs.closeSync(fd);
      }
      fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    };
    // As the move looks at its target, between its two looks at the original.
    const targeting = pauseAt("fileState:journal.target", 1);
    const moving = kit.start(() => relocate(model));
    await targeting.reachedBy(moving);
    try {
      writeLast(bytes[bytes.length - 1] ^ 0xff);
    } finally {
      targeting.release();
    }
    try {
      await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
      expect(fs.readFileSync(from)[bytes.length - 1]).toBe(bytes[bytes.length - 1] ^ 0xff);
      expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
    } finally {
      writeLast(bytes[bytes.length - 1]);
    }
  });

  it.skipIf(process.platform === "win32")(
    "keeps an original whose copy is written to in place once its move across disks commits, its time put back",
    async () => {
      const owner = await kit.user();
      const model = await kit.model(owner, { plates: ["Landed.stl"] });
      const from = at(model.plates[0].storagePath);
      const bytes = model.plates[0].bytes;
      faults.at("rename:journal.move", 1, "EXDEV");
      const before = mismatchedFiles();
      // The removal's look at the copy, once the move commits: its first byte changed in place just before, and its
      // modified time put back to the nanosecond.
      const removing = pauseAt("fileState:journal.remove", 1);
      const moving = kit.start(() => relocate(model));
      await removing.reachedBy(moving);
      let copy = "";
      try {
        copy = at((await rows(model.print.id)).plates[0].storagePath);
        await rewriteKeepingTime(copy);
      } finally {
        removing.release();
      }
      await moving;
      // No copy holds the bytes it had, so the original stays, reported.
      expect(fs.readFileSync(from)).toEqual(bytes);
      expect(mismatchedFiles()).toBe(before + 1);
      fs.rmSync(from);
      fs.writeFileSync(copy, bytes);
    },
  );

  // The copy's looks at its journalled name: once it's written and journalled, and under the claim right before it's
  // installed, when its placement is journalled too.
  for (const [nth, when] of [
    [1, "once it's written"],
    [3, "right before it's installed"],
  ] as const) {
    it.skipIf(process.platform === "win32")(
      `never installs or takes away a copy across disks written to in place at its journalled name ${when}`,
      async () => {
        const owner = await kit.user();
        const model = await kit.model(owner, { plates: ["Staged.stl"] });
        const from = at(model.plates[0].storagePath);
        const bytes = model.plates[0].bytes;
        faults.at("rename:journal.move", 1, "EXDEV");
        const looking = pauseAt("fileState:journal.place", nth);
        const open = fsp.open;
        const copies: string[] = [];
        const watching = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
          if (String(args[0]).endsWith(".part")) copies.push(String(args[0]));
          return Reflect.apply(open, fsp, args);
        }) as never);
        const moving = kit.start(() => relocate(model));
        try {
          await looking.reachedBy(moving);
          // Opened once, by the copy, and synced through that handle: never opened again to be flushed (which, on
          // Windows, would make a read-only copy writable and move its change time).
          expect(copies).toHaveLength(1);
          await rewriteKeepingTime(copies[0]);
        } finally {
          looking.release();
          watching.mockRestore();
        }
        try {
          await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
          expect(fs.readFileSync(from)).toEqual(bytes);
          expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
          // Not the copy as it wrote it, so its undo leaves it where it is.
          expect(fs.existsSync(copies[0])).toBe(true);
        } finally {
          fs.rmSync(copies[0], { force: true });
        }
      },
    );
  }

  it.skipIf(process.platform === "win32")(
    "refuses a copy across disks when a link takes the original's place once it's opened",
    async () => {
      const owner = await kit.user();
      const model = await kit.model(owner, { plates: ["Swapped.stl"] });
      const from = at(model.plates[0].storagePath);
      faults.at("rename:journal.move", 1, "EXDEV");
      // Once it's open, before it's read: the file put aside, a link to it at its place.
      const opened = pauseAt("opened:journal.move", 1, { path: from });
      const open = fsp.open;
      const copies: string[] = [];
      const watching = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
        if (String(args[0]).endsWith(".part")) copies.push(String(args[0]));
        return Reflect.apply(open, fsp, args);
      }) as never);
      const moving = kit.start(() => relocate(model));
      try {
        await opened.reachedBy(moving);
        fs.renameSync(from, `${from}.real`);
        fs.symlinkSync(`${from}.real`, from);
      } finally {
        opened.release();
      }
      try {
        await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
        expect(copies).toEqual([]);
        expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
      } finally {
        watching.mockRestore();
        fs.rmSync(from, { force: true });
        fs.renameSync(`${from}.real`, from);
      }
    },
  );

  it("keeps an original written to in place after its move across disks commits, its modified time put back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Kept.stl"] });
    const from = at(model.plates[0].storagePath);
    const bytes = model.plates[0].bytes;
    fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    faults.at("rename:journal.move", 1, "EXDEV");
    const before = mismatchedFiles();
    // The removal's look at the original, once the move commits: written to just before, same size and time.
    const removing = pauseAt("fileState:journal.remove", 1, { path: from });
    const moving = kit.start(() => relocate(model));
    await removing.reachedBy(moving);
    try {
      const fd = fs.openSync(from, "r+");
      try {
        fs.writeSync(fd, Buffer.from([bytes[0] ^ 0xff]), 0, 1, 0);
      } finally {
        fs.closeSync(fd);
      }
      fs.utimesSync(from, 1_700_000_000, 1_700_000_000);
    } finally {
      removing.release();
    }
    await moving;
    // The newer bytes stay where they were, reported, for no copy holds them.
    expect(fs.readFileSync(from)[0]).toBe(bytes[0] ^ 0xff);
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(from);
  });

  it("takes back only its own copy across disks though the original couldn't be closed once copied", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Far.stl"] });
    const from = at(model.plates[0].storagePath);
    const own = path.join(STORAGE, model.plates[0].storagePath.split(/[\\/]/)[0]);
    faults.at("rename:journal.move", 1, "EXDEV");
    // The original's handle, once its copy is written, fails to close; another file is put at the copy's name then.
    const open = fsp.open;
    let temp = "";
    const closing = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      if (String(args[0]) !== from || temp) return handle;
      const close = handle.close.bind(handle);
      Object.assign(handle, {
        close: async () => {
          await close();
          const part = (fs.readdirSync(own, { recursive: true }) as string[]).find((name) => name.endsWith(".part"));
          if (!part || temp) return;
          temp = path.join(own, part);
          fs.writeFileSync(`${temp}.other`, "another file");
          fs.renameSync(`${temp}.other`, temp);
          throw Object.assign(new Error("EIO closing"), { code: "EIO" });
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("EIO closing");
    } finally {
      closing.mockRestore();
    }
    expect(temp).not.toBe("");
    expect(fs.readFileSync(temp, "utf8")).toBe("another file");
    expect(fs.readFileSync(from)).toEqual(model.plates[0].bytes);
    fs.rmSync(temp);
  });

  it("takes back a copy across disks cut off part-way, though another copy of the operation landed first", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["One.stl", "Two.stl"] });
    faults.at("rename:journal.move", 1, "EXDEV");
    faults.at("rename:journal.move", 2, "EXDEV");
    // The second copy's disk fills part-way through its write.
    const open = fsp.open;
    let copies = 0;
    const filling = vi.spyOn(fsp, "open").mockImplementation((async (...args: unknown[]) => {
      const handle = (await Reflect.apply(open, fsp, args)) as Awaited<ReturnType<typeof fsp.open>>;
      // The copy's own open, made exclusive, not the sync's after it.
      if (!String(args[0]).endsWith(".part") || args[1] !== "wx" || ++copies !== 2) return handle;
      const write = handle.write.bind(handle) as (...a: unknown[]) => Promise<unknown>;
      Object.assign(handle, {
        write: async (data: Buffer, offset: number, length: number) => {
          await write(data, offset, Math.max(1, length >> 1));
          throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
        },
      });
      return handle;
    }) as never);
    try {
      await expect(relocate(model)).rejects.toThrow("ENOSPC");
    } finally {
      filling.mockRestore();
    }
    expect(copies).toBe(2);
    // Under the owner's folder, wherever the moves were going.
    const own = path.join(STORAGE, model.plates[0].storagePath.split(/[\\/]/)[0]);
    const parts = (fs.readdirSync(own, { recursive: true }) as string[]).filter((name) => name.endsWith(".part"));
    expect(parts).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("leaves an original written to as it's copied across disks, refusing the move without counting it", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Far.stl"] });
    const from = at(model.plates[0].storagePath);
    const before = mismatchedFiles();
    faults.at("rename:journal.move", 1, "EXDEV");
    // The look at the original once it's copied: the move's second.
    const copied = pauseAt("fileState:journal.move", 2);
    const moving = kit.start(() => relocate(model));
    await copied.reachedBy(moving);
    try {
      try {
        fs.appendFileSync(from, "more");
      } finally {
        copied.release();
      }
      await expect(moving).rejects.toMatchObject({ status: 409, code: "file_changed" });
      expect(fs.readFileSync(from, "utf8").endsWith("more")).toBe(true);
      // Its copy is taken back, and the original, never renamed, isn't a file the undo couldn't put back.
      expect(mismatchedFiles()).toBe(before);
      expect((await rows(model.print.id)).plates[0].storagePath).toBe(model.plates[0].storagePath);
    } finally {
      await moving.catch(() => undefined);
      fs.writeFileSync(from, model.plates[0].bytes);
    }
    // Once its bytes are back, nothing left in the user's folder that no row has: a copy left behind would be.
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("renames a file whose name only changes case in place (through a journalled name where the disk folds case)", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const ino = fs.statSync(at(model.plates[0].storagePath)).ino;
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });

    expect(await renamePlate(print, model.plates[0].id, "Part.stl")).toBe("Part.stl");

    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: model.plates[0].id } });
    expect(path.basename(plate.storagePath)).toBe("Part.stl");
    expect(path.dirname(plate.storagePath)).toBe(path.dirname(model.plates[0].storagePath));
    expect(fs.readdirSync(path.dirname(at(plate.storagePath)))).toContain("Part.stl");
    expect(fs.statSync(at(plate.storagePath)).ino).toBe(ino);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("treats a second hard link at the new spelling as a file of its own, where the disk tells case apart", async (ctx) => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Bracket.stl", "other.stl"] });
    const from = at(model.plates[0].storagePath);
    const link = path.join(path.dirname(from), "bracket.stl");
    if (fs.existsSync(link)) ctx.skip();
    fs.linkSync(from, link);
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    try {
      await renamePlate(print, model.plates[0].id, "bracket.stl");
      const plate = await prisma.plate.findUniqueOrThrow({ where: { id: model.plates[0].id } });
      // The fallback beside it, as for any taken place: the link is left where it is.
      expect(path.basename(path.dirname(plate.storagePath))).toBe(model.print.id);
      expect(fs.readdirSync(path.dirname(from))).toEqual(expect.arrayContaining(["bracket.stl"]));
      expect(fs.statSync(link).ino).toBe(fs.statSync(at(plate.storagePath)).ino);
    } finally {
      fs.rmSync(link, { force: true });
    }
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("puts a case-only rename back in its old spelling when its commit rolls back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["part.stl", "other.stl"] });
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      // The name is saved, so it's coded as unfinished, its cause kept.
      await expect(renamePlate(print, model.plates[0].id, "Part.stl")).rejects.toMatchObject({
        code: "rename_unfinished",
        cause: expect.objectContaining({ message: expect.stringContaining("rolled back") }),
      });
    } finally {
      failed.mockRestore();
    }
    const plate = await prisma.plate.findUniqueOrThrow({ where: { id: model.plates[0].id } });
    expect(plate.storagePath).toBe(model.plates[0].storagePath);
    const names = fs.readdirSync(path.dirname(at(plate.storagePath)));
    expect(names).toContain("part.stl");
    expect(names).not.toContain("Part.stl");
    // The name is saved, so the same rename again moves the file.
    await renamePlate(print, model.plates[0].id, "Part.stl");
    expect(fs.readdirSync(path.dirname(at(plate.storagePath)))).toContain("Part.stl");
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("settles an undo that failed at the start of the model's next turn, before the turn reads a row", async () => {
    const model = await twoPlatesAndNotes();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    faults.at("rename:journal.undo", 1, "EIO");
    try {
      await expect(relocate(model)).rejects.toMatchObject({ status: 503, code: "still_settling" });
    } finally {
      failed.mockRestore();
    }
    const where = await withModel(model.print.id, "next", async () => {
      const now = await rows(model.print.id);
      return [...now.plates, ...now.files].map((row) => fs.existsSync(at(row.storagePath)));
    });
    expect(where).toEqual([true, true, true]);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("stops a move whose destination turns up taken, putting back what moved", async () => {
    const model = await twoPlatesAndNotes();
    const target = path.join(path.dirname(at(model.plates[1].storagePath)), model.print.id, "Right.stl");
    // Each file is moved as it's planned, Left first: Right's place is taken after it was found free.
    const gate = pauseAt("fileState:journal.target", 2);
    const moving = kit.start(() => reorganizeManagedPrints(BY_ID, model.print.userId));
    await gate.reachedBy(moving);
    fs.writeFileSync(target, "another file");
    gate.release();
    try {
      expect(await moving).toEqual({ moved: 0, skipped: 1 });
      const after = await rows(model.print.id);
      expect(after.plates.map((p) => p.storagePath)).toEqual(model.plates.map((p) => p.storagePath));
      expect(after.plates.every((p) => fs.existsSync(at(p.storagePath)))).toBe(true);
      expect(fs.readFileSync(target, "utf8")).toBe("another file");
    } finally {
      fs.rmSync(path.dirname(target), { recursive: true, force: true });
    }
  });

  it("takes a plate to a place another of the model's files left in the same move, by a second pass", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["new-a.stl", "a.stl"] });
    const folder = path.dirname(at(model.plates[0].storagePath));

    await relocatePrint(model.print, "{category-or-folder}/{model}/new-{filename}");

    const after = await rows(model.print.id);
    expect(after.plates.map((p) => path.relative(folder, at(p.storagePath)))).toEqual(["new-new-a.stl", "new-a.stl"]);
    expect(after.plates.every((p) => fs.existsSync(at(p.storagePath)))).toBe(true);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("lays out a model saving a plate meanwhile once the save's turn is done", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const upload = await stagingPath("test");
    fs.writeFileSync(upload, kit.distinctBytes());
    // The save holds the model's turn at its file's rename; the new structure's move queues for that turn.
    const placing = pauseAt("rename:journal.place", 1);
    const saving = kit.start(() =>
      addPlatesToPrint(owner.id, model.print.id, [{ filename: "Second.stl", tempFilePath: upload }]),
    );
    await placing.reachedBy(saving);
    const queued = pauseAt("lock:lane", 1, { path: model.print.id });
    const moving = kit.start(() => reorganizeManagedPrints(BY_ID, owner.id));
    await queued.reachedBy(moving);
    queued.release();
    placing.release();

    await saving;
    expect(await moving).toMatchObject({ skipped: 0 });
    const after = await rows(model.print.id);
    expect(after.plates).toHaveLength(2);
    expect(after.plates.every((p) => path.basename(path.dirname(p.storagePath)) === model.print.id)).toBe(true);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});

describe("a plate's removal", () => {
  it("removes the file only once the row's removal commits, and keeps both when it rolls back", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Keep.stl", "Go.stl"] });
    const [, going] = model.plates;
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(removePlate(print, going.id)).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    expect(await prisma.plate.count({ where: { id: going.id } })).toBe(1);
    expect(fs.existsSync(at(going.storagePath))).toBe(true);

    await removePlate(print, going.id);
    expect(await prisma.plate.count({ where: { id: going.id } })).toBe(0);
    expect(fs.existsSync(at(going.storagePath))).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes a removed first plate's print facts with it, though the next one's file can't be read", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl", "Second.stl"] });
    const [first, second] = model.plates;
    await prisma.print.update({ where: { id: model.print.id }, data: { preparedMetadata: { print_time: 60 } } });
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    // The read of the new first plate, after the turn, fails.
    faults.at("fileState:scan.plate", 1, "EIO", { path: at(second.storagePath) });
    await removePlate(print, first.id);
    expect((await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } })).preparedMetadata).toBeNull();
  });

  it("leaves a removed plate's file that changed before its removal, and counts it", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Keep.stl", "Changed.stl"] });
    const [, going] = model.plates;
    const print = await prisma.print.findUniqueOrThrow({ where: { id: model.print.id } });
    const before = mismatchedFiles();
    // The second look is the removal's, after the commit: the file is written to just before.
    const removing = pauseAt("fileState:journal.remove", 2, { path: at(going.storagePath) });
    const removal = kit.start(() => removePlate(print, going.id));
    await removing.reachedBy(removal);
    fs.writeFileSync(at(going.storagePath), "written to meanwhile, and longer than before");
    removing.release();
    await removal;

    expect(fs.readFileSync(at(going.storagePath), "utf8")).toBe("written to meanwhile, and longer than before");
    expect(mismatchedFiles()).toBe(before + 1);
    fs.rmSync(at(going.storagePath));
  });
});

describe("a plate's save", () => {
  it("places the staged upload by a rename, and leaves no operation", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const upload = await stagingPath("test");
    fs.writeFileSync(upload, kit.distinctBytes());
    const { ino } = fs.statSync(upload);

    const [plate] = await addPlatesToPrint(owner.id, model.print.id, [
      { filename: "Second.stl", tempFilePath: upload },
    ]);

    expect(fs.statSync(at(plate.storagePath)).ino).toBe(ino);
    expect(fs.existsSync(upload)).toBe(false);
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("takes the file back when its commit rolls back, with no row", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const upload = await stagingPath("test");
    fs.writeFileSync(upload, kit.distinctBytes());
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    try {
      await expect(
        addPlatesToPrint(owner.id, model.print.id, [{ filename: "Second.stl", tempFilePath: upload }]),
      ).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    expect(await prisma.plate.count({ where: { printId: model.print.id } })).toBe(1);
    expect(fs.readdirSync(path.dirname(at(model.plates[0].storagePath)))).not.toContain("Second.stl");
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("places a plate beside its place when another model's file takes it first", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const upload = await stagingPath("test");
    fs.writeFileSync(upload, kit.distinctBytes());
    const place = path.join(path.dirname(at(model.plates[0].storagePath)), "Second.stl");
    // Found free when its path was chosen; taken by the time the claim looks.
    const look = pauseAt("fileState:journal.place", 1, { path: place });
    const saving = kit.start(() =>
      addPlatesToPrint(owner.id, model.print.id, [{ filename: "Second.stl", tempFilePath: upload }]),
    );
    await look.reachedBy(saving);
    fs.writeFileSync(place, "another model's file");
    look.release();
    try {
      const [plate] = await saving;
      expect(path.basename(path.dirname(plate.storagePath))).toBe(model.print.id);
      expect(fs.existsSync(at(plate.storagePath))).toBe(true);
      expect(fs.readFileSync(place, "utf8")).toBe("another model's file");
    } finally {
      fs.rmSync(place, { force: true });
    }
  });

  it("takes back only where it placed a plate, leaving the same file at a place it passed over", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const upload = await stagingPath("test");
    fs.writeFileSync(upload, kit.distinctBytes());
    const place = path.join(path.dirname(at(model.plates[0].storagePath)), "Second.stl");
    const look = pauseAt("fileState:journal.place", 1, { path: place });
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    const saving = kit.start(() =>
      addPlatesToPrint(owner.id, model.print.id, [{ filename: "Second.stl", tempFilePath: upload }]),
    );
    try {
      await look.reachedBy(saving);
      // A second name for the upload: its size, mtime and inode all match the file the save placed.
      fs.linkSync(upload, place);
      look.release();
      await expect(saving).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }
    try {
      expect(fs.existsSync(place)).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(place), model.print.id, "Second.stl"))).toBe(false);
    } finally {
      fs.rmSync(place, { force: true });
    }
    expect(await operations(model.print.id)).toEqual([]);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("makes the thumbnail of a plate that committed before a later one failed", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const picture = await stagingPath("test");
    fs.writeFileSync(
      picture,
      await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 0, b: 0 } } })
        .png()
        .toBuffer(),
    );
    const shape = await stagingPath("test");
    fs.writeFileSync(shape, kit.distinctBytes());
    faults.at("rename:journal.place", 2, "EIO");

    await expect(
      addPlatesToPrint(owner.id, model.print.id, [
        { filename: "Look.png", tempFilePath: picture, mime: "image/png" },
        { filename: "Shape.stl", tempFilePath: shape },
      ]),
    ).rejects.toMatchObject({ code: "EIO" });

    const saved = await prisma.plate.findFirstOrThrow({ where: { printId: model.print.id, filename: "Look.png" } });
    expect(plateThumbExists(saved.id, await plateAssetHome(saved.id))).toBe(true);
    expect(await prisma.plate.count({ where: { printId: model.print.id } })).toBe(2);
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });

  it("keeps the file a copy hands over where it is, and stores its own", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["First.stl"] });
    const source = path.join(kit.tempStorage(), `source-${kit.nonce()}.stl`);
    fs.writeFileSync(source, kit.distinctBytes());

    const [plate] = await addPlatesToPrint(owner.id, model.print.id, [
      { filename: "Copied.stl", copyFromPath: source },
    ]);

    expect(fs.existsSync(source)).toBe(true);
    expect(fs.statSync(at(plate.storagePath)).ino).not.toBe(fs.statSync(source).ino);
    expect(fs.readFileSync(at(plate.storagePath))).toEqual(fs.readFileSync(source));
    expect(await checkLibraryInvariants(kit.scope())).toEqual([]);
  });
});
