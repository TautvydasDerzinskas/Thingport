import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { STORAGE } from "../../src/config";
import { mismatchedFiles } from "../../src/modelFiles/journal";
import { relocatePrint } from "../../src/services/printService";
import { pauseAt, useStorageKit } from "../harness";
import { disputeTransactions } from "../helpers/transactions";

// The journal's identity check taken out (a mutation, committed): any file at a journalled path counts as the one
// journalled (Journal 8). The scenario journalMoves.test.ts pins, "leaves a moved file that changed before its undo
// where it is, and counts it", must then go wrong, or that test proves nothing.

vi.mock("../../src/modelFiles/storageFs", async (original) => {
  const actual = await original<typeof import("../../src/modelFiles/storageFs")>();
  return { ...actual, sameIdentity: (state: { state: string }) => state.state === "file" };
});

const app = createApp();
const kit = useStorageKit(app);

describe("with the identity check taken out", () => {
  it("puts back a moved file that changed before its undo, and counts nothing", async () => {
    const owner = await kit.user();
    const model = await kit.model(owner, { plates: ["Left.stl"], supporting: ["notes.txt"] });
    const old = path.join(STORAGE, model.files[0].storagePath);
    const moved = path.join(path.dirname(old), model.print.id, "notes.txt");
    const before = mismatchedFiles();
    const failed = disputeTransactions({ caller: "commit", outcome: "rolled back" });
    const undoing = pauseAt("fileState:journal.undo", 1);
    const moving = kit.start(() => relocatePrint(model.print, "{category-or-folder}/{model}/{id}/{filename}"));
    try {
      await undoing.reachedBy(moving);
      fs.writeFileSync(moved, "written to since it moved");
      undoing.release();
      await expect(moving).rejects.toThrow("rolled back");
    } finally {
      failed.mockRestore();
    }

    expect(fs.readFileSync(old, "utf8")).toBe("written to since it moved");
    expect(mismatchedFiles()).toBe(before);
  });
});
