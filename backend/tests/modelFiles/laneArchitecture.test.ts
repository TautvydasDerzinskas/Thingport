import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What reading the code can check about the model lane (docs/STORAGE_DEVELOPMENT.md, Lane 1 to 7): which modules write
// a model's file tables, and that code running in turns starts nothing it doesn't wait for.

const SRC = path.resolve(__dirname, "../../src");

function sources(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "studio" ? [] : sources(abs);
    return entry.name.endsWith(".ts") ? [abs] : [];
  });
}

const rel = (abs: string) => path.relative(SRC, abs).split(path.sep).join("/");

// Each module that writes Plate, PrintFile, PreviewImage or DescriptionImage rows, and why. It only shrinks: a writer
// moved into the core leaves it, and a new module writing these rows is a reviewed change to this list.
const WRITERS: Record<string, string> = {
  "services/printCreation.ts": "plates: every writer takes the model's lane",
  "services/printFileService.ts": "supporting files and the prepared print, in the model's lane",
  "services/licenseFile.ts": "LICENSE.txt, in the model's lane",
  "services/importService.ts": "profile plates in the model's lane; a plate's recorded hash is derived data (PR 11)",
  "services/printService.ts": "relocation and plate thumbnails (PR 11)",
  "services/previewImageService.ts": "pictures (PR 11)",
  "services/descriptionImageService.ts": "description pictures (PR 11)",
  "services/threeMfFormat.ts": "a plate's 3MF format, derived data (PR 11)",
  "services/modelQualityService.ts": "a plate's quality check, derived data (PR 11)",
  "services/modelMergeService.ts": "the merge (PR 13)",
  "services/migrate/merge.ts": "Migrate's merge (PR 13)",
  "services/modelFilesReplace.ts": "the repair's swap (PR 13)",
  "modelFiles/removeModel.ts": "the one delete (PR 13)",
  "services/storageCleanup.ts": "clean-up (PR 13)",
  "services/modelCopyService.ts": "copies (PR 13)",
  "federation/remoteCopy.ts": "partners' copies (PR 13)",
};

const DIRECT =
  /\.(plate|printFile|previewImage|descriptionImage)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;
const NESTED =
  /\b(plates|files|printFiles|previewImages|descriptionImages)\s*:\s*\{\s*(create|createMany|connect|connectOrCreate|deleteMany|delete|update|updateMany|upsert|set)\b/;
const RAW = /\b(INSERT INTO|UPDATE|DELETE FROM)\s+"(Plate|PrintFile|PreviewImage|DescriptionImage)"/;

// Modules whose every function may run in a turn: work started and not awaited there would carry the turn's context
// past its end, or run while the model is held. It goes through lane.afterCommit or startDetached instead.
const TURN_MODULES = ["services/printCreation.ts", "services/printFileService.ts", "services/licenseFile.ts"];

describe("the model lane, read from the code", () => {
  it("lists every module that writes a model's file tables, each with its reason", () => {
    const found = sources()
      .filter((file) => {
        const text = fs.readFileSync(file, "utf8");
        return DIRECT.test(text) || NESTED.test(text) || RAW.test(text);
      })
      .map(rel)
      .toSorted();
    expect(found).toEqual(Object.keys(WRITERS).toSorted());
  });

  it.each(TURN_MODULES)("starts nothing in %s without waiting for it", (file) => {
    const text = fs.readFileSync(path.join(SRC, file), "utf8");
    const starts = text
      .split("\n")
      .map((line, index) => ({ line: line.trim(), at: index + 1 }))
      .filter(
        ({ line }) => !line.startsWith("//") && !line.startsWith("*") && /\bvoid\s+(?!0\b)[\w$.]+\s*\(/.test(line),
      );
    expect(starts).toEqual([]);
  });
});
