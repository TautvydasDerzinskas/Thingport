import { prisma } from "../db";
import type { SkippedFile } from "../import/siteFiles";

/** At most this many of a job's left-out files are listed; a run of many models stops adding there. */
export const SKIPPED_LISTED_MAX = 1000;

export type SkippedFileOut = {
  id: string;
  /** The model it was offered with, and its name when the import ran. */
  print_id: string;
  model: string;
  name: string;
  reason: SkippedFile["reason"];
  /** As the site listed it, when it did. */
  size: number | null;
};

/** A model's left-out files join its job's list. One runner works a job at a time, so counting first is enough. */
export async function noteSkippedFiles(
  jobId: string,
  print: { id: string; name: string; title: string | null },
  files: SkippedFile[],
): Promise<void> {
  const room = SKIPPED_LISTED_MAX - (await prisma.importSkippedFile.count({ where: { jobId } }));
  if (room <= 0 || !files.length) return;
  const model = print.title || print.name;
  await prisma.importSkippedFile.createMany({
    data: files.slice(0, room).map((file) => ({
      jobId,
      printId: print.id,
      model,
      name: file.name,
      reason: file.reason,
      size: bytesOf(listedSize(file.size)),
    })),
  });
}

/** A left-out file's size as it's answered and kept: only a whole number of bytes, read back exactly; else null. */
export function listedSize(size: number | null | undefined): number | null {
  return typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : null;
}

const bytesOf = (size: number | null): bigint | null => (size === null ? null : BigInt(size));

/** A job's left-out files, in the order its models came in. */
export async function listSkippedFiles(jobId: string): Promise<SkippedFileOut[]> {
  const rows = await prisma.importSkippedFile.findMany({
    where: { jobId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    print_id: row.printId,
    model: row.model,
    name: row.name,
    reason: row.reason as SkippedFile["reason"],
    size: row.size === null ? null : Number(row.size),
  }));
}
