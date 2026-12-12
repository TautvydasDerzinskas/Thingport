import crypto from "node:crypto";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { formatBytes } from "../utils/formatBytes";
import { formatOfStored, KINDS, kindOfStored, type Kind } from "../files/kinds";
import { PENDING_STORAGE_PATH } from "../modelFiles/pending";
import { standAloneFiles } from "../modelFiles/standAlone";
import { withModel } from "../modelFiles/lane";
import { createNotification } from "./notificationService";
import { deleteSupportingFilesIn } from "./printFileService";
import type { CleanupTask } from "./storageCleanup";

// Free up space's "Supporting files": what's kept beside models' plates, picked by kind and format, from imports only
// or all. The run deletes only what the admin was shown: the dry run carries a fingerprint of the files it would take,
// the start plans again and is refused when that changed, and the run carries out the plan the start checked, each
// model read again in its turn, so it can only shrink. Never a plate or a prepared print, never a file someone added
// while "only from imports" is on, and never the last script or CAD file of a model with no plates.

const log = createLogger("supporting-cleanup");

export type SupportingFilter = {
  kinds: readonly Kind[];
  /** Extensions as formatOfStored reads them; a file goes only when both its kind and its format are picked. */
  formats: readonly string[];
  /** Spares every file someone added (PrintFile.importedFrom null). */
  importedOnly: boolean;
};

type Row = {
  id: string;
  printId: string;
  filename: string;
  folder: string | null;
  role: string;
  size: number;
  importedFrom: string | null;
};

export type SupportingOverview = {
  /** Every supporting file there is, whoever put it there. */
  all: { files: number; bytes: number };
  /** Every supporting file the origin allows, by kind in the kind table's order, each with its formats. */
  kinds: {
    kind: Kind;
    label: string;
    files: number;
    bytes: number;
    formats: { format: string; files: number; bytes: number }[];
  }[];
  /** What the filter would delete. */
  run: {
    files: number;
    bytes: number;
    models: number;
    /** By owner, most bytes first. */
    people: { userId: string; name: string; files: number; bytes: number }[];
    /** Files the filter takes that stay: each the last script or CAD file of a model with no plates. */
    kept: number;
    /** Of the files it would take, for the start to send back (fingerprintOf). */
    fingerprint: string;
  };
};

const SUPPORTING_ROW = {
  id: true,
  printId: true,
  filename: true,
  folder: true,
  role: true,
  size: true,
  importedFrom: true,
} as const;

function fromOrigin(row: Row, importedOnly: boolean): boolean {
  return !importedOnly || row.importedFrom !== null;
}

/** Which of one model's supporting files the filter deletes, and which it takes but keeps: a model with no plates
 *  keeps its first script or CAD file (standAloneFiles' order) when the filter would take all of them. */
export function pickFromModel(
  files: readonly Row[],
  hasPlates: boolean,
  filter: SupportingFilter,
): { going: Row[]; kept: Row[] } {
  const kinds = new Set(filter.kinds);
  const formats = new Set(filter.formats);
  const taken = files.filter(
    (row) =>
      fromOrigin(row, filter.importedOnly) &&
      kinds.has(kindOfStored(row.filename)) &&
      formats.has(formatOfStored(row.filename)),
  );
  if (hasPlates || !taken.length) return { going: taken, kept: [] };
  const standing = standAloneFiles({ plates: [], files });
  const ids = new Set(taken.map((row) => row.id));
  if (!standing.length || standing.some((file) => !ids.has(file.id))) return { going: taken, kept: [] };
  const spare = standing[0].id;
  return { going: taken.filter((row) => row.id !== spare), kept: taken.filter((row) => row.id === spare) };
}

export type SupportingPlan = {
  models: { printId: string; userId: string; going: Row[] }[];
  kept: number;
};

/** Every model's supporting files as they are now, by model, with whether it has plates and whose it is. */
async function readModels(): Promise<{ printId: string; userId: string; hasPlates: boolean; files: Row[] }[]> {
  const rows = await prisma.printFile.findMany({
    // A file still being saved isn't anyone's to delete yet.
    where: { role: "SUPPORTING", storagePath: { not: PENDING_STORAGE_PATH } },
    select: { ...SUPPORTING_ROW, print: { select: { userId: true } } },
    orderBy: { id: "asc" },
  });
  const byModel = new Map<string, { printId: string; userId: string; files: Row[] }>();
  for (const { print, ...row } of rows) {
    const model = byModel.get(row.printId) ?? { printId: row.printId, userId: print.userId, files: [] };
    model.files.push(row);
    byModel.set(row.printId, model);
  }
  // Every model with a plate, read whole: a list of ids as long as a library's could pass Postgres's limit on values.
  const plated = new Set(
    (await prisma.plate.findMany({ distinct: ["printId"], select: { printId: true } })).map(({ printId }) => printId),
  );
  return [...byModel.values()].map((model) => ({ ...model, hasPlates: plated.has(model.printId) }));
}

function planOf(models: Awaited<ReturnType<typeof readModels>>, filter: SupportingFilter): SupportingPlan {
  const plan: SupportingPlan = { models: [], kept: 0 };
  for (const model of models) {
    const { going, kept } = pickFromModel(model.files, model.hasPlates, filter);
    plan.kept += kept.length;
    if (going.length) plan.models.push({ printId: model.printId, userId: model.userId, going });
  }
  return plan;
}

