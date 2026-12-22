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
  "services/importService.ts": "profile plates and their recorded hashes, in the model's lane",
  "services/printService.ts": "relocation and plate thumbnails, in the model's lane",
  "services/previewImageService.ts": "the gallery and generated thumbnails, in short turns of the model's lane",
  "services/descriptionImageService.ts": "description pictures, in short turns of the model's lane",
  "services/threeMfFormat.ts": "a plate's 3MF format, kept in a turn while its file is the one read",
  "services/modelQualityService.ts": "a plate's quality check, kept in a short turn",
  "services/modelMergeService.ts": "the merge, in one turn holding every model it takes",
  "services/migrate/merge.ts": "Migrate's merge, in bulkImport: models nothing knows yet",
  "modelFiles/removeModel.ts": "the one delete, in the model's turn",
  "services/storageCleanup.ts": "clean-up, one model per turn",
  "services/modelCopyService.ts": "a copy's thumbnail flag, in a short turn of the copy",
  "federation/remoteCopy.ts": "a partner copy's thumbnail flag, in a short turn of the copy",
};

const DIRECT =
  /\.(plate|printFile|previewImage|descriptionImage)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;
const NESTED =
  /\b(plates|files|printFiles|previewImages|descriptionImages)\s*:\s*\{\s*(create|createMany|connect|connectOrCreate|deleteMany|delete|update|updateMany|upsert|set)\b/;
const RAW = /\b(INSERT INTO|UPDATE|DELETE FROM)\s+"(Plate|PrintFile|PreviewImage|DescriptionImage)"/;

// How many timers each module sets. Work a turn can reach starts through startDetached or outsideLanes (Lane 3), and a
// timer set inside a turn would carry its context: a new timer site, or more of them in a module, is a reviewed change
// here. The counts only go down.
const TIMER_SITES: Record<string, number> = {
  "lifecycle.ts": 1,
  "federation/delivery.ts": 2,
  "federation/links.ts": 5,
  "federation/media.ts": 1,
  "federation/remoteCopy.ts": 1,
  "import/siteFiles.ts": 2,
  // The sweep of staged uploads past their time: it removes their archives and touches no model.
  "intake/uploadSessions.ts": 1,
  "mcp/tools.ts": 1,
  "modelFiles/lane.ts": 2,
  "providers/cgtrader/api.ts": 1,
  "providers/crealitycloud/api.ts": 1,
  "providers/eufymake/api.ts": 1,
  "providers/fab365/api.ts": 1,
  "providers/grabcad/api.ts": 1,
  "providers/makerables/api.ts": 2,
  "providers/makeronline/api.ts": 1,
  "providers/makerworld/api.ts": 3,
  "providers/makerworld/collections.ts": 1,
  "providers/meshy/api.ts": 2,
  "providers/nexprint/api.ts": 1,
  "providers/owlcad/api.ts": 1,
  "providers/pinshape/api.ts": 1,
  "providers/pixup3d/api.ts": 1,
  "providers/printables/api.ts": 1,
  "providers/printables/publish.ts": 1,
  "providers/qidimaker/api.ts": 1,
  "providers/redpah/api.ts": 1,
  "providers/snapmaker/api.ts": 1,
  "providers/thingiverse/publish.ts": 1,
  "providers/threedexport/api.ts": 1,
  "providers/toymakr3d/api.ts": 1,
  "providers/voxelshare/api.ts": 1,
  "providers/youmagine/api.ts": 1,
  // The boot reconcile's retries, before anything is served or any turn taken.
  "server.ts": 1,
  "services/achievementService.ts": 1,
  "services/adapted3mfCache.ts": 1,
  "services/aiAnthropicClient.ts": 2,
  "services/aiProviderClient.ts": 4,
  // Ends an upload whose parts stopped coming.
  "services/backup/archive.ts": 1,
  // The process's end after a restore.
  "services/backup/restore.ts": 1,
  // Asks whether the disk has room left while pg_dump writes, and stops it when it hasn't.
  "services/backup/dump.ts": 1,
  // The minute tick that starts an automatic backup when one is due.
  "services/backup/schedule.ts": 1,
  "services/collectionSyncRunner.ts": 2,
  "services/consumeService.ts": 1,
  "services/customWidgetGuide.ts": 1,
  "services/databaseSettingsService.ts": 1,
  "services/descriptionImageService.ts": 1,
  "services/fileReuseBackfill.ts": 1,
  "services/flaresolverr.ts": 3,
  "services/guardedFetch.ts": 1,
  "services/importQueueService.ts": 1,
  "services/importResolvers.ts": 1,
  "services/importWorker.ts": 5,
  "services/licenseService.ts": 2,
  "services/migrate/remote.ts": 1,
  "services/migrate/runs.ts": 1,
  "services/modelPreviewJobs.ts": 2,
  "services/notificationService.ts": 1,
  "services/printProfileService.ts": 1,
  "services/publish/index.ts": 2,
  "services/settingsService.ts": 1,
  "services/storageMoveService.ts": 1,
  "services/studioInspect.ts": 1,
  "services/systemHealthService.ts": 1,
  "services/systemNotificationService.ts": 1,
  "services/systemStatsService.ts": 1,
  "services/threeMfCheck/index.ts": 1,
  "services/toolsService.ts": 1,
  "services/weatherService.ts": 1,
  "utils/browserFetch.ts": 1,
  "utils/concurrency.ts": 1,
  "utils/readCapped.ts": 1,
};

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

  it("counts every module's timers, and no module has more than its count", () => {
    const counts: Record<string, number> = {};
    for (const file of sources()) {
      const found = fs.readFileSync(file, "utf8").match(/\bset(Timeout|Interval|Immediate)\(/g)?.length ?? 0;
      if (found) counts[rel(file)] = found;
    }
    const over = Object.entries(counts).filter(([file, count]) => count > (TIMER_SITES[file] ?? 0));
    expect(over).toEqual([]);
  });
});