/** The kinds and formats there are to pick from, and the dry run of the filter. */
export async function previewSupportingCleanup(filter: SupportingFilter): Promise<SupportingOverview> {
  const models = await readModels();
  const kinds = new Map<
    Kind,
    { files: number; bytes: number; formats: Map<string, { files: number; bytes: number }> }
  >();
  const all = { files: 0, bytes: 0 };
  for (const row of models.flatMap((model) => model.files)) {
    all.files += 1;
    all.bytes += row.size;
    if (!fromOrigin(row, filter.importedOnly)) continue;
    const kind = kindOfStored(row.filename);
    const entry = kinds.get(kind) ?? { files: 0, bytes: 0, formats: new Map() };
    const format = formatOfStored(row.filename);
    const each = entry.formats.get(format) ?? { files: 0, bytes: 0 };
    each.files += 1;
    each.bytes += row.size;
    entry.formats.set(format, each);
    entry.files += 1;
    entry.bytes += row.size;
    kinds.set(kind, entry);
  }
  const plan = planOf(models, filter);
  const people = new Map<string, { files: number; bytes: number }>();
  for (const model of plan.models) {
    const each = people.get(model.userId) ?? { files: 0, bytes: 0 };
    each.files += model.going.length;
    each.bytes += bytesOf(model.going);
    people.set(model.userId, each);
  }
  const users = await prisma.user.findMany({
    where: { id: { in: [...people.keys()] } },
    select: { id: true, username: true, displayName: true },
  });
  const nameOf = new Map(users.map((user) => [user.id, user.username ?? user.displayName]));
  return {
    all,
    kinds: KINDS.filter((row) => kinds.has(row.kind)).map((row) => {
      const entry = kinds.get(row.kind)!;
      return {
        kind: row.kind,
        label: row.label,
        files: entry.files,
        bytes: entry.bytes,
        formats: [...entry.formats.entries()]
          .map(([format, each]) => ({ format, ...each }))
          .toSorted((a, b) => b.bytes - a.bytes || a.format.localeCompare(b.format)),
      };
    }),
    run: {
      files: plan.models.reduce((sum, model) => sum + model.going.length, 0),
      bytes: plan.models.reduce((sum, model) => sum + bytesOf(model.going), 0),
      models: plan.models.length,
      people: [...people.entries()]
        .map(([userId, each]) => ({ userId, name: nameOf.get(userId) ?? userId, ...each }))
        .toSorted((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
      kept: plan.kept,
      fingerprint: fingerprintOf(plan),
    },
  };
}

/** Which files a plan takes, as a fingerprint: a start whose plan's differs from the dry run's would delete what the
 *  admin wasn't shown, or spare what they were. */
export function fingerprintOf(plan: SupportingPlan): string {
  const ids = plan.models.flatMap((model) => model.going.map((row) => row.id)).toSorted();
  return crypto.createHash("sha256").update(ids.join("\n")).digest("hex");
}

/** How much a plan takes, for the log. */
export function sizeOf(plan: SupportingPlan): { files: number; bytes: number; models: number } {
  return {
    files: plan.models.reduce((sum, model) => sum + model.going.length, 0),
    bytes: plan.models.reduce((sum, model) => sum + bytesOf(model.going), 0),
    models: plan.models.length,
  };
}

const bytesOf = (rows: readonly Row[]) => rows.reduce((sum, row) => sum + row.size, 0);

/** What the filter takes now, by model: the run's plan, the dry run's too. */
export async function planSupportingCleanup(filter: SupportingFilter): Promise<SupportingPlan> {
  return planOf(await readModels(), filter);
}

/** The run: a plan made earlier (the start's, checked against the dry run), each model in a turn of its lane, read
 *  again there so a file renamed, moved to the plates or deleted meanwhile is left to what it is now, and its planned
 *  files that still match deleted at once (or, refused, none of them). Each owner but the admin who ran it is told
 *  what went. */
export async function carryOutSupportingCleanup(
  task: CleanupTask,
  plan: SupportingPlan,
  filter: SupportingFilter,
  adminId: string | null,
): Promise<void> {
  task.total = plan.models.reduce((sum, model) => sum + model.going.length, 0);
  const removed = new Map<string, { files: number; bytes: number }>();
  for (const model of plan.models) {
    const planned = new Set(model.going.map((row) => row.id));
    // The files this model counts for: as planned, until its turn finds which still match.
    let counted = planned.size;
    try {
      const gone = await withModel(model.printId, "remove-supporting", async (lane) => {
        const [files, plate] = await Promise.all([
          prisma.printFile.findMany({
            where: { printId: model.printId, role: "SUPPORTING", storagePath: { not: PENDING_STORAGE_PATH } },
            select: SUPPORTING_ROW,
          }),
          prisma.plate.findFirst({ where: { printId: model.printId }, select: { id: true } }),
        ]);
        const going = pickFromModel(files, !!plate, filter).going.filter((row) => planned.has(row.id));
        // What changed meanwhile isn't counted: neither done nor failed.
        task.total -= counted - going.length;
        counted = going.length;
        if (!going.length) return [];
        await deleteSupportingFilesIn(
          lane,
          model.printId,
          going.map((row) => row.id),
        );
        return going;
      });
      task.done += gone.length;
      task.freed += bytesOf(gone);
      if (gone.length) {
        const each = removed.get(model.userId) ?? { files: 0, bytes: 0 };
        each.files += gone.length;
        each.bytes += bytesOf(gone);
        removed.set(model.userId, each);
      }
    } catch (error) {
      log.warn("couldn't delete a model's supporting files; left as they were", { printId: model.printId, error });
      task.failed += counted;
      task.done += counted;
    }
  }
  for (const [userId, { files, bytes }] of removed) {
    if (userId === adminId) continue;
    const size = formatBytes(bytes);
    await createNotification(userId, {
      type: "general",
      title: `An admin deleted ${files} supporting ${files === 1 ? "file" : "files"} (${size}) from your models`,
      message: { key: "supportingFilesRemoved", values: { count: files, size } },
    }).catch((error: unknown) => log.warn("couldn't tell an owner their files went", { userId, error }));
  }
}
